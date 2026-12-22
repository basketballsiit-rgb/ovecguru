"""Admin Question & Answer History, FAQ Analytics, and CSV Export APIs for RAG Console."""

import csv
import io
import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import require_roles
from app.db.session import get_db
from app.models import ChatQueryLog, User, UserRole

router = APIRouter(tags=["Admin Question History & Analytics"])

THAILAND_TZ = timezone(timedelta(hours=7))
THAI_MONTHS_SHORT = [
    "",
    "ม.ค.",
    "ก.พ.",
    "มี.ค.",
    "เม.ย.",
    "พ.ค.",
    "มิ.ย.",
    "ก.ค.",
    "ส.ค.",
    "ก.ย.",
    "ต.ค.",
    "พ.ย.",
    "ธ.ค.",
]


def _to_th_dt(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(THAILAND_TZ)


def _format_thai_datetime(dt: datetime) -> str:
    th = _to_th_dt(dt)
    return (
        f"{th.day} {THAI_MONTHS_SHORT[th.month]} {th.year + 543} "
        f"{th.hour:02d}:{th.minute:02d}:{th.second:02d}"
    )


def _parse_cited_docs(raw: Optional[str]) -> List[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x).strip() for x in parsed if str(x).strip()]
    except (ValueError, TypeError):
        pass
    return []


def _source_label(source: str) -> str:
    if source == "main_chat":
        return "หน้าแชตหลัก OVEC GUIDE"
    if source == "floating_mascot":
        return "น้อง OVEC มุมขวาล่าง"
    if source.startswith("widget:"):
        return f"Widget: {source[7:]}"
    return source


def _serialize_log(row: ChatQueryLog) -> Dict[str, object]:
    return {
        "id": row.id,
        "question_text": row.question_text,
        "answer_text": row.answer_text or "",
        "source": row.source,
        "source_label": _source_label(row.source),
        "source_origin": row.source_origin,
        "client_ip_masked": row.client_ip_masked,
        "category_name": row.category_name or "ทุกหมวดหมู่",
        "grounded": bool(row.grounded),
        "top_score": round(float(row.top_score or 0.0), 4),
        "citation_count": int(row.citation_count or 0),
        "cited_documents": _parse_cited_docs(row.cited_documents),
        "latency_ms": int(row.latency_ms or 0),
        "had_error": bool(row.had_error),
        "error_message": row.error_message,
        "feedback_rating": row.feedback_rating,
        "feedback_note": row.feedback_note,
        "feedback_at": _to_th_dt(row.feedback_at).isoformat() if row.feedback_at else None,
        "matched_verified_qa_id": row.matched_verified_qa_id,
        "created_at": _to_th_dt(row.created_at).isoformat(),
    }


def _apply_filters(
    stmt,
    days: int,
    q: Optional[str],
    source: Optional[str],
    status_filter: Optional[str],
    feedback_filter: Optional[str] = None,
):
    if days > 0:
        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        stmt = stmt.where(ChatQueryLog.created_at >= cutoff)
    if source and source.strip():
        stmt = stmt.where(ChatQueryLog.source == source.strip())
    if status_filter == "grounded":
        stmt = stmt.where(ChatQueryLog.grounded.is_(True), ChatQueryLog.had_error.is_(False))
    elif status_filter == "ungrounded":
        stmt = stmt.where(ChatQueryLog.grounded.is_(False))
    elif status_filter == "error":
        stmt = stmt.where(ChatQueryLog.had_error.is_(True))
    if feedback_filter == "up":
        stmt = stmt.where(ChatQueryLog.feedback_rating == "up")
    elif feedback_filter == "down":
        stmt = stmt.where(ChatQueryLog.feedback_rating == "down")
    elif feedback_filter == "none":
        stmt = stmt.where(ChatQueryLog.feedback_rating.is_(None))
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                ChatQueryLog.question_text.ilike(pattern),
                ChatQueryLog.answer_text.ilike(pattern),
                ChatQueryLog.cited_documents.ilike(pattern),
                ChatQueryLog.category_name.ilike(pattern),
                ChatQueryLog.feedback_note.ilike(pattern),
            )
        )
    return stmt


