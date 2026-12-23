"""Document Ingestion (Thai OCR + Structure-Aware Chunking + Incremental Embedding),
Document Management, Source File Viewer, and Knowledge Gaps API.
"""

import logging
import mimetypes
import re
from pathlib import Path
from typing import List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, joinedload

from app.api.deps import (
    ensure_can_archive_document,
    ensure_can_commit_document,
    ensure_group_access,
    get_current_user,
    get_governance_policy,
    require_permission,
)
from app.core.config import settings
from app.db.session import get_db
from app.models import (
    Document,
    DocumentCategory,
    DocumentChunk,
    DocumentGroup,
    DocumentStatus,
    GovernancePolicy,
    KnowledgeGap,
    KnowledgeGapStatus,
    User,
)
from app.schemas.document import (
    ChunkPreviewItem,
    ChunkPreviewRequest,
    ChunkPreviewResponse,
    DocumentChunkResponse,
    DocumentCommitRequest,
    DocumentCommitResponse,
    DocumentDetailResponse,
    DocumentResponse,
    DocumentStatusUpdateRequest,
    DocumentUpdateRequest,
    ExtractPreviewResponse,
    KnowledgeGapResponse,
    KnowledgeGapUpdateRequest,
)
from app.services.ai_client import (
    AIClientError,
    create_embeddings_resumable,
    is_ai_configured,
)
from app.services.chunker import chunk_thai_official_text
from app.services.embed_queue import schedule_background_embedding
from app.services.ocr import extract_document_text, sanitize_extracted_text, save_uploaded_file
from app.services.rag import invalidate_rag_caches
from app.services.usage_logger import set_ai_call_source

logger = logging.getLogger("ovec_guru.documents")

router = APIRouter(tags=["Documents, OCR Ingestion & Knowledge Gaps"])

doc_manager = require_permission("documents")
gap_manager = require_permission("documents", "training", "query_logs")


def _clean_db_text(value: Optional[str], max_len: Optional[int] = None) -> Optional[str]:
    """Strip PostgreSQL-illegal NUL/control bytes and optionally clamp length to DB column width."""
    if value is None:
        return None
    cleaned = sanitize_extracted_text(value).strip()
    if not cleaned:
        return None
    if max_len is not None and len(cleaned) > max_len:
        return cleaned[: max_len - 1].rstrip() + "…"
    return cleaned


def _to_document_response(
    doc: Document,
    chunk_count: int,
    embedded_chunk_count: int = 0,
) -> DocumentResponse:
    cat = doc.category
    grp = cat.group if cat else None
    return DocumentResponse(
        id=doc.id,
        title=doc.title,
        category_id=doc.category_id,
        category_name=cat.name if cat else None,
        group_id=grp.id if grp else None,
        group_name=grp.name if grp else None,
        effective_date=doc.effective_date,
        ingestion_type=doc.ingestion_type,
        file_path=doc.file_path,
        file_url=f"/api/documents/{doc.id}/file",
        status=doc.status,
        created_by=doc.created_by,
        created_at=doc.created_at,
        chunk_count=chunk_count,
        embedded_chunk_count=embedded_chunk_count,
    )


def _resolve_target_category(
    db: Session,
    category_id: Optional[int],
    group_id: Optional[int],
) -> DocumentCategory:
    """Resolve category_id, or auto-create a matching default category when only group_id is chosen."""
    if category_id is not None:
        cat = db.scalar(
            select(DocumentCategory)
            .options(joinedload(DocumentCategory.group))
            .where(DocumentCategory.id == category_id)
        )
        if cat is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบหมวดหมู่เอกสารที่เลือก")
        return cat

    if group_id is not None:
        grp = db.get(DocumentGroup, group_id)
        if grp is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบกลุ่มประเภทเอกสารหลักที่เลือก")

        existing_cat = db.scalar(
            select(DocumentCategory)
            .options(joinedload(DocumentCategory.group))
            .where(DocumentCategory.group_id == group_id)
            .order_by(DocumentCategory.is_default.desc(), DocumentCategory.id.asc())
        )
        if existing_cat is not None:
            return existing_cat

        new_cat = DocumentCategory(name=grp.name, group_id=grp.id, is_default=True)
        db.add(new_cat)
        db.flush()
        new_cat.group = grp
        return new_cat

    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="กรุณาเลือกหมวดหมู่หรือกลุ่มประเภทเอกสารหลัก",
    )


