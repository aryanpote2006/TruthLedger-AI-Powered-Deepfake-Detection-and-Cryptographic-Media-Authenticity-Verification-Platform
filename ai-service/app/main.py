from __future__ import annotations

import asyncio
import hmac
import re
import tempfile
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Annotated, Any

from fastapi import (
    Depends,
    FastAPI,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
    status,
)
from fastapi.concurrency import run_in_threadpool
from models.model_manager import model_manager
from pipelines.analyzers import (
    analyze_audio_file,
    analyze_image_file,
    analyze_video_file,
)
from pipelines.forensics import inspect_media_forensics
from pydantic import BaseModel

from app.config import get_settings


async def _idle_reaper() -> None:
    while True:
        await asyncio.sleep(30)
        with suppress(RuntimeError, OSError):
            model_manager.unload_if_idle()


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
    openapi_url=None,
    lifespan=lifespan,
)


def verify_internal_key(x_internal_api_key: str | None = Header(default=None)) -> None:
    settings = get_settings()
    if (
        not settings.internal_ai_api_key
        or not x_internal_api_key
        or not hmac.compare_digest(x_internal_api_key, settings.internal_ai_api_key)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized internal service access",
        )


def _safe_temp_cleanup(tmp_path: Path) -> None:
    try:
        tmp_path.unlink(missing_ok=True)
        return
    except OSError:
        pass

    # On Windows, a timed-out worker thread may briefly still hold an open handle (WinError 32).
    # Retry cleanup asynchronously without hiding the HTTP 504 timeout response.
    def _deferred() -> None:
        for _ in range(10):
            time.sleep(0.5)
            try:
                tmp_path.unlink(missing_ok=True)
                return
            except OSError:
                continue

    threading.Thread(target=_deferred, daemon=True).start()


def _sanitize_suffix(filename: str | None) -> str:
    raw = Path(filename or "upload.bin").suffix
    cleaned = re.sub(r"[^a-zA-Z0-9.]", "", raw)[:12]
    return cleaned if cleaned.startswith(".") else ".bin"


class LocalPathRequest(BaseModel):
    file_path: str
    claimed_extension: str | None = None
    detector_profile: str = "auto"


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
    analyzer_fn: Callable[..., dict[str, Any]],
    max_bytes: int,
    detector_profile: str | None = None,
) -> dict[str, Any]:
    settings = get_settings()
    temp_dir = Path(settings.temp_processing_dir)
    temp_dir.mkdir(parents=True, exist_ok=True)
    suffix = _sanitize_suffix(file.filename)

    tmp_path: Path | None = None
    written = 0
    cancel_event = threading.Event()
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, dir=str(temp_dir), delete=False) as tmp:
            tmp_path = Path(tmp.name)
            while chunk := await file.read(1024 * 1024):
                written += len(chunk)
                if written > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail=f"Uploaded file exceeds maximum allowed size ({max_bytes} bytes)",
                    )
                tmp.write(chunk)

        extra_kwargs: dict[str, Any] = {"cancel_event": cancel_event}
        if detector_profile is not None:
            extra_kwargs["detector_profile"] = detector_profile
        result = await asyncio.wait_for(
            run_in_threadpool(analyzer_fn, tmp_path, suffix, **extra_kwargs),
            timeout=settings.ai_inference_timeout_seconds,
        )
        if file.filename and isinstance(result.get("forensics"), dict):
            safe_name = re.sub(r"[\x00-\x1f\x7f]", "", Path(file.filename).name)[:180]
            result["forensics"]["file_name"] = safe_name or "upload"
        return result
    except TimeoutError as exc:
        cancel_event.set()
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="AI inference timed out",
        ) from exc
    finally:
        if tmp_path is not None:
            _safe_temp_cleanup(tmp_path)


def _validate_safe_local_path(raw_path: str) -> Path:
    if (
        not raw_path
        or "\x00" in raw_path
        or any(ord(c) < 32 for c in raw_path)
        or raw_path.startswith(("\\\\", "//"))
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid local media path",
        )
    settings = get_settings()
    candidate = Path(raw_path).resolve()
    allowed_roots = [
        Path(settings.eval_samples_dir).resolve(),
        Path(settings.media_storage_dir).resolve(),
        (Path(settings.models_cache_dir).parent / "storage").resolve(),
    ]
    if not any(candidate.is_relative_to(root) for root in allowed_roots):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied outside approved storage roots",
        )
    if candidate.is_symlink():
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Symbolic links are rejected")
    if not candidate.exists() or not candidate.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media file not found")
    return candidate


@app.post("/internal/analyze/image", dependencies=[Depends(verify_internal_key)])
async def analyze_image_endpoint(
    file: Annotated[UploadFile, File(...)],
    detector_profile: Annotated[str, Query()] = "auto",
) -> dict[str, Any]:
    return await _run_uploaded_analysis(
        file, analyze_image_file, get_settings().max_image_bytes, detector_profile=detector_profile
    )


@app.post("/internal/analyze/video", dependencies=[Depends(verify_internal_key)])
async def analyze_video_endpoint(file: Annotated[UploadFile, File(...)]) -> dict[str, Any]:
    return await _run_uploaded_analysis(
        file, analyze_video_file, get_settings().max_video_bytes
    )