@router.get("/api/admin/query-logs/summary")
def get_query_logs_summary(
    days: int = Query(default=30, ge=0, le=365, description="0 = ข้อมูลทั้งหมด"),
    db: Session = Depends(get_db),
    _user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.KNOWLEDGE_ADMIN)),
) -> Dict[str, object]:
    """Return KPI metrics, daily question trend, Top FAQ, top cited documents, and channel breakdown."""
    now_th = datetime.now(THAILAND_TZ)
    today_ymd = now_th.strftime("%Y-%m-%d")

    stmt = select(ChatQueryLog).order_by(ChatQueryLog.created_at.desc())
    if days > 0:
        cutoff_utc = datetime.now(timezone.utc) - timedelta(days=days)
        stmt = stmt.where(ChatQueryLog.created_at >= cutoff_utc)
    rows = list(db.scalars(stmt).all())

    # Distinct sources across all records so filter dropdown is always complete
    all_sources_raw = list(
        db.scalars(select(ChatQueryLog.source).distinct().order_by(ChatQueryLog.source.asc())).all()
    )
    available_sources = [
        {"value": s, "label": _source_label(s)} for s in all_sources_raw if s
    ]

    total = len(rows)
    grounded_count = sum(1 for r in rows if r.grounded and not r.had_error)
    ungrounded_count = sum(1 for r in rows if not r.grounded)
    error_count = sum(1 for r in rows if r.had_error)
    feedback_up_count = sum(1 for r in rows if r.feedback_rating == "up")
    feedback_down_count = sum(1 for r in rows if r.feedback_rating == "down")
    verified_qa_hits = sum(1 for r in rows if r.matched_verified_qa_id is not None)
    today_count = sum(1 for r in rows if _to_th_dt(r.created_at).strftime("%Y-%m-%d") == today_ymd)

    latencies = [int(r.latency_ms or 0) for r in rows if (r.latency_ms or 0) > 0]
    avg_latency_ms = round(sum(latencies) / len(latencies)) if latencies else 0
    grounded_rate = round((grounded_count / total) * 100.0, 1) if total > 0 else 0.0

    # Daily trend (cap chart to last 30 days max for crisp rendering)
    chart_days = min(days if days > 0 else 30, 30)
    daily_buckets: Dict[str, Dict[str, int]] = {}
    for offset in range(chart_days - 1, -1, -1):
        d_key = (now_th - timedelta(days=offset)).strftime("%Y-%m-%d")
        daily_buckets[d_key] = {"total": 0, "grounded": 0, "ungrounded": 0}

    # Source breakdown, Top FAQ, Top Cited Docs
    src_counts: Dict[str, Dict[str, int]] = defaultdict(lambda: {"total": 0, "grounded": 0})
    faq_groups: Dict[str, Dict[str, object]] = {}
    doc_counter: Counter = Counter()

    for r in rows:
        th_dt = _to_th_dt(r.created_at)
        d_key = th_dt.strftime("%Y-%m-%d")
        if d_key in daily_buckets:
            daily_buckets[d_key]["total"] += 1
            if r.grounded:
                daily_buckets[d_key]["grounded"] += 1
            else:
                daily_buckets[d_key]["ungrounded"] += 1

        src_counts[r.source]["total"] += 1
        if r.grounded and not r.had_error:
            src_counts[r.source]["grounded"] += 1

        norm_q = re.sub(r"\s+", " ", (r.question_text or "").strip()).lower()
        if norm_q:
            entry = faq_groups.get(norm_q)
            if entry is None:
                faq_groups[norm_q] = {
                    "question_text": re.sub(r"\s+", " ", r.question_text.strip()),
                    "count": 1,
                    "grounded_count": 1 if r.grounded else 0,
                    "last_asked_at": th_dt.isoformat(),
                }
            else:
                entry["count"] = int(entry["count"]) + 1
                if r.grounded:
                    entry["grounded_count"] = int(entry["grounded_count"]) + 1

        for title in _parse_cited_docs(r.cited_documents):
            doc_counter[title] += 1

    daily_series = [
        {"date": d_key, **counts} for d_key, counts in daily_buckets.items()
    ]

    by_source = sorted(
        [
            {
                "source": src,
                "label": _source_label(src),
                "total": info["total"],
                "grounded": info["grounded"],
                "grounded_rate_percent": (
                    round((info["grounded"] / info["total"]) * 100.0, 1) if info["total"] > 0 else 0.0
                ),
            }
            for src, info in src_counts.items()
        ],
        key=lambda x: x["total"],
        reverse=True,
    )

    top_questions = sorted(
        faq_groups.values(),
        key=lambda x: (int(x["count"]), str(x["last_asked_at"])),
        reverse=True,
    )[:10]

    top_cited_documents = [
        {"title": title, "count": cnt} for title, cnt in doc_counter.most_common(10)
    ]

    return {
        "days": days,
        "kpis": {
            "total_questions": total,
            "today_questions": today_count,
            "grounded_count": grounded_count,
            "ungrounded_count": ungrounded_count,
            "error_count": error_count,
            "grounded_rate_percent": grounded_rate,
            "avg_latency_ms": avg_latency_ms,
            "feedback_up_count": feedback_up_count,
            "feedback_down_count": feedback_down_count,
            "verified_qa_hits": verified_qa_hits,
        },
        "daily_series": daily_series,
        "by_source": by_source,
        "top_questions": top_questions,
        "top_cited_documents": top_cited_documents,
        "available_sources": available_sources,
    }


