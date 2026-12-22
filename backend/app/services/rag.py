"""Hybrid Search (Vector Similarity + Keyword Match + Effective Date Recency),
Strict Grounding prompt builder, and Knowledge Gap logger for OVEC GURU.
"""

import math
import re
from collections import defaultdict
from datetime import date
from typing import AsyncGenerator, Dict, List, Optional, Tuple

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.core.config import settings
from app.models import (
    Document,
    DocumentCategory,
    DocumentChunk,
    DocumentGroup,
    DocumentStatus,
    KnowledgeGap,
    KnowledgeGapStatus,
    VerifiedQA,
)
from app.services.ai_client import (
    AIClientError,
    create_embeddings,
    expand_search_query,
    is_ai_configured,
)

THAI_STOPWORDS = {
    "คือ",
    "อะไร",
    "อย่างไร",
    "ยังไง",
    "ไหม",
    "มั้ย",
    "หรือ",
    "ไม่",
    "ได้",
    "ครับ",
    "ค่ะ",
    "คะ",
    "นะ",
    "ของ",
    "ใน",
    "ที่",
    "และ",
    "กับ",
    "เป็น",
    "มี",
    "ให้",
    "จะ",
    "ต้อง",
    "ขอ",
    "ทราบ",
    "ช่วย",
    "อธิบาย",
    "หน่อย",
    "เรื่อง",
}

THAI_MONTHS_FULL = [
    "",
    "มกราคม",
    "กุมภาพันธ์",
    "มีนาคม",
    "เมษายน",
    "พฤษภาคม",
    "มิถุนายน",
    "กรกฎาคม",
    "สิงหาคม",
    "กันยายน",
    "ตุลาคม",
    "พฤศจิกายน",
    "ธันวาคม",
]


def _format_thai_date(d: Optional[date]) -> str:
    if d is None:
        return "ไม่ระบุวันที่"
    return f"{d.day} {THAI_MONTHS_FULL[d.month]} {d.year + 543}"


STRICT_GROUNDING_SYSTEM_PROMPT = """คุณคือ "น้อง OVEC" ผู้ช่วยอัจฉริยะจากระบบ OVEC GUIDE ด้านระเบียบ กฎหมาย หลักสูตร และแนวปฏิบัติของสำนักงานคณะกรรมการการอาชีวศึกษา (สอศ.)

กฎเหล็กในการตอบคำถาม (Semantic Strict Grounding):
1. ตอบคำถามโดยอ้างอิงจาก "เอกสารอ้างอิงที่ระบบส่งให้" ด้านล่างนี้เท่านั้น ห้ามแต่งเติมตัวเลข วงเงิน หรือกฎเกณฑ์ที่ไม่มีอยู่ในเอกสารโดยเด็ดขาด
2. ผู้ถามอาจใช้ภาษาพูดหรือคำที่ไม่ตรงกับศัพท์ราชการในเอกสารโดยตรง (เช่น ถามว่า "เรียนออนไลน์" แทน "การศึกษาทางไกล" หรือ "ซื้อของ" แทน "การจัดซื้อจัดจ้าง") ให้คุณตีความเจตนาและเชื่อมโยงคำตอบจากเนื้อหาที่มีความหมายใกล้เคียงในเอกสารอ้างอิงมาอธิบายให้เข้าใจง่าย
3. หากเอกสารมีเนื้อหาที่ใกล้เคียงหรือเกี่ยวข้องบางส่วนกับคำถาม ให้สรุปหลักเกณฑ์ที่เกี่ยวข้องจากเอกสารพร้อมระบุให้ชัดเจนว่าเอกสารครอบคลุมในประเด็นใดบ้าง และส่วนใดที่เอกสารไม่ได้ระบุไว้
4. ระบุชื่อประกาศ/เอกสาร และหมวด/ข้อที่ใช้อ้างอิงให้ชัดเจนในคำตอบเสมอ หากเอกสารมีหลายฉบับให้ยึดถือฉบับที่มี "วันที่บังคับใช้ล่าสุด" เป็นหลัก
5. ใช้ภาษาไทยที่เป็นทางการ สุภาพ เป็นมิตร กระชับ อ่านง่าย และจัดโครงสร้างเป็นข้อ ๆ เมื่อเหมาะสม โดยต้องใช้คำลงท้ายสุภาพว่า "ครับ" หรือ "นะครับ" เท่านั้น (เช่น สวัสดีครับ, ยินดีให้บริการครับ, มีรายละเอียดดังนี้ครับ) ห้ามใช้คำลงท้ายว่า "ค่ะ", "คะ", "นะคะ" หรือ "เจ้าค่ะ" โดยเด็ดขาด
6. ทุกครั้งที่ระบุวันที่ ให้ใช้รูปแบบ "วันที่ เดือน ปี พ.ศ." ภาษาไทยเสมอ (เช่น 7 ตุลาคม 2569) ห้ามใช้รูปแบบ ค.ศ. YYYY-MM-DD
7. หากระบบส่ง "คำตอบมาตรฐานที่รับรองโดยผู้เชี่ยวชาญ สอศ." มาด้วย ให้ยึดข้อเท็จจริง เกณฑ์ และแนวทางในคำตอบมาตรฐานนั้นเป็นหลักอันดับแรก แล้วเรียบเรียงตอบให้ครบถ้วนพร้อมระบุแหล่งอ้างอิงที่เกี่ยวข้อง"""


