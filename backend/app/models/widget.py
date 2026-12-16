import secrets
from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


def generate_widget_key() -> str:
    return f"wk_{secrets.token_hex(8)}"


class WidgetClient(Base):
    """Configuration for an embeddable 'น้อง OVEC' Mascot chat widget installed on an external system."""

    __tablename__ = "widget_clients"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    widget_key: Mapped[str] = mapped_column(
        String(64),
        unique=True,
        nullable=False,
        index=True,
        default=generate_widget_key,
    )
    mascot_name: Mapped[str] = mapped_column(String(120), nullable=False, default="น้อง OVEC")
    greeting_message: Mapped[str] = mapped_column(
        String(500),
        nullable=False,
        default="สวัสดีครับ น้อง OVEC พร้อมช่วยตอบคำถามจากระเบียบและแนวปฏิบัติ สอศ. ครับ",
    )
    bubble_prompt: Mapped[str] = mapped_column(
        String(255),
        nullable=False,
        default="สงสัยเรื่องระเบียบ ถามน้อง OVEC ได้ครับ",
    )

    # Optional knowledge scope (all docs if both NULL, or restricted to group / category)
    group_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("document_groups.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    category_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("document_categories.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )

    # JSON array string of up to 4 sample questions tailored to the target external system
    sample_questions: Mapped[str] = mapped_column(Text, nullable=False, default="[]")

    # Comma or newline-separated allowed origins (e.g. "https://rms.npc.ac.th, https://service.npc.ac.th" or "*")
    allowed_origins: Mapped[str] = mapped_column(Text, nullable=False, default="*")
    position: Mapped[str] = mapped_column(String(20), nullable=False, default="bottom-right")
    rate_limit_per_min: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    total_queries: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    created_by: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    group = relationship("DocumentGroup")
    category = relationship("DocumentCategory")

    def __repr__(self) -> str:
        return f"<WidgetClient id={self.id} key={self.widget_key!r} name={self.name!r}>"
