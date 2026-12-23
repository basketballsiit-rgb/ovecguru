from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field


class WidgetCreateRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=255)
    mascot_name: str = Field(default="น้อง OVEC", min_length=1, max_length=120)
    greeting_message: str = Field(
        default="สวัสดีครับ น้อง OVEC พร้อมช่วยตอบคำถามจากระเบียบและแนวปฏิบัติ สอศ. ครับ",
        min_length=2,
        max_length=500,
    )
    bubble_prompt: str = Field(
        default="สงสัยเรื่องระเบียบ ถามน้อง OVEC ได้ครับ",
        max_length=255,
    )
    group_id: Optional[int] = None
    category_id: Optional[int] = None
    sample_questions: List[str] = Field(default_factory=list, max_length=6)
    allowed_origins: str = Field(default="*", max_length=2000)
    position: str = Field(default="bottom-right", pattern="^(bottom-right|bottom-left)$")
    rate_limit_per_min: int = Field(default=20, ge=3, le=120)
    is_active: bool = True


class WidgetUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=255)
    mascot_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    greeting_message: Optional[str] = Field(default=None, min_length=2, max_length=500)
    bubble_prompt: Optional[str] = Field(default=None, max_length=255)
    group_id: Optional[int] = None
    category_id: Optional[int] = None
    clear_scope: Optional[bool] = None
    sample_questions: Optional[List[str]] = Field(default=None, max_length=6)
    allowed_origins: Optional[str] = Field(default=None, max_length=2000)
    position: Optional[str] = Field(default=None, pattern="^(bottom-right|bottom-left)$")
    rate_limit_per_min: Optional[int] = Field(default=None, ge=3, le=120)
    is_active: Optional[bool] = None


class WidgetAdminResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    widget_key: str
    mascot_name: str
    greeting_message: str
    bubble_prompt: str
    group_id: Optional[int] = None
    group_name: Optional[str] = None
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    scope_label: str = "คลังความรู้ทั้งหมด"
    sample_questions: List[str] = Field(default_factory=list)
    allowed_origins: str
    position: str
    rate_limit_per_min: int
    is_active: bool
    total_queries: int
    created_at: datetime
    updated_at: datetime


class WidgetPublicConfigResponse(BaseModel):
    widget_key: str
    name: str
    mascot_name: str
    greeting_message: str
    bubble_prompt: str
    scope_label: str
    sample_questions: List[str] = Field(default_factory=list)
    position: str
    is_active: bool


class WidgetHistoryTurn(BaseModel):
    role: str = Field(..., pattern="^(user|assistant)$")
    content: str = Field(..., min_length=1, max_length=1500)


class WidgetChatStreamRequest(BaseModel):
    widget_key: str = Field(..., min_length=4, max_length=64)
    question: str = Field(..., min_length=2, max_length=2000)
    document_id: Optional[int] = None
    parent_origin: Optional[str] = Field(default=None, max_length=500)
    top_k: int = Field(default=5, ge=1, le=8)
    history: Optional[List[WidgetHistoryTurn]] = Field(default=None, max_length=6)
