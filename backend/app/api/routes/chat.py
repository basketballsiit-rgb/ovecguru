"""Hybrid RAG & Server-Sent Events (SSE) Streaming Chatbot Endpoint (/api/chat/stream)."""

import json
import time
from typing import AsyncGenerator, List, Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import get_db
from app.models import DocumentCategory, DocumentGroup
from app.schemas.chat import ChatStreamRequest
from app.services.ai_client import (
    AIClientError,
    get_live_ai_config,
    is_ai_configured,
    stream_chat_completion,
)
from app.services.query_logger import extract_client_ip, record_chat_query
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

router = APIRouter(tags=["Chatbot Streaming (RAG)"])

UNGROUNDED_FALLBACK_MESSAGE = (
    "ขออภัยครับ ขณะนี้ยังไม่พบประกาศ ระเบียบ หรือเอกสารอ้างอิงที่เปิดใช้งานอยู่ในคลังความรู้ สอศ. "
    "ที่ตรงกับคำถามของคุณอย่างเพียงพอ เพื่อความถูกต้องตามหลัก Strict Grounding ระบบจึงไม่สามารถตอบคำถามนี้ได้ "
    "ทั้งนี้ระบบได้บันทึกคำถามนี้ไว้ในรายการ Knowledge Gaps เพื่อให้ผู้ดูแลคลังความรู้เร่งจัดหาและอัปเดตเอกสารเพิ่มเติมแล้วครับ"
)


def _sse_event(event_name: str, payload: dict) -> str:
    return f"event: {event_name}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


@router.post("/api/chat/stream")
async def chat_stream(
    payload: ChatStreamRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """Hybrid Search (ACTIVE docs only) + Strict Grounding SSE Streaming response.

    SSE Event Protocol:
      1. `event: metadata` -> {"grounded": bool, "citations": [...], "knowledge_gap_logged": bool, ...}
      2. `event: token`    -> {"text": "..."} (streamed incrementally from Cloud LLM)
      3. `event: error`    -> {"message": "..."} (only if upstream LLM fails)
      4. `event: done`     -> {"ok": true}
    """
    req_t0 = time.monotonic()
    raw_source = (payload.source or "main_chat").strip().lower()
    chat_source = "floating_mascot" if raw_source == "floating_mascot" else "main_chat"
    client_ip = extract_client_ip(request)
    source_origin = request.headers.get("origin") or request.headers.get("referer") or None

    scope_category_name: Optional[str] = None
    if payload.category_id is not None:
        cat = db.get(DocumentCategory, payload.category_id)
        if cat is not None:
            scope_category_name = cat.name
    elif payload.group_id is not None:
        grp = db.get(DocumentGroup, payload.group_id)
        if grp is not None:
            scope_category_name = grp.name

    history_dicts = (
        [{"role": h.role, "content": h.content} for h in payload.history[-4:]]
        if payload.history
        else None
    )

    set_ai_call_source(chat_source)
    matched_items, verified_matches, search_note = await hybrid_search_with_verified_qas(
        db=db,
        question=payload.question,
        category_id=payload.category_id,
        group_id=payload.group_id,
        document_id=payload.document_id,
        top_k=payload.top_k,
        history=history_dicts,
    )

    live_cfg = get_live_ai_config()
    min_threshold = max(float(live_cfg.get("rag_min_relevance_score", settings.RAG_MIN_RELEVANCE_SCORE)), 0.55)

    top_item = matched_items[0] if matched_items else None
    top_score = float(top_item["score"]) if top_item else 0.0
    top_vec = float(top_item.get("vector_score", 0.0)) if top_item else 0.0
    top_kw = float(top_item.get("keyword_score", 0.0)) if top_item else 0.0

    # Check if an expert-verified Golden Q&A matches strongly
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

    # When user explicitly clicks a specific citation document_id, always answer from that document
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

    if not is_grounded:
        gap = record_knowledge_gap(
            db=db,
            question=payload.question,
            suggested_category=scope_category_name,
        )
        ungrounded_log_id = record_chat_query(
            question_text=payload.question,
            answer_text=UNGROUNDED_FALLBACK_MESSAGE,
            source=chat_source,
            source_origin=source_origin,
            client_ip=client_ip,
            category_name=scope_category_name or "ทุกหมวดหมู่",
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
            yield _sse_event("token", {"text": UNGROUNDED_FALLBACK_MESSAGE})
            yield _sse_event("done", {"ok": True, "query_log_id": ungrounded_log_id})

        return StreamingResponse(
            ungrounded_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    # Increment VerifiedQA hit counter when matched
    matched_vqa_id: Optional[int] = None
    matched_vqa_ref: Optional[str] = None
    matched_vqa_answer: Optional[str] = None
    if top_vqa is not None:
        matched_vqa_id = int(top_vqa.id)
        matched_vqa_ref = top_vqa.reference_note
        matched_vqa_answer = top_vqa.approved_answer
        top_vqa.hit_count = int(top_vqa.hit_count or 0) + 1
        db.commit()

    # Filter matched items to relevant chunks only for LLM context & citations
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
        payload.question,
        context_items,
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
                source=chat_source,
                source_origin=source_origin,
                client_ip=client_ip,
                category_name=scope_category_name or "ทุกหมวดหมู่",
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
                        "พบเอกสารอ้างอิงที่เกี่ยวข้องแล้ว (แสดงในการ์ดอ้างอิงด้านล่าง) "
                        "แต่ยังไม่ได้ตั้งค่า AI_API_KEY ในไฟล์ .env จึงยังไม่สามารถสรุปคำตอบผ่าน Cloud LLM API ได้ครับ"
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
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
