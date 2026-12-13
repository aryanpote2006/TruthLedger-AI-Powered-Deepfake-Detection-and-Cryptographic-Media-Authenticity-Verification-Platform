from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import torch
from PIL import Image
from scipy.optimize import minimize_scalar
from sklearn.metrics import brier_score_loss, roc_auc_score

AI_SERVICE_ROOT = Path(__file__).resolve().parent
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.config import get_settings
from models.model_manager import model_manager
from pipelines.analyzers import (
    _load_image_rgb,
    analyze_audio_file,
    analyze_image_file,
    analyze_video_file,
)

EVAL_ROOT = Path(r"D:\TruthLedgerData\eval_samples")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _compute_ece(y_true: list[int], y_prob: list[float], n_bins: int = 10) -> float | None:
    if not y_true:
        return None
    yt = np.asarray(y_true, dtype=np.float64)
    yp = np.asarray(y_prob, dtype=np.float64)
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    n = len(yt)
    for idx in range(n_bins):
        lo, hi = bins[idx], bins[idx + 1]
        if idx == n_bins - 1:
            mask = (yp >= lo) & (yp <= hi)
        else:
            mask = (yp >= lo) & (yp < hi)
        if np.any(mask):
            acc_bin = float(np.mean(yt[mask]))
            conf_bin = float(np.mean(yp[mask]))
            ece += (float(np.sum(mask)) / n) * abs(acc_bin - conf_bin)
    return round(float(ece), 4)


def _compute_metrics(records: list[dict[str, Any]]) -> dict[str, Any]:
    total = len(records)
    uncertain_count = sum(1 for r in records if r["prediction"] in ("UNCERTAIN", "UNSUPPORTED"))
    decided = [r for r in records if r["prediction"] in ("REAL", "FAKE")]

    tp = sum(1 for r in decided if r["ground_truth"] == "FAKE" and r["prediction"] == "FAKE")
    tn = sum(1 for r in decided if r["ground_truth"] == "REAL" and r["prediction"] == "REAL")
    fp = sum(1 for r in decided if r["ground_truth"] == "REAL" and r["prediction"] == "FAKE")
    fn = sum(1 for r in decided if r["ground_truth"] == "FAKE" and r["prediction"] == "REAL")

    decided_total = len(decided)
    acc_decided = (tp + tn) / decided_total if decided_total else 0.0
    acc_overall = (tp + tn) / total if total else 0.0
    precision = tp / (tp + fp) if (tp + fp) else 0.0
    recall = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) else 0.0
    fpr = fp / (fp + tn) if (fp + tn) else 0.0
    fnr = fn / (fn + tp) if (fn + tp) else 0.0
    uncertain_rate = uncertain_count / total if total else 0.0
    times = [float(r["processing_time_ms"]) for r in records if r.get("processing_time_ms") is not None]
    avg_time_ms = sum(times) / len(times) if times else 0.0
    med_time_ms = statistics.median(times) if times else 0.0
    vrams = [float(r["gpu_peak_vram_mb"]) for r in records if r.get("gpu_peak_vram_mb") is not None]
    max_vram_mb = max(vrams) if vrams else None

    y_all = [1 if r["ground_truth"] == "FAKE" else 0 for r in records if r.get("fake_probability") is not None]
    p_all = [float(r["fake_probability"]) for r in records if r.get("fake_probability") is not None]
    roc_auc: float | None = None
    brier: float | None = None
    if len(set(y_all)) == 2:
        roc_auc = round(float(roc_auc_score(y_all, p_all)), 4)
        brier = round(float(brier_score_loss(y_all, p_all)), 4)
    ece = _compute_ece(y_all, p_all, n_bins=10)

    return {
        "total_samples": total,
        "decided_samples": decided_total,
        "uncertain_samples": uncertain_count,
        "confusion_matrix": {"tp": tp, "tn": tn, "fp": fp, "fn": fn},
        "accuracy_overall": round(acc_overall, 4),
        "accuracy_on_decided": round(acc_decided, 4),
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1_score": round(f1, 4),
        "false_positive_rate": round(fpr, 4),
        "false_negative_rate": round(fnr, 4),
        "roc_auc": roc_auc,
        "brier_score": brier,
        "ece_10bin": ece,
        "uncertain_prediction_rate": round(uncertain_rate, 4),
        "avg_inference_time_ms": round(avg_time_ms, 2),
        "median_inference_time_ms": round(med_time_ms, 2),
        "max_peak_vram_mb": max_vram_mb,
    }


