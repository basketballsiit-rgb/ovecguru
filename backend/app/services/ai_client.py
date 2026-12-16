"""OpenAI-compatible Cloud AI Client (httpx) for Embeddings and Streaming Chat Completions.

Supports OpenAI, Gemini OpenAI-compat, and Typhoon API purely via .env settings.
Reads live .env values on demand so multi-worker Uvicorn picks up UI config updates immediately.
Strictly zero local PyTorch / AVX dependencies.
"""

import asyncio
import json
import time
from pathlib import Path
from typing import AsyncGenerator, Dict, List, Optional

import httpx
from dotenv import dotenv_values

from app.core.config import BACKEND_DIR, PROJECT_ROOT, settings
from app.services.usage_logger import estimate_tokens, record_api_usage

RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}
FALLBACK_TRIGGER_CODES = {404, 429, 500, 502, 503, 504}
MAX_AI_RETRIES = 2

# In-memory TTL caches so subsequent questions skip slow/503 models & /models lookups
_CACHE_TTL_SECONDS = 600.0
_models_cache: Dict[str, object] = {"expires_at": 0.0, "base_url": "", "data": None}
_working_model_cache: Dict[str, object] = {"expires_at": 0.0, "primary": "", "model": None}
_shared_http_client: Optional[httpx.AsyncClient] = None


def _get_http_client() -> httpx.AsyncClient:
    """Reuse a persistent HTTP/TLS connection pool to avoid ~500ms handshake overhead per query."""
    global _shared_http_client
    if _shared_http_client is None or _shared_http_client.is_closed:
        _shared_http_client = httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=45.0, write=15.0, pool=10.0),
            limits=httpx.Limits(max_keepalive_connections=10, max_connections=20),
        )
    return _shared_http_client

_NON_CHAT_KEYWORDS = ("embedding", "imagen", "veo", "aqa", "tts", "audio", "whisper", "dall-e", "moderation")


async def list_available_models(force_refresh: bool = False) -> Dict[str, List[str]]:
    """Query OpenAI-compatible GET /models using the live API Key (cached 10 min)."""
    cfg = get_live_ai_config()
    base_url = str(cfg["api_base_url"])
    now = time.monotonic()
    if (
        not force_refresh
        and _models_cache["data"] is not None
        and _models_cache["base_url"] == base_url
        and now < float(_models_cache["expires_at"])
    ):
        return _models_cache["data"]  # type: ignore[return-value]

    headers = _auth_headers(str(cfg["api_key"]))
    url = _build_url(base_url, "models")
    client = _get_http_client()

    try:
        resp = await client.get(url, headers=headers, timeout=12.0)
    except httpx.HTTPError as exc:
        raise AIClientError(f"ไม่สามารถดึงรายชื่อโมเดลจาก API ได้: {exc}") from exc

    if resp.status_code >= 400:
        raise AIClientError(f"GET /models ตอบกลับสถานะ {resp.status_code}: {resp.text[:250]}")

    data = resp.json()

    raw_ids: List[str] = []
    for item in data.get("data", []):
        mid = str(item.get("id") or "").strip()
        if not mid:
            continue
        if mid.startswith("models/"):
            mid = mid[7:]
        if mid not in raw_ids:
            raw_ids.append(mid)

    embedding_models = [m for m in raw_ids if "embedding" in m.lower()]
    chat_models = [
        m for m in raw_ids if not any(bad in m.lower() for bad in _NON_CHAT_KEYWORDS)
    ]

    # Prioritize fast flash / lite models first for low latency & high availability
    def _chat_rank(name: str) -> tuple:
        low = name.lower()
        is_lite = 0 if "lite" in low else 1
        is_flash = 0 if "flash" in low else 1
        is_preview = 1 if ("preview" in low or "exp" in low) else 0
        return (is_flash, is_lite, is_preview, low)

    chat_models.sort(key=_chat_rank)
    result = {"chat_models": chat_models, "embedding_models": embedding_models}
    _models_cache["data"] = result
    _models_cache["base_url"] = base_url
    _models_cache["expires_at"] = now + _CACHE_TTL_SECONDS
    return result


