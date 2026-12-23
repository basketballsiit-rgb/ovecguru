"""Embeddable 'น้อง OVEC' Mascot Widget Management & Public Scoped Streaming APIs."""

import json
import re
import time
from collections import deque
from typing import AsyncGenerator, Deque, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.api.deps import ensure_group_access, get_allowed_group_ids, require_permission
from app.core.config import settings
from app.db.session import get_db
from app.models import (
    DocumentCategory,
    DocumentGroup,
    User,
    WidgetClient,
)
from app.models.widget import generate_widget_key
from app.schemas.widget import (
    WidgetAdminResponse,
    WidgetChatStreamRequest,
    WidgetCreateRequest,
    WidgetPublicConfigResponse,
    WidgetUpdateRequest,
)
from app.services.ai_client import (
    AIClientError,
    get_live_ai_config,
    is_ai_configured,
    stream_chat_completion,
)
from app.services.query_logger import record_chat_query
from app.services.rag import (
    build_citation_cards,
    build_grounded_messages,
    enforce_male_polite_stream,
    expand_neighbor_chunks,
    hybrid_search_with_verified_qas,
    normalize_male_polite_text,
    record_knowledge_gap,
)
from app.services.usage_logger import set_ai_call_source

router = APIRouter(tags=["Embeddable Mascot Widgets (น้อง OVEC)"])
widget_manager = require_permission("widgets")

# Lightweight in-memory sliding-window rate limiter keyed by (widget_key, client_ip)
_RATE_WINDOW_SECONDS = 60.0
_rate_buckets: Dict[Tuple[str, str], Deque[float]] = {}

WIDGET_UNGROUNDED_FALLBACK = (
    "ขออภัยครับ ขณะนี้น้อง OVEC ยังไม่พบประกาศหรือระเบียบที่บังคับใช้อยู่ในขอบเขตเอกสารของระบบนี้ "
    "ที่ตรงกับคำถามของคุณอย่างเพียงพอ เพื่อความถูกต้องตามหลัก Strict Grounding ระบบจึงบันทึกคำถามนี้ไว้ให้เจ้าหน้าที่ สอศ. "
    "เร่งอัปเดตเอกสารเพิ่มเติมแล้วครับ"
)


def _sse_event(event_name: str, payload: dict) -> str:
    return f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _parse_sample_questions(raw: Optional[str]) -> List[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(q).strip() for q in parsed if str(q).strip()][:6]
    except (ValueError, TypeError):
        pass
    return []


def _scope_label_for(widget: WidgetClient) -> str:
    if widget.category is not None:
        return f"หมวดหมู่: {widget.category.name}"
    if widget.group is not None:
        return f"กลุ่มประเภท: {widget.group.name}"
    return "คลังความรู้ สอศ. ทั้งหมด"


def _to_admin_response(widget: WidgetClient) -> WidgetAdminResponse:
    return WidgetAdminResponse(
        id=widget.id,
        name=widget.name,
        widget_key=widget.widget_key,
        mascot_name=widget.mascot_name,
        greeting_message=widget.greeting_message,
        bubble_prompt=widget.bubble_prompt,
        group_id=widget.group_id,
        group_name=widget.group.name if widget.group else None,
        category_id=widget.category_id,
        category_name=widget.category.name if widget.category else None,
        scope_label=_scope_label_for(widget),
        sample_questions=_parse_sample_questions(widget.sample_questions),
        allowed_origins=widget.allowed_origins or "*",
        position=widget.position or "bottom-right",
        rate_limit_per_min=widget.rate_limit_per_min or 20,
        is_active=bool(widget.is_active),
        total_queries=int(widget.total_queries or 0),
        created_at=widget.created_at,
        updated_at=widget.updated_at,
    )


def _extract_origin(url_or_origin: Optional[str]) -> str:
    if not url_or_origin:
        return ""
    val = url_or_origin.strip()
    if not val or val == "null":
        return ""
    parsed = urlparse(val if "://" in val else f"https://{val}")
    if not parsed.hostname:
        return ""
    port_part = f":{parsed.port}" if parsed.port else ""
    scheme = parsed.scheme or "https"
    return f"{scheme.lower()}://{parsed.hostname.lower()}{port_part}"


