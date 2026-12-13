from __future__ import annotations

import io
import math
import threading
import warnings
from typing import Any

import cv2
import exifread
import numpy as np
from PIL import Image, JpegImagePlugin, UnidentifiedImageError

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

# Guard against decompression bombs
Image.MAX_IMAGE_PIXELS = 40_000_000

AI_SOFTWARE_MARKERS = (
    "stable diffusion",
    "automatic1111",
    "comfyui",
    "midjourney",
    "dall-e",
    "dalle",
    "firefly",
    "novelai",
    "invokeai",
    "flux",
)

EDITING_SOFTWARE_MARKERS = (
    "photoshop",
    "gimp",
    "lightroom",
    "snapseed",
    "affinity",
    "pixelmator",
    "canva",
    "paint.net",
)

MODE_BIT_DEPTH = {
    "1": 1,
    "L": 8,
    "P": 8,
    "RGB": 24,
    "RGBA": 32,
    "CMYK": 32,
    "YCbCr": 24,
    "LAB": 24,
    "HSV": 24,
    "I": 32,
    "F": 32,
    "I;16": 16,
    "I;16L": 16,
    "I;16B": 16,
}

# Standard Annex K IJG luminance table for Q=50 quality approximation
_IJG_STD_LUM_50 = np.array(
    [
        [16, 11, 10, 16, 24, 40, 51, 61],
        [12, 12, 14, 19, 26, 58, 60, 55],
        [14, 13, 16, 24, 40, 57, 69, 56],
        [14, 17, 22, 29, 51, 87, 80, 62],
        [18, 22, 37, 56, 68, 109, 103, 77],
        [24, 35, 55, 64, 81, 104, 113, 92],
        [49, 64, 78, 87, 103, 121, 120, 101],
        [72, 92, 95, 98, 112, 100, 103, 99],
    ],
    dtype=np.float64,
)


def _ratio_to_float(val: Any) -> float | None:
    if hasattr(val, "num") and hasattr(val, "den"):
        return float(val.num) / float(val.den) if val.den else None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _gps_dms_to_decimal(values: list[Any], ref: str | None) -> float | None:
    if not values or len(values) < 3:
        return None
    d = _ratio_to_float(values[0])
    m = _ratio_to_float(values[1])
    s = _ratio_to_float(values[2])
    if d is None or m is None or s is None:
        return None
    decimal = d + m / 60.0 + s / 3600.0
    if ref and ref.upper() in ("S", "W"):
        decimal = -abs(decimal)
    return round(decimal, 6)


def _parse_gps_ifd(tags: dict[str, Any]) -> dict[str, Any] | None:
    lat_tag = tags.get("GPS GPSLatitude")
    lat_ref = safe_str(tags["GPS GPSLatitudeRef"]) if "GPS GPSLatitudeRef" in tags else None
    lon_tag = tags.get("GPS GPSLongitude")
    lon_ref = safe_str(tags["GPS GPSLongitudeRef"]) if "GPS GPSLongitudeRef" in tags else None
    if not lat_tag or not lon_tag:
        return None
    lat = _gps_dms_to_decimal(getattr(lat_tag, "values", []), lat_ref)
    lon = _gps_dms_to_decimal(getattr(lon_tag, "values", []), lon_ref)
    if lat is None or lon is None:
        return None
    alt_tag = tags.get("GPS GPSAltitude")
    alt_vals = getattr(alt_tag, "values", []) if alt_tag else []
    alt_m = _ratio_to_float(alt_vals[0]) if alt_vals else None
    return {
        "latitude": lat,
        "longitude": lon,
        "altitude_m": round(alt_m, 2) if alt_m is not None else None,
        "map_datum": safe_str(tags["GPS GPSMapDatum"]) if "GPS GPSMapDatum" in tags else None,
        "timestamp": safe_str(tags["GPS GPSTimeStamp"]) if "GPS GPSTimeStamp" in tags else None,
    }


