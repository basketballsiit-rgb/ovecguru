"""Document storage and text extraction service (pypdf -> pdf2image + pytesseract tha+eng, python-docx)."""

import logging
import os
import re
import tempfile
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from docx import Document as DocxDocument
from fastapi import HTTPException, UploadFile, status
from PIL import Image, ImageFilter, ImageOps
from pypdf import PdfReader

from app.core.config import settings

logger = logging.getLogger("ovec_guru.ocr")

ALLOWED_EXTENSIONS = {".pdf", ".docx", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"}

# Characters strictly rejected by PostgreSQL TEXT/VARCHAR (\x00) or non-printable control chars
_PG_UNSAFE_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufeff]")
_SURROGATE_RE = re.compile(r"[\ud800-\udfff]")
# Common Thai official dot-leaders / fill-in blanks (e.g. "คำนำ .......... ก", "โรงเรียน..........")
_DOT_LEADER_RE = re.compile(r"\.{3,}|_{3,}|-{4,}|…+")
# Maximum number of individual garbled/scanned pages to auto-OCR inside a mostly-digital PDF
_MAX_SELECTIVE_OCR_PAGES = 20


def sanitize_extracted_text(text: Optional[str]) -> str:
    """Remove NUL (0x00) bytes, surrogates, and non-printable control characters so text
    is 100% safe for PostgreSQL TEXT/VARCHAR columns and JSON/Embedding APIs.
    """
    if not text:
        return ""
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = _PG_UNSAFE_CTRL_RE.sub("", cleaned)
    cleaned = _SURROGATE_RE.sub("", cleaned)
    return cleaned


def _sanitize_filename(filename: str) -> str:
    base = Path(filename or "document").name
    stem = re.sub(r"[^A-Za-z0-9ก-๙._-]+", "_", Path(base).stem).strip("._") or "document"
    ext = Path(base).suffix.lower()
    return f"{stem[:80]}{ext}"


def save_uploaded_file(upload_file: UploadFile) -> Tuple[str, Path, str]:
    """Persist uploaded file under settings.UPLOAD_DIR and return (stored_filename, abs_path, ext)."""
    original_name = upload_file.filename or "uploaded_file"
    ext = Path(original_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"ไม่รองรับไฟล์นามสกุล '{ext}' (รองรับเฉพาะ PDF, DOCX และไฟล์รูปภาพ)",
        )

    upload_dir = Path(settings.UPLOAD_DIR)
    upload_dir.mkdir(parents=True, exist_ok=True)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe_name = _sanitize_filename(original_name)
    stored_filename = f"{timestamp}_{uuid.uuid4().hex[:8]}_{safe_name}"
    dest_path = upload_dir / stored_filename

    with dest_path.open("wb") as out_f:
        while True:
            chunk = upload_file.file.read(1024 * 1024)
            if not chunk:
                break
            out_f.write(chunk)

    return stored_filename, dest_path, ext


def _preprocess_for_ocr(image: Image.Image) -> Image.Image:
    """Enhance contrast and sharpness for crisp Thai vowels, Thai numerals, and mixed English."""
    gray = image.convert("L")
    enhanced = ImageOps.autocontrast(gray, cutoff=1)
    return enhanced.filter(ImageFilter.SHARPEN)


def _ocr_image(image: Image.Image) -> str:
    try:
        import pytesseract
    except ImportError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"ไม่พบไลบรารี pytesseract ในระบบ: {exc}",
        )

    # Prevent Tesseract OpenMP thread contention on multi-core Xeon CPUs
    os.environ.setdefault("OMP_THREAD_LIMIT", "1")
    processed = _preprocess_for_ocr(image)
    try:
        # --oem 1 (LSTM) + --psm 6 (uniform block) + preserve_interword_spaces for Thai+English
        return pytesseract.image_to_string(
            processed,
            lang="tha+eng",
            config="--oem 1 --psm 6 -c preserve_interword_spaces=1",
        ).strip()
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=(
                "ไม่สามารถรัน Tesseract OCR (lang='tha+eng') ได้ กรุณาตรวจสอบว่าติดตั้ง "
                f"tesseract-ocr และชุดภาษาไทย (tesseract-langpack-tha) บนเซิร์ฟเวอร์แล้ว: {exc}"
            ),
        )


def _ocr_image_file(img_path: str) -> str:
    with Image.open(img_path) as img:
        return _ocr_image(img)


_VALID_TECH_TOKEN_RE = re.compile(
    r"^(https?://\S+|[\w.+-]+@[\w.-]+\.\w+|\d{1,4}[-/.:]\d{1,2}(?:[-/.:]\d{1,4})?|[A-Za-z]{1,6}[-.]?\d+(?:\.\d+)*)$"
)
_ENGLISH_CONTRACTION_RE = re.compile(r"^[A-Za-z]+(?:'(?:s|t|re|ve|ll|d|m))?$", re.IGNORECASE)


