"""User Answer Feedback (👍/👎) and Expert-Approved Verified Q&A (Golden Answers) Training APIs."""

import logging
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.api.deps import ensure_group_access, get_allowed_group_ids, require_permission
from app.db.session import get_db
from app.models import (
    ChatQueryLog,
    DocumentCategory,
    DocumentGroup,
    KnowledgeGap,
    KnowledgeGapStatus,
    User,
    VerifiedQA,
)
from app.services.ai_client import AIClientError, create_embeddings, is_ai_configured
from app.services.ocr import sanitize_extracted_text
from app.services.rag import invalidate_rag_caches
from app.services.usage_logger import set_ai_call_source

logger = logging.getLogger("ovec_guru.training")

router = APIRouter(tags=["User Feedback & Verified Q&A Training"])
training_manager = require_permission("training")

THAILAND_TZ = timezone(timedelta(hours=7))


def _to_th_iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(THAILAND_TZ).isoformat()


def _clean_text(val: Optional[str], max_len: Optional[int] = None) -> Optional[str]:
    if val is None:
        return None
    cleaned = sanitize_extracted_text(val).strip()
    if not cleaned:
        return None
    if max_len is not None and len(cleaned) > max_len:
        return cleaned[:max_len]
    return cleaned


def _apply_feedback_cors(response: Response, request: Request) -> None:
    origin = request.headers.get("origin")
    if origin:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Vary"] = "Origin"
    else:
        response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Methods"] = "POST, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"


class AnswerFeedbackRequest(BaseModel):
    query_log_id: int = Field(..., ge=1)
    rating: str = Field(..., pattern="^(up|down)$")
    note: Optional[str] = Field(default=None, max_length=500)


class VerifiedQACreateRequest(BaseModel):
    question_pattern: str = Field(..., min_length=2, max_length=2000)
    keywords: Optional[str] = Field(default=None, max_length=1000)
    approved_answer: str = Field(..., min_length=2, max_length=12000)
    reference_note: Optional[str] = Field(default=None, max_length=500)
    group_id: Optional[int] = None
    category_id: Optional[int] = None
    source_query_log_id: Optional[int] = None
    is_active: bool = True


class VerifiedQAUpdateRequest(BaseModel):
    question_pattern: Optional[str] = Field(default=None, min_length=2, max_length=2000)
    keywords: Optional[str] = Field(default=None, max_length=1000)
    approved_answer: Optional[str] = Field(default=None, min_length=2, max_length=12000)
    reference_note: Optional[str] = Field(default=None, max_length=500)
    group_id: Optional[int] = None
    category_id: Optional[int] = None
    clear_scope: bool = False
    is_active: Optional[bool] = None


def _serialize_qa(qa: VerifiedQA) -> Dict[str, object]:
    if qa.category is not None:
        scope_label = f"หมวดหมู่: {qa.category.name}"
    elif qa.group is not None:
        scope_label = f"กลุ่มงาน: {qa.group.name}"
    else:
        scope_label = "ทุกหมวดหมู่ (คลังความรู้ สอศ. ทั้งหมด)"

    return {
        "id": qa.id,
        "question_pattern": qa.question_pattern,
        "keywords": qa.keywords or "",
        "approved_answer": qa.approved_answer,
        "reference_note": qa.reference_note or "",
        "group_id": qa.group_id,
        "group_name": qa.group.name if qa.group else None,
        "category_id": qa.category_id,
        "category_name": qa.category.name if qa.category else None,
        "scope_label": scope_label,
        "source_query_log_id": qa.source_query_log_id,
        "has_embedding": bool(qa.embedding is not None and len(qa.embedding) > 0),
        "is_active": bool(qa.is_active),
        "hit_count": int(qa.hit_count or 0),
        "approved_by_name": qa.approver.full_name if qa.approver else None,
        "created_at": _to_th_iso(qa.created_at),
        "updated_at": _to_th_iso(qa.updated_at),
    }