def _extract_host(url_or_origin: Optional[str]) -> str:
    if not url_or_origin:
        return ""
    val = url_or_origin.strip()
    if not val or val == "null":
        return ""
    parsed = urlparse(val if "://" in val else f"https://{val}")
    return (parsed.hostname or "").lower()


def _is_origin_allowed(
    allowed_origins_raw: str,
    candidate_origin: str,
    request: Request,
) -> bool:
    """Validate embedding origin against allowed_origins (supports '*', exact origin, hostname, or '*.domain')."""
    entries = [
        e.strip().rstrip("/")
        for e in re.split(r"[\s,;]+", (allowed_origins_raw or "*").strip())
        if e.strip()
    ]
    if not entries or "*" in entries:
        return True

    cand_origin = _extract_origin(candidate_origin)
    cand_host = _extract_host(candidate_origin)

    # Always permit same-host previews (e.g. RAG Console preview tab on our own domain)
    server_host = (request.headers.get("host") or "").split(":")[0].lower()
    if cand_host and server_host and cand_host == server_host:
        return True
    if cand_host in ("localhost", "127.0.0.1") and settings.APP_ENV != "production":
        return True

    if not cand_host:
        return False

    for rule in entries:
        rule_lower = rule.lower()
        # Wildcard subdomain e.g. *.npc.ac.th or https://*.npc.ac.th
        if "*." in rule_lower:
            suffix = rule_lower.split("*.", 1)[1].split("/", 1)[0].split(":", 1)[0]
            if suffix and (cand_host == suffix or cand_host.endswith(f".{suffix}")):
                return True
            continue
        if "://" in rule_lower:
            if cand_origin == _extract_origin(rule_lower):
                return True
        else:
            if cand_host == _extract_host(rule_lower):
                return True

    return False


def _client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for")
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    real_ip = request.headers.get("x-real-ip")
    if real_ip:
        return real_ip.strip()
    return request.client.host if request.client else "unknown"


def _check_rate_limit(widget_key: str, ip: str, limit_per_min: int) -> None:
    now = time.monotonic()
    # Prevent unbounded memory growth on low-RAM servers
    if len(_rate_buckets) > 2000:
        stale_keys = [
            k for k, q in _rate_buckets.items() if not q or (now - q[-1]) > _RATE_WINDOW_SECONDS
        ]
        for k in stale_keys:
            _rate_buckets.pop(k, None)

    bucket_key = (widget_key, ip)
    bucket = _rate_buckets.setdefault(bucket_key, deque())
    cutoff = now - _RATE_WINDOW_SECONDS
    while bucket and bucket[0] < cutoff:
        bucket.popleft()

    if len(bucket) >= limit_per_min:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"ส่งคำถามถี่เกินกำหนด (จำกัด {limit_per_min} ครั้ง/นาทีต่อผู้ใช้งาน) "
                "กรุณารอสักครู่แล้วลองใหม่อีกครั้งครับ"
            ),
        )
    bucket.append(now)


def _apply_widget_cors(headers: Dict[str, str], request: Request) -> None:
    origin = request.headers.get("origin")
    if origin:
        headers["Access-Control-Allow-Origin"] = origin
        headers["Vary"] = "Origin"
    else:
        headers["Access-Control-Allow-Origin"] = "*"
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    headers["Access-Control-Allow-Headers"] = "Content-Type, X-Widget-Origin"


def _validate_scope_ids(
    db: Session,
    group_id: Optional[int],
    category_id: Optional[int],
) -> Tuple[Optional[int], Optional[int]]:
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


# ==============================================================================
# Admin Widget Management CRUD (RAG Console)
# ==============================================================================