class AIClientError(RuntimeError):
    """Raised when Cloud AI API is unconfigured or returns an error."""


def _resolve_env_file() -> Path:
    root_env = PROJECT_ROOT / ".env"
    if root_env.exists():
        return root_env
    backend_env = BACKEND_DIR / ".env"
    if backend_env.exists():
        return backend_env
    return root_env


def get_live_ai_config() -> Dict[str, object]:
    """Read latest AI API config from .env (falling back to in-memory settings)."""
    env_path = _resolve_env_file()
    file_vals = dotenv_values(env_path) if env_path.exists() else {}

    def _pick(key: str, default_val):
        raw = file_vals.get(key)
        if raw is not None and str(raw).strip() != "":
            return str(raw).strip()
        return default_val

    return {
        "api_base_url": _pick("AI_API_BASE_URL", settings.AI_API_BASE_URL),
        "api_key": _pick("AI_API_KEY", settings.AI_API_KEY),
        "chat_model": _pick("AI_CHAT_MODEL", settings.AI_CHAT_MODEL),
        "embedding_model": _pick("AI_EMBEDDING_MODEL", settings.AI_EMBEDDING_MODEL),
        "embedding_dimensions": int(
            _pick("AI_EMBEDDING_DIMENSIONS", str(settings.AI_EMBEDDING_DIMENSIONS))
        ),
        "rag_min_relevance_score": float(
            _pick("RAG_MIN_RELEVANCE_SCORE", str(settings.RAG_MIN_RELEVANCE_SCORE))
        ),
        "env_file_path": str(env_path),
    }


def mask_api_key(api_key: str) -> str:
    key = (api_key or "").strip()
    if not key or key.startswith("CHANGE_ME") or key.startswith("PUT_YOUR"):
        return ""
    if len(key) <= 10:
        return "••••••"
    return f"{key[:6]}••••••{key[-4:]}"


def is_ai_configured() -> bool:
    key = str(get_live_ai_config().get("api_key") or "").strip()
    return bool(key and not key.startswith("CHANGE_ME") and not key.startswith("PUT_YOUR"))


def _build_url(base_url: str, endpoint: str) -> str:
    base = base_url.rstrip("/")
    path = endpoint.lstrip("/")
    return f"{base}/{path}"


def _auth_headers(api_key: str) -> Dict[str, str]:
    key = (api_key or "").strip()
    if not key or key.startswith("CHANGE_ME") or key.startswith("PUT_YOUR"):
        raise AIClientError(
            "ยังไม่ได้ตั้งค่า AI_API_KEY กรุณาตั้งค่าที่แท็บ 'สถาปัตยกรรมระบบ' หรือในไฟล์ .env"
        )
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }


