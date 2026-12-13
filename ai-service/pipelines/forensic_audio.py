from __future__ import annotations

import json
import subprocess
import threading
from pathlib import Path
from typing import Any

import librosa
import numpy as np
import soundfile as sf
from app.config import get_settings

from pipelines.forensic_common import (
    ENGINE_VERSION,
    EvidenceWorkspace,
    build_epistemic_forensic_summary,
    check_cancelled,
    collect_tool_versions,
    field_entry,
    make_indicator,
    safe_str,
    utc_now_iso,
)

AI_AUDIO_MARKERS = ("elevenlabs", "bark", "xtts", "coqui", "vits", "tortoise", "suno", "udio")


def _run_ffprobe_audio(ffprobe_bin: str, file_path: Path) -> dict[str, Any]:
    cmd = [
        ffprobe_bin,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(file_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=20, check=False)
        if proc.returncode != 0 or not proc.stdout.strip():
            return {"error": safe_str(proc.stderr or "ffprobe failed to parse audio", 300)}
        return json.loads(proc.stdout)
    except (subprocess.SubprocessError, OSError, json.JSONDecodeError) as exc:
        return {"error": safe_str(str(exc), 300)}


def _load_audio_bounded(
    ws: EvidenceWorkspace,
    max_duration_sec: float = 240.0,
) -> tuple[np.ndarray, int, str]:
    """Load native float PCM audio via SoundFile or FFmpeg normalized WAV inside ws.work_dir."""
    try:
        info = sf.info(str(ws.working_copy_path))
        max_frames = int(max(1, info.samplerate * max_duration_sec))
        data, sr = sf.read(str(ws.working_copy_path), frames=max_frames, dtype="float32", always_2d=True)
        return data, int(sr), info.subtype
    except (sf.LibsndfileError, RuntimeError, OSError, ValueError):
        settings = get_settings()
        ffmpeg_bin = settings.ffmpeg_path if Path(settings.ffmpeg_path).exists() else "ffmpeg"
        pcm_tmp = ws.work_dir / "decoded_audio_pcm.wav"
        cmd = [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-i",
            str(ws.working_copy_path),
            "-t",
            str(int(max_duration_sec)),
            "-acodec",
            "pcm_s16le",
            str(pcm_tmp),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
        if proc.returncode != 0 or not pcm_tmp.exists():
            raise RuntimeError(safe_str(proc.stderr or "Audio decode failed via SoundFile and FFmpeg", 240))
        data, sr = sf.read(str(pcm_tmp), dtype="float32", always_2d=True)
        return data, int(sr), "PCM_16_DECODED"


def run_deep_audio_forensics(
    *,
    ws: EvidenceWorkspace,
    detected_mime: str,
    extension_mismatch: bool,
    claimed_extension: str | None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    check_cancelled(cancel_event)
    stat = ws.original_path.stat()
    settings = get_settings()
    ffprobe_bin = settings.ffprobe_path if Path(settings.ffprobe_path).exists() else "ffprobe"
    tool_versions = collect_tool_versions()

    indicators: list[dict[str, Any]] = []
    if extension_mismatch:
        indicators.append(
            make_indicator(
                name="File Extension / Container Signature Mismatch",
                code="EXTENSION_MIME_MISMATCH",
                observed_value=f"{claimed_extension or 'none'} vs {detected_mime}",
                explanation=f"Audio file signature ({detected_mime}) differs from filename extension ({claimed_extension or 'none'}).",
                severity="MEDIUM",
                reliability="HIGH",
                limitations="Extension mismatches can occur from export/download renaming without altering audio waveform.",
            )
        )

    probe = _run_ffprobe_audio(ffprobe_bin, ws.working_copy_path)
    if "error" in probe:
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "INVALID_OR_CORRUPTED_AUDIO",
            "error": f"Failed to probe audio container: {probe['error']}",
            "engine_version": ENGINE_VERSION,
            "evidence_preservation": {
                "evidence_id": ws.evidence_id,
                "original_filename": ws.original_path.name,
                "original_sha256": ws.original_sha256,
                "working_copy_sha256": ws.working_copy_sha256,
                "original_after_sha256": orig_after,
                "original_modified": not orig_ok,
                "working_copy_verified": ws.hashes_match,
                "started_at_utc": ws.started_at_utc,
                "completed_at_utc": utc_now_iso(),
            },
            "forensic_summary": build_epistemic_forensic_summary(
                indicators=indicators, metadata_status="INVALID", decoder_supported=True
            ),
            "indicators": indicators,
        }

    streams = probe.get("streams") or []
    fmt = probe.get("format") or {}
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not a_stream:
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "NO_AUDIO_STREAM",
            "error": "Container contains no valid audio stream",
            "engine_version": ENGINE_VERSION,
            "evidence_preservation": {
                "evidence_id": ws.evidence_id,
                "original_filename": ws.original_path.name,
                "original_sha256": ws.original_sha256,
                "working_copy_sha256": ws.working_copy_sha256,
                "original_after_sha256": orig_after,
                "original_modified": not orig_ok,
                "working_copy_verified": ws.hashes_match,
                "started_at_utc": ws.started_at_utc,
                "completed_at_utc": utc_now_iso(),
            },
            "forensic_summary": build_epistemic_forensic_summary(
                indicators=indicators, metadata_status="INVALID", decoder_supported=True
            ),
            "indicators": indicators,
        }

    duration = float(fmt.get("duration") or a_stream.get("duration") or 0.0)
    sample_rate = int(a_stream.get("sample_rate") or 0)
    channels = int(a_stream.get("channels") or 0)
    channel_layout = a_stream.get("channel_layout")
    codec = a_stream.get("codec_name")
    bits_raw = a_stream.get("bits_per_sample") or a_stream.get("bits_per_raw_sample")
    bit_depth = int(bits_raw) if str(bits_raw or "").isdigit() and int(bits_raw) > 0 else None
    fmt_tags = fmt.get("tags") or {}
    stream_tags = a_stream.get("tags") or {}
    encoder = fmt_tags.get("encoder") or fmt_tags.get("encoded_by") or stream_tags.get("encoder")
    creation_time = fmt_tags.get("creation_time") or stream_tags.get("creation_time")
    sanitized_tags = {safe_str(k, 40): safe_str(v, 160) for k, v in {**fmt_tags, **stream_tags}.items()}

    if sample_rate and sample_rate < 16000:
        indicators.append(
            make_indicator(
                name="Low Native Sample Rate",
                code="LOW_SAMPLE_RATE",
                observed_value=f"{sample_rate} Hz",
                explanation=f"Native sample rate ({sample_rate} Hz) limits high-frequency acoustic inspection above {sample_rate // 2} Hz.",
                severity="MEDIUM",
                reliability="HIGH",
                limitations="Telephony and voice-note compression routinely downsample below 16 kHz cleanly.",
            )
        )

    if encoder and any(m in str(encoder).lower() for m in AI_AUDIO_MARKERS):
        indicators.append(
            make_indicator(
                name="AI Speech Synthesis Metadata Tag",
                code="AI_AUDIO_METADATA_TAG",
                observed_value=safe_str(encoder),
                explanation=f"Audio container metadata mentions generative speech toolchain ({safe_str(encoder)}).",
                severity="HIGH",
                reliability="HIGH",
                limitations="Encoder tags can be edited or omitted; tag detection does not replace acoustic analysis.",
            )
        )

    check_cancelled(cancel_event)

    try:
        audio_2d, sr_dec, sf_subtype = _load_audio_bounded(ws)
    except (sf.LibsndfileError, RuntimeError, OSError, ValueError) as exc:
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "AUDIO_DECODE_ERROR",
            "error": f"Unable to decode PCM waveform: {exc}",
            "engine_version": ENGINE_VERSION,
            "evidence_preservation": {
                "evidence_id": ws.evidence_id,
                "original_filename": ws.original_path.name,
                "original_sha256": ws.original_sha256,
                "working_copy_sha256": ws.working_copy_sha256,
                "original_after_sha256": orig_after,
                "original_modified": not orig_ok,
                "working_copy_verified": ws.hashes_match,
                "started_at_utc": ws.started_at_utc,
                "completed_at_utc": utc_now_iso(),
            },
            "forensic_summary": build_epistemic_forensic_summary(
                indicators=indicators, metadata_status="INVALID", decoder_supported=True
            ),
            "indicators": indicators,
        }

    mono = np.mean(audio_2d, axis=1).astype(np.float32)
    if duration <= 0.0 and sr_dec > 0:
        duration = float(len(mono)) / float(sr_dec)

    # Frame-level acoustic features (50 ms hop / 100 ms frame)
    hop_len = max(128, int(sr_dec * 0.025))
    frame_len = max(256, int(sr_dec * 0.05))
    rms = librosa.feature.rms(y=mono, frame_length=frame_len, hop_length=hop_len)[0] if mono.size >= 64 else np.array([0.0])
    rms_db = 20.0 * np.log10(np.maximum(rms, 1e-7))

    noise_floor_dbfs = round(float(np.percentile(rms_db, 10)), 2) if rms_db.size > 0 else -90.0
    peak_rms_dbfs = round(float(np.max(rms_db)), 2) if rms_db.size > 0 else -90.0
    snr_db = round(max(0.0, peak_rms_dbfs - noise_floor_dbfs), 2)
    peak_amp = float(np.max(np.abs(mono))) if mono.size > 0 else 0.0

    # Clipping detection (per-channel peak >= 0.985 so mono downmixing never masks single-channel clipping)
    clipped_mask = np.any(np.abs(audio_2d) >= 0.985, axis=1)
    clipped_count = int(np.sum(clipped_mask))
    clipping_ratio = float(clipped_count) / max(audio_2d.shape[0], 1)
    if clipping_ratio >= 0.002:
        indicators.append(
            make_indicator(
                name="Digital Waveform Clipping Detected",
                code="AUDIO_CLIPPING_DETECTED",
                observed_value=f"{clipping_ratio * 100:.2f}% ({clipped_count} samples)",
                explanation="Sample peaks saturate near +-1.0 full scale, clipping spectral harmonics.",
                severity="MEDIUM",
                reliability="HIGH",
                limitations="Microphone over-gain frequently clips live speech without manipulation.",
            )
        )

    # Silence interval mapping (< -45 dBFS)
    frame_dur_sec = float(hop_len) / max(float(sr_dec), 1.0)
    silent_flags = rms_db < -45.0
    silence_regions: list[dict[str, float]] = []
    run_start: int | None = None
    for i, is_sil in enumerate(silent_flags):
        if is_sil and run_start is None:
            run_start = i
        elif not is_sil and run_start is not None:
            seg_dur = (i - run_start) * frame_dur_sec
            if seg_dur >= 0.35:
                silence_regions.append(
                    {
                        "start_sec": round(run_start * frame_dur_sec, 2),
                        "end_sec": round(i * frame_dur_sec, 2),
                        "duration_sec": round(seg_dur, 2),
                    }
                )
            run_start = None
    if run_start is not None:
        seg_dur = (len(silent_flags) - run_start) * frame_dur_sec
        if seg_dur >= 0.35:
            silence_regions.append(
                {
                    "start_sec": round(run_start * frame_dur_sec, 2),
                    "end_sec": round(len(silent_flags) * frame_dur_sec, 2),
                    "duration_sec": round(seg_dur, 2),
                }
            )
    silence_ratio = round(float(np.mean(silent_flags)) if silent_flags.size > 0 else 1.0, 3)

    if silence_ratio >= 0.85 or peak_rms_dbfs <= -50.0:
        indicators.append(
            make_indicator(
                name="Predominantly Silent / Near-Zero Energy Audio",
                code="INSUFFICIENT_SPEECH_SIGNAL",
                observed_value=f"silence_ratio={silence_ratio}, peak_dbfs={peak_rms_dbfs}",
                explanation="Recording is mostly silent or below reliable acoustic analysis noise thresholds.",
                severity="INFO",
                reliability="HIGH",
                limitations="Do not interpret silent/low-signal recordings as manipulated or synthetic.",
            )
        )

    # Spectral features & frequency band ratios
    n_fft = min(1024, max(256, 2 ** int(np.floor(np.log2(max(mono.size, 256))))))
    stft_mag = np.abs(librosa.stft(mono, n_fft=n_fft, hop_length=hop_len)) if mono.size >= n_fft else np.zeros((17, 4), dtype=np.float32)
    flatness = librosa.feature.spectral_flatness(S=stft_mag + 1e-8)[0] if stft_mag.size > 0 else np.array([0.0])
    rolloff = librosa.feature.spectral_rolloff(y=mono, sr=sr_dec, n_fft=n_fft, hop_length=hop_len)[0] if mono.size >= n_fft else np.array([0.0])
    freqs = np.linspace(0.0, float(sr_dec) / 2.0, stft_mag.shape[0])
    power_mean = np.mean(stft_mag ** 2, axis=1) + 1e-12
    total_pow = float(np.sum(power_mean))

    def _band(low_hz: float, high_hz: float) -> float:
        mask = (freqs >= low_hz) & (freqs < high_hz)
        return round(float(np.sum(power_mean[mask])) / max(total_pow, 1e-12), 4) if np.any(mask) else 0.0

    band_energy = {
        "sub_bass_0_300hz": _band(0.0, 300.0),
        "speech_core_300_3400hz": _band(300.0, 3400.0),
        "presence_3400_8000hz": _band(3400.0, 8000.0),
        "high_8000hz_plus": _band(8000.0, float(sr_dec) / 2.0 + 1.0),
    }

    # Abrupt energy / spectral-flux discontinuity (potential splicing boundary cues)
    splicing_candidates: list[dict[str, Any]] = []
    if stft_mag.shape[1] >= 12 and rms_db.size >= 12:
        norm_spec = stft_mag / (np.sum(stft_mag, axis=0, keepdims=True) + 1e-8)
        flux = np.sqrt(np.sum(np.diff(norm_spec, axis=1) ** 2, axis=0))
        med_flux = float(np.median(flux))
        mad_flux = float(np.median(np.abs(flux - med_flux))) + 1e-6
        rms_step = np.abs(np.diff(rms_db))
        for j in range(min(len(flux), len(rms_step))):
            z_flux = (float(flux[j]) - med_flux) / (1.4826 * mad_flux)
            if z_flux > 7.5 and float(rms_step[j]) > 14.0:
                ts_jump = round(float(j) * frame_dur_sec, 2)
                splicing_candidates.append(
                    {"timestamp_sec": ts_jump, "flux_zscore": round(z_flux, 2), "rms_jump_db": round(float(rms_step[j]), 2)}
                )

    if splicing_candidates:
        c0 = splicing_candidates[0]
        indicators.append(
            make_indicator(
                name="Abrupt Spectral / Envelope Discontinuity",
                code="ABRUPT_SIGNAL_DISCONTINUITY",
                observed_value=f"{len(splicing_candidates)} candidate boundary(s)",
                explanation=f"Sharp joint spectral-flux and amplitude transition near {c0['timestamp_sec']}s.",
                severity="LOW",
                reliability="LOW",
                limitations="Hard vocal onsets (plosives), edits, pauses, or normal room transitions trigger envelope jumps without voice cloning.",
                timestamp_sec=c0["timestamp_sec"],
            )
        )

    # Stereo L/R channel correlation when stereo/multi-channel
    stereo_corr: float | None = None
    channel_energy_diff_db: float | None = None
    if audio_2d.shape[1] >= 2:
        l_ch, r_ch = audio_2d[:, 0], audio_2d[:, 1]
        if float(np.std(l_ch)) > 1e-5 and float(np.std(r_ch)) > 1e-5:
            corr = float(np.corrcoef(l_ch, r_ch)[0, 1])
            stereo_corr = round(0.0 if np.isnan(corr) else corr, 4)
        l_rms = float(np.sqrt(np.mean(l_ch ** 2))) + 1e-9
        r_rms = float(np.sqrt(np.mean(r_ch ** 2))) + 1e-9
        channel_energy_diff_db = round(abs(20.0 * np.log10(l_rms / r_rms)), 2)

    # Downsampled 2D log-spectrogram (32 freq bins x 64 time bins) + 96-bin waveform envelope for Frontend
    mel = librosa.feature.melspectrogram(y=mono, sr=sr_dec, n_fft=n_fft, hop_length=hop_len, n_mels=32) if mono.size >= n_fft else np.zeros((32, 4), dtype=np.float32)
    mel_db = librosa.power_to_db(mel, ref=np.max)
    # Bin time frames to at most 64 columns cleanly
    t_cols = min(64, max(4, mel_db.shape[1]))
    idx_edges = np.linspace(0, mel_db.shape[1], t_cols + 1, dtype=int)
    spec_cols: list[list[float]] = []
    for k in range(t_cols):
        s_i, e_i = idx_edges[k], max(idx_edges[k] + 1, idx_edges[k + 1])
        col = np.mean(mel_db[:, s_i:e_i], axis=1)
        spec_cols.append([round(float(v), 1) for v in col])

    # Waveform peak envelope (up to 96 points)
    wf_bins = min(96, max(8, len(mono) // 256))
    wf_edges = np.linspace(0, len(mono), wf_bins + 1, dtype=int)
    waveform_env = [
        round(float(np.max(np.abs(mono[wf_edges[k] : max(wf_edges[k] + 1, wf_edges[k + 1])]))), 4)
        for k in range(wf_bins)
    ]

    def _opt(val: Any, src: str = "FFprobe") -> dict[str, Any]:
        return field_entry("EXTRACTED", val, source=src) if val not in (None, "") else field_entry("MISSING", None, reason="Not present in audio metadata")

    metadata_sections = {
        "general": {
            "file_name": field_entry("EXTRACTED", ws.original_path.name, source="Upload"),
            "mime_type": field_entry("EXTRACTED", detected_mime, source="Magic Bytes"),
            "container_format": _opt(fmt.get("format_name")),
            "file_size_bytes": field_entry("EXTRACTED", stat.st_size, source="Filesystem"),
            "duration_sec": field_entry("EXTRACTED", round(duration, 3), source="FFprobe"),
        },
        "audio_stream": {
            "codec": _opt(codec),
            "sample_rate_hz": field_entry("EXTRACTED", sample_rate or sr_dec, source="FFprobe"),
            "channels": field_entry("EXTRACTED", channels or audio_2d.shape[1], source="FFprobe"),
            "channel_layout": _opt(channel_layout),
            "bit_depth": _opt(bit_depth, src="FFprobe"),
            "pcm_subtype": field_entry("EXTRACTED", sf_subtype, source="Decoder"),
            "bit_rate_bps": _opt(int(fmt["bit_rate"]) if fmt.get("bit_rate") else None),
        },
        "software": {
            "encoder": _opt(encoder),
            "creation_time": _opt(creation_time),
            "tags_count": field_entry("EXTRACTED", len(sanitized_tags), source="Container Tags"),
            "tags_preview": sanitized_tags,
        },
        "acoustics": {
            "noise_floor_dbfs": noise_floor_dbfs,
            "peak_rms_dbfs": peak_rms_dbfs,
            "snr_estimate_db": snr_db,
            "peak_amplitude": round(peak_amp, 4),
            "clipping_ratio": round(clipping_ratio, 6),
            "silence_ratio": silence_ratio,
            "silence_regions": silence_regions[:15],
            "spectral_flatness_mean": round(float(np.mean(flatness)), 4),
            "spectral_rolloff_mean_hz": round(float(np.mean(rolloff)), 1),
            "band_energy": band_energy,
            "stereo_correlation": stereo_corr,
            "channel_energy_diff_db": channel_energy_diff_db,
            "splicing_candidates": splicing_candidates[:12],
        },
    }

    metadata_status = "CONSISTENT" if a_stream else "ABSENT"
    summary = build_epistemic_forensic_summary(
        indicators=indicators,
        metadata_status=metadata_status,
        decoder_supported=True,
        has_sufficient_metadata=bool(codec and sample_rate > 0),
    )

    orig_ok, orig_after = ws.verify_original_untouched()

    return {
        "valid": True,
        "modality": "AUDIO",
        "engine_version": ENGINE_VERSION,
        "tool_versions": tool_versions,
        "file_name": ws.original_path.name,
        "mime_type": detected_mime,
        "file_size": stat.st_size,
        "sha256": ws.original_sha256,
        "duration_sec": round(duration, 3),
        "sample_rate": sample_rate or sr_dec,
        "channels": channels or audio_2d.shape[1],
        "channel_layout": channel_layout,
        "bit_depth": bit_depth,
        "audio_codec": codec,
        "bit_rate": int(fmt["bit_rate"]) if fmt.get("bit_rate") else None,
        "encoder": safe_str(encoder) if encoder else None,
        "creation_time": creation_time,
        "acoustics": metadata_sections["acoustics"],
        "spectrogram": {
            "time_bins": t_cols,
            "mel_bins": 32,
            "duration_analyzed_sec": round(min(duration, 240.0), 3),
            "matrix_time_major_db": spec_cols,
            "waveform_envelope": waveform_env,
        },
        "observations": indicators,
        "indicators": indicators,
        "metadata_classification": metadata_status,
        "metadata_sections": metadata_sections,
        "forensic_summary": summary,
        "evidence_preservation": {
            "evidence_id": ws.evidence_id,
            "original_filename": ws.original_path.name,
            "original_sha256": ws.original_sha256,
            "working_copy_sha256": ws.working_copy_sha256,
            "original_after_sha256": orig_after,
            "original_modified": not orig_ok,
            "working_copy_verified": ws.hashes_match,
            "started_at_utc": ws.started_at_utc,
            "completed_at_utc": utc_now_iso(),
        },
        "limitations": [
            "Acoustic properties (noise floor, clipping, spectral rolloff, discontinuities) are distinct from synthetic voice AI classification.",
            "Normal noise reduction, room acoustics edits, or telephony compression do NOT prove deepfake cloning.",
        ],
    }
