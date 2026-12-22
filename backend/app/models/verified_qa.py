from datetime import datetime
from typing import List, Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.config import settings
from app.db.base import Base
from app.db.types import EmbeddingVector


class VerifiedQA(Base):
    """Expert-approved Golden Q&A pairs used to train and steer 'น้อง OVEC'
    with strict official accuracy alongside raw document RAG chunks.
    """

    __tablename__ = "verified_qas"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    question_pattern: Mapped[str] = mapped_column(Text, nullable=False)
    keywords: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    approved_answer: Mapped[str] = mapped_column(Text, nullable=False)
    reference_note: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)

    # Optional scope (NULL = global across all OVEC GUIDE chats & widgets)
    group_id: Mapped[Optional[int]] = mapped_column(
        Integer,
        ForeignKey("document_groups.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    category_id: Mapped[Optional[int]] = mapped_column(
        Integer,
        ForeignKey("document_categories.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    source_query_log_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)

    embedding: Mapped[Optional[List[float]]] = mapped_column(
        EmbeddingVector(settings.AI_EMBEDDING_DIMENSIONS),
        nullable=True,
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    hit_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    approved_by: Mapped[Optional[int]] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    group = relationship("DocumentGroup")
    category = relationship("DocumentCategory")
    approver = relationship("User")

    def __repr__(self) -> str:
        return f"<VerifiedQA id={self.id} active={self.is_active} hits={self.hit_count}>"