async def create_embeddings_resumable(
    texts: List[str],
    batch_size: int = 50,
    throttle_seconds: float = 1.2,
) -> tuple:
    """Generate vector embeddings with batch throttling and graceful partial-save on 429 quota limits.

    Returns:
        (vectors: List[Optional[List[float]]], warning: Optional[str])
    """
    if not texts:
        return [], None

    cfg = get_live_ai_config()
    headers = _auth_headers(str(cfg["api_key"]))
    url = _build_url(str(cfg["api_base_url"]), "embeddings")
    model = str(cfg["embedding_model"])
    target_dims = int(cfg["embedding_dimensions"])

    results: List[Optional[List[float]]] = [None] * len(texts)
    client = _get_http_client()
    total_batches = (len(texts) + batch_size - 1) // batch_size

    for batch_idx, start in enumerate(range(0, len(texts), batch_size)):
        if batch_idx > 0 and throttle_seconds > 0:
            await asyncio.sleep(throttle_seconds)

        batch = texts[start : start + batch_size]
        payload: Dict[str, object] = {
            "model": model,
            "input": batch,
        }
        if target_dims > 0:
            payload["dimensions"] = target_dims

        resp = None
        last_error = ""
        batch_t0 = time.monotonic()
        for attempt in range(1, 4):
            try:
                resp = await client.post(url, headers=headers, json=payload)
            except httpx.HTTPError as exc:
                last_error = f"เชื่อมต่อ Cloud Embedding API ไม่สำเร็จ: {exc}"
                if attempt < 3:
                    await asyncio.sleep(2.0 * attempt)
                    continue
                resp = None
                break

            if resp.status_code == 429 and attempt < 3:
                await asyncio.sleep(5.0 * attempt)
                continue
            if resp.status_code in RETRYABLE_STATUS_CODES and attempt < 3:
                await asyncio.sleep(1.5 * attempt)
                continue
            break

        batch_latency = round((time.monotonic() - batch_t0) * 1000)

        if resp is None or resp.status_code >= 400:
            status_code_num = int(resp.status_code) if resp is not None else 0
            status_code = resp.status_code if resp is not None else "N/A"
            body_preview = resp.text[:220] if resp is not None else last_error
            record_api_usage(
                operation="embedding",
                model_name=model,
                status_code=status_code_num,
                success=False,
                latency_ms=batch_latency,
                error_message=f"HTTP {status_code}: {body_preview}",
            )
            done_count = sum(1 for v in results if v is not None)
            if resp is not None and resp.status_code == 429:
                warning = (
                    f"ติดขีดจำกัดโควตา Cloud Embedding API (429) หลังสร้างเวกเตอร์ได้ {done_count}/{len(texts)} Chunks "
                    f"(Batch {batch_idx + 1}/{total_batches}) — ระบบบันทึกข้อความทั้งหมดไว้แล้ว สามารถรอ 1–2 นาทีแล้วกด 'ดู' → 'สร้างเวกเตอร์ใหม่ (Re-embed)' เพื่อสร้างเฉพาะส่วนที่เหลือต่อได้ทันที"
                )
                return results, warning
            raise AIClientError(
                f"Cloud Embedding API ตอบกลับสถานะ {status_code}: {body_preview}"
            )

        data = resp.json()
        usage = data.get("usage") or {}
        p_tok = int(usage.get("prompt_tokens") or 0)
        t_tok = int(usage.get("total_tokens") or 0)
        if not t_tok:
            p_tok = sum(estimate_tokens(t) for t in batch)
            t_tok = p_tok
        record_api_usage(
            operation="embedding",
            model_name=model,
            status_code=int(resp.status_code),
            success=True,
            prompt_tokens=p_tok,
            total_tokens=t_tok,
            latency_ms=batch_latency,
        )
        items = sorted(data.get("data", []), key=lambda x: x.get("index", 0))
        if len(items) != len(batch):
            raise AIClientError("จำนวนเวกเตอร์ที่ได้รับจาก Cloud Embedding API ไม่ตรงกับจำนวน Chunk")

        for offset, item in enumerate(items):
            vec = item.get("embedding")
            if not isinstance(vec, list) or not vec:
                raise AIClientError("รูปแบบเวกเตอร์จาก Cloud Embedding API ไม่ถูกต้อง")
            results[start + offset] = [float(v) for v in vec]

    return results, None


async def create_embeddings(texts: List[str], batch_size: int = 50) -> List[List[float]]:
    """Strict wrapper returning all embeddings or raising AIClientError if any failed."""
    vectors, warning = await create_embeddings_resumable(
        texts, batch_size=batch_size, throttle_seconds=0.8
    )
    if warning or any(v is None for v in vectors):
        raise AIClientError(warning or "ไม่สามารถสร้างเวกเตอร์ได้ครบทุก Chunk")
    return [v for v in vectors if v is not None]


async def _build_chat_model_chain(primary_model: str) -> List[str]:
    """Build ordered list of live models starting with primary_model, then discovered /models fallbacks."""
    chain = [primary_model]
    try:
        discovered = await list_available_models()
        for candidate in discovered.get("chat_models", []):
            if candidate not in chain:
                chain.append(candidate)
            if len(chain) >= 6:
                break
    except AIClientError:
        pass
    return chain


