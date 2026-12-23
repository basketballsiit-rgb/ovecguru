import { useState } from "react";
import { BadgeCheck, Check, Copy, SendHorizontal, ThumbsDown, ThumbsUp } from "lucide-react";
import { submitAnswerFeedbackApi } from "../lib/api";

const QUICK_REASONS = [
  "ข้อมูลไม่ครบถ้วน",
  "คำตอบยังไม่ตรงคำถาม",
  "อยากให้มีเอกสารอ้างอิงเพิ่ม",
];

export default function AnswerFeedbackBar({
  queryLogId,
  answerText = "",
  compact = false,
  verifiedMatched = false,
  verifiedReference = "",
}) {
  const [rating, setRating] = useState(null); // 'up' | 'down' | null
  const [saving, setSaving] = useState(false);
  const [showNoteBox, setShowNoteBox] = useState(false);
  const [note, setNote] = useState("");
  const [noteSent, setNoteSent] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const clean = (answerText || "").trim();
    if (!clean) return;
    try {
      await navigator.clipboard.writeText(clean);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRate = async (nextRating) => {
    if (!queryLogId || saving) return;
    setSaving(true);
    setRating(nextRating);
    setNoteSent(false);
    setShowNoteBox(nextRating === "down");
    try {
      await submitAnswerFeedbackApi({
        queryLogId,
        rating: nextRating,
        note: nextRating === "down" ? note : null,
      });
    } catch {
      // keep optimistic UI quiet
    } finally {
      setSaving(false);
    }
  };

  const handleSendNote = async (overrideNote = null) => {
    if (!queryLogId || saving) return;
    const finalNote = (overrideNote !== null ? overrideNote : note).trim();
    if (!finalNote) return;
    setNote(finalNote);
    setSaving(true);
    try {
      await submitAnswerFeedbackApi({
        queryLogId,
        rating: "down",
        note: finalNote,
      });
      setNoteSent(true);
      setShowNoteBox(false);
    } catch {
      // ignore
    } finally {
      setSaving(false);
    }
  };

  if (!queryLogId && !verifiedMatched && !answerText?.trim()) return null;

  return (
    <div
      className={`${
        compact ? "mt-2 pt-2" : "mt-3 pt-2.5"
      } border-t border-stone-100 space-y-2`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Verified Expert Q&A Trust Pill */}
        {verifiedMatched ? (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-medium text-emerald-800"
            title={verifiedReference || "คำตอบนี้ผ่านการรับรองโดยผู้เชี่ยวชาญ สอศ."}
          >
            <BadgeCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" strokeWidth={1.75} />
            <span>คำตอบรับรองโดยผู้เชี่ยวชาญ สอศ.</span>
          </span>
        ) : (
          <span className="text-[11px] text-stone-400">
            {queryLogId ? "คำตอบนี้ช่วยคุณได้ไหมครับ?" : ""}
          </span>
        )}

        {/* Copy + Thumbs Up / Down Controls */}
        <div className="flex items-center gap-1.5">
          {answerText?.trim() && (
            <button
              type="button"
              onClick={handleCopy}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                copied
                  ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                  : "bg-white border-stone-200 text-stone-600 hover:border-ovec-maroon/40 hover:text-ovec-maroon"
              }`}
              title="คัดลอกคำตอบนี้"
            >
              {copied ? (
                <Check className="w-3 h-3" strokeWidth={1.75} />
              ) : (
                <Copy className="w-3 h-3" strokeWidth={1.75} />
              )}
              <span>{copied ? "คัดลอกแล้ว" : compact ? "" : "คัดลอก"}</span>
            </button>
          )}

          {queryLogId && (
            <>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleRate("up")}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                  rating === "up"
                    ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                    : "bg-white border-stone-200 text-stone-600 hover:border-emerald-300 hover:text-emerald-700"
                }`}
                title="คำตอบนี้ตรงประเด็นและเป็นประโยชน์"
              >
                <ThumbsUp className="w-3 h-3" strokeWidth={1.75} />
                <span>{compact ? "" : "ตรงประเด็น"}</span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => handleRate("down")}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                  rating === "down"
                    ? "bg-rose-50 border-rose-300 text-rose-800"
                    : "bg-white border-stone-200 text-stone-600 hover:border-rose-300 hover:text-rose-700"
                }`}
                title="แจ้งผู้ดูแลเพื่อปรับปรุงคำตอบของน้อง OVEC"
              >
                <ThumbsDown className="w-3 h-3" strokeWidth={1.75} />
                <span>{compact ? "" : "ต้องปรับปรุง"}</span>
              </button>

              {rating === "up" && (
                <span className="inline-flex items-center gap-0.5 text-[11px] text-emerald-700">
                  <Check className="w-3 h-3" />
                  ขอบคุณครับ
                </span>
              )}
              {rating === "down" && noteSent && (
                <span className="inline-flex items-center gap-0.5 text-[11px] text-ovec-maroon">
                  <Check className="w-3 h-3" />
                  ส่งแจ้งผู้ดูแลแล้วครับ
                </span>
              )}
            </>
          )}
        </div>
      </div>

      {/* Optional compact reason panel when user clicks Thumbs Down */}
      {showNoteBox && (
        <div className="rounded-xl bg-ovec-cream/80 border border-stone-200 p-2.5 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {QUICK_REASONS.map((reason) => (
              <button
                key={reason}
                type="button"
                onClick={() => handleSendNote(reason)}
                className="rounded-full bg-white border border-stone-200 hover:border-ovec-maroon hover:text-ovec-maroon px-2.5 py-0.5 text-[11px] text-stone-700 transition-colors"
              >
                {reason}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSendNote();
                }
              }}
              placeholder="บอกสั้น ๆ เพื่อช่วยสอนน้อง OVEC (ไม่บังคับ)..."
              className="flex-1 min-w-0 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] text-stone-800 focus:border-ovec-maroon focus:outline-none"
            />
            <button
              type="button"
              disabled={saving || !note.trim()}
              onClick={() => handleSendNote()}
              className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-ovec-maroon hover:bg-ovec-dark disabled:bg-stone-300 text-white px-2.5 py-1 text-[11px] font-medium transition-colors"
            >
              <SendHorizontal className="w-3 h-3" />
              ส่ง
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
