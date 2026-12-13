from __future__ import annotations

import json
import subprocess
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np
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
    sanitize_gcd_aspect_ratio,
    utc_now_iso,
)

EDITING_SOFTWARE_MARKERS = ("premiere", "after effects", "davinci", "capcut", "lavf", "handbrake", "shotcut")


def _parse_fps(rate_str: str | None) -> float | None:
    if not rate_str:
        return None
    if "/" not in rate_str:
        try:
            v = float(rate_str)
            return round(v, 3) if v > 0 else None
        except ValueError:
            return None
    num, den = rate_str.split("/", 1)
    try:
        n, d = float(num), float(den)
        return round(n / d, 3) if d > 0 and n > 0 else None
    except ValueError:
        return None


def _run_ffprobe_json(cmd: list[str], timeout_sec: int = 25) -> dict[str, Any]:
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_sec, check=False)
        if proc.returncode != 0 or not proc.stdout.strip():
            return {"error": safe_str(proc.stderr or "ffprobe failed to parse container", 300)}
        return json.loads(proc.stdout)
    except (subprocess.SubprocessError, OSError, json.JSONDecodeError) as exc:
        return {"error": safe_str(str(exc), 300)}


def _extract_rotation_deg(v_stream: dict[str, Any]) -> int | None:
    tags = v_stream.get("tags") or {}
    if "rotate" in tags:
        try:
            return int(float(tags["rotate"]))
        except (TypeError, ValueError):
            pass
    for sd in v_stream.get("side_data_list") or []:
        if isinstance(sd, dict) and "rotation" in sd:
            try:
                return int(float(sd["rotation"]))
            except (TypeError, ValueError):
                pass
    return None


def _analyze_packets(ffprobe_bin: str, file_path: Path, duration: float) -> dict[str, Any]:
    # Bound packet inspection to first 45s or 1500 frames so multi-minute videos stay crisp
    interval = "%+45" if duration > 45.0 else "%+60"
    cmd = [
        ffprobe_bin,
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-select_streams",
        "v:0",
        "-read_intervals",
        interval,
        "-show_packets",
        "-show_entries",
        "packet=pts_time,dts_time,duration_time,flags",
        str(file_path),
    ]
    raw = _run_ffprobe_json(cmd, timeout_sec=20)
    packets = raw.get("packets") or []
    if not isinstance(packets, list) or len(packets) < 2:
        return {"packet_count_sampled": len(packets) if isinstance(packets, list) else 0}

    pts_list: list[float] = []
    keyframe_pts: list[float] = []
    for pkt in packets[:1500]:
        if not isinstance(pkt, dict):
            continue
        ts_raw = pkt.get("pts_time") or pkt.get("dts_time")
        if ts_raw is not None:
            try:
                ts = float(ts_raw)
                pts_list.append(ts)
                if "K" in str(pkt.get("flags") or ""):
                    keyframe_pts.append(ts)
            except (TypeError, ValueError):
                pass

    pts_list.sort()
    deltas = np.diff(pts_list) if len(pts_list) >= 3 else np.array([])
    valid_deltas = deltas[deltas > 0]
    delta_cov = (
        float(np.std(valid_deltas) / max(float(np.mean(valid_deltas)), 1e-6))
        if valid_deltas.size >= 3
        else 0.0
    )

    kf_intervals = np.diff(sorted(keyframe_pts)) if len(keyframe_pts) >= 2 else np.array([])
    return {
        "packet_count_sampled": len(packets),
        "pts_delta_mean_sec": round(float(np.mean(valid_deltas)), 5) if valid_deltas.size > 0 else None,
        "pts_delta_cov": round(delta_cov, 4),
        "is_variable_frame_timing": bool(delta_cov > 0.12),
        "keyframe_count_sampled": len(keyframe_pts),
        "keyframe_interval_avg_sec": round(float(np.mean(kf_intervals)), 3) if kf_intervals.size > 0 else None,
        "keyframe_interval_std_sec": round(float(np.std(kf_intervals)), 3) if kf_intervals.size > 0 else None,
        "keyframe_timestamps_sample": [round(x, 3) for x in keyframe_pts[:25]],
    }