async def expand_search_query(question: str) -> str:
    """Use Cloud LLM (fast 5s fail-fast) to expand colloquial Thai questions into official OVEC terms.

    Example: "ซื้อของไม่เกินห้าแสนต้องประมูลไหม"
          -> "จัดซื้อจัดจ้าง วิธีเฉพาะเจาะจง วงเงินไม่เกิน 500000 บาท พัสดุภาครัฐ ระเบียบกระทรวงการคลัง"
    Returns empty string gracefully on timeout/error so search is never blocked.
    """
    if not is_ai_configured() or len(question.strip()) < 4:
        return ""

    cfg = get_live_ai_config()
    base_url = str(cfg["api_base_url"])
    headers = _auth_headers(str(cfg["api_key"]))
    url = _build_url(base_url, "chat/completions")
    primary_model = str(cfg["chat_model"])

    now = time.monotonic()
    model_name = str(
        _working_model_cache["model"]
        if (
            _working_model_cache["model"]
            and _working_model_cache["primary"] == primary_model
            and now < float(_working_model_cache["expires_at"])
        )
        else primary_model
    )

    payload: Dict[str, object] = {
        "model": model_name,
        "messages": [
            {
                "role": "system",
                "content": (
                    "คุณคือผู้ช่วยแปลงคำถามภาษาพูดภาษาไทยเป็นคำค้นหาและคำศัพท์ทางการราชการ สอศ. "
                    "ตอบกลับเป็นคำสำคัญหรือวลีทางการที่เกี่ยวข้องและมีความหมายใกล้เคียงเท่านั้น (คั่นด้วยช่องว่าง ไม่เกิน 12 คำ ห้ามอธิบายเพิ่มเติม)"
                ),
            },
            {"role": "user", "content": question.strip()},
        ],
        "temperature": 0.1,
        "max_tokens": 80,
        "stream": False,
    }
    if "generativelanguage.googleapis.com" in base_url.lower() and "gemini" in model_name.lower():
        payload["reasoning_effort"] = "low"

    client = _get_http_client()
    exp_t0 = time.monotonic()
    try:
        resp = await client.post(
            url,
            headers=headers,
            json=payload,
            timeout=httpx.Timeout(connect=4.0, read=5.0, write=5.0, pool=4.0),
        )
        exp_latency = round((time.monotonic() - exp_t0) * 1000)
        if resp.status_code >= 400:
            record_api_usage(
                operation="expand",
                model_name=model_name,
                status_code=int(resp.status_code),
                success=False,
                latency_ms=exp_latency,
                error_message=f"HTTP {resp.status_code}: {resp.text[:200]}",
            )
            return ""
        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            return ""
        expanded = str((choices[0].get("message") or {}).get("content") or "").strip()
        # Keep it clean single-line
        expanded = " ".join(expanded.split())
        usage = data.get("usage") or {}
        p_tok = int(usage.get("prompt_tokens") or estimate_tokens(question))
        c_tok = int(usage.get("completion_tokens") or estimate_tokens(expanded))
        t_tok = int(usage.get("total_tokens") or (p_tok + c_tok))
        record_api_usage(
            operation="expand",
            model_name=model_name,
            status_code=int(resp.status_code),
            success=True,
            prompt_tokens=p_tok,
            completion_tokens=c_tok,
            total_tokens=t_tok,
            latency_ms=exp_latency,
        )
        return expanded[:240]
    except Exception as exc:
        record_api_usage(
            operation="expand",
            model_name=model_name,
            status_code=0,
            success=False,
            latency_ms=round((time.monotonic() - exp_t0) * 1000),
            error_message=str(exc),
        )
        return ""


