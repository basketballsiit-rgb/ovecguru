"""Granular per-user RAG Console permission catalog and department-group scope helpers."""

import json
from typing import Dict, List, Optional, Sequence

PERMISSION_CATALOG: List[Dict[str, str]] = [
    {
        "key": "documents",
        "label": "คลังเอกสาร & นำเข้าข้อมูล RAG",
        "description": "อัปโหลด สกัดข้อความ OCR แก้ไข และนำเข้าเอกสารเข้าสู่คลังความรู้",
    },
    {
        "key": "documents_archive",
        "label": "ยกเลิก / แทนที่ / ลบเอกสาร",
        "description": "จัดเก็บเอกสารเข้าคลังเก่า (Archive) แทนที่ประกาศเดิม หรือลบเอกสารถาวร",
    },
    {
        "key": "training",
        "label": "ฝึกสอนน้อง OVEC (Q&A)",
        "description": "เพิ่ม แก้ไข และรับรองคำตอบมาตรฐาน (Verified Q&A / Golden Answers)",
    },
    {
        "key": "query_logs",
        "label": "ประวัติคำถาม & สถิติ",
        "description": "ดูรายงานประวัติคำถาม–คำตอบ ผลประเมินผู้ใช้ และส่งออกไฟล์ CSV",
    },
    {
        "key": "taxonomy",
        "label": "กลุ่มประเภท & หมวดหมู่เอกสาร",
        "description": "สร้าง แก้ไข และจัดการหมวดหมู่เอกสารในขอบเขตที่รับผิดชอบ",
    },
    {
        "key": "widgets",
        "label": "เชื่อมต่อระบบอื่น (Widget น้อง OVEC)",
        "description": "สร้างและจัดการโค้ดฝัง Widget น้อง OVEC สำหรับเว็บไซต์/ระบบงานอื่น",
    },
    {
        "key": "api_monitor",
        "label": "สถานะ & โควตา Cloud AI API",
        "description": "ตรวจสอบสถานะการเชื่อมต่อ ปริมาณการใช้งาน และแจ้งเตือนโควตา API",
    },
    {
        "key": "architecture",
        "label": "ดูสถาปัตยกรรมระบบ",
        "description": "เข้าดูข้อมูลโครงสร้างระบบและค่าการเชื่อมต่อ (แก้ไข AI Key เฉพาะ Super Admin)",
    },
]

ALL_PERMISSION_KEYS: List[str] = [item["key"] for item in PERMISSION_CATALOG]
ALL_PERMISSION_SET = set(ALL_PERMISSION_KEYS)

ROLE_DEFAULT_PERMISSIONS: Dict[str, List[str]] = {
    "super_admin": list(ALL_PERMISSION_KEYS),
    "knowledge_admin": ["documents", "training", "query_logs", "api_monitor", "architecture"],
    "ocr_reviewer": ["documents"],
    "college_staff": [],
}


def sanitize_permission_keys(keys: Optional[Sequence[str]]) -> List[str]:
    """Filter and deduplicate permission keys against ALL_PERMISSION_KEYS in canonical order."""
    if not keys:
        return []
    wanted = {str(k).strip() for k in keys if str(k).strip() in ALL_PERMISSION_SET}
    return [k for k in ALL_PERMISSION_KEYS if k in wanted]


def parse_json_str_list(raw: Optional[str]) -> Optional[List[str]]:
    if raw is None:
        return None
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return sanitize_permission_keys(parsed)
    except (ValueError, TypeError):
        pass
    return None


def parse_json_int_list(raw: Optional[str]) -> List[int]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            result: List[int] = []
            seen = set()
            for val in parsed:
                try:
                    num = int(val)
                except (ValueError, TypeError):
                    continue
                if num > 0 and num not in seen:
                    seen.add(num)
                    result.append(num)
            return sorted(result)
    except (ValueError, TypeError):
        pass
    return []


def dump_json_list(values: Sequence[object]) -> str:
    return json.dumps(list(values), ensure_ascii=False)