def _resolve_scope(
    db: Session,
    group_id: Optional[int],
    category_id: Optional[int],
) -> tuple:
    resolved_group_id = group_id
    resolved_cat_id = category_id
    if resolved_cat_id is not None:
        cat = db.get(DocumentCategory, resolved_cat_id)
        if cat is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="ไม่พบหมวดหมู่เอกสารที่เลือก",
            )
        resolved_group_id = cat.group_id
    elif resolved_group_id is not None:
        grp = db.get(DocumentGroup, resolved_group_id)
        if grp is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="ไม่พบกลุ่มประเภทเอกสารที่เลือก",
            )
    return resolved_group_id, resolved_cat_id


async def _embed_qa_text(question_pattern: str, keywords: Optional[str]) -> tuple:
    """Embed question_pattern + keywords cleanly; returns (vector_or_None, warning_or_None)."""
    if not is_ai_configured():
        return None, "ยังไม่ได้ตั้งค่า AI_API_KEY ระบบบันทึกคำตอบรับรองแบบจับคู่คำสำคัญไว้ก่อนแล้ว"
    embed_text = f"{question_pattern}\n{keywords or ''}".strip()
    try:
        set_ai_call_source("verified_qa_train")
        vectors = await create_embeddings([embed_text], batch_size=1)
        if vectors:
            return vectors[0], None
    except AIClientError as exc:
        logger.warning("VerifiedQA embedding skipped: %s", exc)
        return None, f"บันทึกคำตอบรับรองสำเร็จแล้ว แต่ยังสร้างเวกเตอร์ไม่สำเร็จ ({exc}) สามารถกดสร้างเวกเตอร์ใหม่ภายหลังได้"
    return None, None


# ==============================================================================
# Public User Feedback Endpoint (Main Chat + Floating Mascot + External Widgets)
# ==============================================================================


@router.options("/api/chat/feedback")
def feedback_cors_preflight(request: Request) -> Response:
    resp = Response(status_code=status.HTTP_204_NO_CONTENT)
    _apply_feedback_cors(resp, request)
    return resp


@router.post("/api/chat/feedback")
def submit_answer_feedback(
    payload: AnswerFeedbackRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> Dict[str, object]:
    """Record user 👍 (up) or 👎 (down) rating and optional comment on a chat response."""
    _apply_feedback_cors(response, request)

    log_row = db.get(ChatQueryLog, payload.query_log_id)
    if log_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบรายการคำตอบที่ต้องการประเมิน",
        )

    log_row.feedback_rating = payload.rating
    if payload.note is not None:
        log_row.feedback_note = _clean_text(payload.note, max_len=500)
    elif payload.rating == "up":
        log_row.feedback_note = None
    log_row.feedback_at = datetime.now(timezone.utc)
    db.commit()

    return {
        "ok": True,
        "query_log_id": log_row.id,
        "rating": log_row.feedback_rating,
        "note": log_row.feedback_note,
    }


# ==============================================================================
# Admin Verified Q&A (Golden Answers) Training CRUD
# ==============================================================================


