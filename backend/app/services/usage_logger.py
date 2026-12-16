"""Non-blocking Cloud AI API telemetry recorder & ContextVar source tracker.

Never raises exceptions into caller paths so chat/embedding flows are 100% insulated.
"""

from contextvars import ContextVar
from typing import Optional

from app.db.session import SessionLocal
from app.models.api_usage import ApiUsageLog

_ai_call_source: ContextVar[str] = ContextVar("ai_call_source", default="main_chat")


def set_ai_call_source(source: str) -> None:
    """Tag subsequent Cloud AI calls in the current async request/task."""
    clean = (source or "main_chat").strip()[:120]
    _ai_call_source.set(clean or "main_chat")


def get_ai_call_source() -> str:
    return _ai_call_source.get() or "main_chat"


def estimate_tokens(text: str) -> int:
    """Rough Thai+English token estimate (~3 chars/token) used only when provider omits usage."""
    clean = (text or "").strip()
    if not clean:
        return 0
    return max(1, len(clean) // 3)


def record_api_usage(
    *,
    operation: str,
    model_name: str,
    status_code: int,
    success: bool,
    prompt_tokens: int = 0,
    completion_tokens: int = 0,
    total_tokens: int = 0,
    latency_ms: int = 0,
    error_message: Optional[str] = None,
    source: Optional[str] = None,
) -> None:
    """Persist one outbound Cloud AI API call into api_usage_logs safely."""
    resolved_source = (source or get_ai_call_source() or "main_chat")[:120]
    p_tok = max(0, int(prompt_tokens or 0))
    c_tok = max(0, int(completion_tokens or 0))
    t_tok = max(0, int(total_tokens or (p_tok + c_tok)))
    err_snip = (error_message or "").strip()[:300] or None

    try:
        with SessionLocal() as db:
            db.add(
                ApiUsageLog(
                    operation=(operation or "chat")[:32],
                    source=resolved_source,
                    model_name=(model_name or "")[:120],
                    status_code=int(status_code or 0),
                    success=bool(success),
                    prompt_tokens=p_tok,
                    completion_tokens=c_tok,
                    total_tokens=t_tok,
                    latency_ms=max(0, int(latency_ms or 0)),
                    error_message=err_snip,
                )
            )
            db.commit()
    except Exception:
        # Telemetry must never disrupt primary user traffic
        pass