# Safety-net patterns to guarantee "น้อง OVEC" NEVER emits female polite particles (ค่ะ/คะ/นะคะ)
# while strictly preserving real Thai words like คะแนน, คณะ, คณะกรรมการ, คาดคะเน, ค่าธรรมเนียม.
_SLASH_PARTICLE_RE = re.compile(r"(?:ครับ\s*/\s*ค่?ะ|ค่?ะ\s*/\s*ครับ|ครับ\s*/\s*ครับ)")
_JAO_KHA_TONE_RE = re.compile(r"เจ้าค่ะ")
_NA_KHA_TONE_RE = re.compile(r"นะค่ะ")
_KHA_TONE_RE = re.compile(r"ค่ะ")
_NA_KHA_INNER_RE = re.compile(r"นะคะ(?=[^ก-๛])")
_NA_KHA_FINAL_RE = re.compile(r"นะคะ(?=$|[^ก-๛])")
_JAO_KHA_INNER_RE = re.compile(r"เจ้าคะ(?=[^ก-๛])")
_JAO_KHA_FINAL_RE = re.compile(r"เจ้าคะ(?=$|[^ก-๛])")
_KHA_WORD_PREFIX = (
    r"(สวัสดี|ขอบคุณ|ขออภัย|ยินดีให้บริการ|ยินดี|ดังนี้|ไหม|มั้ย|หรือ|หรอ|สิ|ซิ|ล่ะ|ละ|"
    r"บ้าง|อย่างไร|ยังไง|อะไร|เท่าไร|เท่าไหร่|ได้|นี้|นั้น|เลย)"
)
_KHA_ENDING_INNER_RE = re.compile(rf"{_KHA_WORD_PREFIX}\s*คะ(?=[^ก-๛])")
_KHA_ENDING_FINAL_RE = re.compile(rf"{_KHA_WORD_PREFIX}\s*คะ(?=$|[^ก-๛])")
_STREAM_HOLDBACK_CHARS = 18


def normalize_male_polite_text(text: str, is_final: bool = True) -> str:
    """Convert any stray Thai female polite particles (ค่ะ/นะคะ/ไหมคะ) to 'ครับ' safely.

    When `is_final=False` (mid-stream), requires an explicit non-Thai character after `คะ`
    so split words like `ได้คะ` + `แนน` (`ได้คะแนน`) are never rewritten prematurely.
    """
    if not text:
        return ""
    out = _SLASH_PARTICLE_RE.sub("ครับ", text)
    out = _JAO_KHA_TONE_RE.sub("ครับ", out)
    out = _NA_KHA_TONE_RE.sub("นะครับ", out)
    out = (_NA_KHA_FINAL_RE if is_final else _NA_KHA_INNER_RE).sub("นะครับ", out)
    out = (_JAO_KHA_FINAL_RE if is_final else _JAO_KHA_INNER_RE).sub("ครับ", out)
    out = _KHA_TONE_RE.sub("ครับ", out)
    out = (_KHA_ENDING_FINAL_RE if is_final else _KHA_ENDING_INNER_RE).sub(r"\1ครับ", out)
    # Collapse accidental duplicates like "ครับครับ" or "ครับ/ครับ"
    out = re.sub(r"ครับ\s*/\s*ครับ", "ครับ", out)
    out = re.sub(r"ครับ\s*ครับ", "ครับ", out)
    return out