@router.get("/api/admin/verified-qas")
def list_verified_qas(
    q: Optional[str] = Query(default=None),
    group_id: Optional[int] = Query(default=None),
    active_only: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: User = Depends(training_manager),
) -> Dict[str, object]:
    """List expert-approved Verified Q&As along with training KPIs and recent downvoted logs."""
    allowed_groups = get_allowed_group_ids(current_user)
    if allowed_groups is not None and group_id is not None:
        ensure_group_access(current_user, group_id)

    stmt = (
        select(VerifiedQA)
        .options(
            joinedload(VerifiedQA.group),
            joinedload(VerifiedQA.category),
            joinedload(VerifiedQA.approver),
        )
        .order_by(VerifiedQA.is_active.desc(), VerifiedQA.hit_count.desc(), VerifiedQA.updated_at.desc())
    )
    if allowed_groups is not None:
        stmt = stmt.where(VerifiedQA.group_id.in_(allowed_groups))
    if group_id is not None:
        stmt = stmt.where(VerifiedQA.group_id == group_id)
    if active_only:
        stmt = stmt.where(VerifiedQA.is_active.is_(True))
    if q and q.strip():
        pat = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                VerifiedQA.question_pattern.ilike(pat),
                VerifiedQA.keywords.ilike(pat),
                VerifiedQA.approved_answer.ilike(pat),
                VerifiedQA.reference_note.ilike(pat),
            )
        )

    items = list(db.scalars(stmt).all())

    # Scoped or global training stats
    all_qas_stmt = select(VerifiedQA)
    if allowed_groups is not None:
        all_qas_stmt = all_qas_stmt.where(VerifiedQA.group_id.in_(allowed_groups))
    all_qas = list(db.scalars(all_qas_stmt).all())
    trained_log_ids = {
        int(x.source_query_log_id) for x in all_qas if x.source_query_log_id is not None
    }

    # Fetch recent downvoted user queries that haven't been converted to a Verified Q&A yet
    down_rows = list(
        db.scalars(
            select(ChatQueryLog)
            .where(ChatQueryLog.feedback_rating == "down")
            .order_by(ChatQueryLog.feedback_at.desc(), ChatQueryLog.created_at.desc())
            .limit(20)
        ).all()
    )
    pending_downvoted = [
        {
            "id": r.id,
            "question_text": r.question_text,
            "answer_text": r.answer_text or "",
            "feedback_note": r.feedback_note or "",
            "category_name": r.category_name or "ทุกหมวดหมู่",
            "grounded": bool(r.grounded),
            "source": r.source,
            "created_at": _to_th_iso(r.created_at),
            "feedback_at": _to_th_iso(r.feedback_at),
        }
        for r in down_rows
        if r.id not in trained_log_ids
    ]

    total_up = int(
        db.scalar(
            select(func.count(ChatQueryLog.id)).where(ChatQueryLog.feedback_rating == "up")
        )
        or 0
    )
    total_down = int(
        db.scalar(
            select(func.count(ChatQueryLog.id)).where(ChatQueryLog.feedback_rating == "down")
        )
        or 0
    )

    return {
        "stats": {
            "total_qas": len(all_qas),
            "active_qas": sum(1 for x in all_qas if x.is_active),
            "embedded_qas": sum(
                1 for x in all_qas if x.embedding is not None and len(x.embedding) > 0
            ),
            "total_hits": sum(int(x.hit_count or 0) for x in all_qas),
            "feedback_up_total": total_up,
            "feedback_down_total": total_down,
            "pending_downvoted_count": len(pending_downvoted),
        },
        "items": [_serialize_qa(x) for x in items],
        "pending_downvoted": pending_downvoted,
    }


@router.post("/api/admin/verified-qas", status_code=status.HTTP_201_CREATED)
async def create_verified_qa(
    payload: VerifiedQACreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(training_manager),
) -> Dict[str, object]:
    """Create and embed a new expert-approved Verified Q&A to train น้อง OVEC."""
    clean_q = _clean_text(payload.question_pattern, max_len=2000)
    clean_a = _clean_text(payload.approved_answer, max_len=12000)
    if not clean_q or not clean_a:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="กรุณาระบุคำถามและคำตอบมาตรฐานให้ครบถ้วน",
        )
    clean_kw = _clean_text(payload.keywords, max_len=1000)
    clean_ref = _clean_text(payload.reference_note, max_len=500)
    group_id, category_id = _resolve_scope(db, payload.group_id, payload.category_id)
    ensure_group_access(current_user, group_id)

    vec, embed_warning = await _embed_qa_text(clean_q, clean_kw)

    qa = VerifiedQA(
        question_pattern=clean_q,
        keywords=clean_kw,
        approved_answer=clean_a,
        reference_note=clean_ref,
        group_id=group_id,
        category_id=category_id,
        source_query_log_id=payload.source_query_log_id,
        embedding=vec,
        is_active=payload.is_active,
        approved_by=current_user.id,
    )
    db.add(qa)

    # Auto-resolve any open KnowledgeGap with the exact same question text
    matching_gap = db.scalar(
        select(KnowledgeGap).where(
            func.lower(KnowledgeGap.question_text) == clean_q.lower(),
            KnowledgeGap.status.in_([KnowledgeGapStatus.OPEN, KnowledgeGapStatus.IN_PROGRESS]),
        )
    )
    if matching_gap is not None:
        matching_gap.status = KnowledgeGapStatus.RESOLVED

    db.commit()
    invalidate_rag_caches()
    loaded = db.scalar(
        select(VerifiedQA)
        .options(
            joinedload(VerifiedQA.group),
            joinedload(VerifiedQA.category),
            joinedload(VerifiedQA.approver),
        )
        .where(VerifiedQA.id == qa.id)
    )
    return {
        "item": _serialize_qa(loaded),
        "embedding_warning": embed_warning,
    }


