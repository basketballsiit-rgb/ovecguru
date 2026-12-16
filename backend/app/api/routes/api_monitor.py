"""Admin API Health, Quota & Usage Monitoring endpoints for RAG Console."""

import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.deps import require_roles
from app.db.session import get_db
from app.models import ApiMonitorSettings, ApiUsageLog, User, UserRole
from app.services.ai_client import (
    AIClientError,
    create_embeddings,
    get_live_ai_config,
    is_ai_configured,
    mask_api_key,
    stream_chat_completion,
)
from app.services.usage_logger import set_ai_call_source

router = APIRouter(tags=["Admin API Monitor & Quota"])

THAILAND_TZ = timezone(timedelta(hours=7))


class ApiMonitorSettingsUpdate(BaseModel):
    daily_request_limit: int = Field(..., ge=10, le=1000000)
    warn_threshold_percent: int = Field(default=80, ge=50, le=99)


def _get_or_create_monitor_settings(db: Session) -> ApiMonitorSettings:
    cfg = db.get(ApiMonitorSettings, 1)
    if cfg is None:
        cfg = ApiMonitorSettings(id=1, daily_request_limit=1500, warn_threshold_percent=80)
        db.add(cfg)
        db.commit()
        db.refresh(cfg)
    return cfg


def _detect_provider(base_url: str) -> Dict[str, str]:
    low = (base_url or "").lower()
    if "generativelanguage.googleapis.com" in low or "google" in low:
        return {
            "name": "Google Gemini API",
            "usage_url": "https://aistudio.google.com/usage",
            "usage_label": "เปิด Google AI Studio (Usage & Rate Limits)",
        }
    if "api.openai.com" in low:
        return {
            "name": "OpenAI API",
            "usage_url": "https://platform.openai.com/usage",
            "usage_label": "เปิด OpenAI Usage & Billing Dashboard",
        }
    if "opentyphoon.ai" in low:
        return {
            "name": "Typhoon (SCB 10X)",
            "usage_url": "https://opentyphoon.ai/",
            "usage_label": "เปิด OpenTyphoon Dashboard",
        }
    return {
        "name": "OpenAI-Compatible Cloud API",
        "usage_url": "",
        "usage_label": "",
    }