def run_deep_video_forensics(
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
    timeline: list[dict[str, Any]] = []

    if extension_mismatch:
        indicators.append(
            make_indicator(
                name="File Extension / Container Signature Mismatch",
                code="EXTENSION_MIME_MISMATCH",
                observed_value=f"{claimed_extension or 'none'} vs {detected_mime}",
                explanation=f"Video container bytes ({detected_mime}) differ from extension ({claimed_extension or 'none'}).",
                severity="MEDIUM",
                reliability="HIGH",
                limitations="Containers are occasionally renamed without re-encoding pixels.",
            )
        )

    probe = _run_ffprobe_json(
        [ffprobe_bin, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(ws.working_copy_path)]
    )
    if "error" in probe:
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "INVALID_OR_CORRUPTED_VIDEO",
            "error": f"Failed to probe video container: {probe['error']}",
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
            "timeline": timeline,
        }

    streams = probe.get("streams") or []
    fmt = probe.get("format") or {}
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    if not v_stream:
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "NO_VIDEO_STREAM",
            "error": "Container contains no valid video stream",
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
            "timeline": timeline,
        }

    duration = float(fmt.get("duration") or v_stream.get("duration") or 0.0)
    width = int(v_stream.get("width") or 0)
    height = int(v_stream.get("height") or 0)
    avg_fps = _parse_fps(v_stream.get("avg_frame_rate"))
    r_fps = _parse_fps(v_stream.get("r_frame_rate"))
    fps = avg_fps or r_fps
    v_codec = v_stream.get("codec_name")
    pix_fmt = v_stream.get("pix_fmt")
    color_space = v_stream.get("color_space")
    color_range = v_stream.get("color_range")
    dar = v_stream.get("display_aspect_ratio") or sanitize_gcd_aspect_ratio(width, height)
    sar = v_stream.get("sample_aspect_ratio")
    rotation = _extract_rotation_deg(v_stream)
    tags = fmt.get("tags") or {}
    v_tags = v_stream.get("tags") or {}
    encoder = tags.get("encoder") or v_tags.get("encoder")
    creation_time = tags.get("creation_time") or v_tags.get("creation_time")
    declared_nb_frames_raw = v_stream.get("nb_frames")
    declared_nb_frames = int(declared_nb_frames_raw) if str(declared_nb_frames_raw or "").isdigit() else None

    pkt_info = _analyze_packets(ffprobe_bin, ws.working_copy_path, duration)

    if encoder and any(m in str(encoder).lower() for m in EDITING_SOFTWARE_MARKERS):
        indicators.append(
            make_indicator(
                name="Container Encoder Signature",
                code="TRANSCODED_OR_EDITED_CONTAINER",
                observed_value=safe_str(encoder),
                explanation=f"Container encoder tag identifies encoding/transcoding tool ({safe_str(encoder)}).",
                severity="INFO",
                reliability="HIGH",
                limitations="Standard platform uploads and ffmpeg exports write Lavf/encoder tags cleanly without tampering.",
            )
        )

    if duration <= 0.3:
        indicators.append(
            make_indicator(
                name="Very Short Video Duration",
                code="SHORT_VIDEO_DURATION",
                observed_value=f"{duration:.3f}s",
                explanation=f"Video duration ({duration:.2f}s) limits temporal window consistency analysis.",
                severity="MEDIUM",
                reliability="HIGH",
                limitations="Short clips contain insufficient motion context for long-range temporal comparisons.",
            )
        )

    if not a_stream:
        indicators.append(
            make_indicator(
                name="Absent Audio Stream",
                code="NO_AUDIO_TRACK",
                observed_value="Absent",
                explanation="Video container has no audio stream; audio-visual synchronization checks are unavailable.",
                severity="INFO",
                reliability="HIGH",
                limitations="Screen captures, muted social exports, and silent cameras omit audio tracks.",
            )
        )
    else:
        try:
            v_start = float(v_stream.get("start_time") or 0.0)
            a_start = float(a_stream.get("start_time") or 0.0)
            av_delta = abs(v_start - a_start)
            if av_delta > 0.18:
                indicators.append(
                    make_indicator(
                        name="Audio/Video Stream Start Offset",
                        code="AV_SYNC_START_OFFSET",
                        observed_value=f"{av_delta:.3f}s",
                        explanation=f"Video start_time ({v_start:.3f}s) and audio start_time ({a_start:.3f}s) diverge by {av_delta:.3f}s.",
                        severity="LOW",
                        reliability="MEDIUM",
                        limitations="Some streaming muxers shift audio pre-roll frames legitimately.",
                        timestamp_sec=0.0,
                    )
                )
        except (TypeError, ValueError):
            pass

    if avg_fps and r_fps and abs(avg_fps - r_fps) / max(r_fps, 0.1) > 0.08 or pkt_info.get("is_variable_frame_timing"):
        indicators.append(
            make_indicator(
                name="Variable Frame Rate / Timestamp Jitter",
                code="VFR_OR_TIMESTAMP_JITTER",
                observed_value=f"avg={avg_fps}, r={r_fps}, cov={pkt_info.get('pts_delta_cov')}",
                explanation="Frame timing exhibits variable intervals or mismatch between nominal and average frame rate.",
                severity="LOW",
                reliability="MEDIUM",
                limitations="Smartphones and web conferencing apps natively record variable frame rates.",
            )
        )

    # Sequential bounded OpenCV decode (up to 90 sampled frames cleanly)
    cap = cv2.VideoCapture(str(ws.working_copy_path))
    black_frames: list[dict[str, Any]] = []
    frozen_frames: list[dict[str, Any]] = []
    scene_cuts: list[dict[str, Any]] = []
    noise_jumps: list[dict[str, Any]] = []
    sampled_records: list[dict[str, Any]] = []
    actual_ocv_frames = 0
    dim_mismatch_seen = False

    if cap.isOpened():
        try:
            ocv_total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
            ocv_fps = float(cap.get(cv2.CAP_PROP_FPS) or fps or 25.0)
            if ocv_fps <= 0 or ocv_fps > 240:
                ocv_fps = fps or 25.0
            max_samples = 90
            step = max(1, (ocv_total // max_samples) if ocv_total > max_samples else 1)

            prev_gray: np.ndarray | None = None
            prev_noise_std: float | None = None
            frame_diffs: list[tuple[int, float, float]] = []
            use_sparse_seek = step > 4 and ocv_total > 120
            idx = 0

            while True:
                check_cancelled(cancel_event)
                if use_sparse_seek:
                    if len(sampled_records) >= max_samples or idx >= ocv_total:
                        break
                    cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
                ret, frame = cap.read()
                if not ret:
                    break
                actual_ocv_frames += 1

                if use_sparse_seek or ((idx % step == 0) and len(sampled_records) < max_samples):
                    fh, fw = frame.shape[:2]
                    if width > 0 and height > 0 and (fw != width or fh != height):
                        dim_mismatch_seen = True
                    ts_sec = round(float(idx) / max(ocv_fps, 1.0), 3)
                    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                    if max(fh, fw) > 360:
                        s = 360.0 / float(max(fh, fw))
                        gray_s = cv2.resize(gray, (max(16, int(fw * s)), max(16, int(fh * s))))
                    else:
                        gray_s = gray

                    mean_luma = float(np.mean(gray_s))
                    std_luma = float(np.std(gray_s))
                    med = cv2.medianBlur(gray_s, 3)
                    hp_noise_std = float(np.std(np.abs(gray_s.astype(np.float32) - med.astype(np.float32))))

                    diff_val: float | None = None
                    if prev_gray is not None and prev_gray.shape == gray_s.shape:
                        diff_val = float(np.mean(np.abs(gray_s.astype(np.float32) - prev_gray.astype(np.float32))))
                        frame_diffs.append((idx, ts_sec, diff_val))
                        if diff_val < 0.45 and std_luma >= 6.0:
                            frozen_frames.append({"frame_index": idx, "timestamp_sec": ts_sec, "mae": round(diff_val, 3)})

                    if mean_luma < 14.0 and std_luma < 7.0:
                        black_frames.append({"frame_index": idx, "timestamp_sec": ts_sec, "mean_luma": round(mean_luma, 2)})

                    if prev_noise_std is not None and min(prev_noise_std, hp_noise_std) >= 0.5:
                        ratio = max(prev_noise_std, hp_noise_std) / min(prev_noise_std, hp_noise_std)
                        if ratio >= 2.4:
                            noise_jumps.append(
                                {"frame_index": idx, "timestamp_sec": ts_sec, "noise_ratio": round(ratio, 2)}
                            )

                    sampled_records.append(
                        {
                            "frame_index": idx,
                            "timestamp_sec": ts_sec,
                            "mean_luma": round(mean_luma, 2),
                            "highpass_noise_std": round(hp_noise_std, 3),
                            "frame_diff_mae": round(diff_val, 3) if diff_val is not None else None,
                        }
                    )
                    prev_gray = gray_s
                    prev_noise_std = hp_noise_std
                idx += step if use_sparse_seek else 1
        finally:
            cap.release()

    # Scene-cut boundary detection over observed inter-sample diffs
    if len(frame_diffs) >= 4:
        diffs_arr = np.array([d[2] for d in frame_diffs], dtype=np.float64)
        mu, sd = float(np.mean(diffs_arr)), float(np.std(diffs_arr))
        threshold = max(24.0, mu + 2.75 * sd)
        for f_idx, f_ts, d_val in frame_diffs:
            if d_val > threshold:
                scene_cuts.append({"frame_index": f_idx, "timestamp_sec": f_ts, "delta_mae": round(d_val, 2)})

    if (
        not use_sparse_seek
        and declared_nb_frames
        and actual_ocv_frames > 0
        and abs(declared_nb_frames - actual_ocv_frames) > max(3, int(0.05 * declared_nb_frames))
    ):
            indicators.append(
                make_indicator(
                    name="Container Frame Count vs Decoded Frames Mismatch",
                    code="FRAME_COUNT_METADATA_MISMATCH",
                    observed_value=f"header={declared_nb_frames} vs decoded={actual_ocv_frames}",
                    explanation=f"Stream metadata declares {declared_nb_frames} frames whereas sequential decode read {actual_ocv_frames} frames.",
                    severity="MEDIUM",
                    reliability="HIGH",
                    limitations="Some VFR MP4 headers store estimated frame counts that drift from actual streams.",
                )
            )

    if dim_mismatch_seen:
        indicators.append(
            make_indicator(
                name="Mid-Stream Frame Resolution Inconsistency",
                code="MIDSTREAM_RESOLUTION_CHANGE",
                observed_value=f"Declared {width}x{height}",
                explanation="Decoded OpenCV frame dimensions differed from declared stream header dimensions.",
                severity="HIGH",
                reliability="HIGH",
                limitations="Adaptive bitrate segments concatenated cleanly without container normalization can trigger dimension shifts.",
            )
        )

    if black_frames:
        ev0 = black_frames[0]
        indicators.append(
            make_indicator(
                name="Black Frames Detected",
                code="BLACK_FRAMES_DETECTED",
                observed_value=f"{len(black_frames)} sampled frame(s)",
                explanation=f"Detected {len(black_frames)} near-black sampled frame(s) starting at {ev0['timestamp_sec']}s.",
                severity="INFO",
                reliability="HIGH",
                limitations="Fade-ins, fade-outs, and scene transitions naturally produce black frames.",
                timestamp_sec=ev0["timestamp_sec"],
            )
        )
        for bf in black_frames[:6]:
            timeline.append(
                {
                    "timestamp_sec": bf["timestamp_sec"],
                    "frame_index": bf["frame_index"],
                    "event": "Black Frame Segment",
                    "indicator": "BLACK_FRAMES_DETECTED",
                    "severity": "INFO",
                    "evidence": f"Mean luminance {bf['mean_luma']} (< 14.0 threshold)",
                    "explanation": "Low-luminance frame; common at fades/transitions or dropped frames.",
                }
            )

    if frozen_frames:
        ev0 = frozen_frames[0]
        indicators.append(
            make_indicator(
                name="Duplicate or Frozen Frame Sequence",
                code="FROZEN_OR_DUPLICATE_FRAMES",
                observed_value=f"{len(frozen_frames)} near-identical interval(s)",
                explanation=f"Detected {len(frozen_frames)} sampled interval(s) with frame-to-frame MAE < 0.45.",
                severity="LOW",
                reliability="MEDIUM",
                limitations="Static tripods, screen captures, and framerate duplication produce identical consecutive frames legitimately.",
                timestamp_sec=ev0["timestamp_sec"],
            )
        )
        for ff in frozen_frames[:6]:
            timeline.append(
                {
                    "timestamp_sec": ff["timestamp_sec"],
                    "frame_index": ff["frame_index"],
                    "event": "Frozen / Duplicate Frame",
                    "indicator": "FROZEN_OR_DUPLICATE_FRAMES",
                    "severity": "LOW",
                    "evidence": f"Inter-frame MAE = {ff['mae']} (< 0.45)",
                    "explanation": "Frame appears visually duplicated relative to previous sample.",
                }
            )

    if scene_cuts:
        ev0 = scene_cuts[0]
        indicators.append(
            make_indicator(
                name="Visual Discontinuity / Scene Boundary",
                code="ABRUPT_SCENE_BOUNDARIES",
                observed_value=f"{len(scene_cuts)} transition(s)",
                explanation=f"Detected {len(scene_cuts)} sharp visual discontinuity transition(s) across sampled frames.",
                severity="INFO",
                reliability="HIGH",
                limitations="Standard video editing cuts naturally produce high frame deltas.",
                timestamp_sec=ev0["timestamp_sec"],
            )
        )
        for sc in scene_cuts[:8]:
            timeline.append(
                {
                    "timestamp_sec": sc["timestamp_sec"],
                    "frame_index": sc["frame_index"],
                    "event": "Visual Cut / Discontinuity",
                    "indicator": "ABRUPT_SCENE_BOUNDARIES",
                    "severity": "INFO",
                    "evidence": f"Inter-sample frame MAE jump = {sc['delta_mae']}",
                    "explanation": "Abrupt visual transition / shot cut boundary.",
                }
            )

    if noise_jumps:
        ev0 = noise_jumps[0]
        indicators.append(
            make_indicator(
                name="Compression / Noise Floor Shift Across Shots",
                code="TEMPORAL_NOISE_DISCONTINUITY",
                observed_value=f"{len(noise_jumps)} boundary shift(s)",
                explanation=f"Sampled high-pass compression/noise texture shifted by >= 2.4x between sequential samples starting at {ev0['timestamp_sec']}s.",
                severity="LOW",
                reliability="LOW",
                limitations="Mixing indoor/outdoor camera shots or B-roll natively alters per-shot noise floors.",
                timestamp_sec=ev0["timestamp_sec"],
            )
        )
        for nj in noise_jumps[:6]:
            timeline.append(
                {
                    "timestamp_sec": nj["timestamp_sec"],
                    "frame_index": nj["frame_index"],
                    "event": "Compression/Noise Shift",
                    "indicator": "TEMPORAL_NOISE_DISCONTINUITY",
                    "severity": "LOW",
                    "evidence": f"High-pass noise ratio = {nj['noise_ratio']}x",
                    "explanation": "Adjacent frame segment has noticeably different high-frequency grain/compression level.",
                }
            )

    timeline.sort(key=lambda item: (float(item.get("timestamp_sec") or 0.0), int(item.get("frame_index") or 0)))

    def _opt(val: Any, src: str = "FFprobe") -> dict[str, Any]:
        return field_entry("EXTRACTED", val, source=src) if val not in (None, "") else field_entry("MISSING", None, reason="Not present in container stream")

    metadata_sections = {
        "general": {
            "file_name": field_entry("EXTRACTED", ws.original_path.name, source="Upload"),
            "mime_type": field_entry("EXTRACTED", detected_mime, source="Magic Bytes"),
            "container_format": _opt(fmt.get("format_name")),
            "file_size_bytes": field_entry("EXTRACTED", stat.st_size, source="Filesystem"),
            "duration_sec": field_entry("EXTRACTED", round(duration, 3), source="FFprobe"),
            "stream_count": field_entry("EXTRACTED", len(streams), source="FFprobe"),
            "width": field_entry("EXTRACTED", width, source="FFprobe"),
            "height": field_entry("EXTRACTED", height, source="FFprobe"),
            "display_aspect_ratio": _opt(dar),
            "sample_aspect_ratio": _opt(sar),
            "rotation_degrees": _opt(rotation, src="Stream Metadata"),
        },
        "video_stream": {
            "codec": _opt(v_codec),
            "avg_frame_rate": _opt(avg_fps),
            "r_frame_rate": _opt(r_fps),
            "pixel_format": _opt(pix_fmt),
            "color_space": _opt(color_space),
            "color_range": _opt(color_range),
            "declared_frame_count": _opt(declared_nb_frames),
            "decoded_frame_count": field_entry("EXTRACTED", actual_ocv_frames, source="OpenCV"),
            "bit_rate_bps": _opt(int(fmt["bit_rate"]) if fmt.get("bit_rate") else None),
        },
        "audio_stream": {
            "present": field_entry("EXTRACTED", a_stream is not None, source="FFprobe"),
            "codec": _opt(a_stream.get("codec_name") if a_stream else None),
            "sample_rate_hz": _opt(int(a_stream["sample_rate"]) if a_stream and a_stream.get("sample_rate") else None),
            "channels": _opt(a_stream.get("channels") if a_stream else None),
        },
        "software": {
            "encoder": _opt(encoder),
            "creation_time": _opt(creation_time),
        },
        "packets_keyframes": pkt_info,
    }

    metadata_status = "INCONSISTENT" if dim_mismatch_seen else ("CONSISTENT" if v_stream else "ABSENT")
    summary = build_epistemic_forensic_summary(
        indicators=indicators,
        metadata_status=metadata_status,
        decoder_supported=True,
        has_sufficient_metadata=bool(v_codec and duration > 0),
    )

    orig_ok, orig_after = ws.verify_original_untouched()

    return {
        "valid": True,
        "modality": "VIDEO",
        "engine_version": ENGINE_VERSION,
        "tool_versions": tool_versions,
        "file_name": ws.original_path.name,
        "mime_type": detected_mime,
        "file_size": stat.st_size,
        "sha256": ws.original_sha256,
        "duration_sec": round(duration, 3),
        "width": width,
        "height": height,
        "resolution": f"{width}x{height}" if width and height else None,
        "frame_rate": fps,
        "r_frame_rate": r_fps,
        "video_codec": v_codec,
        "pixel_format": pix_fmt,
        "color_space": color_space,
        "rotation_degrees": rotation,
        "audio_codec": a_stream.get("codec_name") if a_stream else None,
        "audio_sample_rate": int(a_stream["sample_rate"]) if a_stream and a_stream.get("sample_rate") else None,
        "bit_rate": int(fmt["bit_rate"]) if fmt.get("bit_rate") else None,
        "creation_time": creation_time,
        "encoder": safe_str(encoder) if encoder else None,
        "stream_count": len(streams),
        "decoded_frame_count": actual_ocv_frames,
        "declared_frame_count": declared_nb_frames,
        "sampled_frames": sampled_records,
        "timeline": timeline,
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
            "Video timeline checks sample bounded frames sequentially and do NOT classify normal transcoding, camera cuts, or VFR as malicious manipulation.",
            "Container tags (creation_time, encoder) are mutable and can be rewritten during benign exports.",
        ],
    }