def _validate_upload_path(file_path_str: str) -> Path:
    """Ensure file_path resides safely inside settings.UPLOAD_DIR (prevents path traversal)."""
    upload_root = Path(settings.UPLOAD_DIR).resolve()
    target = Path(file_path_str).resolve()
    try:
        target.relative_to(upload_root)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="พาธไฟล์ไม่อยู่ภายใต้โฟลเดอร์จัดเก็บ UPLOAD_DIR ที่ได้รับอนุญาต",
        )
    if not target.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="ไม่พบไฟล์ต้นฉบับที่ระบุใน UPLOAD_DIR",
        )
    return target


# ==============================================================================
# Stage 1 (Human-in-the-Loop): Upload + Extract/Thai OCR + Chunk Preview
# ==============================================================================


@router.post("/api/documents/extract-preview", response_model=ExtractPreviewResponse)
def extract_and_preview_document(
    file: UploadFile = File(...),
    max_chars: int = Query(default=1200, ge=300, le=4000),
    force_ocr: bool = Query(default=False, description="บังคับใช้ Thai OCR (Poppler + Tesseract tha+eng)"),
    _user: User = Depends(doc_manager),
) -> ExtractPreviewResponse:
    """Upload PDF/DOCX/Image into UPLOAD_DIR, extract text (pypdf or Poppler+Tesseract tha+eng),
    and return editable text + Structure-Aware Chunk preview for Human-in-the-Loop review.
    """
    stored_filename, abs_path, ext = save_uploaded_file(file)
    extraction = extract_document_text(abs_path, ext, force_ocr=force_ocr)
    extracted_text = str(extraction["extracted_text"])

    chunks_raw = chunk_thai_official_text(extracted_text, max_chars=max_chars)
    chunks_preview = [ChunkPreviewItem(**c) for c in chunks_raw]

    return ExtractPreviewResponse(
        original_filename=file.filename or stored_filename,
        stored_filename=stored_filename,
        file_path=str(abs_path),
        ingestion_type=str(extraction["ingestion_type"]),
        page_count=int(extraction["page_count"]),
        used_ocr=bool(extraction["used_ocr"]),
        extracted_text=extracted_text,
        chunks_preview=chunks_preview,
        quality_warning=extraction.get("quality_warning"),
    )


@router.post("/api/documents/chunk-preview", response_model=ChunkPreviewResponse)
def preview_structure_chunks(
    payload: ChunkPreviewRequest,
    _user: User = Depends(doc_manager),
) -> ChunkPreviewResponse:
    """Re-run Structure-Aware Chunker after human reviewer edits OCR text."""
    chunks_raw = chunk_thai_official_text(payload.text, max_chars=payload.max_chars)
    items = [ChunkPreviewItem(**c) for c in chunks_raw]
    return ChunkPreviewResponse(total_chunks=len(items), chunks=items)


# ==============================================================================
# Stage 2: Incremental Commit + Cloud Embedding + Optional Replace/Archive
# ==============================================================================