def _is_corrupt_ascii_token(tok: str) -> bool:
    """Identify ASCII gibberish tokens produced when an English-only OCR scans Thai pages.

    Examples from real OVEC scanned PDFs:
      - '~1un..:iTuf!ru::m1:wm1m1e:n~1Pimn'
      - 'm::Y111..:iPim~n6m1'
      - 'flYI:W.', 'cgioi;noo', "el'1..:i5..:i", "11vi'1f.lm1'1(;)fl11Pifl~1bbfl::fl11'lh::d'"
    """
    cleaned = tok.strip("()[]{},.")
    if len(cleaned) < 3:
        return False
    # Ignore tokens containing Thai letters (handled separately by Thai readability checks)
    if re.search(r"[ก-๛]", cleaned):
        return False
    # Ignore normal URLs, emails, dates, times, and standard codes like ISO-9001, v2.5, 08:30
    if _VALID_TECH_TOKEN_RE.match(cleaned) or _ENGLISH_CONTRACTION_RE.match(cleaned):
        return False

    # Repeated or bizarre inline punctuation (::, .., ~~, ', ~, !, ; glued to alphanumerics)
    if "::" in cleaned or ".." in cleaned or "~" in cleaned or "`" in cleaned:
        return True
    if re.search(r"[A-Za-z0-9][;:!\"'][A-Za-z0-9]", cleaned):
        return True
    # Interleaved letter-digit-letter or digit-letter-digit noise (e.g. wm1m1e, n6m1, 11vi1f)
    if re.search(r"[A-Za-z]\d+[A-Za-z]|\d+[A-Za-z]+\d+", cleaned):
        return True
    # Random mid-word uppercase jumps combined with digits or punctuation (e.g. iTuf!, flYI:W, iPim)
    if re.search(r"[a-z][A-Z]", cleaned) and re.search(r"[\d:;~'!\"\\.]", cleaned):
        return True
    # Excessive non-alphanumeric marks inside a single token (2+ symbols inside one word)
    inner_punct = re.findall(r"[^A-Za-z0-9-]", cleaned)
    if len(inner_punct) >= 2:
        return True

    return False


def _is_garbled_pdf_text(text: str) -> bool:
    """Detect broken ToUnicode CMap / legacy Thai mojibake / English-only OCR gibberish
    so we auto-fallback to Thai OCR (Poppler + Tesseract tha+eng).
    """
    # Neutralize dot-leaders and form blanks (e.g. "สารบัญ ...... 12", "โรงเรียน........")
    # so Thai tables of contents and official forms are never misclassified as gibberish.
    scrubbed = _DOT_LEADER_RE.sub(" ", text or "")
    compact = re.sub(r"\s+", "", scrubbed)
    total = len(compact)
    if total == 0:
        return True

    # Readable Thai (ก-๛) and standard Latin/digits
    thai_count = len(re.findall(r"[ก-๛]", compact))
    readable = len(re.findall(r"[ก-๛A-Za-z0-9]", compact))
    # Common mojibake glyphs from broken Thai PDF CMaps: arrows, box-drawing, PUA, replacement
    weird_unicode = len(re.findall(r"[\u2190-\u27ff\ue000-\uf8ff\ufffd]", compact))
    # Dense noise punctuation (@, #, %, $, ^, `, <, >, ?, |, /, \, ~)
    noise_punct = len(re.findall(r"[@#%$^`<>?|/\\~]", compact))

    thai_ratio = thai_count / total
    readable_ratio = readable / total
    weird_ratio = weird_unicode / total
    noise_ratio = noise_punct / total

    # 1) Standard unreadable / PUA / symbol-heavy mojibake
    if readable_ratio < 0.65:
        return True
    if weird_ratio > 0.03:
        return True
    if noise_ratio > 0.12:
        return True

    # 2) Broken Thai encoding mixed with symbols (e.g. '๒%๕@[เอก16๑๓1อ7') or
    #    English-only OCR text layer embedded on Thai scanned PDFs
    tokens = [t for t in re.split(r"\s+", scrubbed.strip()) if len(t) >= 3]
    if len(tokens) >= 6:
        corrupt_tokens = sum(1 for t in tokens if _is_corrupt_ascii_token(t))
        corrupt_ratio = corrupt_tokens / len(tokens)
        if corrupt_ratio >= 0.22:
            return True
        # When almost no Thai letters exist at all, apply a tighter check for ASCII scan gibberish
        if thai_ratio < 0.05 and corrupt_ratio >= 0.14:
            return True

    # 3) High density of suspicious inline punctuation sequences ('::', '..', '~', "'1", "1'")
    weird_seqs = len(re.findall(r"::|\.\.|~|'1|1'|\"'|'\"|;[A-Za-z0-9]", scrubbed))
    if total >= 60 and (weird_seqs / (total / 100.0)) >= 2.2:
        return True

    return False