def _to_th_dt(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(THAILAND_TZ)


def _summarize_bucket(rows: List[ApiUsageLog]) -> Dict[str, object]:
    total = len(rows)
    success_count = sum(1 for r in rows if r.success)
    error_count = total - success_count
    rl_429 = sum(1 for r in rows if not r.success and r.status_code == 429)
    auth_err = sum(1 for r in rows if not r.success and r.status_code in (401, 403))
    prompt_tok = sum(int(r.prompt_tokens or 0) for r in rows)
    comp_tok = sum(int(r.completion_tokens or 0) for r in rows)
    total_tok = sum(int(r.total_tokens or 0) for r in rows)
    latencies = [int(r.latency_ms or 0) for r in rows if r.success and (r.latency_ms or 0) > 0]
    avg_latency = round(sum(latencies) / len(latencies)) if latencies else 0
    success_rate = round((success_count / total) * 100.0, 1) if total > 0 else 100.0

    return {
        "total_calls": total,
        "success_calls": success_count,
        "error_calls": error_count,
        "rate_limit_429": rl_429,
        "auth_errors": auth_err,
        "prompt_tokens": prompt_tok,
        "completion_tokens": comp_tok,
        "total_tokens": total_tok,
        "avg_latency_ms": avg_latency,
        "success_rate_percent": success_rate,
    }


def _compute_channel_health(
    rows: List[ApiUsageLog],
    cutoff_1h: datetime,
    configured: bool,
) -> Dict[str, object]:
    if not configured:
        return {
            "status": "unconfigured",
            "last_call_at": None,
            "last_status_code": None,
            "last_error": None,
            "avg_latency_ms": 0,
            "recent_errors_1h": 0,
            "recent_429_1h": 0,
        }
    if not rows:
        return {
            "status": "idle",
            "last_call_at": None,
            "last_status_code": None,
            "last_error": None,
            "avg_latency_ms": 0,
            "recent_errors_1h": 0,
            "recent_429_1h": 0,
        }

    latest = rows[0]
    recent_1h = [r for r in rows if _to_th_dt(r.created_at) >= cutoff_1h]
    errors_1h = sum(1 for r in recent_1h if not r.success)
    rl_1h = sum(1 for r in recent_1h if not r.success and r.status_code == 429)
    latencies = [int(r.latency_ms or 0) for r in rows[:20] if r.success and (r.latency_ms or 0) > 0]
    avg_lat = round(sum(latencies) / len(latencies)) if latencies else 0

    if not latest.success:
        if latest.status_code in (401, 403):
            channel_status = "error"
        elif latest.status_code == 429:
            channel_status = "degraded"
        else:
            channel_status = "error"
    elif rl_1h > 0 or errors_1h >= 2:
        channel_status = "degraded"
    else:
        channel_status = "healthy"

    return {
        "status": channel_status,
        "last_call_at": _to_th_dt(latest.created_at).isoformat(),
        "last_status_code": latest.status_code,
        "last_error": None if latest.success else latest.error_message,
        "avg_latency_ms": avg_lat,
        "recent_errors_1h": errors_1h,
        "recent_429_1h": rl_1h,
    }


def _friendly_source_label(source: str) -> str:
    if source == "main_chat":
        return "แชตหน้าหลัก OVEC GUIDE"
    if source == "document_ingest":
        return "นำเข้าเอกสารใหม่ (RAG Ingest)"
    if source == "background_embed":
        return "คิวสร้างเวกเตอร์เบื้องหลัง (Auto-Embed)"
    if source == "admin_test":
        return "ทดสอบเชื่อมต่อจากผู้ดูแล"
    if source.startswith("widget:"):
        return f"Widget ภายนอก: {source[7:]}"
    return source or "อื่น ๆ"


@router.get("/api/admin/api-monitor/summary")
def get_api_monitor_summary(
    days: int = Query(default=7, ge=1, le=90),
    db: Session = Depends(get_db),
    _user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.KNOWLEDGE_ADMIN)),
) -> dict:
    """Return live Cloud AI health verdict, daily/period usage stats, widget breakdown, and error logs."""
    monitor_cfg = _get_or_create_monitor_settings(db)
    live_ai = get_live_ai_config()
    configured = is_ai_configured()
    provider = _detect_provider(str(live_ai["api_base_url"]))

    now_th = datetime.now(THAILAND_TZ)
    today_start_th = now_th.replace(hour=0, minute=0, second=0, microsecond=0)
    cutoff_period_utc = (today_start_th - timedelta(days=days - 1)).astimezone(timezone.utc)
    cutoff_1h_th = now_th - timedelta(hours=1)

    # Fetch logs within the requested window (bounded cleanly for low-RAM Xeon server)
    rows: List[ApiUsageLog] = list(
        db.scalars(
            select(ApiUsageLog)
            .where(ApiUsageLog.created_at >= cutoff_period_utc.replace(tzinfo=None))
            .order_by(ApiUsageLog.created_at.desc(), ApiUsageLog.id.desc())
            .limit(5000)
        ).all()
    )

    today_rows = [r for r in rows if _to_th_dt(r.created_at) >= today_start_th]
    today_summary = _summarize_bucket(today_rows)
    period_summary = _summarize_bucket(rows)

    chat_rows = [r for r in rows if r.operation in ("chat", "expand")]
    embed_rows = [r for r in rows if r.operation in ("embedding", "test")]
    chat_health = _compute_channel_health(chat_rows, cutoff_1h_th, configured)
    embed_health = _compute_channel_health(embed_rows, cutoff_1h_th, configured)

    # Overall traffic-light verdict
    daily_limit = max(10, int(monitor_cfg.daily_request_limit or 1500))
    warn_pct = int(monitor_cfg.warn_threshold_percent or 80)
    quota_percent = round((today_summary["total_calls"] / daily_limit) * 100.0, 1)

    if not configured:
        overall_status = "unconfigured"
        status_label = "ยังไม่ได้ตั้งค่า AI_API_KEY"
        status_reason = "กรุณาตั้งค่า API Key ที่แท็บ 'สถาปัตยกรรมระบบ' ก่อนใช้งานแชตและสร้างเวกเตอร์"
    elif chat_health["status"] == "error" or embed_health["status"] == "error":
        overall_status = "error"
        status_label = "ตรวจพบปัญหาการเชื่อมต่อ Cloud AI API"
        err_msg = chat_health["last_error"] or embed_health["last_error"] or "เกิดข้อผิดพลาดในการเรียกล่าสุด"
        status_reason = f"การเรียกล่าสุดไม่สำเร็จ — {err_msg}"
    elif (
        chat_health["status"] == "degraded"
        or embed_health["status"] == "degraded"
        or quota_percent >= warn_pct
    ):
        overall_status = "degraded"
        if quota_percent >= 100:
            status_label = "ปริมาณการใช้งานวันนี้เกินเพดานที่ตั้งไว้"
            status_reason = f"เรียกใช้งานไปแล้ว {today_summary['total_calls']:,} / {daily_limit:,} ครั้ง ({quota_percent}%)"
        elif chat_health["recent_429_1h"] + embed_health["recent_429_1h"] > 0:
            total_429 = chat_health["recent_429_1h"] + embed_health["recent_429_1h"]
            status_label = "เริ่มชนขีดจำกัดความถี่ / โควตา (HTTP 429)"
            status_reason = f"พบสถานะ 429 จำนวน {total_429} ครั้งใน 1 ชั่วโมงล่าสุด แนะนำตรวจสอบโควตาผู้ให้บริการ"
        else:
            status_label = "ปริมาณการใช้งานวันนี้ใกล้ถึงเพดานแจ้งเตือน"
            status_reason = f"ใช้ไปแล้ว {today_summary['total_calls']:,} / {daily_limit:,} ครั้ง ({quota_percent}%)"
    else:
        overall_status = "healthy"
        status_label = "ปกติ — Cloud AI API พร้อมใช้งาน"
        if today_summary["total_calls"] > 0:
            status_reason = (
                f"วันนี้เรียกใช้แล้ว {today_summary['total_calls']:,} ครั้ง "
                f"(สำเร็จ {today_summary['success_rate_percent']}%, เฉลี่ย {today_summary['avg_latency_ms']} ms)"
            )
        else:
            status_reason = "ยังไม่มีการเรียกใช้ AI ในวันนี้ — สามารถกดปุ่ม 'ทดสอบ Chat + Embedding ทันที' เพื่อตรวจสอบได้"

    # Daily time series (oldest -> newest)
    daily_map: Dict[str, Dict[str, int]] = {}
    for offset in range(days - 1, -1, -1):
        d_str = (today_start_th - timedelta(days=offset)).strftime("%Y-%m-%d")
        daily_map[d_str] = {"calls": 0, "errors": 0, "rate_limits": 0, "tokens": 0}

    for r in rows:
        d_str = _to_th_dt(r.created_at).strftime("%Y-%m-%d")
        if d_str in daily_map:
            daily_map[d_str]["calls"] += 1
            daily_map[d_str]["tokens"] += int(r.total_tokens or 0)
            if not r.success:
                daily_map[d_str]["errors"] += 1
                if r.status_code == 429:
                    daily_map[d_str]["rate_limits"] += 1

    daily_series = [{"date": d, **vals} for d, vals in daily_map.items()]

    # Breakdown by operation
    op_groups: Dict[str, List[ApiUsageLog]] = defaultdict(list)
    source_groups: Dict[str, List[ApiUsageLog]] = defaultdict(list)
    for r in rows:
        op_groups[r.operation].append(r)
        source_groups[r.source].append(r)

    op_labels = {
        "chat": "ตอบคำถามแชต (Chat LLM)",
        "embedding": "แปลงเวกเตอร์ (Embedding)",
        "expand": "ขยายคำค้นด้วย AI (Query Expansion)",
        "test": "ทดสอบการเชื่อมต่อ (Health Probe)",
    }
    by_operation = [
        {
            "operation": op,
            "label": op_labels.get(op, op),
            **_summarize_bucket(op_rows),
        }
        for op, op_rows in sorted(op_groups.items(), key=lambda kv: len(kv[1]), reverse=True)
    ]

    by_source = [
        {
            "source": src,
            "label": _friendly_source_label(src),
            **_summarize_bucket(src_rows),
        }
        for src, src_rows in sorted(source_groups.items(), key=lambda kv: len(kv[1]), reverse=True)
    ]

    recent_errors = [
        {
            "id": r.id,
            "created_at": _to_th_dt(r.created_at).isoformat(),
            "operation": r.operation,
            "operation_label": op_labels.get(r.operation, r.operation),
            "source": r.source,
            "source_label": _friendly_source_label(r.source),
            "model_name": r.model_name,
            "status_code": r.status_code,
            "latency_ms": r.latency_ms,
            "error_message": r.error_message or "ไม่ระบุรายละเอียด",
        }
        for r in rows
        if not r.success
    ][:25]

    recent_calls = [
        {
            "id": r.id,
            "created_at": _to_th_dt(r.created_at).isoformat(),
            "operation": r.operation,
            "operation_label": op_labels.get(r.operation, r.operation),
            "source": r.source,
            "source_label": _friendly_source_label(r.source),
            "model_name": r.model_name,
            "status_code": r.status_code,
            "success": bool(r.success),
            "total_tokens": int(r.total_tokens or 0),
            "latency_ms": int(r.latency_ms or 0),
            "error_message": r.error_message,
        }
        for r in rows[:25]
    ]

    return {
        "overall_status": overall_status,
        "status_label": status_label,
        "status_reason": status_reason,
        "provider": provider,
        "config": {
            "api_key_configured": configured,
            "api_key_masked": mask_api_key(str(live_ai["api_key"])),
            "chat_model": str(live_ai["chat_model"]),
            "embedding_model": str(live_ai["embedding_model"]),
        },
        "settings": {
            "daily_request_limit": daily_limit,
            "warn_threshold_percent": warn_pct,
        },
        "quota_percent": quota_percent,
        "chat_health": chat_health,
        "embedding_health": embed_health,
        "today": today_summary,
        "period_days": days,
        "period": period_summary,
        "daily_series": daily_series,
        "by_operation": by_operation,
        "by_source": by_source,
        "recent_errors": recent_errors,
        "recent_calls": recent_calls,
    }