@router.post(
    "/api/documents/commit",
    response_model=DocumentCommitResponse,
    status_code=status.HTTP_201_CREATED,
)
async def commit_document_incremental(
    payload: DocumentCommitRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> DocumentCommitResponse:
    """Commit reviewed chunks with incremental Cloud Embedding update.

    - Enforces RBAC and `require_super_approve_for_ocr` governance policy.
    - If `replace_document_id` is supplied, enforces archive policy and marks old document `archived`.
    """
    ensure_can_commit_document(current_user, policy, payload.ingestion_type)

    if payload.category_id is None and payload.group_id is not None:
        ensure_group_access(current_user, payload.group_id)

    category = _resolve_target_category(db, payload.category_id, payload.group_id)
    ensure_group_access(current_user, category.group_id)

    # Validate file_path unless manual entry without physical file
    if payload.ingestion_type != "manual":
        _validate_upload_path(payload.file_path)

    # Validate replacement target (if "แทนที่ประกาศฉบับเดิม" is selected)
    old_doc: Optional[Document] = None
    if payload.replace_document_id is not None:
        ensure_can_archive_document(current_user, policy)
        old_doc = db.scalar(
            select(Document)
            .options(joinedload(Document.category))
            .where(Document.id == payload.replace_document_id)
        )
        if old_doc is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="ไม่พบเอกสารฉบับเดิมที่ต้องการแทนที่",
            )
        ensure_group_access(
            current_user,
            old_doc.category.group_id if old_doc.category else None,
        )

    clean_title = _clean_db_text(payload.title, max_len=500)
    if not clean_title or len(clean_title) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="กรุณาระบุชื่อเอกสารที่ถูกต้อง (อย่างน้อย 2 ตัวอักษร)",
        )
    clean_file_path = _clean_db_text(payload.file_path, max_len=1024) or "manual://draft"

    # Build final chunk list from either explicitly reviewed chunks or edited content_text
    # Always sanitize every string against PostgreSQL-fatal NUL bytes (\x00) and column length overflows.
    prepared_chunks = []
    if payload.chunks:
        for ch in payload.chunks:
            clean_content = sanitize_extracted_text(ch.content_text).strip()
            if not clean_content:
                continue
            prepared_chunks.append(
                {
                    "chunk_index": len(prepared_chunks),
                    "clause_heading": _clean_db_text(ch.clause_heading, max_len=500),
                    "content_text": clean_content,
                }
            )
    elif payload.content_text and payload.content_text.strip():
        for ch in chunk_thai_official_text(sanitize_extracted_text(payload.content_text)):
            clean_content = sanitize_extracted_text(str(ch["content_text"])).strip()
            if not clean_content:
                continue
            prepared_chunks.append(
                {
                    "chunk_index": len(prepared_chunks),
                    "clause_heading": _clean_db_text(
                        str(ch["clause_heading"]) if ch["clause_heading"] is not None else None,
                        max_len=500,
                    ),
                    "content_text": clean_content,
                }
            )

    if not prepared_chunks:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="ไม่พบเนื้อหาหรือ Chunk สำหรับนำเข้าสู่ฐานข้อมูล",
        )

    # Call Cloud Embedding API (incremental — only for this document's chunks)
    set_ai_call_source("document_ingest")
    embeddings: List[Optional[List[float]]] = [None] * len(prepared_chunks)
    embedded_count = 0
    embedding_warning: Optional[str] = None

    texts_to_embed = [
        f"{clean_title}\n{c['clause_heading'] or ''}\n{c['content_text']}".strip()
        for c in prepared_chunks
    ]

    # Embed first batch synchronously (~2s) so small/medium docs finish instantly,
    # and automatically enqueue remaining chunks in the background for large 50+ chunk docs!
    if is_ai_configured():
        first_batch_limit = 50
        try:
            vectors, partial_warning = await create_embeddings_resumable(
                texts_to_embed[:first_batch_limit],
                batch_size=first_batch_limit,
                throttle_seconds=0.0,
            )
            for idx, vec in enumerate(vectors):
                embeddings[idx] = vec
            embedded_count = sum(1 for v in embeddings if v is not None)
            if len(texts_to_embed) > first_batch_limit or partial_warning:
                embedding_warning = (
                    f"บันทึกครบ {len(prepared_chunks)} Chunks แล้ว (สร้างเวกเตอร์ชุดแรกแล้ว {embedded_count}/{len(prepared_chunks)} Chunks) "
                    "ระบบกำลังทยอยสร้างเวกเตอร์ส่วนที่เหลือเบื้องหลังให้อัตโนมัติจนครบ 100% (รอพักโควตาอัตโนมัติเมื่อเจอ 429) คุณสามารถใช้งานส่วนอื่นต่อได้ทันที"
                )
        except AIClientError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"ไม่สามารถแปลงเวกเตอร์ผ่าน Cloud Embedding API ได้: {exc}",
            )
    else:
        embedding_warning = (
            "ยังไม่ได้ตั้งค่า AI_API_KEY ในไฟล์ .env ระบบบันทึกเฉพาะข้อความ Chunk โดยยังไม่มีเวกเตอร์ Embedding"
        )

    try:
        new_doc = Document(
            title=clean_title,
            category_id=category.id,
            effective_date=payload.effective_date,
            ingestion_type=payload.ingestion_type,
            file_path=clean_file_path,
            status=DocumentStatus.ACTIVE,
            created_by=current_user.id,
        )
        db.add(new_doc)
        db.flush()

        for ch_data, vec in zip(prepared_chunks, embeddings):
            db.add(
                DocumentChunk(
                    document_id=new_doc.id,
                    clause_heading=ch_data["clause_heading"],
                    content_text=ch_data["content_text"],
                    embedding=vec,
                    chunk_index=ch_data["chunk_index"],
                )
            )

        archived_old_id: Optional[int] = None
        if old_doc is not None:
            old_doc.status = DocumentStatus.ARCHIVED
            archived_old_id = old_doc.id

        db.commit()
        db.refresh(new_doc)
        new_doc.category = category
    except (SQLAlchemyError, ValueError) as exc:
        db.rollback()
        logger.exception("Failed to commit document %r (%d chunks)", clean_title, len(prepared_chunks))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"ไม่สามารถบันทึกเอกสารลงฐานข้อมูลได้: {exc}",
        )

    # Automatically continue embedding any remaining chunks in the background
    invalidate_rag_caches()
    if is_ai_configured() and embedded_count < len(prepared_chunks):
        schedule_background_embedding(new_doc.id)

    return DocumentCommitResponse(
        document=_to_document_response(
            new_doc,
            chunk_count=len(prepared_chunks),
            embedded_chunk_count=embedded_count,
        ),
        embedded_chunks=embedded_count,
        archived_previous_document_id=archived_old_id,
        embedding_warning=embedding_warning,
    )


