from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, Float, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ChatQueryLog(Base):
    """Persistent log of every user question & assistant response across main chat,
    floating mascot, and embedded external-system widgets.
    """

    __tablename__ = "chat_query_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    question_text: Mapped[str] = mapped_column(Text, nullable=False)
    answer_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(
        String(160), nullable=False, default="main_chat", index=True
    )
    source_origin: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    client_ip_masked: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    category_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    grounded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    top_score: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    citation_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cited_documents: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    had_error: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    feedback_rating: Mapped[Optional[str]] = mapped_column(String(16), nullable=True, index=True)
    feedback_note: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    feedback_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    matched_verified_qa_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )

    def __repr__(self) -> str:
        return (
            f"<ChatQueryLog id={self.id} source={self.source!r} "
            f"grounded={self.grounded} citations={self.citation_count}>"
        )
