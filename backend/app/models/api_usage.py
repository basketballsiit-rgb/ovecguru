from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, DateTime, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ApiUsageLog(Base):
    """Lightweight ledger of every outbound Cloud AI API call (Chat, Embedding, Query Expansion, Tests)."""

    __tablename__ = "api_usage_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    operation: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    source: Mapped[str] = mapped_column(String(120), nullable=False, default="main_chat", index=True)
    model_name: Mapped[str] = mapped_column(String(120), nullable=False, default="")
    status_code: Mapped[int] = mapped_column(Integer, nullable=False, default=200, index=True)
    success: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    prompt_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    completion_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    total_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


class ApiMonitorSettings(Base):
    """Singleton table (id=1) storing soft daily quota thresholds for RAG Console API Monitor."""

    __tablename__ = "api_monitor_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    daily_request_limit: Mapped[int] = mapped_column(Integer, nullable=False, default=1500)
    warn_threshold_percent: Mapped[int] = mapped_column(Integer, nullable=False, default=80)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