@app.post("/internal/analyze/audio", dependencies=[Depends(verify_internal_key)])
async def analyze_audio_endpoint(file: Annotated[UploadFile, File(...)]) -> dict[str, Any]:
    return await _run_uploaded_analysis(
        file, analyze_audio_file, get_settings().max_audio_bytes
    )


@app.post("/internal/analyze/local/{modality}", dependencies=[Depends(verify_internal_key)])
async def analyze_local_endpoint(modality: str, payload: LocalPathRequest) -> dict[str, Any]:
    path = _validate_safe_local_path(payload.file_path)
    mod = modality.upper()
    fn_map: dict[str, Callable[..., dict[str, Any]]] = {
        "IMAGE": analyze_image_file,
        "VIDEO": analyze_video_file,
        "AUDIO": analyze_audio_file,
    }
    if mod not in fn_map:
        raise HTTPException(status_code=400, detail="Unsupported modality")
    cancel_event = threading.Event()
    extra_kwargs: dict[str, Any] = {"cancel_event": cancel_event}
    if mod == "IMAGE":
        extra_kwargs["detector_profile"] = payload.detector_profile
    try:
        return await asyncio.wait_for(
            run_in_threadpool(fn_map[mod], path, payload.claimed_extension, **extra_kwargs),
            timeout=get_settings().ai_inference_timeout_seconds,
        )
    except TimeoutError as exc:
        cancel_event.set()
        raise HTTPException(status_code=504, detail="AI inference timed out") from exc


async def _run_uploaded_forensics(
    file: UploadFile,
    expected_modality: str,
    max_bytes: int,
) -> dict[str, Any]:
    settings = get_settings()
    temp_dir = Path(settings.temp_processing_dir)
    temp_dir.mkdir(parents=True, exist_ok=True)
    suffix = _sanitize_suffix(file.filename)

    tmp_path: Path | None = None
    written = 0
    cancel_event = threading.Event()
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, dir=str(temp_dir), delete=False) as tmp:
            tmp_path = Path(tmp.name)
            while chunk := await file.read(1024 * 1024):
                written += len(chunk)
                if written > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail=f"Uploaded file exceeds maximum allowed size ({max_bytes} bytes)",
                    )
                tmp.write(chunk)

        result = await asyncio.wait_for(
            run_in_threadpool(
                inspect_media_forensics,
                tmp_path,
                expected_modality,
                suffix,
                cancel_event,
            ),
            timeout=settings.ai_inference_timeout_seconds,
        )
        if file.filename:
            safe_name = re.sub(r"[\x00-\x1f\x7f]", "", Path(file.filename).name)[:180] or "upload"
            result["file_name"] = safe_name
            if isinstance(result.get("evidence_preservation"), dict):
                result["evidence_preservation"]["original_filename"] = safe_name
        return result
    except TimeoutError as exc:
        cancel_event.set()
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Digital forensics extraction timed out",
        ) from exc
    finally:
        if tmp_path is not None:
            _safe_temp_cleanup(tmp_path)


@app.post("/internal/forensics/image", dependencies=[Depends(verify_internal_key)])
@app.post("/api/v1/forensics/image", dependencies=[Depends(verify_internal_key)])
async def forensics_image_endpoint(file: Annotated[UploadFile, File(...)]) -> dict[str, Any]:
    return await _run_uploaded_forensics(file, "IMAGE", get_settings().max_image_bytes)


@app.post("/internal/forensics/video", dependencies=[Depends(verify_internal_key)])
@app.post("/api/v1/forensics/video", dependencies=[Depends(verify_internal_key)])
async def forensics_video_endpoint(file: Annotated[UploadFile, File(...)]) -> dict[str, Any]:
    return await _run_uploaded_forensics(file, "VIDEO", get_settings().max_video_bytes)


@app.post("/internal/forensics/audio", dependencies=[Depends(verify_internal_key)])
@app.post("/api/v1/forensics/audio", dependencies=[Depends(verify_internal_key)])
async def forensics_audio_endpoint(file: Annotated[UploadFile, File(...)]) -> dict[str, Any]:
    return await _run_uploaded_forensics(file, "AUDIO", get_settings().max_audio_bytes)


@app.post("/internal/forensics/local/{modality}", dependencies=[Depends(verify_internal_key)])
async def forensics_local_endpoint(modality: str, payload: LocalPathRequest) -> dict[str, Any]:
    path = _validate_safe_local_path(payload.file_path)
    mod = modality.upper()
    if mod not in ("IMAGE", "VIDEO", "AUDIO"):
        raise HTTPException(status_code=400, detail="Unsupported forensic modality")
    cancel_event = threading.Event()
    try:
        return await asyncio.wait_for(
            run_in_threadpool(
                inspect_media_forensics,
                path,
                mod,
                payload.claimed_extension,
                cancel_event,
            ),
            timeout=get_settings().ai_inference_timeout_seconds,
        )
    except TimeoutError as exc:
        cancel_event.set()
        raise HTTPException(status_code=504, detail="Digital forensics extraction timed out") from exc