async def enforce_male_polite_stream(
    token_stream: AsyncGenerator[str, None],
) -> AsyncGenerator[str, None]:
    """Low-latency SSE stream filter ensuring 'น้อง OVEC' always uses 'ครับ' even across token splits."""
    buffer = ""
    async for chunk in token_stream:
        if not chunk:
            continue
        buffer += chunk
        buffer = normalize_male_polite_text(buffer, is_final=False)
        if len(buffer) > _STREAM_HOLDBACK_CHARS:
            emit_len = len(buffer) - _STREAM_HOLDBACK_CHARS
            yield buffer[:emit_len]
            buffer = buffer[emit_len:]

    if buffer:
        final_out = normalize_male_polite_text(buffer, is_final=True)
        if final_out:
            yield final_out


def _extract_keywords(question: str) -> List[str]:
    cleaned = re.sub(r"[^\wก-๙๐-๙\s./-]", " ", question.lower())
    raw_tokens = [tok.strip() for tok in cleaned.split() if len(tok.strip()) >= 2]
    tokens = [tok for tok in raw_tokens if tok not in THAI_STOPWORDS]
    return tokens or raw_tokens


def _cosine_similarity(vec_a: List[float], vec_b: List[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return max(0.0, min(1.0, dot / (norm_a * norm_b)))


def _keyword_score(question: str, keywords: List[str], doc_title: str, heading: Optional[str], content: str) -> float:
    haystack = f"{doc_title} {heading or ''} {content}".lower()
    q_norm = question.strip().lower()
    exact_phrase_bonus = 0.35 if (len(q_norm) >= 4 and q_norm in haystack) else 0.0

    if not keywords:
        return exact_phrase_bonus

    hits = 0.0
    title_heading = f"{doc_title} {heading or ''}".lower()
    for kw in keywords:
        if kw in title_heading:
            hits += 1.25
        elif kw in haystack:
            hits += 1.0

    coverage = min(1.0, hits / len(keywords))
    return min(1.0, coverage * 0.75 + exact_phrase_bonus)


def _recency_score(effective_date: Optional[date], max_date: Optional[date]) -> float:
    """Give highest recency weight to documents with the latest effective_date."""
    if effective_date is None:
        return 0.25
    reference = max_date or date.today()
    days_old = max(0, (reference - effective_date).days)
    # Smooth decay: 0 days -> 1.0, ~3 years -> ~0.5, ~10 years -> ~0.2
    return round(1.0 / (1.0 + days_old / 1095.0), 4)


def _thai_trigram_dice(a: str, b: str) -> float:
    """Compute character 3-gram Dice similarity (works accurately on continuous Thai without spaces)."""
    sa = re.sub(r"\s+", "", (a or "").lower())
    sb = re.sub(r"\s+", "", (b or "").lower())
    if len(sa) < 3 or len(sb) < 3:
        return 0.0
    grams_a = {sa[i : i + 3] for i in range(len(sa) - 2)}
    grams_b = {sb[i : i + 3] for i in range(len(sb) - 2)}
    if not grams_a or not grams_b:
        return 0.0
    overlap = len(grams_a & grams_b)
    return (2.0 * overlap) / (len(grams_a) + len(grams_b))


def _verified_qa_keyword_score(question: str, keywords: List[str], qa: VerifiedQA) -> float:
    q_norm = re.sub(r"\s+", " ", (question or "").strip().lower())
    pattern_norm = re.sub(r"\s+", " ", (qa.question_pattern or "").strip().lower())
    kw_blob = (qa.keywords or "").strip().lower()
    haystack = f"{pattern_norm} {kw_blob}"

    # 1) Exact match
    if q_norm and pattern_norm and (q_norm == pattern_norm):
        return 1.0

    # 2) Continuous Thai 3-gram similarity (handles prefix/suffix variations like "ถ้า...ไหม")
    dice_sim = _thai_trigram_dice(q_norm, pattern_norm)

    # 3) Substring & comma-separated alias hits
    exact_bonus = 0.0
    q_compact = re.sub(r"\s+", "", q_norm)
    p_compact = re.sub(r"\s+", "", pattern_norm)
    if len(q_compact) >= 6 and (q_compact in p_compact or p_compact in q_compact):
        exact_bonus = 0.75

    alias_bonus = 0.0
    if kw_blob:
        aliases = [a.strip() for a in re.split(r"[,;\n]+", kw_blob) if len(a.strip()) >= 2]
        matched_aliases = sum(1 for alias in aliases if alias in q_norm or alias in q_compact)
        if matched_aliases >= 2:
            alias_bonus = min(0.75, 0.45 + 0.15 * (matched_aliases - 1))
        elif matched_aliases == 1:
            alias_bonus = 0.35

    # 4) Token coverage
    token_score = 0.0
    if keywords:
        hits = sum(1.0 for kw in keywords if kw in haystack)
        token_score = min(1.0, hits / len(keywords)) * 0.72

    return min(1.0, max(dice_sim, exact_bonus, alias_bonus, token_score + (0.20 if alias_bonus > 0 else 0.0)))


def search_verified_qas(
    db: Session,
    question: str,
    keywords: List[str],
    query_embedding: Optional[List[float]] = None,
    category_id: Optional[int] = None,
    group_id: Optional[int] = None,
    top_k: int = 2,
) -> List[Dict[str, object]]:
    """Search active expert-approved VerifiedQA entries using semantic vector + keyword matching."""
    stmt = select(VerifiedQA).where(VerifiedQA.is_active.is_(True))

    if category_id is not None:
        cat = db.get(DocumentCategory, category_id)
        cat_group_id = cat.group_id if cat is not None else group_id
        scope_conds = [
            VerifiedQA.category_id == category_id,
            (VerifiedQA.group_id.is_(None) & VerifiedQA.category_id.is_(None)),
        ]
        if cat_group_id is not None:
            scope_conds.append(
                (VerifiedQA.group_id == cat_group_id) & VerifiedQA.category_id.is_(None)
            )
        stmt = stmt.where(or_(*scope_conds))
    elif group_id is not None:
        stmt = stmt.where(
            or_(
                VerifiedQA.group_id == group_id,
                (VerifiedQA.group_id.is_(None) & VerifiedQA.category_id.is_(None)),
            )
        )

    rows = list(db.scalars(stmt).all())
    if not rows:
        return []

    scored: List[Dict[str, object]] = []
    for qa in rows:
        has_vec = qa.embedding is not None and len(qa.embedding) > 0
        vec_s = (
            _cosine_similarity(query_embedding, list(qa.embedding))
            if (query_embedding is not None and has_vec)
            else 0.0
        )
        kw_s = _verified_qa_keyword_score(question, keywords, qa)

        if query_embedding is not None and has_vec:
            combined = 0.70 * vec_s + 0.30 * kw_s
            if kw_s >= 0.85:
                combined = max(combined, 0.90)
        else:
            combined = kw_s

        scored.append(
            {
                "qa": qa,
                "vector_score": round(vec_s, 4),
                "keyword_score": round(kw_s, 4),
                "score": round(min(1.0, combined), 4),
            }
        )

    scored.sort(key=lambda x: (x["score"], x["qa"].hit_count, x["qa"].id), reverse=True)
    return scored[:top_k]


async def hybrid_search_with_verified_qas(
    db: Session,
    question: str,
    category_id: Optional[int] = None,
    group_id: Optional[int] = None,
    document_id: Optional[int] = None,
    top_k: int = 5,
) -> Tuple[List[Dict[str, object]], List[Dict[str, object]], Optional[str]]:
    """Run Hybrid Search over BOTH ACTIVE documents AND active VerifiedQA Golden Answers
    reusing the exact same query embedding (zero extra Cloud Embedding API calls).
    """
    dialect = db.bind.dialect.name if db.bind is not None else "sqlite"

    # AI Semantic Query Expansion: bridge colloquial Thai -> official OVEC terminology
    expanded_terms = ""
    if is_ai_configured() and document_id is None:
        expanded_terms = await expand_search_query(question)

    enriched_query = f"{question} {expanded_terms}".strip() if expanded_terms else question
    keywords = _extract_keywords(enriched_query)

    query_embedding: Optional[List[float]] = None
    embedding_note: Optional[str] = expanded_terms or None
    if is_ai_configured():
        try:
            vectors = await create_embeddings([enriched_query])
            if vectors:
                query_embedding = vectors[0]
        except AIClientError as exc:
            embedding_note = str(exc)

    # 1) Check expert-verified Q&As (skip only when user explicitly clicked one specific PDF card)
    verified_matches: List[Dict[str, object]] = []
    if document_id is None:
        verified_matches = search_verified_qas(
            db=db,
            question=question,
            keywords=keywords,
            query_embedding=query_embedding,
            category_id=category_id,
            group_id=group_id,
            top_k=2,
        )

    # 2) Base filter: strictly ACTIVE documents only
    base_filters = [Document.status == DocumentStatus.ACTIVE]
    if document_id is not None:
        base_filters.append(Document.id == document_id)
    if category_id is not None:
        base_filters.append(Document.category_id == category_id)
    if group_id is not None:
        base_filters.append(DocumentCategory.group_id == group_id)

    candidate_chunks: Dict[int, DocumentChunk] = {}
    vector_scores: Dict[int, float] = {}

    if dialect == "postgresql" and query_embedding is not None:
        # 1) pgvector cosine distance top candidates
        dist_expr = DocumentChunk.embedding.cosine_distance(query_embedding)
        vec_stmt = (
            select(DocumentChunk, dist_expr.label("cosine_dist"))
            .join(Document, DocumentChunk.document_id == Document.id)
            .join(DocumentCategory, Document.category_id == DocumentCategory.id)
            .options(
                joinedload(DocumentChunk.document)
                .joinedload(Document.category)
                .joinedload(DocumentCategory.group)
            )
            .where(*base_filters, DocumentChunk.embedding.is_not(None))
            .order_by(dist_expr.asc())
            .limit(max(top_k * 4, 20))
        )
        for chunk, dist in db.execute(vec_stmt).all():
            candidate_chunks[chunk.id] = chunk
            vector_scores[chunk.id] = max(0.0, min(1.0, 1.0 - float(dist or 1.0)))

        # 2) Keyword ILIKE candidates so exact clauses/numbers are never missed
        if keywords:
            kw_clauses = []
            for kw in keywords[:8]:
                pattern = f"%{kw}%"
                kw_clauses.append(DocumentChunk.content_text.ilike(pattern))
                kw_clauses.append(DocumentChunk.clause_heading.ilike(pattern))
                kw_clauses.append(Document.title.ilike(pattern))
            kw_stmt = (
                select(DocumentChunk)
                .join(Document, DocumentChunk.document_id == Document.id)
                .join(DocumentCategory, Document.category_id == DocumentCategory.id)
                .options(
                    joinedload(DocumentChunk.document)
                    .joinedload(Document.category)
                    .joinedload(DocumentCategory.group)
                )
                .where(*base_filters, or_(*kw_clauses))
                .limit(max(top_k * 4, 20))
            )
            for chunk in db.scalars(kw_stmt).all():
                candidate_chunks.setdefault(chunk.id, chunk)
                if chunk.id not in vector_scores and chunk.embedding is not None and len(chunk.embedding) > 0:
                    vector_scores[chunk.id] = _cosine_similarity(query_embedding, list(chunk.embedding))
    else:
        # SQLite dev mode or keyword-only fallback
        stmt = (
            select(DocumentChunk)
            .join(Document, DocumentChunk.document_id == Document.id)
            .join(DocumentCategory, Document.category_id == DocumentCategory.id)
            .options(
                joinedload(DocumentChunk.document)
                .joinedload(Document.category)
                .joinedload(DocumentCategory.group)
            )
            .where(*base_filters)
        )
        for chunk in db.scalars(stmt).all():
            candidate_chunks[chunk.id] = chunk
            if query_embedding is not None and chunk.embedding is not None and len(chunk.embedding) > 0:
                vector_scores[chunk.id] = _cosine_similarity(query_embedding, list(chunk.embedding))

    if not candidate_chunks:
        return [], verified_matches, embedding_note

    dates = [
        c.document.effective_date
        for c in candidate_chunks.values()
        if c.document and c.document.effective_date is not None
    ]
    newest_date = max(dates) if dates else date.today()

    scored_results: List[Dict[str, object]] = []
    for chunk_id, chunk in candidate_chunks.items():
        doc = chunk.document
        vec_s = vector_scores.get(chunk_id, 0.0)
        kw_s = _keyword_score(question, keywords, doc.title, chunk.clause_heading, chunk.content_text)
        rec_s = _recency_score(doc.effective_date, newest_date)

        has_vec = chunk.embedding is not None and len(chunk.embedding) > 0
        if query_embedding is not None and has_vec:
            combined = 0.65 * vec_s + 0.25 * kw_s + 0.10 * rec_s
        else:
            # Keyword + recency fallback when embedding is unavailable
            combined = 0.85 * kw_s + 0.15 * rec_s

        scored_results.append(
            {
                "chunk": chunk,
                "document": doc,
                "vector_score": round(vec_s, 4),
                "keyword_score": round(kw_s, 4),
                "recency_score": round(rec_s, 4),
                "score": round(combined, 4),
            }
        )

    # Sort by combined score DESC, then effective_date DESC (latest regulation first)
    scored_results.sort(
        key=lambda item: (
            item["score"],
            item["document"].effective_date or date.min,
        ),
        reverse=True,
    )

    return scored_results[:top_k], verified_matches, embedding_note


async def hybrid_search_active_chunks(
    db: Session,
    question: str,
    category_id: Optional[int] = None,
    group_id: Optional[int] = None,
    document_id: Optional[int] = None,
    top_k: int = 5,
) -> Tuple[List[Dict[str, object]], Optional[str]]:
    """Backward-compatible wrapper returning active document chunk matches only."""
    chunks, _verified, note = await hybrid_search_with_verified_qas(
        db=db,
        question=question,
        category_id=category_id,
        group_id=group_id,
        document_id=document_id,
        top_k=top_k,
    )
    return chunks, note


def record_knowledge_gap(
    db: Session,
    question: str,
    suggested_category: Optional[str] = None,
    source_widget: Optional[str] = None,
) -> KnowledgeGap:
    """Increment asked_count if this unanswered question already exists, else create a new gap."""
    normalized_q = re.sub(r"\s+", " ", question).strip()
    existing = db.scalar(
        select(KnowledgeGap).where(
            func.lower(KnowledgeGap.question_text) == normalized_q.lower(),
            KnowledgeGap.status.in_([KnowledgeGapStatus.OPEN, KnowledgeGapStatus.IN_PROGRESS]),
        )
    )
    if existing is not None:
        existing.asked_count += 1
        if suggested_category and not existing.suggested_category:
            existing.suggested_category = suggested_category
        if source_widget and not existing.source_widget:
            existing.source_widget = source_widget
        db.commit()
        db.refresh(existing)
        return existing

    gap = KnowledgeGap(
        question_text=normalized_q,
        asked_count=1,
        suggested_category=suggested_category,
        source_widget=source_widget,
        status=KnowledgeGapStatus.OPEN,
    )
    db.add(gap)
    db.commit()
    db.refresh(gap)
    return gap


def build_citation_cards(db: Session, matched_items: List[Dict[str, object]]) -> List[Dict[str, object]]:
    """Build rich citation cards grouped by document, including all document chunks for highlight viewer."""
    grouped_matches: Dict[int, List[Dict[str, object]]] = defaultdict(list)
    doc_order: List[int] = []

    for item in matched_items:
        doc: Document = item["document"]
        if doc.id not in grouped_matches:
            doc_order.append(doc.id)
        grouped_matches[doc.id].append(item)

    # Load all chunks for each referenced document so frontend can render full context with highlights
    all_chunks_by_doc: Dict[int, List[DocumentChunk]] = defaultdict(list)
    if doc_order:
        all_chunks = db.scalars(
            select(DocumentChunk)
            .where(DocumentChunk.document_id.in_(doc_order))
            .order_by(DocumentChunk.document_id.asc(), DocumentChunk.chunk_index.asc())
        ).all()
        for ch in all_chunks:
            all_chunks_by_doc[ch.document_id].append(ch)

    cards: List[Dict[str, object]] = []
    for doc_id in doc_order:
        matches = grouped_matches[doc_id]
        doc: Document = matches[0]["document"]
        category: Optional[DocumentCategory] = doc.category
        group: Optional[DocumentGroup] = category.group if category else None

        score_map = {m["chunk"].id: float(m["score"]) for m in matches}
        cited_clauses = []
        for m in matches:
            heading = m["chunk"].clause_heading
            if heading and heading not in cited_clauses:
                cited_clauses.append(heading)

        cards.append(
            {
                "document_id": doc.id,
                "title": doc.title,
                "category_name": category.name if category else "-",
                "group_name": group.name if group else "-",
                "effective_date": doc.effective_date.isoformat() if doc.effective_date else None,
                "cited_clauses": cited_clauses,
                "file_url": f"/api/documents/{doc.id}/file",
                "chunks": [
                    {
                        "chunk_id": ch.id,
                        "chunk_index": ch.chunk_index,
                        "clause_heading": ch.clause_heading,
                        "content_text": ch.content_text,
                        "score": score_map.get(ch.id, 0.0),
                        "is_matched": ch.id in score_map,
                    }
                    for ch in all_chunks_by_doc.get(doc_id, [])
                ],
            }
        )

    return cards


def build_grounded_messages(
    question: str,
    matched_items: List[Dict[str, object]],
    max_context_chunks: int = 4,
    max_context_chars: int = 3800,
    assistant_name: Optional[str] = None,
    system_context: Optional[str] = None,
    verified_qas: Optional[List[Dict[str, object]]] = None,
) -> List[Dict[str, str]]:
    """Build concise Strict Grounding chat messages from Verified Q&As (priority #1) and top matched chunks."""
    context_blocks = []
    used_chars = 0

    for v_idx, v_item in enumerate((verified_qas or [])[:2], start=1):
        qa: VerifiedQA = v_item["qa"]
        ref_txt = f" | อ้างอิง: {qa.reference_note}" if qa.reference_note else ""
        qa_block = (
            f"[คำตอบมาตรฐานที่รับรองโดยผู้เชี่ยวชาญ สอศ. #{v_idx}{ref_txt}]\n"
            f"ประเด็นคำถาม: {qa.question_pattern.strip()}\n"
            f"คำตอบมาตรฐานที่รับรองแล้ว:\n{qa.approved_answer.strip()}"
        )
        context_blocks.append(qa_block)
        used_chars += len(qa_block)

    for idx, item in enumerate(matched_items[:max_context_chunks], start=1):
        doc: Document = item["document"]
        chunk: DocumentChunk = item["chunk"]
        eff = _format_thai_date(doc.effective_date)
        cat_name = doc.category.name if doc.category else "-"
        heading = chunk.clause_heading or "เนื้อหาเอกสาร"
        body = chunk.content_text.strip()
        if used_chars + len(body) > max_context_chars and context_blocks:
            remaining = max(300, max_context_chars - used_chars)
            body = body[:remaining] + "..."
        used_chars += len(body)
        context_blocks.append(
            f"[เอกสาร #{idx}] {doc.title} ({cat_name} | บังคับใช้: {eff} | {heading})\n{body}"
        )
        if used_chars >= max_context_chars:
            break

    system_prompt = STRICT_GROUNDING_SYSTEM_PROMPT
    if assistant_name or system_context:
        extra_lines = []
        if assistant_name:
            extra_lines.append(f"ชื่อผู้ช่วยที่คุณใช้แทนตัวในการสนทนานี้คือ: \"{assistant_name}\"")
        if system_context:
            extra_lines.append(
                f"บริบทระบบที่ผู้ใช้งานกำลังเปิดอยู่: {system_context} (กรุณาสรุปคำตอบให้กระชับ อ่านง่าย เหมาะกับหน้าต่างแชตขนาดกะทัดรัด)"
            )
        system_prompt = system_prompt + "\n\n" + "\n".join(extra_lines)

    user_prompt = (
        "ข้อมูลเอกสารอ้างอิง สอศ.:\n\n"
        + "\n\n---\n\n".join(context_blocks)
        + f"\n\n---\n\nคำถาม: {question}\n"
        "ตอบอย่างกระชับ ชัดเจน จากเอกสารด้านบนเท่านั้น พร้อมระบุชื่อประกาศและหมวด/ข้อที่อ้างอิง "
        "โดยใช้คำลงท้ายสุภาพว่า \"ครับ\" เท่านั้น ห้ามใช้ \"ค่ะ\" หรือ \"คะ\""
    )

    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]
