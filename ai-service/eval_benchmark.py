from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any

AI_SERVICE_ROOT = Path(__file__).resolve().parent
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from models.model_manager import model_manager  # noqa: E402
from pipelines.analyzers import analyze_audio_file, analyze_image_file, analyze_video_file  # noqa: E402


EVAL_ROOT = Path(r"D:\TruthLedgerData\eval_samples")


def _compute_metrics(records: list[dict[str, Any]]) -> dict[str, Any]:
    total = len(records)
    uncertain_count = sum(1 for r in records if r["prediction"] in ("UNCERTAIN", "UNSUPPORTED"))
    decided = [r for r in records if r["prediction"] in ("REAL", "FAKE")]

    tp = sum(1 for r in decided if r["ground_truth"] == "FAKE" and r["prediction"] == "FAKE")
    tn = sum(1 for r in decided if r["ground_truth"] == "REAL" and r["prediction"] == "REAL")
    fp = sum(1 for r in decided if r["ground_truth"] == "REAL" and r["prediction"] == "FAKE")
    fn = sum(1 for r in decided if r["ground_truth"] == "FAKE" and r["prediction"] == "REAL")

    # Also compute overall accuracy treating uncertain as non-correct on full dataset
    decided_total = len(decided)
    acc_decided = (tp + tn) / decided_total if decided_total else 0.0
    acc_overall = (tp + tn) / total if total else 0.0
    precision = tp / (tp + fp) if (tp + fp) else 0.0
    recall = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) else 0.0
    fpr = fp / (fp + tn) if (fp + tn) else 0.0
    fnr = fn / (fn + tp) if (fn + tp) else 0.0
    uncertain_rate = uncertain_count / total if total else 0.0
    avg_time_ms = sum(r["processing_time_ms"] for r in records) / total if total else 0.0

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
        "uncertain_prediction_rate": round(uncertain_rate, 4),
        "avg_inference_time_ms": round(avg_time_ms, 2),
    }


def eval_images() -> dict[str, Any]:
    datasets = {
        "Hemg__deepfake-and-real-images": EVAL_ROOT / "Hemg__deepfake-and-real-images",
        "Hemg__AI-Generated-vs-Real-Images-Datasets": EVAL_ROOT / "Hemg__AI-Generated-vs-Real-Images-Datasets",
    }
    all_records: list[dict[str, Any]] = []
    per_dataset: dict[str, Any] = {}

    for ds_name, ds_dir in datasets.items():
        ds_records: list[dict[str, Any]] = []
        for img_path in sorted(ds_dir.glob("*")):
            if not img_path.is_file():
                continue
            gt = "FAKE" if "FAKE" in img_path.name.upper() else "REAL"
            res = analyze_image_file(img_path)
            rec = {
                "file": img_path.name,
                "ground_truth": gt,
                "prediction": res.get("prediction"),
                "fake_probability": res.get("fake_probability"),
                "confidence": res.get("confidence"),
                "uncertainty_status": res.get("uncertainty_status"),
                "face_count": res.get("face_count"),
                "processing_time_ms": res.get("processing_time_ms", 0.0),
                "device_used": res.get("device_used"),
            }
            ds_records.append(rec)
            all_records.append(rec)
        per_dataset[ds_name] = _compute_metrics(ds_records)

    model_manager.unload_active()
    return {
        "modality": "IMAGE",
        "overall": _compute_metrics(all_records),
        "per_dataset": per_dataset,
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
            "confidence": res.get("confidence"),
            "uncertainty_status": res.get("uncertainty_status"),
            "face_presence_ratio": res.get("face_presence_ratio"),
            "processing_time_ms": res.get("processing_time_ms", 0.0),
            "device_used": res.get("device_used"),
        })
    model_manager.unload_active()
    return {
        "modality": "VIDEO",
        "overall": _compute_metrics(records),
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
            "processing_time_ms": res.get("processing_time_ms", 0.0),
            "device_used": res.get("device_used"),
        })
    model_manager.unload_active()
    return {
        "modality": "AUDIO",
        "overall": _compute_metrics(records),
        "samples": records,
    }


if __name__ == "__main__":
    t_start = time.perf_counter()
    report = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": model_manager.resolve_device(),
        "image": eval_images(),
        "video": eval_videos(),
        "audio": eval_audio(),
        "total_eval_seconds": round(time.perf_counter() - t_start, 2),
    }
    out_path = Path(r"D:\TruthLedgerData\logs\ai_benchmark_report.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({
        "device": report["device"],
        "image_overall": report["image"]["overall"],
        "image_per_dataset": report["image"]["per_dataset"],
        "video_overall": report["video"]["overall"],
        "audio_overall": report["audio"]["overall"],
        "total_eval_seconds": report["total_eval_seconds"],
        "report_path": str(out_path),
    }, indent=2))
