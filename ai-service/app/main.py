from __future__ import annotations

import asyncio
import hmac
import shutil
import tempfile
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Header, HTTPException, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from app.config import get_settings
from models.model_manager import model_manager
from pipelines.analyzers import analyze_audio_file, analyze_image_file, analyze_video_file


async def _idle_reaper() -> None:
    while True:
        await asyncio.sleep(30)
        try:
            model_manager.unload_if_idle()
        except Exception:
            pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    Path(settings.temp_processing_dir).mkdir(parents=True, exist_ok=True)
    reaper = asyncio.create_task(_idle_reaper())
    try:
        yield
    finally:
        reaper.cancel()
        model_manager.unload_active()


app = FastAPI(
    title="TruthLedger Internal AI Detection Service",
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
    lifespan=lifespan,
)


def verify_internal_key(x_internal_api_key: str | None = Header(default=None)) -> None:
    settings = get_settings()
    if not x_internal_api_key or not hmac.compare_digest(
        x_internal_api_key, settings.internal_ai_api_key
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized internal service access",
        )


class LocalPathRequest(BaseModel):
    file_path: str
    claimed_extension: str | None = None


@app.middleware("http")
async def correlation_middleware(request: Request, call_next):
    corr_id = request.headers.get("X-Correlation-ID") or str(uuid.uuid4())
    response = await call_next(request)
    response.headers["X-Correlation-ID"] = corr_id
    return response


@app.get("/health")
async def health() -> dict[str, Any]:
    st = model_manager.get_status()
    return {
        "status": "ok",
        "service": "truthledger-ai-service",
        "device_preference": get_settings().ai_device,
        "resolved_device": model_manager.resolve_device(),
        "active_modality": st["active_modality"],
        "gpu": st["gpu"],
    }


@app.get("/internal/models", dependencies=[Depends(verify_internal_key)])
async def list_models() -> dict[str, Any]:
    return model_manager.get_status()


@app.post("/internal/models/unload", dependencies=[Depends(verify_internal_key)])
async def unload_models() -> dict[str, Any]:
    return model_manager.unload_active()


async def _run_uploaded_analysis(
    file: UploadFile,
    analyzer_fn,
    max_bytes: int,
) -> dict[str, Any]:
    settings = get_settings()
    temp_dir = Path(settings.temp_processing_dir)
    temp_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(file.filename or "upload.bin").suffix[:12]

    written = 0
    with tempfile.NamedTemporaryFile(suffix=suffix, dir=str(temp_dir), delete=False) as tmp:
        tmp_path = Path(tmp.name)
        while chunk := await file.read(1024 * 1024):
            written += len(chunk)
            if written > max_bytes:
                tmp.close()
                tmp_path.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail=f"Uploaded file exceeds maximum allowed size ({max_bytes} bytes)",
                )
            tmp.write(chunk)

    try:
        result = await asyncio.wait_for(
            run_in_threadpool(analyzer_fn, tmp_path, suffix),
            timeout=settings.ai_inference_timeout_seconds,
        )
        if file.filename and isinstance(result.get("forensics"), dict):
            result["forensics"]["file_name"] = Path(file.filename).name
        return result
    except asyncio.TimeoutError as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="AI inference timed out",
        ) from exc
    finally:
        tmp_path.unlink(missing_ok=True)


def _validate_safe_local_path(raw_path: str) -> Path:
    settings = get_settings()
    candidate = Path(raw_path).resolve()
    allowed_roots = [
        Path(settings.eval_samples_dir).resolve(),
        (Path(settings.models_cache_dir).parent / "storage").resolve(),
    ]
    if not any(candidate.is_relative_to(root) for root in allowed_roots):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied outside approved storage roots",
        )
    if not candidate.exists() or not candidate.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media file not found")
    return candidate


@app.post("/internal/analyze/image", dependencies=[Depends(verify_internal_key)])
async def analyze_image_endpoint(file: UploadFile = File(...)) -> dict[str, Any]:
    return await _run_uploaded_analysis(
        file, analyze_image_file, get_settings().max_image_bytes
    )


@app.post("/internal/analyze/video", dependencies=[Depends(verify_internal_key)])
async def analyze_video_endpoint(file: UploadFile = File(...)) -> dict[str, Any]:
    return await _run_uploaded_analysis(
        file, analyze_video_file, get_settings().max_video_bytes
    )


@app.post("/internal/analyze/audio", dependencies=[Depends(verify_internal_key)])
async def analyze_audio_endpoint(file: UploadFile = File(...)) -> dict[str, Any]:
    return await _run_uploaded_analysis(
        file, analyze_audio_file, get_settings().max_audio_bytes
    )


@app.post("/internal/analyze/local/{modality}", dependencies=[Depends(verify_internal_key)])
async def analyze_local_endpoint(modality: str, payload: LocalPathRequest) -> dict[str, Any]:
    path = _validate_safe_local_path(payload.file_path)
    mod = modality.upper()
    fn_map = {
        "IMAGE": analyze_image_file,
        "VIDEO": analyze_video_file,
        "AUDIO": analyze_audio_file,
    }
    if mod not in fn_map:
        raise HTTPException(status_code=400, detail="Unsupported modality")
    try:
        return await asyncio.wait_for(
            run_in_threadpool(fn_map[mod], path, payload.claimed_extension),
            timeout=get_settings().ai_inference_timeout_seconds,
        )
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail="AI inference timed out") from exc