@router.get("/api/admin/widgets", response_model=List[WidgetAdminResponse])
def list_widgets(
    db: Session = Depends(get_db),
    current_user: User = Depends(widget_manager),
) -> List[WidgetAdminResponse]:
    stmt = (
        select(WidgetClient)
        .options(joinedload(WidgetClient.group), joinedload(WidgetClient.category))
        .order_by(WidgetClient.created_at.desc(), WidgetClient.id.desc())
    )
    allowed_groups = get_allowed_group_ids(current_user)
    if allowed_groups is not None:
        stmt = stmt.where(WidgetClient.group_id.in_(allowed_groups))
    items = db.scalars(stmt).all()
    return [_to_admin_response(w) for w in items]


@router.post(
    "/api/admin/widgets",
    response_model=WidgetAdminResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_widget(
    payload: WidgetCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(widget_manager),
) -> WidgetAdminResponse:
    group_id, category_id = _validate_scope_ids(db, payload.group_id, payload.category_id)
    ensure_group_access(current_user, group_id)
    cleaned_samples = [q.strip() for q in payload.sample_questions if q.strip()][:6]

    widget = WidgetClient(
        name=payload.name.strip(),
        widget_key=generate_widget_key(),
        mascot_name=payload.mascot_name.strip() or "น้อง OVEC",
        greeting_message=payload.greeting_message.strip(),
        bubble_prompt=payload.bubble_prompt.strip(),
        group_id=group_id,
        category_id=category_id,
        sample_questions=json.dumps(cleaned_samples, ensure_ascii=False),
        allowed_origins=(payload.allowed_origins or "*").strip() or "*",
        position=payload.position,
        rate_limit_per_min=payload.rate_limit_per_min,
        is_active=payload.is_active,
        created_by=current_user.id,
    )
    db.add(widget)
    db.commit()

    loaded = db.scalar(
        select(WidgetClient)
        .options(joinedload(WidgetClient.group), joinedload(WidgetClient.category))
        .where(WidgetClient.id == widget.id)
    )
    return _to_admin_response(loaded)


@router.patch("/api/admin/widgets/{widget_id}", response_model=WidgetAdminResponse)
def update_widget(
    widget_id: int,
    payload: WidgetUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(widget_manager),
) -> WidgetAdminResponse:
    widget = db.scalar(
        select(WidgetClient)
        .options(joinedload(WidgetClient.group), joinedload(WidgetClient.category))
        .where(WidgetClient.id == widget_id)
    )
    if widget is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบโปรไฟล์ Widget ที่ระบุ",
        )
    ensure_group_access(current_user, widget.group_id)

    if payload.name is not None:
        widget.name = payload.name.strip()
    if payload.mascot_name is not None:
        widget.mascot_name = payload.mascot_name.strip() or "น้อง OVEC"
    if payload.greeting_message is not None:
        widget.greeting_message = payload.greeting_message.strip()
    if payload.bubble_prompt is not None:
        widget.bubble_prompt = payload.bubble_prompt.strip()
    if payload.clear_scope:
        if get_allowed_group_ids(current_user) is not None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="บัญชีที่จำกัดขอบเขตกลุ่มงานไม่สามารถตั้งค่า Widget ให้ครอบคลุมทุกกลุ่มงานได้",
            )
        widget.group_id = None
        widget.category_id = None
    elif payload.group_id is not None or payload.category_id is not None:
        g_id, c_id = _validate_scope_ids(db, payload.group_id, payload.category_id)
        ensure_group_access(current_user, g_id)
        widget.group_id = g_id
        widget.category_id = c_id
    if payload.sample_questions is not None:
        cleaned_samples = [q.strip() for q in payload.sample_questions if q.strip()][:6]
        widget.sample_questions = json.dumps(cleaned_samples, ensure_ascii=False)
    if payload.allowed_origins is not None:
        widget.allowed_origins = payload.allowed_origins.strip() or "*"
    if payload.position is not None:
        widget.position = payload.position
    if payload.rate_limit_per_min is not None:
        widget.rate_limit_per_min = payload.rate_limit_per_min
    if payload.is_active is not None:
        widget.is_active = payload.is_active

    db.commit()
    db.expire_all()
    refreshed = db.scalar(
        select(WidgetClient)
        .options(joinedload(WidgetClient.group), joinedload(WidgetClient.category))
        .where(WidgetClient.id == widget_id)
    )
    return _to_admin_response(refreshed)