@router.patch("/api/admin/verified-qas/{qa_id}")
async def update_verified_qa(
    qa_id: int,
    payload: VerifiedQAUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(training_manager),
) -> Dict[str, object]:
    """Update an existing Verified Q&A and refresh its vector embedding if question/keywords changed."""
    qa = db.get(VerifiedQA, qa_id)
    if qa is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบรายการคำตอบรับรองที่ระบุ",
        )
    ensure_group_access(current_user, qa.group_id)

    need_reembed = False
    if payload.question_pattern is not None:
        clean_q = _clean_text(payload.question_pattern, max_len=2000)
        if clean_q and clean_q != qa.question_pattern:
            qa.question_pattern = clean_q
            need_reembed = True
    if payload.keywords is not None:
        clean_kw = _clean_text(payload.keywords, max_len=1000)
        if clean_kw != qa.keywords:
            qa.keywords = clean_kw
            need_reembed = True
    if payload.approved_answer is not None:
        clean_a = _clean_text(payload.approved_answer, max_len=12000)
        if clean_a:
            qa.approved_answer = clean_a
    if payload.reference_note is not None:
        qa.reference_note = _clean_text(payload.reference_note, max_len=500)
    if payload.clear_scope:
        if get_allowed_group_ids(current_user) is not None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="บัญชีที่จำกัดขอบเขตกลุ่มงานไม่สามารถเปลี่ยนคำตอบรับรองเป็นแบบทุกหมวดหมู่ได้",
            )
        qa.group_id = None
        qa.category_id = None
    elif payload.group_id is not None or payload.category_id is not None:
        g_id, c_id = _resolve_scope(db, payload.group_id, payload.category_id)
        ensure_group_access(current_user, g_id)
        qa.group_id = g_id
        qa.category_id = c_id
    if payload.is_active is not None:
        qa.is_active = payload.is_active

    embed_warning = None
    if need_reembed or qa.embedding is None:
        vec, embed_warning = await _embed_qa_text(qa.question_pattern, qa.keywords)
        if vec is not None:
            qa.embedding = vec

    qa.approved_by = current_user.id
    db.commit()
    invalidate_rag_caches()
    db.expire_all()
    loaded = db.scalar(
        select(VerifiedQA)
        .options(
            joinedload(VerifiedQA.group),
            joinedload(VerifiedQA.category),
            joinedload(VerifiedQA.approver),
        )
        .where(VerifiedQA.id == qa_id)
    )
    return {
        "item": _serialize_qa(loaded),
        "embedding_warning": embed_warning,
    }


@router.post("/api/admin/verified-qas/{qa_id}/reembed")
async def reembed_verified_qa(
    qa_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(training_manager),
) -> Dict[str, object]:
    """Generate/refresh the semantic vector embedding for a Verified Q&A entry."""
    qa = db.get(VerifiedQA, qa_id)
    if qa is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบรายการคำตอบรับรองที่ระบุ",
        )
    ensure_group_access(current_user, qa.group_id)
    vec, warning = await _embed_qa_text(qa.question_pattern, qa.keywords)
    if vec is None:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=warning or "ไม่สามารถสร้างเวกเตอร์ได้",
        )
    qa.embedding = vec
    db.commit()
    db.expire_all()
    loaded = db.scalar(
        select(VerifiedQA)
        .options(
            joinedload(VerifiedQA.group),
            joinedload(VerifiedQA.category),
            joinedload(VerifiedQA.approver),
        )
        .where(VerifiedQA.id == qa_id)
    )
    return {"item": _serialize_qa(loaded)}


@router.delete("/api/admin/verified-qas/{qa_id}")
def delete_verified_qa(
    qa_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(training_manager),
) -> Dict[str, object]:
    """Delete a Verified Q&A entry within the user's authorized group scope."""
    qa = db.get(VerifiedQA, qa_id)
    if qa is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบรายการคำตอบรับรองที่ระบุ",
        )
    ensure_group_access(current_user, qa.group_id)
    db.delete(qa)
    db.commit()
    invalidate_rag_caches()
    return {"message": "ลบคำตอบรับรองเรียบร้อยแล้ว", "deleted_id": qa_id}
