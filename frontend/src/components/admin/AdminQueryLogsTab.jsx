import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  Globe,
  GraduationCap,
  HelpCircle,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Search,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  deleteQueryLogApi,
  exportQueryLogsCsvApi,
  fetchQueryLogsApi,
  fetchQueryLogsSummaryApi,
  pruneQueryLogsApi,
} from "../../lib/api";

const THAI_SHORT_MONTHS = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
];

const PAGE_SIZE = 30;

function formatThaiDateTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.getDate();
  const mon = THAI_SHORT_MONTHS[d.getMonth()];
  const year = d.getFullYear() + 543;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${day} ${mon} ${year} ${hh}:${mm}`;
}

function formatShortDay(ymd) {
  if (!ymd) return "";
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${d} ${THAI_SHORT_MONTHS[m] || parts[1]}`;
}

function formatLatency(ms) {
  const n = Number(ms || 0);
  if (!n) return "-";
  if (n >= 1000) return `${(n / 1000).toFixed(1)} วิ`;
  return `${n} ms`;
}

export default function AdminQueryLogsTab({ token, user, onPromoteToTraining = null }) {
  const isSuperAdmin = user?.role === "super_admin";
  const canView =
    user?.role === "super_admin" ||
    (Array.isArray(user?.permissions) && user.permissions.includes("query_logs"));

  const [days, setDays] = useState(30);
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);

  // Table filters & pagination
  const [searchInput, setSearchInput] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [feedbackFilter, setFeedbackFilter] = useState("");
  const [offset, setOffset] = useState(0);

  const [logsData, setLogsData] = useState({ total: 0, items: [] });
  const [logsLoading, setLogsLoading] = useState(true);

  const [exporting, setExporting] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [notice, setNotice] = useState(null);

  // Detail modal
  const [selectedLog, setSelectedLog] = useState(null);
  const [copiedId, setCopiedId] = useState(null);

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQ(searchInput);
      setOffset(0);
    }, 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadSummary = useCallback(async () => {
    if (!canView) {
      setSummaryLoading(false);
      return;
    }
    setSummaryLoading(true);
    try {
      const data = await fetchQueryLogsSummaryApi(token, days);
      setSummary(data);
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setSummaryLoading(false);
    }
  }, [token, days, canView]);

  const loadLogs = useCallback(async () => {
    if (!canView) {
      setLogsLoading(false);
      return;
    }
    setLogsLoading(true);
    try {
      const data = await fetchQueryLogsApi(token, {
        days,
        q: searchQ,
        source: sourceFilter,
        status: statusFilter,
        feedback: feedbackFilter,
        limit: PAGE_SIZE,
        offset,
      });
      setLogsData(data);
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setLogsLoading(false);
    }
  }, [token, days, searchQ, sourceFilter, statusFilter, feedbackFilter, offset, canView]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const handleRefreshAll = () => {
    setNotice(null);
    loadSummary();
    loadLogs();
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setNotice(null);
    try {
      const { filename } = await exportQueryLogsCsvApi(token, {
        days,
        q: searchQ,
        source: sourceFilter,
        status: statusFilter,
        feedback: feedbackFilter,
      });
      setNotice({
        type: "success",
        text: `ส่งออกไฟล์รายงาน "${filename}" เรียบร้อยแล้ว (เปิดใน Microsoft Excel รองรับภาษาไทยทันที)`,
      });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteOne = async (row) => {
    if (!window.confirm(`ยืนยันการลบประวัติคำถาม "${row.question_text.slice(0, 80)}" ?`)) {
      return;
    }
    setNotice(null);
    try {
      await deleteQueryLogApi(token, row.id);
      if (selectedLog?.id === row.id) setSelectedLog(null);
      await Promise.all([loadSummary(), loadLogs()]);
      setNotice({ type: "success", text: "ลบรายการประวัติคำถามเรียบร้อยแล้ว" });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    }
  };

  const handlePruneOld = async () => {
    if (
      !window.confirm(
        "ยืนยันการล้างประวัติคำถามที่เก่ากว่า 90 วัน? (รายการในช่วง 90 วันล่าสุดจะยังคงอยู่ครบถ้วน)"
      )
    ) {
      return;
    }
    setPruning(true);
    setNotice(null);
    try {
      const res = await pruneQueryLogsApi(token, 90);
      setOffset(0);
      await Promise.all([loadSummary(), loadLogs()]);
      setNotice({ type: "success", text: res.message });
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setPruning(false);
    }
  };

  const handleCopyDetail = async (log) => {
    const text = [
      `วันที่: ${formatThaiDateTime(log.created_at)}`,
      `ช่องทาง: ${log.source_label}`,
      `คำถาม: ${log.question_text}`,
      "",
      `คำตอบน้อง OVEC:\n${log.answer_text || "-"}`,
      log.cited_documents?.length
        ? `\nเอกสารอ้างอิง: ${log.cited_documents.join(", ")}`
        : "",
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(log.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (!canView) {
    return (
      <div className="rounded-xl bg-white border border-stone-200 p-8 text-center text-sm text-stone-600">
        แท็บประวัติคำถามและสถิติการใช้งานสงวนสิทธิ์เฉพาะผู้ดูแลระบบสูงสุด (Super Admin) และผู้ดูแลคลังความรู้ (Knowledge Admin)
      </div>
    );
  }

  const kpis = summary?.kpis || {
    total_questions: 0,
    today_questions: 0,
    grounded_count: 0,
    ungrounded_count: 0,
    error_count: 0,
    grounded_rate_percent: 0,
    avg_latency_ms: 0,
  };
  const dailySeries = summary?.daily_series || [];
  const maxDailyTotal = Math.max(1, ...dailySeries.map((d) => d.total || 0));
  const topQuestions = summary?.top_questions || [];
  const topDocs = summary?.top_cited_documents || [];
  const bySource = summary?.by_source || [];
  const availableSources = summary?.available_sources || [];

  const totalPages = Math.max(1, Math.ceil((logsData.total || 0) / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <div className="space-y-5">
      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-xs sm:text-sm flex items-start gap-2.5 border ${
            notice.type === "error"
              ? "bg-rose-50 border-rose-200 text-rose-900"
              : "bg-emerald-50 border-emerald-200 text-emerald-900"
          }`}
        >
          {notice.type === "error" ? (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          )}
          <span className="flex-1">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current opacity-60 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header Action Bar */}
      <div className="rounded-xl bg-white border border-stone-200 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-stone-900 flex items-center gap-2">
            <MessageSquareText className="w-5 h-5 text-ovec-maroon" strokeWidth={1.75} />
            ประวัติคำถามจากผู้ใช้งาน &amp; สถิติการตอบคำถาม
          </h2>
          <p className="text-xs text-stone-500 mt-0.5">
            บันทึกทุกคำถามและคำตอบของน้อง OVEC อัตโนมัติจากหน้าแชตหลัก, น้อง OVEC มุมขวาล่าง และ Widget ระบบภายนอก
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-stone-200 bg-ovec-cream/60 p-0.5 text-xs">
            {[
              { val: 7, label: "7 วัน" },
              { val: 30, label: "30 วัน" },
              { val: 90, label: "90 วัน" },
              { val: 0, label: "ทั้งหมด" },
            ].map((opt) => (
              <button
                key={opt.val}
                type="button"
                onClick={() => {
                  setDays(opt.val);
                  setOffset(0);
                }}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  days === opt.val
                    ? "bg-ovec-maroon text-white"
                    : "text-stone-600 hover:text-ovec-maroon"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ovec-maroon hover:bg-ovec-dark disabled:bg-stone-300 text-white px-3 py-1.5 text-xs font-semibold transition-colors"
          >
            {exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-300" />
            ) : (
              <Download className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.75} />
            )}
            ส่งออก CSV (Excel)
          </button>

          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={summaryLoading || logsLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 text-stone-700 px-3 py-1.5 text-xs font-medium transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-ovec-maroon ${
                summaryLoading || logsLoading ? "animate-spin" : ""
              }`}
              strokeWidth={1.75}
            />
            รีเฟรช
          </button>

          {isSuperAdmin && (
            <button
              type="button"
              onClick={handlePruneOld}
              disabled={pruning}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-800 text-stone-600 px-3 py-1.5 text-xs font-medium transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
              ล้างข้อมูลเก่า &gt; 90 วัน
            </button>
          )}
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-ovec-maroon p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>คำถามทั้งหมด ({days > 0 ? `${days} วัน` : "สะสม"})</span>
            <MessageSquareText className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
          </div>
          <div className="mt-2 text-2xl font-bold text-stone-900 tabular-nums">
            {kpis.total_questions.toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-stone-500 tabular-nums">
            วันนี้:{" "}
            <strong className="font-semibold text-ovec-maroon">
              {kpis.today_questions.toLocaleString()} คำถาม
            </strong>
          </div>
        </div>

        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-emerald-600 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>ตอบได้พร้อมเอกสารอ้างอิง</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" strokeWidth={1.75} />
          </div>
          <div className="mt-2 flex items-baseline gap-2 tabular-nums">
            <span className="text-2xl font-bold text-stone-900">
              {kpis.grounded_count.toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md">
              {kpis.grounded_rate_percent}%
            </span>
          </div>
          <div className="mt-1 text-xs text-stone-500">
            ผ่านเกณฑ์ Strict Grounding
          </div>
        </div>

        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-amber-500 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>ยังไม่พบเอกสาร (Knowledge Gap)</span>
            <HelpCircle className="w-4 h-4 text-amber-600" strokeWidth={1.75} />
          </div>
          <div className="mt-2 flex items-baseline gap-2 tabular-nums">
            <span className="text-2xl font-bold text-stone-900">
              {kpis.ungrounded_count.toLocaleString()}
            </span>
            {kpis.error_count > 0 && (
              <span className="text-[11px] font-medium text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded-md">
                Error {kpis.error_count}
              </span>
            )}
          </div>
          <div className="mt-1 text-xs text-stone-500">
            บันทึกส่งต่อเข้าคลังเอกสารแล้ว
          </div>
        </div>

        <div className="rounded-xl bg-white border border-stone-200 border-t-[3px] border-t-stone-700 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>เวลาประมวลผลเฉลี่ย</span>
            <Clock className="w-4 h-4 text-stone-600" strokeWidth={1.75} />
          </div>
          <div className="mt-2 text-2xl font-bold text-stone-900 tabular-nums">
            {formatLatency(kpis.avg_latency_ms)}
          </div>
          <div className="mt-1 text-xs text-stone-500 flex items-center gap-2.5 tabular-nums">
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <ThumbsUp className="w-3 h-3" />
              {(kpis.feedback_up_count || 0).toLocaleString()}
            </span>
            <span className="inline-flex items-center gap-1 text-rose-700 font-medium">
              <ThumbsDown className="w-3 h-3" />
              {(kpis.feedback_down_count || 0).toLocaleString()}
            </span>
            {kpis.verified_qa_hits > 0 && (
              <span className="text-ovec-maroon">• Q&amp;A รับรอง {kpis.verified_qa_hits}</span>
            )}
          </div>
        </div>
      </div>

      {/* Daily Trend Bar Chart */}
      {dailySeries.length > 0 && (
        <div className="rounded-xl bg-white border border-stone-200 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-bold text-stone-900 flex items-center gap-1.5">
              <BarChart3 className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
              ปริมาณคำถามรายวัน (ย้อนหลัง {dailySeries.length} วัน)
            </h3>
            <div className="flex items-center gap-3 text-[11px] text-stone-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-ovec-maroon" />
                ตอบได้พร้อมอ้างอิง
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-400" />
                ไม่พบเอกสาร
              </span>
            </div>
          </div>

          <div className="h-32 flex items-end gap-1 sm:gap-1.5 pt-2">
            {dailySeries.map((day) => {
              const totalPct = day.total > 0 ? Math.max(8, Math.round((day.total / maxDailyTotal) * 100)) : 2;
              const groundedRatio = day.total > 0 ? (day.grounded / day.total) * 100 : 100;
              return (
                <div
                  key={day.date}
                  className="flex-1 h-full flex flex-col justify-end items-center group relative"
                  title={`${formatShortDay(day.date)}: ทั้งหมด ${day.total} คำถาม (ตอบได้ ${day.grounded} / ไม่พบเอกสาร ${day.ungrounded})`}
                >
                  <div
                    style={{ height: `${totalPct}%` }}
                    className={`w-full max-w-[26px] rounded-t-md overflow-hidden flex flex-col justify-end transition-all ${
                      day.total === 0 ? "bg-stone-100" : "bg-amber-400"
                    }`}
                  >
                    {day.grounded > 0 && (
                      <div
                        style={{ height: `${groundedRatio}%` }}
                        className="w-full bg-ovec-maroon"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10px] text-stone-400 tabular-nums">
            <span>{formatShortDay(dailySeries[0]?.date)}</span>
            <span>{formatShortDay(dailySeries[Math.floor(dailySeries.length / 2)]?.date)}</span>
            <span>{formatShortDay(dailySeries[dailySeries.length - 1]?.date)}</span>
          </div>
        </div>
      )}

      {/* 2-Column Insights: Top FAQ + Top Cited Docs & Channels */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Top FAQ */}
        <div className="xl:col-span-7 rounded-xl bg-white border border-stone-200 p-4 sm:p-5">
          <h3 className="text-sm font-bold text-stone-900 flex items-center gap-1.5 mb-3">
            <MessageSquareText className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
            คำถามที่ถูกถามบ่อยที่สุด (Top FAQ)
          </h3>

          {topQuestions.length === 0 ? (
            <p className="text-xs text-stone-500 py-6 text-center">
              ยังไม่มีประวัติคำถามในช่วงเวลานี้ — เมื่อมีผู้ใช้งานสอบถามผ่านหน้าแชตหรือ Widget ข้อมูลจะปรากฏที่นี่อัตโนมัติ
            </p>
          ) : (
            <div className="divide-y divide-stone-100">
              {topQuestions.map((item, idx) => {
                const isMostlyGrounded = item.grounded_count > 0;
                return (
                  <div
                    key={`${item.question_text}-${idx}`}
                    className="py-2.5 flex items-start justify-between gap-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="w-5 h-5 rounded-md bg-ovec-cream border border-stone-200 text-ovec-maroon text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-medium text-stone-800 break-words">
                          {item.question_text}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-stone-500">
                          <span>ล่าสุด: {formatThaiDateTime(item.last_asked_at)}</span>
                          <span
                            className={`px-1.5 py-0.2 rounded border ${
                              isMostlyGrounded
                                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                                : "bg-amber-50 border-amber-200 text-amber-900"
                            }`}
                          >
                            {isMostlyGrounded
                              ? `มีคำตอบอ้างอิง (${item.grounded_count}/${item.count})`
                              : "ยังไม่มีเอกสารตอบ"}
                          </span>
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-ovec-cream border border-stone-200 px-2.5 py-0.5 text-xs font-bold text-ovec-maroon tabular-nums">
                      {item.count} ครั้ง
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right column: Top Cited Docs + Channels */}
        <div className="xl:col-span-5 space-y-5">
          <div className="rounded-xl bg-white border border-stone-200 p-4 sm:p-5">
            <h3 className="text-sm font-bold text-stone-900 flex items-center gap-1.5 mb-3">
              <FileText className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
              เอกสารที่ถูกใช้อ้างอิงบ่อยที่สุด
            </h3>

            {topDocs.length === 0 ? (
              <p className="text-xs text-stone-500 py-4 text-center">ยังไม่มีข้อมูลการอ้างอิงเอกสาร</p>
            ) : (
              <div className="space-y-2">
                {topDocs.slice(0, 6).map((doc, idx) => (
                  <div
                    key={`${doc.title}-${idx}`}
                    className="flex items-center justify-between gap-2 text-xs rounded-lg bg-ovec-cream/60 border border-stone-200/80 px-3 py-2"
                  >
                    <span className="text-stone-800 font-medium truncate" title={doc.title}>
                      {idx + 1}. {doc.title}
                    </span>
                    <span className="shrink-0 font-bold text-ovec-maroon tabular-nums">
                      {doc.count} ครั้ง
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-white border border-stone-200 p-4 sm:p-5">
            <h3 className="text-sm font-bold text-stone-900 flex items-center gap-1.5 mb-3">
              <Globe className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
              สัดส่วนตามช่องทางการถาม
            </h3>

            {bySource.length === 0 ? (
              <p className="text-xs text-stone-500 py-4 text-center">ยังไม่มีข้อมูลช่องทาง</p>
            ) : (
              <div className="space-y-2.5">
                {bySource.map((src) => {
                  const pct =
                    kpis.total_questions > 0
                      ? Math.round((src.total / kpis.total_questions) * 100)
                      : 0;
                  return (
                    <div key={src.source} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-stone-800 truncate">{src.label}</span>
                        <span className="text-stone-600 tabular-nums shrink-0">
                          {src.total.toLocaleString()} ครั้ง ({pct}%) • ตอบได้ {src.grounded_rate_percent}%
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-stone-100 overflow-hidden">
                        <div
                          style={{ width: `${Math.max(4, pct)}%` }}
                          className="h-full bg-ovec-maroon rounded-full"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Full Searchable Question & Answer Log Table */}
      <div className="rounded-xl bg-white border border-stone-200 overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-stone-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-stone-900">
              รายการคำถามและคำตอบทั้งหมด ({(logsData.total || 0).toLocaleString()} รายการ)
            </h3>
            <span className="text-[11px] text-stone-500">
              คลิกปุ่ม &ldquo;ดูคำตอบ&rdquo; เพื่ออ่านคำตอบเต็มและเอกสารอ้างอิงของแต่ละคำถาม
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            <div className="md:col-span-4 relative">
              <Search
                className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2"
                strokeWidth={1.75}
              />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="ค้นหาคำถาม คำตอบ หรือเอกสารอ้างอิง..."
                className="w-full rounded-lg border border-stone-300 pl-9 pr-3 py-2 text-xs sm:text-sm focus:border-ovec-maroon focus:outline-none"
              />
            </div>

            <select
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setOffset(0);
              }}
              className="md:col-span-3 rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm bg-white focus:border-ovec-maroon focus:outline-none"
            >
              <option value="">ทุกช่องทาง</option>
              {availableSources.map((src) => (
                <option key={src.value} value={src.value}>
                  {src.label}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setOffset(0);
              }}
              className="md:col-span-3 rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm bg-white focus:border-ovec-maroon focus:outline-none"
            >
              <option value="">ทุกสถานะการตอบ</option>
              <option value="grounded">พบเอกสารอ้างอิง (ตอบได้)</option>
              <option value="ungrounded">ไม่พบเอกสาร (Knowledge Gap)</option>
              <option value="error">เกิดข้อผิดพลาดจาก AI API</option>
            </select>

            <select
              value={feedbackFilter}
              onChange={(e) => {
                setFeedbackFilter(e.target.value);
                setOffset(0);
              }}
              className="md:col-span-2 rounded-lg border border-stone-300 px-3 py-2 text-xs sm:text-sm bg-white focus:border-ovec-maroon focus:outline-none"
            >
              <option value="">ผลประเมินทั้งหมด</option>
              <option value="down">แจ้งต้องปรับปรุง</option>
              <option value="up">ตรงประเด็น</option>
              <option value="none">ยังไม่ประเมิน</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="bg-ovec-cream/70 border-b border-stone-200 text-[11px] font-semibold text-stone-600 uppercase tracking-wide">
                <th className="py-2.5 px-4 whitespace-nowrap">วัน-เวลา (พ.ศ.)</th>
                <th className="py-2.5 px-4">คำถามจากผู้ใช้งาน</th>
                <th className="py-2.5 px-4 whitespace-nowrap">ช่องทาง / หมวดหมู่</th>
                <th className="py-2.5 px-4 whitespace-nowrap">ผลการตอบ</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-right">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {logsLoading ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-stone-500">
                    <Loader2 className="w-5 h-5 animate-spin inline mr-2 text-ovec-maroon" />
                    กำลังโหลดประวัติคำถาม...
                  </td>
                </tr>
              ) : (logsData.items || []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-stone-500 text-xs">
                    ไม่พบรายการคำถามตามเงื่อนไขที่เลือก
                  </td>
                </tr>
              ) : (
                logsData.items.map((row) => (
                  <tr
                    key={row.id}
                    className="hover:bg-ovec-cream/40 transition-colors align-top"
                  >
                    <td className="py-3 px-4 whitespace-nowrap text-xs text-stone-600 tabular-nums">
                      <div>{formatThaiDateTime(row.created_at)}</div>
                      <div className="text-[11px] text-stone-400 mt-0.5">
                        {formatLatency(row.latency_ms)}
                        {row.client_ip_masked ? ` • ${row.client_ip_masked}` : ""}
                      </div>
                    </td>

                    <td className="py-3 px-4 max-w-md">
                      <p className="font-medium text-stone-900 line-clamp-2 break-words">
                        {row.question_text}
                      </p>
                      {row.cited_documents?.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {row.cited_documents.slice(0, 2).map((docTitle, i) => (
                            <span
                              key={`${row.id}-doc-${i}`}
                              className="inline-flex items-center gap-1 rounded bg-stone-100 border border-stone-200 px-1.5 py-0.5 text-[10px] text-stone-700 max-w-[220px] truncate"
                              title={docTitle}
                            >
                              <FileText className="w-2.5 h-2.5 text-ovec-maroon shrink-0" />
                              <span className="truncate">{docTitle}</span>
                            </span>
                          ))}
                          {row.cited_documents.length > 2 && (
                            <span className="text-[10px] text-stone-500 px-1">
                              +{row.cited_documents.length - 2} ฉบับ
                            </span>
                          )}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap text-xs">
                      <div className="font-medium text-stone-800">{row.source_label}</div>
                      <div className="text-[11px] text-stone-500 mt-0.5 max-w-[180px] truncate">
                        {row.category_name}
                      </div>
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap space-y-1">
                      <div>
                        {row.had_error ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 text-rose-800 px-2 py-0.5 text-[11px] font-medium">
                            <XCircle className="w-3 h-3" />
                            เกิดข้อผิดพลาด
                          </span>
                        ) : row.grounded ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 px-2 py-0.5 text-[11px] font-medium tabular-nums">
                            <CheckCircle2 className="w-3 h-3" />
                            พบเอกสาร ({Math.round((row.top_score || 0) * 100)}%)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 text-amber-900 px-2 py-0.5 text-[11px] font-medium">
                            <AlertTriangle className="w-3 h-3" />
                            ไม่พบเอกสาร
                          </span>
                        )}
                      </div>
                      {row.feedback_rating === "up" && (
                        <div>
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 px-1.5 py-0.5 text-[10px] font-medium">
                            <ThumbsUp className="w-2.5 h-2.5" />
                            ผู้ใช้ให้ตรงประเด็น
                          </span>
                        </div>
                      )}
                      {row.feedback_rating === "down" && (
                        <div>
                          <span
                            className="inline-flex items-center gap-1 rounded-md bg-rose-50 border border-rose-200 text-rose-800 px-1.5 py-0.5 text-[10px] font-medium max-w-[170px] truncate"
                            title={row.feedback_note || "ผู้ใช้แจ้งต้องปรับปรุง"}
                          >
                            <ThumbsDown className="w-2.5 h-2.5 shrink-0" />
                            <span className="truncate">
                              {row.feedback_note || "แจ้งต้องปรับปรุง"}
                            </span>
                          </span>
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4 whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedLog(row)}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white hover:border-ovec-maroon hover:text-ovec-maroon px-2.5 py-1 text-xs font-medium text-stone-700 transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5" strokeWidth={1.75} />
                          ดูคำตอบ
                        </button>
                        {onPromoteToTraining && (
                          <button
                            type="button"
                            onClick={() => onPromoteToTraining(row)}
                            title="นำคำถามนี้ไปปรับปรุง/รับรองเป็นคำตอบมาตรฐานสอนน้อง OVEC"
                            className="inline-flex items-center gap-1 rounded-lg bg-ovec-maroon hover:bg-ovec-dark text-white px-2.5 py-1 text-xs font-medium transition-colors"
                          >
                            <GraduationCap className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.75} />
                            สอนน้อง
                          </button>
                        )}
                        {isSuperAdmin && (
                          <button
                            type="button"
                            onClick={() => handleDeleteOne(row)}
                            title="ลบรายการนี้"
                            className="inline-flex items-center justify-center rounded-lg border border-stone-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 p-1.5 text-stone-400 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {(logsData.total || 0) > PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-stone-200 bg-ovec-cream/40 flex items-center justify-between text-xs text-stone-600">
            <span className="tabular-nums">
              หน้า {currentPage} จาก {totalPages} (ทั้งหมด {logsData.total.toLocaleString()} รายการ)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 disabled:opacity-40 px-2.5 py-1 font-medium"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                ก่อนหน้า
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= logsData.total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 disabled:opacity-40 px-2.5 py-1 font-medium"
              >
                ถัดไป
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Q&A Detail Modal */}
      {selectedLog && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setSelectedLog(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] rounded-2xl bg-white border border-stone-200 shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-ovec-maroon text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold flex items-center gap-2">
                  <MessageSquareText className="w-4 h-4 text-amber-300 shrink-0" />
                  รายละเอียดคำถามและคำตอบ (#{selectedLog.id})
                </div>
                <div className="text-[11px] text-rose-100 mt-0.5 tabular-nums">
                  {formatThaiDateTime(selectedLog.created_at)} • {selectedLog.source_label}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="rounded-lg p-1 text-rose-100 hover:bg-white/10 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* Metadata pills */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-md bg-ovec-cream border border-stone-200 px-2 py-0.5 text-stone-700">
                  หมวดหมู่: <strong>{selectedLog.category_name}</strong>
                </span>
                <span className="rounded-md bg-stone-50 border border-stone-200 px-2 py-0.5 text-stone-700 tabular-nums">
                  คะแนนความตรง: <strong>{Math.round((selectedLog.top_score || 0) * 100)}%</strong>
                </span>
                <span className="rounded-md bg-stone-50 border border-stone-200 px-2 py-0.5 text-stone-700 tabular-nums">
                  เวลาตอบ: <strong>{formatLatency(selectedLog.latency_ms)}</strong>
                </span>
                {selectedLog.client_ip_masked && (
                  <span className="rounded-md bg-stone-50 border border-stone-200 px-2 py-0.5 text-stone-600 tabular-nums">
                    IP: {selectedLog.client_ip_masked}
                  </span>
                )}
                {selectedLog.source_origin && (
                  <span className="rounded-md bg-stone-50 border border-stone-200 px-2 py-0.5 text-stone-600 max-w-full truncate">
                    ที่มา: {selectedLog.source_origin}
                  </span>
                )}
              </div>

              {/* User Feedback Summary inside Modal */}
              {selectedLog.feedback_rating && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                    selectedLog.feedback_rating === "up"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                      : "bg-rose-50 border-rose-200 text-rose-900"
                  }`}
                >
                  {selectedLog.feedback_rating === "up" ? (
                    <ThumbsUp className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <ThumbsDown className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="font-semibold">
                      {selectedLog.feedback_rating === "up"
                        ? "ผู้ใช้งานประเมินว่าคำตอบนี้ตรงประเด็น"
                        : "ผู้ใช้งานแจ้งว่าคำตอบนี้ควรปรับปรุง"}
                    </div>
                    {selectedLog.feedback_note && (
                      <div className="mt-0.5">ข้อเสนอแนะ: {selectedLog.feedback_note}</div>
                    )}
                  </div>
                </div>
              )}

              {/* Question */}
              <div className="rounded-xl bg-ovec-cream/80 border border-stone-200 p-3.5">
                <div className="text-[11px] font-bold text-ovec-maroon mb-1">
                  คำถามจากผู้ใช้งาน
                </div>
                <p className="text-sm font-medium text-stone-900 whitespace-pre-wrap leading-relaxed">
                  {selectedLog.question_text}
                </p>
              </div>

              {/* Answer */}
              <div className="rounded-xl bg-white border border-stone-200 p-3.5">
                <div className="text-[11px] font-bold text-stone-600 mb-1.5">
                  คำตอบจากน้อง OVEC
                </div>
                {selectedLog.answer_text ? (
                  <p className="text-sm text-stone-800 whitespace-pre-wrap leading-relaxed">
                    {selectedLog.answer_text}
                  </p>
                ) : (
                  <p className="text-xs text-stone-400 italic">ไม่มีข้อความคำตอบ</p>
                )}
                {selectedLog.had_error && selectedLog.error_message && (
                  <div className="mt-2.5 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                    ข้อผิดพลาดจาก API: {selectedLog.error_message}
                  </div>
                )}
              </div>

              {/* Cited documents */}
              {selectedLog.cited_documents?.length > 0 && (
                <div>
                  <div className="text-xs font-bold text-stone-700 mb-1.5">
                    เอกสารที่อ้างอิง ({selectedLog.cited_documents.length} ฉบับ)
                  </div>
                  <div className="space-y-1.5">
                    {selectedLog.cited_documents.map((docTitle, i) => (
                      <div
                        key={`modal-doc-${i}`}
                        className="flex items-center gap-2 rounded-lg bg-amber-50/70 border border-amber-200 px-3 py-2 text-xs text-stone-800"
                      >
                        <FileText className="w-3.5 h-3.5 text-ovec-maroon shrink-0" />
                        <span>{docTitle}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-stone-200 bg-stone-50 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleCopyDetail(selectedLog)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-100 px-3 py-1.5 text-xs font-semibold text-stone-700 transition-colors"
              >
                {copiedId === selectedLog.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    คัดลอกแล้ว
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-ovec-maroon" />
                    คัดลอกคำถาม-คำตอบ
                  </>
                )}
              </button>

              <div className="flex items-center gap-2">
                {onPromoteToTraining && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedLog;
                      setSelectedLog(null);
                      onPromoteToTraining(target);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white px-3.5 py-1.5 text-xs font-semibold transition-colors"
                  >
                    <GraduationCap className="w-3.5 h-3.5" />
                    นำไปสอน/รับรองคำตอบ
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedLog(null)}
                  className="rounded-lg bg-ovec-maroon hover:bg-ovec-dark text-white px-4 py-1.5 text-xs font-semibold transition-colors"
                >
                  ปิดหน้าต่าง
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