@router.get("/api/admin/query-logs")
def list_query_logs(
    days: int = Query(default=30, ge=0, le=365),
    q: Optional[str] = Query(default=None),
    source: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    feedback_filter: Optional[str] = Query(default=None, alias="feedback"),
    limit: int = Query(default=30, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    _user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.KNOWLEDGE_ADMIN)),
) -> Dict[str, object]:
    """Return paginated searchable question & answer logs (newest first)."""
    base_stmt = _apply_filters(select(ChatQueryLog), days, q, source, status_filter, feedback_filter)
    count_stmt = _apply_filters(
        select(func.count(ChatQueryLog.id)), days, q, source, status_filter, feedback_filter
    )

    total = int(db.scalar(count_stmt) or 0)
    rows = list(
        db.scalars(
            base_stmt.order_by(ChatQueryLog.created_at.desc(), ChatQueryLog.id.desc())
            .offset(offset)
            .limit(limit)
        ).all()
    )

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [_serialize_log(r) for r in rows],
    }


@router.get("/api/admin/query-logs/export")
def export_query_logs_csv(
    days: int = Query(default=30, ge=0, le=365),
    q: Optional[str] = Query(default=None),
    source: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    feedback_filter: Optional[str] = Query(default=None, alias="feedback"),
    db: Session = Depends(get_db),
    _user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.KNOWLEDGE_ADMIN)),
) -> Response:
    """Export filtered Q&A logs as UTF-8 BOM CSV so Thai characters open crisply in Excel."""
    stmt = _apply_filters(select(ChatQueryLog), days, q, source, status_filter, feedback_filter)
    rows = list(
        db.scalars(
            stmt.order_by(ChatQueryLog.created_at.desc(), ChatQueryLog.id.desc()).limit(10000)
        ).all()
    )

    buf = io.StringIO()
    # UTF-8 BOM guarantees Excel on Windows recognizes Thai UTF-8 automatically
    buf.write("\ufeff")
    writer = csv.writer(buf)
    writer.writerow(
        [
            "ลำดับ",
            "วันที่-เวลา (พ.ศ.)",
            "ช่องทางการถาม",
            "หมวดหมู่ / ขอบเขต",
            "คำถามจากผู้ใช้งาน",
            "คำตอบจากน้อง OVEC",
            "สถานะการตอบ",
            "ผลประเมินผู้ใช้",
            "ข้อเสนอแนะผู้ใช้",
            "คะแนนความตรง (%)",
            "เอกสารอ้างอิง",
            "เวลาตอบ (ms)",
            "โดเมนที่มา",
            "IP (ปิดบางส่วน)",
        ]
    )

    for idx, r in enumerate(rows, start=1):
        if r.had_error:
            st_label = "เกิดข้อผิดพลาด"
        elif r.grounded:
            st_label = "พบเอกสารอ้างอิง"
        else:
            st_label = "ไม่พบเอกสาร (Knowledge Gap)"
        fb_label = (
            "ตรงประเด็น"
            if r.feedback_rating == "up"
            else ("ต้องปรับปรุง" if r.feedback_rating == "down" else "ยังไม่ประเมิน")
        )
        cited = " | ".join(_parse_cited_docs(r.cited_documents))
        writer.writerow(
            [
                idx,
                _format_thai_datetime(r.created_at),
                _source_label(r.source),
                r.category_name or "ทุกหมวดหมู่",
                r.question_text,
                r.answer_text or (r.error_message or ""),
                st_label,
                fb_label,
                r.feedback_note or "",
                round(float(r.top_score or 0.0) * 100.0, 1),
                cited,
                int(r.latency_ms or 0),
                r.source_origin or "",
                r.client_ip_masked or "",
            ]
        )

    date_stamp = datetime.now(THAILAND_TZ).strftime("%Y%m%d_%H%M")
    filename = f"ovec_guide_questions_{date_stamp}.csv"
    return Response(
        content=buf.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.delete("/api/admin/query-logs/{log_id}")
def delete_single_query_log(
    log_id: int,
    db: Session = Depends(get_db),
    _user: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
) -> Dict[str, object]:
    """Delete a single question history entry (Super Admin only)."""
    row = db.get(ChatQueryLog, log_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบรายการประวัติคำถามที่ระบุ",
        )
    db.delete(row)
    db.commit()
    return {"message": "ลบรายการประวัติคำถามเรียบร้อยแล้ว", "deleted_id": log_id}


@router.delete("/api/admin/query-logs")
def prune_query_logs(
    older_than_days: int = Query(default=90, ge=1, le=3650),
    db: Session = Depends(get_db),
    _user: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
) -> Dict[str, object]:
    """Prune historical question logs older than N days (Super Admin only)."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=older_than_days)
    res = db.execute(delete(ChatQueryLog).where(ChatQueryLog.created_at < cutoff))
    db.commit()
    deleted = int(res.rowcount or 0)
    return {
        "message": f"ล้างประวัติคำถามที่เก่ากว่า {older_than_days} วันแล้ว ({deleted} รายการ)",
        "deleted_count": deleted,
    }
