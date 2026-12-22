"""Non-blocking, PDPA-safe question & answer logger for OVEC GUIDE."""

import json
import logging
from typing import List, Optional

from fastapi import Request

from app.db.session import SessionLocal
from app.models.query_log import ChatQueryLog
from app.services.ocr import sanitize_extracted_text

logger = logging.getLogger("ovec_guru.query_logger")


def extract_client_ip(request: Optional[Request]) -> Optional[str]:
    """Extract originating client IP behind Nginx reverse proxy."""
    if request is None:
        return None
    xff = request.headers.get("x-forwarded-for")
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    real_ip = request.headers.get("x-real-ip")
    if real_ip and real_ip.strip():
        return real_ip.strip()
    if request.client and request.client.host:
        return request.client.host
    return None


def mask_client_ip(ip: Optional[str]) -> Optional[str]:
    """Mask last segment of IPv4/IPv6 for PDPA privacy while preserving network analytics."""
    raw = (ip or "").strip()
    if not raw or raw == "unknown":
        return None
    if "." in raw:
        parts = raw.split(".")
        if len(parts) == 4:
            return f"{parts[0]}.{parts[1]}.{parts[2]}.xxx"
    if ":" in raw:
        parts = raw.split(":")
        if len(parts) >= 3:
            return ":".join(parts[:3]) + "::xxxx"
    return raw[:32]


def _clean_text(val: Optional[str], max_len: Optional[int] = None) -> Optional[str]:
    if val is None:
        return None
    cleaned = sanitize_extracted_text(val).strip()
    if not cleaned:
        return None
    if max_len is not None and len(cleaned) > max_len:
        return cleaned[:max_len]
    return cleaned


def record_chat_query(
    question_text: str,
    answer_text: Optional[str] = None,
    source: str = "main_chat",
    source_origin: Optional[str] = None,
    client_ip: Optional[str] = None,
    category_name: Optional[str] = None,
    grounded: bool = False,
    top_score: float = 0.0,
    cited_titles: Optional[List[str]] = None,
    latency_ms: int = 0,
    had_error: bool = False,
    error_message: Optional[str] = None,
    matched_verified_qa_id: Optional[int] = None,
) -> Optional[int]:
    """Persist one Q&A entry in an isolated DB session and return its ID; failures never interrupt chat."""
    clean_q = _clean_text(question_text, max_len=4000)
    if not clean_q:
        return None

    clean_titles = [
        t for t in (_clean_text(title, max_len=500) for title in (cited_titles or [])) if t
    ]
    cited_json = json.dumps(clean_titles, ensure_ascii=False) if clean_titles else None

    try:
        with SessionLocal() as db:
            row = ChatQueryLog(
                question_text=clean_q,
                answer_text=_clean_text(answer_text, max_len=16000),
                source=(_clean_text(source, max_len=160) or "main_chat"),
                source_origin=_clean_text(source_origin, max_len=255),
                client_ip_masked=mask_client_ip(client_ip),
                category_name=_clean_text(category_name, max_len=255),
                grounded=bool(grounded),
                top_score=round(float(top_score or 0.0), 4),
                citation_count=len(clean_titles),
                cited_documents=cited_json,
                latency_ms=max(0, int(latency_ms or 0)),
                had_error=bool(had_error),
                error_message=_clean_text(error_message, max_len=1000),
                matched_verified_qa_id=matched_verified_qa_id,
            )
            db.add(row)
            db.commit()
            db.refresh(row)
            return int(row.id)
    except Exception as exc:
        logger.debug("ChatQueryLog write skipped: %s", exc)
        return None