def _estimate_jpeg_quality(q_table_flat: list[int]) -> int | None:
    if len(q_table_flat) != 64:
        return None
    arr = np.array(q_table_flat, dtype=np.float64).reshape((8, 8))
    ratios = np.mean(arr / np.maximum(_IJG_STD_LUM_50, 1.0)) * 100.0
    if ratios <= 100.0:
        q = round((200.0 - ratios) / 2.0)
    else:
        q = round(5000.0 / ratios) if ratios > 0 else 100
    return max(1, min(100, q))


def _compute_ela_and_local_stats(rgb_arr: np.ndarray, is_jpeg: bool) -> dict[str, Any]:
    """Compute in-memory Error Level Analysis residuals and spatial 4x4 noise/sharpness stats."""
    h, w, _ = rgb_arr.shape
    scale_arr = rgb_arr
    if max(h, w) > 1024:
        scale = 1024.0 / float(max(h, w))
        scale_arr = cv2.resize(
            rgb_arr, (max(16, int(w * scale)), max(16, int(h * scale))), interpolation=cv2.INTER_AREA
        )

    pil_work = Image.fromarray(scale_arr, mode="RGB")
    buf = io.BytesIO()
    pil_work.save(buf, format="JPEG", quality=90, subsampling=0)
    buf.seek(0)
    with Image.open(buf) as recomp:
        recomp_arr = np.asarray(recomp.convert("RGB"), dtype=np.float32)

    diff = np.abs(scale_arr.astype(np.float32) - recomp_arr)
    gray_diff = np.mean(diff, axis=2)

    mean_res = float(np.mean(gray_diff))
    std_res = float(np.std(gray_diff))
    p99_res = float(np.percentile(gray_diff, 99))
    max_res = float(np.max(gray_diff))

    # 4x4 block analysis for ELA uniformity, local noise variance, and local sharpness
    gh, gw = gray_diff.shape
    gray_src = cv2.cvtColor(scale_arr, cv2.COLOR_RGB2GRAY).astype(np.float32)
    med_blur = cv2.medianBlur(gray_src.astype(np.uint8), 3).astype(np.float32)
    high_pass = np.abs(gray_src - med_blur)
    lap_map = np.abs(cv2.Laplacian(gray_src, cv2.CV_32F))

    ela_patch_means: list[float] = []
    noise_patch_stds: list[float] = []
    sharp_patch_vars: list[float] = []

    if gh >= 32 and gw >= 32:
        bh, bw = gh // 4, gw // 4
        for r in range(4):
            for c in range(4):
                ys, ye = r * bh, (r + 1) * bh if r < 3 else gh
                xs, xe = c * bw, (c + 1) * bw if c < 3 else gw
                ela_patch_means.append(float(np.mean(gray_diff[ys:ye, xs:xe])))
                noise_patch_stds.append(float(np.std(high_pass[ys:ye, xs:xe])))
                sharp_patch_vars.append(float(np.var(lap_map[ys:ye, xs:xe])))

    ela_med = float(np.median(ela_patch_means)) if ela_patch_means else 0.0
    ela_max_ratio = (float(max(ela_patch_means)) / max(ela_med, 0.25)) if ela_patch_means else 1.0
    noise_mean = float(np.mean(noise_patch_stds)) if noise_patch_stds else 0.0
    noise_cv = (float(np.std(noise_patch_stds)) / max(noise_mean, 0.25)) if noise_patch_stds else 0.0
    sharp_mean = float(np.mean(sharp_patch_vars)) if sharp_patch_vars else 0.0
    sharp_cv = (float(np.std(sharp_patch_vars)) / max(sharp_mean, 1.0)) if sharp_patch_vars else 0.0

    # JPEG 8x8 block boundary energy ratio vs interior pixel diff
    blockiness_ratio = 1.0
    if is_jpeg and gh >= 32 and gw >= 32:
        row_diffs = np.abs(np.diff(gray_src, axis=0))
        bd_rows = row_diffs[7::8, :]
        in_rows = np.delete(row_diffs, slice(7, None, 8), axis=0)
        if bd_rows.size > 0 and in_rows.size > 0:
            blockiness_ratio = float(np.mean(bd_rows) / max(float(np.mean(in_rows)), 0.1))

    # Resampling 2nd-derivative periodicity along center crop
    resampling_peak_score = 0.0
    if gh >= 48 and gw >= 48:
        d2 = np.mean(np.abs(gray_src[2:, :] - 2.0 * gray_src[1:-1, :] + gray_src[:-2, :]), axis=1)
        d2_zero = d2 - np.mean(d2)
        if float(np.std(d2_zero)) > 1e-4:
            acf = np.correlate(d2_zero, d2_zero, mode="full")[len(d2_zero) - 1 :]
            acf = acf / max(acf[0], 1e-6)
            lags = acf[2 : min(16, len(acf))]
            if lags.size > 0:
                resampling_peak_score = float(np.max(np.abs(lags)))

    # Color channel residual correlation (R-G and G-B on high-pass texture)
    hp_r = np.abs(scale_arr[:, :, 0].astype(np.float32) - cv2.medianBlur(scale_arr[:, :, 0], 3))
    hp_g = np.abs(scale_arr[:, :, 1].astype(np.float32) - cv2.medianBlur(scale_arr[:, :, 1], 3))
    hp_b = np.abs(scale_arr[:, :, 2].astype(np.float32) - cv2.medianBlur(scale_arr[:, :, 2], 3))
    rg_corr = 1.0
    gb_corr = 1.0
    if float(np.std(hp_r)) > 1e-4 and float(np.std(hp_g)) > 1e-4:
        rg_corr = float(np.corrcoef(hp_r.ravel(), hp_g.ravel())[0, 1])
    if float(np.std(hp_g)) > 1e-4 and float(np.std(hp_b)) > 1e-4:
        gb_corr = float(np.corrcoef(hp_g.ravel(), hp_b.ravel())[0, 1])
    if math.isnan(rg_corr):
        rg_corr = 1.0
    if math.isnan(gb_corr):
        gb_corr = 1.0

    return {
        "ela": {
            "recompression_quality": 90,
            "mean_residual": round(mean_res, 3),
            "std_residual": round(std_res, 3),
            "p99_residual": round(p99_res, 3),
            "max_residual": round(max_res, 3),
            "region_max_to_median_ratio": round(ela_max_ratio, 3),
            "grid_4x4_means": [round(x, 2) for x in ela_patch_means],
        },
        "blockiness_ratio": round(blockiness_ratio, 3),
        "noise_distribution": {
            "mean_highpass_std": round(noise_mean, 3),
            "region_cv": round(noise_cv, 3),
            "grid_4x4_stds": [round(x, 2) for x in noise_patch_stds],
        },
        "sharpness_distribution": {
            "mean_laplacian_var": round(sharp_mean, 2),
            "region_cv": round(sharp_cv, 3),
        },
        "resampling_periodicity_score": round(resampling_peak_score, 3),
        "color_channel_correlation": {
            "rg_highpass_corr": round(rg_corr, 3),
            "gb_highpass_corr": round(gb_corr, 3),
        },
    }