def detect_text_quality_warning(text: str) -> Optional[str]:
    """Return a clear Thai warning if final extracted text still looks garbled or unreadable."""
    if not text or not text.strip():
        return "ไม่พบข้อความในไฟล์ กรุณาตรวจสอบไฟล์ต้นฉบับหรือเปิดใช้ Thai OCR"
    if _is_garbled_pdf_text(text):
        return (
            "ตรวจพบข้อความที่มีลักษณะเป็นตัวหนังสือต่างดาวหรือฟอนต์เพี้ยน "
            "กรุณาติ๊ก 'บังคับใช้ Thai OCR' แล้วอัปโหลดใหม่ หรือตรวจแก้ข้อความให้เป็นภาษาไทยที่อ่านได้ก่อนกดนำเข้าคลัง Vector DB"
        )
    return None


def _group_contiguous_pages(page_numbers: List[int]) -> List[Tuple[int, int]]:
    """Group sorted 1-based page numbers into contiguous (start, end) ranges for efficient Poppler rendering."""
    if not page_numbers:
        return []
    ranges: List[Tuple[int, int]] = []
    start = prev = page_numbers[0]
    for pno in page_numbers[1:]:
        if pno == prev + 1:
            prev = pno
        else:
            ranges.append((start, prev))
            start = prev = pno
    ranges.append((start, prev))
    return ranges


def _ocr_specific_pdf_pages(file_path: Path, page_numbers: List[int]) -> Dict[int, str]:
    """Run targeted Poppler + Tesseract Thai OCR ONLY for specific 1-based page numbers.
    Gracefully returns {} if Poppler or Tesseract is unavailable so digital PDF extraction never crashes.
    """
    if not page_numbers:
        return {}
    try:
        from pdf2image import convert_from_path
    except ImportError:
        return {}

    os.makedirs(settings.TEMP_DIR, exist_ok=True)
    ocr_by_page: Dict[int, str] = {}

    try:
        with tempfile.TemporaryDirectory(dir=settings.TEMP_DIR, prefix="ocr_sel_") as tmp_dir:
            page_img_pairs: List[Tuple[int, str]] = []
            for rng_idx, (first_p, last_p) in enumerate(_group_contiguous_pages(sorted(page_numbers))):
                sub_dir = os.path.join(tmp_dir, f"r{rng_idx}")
                os.makedirs(sub_dir, exist_ok=True)
                image_paths = convert_from_path(
                    str(file_path),
                    dpi=200,
                    grayscale=True,
                    fmt="png",
                    first_page=first_p,
                    last_page=last_p,
                    thread_count=2,
                    output_folder=sub_dir,
                    paths_only=True,
                )
                for offset, img_path in enumerate(image_paths):
                    page_img_pairs.append((first_p + offset, img_path))

            if not page_img_pairs:
                return {}

            max_workers = min(3, max(1, len(page_img_pairs)))
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                texts = list(pool.map(_ocr_image_file, [p for _, p in page_img_pairs]))

            for (pno, _), txt in zip(page_img_pairs, texts):
                cleaned = sanitize_extracted_text(txt).strip()
                if cleaned:
                    ocr_by_page[pno] = cleaned
    except Exception as exc:
        logger.warning(
            "Selective per-page OCR skipped for %s (pages %s): %s",
            file_path.name,
            page_numbers,
            exc,
        )
        return {}

    return ocr_by_page