# ==============================================================================
# Document Listing, Details, Archive Toggle & Original File Serving
# ==============================================================================


@router.get("/api/documents", response_model=List[DocumentResponse])
def list_documents(
    doc_status: Optional[DocumentStatus] = Query(default=None, alias="status"),
    category_id: Optional[int] = Query(default=None),
    group_id: Optional[int] = Query(default=None),
    group_ids: Optional[str] = Query(default=None, description="กรองหลายกลุ่มงาน คั่นด้วยลูกน้ำ เช่น 1,2"),
    q: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
) -> List[DocumentResponse]:
    """List documents with optional filters by status, category, group(s), or title keyword."""
    stmt = (
        select(Document)
        .join(DocumentCategory, Document.category_id == DocumentCategory.id)
        .options(joinedload(Document.category).joinedload(DocumentCategory.group))
        .order_by(Document.effective_date.desc(), Document.created_at.desc())
    )
    if doc_status is not None:
        stmt = stmt.where(Document.status == doc_status)
    if category_id is not None:
        stmt = stmt.where(Document.category_id == category_id)
    if group_id is not None:
        stmt = stmt.where(DocumentCategory.group_id == group_id)
    elif group_ids and group_ids.strip():
        parsed_ids: List[int] = []
        for token in group_ids.split(","):
            token = token.strip()
            if token.isdigit():
                val = int(token)
                if val > 0:
                    parsed_ids.append(val)
        if parsed_ids:
            stmt = stmt.where(DocumentCategory.group_id.in_(parsed_ids))
    if q and q.strip():
        stmt = stmt.where(Document.title.ilike(f"%{q.strip()}%"))

    docs = db.scalars(stmt).all()
    chunk_counts = dict(
        db.execute(
            select(DocumentChunk.document_id, func.count(DocumentChunk.id)).group_by(
                DocumentChunk.document_id
            )
        ).all()
    )
    embedded_counts = dict(
        db.execute(
            select(DocumentChunk.document_id, func.count(DocumentChunk.id))
            .where(DocumentChunk.embedding.is_not(None))
            .group_by(DocumentChunk.document_id)
        ).all()
    )

    return [
        _to_document_response(
            doc,
            chunk_count=chunk_counts.get(doc.id, 0),
            embedded_chunk_count=embedded_counts.get(doc.id, 0),
        )
        for doc in docs
    ]


@router.get("/api/documents/{document_id}", response_model=DocumentDetailResponse)
def get_document_detail(document_id: int, db: Session = Depends(get_db)) -> DocumentDetailResponse:
    """Fetch a document along with all of its ordered chunks."""
    doc = db.scalar(
        select(Document)
        .options(
            joinedload(Document.category).joinedload(DocumentCategory.group),
            joinedload(Document.chunks),
        )
        .where(Document.id == document_id)
    )
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบเอกสารที่ระบุ")

    embedded_cnt = sum(1 for c in doc.chunks if c.embedding is not None)
    base = _to_document_response(doc, chunk_count=len(doc.chunks), embedded_chunk_count=embedded_cnt)
    return DocumentDetailResponse(
        **base.model_dump(),
        chunks=[DocumentChunkResponse.model_validate(c) for c in doc.chunks],
    )