def _collect_image_splits() -> tuple[dict[str, list[tuple[Path, str, str]]], dict[str, Any]]:
    datasets: list[tuple[str, Path, Any]] = [
        ("eval_samples_image", EVAL_ROOT / "image", lambda p: "FAKE" if p.name.startswith("test_0_") else "REAL"),
        ("Hemg__deepfake-and-real-images", EVAL_ROOT / "Hemg__deepfake-and-real-images", lambda p: "FAKE" if "FAKE" in p.name.upper() else "REAL"),
        ("Hemg__AI-Generated-vs-Real-Images-Datasets", EVAL_ROOT / "Hemg__AI-Generated-vs-Real-Images-Datasets", lambda p: "FAKE" if "FAKE" in p.name.upper() else "REAL"),
    ]
    seen_hashes: dict[str, str] = {}
    unique_by_ds: dict[str, list[tuple[Path, str, str]]] = {}
    dups_by_ds: dict[str, int] = {}

    for ds_name, ds_dir, label_fn in datasets:
        items: list[tuple[Path, str, str]] = []
        dup_count = 0
        for p in sorted(ds_dir.glob("*")):
            if not p.is_file():
                continue
            digest = _sha256_file(p)
            gt = label_fn(p)
            if digest in seen_hashes:
                dup_count += 1
                continue
            seen_hashes[digest] = f"{ds_name}/{p.name}"
            items.append((p, gt, digest))
        unique_by_ds[ds_name] = items
        dups_by_ds[ds_name] = dup_count

    return unique_by_ds, {
        "unique_images_total": len(seen_hashes),
        "cross_dataset_sha256_duplicates_excluded": dups_by_ds,
    }


def _eval_image_profile(unique_by_ds: dict[str, list[tuple[Path, str, str]]], profile: str) -> dict[str, Any]:
    all_records: list[dict[str, Any]] = []
    face_domain_records: list[dict[str, Any]] = []
    per_dataset: dict[str, Any] = {}

    for ds_name, entries in unique_by_ds.items():
        ds_records: list[dict[str, Any]] = []
        for img_path, gt, digest in entries:
            res = analyze_image_file(img_path, detector_profile=profile)
            rec = {
                "file": img_path.name,
                "dataset": ds_name,
                "sha256": digest,
                "ground_truth": gt,
                "prediction": res.get("prediction"),
                "fake_probability": res.get("fake_probability"),
                "confidence": res.get("confidence"),
                "uncertainty_status": res.get("uncertainty_status"),
                "face_count": res.get("face_count"),
                "gpu_peak_vram_mb": res.get("gpu_peak_vram_mb"),
                "processing_time_ms": res.get("processing_time_ms", 0.0),
                "device_used": res.get("device_used"),
            }
            ds_records.append(rec)
            all_records.append(rec)
            if ds_name in ("eval_samples_image", "Hemg__deepfake-and-real-images"):
                face_domain_records.append(rec)
        per_dataset[ds_name] = _compute_metrics(ds_records)

    # Also report >=64px subset for Hemg__AI-Generated-vs-Real-Images-Datasets (excluding 32x32 CIFAKE thumbs)
    ai_gen_min64: list[dict[str, Any]] = []
    for img_path, gt, digest in unique_by_ds["Hemg__AI-Generated-vs-Real-Images-Datasets"]:
        with Image.open(img_path) as im:
            w, h = im.size
        if min(w, h) >= 64:
            match = next((r for r in all_records if r["sha256"] == digest), None)
            if match:
                ai_gen_min64.append(match)

    model_manager.unload_active()
    return {
        "profile": profile,
        "overall_deduplicated": _compute_metrics(all_records),
        "face_domain_deduplicated": _compute_metrics(face_domain_records),
        "general_ai_min64px_subset": _compute_metrics(ai_gen_min64),
        "per_dataset_deduplicated": per_dataset,
    }