@router.post("/api/admin/widgets/{widget_id}/rotate-key", response_model=WidgetAdminResponse)
def rotate_widget_key(
    widget_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(widget_manager),
) -> WidgetAdminResponse:
    widget = db.scalar(
        select(WidgetClient)
        .options(joinedload(WidgetClient.group), joinedload(WidgetClient.category))
        .where(WidgetClient.id == widget_id)
    )
    if widget is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบโปรไฟล์ Widget ที่ระบุ",
        )
    ensure_group_access(current_user, widget.group_id)
    widget.widget_key = generate_widget_key()
    db.commit()
    db.refresh(widget)
    return _to_admin_response(widget)


@router.delete("/api/admin/widgets/{widget_id}")
def delete_widget(
    widget_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(widget_manager),
) -> dict:
    widget = db.get(WidgetClient, widget_id)
    if widget is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบโปรไฟล์ Widget ที่ระบุ",
        )
    ensure_group_access(current_user, widget.group_id)
    db.delete(widget)
    db.commit()
    return {"message": "ลบโปรไฟล์ Widget เรียบร้อยแล้ว", "deleted_widget_id": widget_id}


# ==============================================================================
# Public Embeddable Widget Endpoints (Origin-Validated + Rate-Limited)
# ==============================================================================


@router.options("/api/widget/config/{widget_key}")
@router.options("/api/widget/chat/stream")
def widget_cors_preflight(request: Request) -> Response:
    resp = Response(status_code=status.HTTP_204_NO_CONTENT)
    headers: Dict[str, str] = {}
    _apply_widget_cors(headers, request)
    for k, v in headers.items():
        resp.headers[k] = v
    return resp


@router.get("/api/widget/config/{widget_key}", response_model=WidgetPublicConfigResponse)
def get_public_widget_config(
    widget_key: str,
    request: Request,
    response: Response,
    parent_origin: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
) -> WidgetPublicConfigResponse:
    """Return public configuration for an embedded 'น้อง OVEC' widget after verifying domain allowlist."""
    widget = db.scalar(
        select(WidgetClient)
        .options(joinedload(WidgetClient.group), joinedload(WidgetClient.category))
        .where(WidgetClient.widget_key == widget_key)
    )
    if widget is None or not widget.is_active:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบ Widget หรือ Widget นี้ถูกปิดใช้งานชั่วคราว",
        )

    candidate_origin = (
        request.headers.get("origin")
        or parent_origin
        or request.headers.get("referer")
        or ""
    )
    if not _is_origin_allowed(widget.allowed_origins, candidate_origin, request):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="โดเมนนี้ไม่ได้รับอนุญาตให้เรียกใช้งาน Widget น้อง OVEC",
        )

    cors_headers: Dict[str, str] = {}
    _apply_widget_cors(cors_headers, request)
    for k, v in cors_headers.items():
        response.headers[k] = v

    return WidgetPublicConfigResponse(
        widget_key=widget.widget_key,
        name=widget.name,
        mascot_name=widget.mascot_name or "น้อง OVEC",
        greeting_message=widget.greeting_message,
        bubble_prompt=widget.bubble_prompt,
        scope_label=_scope_label_for(widget),
        sample_questions=_parse_sample_questions(widget.sample_questions),
        position=widget.position or "bottom-right",
        is_active=bool(widget.is_active),
    )