@router.patch("/api/documents/{document_id}", response_model=DocumentResponse)
def update_document_metadata(
    document_id: int,
    payload: DocumentUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(doc_manager),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> DocumentResponse:
    """Update document metadata (title, category_id, effective_date, optional status)."""
    doc = db.scalar(
        select(Document)
        .options(joinedload(Document.category).joinedload(DocumentCategory.group))
        .where(Document.id == document_id)
    )
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบเอกสารที่ระบุ")

    ensure_group_access(current_user, doc.category.group_id if doc.category else None)

    if payload.status is not None and payload.status != doc.status:
        ensure_can_archive_document(current_user, policy)
        doc.status = payload.status

    if payload.category_id is not None or payload.group_id is not None:
        if payload.category_id is None and payload.group_id is not None:
            ensure_group_access(current_user, payload.group_id)
        cat = _resolve_target_category(db, payload.category_id, payload.group_id)
        ensure_group_access(current_user, cat.group_id)
        doc.category_id = cat.id
        doc.category = cat

    if payload.title is not None:
        clean_title = _clean_db_text(payload.title, max_len=500)
        if clean_title:
            doc.title = clean_title
    if payload.effective_date is not None:
        doc.effective_date = payload.effective_date

    db.commit()
    db.refresh(doc)

    chunk_count = (
        db.scalar(select(func.count(DocumentChunk.id)).where(DocumentChunk.document_id == doc.id))
        or 0
    )
    embedded_count = (
        db.scalar(
            select(func.count(DocumentChunk.id)).where(
                DocumentChunk.document_id == doc.id,
                DocumentChunk.embedding.is_not(None),
            )
        )
        or 0
    )
    return _to_document_response(doc, chunk_count=chunk_count, embedded_chunk_count=embedded_count)


@router.post("/api/documents/{document_id}/reembed", response_model=DocumentResponse)
async def reembed_document_chunks(
    document_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(doc_manager),
) -> DocumentResponse:
    """Resume embedding missing chunks (or re-embed all chunks if already complete)."""
    doc = db.scalar(
        select(Document)
        .options(
            joinedload(Document.category).joinedload(DocumentCategory.group),
            joinedload(Document.chunks),
        )
        .where(Document.id == document_id)
    )
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบเอกสารที่ระบุ")
    ensure_group_access(current_user, doc.category.group_id if doc.category else None)
    if not doc.chunks:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="เอกสารนี้ไม่มี Chunk สำหรับสร้างเวกเตอร์")

    # Smart resume: if some chunks are still missing embeddings, ONLY embed those missing ones!
    missing_chunks = [c for c in doc.chunks if c.embedding is None]
    target_chunks = missing_chunks if missing_chunks else list(doc.chunks)

    # Process up to 40 chunks immediately, then hand off any remainder to the background queue
    immediate_chunks = target_chunks[:40]
    texts = [
        f"{doc.title}\n{c.clause_heading or ''}\n{c.content_text}".strip()
        for c in immediate_chunks
    ]
    try:
        set_ai_call_source("document_ingest")
        vectors, warning = await create_embeddings_resumable(
            texts, batch_size=40, throttle_seconds=0.0
        )
    except AIClientError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"ไม่สามารถสร้างเวกเตอร์ใหม่ผ่าน Cloud Embedding API ได้: {exc}",
        )

    newly_embedded = 0
    for chunk, vec in zip(immediate_chunks, vectors):
        if vec is not None:
            chunk.embedding = vec
            newly_embedded += 1

    db.commit()

    total_embedded = sum(1 for c in doc.chunks if c.embedding is not None)
    if total_embedded < len(doc.chunks):
        schedule_background_embedding(doc.id)

    return _to_document_response(
        doc,
        chunk_count=len(doc.chunks),
        embedded_chunk_count=total_embedded,
    )