def _extract_from_pdf(file_path: Path, force_ocr: bool = False) -> Dict[str, object]:
    reader = PdfReader(str(file_path))
    page_count = len(reader.pages)
    extracted_pages: List[str] = []

    if not force_ocr:
        for page in reader.pages:
            page_text = sanitize_extracted_text(page.extract_text() or "").strip()
            extracted_pages.append(page_text)

    combined_text = "\n\n".join(p for p in extracted_pages if p).strip()
    meaningful_chars = len(re.sub(r"\s+", "", combined_text))
    avg_chars_per_page = meaningful_chars / max(page_count, 1)
    garbled = _is_garbled_pdf_text(combined_text)

    # Fallback to Poppler (pdf2image) + Tesseract OCR (tha+eng) when PDF is scanned, text-sparse,
    # has broken Thai font encoding (mojibake), or force_ocr=True
    if force_ocr or meaningful_chars < 80 or avg_chars_per_page < 30 or garbled:
        try:
            from pdf2image import convert_from_path
        except ImportError as exc:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"ไม่พบไลบรารี pdf2image สำหรับแปลงหน้า PDF: {exc}",
            )

        os.makedirs(settings.TEMP_DIR, exist_ok=True)
        ocr_pages = []
        with tempfile.TemporaryDirectory(dir=settings.TEMP_DIR, prefix="ocr_") as tmp_dir:
            try:
                # 220 DPI lossless PNG grayscale + 3 parallel workers balances speed and crisp Thai+English OCR
                image_paths = convert_from_path(
                    str(file_path),
                    dpi=220,
                    grayscale=True,
                    fmt="png",
                    thread_count=2,
                    output_folder=tmp_dir,
                    paths_only=True,
                )
            except Exception as exc:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=(
                        "ไม่สามารถแปลงหน้า PDF เป็นรูปภาพด้วย Poppler (pdf2image) ได้ "
                        f"กรุณาตรวจสอบว่าติดตั้ง poppler-utils บนเซิร์ฟเวอร์แล้ว: {exc}"
                    ),
                )

            max_workers = min(3, max(1, len(image_paths)))
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                for page_text in pool.map(_ocr_image_file, image_paths):
                    cleaned_page = sanitize_extracted_text(page_text).strip()
                    if cleaned_page:
                        ocr_pages.append(cleaned_page)

        ocr_text = "\n\n".join(ocr_pages).strip()
        final_text = sanitize_extracted_text(ocr_text or combined_text).strip()
        return {
            "extracted_text": final_text,
            "page_count": page_count,
            "used_ocr": True,
            "ingestion_type": "pdf_ocr",
            "quality_warning": detect_text_quality_warning(final_text),
        }

    # Hybrid digital+scanned PDF check: e.g. a 111-page digital manual with 6 scanned appendix pages
    # whose embedded text layer is English-OCR gibberish. Run fast targeted Thai OCR ONLY on those pages!
    bad_page_nums = [
        idx + 1
        for idx, page_txt in enumerate(extracted_pages)
        if page_txt and _is_garbled_pdf_text(page_txt)
    ]
    used_selective_ocr = False
    if 0 < len(bad_page_nums) <= _MAX_SELECTIVE_OCR_PAGES:
        repaired_pages = _ocr_specific_pdf_pages(file_path, bad_page_nums)
        if repaired_pages:
            for pno, clean_txt in repaired_pages.items():
                extracted_pages[pno - 1] = clean_txt
            combined_text = sanitize_extracted_text(
                "\n\n".join(p for p in extracted_pages if p).strip()
            )
            used_selective_ocr = True

    return {
        "extracted_text": combined_text,
        "page_count": page_count,
        "used_ocr": used_selective_ocr,
        "ingestion_type": "pdf_text",
        "quality_warning": detect_text_quality_warning(combined_text),
    }


def _extract_from_docx(file_path: Path) -> Dict[str, object]:
    doc = DocxDocument(str(file_path))
    parts = []

    for para in doc.paragraphs:
        if para.text and para.text.strip():
            parts.append(para.text.strip())

    for table in doc.tables:
        for row in table.rows:
            row_cells = [cell.text.strip() for cell in row.cells if cell.text and cell.text.strip()]
            if row_cells:
                parts.append(" | ".join(row_cells))

    final_text = sanitize_extracted_text("\n\n".join(parts).strip())
    return {
        "extracted_text": final_text,
        "page_count": max(1, len(parts) // 25 + 1),
        "used_ocr": False,
        "ingestion_type": "docx",
        "quality_warning": detect_text_quality_warning(final_text),
    }


def _extract_from_image(file_path: Path) -> Dict[str, object]:
    with Image.open(file_path) as img:
        text = sanitize_extracted_text(_ocr_image(img)).strip()
    return {
        "extracted_text": text,
        "page_count": 1,
        "used_ocr": True,
        "ingestion_type": "pdf_ocr",
        "quality_warning": detect_text_quality_warning(text),
    }


def extract_document_text(file_path: Path, ext: str, force_ocr: bool = False) -> Dict[str, object]:
    """Dispatch text extraction based on file extension."""
    if ext == ".pdf":
        return _extract_from_pdf(file_path, force_ocr=force_ocr)
    if ext == ".docx":
        return _extract_from_docx(file_path)
    if ext in IMAGE_EXTENSIONS:
        return _extract_from_image(file_path)
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail=f"ไม่รองรับไฟล์นามสกุล '{ext}'",
    )