@router.put("/api/admin/api-monitor/settings")
def update_api_monitor_settings(
    payload: ApiMonitorSettingsUpdate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
) -> dict:
    """Update soft daily quota limit and warning threshold percentage."""
    cfg = _get_or_create_monitor_settings(db)
    cfg.daily_request_limit = payload.daily_request_limit
    cfg.warn_threshold_percent = payload.warn_threshold_percent
    db.commit()
    db.refresh(cfg)
    return {
        "daily_request_limit": cfg.daily_request_limit,
        "warn_threshold_percent": cfg.warn_threshold_percent,
    }


@router.post("/api/admin/api-monitor/live-check")
async def run_live_api_check(
    _user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.KNOWLEDGE_ADMIN)),
) -> dict:
    """Actively probe BOTH Embedding API and Chat LLM API right now to verify availability."""
    set_ai_call_source("admin_test")

    # 1. Probe Embedding API
    emb_start = time.monotonic()
    emb_result = {"ok": False, "latency_ms": 0, "message": ""}
    try:
        vectors = await create_embeddings(["ทดสอบสถานะ OVEC GUIDE Embedding API"])
        dim = len(vectors[0]) if vectors else 0
        emb_result = {
            "ok": True,
            "latency_ms": round((time.monotonic() - emb_start) * 1000),
            "message": f"พร้อมใช้งาน ({dim} มิติ)",
        }
    except AIClientError as exc:
        emb_result = {
            "ok": False,
            "latency_ms": round((time.monotonic() - emb_start) * 1000),
            "message": str(exc),
        }

    # 2. Probe Chat LLM API
    chat_start = time.monotonic()
    chat_result = {"ok": False, "latency_ms": 0, "message": ""}
    try:
        chunks = []
        async for delta in stream_chat_completion(
            [{"role": "user", "content": "ตอบสั้นๆ ว่า OK"}],
            temperature=0.0,
        ):
            chunks.append(delta)
            if len("".join(chunks)) >= 12:
                break
        chat_result = {
            "ok": True,
            "latency_ms": round((time.monotonic() - chat_start) * 1000),
            "message": "พร้อมใช้งาน (ตอบกลับปกติ)",
        }
    except AIClientError as exc:
        chat_result = {
            "ok": False,
            "latency_ms": round((time.monotonic() - chat_start) * 1000),
            "message": str(exc),
        }

    return {
        "overall_ok": bool(emb_result["ok"] and chat_result["ok"]),
        "embedding": emb_result,
        "chat": chat_result,
    }


@router.delete("/api/admin/api-monitor/logs")
def prune_api_usage_logs(
    older_than_days: int = Query(default=30, ge=0, le=365),
    db: Session = Depends(get_db),
    _admin: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
) -> dict:
    """Prune old API usage logs (0 = clear all) to keep database lean."""
    if older_than_days == 0:
        res = db.execute(delete(ApiUsageLog))
    else:
        cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=older_than_days)
        res = db.execute(delete(ApiUsageLog).where(ApiUsageLog.created_at < cutoff))
    db.commit()
    return {"deleted_rows": int(res.rowcount or 0)}