@router.post("/api/widget/chat/stream")
async def widget_chat_stream(
    payload: WidgetChatStreamRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """Scoped, domain-checked, rate-limited SSE chat stream for embedded 'น้อง OVEC' widgets."""
    widget = db.scalar(
        select(WidgetClient)
        .options(joinedload(WidgetClient.group), joinedload(WidgetClient.category))
        .where(WidgetClient.widget_key == payload.widget_key)
    )
    if widget is None or not widget.is_active:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบ Widget หรือ Widget นี้ถูกปิดใช้งานชั่วคราว",
        )

    candidate_origin = (
        payload.parent_origin
        or request.headers.get("x-widget-origin")
        or request.headers.get("origin")
        or request.headers.get("referer")
        or ""
    )
    if not _is_origin_allowed(widget.allowed_origins, candidate_origin, request):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="โดเมนนี้ไม่ได้รับอนุญาตให้ใช้งาน Widget น้อง OVEC",
        )

    req_t0 = time.monotonic()
    client_ip = _client_ip(request)
    _check_rate_limit(widget.widget_key, client_ip, widget.rate_limit_per_min or 20)

    # Increment usage counter
    widget.total_queries = int(widget.total_queries or 0) + 1
    db.commit()

    widget_source = f"widget:{widget.name}"
    widget_scope_label = _scope_label_for(widget)
    set_ai_call_source(widget_source)

    history_dicts = (
        [{"role": h.role, "content": h.content} for h in payload.history[-4:]]
        if payload.history
        else None
    )

    # Run hybrid search strictly scoped to the widget's configured group/category (+ Verified Q&A)
    matched_items, verified_matches, search_note = await hybrid_search_with_verified_qas(
        db=db,
        question=payload.question,
        category_id=widget.category_id,
        group_id=widget.group_id if widget.category_id is None else None,
        document_id=payload.document_id,
        top_k=payload.top_k,
        history=history_dicts,
    )

    live_cfg = get_live_ai_config()
    min_threshold = max(
        float(live_cfg.get("rag_min_relevance_score", settings.RAG_MIN_RELEVANCE_SCORE)),
        0.55,
    )

    top_item = matched_items[0] if matched_items else None
    top_score = float(top_item["score"]) if top_item else 0.0
    top_vec = float(top_item.get("vector_score", 0.0)) if top_item else 0.0
    top_kw = float(top_item.get("keyword_score", 0.0)) if top_item else 0.0

    strong_verified = [
        v
        for v in verified_matches
        if float(v["score"]) >= 0.68
        or (float(v.get("vector_score", 0.0)) >= 0.74 and float(v["score"]) >= 0.62)
    ]
    top_vqa_item = strong_verified[0] if strong_verified else None
    top_vqa = top_vqa_item["qa"] if top_vqa_item else None
    vqa_score = float(top_vqa_item["score"]) if top_vqa_item else 0.0
    effective_top_score = max(top_score, vqa_score)

    if payload.document_id is not None:
        is_grounded = top_item is not None
    else:
        doc_grounded = (
            top_item is not None
            and (
                (top_score >= min_threshold and (top_vec >= 0.64 or top_kw >= 0.12))
                or (top_vec >= 0.70 and top_score >= 0.54)
            )
        )
        is_grounded = doc_grounded or (top_vqa is not None)

    stream_headers: Dict[str, str] = {
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
    }
    _apply_widget_cors(stream_headers, request)

    if not is_grounded:
        suggested_cat = widget.category.name if widget.category else (widget.group.name if widget.group else None)
        gap = record_knowledge_gap(
            db=db,
            question=payload.question,
            suggested_category=suggested_cat,
            source_widget=widget.name,
        )
        ungrounded_log_id = record_chat_query(
            question_text=payload.question,
            answer_text=WIDGET_UNGROUNDED_FALLBACK,
            source=widget_source,
            source_origin=candidate_origin or None,
            client_ip=client_ip,
            category_name=widget_scope_label,
            grounded=False,
            top_score=effective_top_score,
            cited_titles=[],
            latency_ms=round((time.monotonic() - req_t0) * 1000),
            had_error=False,
        )

        async def ungrounded_stream() -> AsyncGenerator[str, None]:
            yield _sse_event(
                "metadata",
                {
                    "grounded": False,
                    "top_score": effective_top_score,
                    "threshold": min_threshold,
                    "knowledge_gap_logged": True,
                    "knowledge_gap_id": gap.id,
                    "asked_count": gap.asked_count,
                    "citations": [],
                    "verified_qa_matched": False,
                    "verified_qa_reference": None,
                    "note": search_note,
                },
            )
            yield _sse_event("token", {"text": WIDGET_UNGROUNDED_FALLBACK})
            yield _sse_event("done", {"ok": True, "query_log_id": ungrounded_log_id})

        return StreamingResponse(
            ungrounded_stream(),
            media_type="text/event-stream",
            headers=stream_headers,
        )

    matched_vqa_id: Optional[int] = None
    matched_vqa_ref: Optional[str] = None
    matched_vqa_answer: Optional[str] = None
    if top_vqa is not None:
        matched_vqa_id = int(top_vqa.id)
        matched_vqa_ref = top_vqa.reference_note
        matched_vqa_answer = top_vqa.approved_answer
        top_vqa.hit_count = int(top_vqa.hit_count or 0) + 1
        db.commit()

    relevant_items = [
        item
        for item in matched_items
        if float(item["score"]) >= max(min_threshold * 0.85, 0.45)
    ]
    if not relevant_items and matched_items and top_vqa is None:
        relevant_items = matched_items[:1]

    citation_cards = build_citation_cards(db, relevant_items)
    cited_titles = [str(c.get("title") or "").strip() for c in citation_cards if c.get("title")]
    context_items = expand_neighbor_chunks(db, relevant_items, max_total=5)
    llm_messages = build_grounded_messages(
        question=payload.question,
        matched_items=context_items,
        assistant_name=widget.mascot_name or "น้อง OVEC",
        system_context=f"{widget.name} ({widget_scope_label})",
        verified_qas=strong_verified,
        history=history_dicts,
    )

    async def grounded_stream() -> AsyncGenerator[str, None]:
        answer_parts: List[str] = []
        had_error = False
        err_msg: Optional[str] = None
        logged = False

        def _persist_log() -> Optional[int]:
            nonlocal logged
            if logged:
                return None
            logged = True
            return record_chat_query(
                question_text=payload.question,
                answer_text="".join(answer_parts).strip() or None,
                source=widget_source,
                source_origin=candidate_origin or None,
                client_ip=client_ip,
                category_name=widget_scope_label,
                grounded=True,
                top_score=effective_top_score,
                cited_titles=cited_titles,
                latency_ms=round((time.monotonic() - req_t0) * 1000),
                had_error=had_error,
                error_message=err_msg,
                matched_verified_qa_id=matched_vqa_id,
            )

        try:
            yield _sse_event(
                "metadata",
                {
                    "grounded": True,
                    "top_score": effective_top_score,
                    "threshold": min_threshold,
                    "knowledge_gap_logged": False,
                    "citations": citation_cards,
                    "verified_qa_matched": matched_vqa_id is not None,
                    "verified_qa_reference": matched_vqa_ref,
                    "note": search_note,
                },
            )

            if not is_ai_configured():
                if matched_vqa_answer:
                    direct_ans = normalize_male_polite_text(matched_vqa_answer)
                    if matched_vqa_ref:
                        direct_ans = f"{direct_ans}\n\nอ้างอิง: {matched_vqa_ref}"
                    answer_parts.append(direct_ans)
                    yield _sse_event("token", {"text": direct_ans})
                else:
                    fallback_msg = (
                        "น้อง OVEC พบเอกสารอ้างอิงที่เกี่ยวข้องแล้ว (แสดงด้านล่าง) "
                        "แต่ยังไม่ได้ตั้งค่า AI_API_KEY จึงยังไม่สามารถสรุปคำตอบผ่าน Cloud LLM API ได้ครับ"
                    )
                    answer_parts.append(fallback_msg)
                    yield _sse_event("token", {"text": fallback_msg})
                log_id = _persist_log()
                yield _sse_event("done", {"ok": True, "query_log_id": log_id})
                return

            try:
                async for delta_text in enforce_male_polite_stream(
                    stream_chat_completion(llm_messages, temperature=0.1)
                ):
                    answer_parts.append(delta_text)
                    yield _sse_event("token", {"text": delta_text})
            except AIClientError as exc:
                had_error = True
                err_msg = str(exc)
                yield _sse_event("error", {"message": err_msg})

            log_id = _persist_log()
            yield _sse_event("done", {"ok": True, "query_log_id": log_id})
        finally:
            if not logged:
                _persist_log()

    return StreamingResponse(
        grounded_stream(),
        media_type="text/event-stream",
        headers=stream_headers,
    )