@router.delete("/api/documents/{document_id}", status_code=status.HTTP_200_OK)
def delete_document(
    document_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> dict:
    """Permanently delete a document, its chunks/vectors, and its physical file in UPLOAD_DIR."""
    ensure_can_archive_document(current_user, policy)

    doc = db.scalar(
        select(Document)
        .options(joinedload(Document.category))
        .where(Document.id == document_id)
    )
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบเอกสารที่ระบุ")
    ensure_group_access(current_user, doc.category.group_id if doc.category else None)

    file_path_str = doc.file_path
    db.delete(doc)
    db.commit()
    invalidate_rag_caches()

    # Delete physical file from UPLOAD_DIR only if no other document record references it
    file_deleted = False
    if file_path_str and not file_path_str.startswith("manual://"):
        still_used = (
            db.scalar(select(func.count(Document.id)).where(Document.file_path == file_path_str))
            or 0
        )
        if still_used == 0:
            try:
                upload_root = Path(settings.UPLOAD_DIR).resolve()
                target = Path(file_path_str).resolve()
                target.relative_to(upload_root)
                if target.is_file():
                    target.unlink()
                    file_deleted = True
            except (ValueError, OSError):
                pass

    return {
        "message": "ลบเอกสารและเวกเตอร์ที่เกี่ยวข้องเรียบร้อยแล้ว",
        "deleted_document_id": document_id,
        "file_deleted": file_deleted,
    }


@router.patch("/api/documents/{document_id}/status", response_model=DocumentResponse)
def update_document_status(
    document_id: int,
    payload: DocumentStatusUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    policy: GovernancePolicy = Depends(get_governance_policy),
) -> DocumentResponse:
    """Archive or reactivate a document (enforces allow_knowledge_admin_archive_docs policy)."""
    ensure_can_archive_document(current_user, policy)

    doc = db.scalar(
        select(Document)
        .options(joinedload(Document.category).joinedload(DocumentCategory.group))
        .where(Document.id == document_id)
    )
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบเอกสารที่ระบุ")
    ensure_group_access(current_user, doc.category.group_id if doc.category else None)

    doc.status = payload.status
    db.commit()
    db.refresh(doc)
    invalidate_rag_caches()

    chunk_count = (
        db.scalar(select(func.count(DocumentChunk.id)).where(DocumentChunk.document_id == doc.id))
        or 0
    )
    return _to_document_response(doc, chunk_count=chunk_count)


@router.get("/api/documents/{document_id}/file")
def download_original_document_file(
    document_id: int,
    download: bool = Query(default=False, description="ตั้งค่า true เพื่อบังคับดาวน์โหลดไฟล์แทนการเปิดดูบนเบราว์เซอร์"),
    db: Session = Depends(get_db),
):
    """Serve the original uploaded PDF/DOCX/image file inline in browser by default (no forced download)."""
    doc = db.get(Document, document_id)
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบเอกสารที่ระบุ")

    file_path = _validate_upload_path(doc.file_path)
    ext = file_path.suffix.lower()
    explicit_mime = {
        ".pdf": "application/pdf",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".tif": "image/tiff",
        ".tiff": "image/tiff",
        ".bmp": "image/bmp",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }
    media_type = explicit_mime.get(ext) or mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"

    # Build RFC 5987 ASCII-safe Content-Disposition supporting Thai filenames without forcing download
    ascii_fallback = re.sub(r"[^A-Za-z0-9._-]+", "_", file_path.name).strip("._") or f"document{ext}"
    if ext and not ascii_fallback.lower().endswith(ext):
        ascii_fallback = f"{ascii_fallback}{ext}"
    utf8_name = quote(file_path.name, safe="")
    disp_type = "attachment" if download else "inline"
    content_disposition = f'{disp_type}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{utf8_name}'

    return FileResponse(
        path=str(file_path),
        media_type=media_type,
        headers={"Content-Disposition": content_disposition},
    )


# ==============================================================================
# Knowledge Gaps Management (/api/admin/knowledge-gaps)
# ==============================================================================


@router.get("/api/admin/knowledge-gaps", response_model=List[KnowledgeGapResponse])
def list_knowledge_gaps(
    gap_status: Optional[KnowledgeGapStatus] = Query(default=None, alias="status"),
    db: Session = Depends(get_db),
    _user: User = Depends(gap_manager),
) -> List[KnowledgeGapResponse]:
    """List unanswered questions recorded in knowledge_gaps ordered by frequency."""
    stmt = select(KnowledgeGap).order_by(
        KnowledgeGap.asked_count.desc(), KnowledgeGap.updated_at.desc()
    )
    if gap_status is not None:
        stmt = stmt.where(KnowledgeGap.status == gap_status)
    gaps = db.scalars(stmt).all()
    return [KnowledgeGapResponse.model_validate(g) for g in gaps]


@router.patch("/api/admin/knowledge-gaps/{gap_id}", response_model=KnowledgeGapResponse)
def update_knowledge_gap(
    gap_id: int,
    payload: KnowledgeGapUpdateRequest,
    db: Session = Depends(get_db),
    _user: User = Depends(gap_manager),
) -> KnowledgeGapResponse:
    """Update status or suggested_category of a knowledge gap item."""
    gap = db.get(KnowledgeGap, gap_id)
    if gap is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="ไม่พบรายการ Knowledge Gap ที่ระบุ")

    if payload.suggested_category is not None:
        gap.suggested_category = payload.suggested_category.strip()
    if payload.status is not None:
        gap.status = payload.status

    db.commit()
    db.refresh(gap)
    return KnowledgeGapResponse.model_validate(gap)