def _eval_validation_temperature_calibration(face_entries: list[tuple[Path, str, str]]) -> dict[str, Any]:
    """Fit scalar temperature T on deterministic 30% validation split, verify on untouched 70% test split."""
    reals = [e for e in face_entries if e[1] == "REAL"]
    fakes = [e for e in face_entries if e[1] == "FAKE"]
    val_split = reals[: max(1, len(reals) // 3)] + fakes[: max(1, len(fakes) // 3)]
    test_split = reals[max(1, len(reals) // 3) :] + fakes[max(1, len(fakes) // 3) :]

    with model_manager.use_model("IMAGE") as lease:
        fake_idx = next(
            int(k)
            for k, v in lease.model.config.id2label.items()
            if any(c in str(v).lower() for c in lease.spec.fake_label_candidates)
        )
        real_idx = 1 - fake_idx

        def _extract_logits(subset: list[tuple[Path, str, str]]) -> tuple[np.ndarray, np.ndarray]:
            diffs: list[float] = []
            ys: list[int] = []
            for p, gt, _ in subset:
                rgb_img, _ = _load_image_rgb(p)
                inp = {k: v.to(lease.device) for k, v in lease.processor(images=rgb_img, return_tensors="pt").items()}
                with torch.no_grad():
                    logits = lease.model(**inp).logits[0].detach().cpu().float()
                diffs.append(float(logits[fake_idx].item() - logits[real_idx].item()))
                ys.append(1 if gt == "FAKE" else 0)
            return np.asarray(diffs, dtype=np.float64), np.asarray(ys, dtype=np.int64)

        val_d, val_y = _extract_logits(val_split)
        test_d, test_y = _extract_logits(test_split)

    def _sigmoid(z: np.ndarray) -> np.ndarray:
        return 1.0 / (1.0 + np.exp(-np.clip(z, -40.0, 40.0)))

    def _nll(temp: float) -> float:
        p = np.clip(_sigmoid(val_d / temp), 1e-7, 1.0 - 1.0e-7)
        return -float(np.mean(val_y * np.log(p) + (1 - val_y) * np.log(1.0 - p)))

    opt = minimize_scalar(_nll, bounds=(0.5, 5.0), method="bounded")
    best_t = round(float(opt.x), 3)

    raw_probs = _sigmoid(test_d).tolist()
    cal_probs = _sigmoid(test_d / best_t).tolist()
    model_manager.unload_active()
    return {
        "val_samples": len(val_split),
        "test_samples": len(test_split),
        "fitted_temperature_on_val": best_t,
        "test_brier_before": round(float(brier_score_loss(test_y, raw_probs)), 4),
        "test_brier_after_temp": round(float(brier_score_loss(test_y, cal_probs)), 4),
        "test_ece_before": _compute_ece(test_y.tolist(), raw_probs, n_bins=10),
        "test_ece_after_temp": _compute_ece(test_y.tolist(), cal_probs, n_bins=10),
    }


def _eval_cuda_vs_cpu_timing(sample_paths: list[Path]) -> dict[str, Any]:
    settings = get_settings()
    orig_pref = settings.ai_device
    timings: dict[str, float] = {}
    try:
        for mode in ("cuda:0", "cpu"):
            if mode.startswith("cuda") and not torch.cuda.is_available():
                continue
            settings.ai_device = "cuda" if mode.startswith("cuda") else "cpu"
            model_manager.unload_active()
            # Warmup 1 sample, measure next N samples
            analyze_image_file(sample_paths[0], detector_profile="face")
            t_list: list[float] = []
            for p in sample_paths[1:]:
                res = analyze_image_file(p, detector_profile="face")
                t_list.append(float(res["processing_time_ms"]))
            timings[f"{mode}_avg_ms"] = round(sum(t_list) / max(1, len(t_list)), 2)
    finally:
        settings.ai_device = orig_pref
        model_manager.unload_active()
    return timings


def eval_images() -> dict[str, Any]:
    unique_by_ds, integrity_info = _collect_image_splits()
    face_entries = unique_by_ds["eval_samples_image"] + unique_by_ds["Hemg__deepfake-and-real-images"]
    sample_paths = [e[0] for e in face_entries[:11]]

    return {
        "modality": "IMAGE",
        "dataset_integrity": integrity_info,
        "profiles": {
            "face_vit_dima806": _eval_image_profile(unique_by_ds, "face"),
            "general_siglip_ateeqq": _eval_image_profile(unique_by_ds, "general"),
            "auto_domain_routed": _eval_image_profile(unique_by_ds, "auto"),
        },
        "calibration_validation_split": _eval_validation_temperature_calibration(face_entries),
        "cuda_vs_cpu_benchmark": _eval_cuda_vs_cpu_timing(sample_paths),
    }


def eval_videos() -> dict[str, Any]:
    video_dir = EVAL_ROOT / "video"
    records: list[dict[str, Any]] = []
    for vid_path in sorted(video_dir.glob("*.mp4")):
        gt = "FAKE" if vid_path.name.startswith("FAKE__") else "REAL"
        res = analyze_video_file(vid_path)
        records.append({
            "file": vid_path.name,
            "ground_truth": gt,
            "prediction": res.get("prediction"),
            "fake_probability": res.get("fake_probability"),
            "temporal_fake_probability": res.get("temporal_fake_probability"),
            "spatial_fake_probability": res.get("spatial_fake_probability"),
            "confidence": res.get("confidence"),
            "uncertainty_status": res.get("uncertainty_status"),
            "face_presence_ratio": res.get("face_presence_ratio"),
            "gpu_peak_vram_mb": res.get("gpu_peak_vram_mb"),
            "processing_time_ms": res.get("processing_time_ms", 0.0),
            "device_used": res.get("device_used"),
        })
    model_manager.unload_active()
    celebdf_records = [r for r in records if "celebdf_v2" in r["file"]]
    dfd_records = [r for r in records if "dataset_" in r["file"]]
    return {
        "modality": "VIDEO",
        "overall": _compute_metrics(records),
        "per_source": {
            "celebdf_v2": _compute_metrics(celebdf_records),
            "dfd_deepfake_detection": _compute_metrics(dfd_records),
        },
        "samples": records,
    }


def eval_audio() -> dict[str, Any]:
    audio_dir = EVAL_ROOT / "audio"
    records: list[dict[str, Any]] = []
    for aud_path in sorted(audio_dir.glob("*")):
        if not aud_path.is_file():
            continue
        gt = "FAKE" if "_FAKE__" in aud_path.name else "REAL"
        res = analyze_audio_file(aud_path)
        records.append({
            "file": aud_path.name,
            "ground_truth": gt,
            "prediction": res.get("prediction"),
            "fake_probability": res.get("fake_probability"),
            "confidence": res.get("confidence"),
            "uncertainty_status": res.get("uncertainty_status"),
            "gpu_peak_vram_mb": res.get("gpu_peak_vram_mb"),
            "processing_time_ms": res.get("processing_time_ms", 0.0),
            "device_used": res.get("device_used"),
        })
    model_manager.unload_active()
    gary = [r for r in records if r["file"].startswith("garystafford_")]
    alex = [r for r in records if r["file"].startswith("alexlicuriceanu_")]
    csalt = [r for r in records if r["file"].startswith("CSALT_")]
    return {
        "modality": "AUDIO",
        "overall": _compute_metrics(records),
        "per_source": {
            "english_garystafford": _compute_metrics(gary),
            "english_alexlicuriceanu": _compute_metrics(alex),
            "english_combined": _compute_metrics(gary + alex),
            "multilingual_csalt": _compute_metrics(csalt),
        },
        "samples": records,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="TruthLedger AI evaluation benchmark")
    parser.add_argument("--modality", choices=("all", "image", "video", "audio"), default="all")
    args = parser.parse_args()

    t_start = time.perf_counter()
    out_path = Path(r"D:\TruthLedgerData\logs\ai_benchmark_report.json")
    existing: dict[str, Any] = {}
    if out_path.exists():
        try:
            existing = json.loads(out_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            existing = {}

    report: dict[str, Any] = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": model_manager.resolve_device(),
        "image": eval_images() if args.modality in ("all", "image") else existing.get("image"),
        "video": eval_videos() if args.modality in ("all", "video") else existing.get("video"),
        "audio": eval_audio() if args.modality in ("all", "audio") else existing.get("audio"),
        "total_eval_seconds": round(time.perf_counter() - t_start, 2),
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    summary: dict[str, Any] = {
        "device": report["device"],
        "total_eval_seconds": report["total_eval_seconds"],
        "report_path": str(out_path),
    }
    if report.get("image"):
        summary["image_integrity"] = report["image"].get("dataset_integrity")
        summary["image_profiles"] = {
            k: {
                "overall": v["overall_deduplicated"],
                "face_domain": v["face_domain_deduplicated"],
                "general_ai_min64": v["general_ai_min64px_subset"],
            }
            for k, v in report["image"]["profiles"].items()
        }
        summary["image_calibration"] = report["image"].get("calibration_validation_split")
        summary["image_cuda_vs_cpu"] = report["image"].get("cuda_vs_cpu_benchmark")
    if report.get("video"):
        summary["video_overall"] = report["video"].get("overall")
    if report.get("audio"):
        summary["audio_overall"] = report["audio"].get("overall")
    print(json.dumps(summary, indent=2))
