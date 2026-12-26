from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote

from fastapi import Depends, FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.routes import (
    admin_users,
    api_monitor,
    auth,
    categories,
    chat,
    documents,
    query_logs,
    training,
    widgets,
)
from app.core.config import settings
from app.db.init_db import ensure_runtime_schema
from app.db.session import get_db
from app.services.ai_client import get_live_ai_config, is_ai_configured


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        settings.ensure_storage_dirs()
    except OSError:
        pass
    try:
        ensure_runtime_schema()
    except Exception:
        pass
    yield


app = FastAPI(
    title=settings.APP_NAME,
    description="OVEC GUIDE Intelligent Chatbot API for Office of the Vocational Education Commission",
    version="0.2.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register Step 2 API Routers
app.include_router(auth.router)
app.include_router(admin_users.router)
app.include_router(categories.router)
app.include_router(documents.router)
app.include_router(chat.router)
app.include_router(widgets.router)
app.include_router(api_monitor.router)
app.include_router(query_logs.router)
app.include_router(training.router)


@app.get("/api/health", tags=["System"])
def health_check(db: Session = Depends(get_db)) -> dict:
    """Verify API liveness, database connectivity, and pgvector extension (when on PostgreSQL)."""
    db_ok = False
    pgvector_ok = False
    dialect = db.bind.dialect.name if db.bind is not None else "unknown"
    error_detail = None

    try:
        db.execute(text("SELECT 1"))
        db_ok = True
        if dialect == "postgresql":
            ext = db.execute(
                text("SELECT extname FROM pg_extension WHERE extname = 'vector'")
            ).scalar_one_or_none()
            pgvector_ok = ext == "vector"
    except Exception as exc:  # pragma: no cover - runtime connectivity check
        error_detail = str(exc)

    is_healthy = db_ok and (pgvector_ok if dialect == "postgresql" else True)

    live_ai = get_live_ai_config()

    return {
        "status": "ok" if is_healthy else "degraded",
        "app_name": settings.APP_NAME,
        "environment": settings.APP_ENV,
        "database_dialect": dialect,
        "database_connected": db_ok,
        "pgvector_enabled": pgvector_ok,
        "ai_api_key_configured": is_ai_configured(),
        "ai_chat_model": live_ai["chat_model"],
        "ai_embedding_model": live_ai["embedding_model"],
        "upload_dir": settings.UPLOAD_DIR,
        "error": error_detail,
    }


_MANUAL_FILES = {
    "user": (
        "OVEC_GUIDE_User_Manual.pdf",
        "คู่มือผู้ใช้งานระบบ_OVEC_GUIDE.pdf",
    ),
    "admin": (
        "OVEC_GUIDE_Admin_Manual.pdf",
        "คู่มือผู้ดูแลระบบ_OVEC_GUIDE.pdf",
    ),
}


@app.get("/api/manuals/{manual_type}", tags=["System"])
def serve_manual_pdf(
    manual_type: str,
    download: bool = Query(default=False, description="ตั้งค่า true เพื่อดาวน์โหลดไฟล์แทนเปิดอ่านบนเบราว์เซอร์"),
):
    """Serve the official Thai User Manual or Admin Manual PDF inline in the browser."""
    entry = _MANUAL_FILES.get(manual_type.lower().strip())
    if entry is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบคู่มือที่ระบุ (รองรับ user และ admin)",
        )
    filename, thai_filename = entry
    repo_root = Path(__file__).resolve().parents[2]
    pdf_path = repo_root / "docs" / "manuals" / filename
    if not pdf_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ยังไม่พบไฟล์คู่มือ PDF บนเซิร์ฟเวอร์",
        )

    disp = "attachment" if download else "inline"
    utf8_name = quote(thai_filename, safe="")
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'{disp}; filename="{filename}"; filename*=UTF-8\'\'{utf8_name}',
            "Cache-Control": "public, max-age=3600",
        },
    )