def run_deep_image_forensics(
    *,
    ws: EvidenceWorkspace,
    detected_mime: str,
    extension_mismatch: bool,
    claimed_extension: str | None,
    decoder_supported: bool = True,
    support_note: str | None = None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    """Execute complete Phase 6 image digital forensics on an isolated working copy."""
    check_cancelled(cancel_event)
    stat = ws.original_path.stat()
    tool_versions = collect_tool_versions()
    indicators: list[dict[str, Any]] = []

    if not decoder_supported:
        indicators.append(
            make_indicator(
                name="Unsupported Image Container / Decoder",
                code="UNSUPPORTED_IMAGE_DECODER",
                observed_value=detected_mime,
                explanation=support_note
                or f"Image format ({detected_mime}) requires an additional decoder not installed in the runtime.",
                severity="INFO",
                reliability="HIGH",
                limitations="No raster or EXIF inspection performed because decoder is unavailable.",
            )
        )
        summary = build_epistemic_forensic_summary(
            indicators=indicators,
            metadata_status="UNSUPPORTED",
            decoder_supported=False,
        )
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "UNSUPPORTED_IMAGE_DECODER",
            "error": support_note or f"Format {detected_mime} is unsupported by active decoders",
            "engine_version": ENGINE_VERSION,
            "tool_versions": tool_versions,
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
            "forensic_summary": summary,
            "indicators": indicators,
            "observations": indicators,
            "metadata_classification": "UNSUPPORTED",
            "metadata_fields": {},
            "limitations": [
                support_note or "Required container decoder is not installed.",
                "Format limitation is NOT evidence of manipulation.",
            ],
        }

    if extension_mismatch:
        indicators.append(
            make_indicator(
                name="File Extension / Signature Mismatch",
                code="EXTENSION_MIME_MISMATCH",
                observed_value=f"{claimed_extension or 'none'} vs {detected_mime}",
                explanation=f"Detected file signature ({detected_mime}) differs from extension ({claimed_extension or 'none'}).",
                severity="MEDIUM",
                reliability="HIGH",
                limitations="Extension mismatches often occur when downloaders strip or rename URLs without altering pixels.",
            )
        )

    width = height = n_frames = 0
    color_mode = img_format = ""
    is_animated = False
    has_icc = False
    icc_desc: str | None = None
    jpeg_subsampling: str | None = None
    jpeg_progressive: bool | None = None
    q_tables_info: dict[str, Any] = {}
    bit_depth: int | None = None
    png_text: dict[str, str] = {}
    png_interlaced: bool | None = None
    xmp_present = False
    sharpness_lap_var: float | None = None
    rgb_arr: np.ndarray | None = None

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(ws.working_copy_path) as probe_img:
                probe_img.verify()
            with Image.open(ws.working_copy_path) as img:
                width, height = img.size
                color_mode = img.mode
                img_format = img.format or ""
                n_frames = int(getattr(img, "n_frames", 1) or 1)
                is_animated = bool(getattr(img, "is_animated", False))
                bit_depth = MODE_BIT_DEPTH.get(color_mode)

                icc_bytes = img.info.get("icc_profile")
                has_icc = bool(icc_bytes)
                if isinstance(icc_bytes, bytes) and len(icc_bytes) >= 128:
                    icc_desc = safe_str(icc_bytes[12:36].decode("latin-1", errors="ignore"), 64) or "ICC Profile"

                if img_format.upper() == "JPEG":
                    sub_val = JpegImagePlugin.get_sampling(img)
                    jpeg_subsampling = {0: "4:4:4", 1: "4:2:2", 2: "4:2:0"}.get(int(sub_val), str(sub_val))
                    jpeg_progressive = bool(img.info.get("progressive", False) or img.info.get("progression", False))
                    qtables = getattr(img, "quantization", None)
                    if isinstance(qtables, dict) and qtables:
                        q_est = _estimate_jpeg_quality(list(qtables.get(0, [])))
                        q_tables_info = {
                            "table_count": len(qtables),
                            "table_ids": [int(k) for k in qtables],
                            "estimated_quality": q_est,
                            "luminance_means": round(float(np.mean(qtables[0])), 2) if 0 in qtables else None,
                        }
                elif img_format.upper() == "PNG":
                    png_interlaced = bool(img.info.get("interlace", 0))

                if hasattr(img, "info") and isinstance(img.info, dict):
                    for k, v in img.info.items():
                        kl = str(k).lower()
                        if "xmp" in kl:
                            xmp_present = True
                        if kl in (
                            "parameters",
                            "prompt",
                            "workflow",
                            "software",
                            "comment",
                            "description",
                            "xml:com.adobe.xmp",
                            "author",
                        ):
                            png_text[str(k)] = safe_str(v, 400)

                rgb_img = img.convert("RGB")
                rgb_arr = np.asarray(rgb_img, dtype=np.uint8)
                gray_small = rgb_img.copy()
                if max(gray_small.size) > 512:
                    gray_small.thumbnail((512, 512), Image.Resampling.BILINEAR)
                gray_arr = cv2.cvtColor(np.asarray(gray_small), cv2.COLOR_RGB2GRAY)
                sharpness_lap_var = round(float(cv2.Laplacian(gray_arr, cv2.CV_64F).var()), 2)
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "OVERSIZED_IMAGE_DIMENSIONS",
            "error": f"Image exceeds safe pixel ceiling: {exc}",
            "engine_version": ENGINE_VERSION,
            "file_name": ws.original_path.name,
            "mime_type": detected_mime,
            "file_size": stat.st_size,
            "sha256": ws.original_sha256,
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
            "observations": indicators,
            "metadata_classification": "INVALID",
        }
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        orig_ok, orig_after = ws.verify_original_untouched()
        return {
            "valid": False,
            "error_code": "CORRUPTED_IMAGE",
            "error": f"Unable to decode image safely: {exc}",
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
            "metadata_classification": "INVALID",
        }

    check_cancelled(cancel_event)

    # Full EXIF IFD parse via exifread (read-only on working copy)
    exif_summary: dict[str, Any] = {}
    exif_tags_count = 0
    thumb_info: dict[str, Any] = {"present": False}
    gps_sensitive: dict[str, Any] | None = None
    with ws.working_copy_path.open("rb") as f:
        tags = exifread.process_file(f, details=True)
        raw_thumb = tags.pop("JPEGThumbnail", None)
        exif_tags_count = len(tags)
        tag_map = {
            "camera_make": "Image Make",
            "camera_model": "Image Model",
            "software": "Image Software",
            "orientation": "Image Orientation",
            "modified_at_exif": "Image DateTime",
            "created_at_exif": "EXIF DateTimeOriginal",
            "digitized_at_exif": "EXIF DateTimeDigitized",
            "lens_make": "EXIF LensMake",
            "lens_model": "EXIF LensModel",
            "exposure_time": "EXIF ExposureTime",
            "aperture": "EXIF FNumber",
            "iso": "EXIF ISOSpeedRatings",
            "focal_length": "EXIF FocalLength",
            "flash": "EXIF Flash",
            "white_balance": "EXIF WhiteBalance",
            "exif_width": "EXIF ExifImageWidth",
            "exif_height": "EXIF ExifImageLength",
        }
        for norm_k, exif_k in tag_map.items():
            if exif_k in tags:
                exif_summary[norm_k] = safe_str(tags[exif_k], 160)

        gps_sensitive = _parse_gps_ifd(tags)
        if isinstance(raw_thumb, (bytes, bytearray)) and len(raw_thumb) > 32:
            try:
                with Image.open(io.BytesIO(raw_thumb)) as t_img:
                    tw, th = t_img.size
                thumb_info = {"present": True, "byte_size": len(raw_thumb), "width": tw, "height": th}
            except (UnidentifiedImageError, OSError):
                thumb_info = {"present": True, "byte_size": len(raw_thumb), "width": None, "height": None}

    # Signal & Pixel Forensics
    signal_stats = _compute_ela_and_local_stats(rgb_arr, is_jpeg=(img_format.upper() == "JPEG"))

    # Indicator Evaluations
    combined_software = " ".join([exif_summary.get("software", ""), *png_text.values()]).lower()
    for marker in AI_SOFTWARE_MARKERS:
        if marker in combined_software:
            indicators.append(
                make_indicator(
                    name="AI Generator Tool Metadata Marker",
                    code="AI_GENERATOR_METADATA_TAG",
                    observed_value=marker,
                    explanation=f"Embedded metadata explicitly references generative AI toolchain ('{marker}').",
                    severity="HIGH",
                    reliability="HIGH",
                    limitations="Metadata tags can be stripped or edited cleanly; tag presence suggests AI tooling workflow.",
                )
            )
            break

    for marker in EDITING_SOFTWARE_MARKERS:
        if marker in combined_software:
            indicators.append(
                make_indicator(
                    name="Post-Processing Software Signature",
                    code="EDITING_SOFTWARE_METADATA",
                    observed_value=marker,
                    explanation=f"Container software tags indicate editing or export tool ('{marker}').",
                    severity="LOW",
                    reliability="MEDIUM",
                    limitations="Legitimate photography workflows routinely save via Lightroom/Photoshop without manipulation.",
                )
            )
            break

    metadata_inconsistent = False
    if not exif_summary.get("camera_make") and not exif_summary.get("camera_model"):
        indicators.append(
            make_indicator(
                name="Absent Camera Hardware EXIF",
                code="NO_CAMERA_EXIF",
                observed_value="Absent",
                explanation="Camera make/model EXIF tags are absent; typical for social platforms, screenshots, web exports, or synthetic media.",
                severity="INFO",
                reliability="HIGH",
                limitations="Missing EXIF alone NEVER establishes manipulation or AI generation.",
            )
        )

    dt_orig = exif_summary.get("created_at_exif")
    dt_mod = exif_summary.get("modified_at_exif")
    if dt_orig and dt_mod and dt_orig > dt_mod:
        metadata_inconsistent = True
        indicators.append(
            make_indicator(
                name="EXIF Timestamp Chronology Inversion",
                code="EXIF_TIMESTAMP_INVERSION",
                observed_value=f"Original {dt_orig} > Modified {dt_mod}",
                explanation=f"EXIF DateTimeOriginal ({dt_orig}) is chronologically later than Image DateTime ({dt_mod}).",
                severity="MEDIUM",
                reliability="MEDIUM",
                limitations="Camera clock drift or manual timezone edits can also cause timestamp anomalies.",
            )
        )

    if exif_summary.get("exif_width") and exif_summary.get("exif_height"):
        try:
            ew, eh = int(exif_summary["exif_width"]), int(exif_summary["exif_height"])
            if ew > 0 and eh > 0 and sorted((ew, eh)) != sorted((width, height)):
                metadata_inconsistent = True
                indicators.append(
                    make_indicator(
                        name="EXIF vs Raster Dimension Mismatch",
                        code="EXIF_DIMENSION_MISMATCH",
                        observed_value=f"EXIF {ew}x{eh} vs Raster {width}x{height}",
                        explanation=f"EXIF recorded dimensions ({ew}x{eh}) differ from pixel raster ({width}x{height}), indicating post-capture resize or crop.",
                        severity="MEDIUM",
                        reliability="HIGH",
                        limitations="Web resizers sometimes preserve original camera EXIF dimensions while downscaling pixels.",
                    )
                )
        except ValueError:
            pass

    if thumb_info.get("present") and thumb_info.get("width") and thumb_info.get("height") and height > 0:
        main_ratio = width / float(height)
        t_ratio = float(thumb_info["width"]) / float(thumb_info["height"])
        if abs(main_ratio - t_ratio) > 0.12:
            metadata_inconsistent = True
            indicators.append(
                make_indicator(
                    name="Embedded EXIF Thumbnail Aspect Mismatch",
                    code="EXIF_THUMBNAIL_MISMATCH",
                    observed_value=f"Thumb {thumb_info['width']}x{thumb_info['height']} vs Main {width}x{height}",
                    explanation="Embedded EXIF JPEG thumbnail aspect ratio deviates materially from the main image raster (possible crop without thumbnail refresh).",
                    severity="MEDIUM",
                    reliability="MEDIUM",
                    limitations="Some mobile OS editors crop main pixels lazily while retaining original container thumbnails.",
                )
            )

    ela_stats = signal_stats["ela"]
    if ela_stats["region_max_to_median_ratio"] >= 2.25 and ela_stats["std_residual"] >= 2.0:
        indicators.append(
            make_indicator(
                name="Error Level Analysis (ELA) Regional Residual Variance",
                code="ELA_REGIONAL_VARIANCE",
                observed_value=f"max/med={ela_stats['region_max_to_median_ratio']}x (mean={ela_stats['mean_residual']})",
                explanation="Localized recompression error residuals vary notably across 4x4 image regions at JPEG Q=90.",
                severity="MEDIUM" if ela_stats["region_max_to_median_ratio"] >= 3.2 else "LOW",
                reliability="LOW",
                limitations="ELA is NOT proof of tampering; flat skies vs detailed edges, PNG-to-JPEG conversion, and multi-generation saves alter residuals.",
            )
        )

    noise_cv = signal_stats["noise_distribution"]["region_cv"]
    if noise_cv >= 0.85 and width >= 128 and height >= 128:
        indicators.append(
            make_indicator(
                name="Localized High-Pass Noise Inconsistency",
                code="LOCAL_NOISE_INCONSISTENCY",
                observed_value=f"region_cv={noise_cv}",
                explanation="Spatial high-frequency sensor/compression noise varies strongly between sub-regions.",
                severity="MEDIUM" if noise_cv >= 1.25 else "LOW",
                reliability="MEDIUM",
                limitations="Strong bokeh/depth-of-field blur or mixed indoor lighting can create genuine noise variance.",
            )
        )

    if signal_stats["resampling_periodicity_score"] >= 0.48 and width >= 128 and height >= 128:
        indicators.append(
            make_indicator(
                name="Interpolation / Resampling Periodicity Cue",
                code="RESAMPLING_PERIODICITY_CUE",
                observed_value=f"acf_peak={signal_stats['resampling_periodicity_score']}",
                explanation="Second-difference spatial autocorrelation indicates periodic resampling or scaling.",
                severity="LOW",
                reliability="LOW",
                limitations="Standard platform thumbnailing/resizing creates resampling periodicity without malicious splicing.",
            )
        )

    # Structured 9-section Metadata Explorer payload with explicit field status
    def _opt(val: Any, source: str = "EXIF") -> dict[str, Any]:
        return field_entry("EXTRACTED", val, source=source) if val not in (None, "") else field_entry("MISSING", None, reason="Not present in file container")

    metadata_status = "INCONSISTENT" if metadata_inconsistent else ("CONSISTENT" if exif_tags_count > 0 or bool(png_text) else "ABSENT")
    gps_public = {
        "has_gps_tags": gps_sensitive is not None,
        "status": field_entry(
            "EXTRACTED" if gps_sensitive else "MISSING",
            "Coordinates present (authorization required for readout)" if gps_sensitive else None,
            source="EXIF GPS IFD" if gps_sensitive else None,
            reason=None if gps_sensitive else "No GPS tags embedded",
        ),
    }

    metadata_sections = {
        "general": {
            "file_name": field_entry("EXTRACTED", ws.original_path.name, source="Upload"),
            "mime_type": field_entry("EXTRACTED", detected_mime, source="Magic Bytes"),
            "container_format": field_entry("EXTRACTED", img_format, source="Pillow"),
            "file_size_bytes": field_entry("EXTRACTED", stat.st_size, source="Filesystem"),
            "width": field_entry("EXTRACTED", width, source="Raster"),
            "height": field_entry("EXTRACTED", height, source="Raster"),
            "aspect_ratio": field_entry("EXTRACTED", sanitize_gcd_aspect_ratio(width, height), source="Derived"),
            "color_mode": field_entry("EXTRACTED", color_mode, source="Raster"),
            "bit_depth": _opt(bit_depth, source="Raster Mode"),
            "frame_count": field_entry("EXTRACTED", n_frames, source="Container"),
            "is_animated": field_entry("EXTRACTED", is_animated, source="Container"),
            "fs_created_at": field_entry("EXTRACTED", utc_now_iso(), source="Ingestion Timestamp"),
        },
        "camera": {
            "make": _opt(exif_summary.get("camera_make")),
            "model": _opt(exif_summary.get("camera_model")),
            "lens_make": _opt(exif_summary.get("lens_make")),
            "lens_model": _opt(exif_summary.get("lens_model")),
            "exposure_time": _opt(exif_summary.get("exposure_time")),
            "aperture_fnumber": _opt(exif_summary.get("aperture")),
            "iso_speed": _opt(exif_summary.get("iso")),
            "focal_length": _opt(exif_summary.get("focal_length")),
            "flash": _opt(exif_summary.get("flash")),
            "white_balance": _opt(exif_summary.get("white_balance")),
        },
        "software": {
            "exif_software": _opt(exif_summary.get("software")),
            "embedded_text_keys": field_entry(
                "EXTRACTED" if png_text else "MISSING",
                list(png_text.keys()) if png_text else [],
                source="PNG/Text Info",
            ),
            "embedded_text_preview": png_text,
            "xmp_present": field_entry("EXTRACTED", xmp_present, source="Container Info"),
        },
        "timestamps": {
            "exif_datetime_original": _opt(dt_orig),
            "exif_datetime_digitized": _opt(exif_summary.get("digitized_at_exif")),
            "exif_datetime_modified": _opt(dt_mod),
        },
        "exif": {
            "has_exif": field_entry("EXTRACTED", exif_tags_count > 0, source="ExifRead"),
            "tag_count": field_entry("EXTRACTED", exif_tags_count, source="ExifRead"),
            "orientation": _opt(exif_summary.get("orientation")),
            "embedded_thumbnail": field_entry("EXTRACTED" if thumb_info["present"] else "MISSING", thumb_info, source="ExifRead IFD1"),
        },
        "gps": gps_public,
        "compression": {
            "icc_profile": field_entry("EXTRACTED" if has_icc else "MISSING", icc_desc if has_icc else None, source="ICC Header"),
            "jpeg_subsampling": (
                field_entry("EXTRACTED", jpeg_subsampling, source="JPEG SOF")
                if img_format.upper() == "JPEG"
                else field_entry("UNSUPPORTED", None, reason=f"Not applicable to {img_format}")
            ),
            "jpeg_progressive": (
                field_entry("EXTRACTED", jpeg_progressive, source="JPEG SOF")
                if img_format.upper() == "JPEG"
                else field_entry("UNSUPPORTED", None, reason=f"Not applicable to {img_format}")
            ),
            "jpeg_quantization": (
                field_entry("EXTRACTED" if q_tables_info else "MISSING", q_tables_info or None, source="JPEG DQT")
                if img_format.upper() == "JPEG"
                else field_entry("UNSUPPORTED", None, reason=f"DQT applies to JPEG only ({img_format})")
            ),
            "png_interlaced": (
                field_entry("EXTRACTED", png_interlaced, source="PNG IHDR")
                if img_format.upper() == "PNG"
                else field_entry("UNSUPPORTED", None, reason=f"Not applicable to {img_format}")
            ),
            "sharpness_laplacian_var": field_entry("EXTRACTED", sharpness_lap_var, source="OpenCV"),
        },
        "signals": signal_stats,
    }

    summary = build_epistemic_forensic_summary(
        indicators=indicators,
        metadata_status=metadata_status,
        decoder_supported=True,
        has_sufficient_metadata=(exif_tags_count > 0 or bool(png_text)),
    )

    orig_ok, orig_after = ws.verify_original_untouched()

    return {
        "valid": True,
        "modality": "IMAGE",
        "engine_version": ENGINE_VERSION,
        "tool_versions": tool_versions,
        "file_name": ws.original_path.name,
        "mime_type": detected_mime,
        "file_size": stat.st_size,
        "sha256": ws.original_sha256,
        "width": width,
        "height": height,
        "aspect_ratio": sanitize_gcd_aspect_ratio(width, height),
        "color_mode": color_mode,
        "bit_depth": bit_depth,
        "format": img_format,
        "n_frames": n_frames,
        "is_animated": is_animated,
        "has_icc_profile": has_icc,
        "jpeg_subsampling": jpeg_subsampling,
        "sharpness_laplacian_var": sharpness_lap_var,
        "exif_tag_count": exif_tags_count,
        "has_exif": exif_tags_count > 0,
        "camera_make": exif_summary.get("camera_make"),
        "camera_model": exif_summary.get("camera_model"),
        "software": exif_summary.get("software"),
        "orientation": exif_summary.get("orientation"),
        "created_at_exif": dt_orig,
        "modified_at_exif": dt_mod,
        "exif": {**exif_summary, "has_gps_tags": gps_sensitive is not None},
        "embedded_text_keys": list(png_text.keys()),
        "observations": indicators,
        "indicators": indicators,
        "metadata_classification": metadata_status,
        "metadata_sections": metadata_sections,
        "sensitive_metadata": {"gps": gps_sensitive} if gps_sensitive else {},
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
            "Forensic metadata and signal checks (ELA, noise variance, DQT, resampling) are corroborative indicators, NOT proof of tampering or authenticity.",
            "Absent EXIF metadata is routinely caused by social platforms, messaging compression, screenshots, or browser stripping.",
            f"SHA-256 ({ws.original_sha256[:12]}...) verifies exact byte identity of the analyzed evidence only.",
        ],
    }