async def stream_chat_completion(
    messages: List[Dict[str, str]],
    temperature: float = 0.1,
) -> AsyncGenerator[str, None]:
    """Stream text deltas from an OpenAI-compatible /chat/completions endpoint
    with pooled connections, fast working-model caching, and dynamic /models fallback.
    """
    cfg = get_live_ai_config()
    base_url = str(cfg["api_base_url"])
    headers = _auth_headers(str(cfg["api_key"]))
    url = _build_url(base_url, "chat/completions")
    primary_model = str(cfg["chat_model"])

    # If a fast working fallback model was recently verified for this primary, try it FIRST
    now = time.monotonic()
    cached_working = (
        _working_model_cache["model"]
        if (
            _working_model_cache["model"]
            and _working_model_cache["primary"] == primary_model
            and now < float(_working_model_cache["expires_at"])
        )
        else None
    )
    model_chain: List[str] = [str(cached_working)] if cached_working else [primary_model]
    if primary_model not in model_chain:
        model_chain.append(primary_model)

    discovered_loaded = False
    last_error_msg = "ไม่สามารถเชื่อมต่อ Cloud LLM API ได้"
    last_status_code = 0
    last_tried_model = primary_model
    client = _get_http_client()
    prompt_est = sum(estimate_tokens(str(m.get("content") or "")) for m in messages)
    stream_t0 = time.monotonic()

    model_idx = 0
    while model_idx < len(model_chain):
        model_name = model_chain[model_idx]
        last_tried_model = model_name
        is_gemini_compat = "generativelanguage.googleapis.com" in base_url.lower()
        payload: Dict[str, object] = {
            "model": model_name,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": 1024,
            "stream": True,
        }
        # Reduce Gemini silent thinking latency so first Thai token streams in ~1-3s
        if is_gemini_compat and "gemini" in model_name.lower():
            payload["reasoning_effort"] = "low"

        # 45s read timeout accommodates thinking models without cutting off mid-stream
        req_timeout = httpx.Timeout(connect=10.0, read=45.0, write=15.0, pool=10.0)

        yielded_any = False
        output_chars = 0
        reported_usage: Dict[str, int] = {}
        try:
            async with client.stream(
                "POST", url, headers=headers, json=payload, timeout=req_timeout
            ) as resp:
                # If a specific model doesn't accept reasoning_effort (HTTP 400), retry cleanly without it
                if resp.status_code == 400 and "reasoning_effort" in payload:
                    await resp.aread()
                    payload.pop("reasoning_effort", None)
                    async with client.stream(
                        "POST", url, headers=headers, json=payload, timeout=req_timeout
                    ) as retry_resp:
                        if retry_resp.status_code in FALLBACK_TRIGGER_CODES:
                            body = (await retry_resp.aread()).decode("utf-8", errors="ignore")
                            last_status_code = int(retry_resp.status_code)
                            last_error_msg = (
                                f"Cloud LLM API ({model_name}) ตอบกลับสถานะ {retry_resp.status_code}: {body[:240]}"
                            )
                            model_idx += 1
                            continue
                        if retry_resp.status_code >= 400:
                            body = (await retry_resp.aread()).decode("utf-8", errors="ignore")
                            err_text = (
                                f"Cloud LLM API ({model_name}) ตอบกลับสถานะ {retry_resp.status_code}: {body[:300]}"
                            )
                            record_api_usage(
                                operation="chat",
                                model_name=model_name,
                                status_code=int(retry_resp.status_code),
                                success=False,
                                latency_ms=round((time.monotonic() - stream_t0) * 1000),
                                error_message=err_text,
                            )
                            raise AIClientError(err_text)
                        _working_model_cache["primary"] = primary_model
                        _working_model_cache["model"] = model_name
                        _working_model_cache["expires_at"] = time.monotonic() + _CACHE_TTL_SECONDS
                        async for raw_line in retry_resp.aiter_lines():
                            line = raw_line.strip()
                            if not line or not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if data_str == "[DONE]":
                                break
                            try:
                                chunk = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue
                            if isinstance(chunk.get("usage"), dict):
                                reported_usage = chunk["usage"]
                            choices = chunk.get("choices") or []
                            if not choices:
                                continue
                            delta = choices[0].get("delta") or {}
                            content = delta.get("content")
                            if content:
                                yielded_any = True
                                output_chars += len(content)
                                yield content
                        p_tok = int(reported_usage.get("prompt_tokens") or prompt_est)
                        c_tok = int(reported_usage.get("completion_tokens") or max(1, output_chars // 3))
                        record_api_usage(
                            operation="chat",
                            model_name=model_name,
                            status_code=200,
                            success=True,
                            prompt_tokens=p_tok,
                            completion_tokens=c_tok,
                            total_tokens=int(reported_usage.get("total_tokens") or (p_tok + c_tok)),
                            latency_ms=round((time.monotonic() - stream_t0) * 1000),
                        )
                        return

                if resp.status_code in FALLBACK_TRIGGER_CODES:
                    body = (await resp.aread()).decode("utf-8", errors="ignore")
                    last_status_code = int(resp.status_code)
                    last_error_msg = (
                        f"Cloud LLM API ({model_name}) ตอบกลับสถานะ {resp.status_code}: {body[:240]}"
                    )
                    if not discovered_loaded:
                        discovered_loaded = True
                        discovered_chain = await _build_chat_model_chain(primary_model)
                        for m in discovered_chain:
                            if m not in model_chain:
                                model_chain.append(m)
                    model_idx += 1
                    continue

                if resp.status_code >= 400:
                    body = (await resp.aread()).decode("utf-8", errors="ignore")
                    err_text = (
                        f"Cloud LLM API ({model_name}) ตอบกลับสถานะ {resp.status_code}: {body[:300]}"
                    )
                    record_api_usage(
                        operation="chat",
                        model_name=model_name,
                        status_code=int(resp.status_code),
                        success=False,
                        latency_ms=round((time.monotonic() - stream_t0) * 1000),
                        error_message=err_text,
                    )
                    raise AIClientError(err_text)

                # Cache this responsive model for 10 minutes so next question streams immediately!
                _working_model_cache["primary"] = primary_model
                _working_model_cache["model"] = model_name
                _working_model_cache["expires_at"] = time.monotonic() + _CACHE_TTL_SECONDS

                async for raw_line in resp.aiter_lines():
                    line = raw_line.strip()
                    if not line or not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue
                    if isinstance(chunk.get("usage"), dict):
                        reported_usage = chunk["usage"]
                    choices = chunk.get("choices") or []
                    if not choices:
                        continue
                    delta = choices[0].get("delta") or {}
                    content = delta.get("content")
                    if content:
                        yielded_any = True
                        output_chars += len(content)
                        yield content

                p_tok = int(reported_usage.get("prompt_tokens") or prompt_est)
                c_tok = int(reported_usage.get("completion_tokens") or max(1, output_chars // 3))
                record_api_usage(
                    operation="chat",
                    model_name=model_name,
                    status_code=200,
                    success=True,
                    prompt_tokens=p_tok,
                    completion_tokens=c_tok,
                    total_tokens=int(reported_usage.get("total_tokens") or (p_tok + c_tok)),
                    latency_ms=round((time.monotonic() - stream_t0) * 1000),
                )
                return
        except httpx.HTTPError as exc:
            last_status_code = 0
            last_error_msg = f"เชื่อมต่อ Cloud LLM API ({model_name}) ไม่สำเร็จหรือหมดเวลา: {exc}"
            if yielded_any:
                record_api_usage(
                    operation="chat",
                    model_name=model_name,
                    status_code=0,
                    success=False,
                    latency_ms=round((time.monotonic() - stream_t0) * 1000),
                    error_message=last_error_msg,
                )
                raise AIClientError(last_error_msg) from exc
            if not discovered_loaded:
                discovered_loaded = True
                discovered_chain = await _build_chat_model_chain(primary_model)
                for m in discovered_chain:
                    if m not in model_chain:
                        model_chain.append(m)
            model_idx += 1

    record_api_usage(
        operation="chat",
        model_name=last_tried_model,
        status_code=last_status_code,
        success=False,
        latency_ms=round((time.monotonic() - stream_t0) * 1000),
        error_message=last_error_msg,
    )
    raise AIClientError(last_error_msg)
