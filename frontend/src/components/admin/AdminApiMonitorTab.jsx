import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  ExternalLink,
  Gauge,
  Loader2,
  PlugZap,
  RefreshCw,
  Save,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  fetchApiMonitorSummaryApi,
  pruneApiUsageLogsApi,
  runLiveApiCheckApi,
  updateApiMonitorSettingsApi,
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

function formatThaiDateTime(iso) {
  if (!iso) return "ยังไม่มีข้อมูล";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.getDate();
  const mon = THAI_SHORT_MONTHS[d.getMonth()];
  const year = d.getFullYear() + 543;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${day} ${mon} ${year} ${hh}:${mm}:${ss}`;
}

function formatShortDay(ymd) {
  if (!ymd) return "";
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${d} ${THAI_SHORT_MONTHS[m] || parts[1]}`;
}

function statusMeta(status) {
  if (status === "healthy") {
    return {
      borderTop: "border-t-emerald-600",
      dot: "bg-emerald-600",
      badge: "bg-emerald-50 border-emerald-200 text-emerald-800",
      label: "ปกติ",
    };
  }
  if (status === "degraded") {
    return {
      borderTop: "border-t-amber-500",
      dot: "bg-amber-500",
      badge: "bg-amber-50 border-amber-200 text-amber-900",
      label: "เฝ้าระวัง / ชนลิมิต",
    };
  }
  if (status === "error") {
    return {
      borderTop: "border-t-rose-600",
      dot: "bg-rose-600",
      badge: "bg-rose-50 border-rose-200 text-rose-800",
      label: "มีปัญหา / ใช้งานไม่ได้",
    };
  }
  if (status === "unconfigured") {
    return {
      borderTop: "border-t-stone-400",
      dot: "bg-stone-400",
      badge: "bg-stone-100 border-stone-200 text-stone-700",
      label: "ยังไม่ตั้งค่า Key",
    };
  }
  return {
    borderTop: "border-t-stone-300",
    dot: "bg-stone-400",
    badge: "bg-stone-50 border-stone-200 text-stone-600",
    label: "รอการเรียกใช้งาน",
  };
}

export default function AdminApiMonitorTab({ token, user }) {
  const isSuperAdmin = user?.role === "super_admin";
  const canView =
    user?.role === "super_admin" ||
    (Array.isArray(user?.permissions) && user.permissions.includes("api_monitor"));

  const [days, setDays] = useState(7);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState(null);

  // Live probe state
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState(null);

  // Soft quota settings
  const [dailyLimit, setDailyLimit] = useState(1500);
  const [warnPct, setWarnPct] = useState(80);
  const [savingSettings, setSavingSettings] = useState(false);

  // Logs tab switcher
  const [logView, setLogView] = useState("errors"); // 'errors' | 'recent'
  const [pruning, setPruning] = useState(false);

  const loadSummary = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await fetchApiMonitorSummaryApi(token, days);
      setSummary(data);
      if (data?.settings) {
        setDailyLimit(data.settings.daily_request_limit ?? 1500);
        setWarnPct(data.settings.warn_threshold_percent ?? 80);
      }
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setLoading(false);
    }
  }, [token, days, canView]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const handleLiveCheck = async () => {
    setProbing(true);
    setNotice(null);
    setProbeResult(null);
    try {
      const res = await runLiveApiCheckApi(token);
      setProbeResult(res);
      await loadSummary();
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setProbing(false);
    }
  };

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setSavingSettings(true);
    setNotice(null);
    try {
      await updateApiMonitorSettingsApi(token, {
        daily_request_limit: Number(dailyLimit) || 1500,
        warn_threshold_percent: Number(warnPct) || 80,
      });
      setNotice({
        type: "success",
        text: "บันทึกเพดานแจ้งเตือนโควตา API รายวันเรียบร้อยแล้ว",
      });
      await loadSummary();
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setSavingSettings(false);
    }
  };

  const handlePruneLogs = async () => {
    if (!window.confirm("ยืนยันการลบประวัติการใช้งาน API ที่เก่ากว่า 30 วัน?")) return;
    setPruning(true);
    setNotice(null);
    try {
      const res = await pruneApiUsageLogsApi(token, 30);
      setNotice({
        type: "success",
        text: `ล้างประวัติเก่ากว่า 30 วันเรียบร้อยแล้ว (ลบ ${res.deleted_rows} รายการ)`,
      });
      await loadSummary();
    } catch (err) {
      setNotice({ type: "error", text: err.message });
    } finally {
      setPruning(false);
    }
  };

  if (!canView) {
    return (
      <div className="rounded-2xl bg-amber-50 border border-amber-200 p-6 text-sm text-amber-950 flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" strokeWidth={1.75} />
        <div>
          <div className="font-semibold">จำกัดสิทธิ์เฉพาะ Super Admin และ Knowledge Admin</div>
          <p className="text-xs sm:text-sm mt-1">
            สิทธิ์ของคุณไม่สามารถเข้าดูรายงานสถานะและปริมาณการใช้ Cloud AI API ได้
          </p>
        </div>
      </div>
    );
  }

  const overallMeta = statusMeta(summary?.overall_status);
  const chatMeta = statusMeta(summary?.chat_health?.status);
  const embedMeta = statusMeta(summary?.embedding_health?.status);
  const quotaPct = summary?.quota_percent ?? 0;
  const clampedBar = Math.min(100, Math.max(0, quotaPct));
  const barColor =
    quotaPct >= 100
      ? "bg-rose-600"
      : quotaPct >= (summary?.settings?.warn_threshold_percent ?? 80)
      ? "bg-amber-500"
      : "bg-emerald-600";

  const dailySeries = summary?.daily_series || [];
  const maxDailyCalls = Math.max(1, ...dailySeries.map((d) => d.calls));

  return (
    <div className="space-y-5">
      {notice && (
        <div
          className={`rounded-xl px-4 py-3 text-xs sm:text-sm flex items-center gap-2 border ${
            notice.type === "error"
              ? "bg-rose-50 border-rose-200 text-rose-900"
              : "bg-emerald-50 border-emerald-200 text-emerald-900"
          }`}
        >
          {notice.type === "error" ? (
            <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* 1. Top Live Status Verdict Banner */}
      <div
        className={`rounded-2xl bg-white border border-stone-200 border-t-[3px] ${overallMeta.borderTop} p-5 shadow-card space-y-4`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-semibold ${overallMeta.badge}`}
              >
                <span className={`w-2 h-2 rounded-full ${overallMeta.dot}`} />
                {overallMeta.label}
              </span>
              <span className="text-xs text-stone-500">
                {summary?.provider?.name || "Cloud AI API"}
                {summary?.config?.api_key_masked ? ` · Key: ${summary.config.api_key_masked}` : ""}
              </span>
            </div>
            <h3 className="text-base sm:text-lg font-semibold text-stone-900">
              {loading && !summary ? "กำลังตรวจสอบสถานะ API..." : summary?.status_label}
            </h3>
            <p className="text-xs sm:text-sm text-stone-600 leading-relaxed">
              {summary?.status_reason}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={probing}
              onClick={handleLiveCheck}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ovec-maroon hover:bg-ovec-dark disabled:bg-stone-300 text-white px-3.5 py-2 text-xs font-semibold transition-colors"
            >
              {probing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <PlugZap className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.75} />
              )}
              {probing ? "กำลังทดสอบ..." : "ทดสอบ Chat + Embedding ทันที"}
            </button>

            <button
              type="button"
              onClick={loadSummary}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 px-3 py-2 text-xs font-medium text-stone-700 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} strokeWidth={1.75} />
              รีเฟรช
            </button>

            {summary?.provider?.usage_url && (
              <a
                href={summary.provider.usage_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/80 bg-amber-50 hover:bg-amber-100/70 px-3 py-2 text-xs font-medium text-amber-950 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5 text-amber-700" strokeWidth={1.75} />
                ดูยอดโควตาจริงที่ผู้ให้บริการ
              </a>
            )}
          </div>
        </div>

        {/* Live Probe Immediate Result Box */}
        {probeResult && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-stone-100">
            {[
              { title: "Embedding API (สร้างเวกเตอร์)", data: probeResult.embedding },
              { title: "Chat LLM API (ตอบคำถาม)", data: probeResult.chat },
            ].map((item) => (
              <div
                key={item.title}
                className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2.5 ${
                  item.data.ok
                    ? "bg-emerald-50/70 border-emerald-200 text-emerald-950"
                    : "bg-rose-50/80 border-rose-200 text-rose-950"
                }`}
              >
                {item.data.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" strokeWidth={1.75} />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" strokeWidth={1.75} />
                )}
                <div className="min-w-0">
                  <div className="font-semibold flex items-center gap-2 tabular-nums">
                    <span>{item.title}</span>
                    <span className="text-[11px] font-normal opacity-80">
                      ({item.data.latency_ms} ms)
                    </span>
                  </div>
                  <div className="mt-0.5 break-words">{item.data.message}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Per-Channel Status Cards (Chat LLM vs Embedding) */}
        {summary && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-stone-100">
            {[
              {
                label: "ช่องทางตอบคำถาม (Chat LLM)",
                model: summary.config.chat_model,
                health: summary.chat_health,
                meta: chatMeta,
              },
              {
                label: "ช่องทางแปลงเวกเตอร์ (Embedding)",
                model: summary.config.embedding_model,
                health: summary.embedding_health,
                meta: embedMeta,
              },
            ].map((ch) => (
              <div
                key={ch.label}
                className="rounded-xl border border-stone-200 bg-ovec-paper/70 p-3.5 flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-semibold text-stone-800">{ch.label}</div>
                  <div className="text-[11px] font-mono text-stone-500 truncate">{ch.model}</div>
                  <div className="text-[11px] text-stone-500 tabular-nums">
                    เรียกล่าสุด: {formatThaiDateTime(ch.health.last_call_at)}
                    {ch.health.last_status_code ? ` (HTTP ${ch.health.last_status_code})` : ""}
                  </div>
                  {ch.health.last_error && (
                    <div className="text-[11px] text-rose-700 line-clamp-2">
                      {ch.health.last_error}
                    </div>
                  )}
                </div>

                <div className="text-right shrink-0 space-y-1 tabular-nums">
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${ch.meta.badge}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${ch.meta.dot}`} />
                    {ch.meta.label}
                  </span>
                  {ch.health.avg_latency_ms > 0 && (
                    <div className="text-[11px] text-stone-500">
                      เฉลี่ย {ch.health.avg_latency_ms} ms
                    </div>
                  )}
                  {ch.health.recent_429_1h > 0 && (
                    <div className="text-[11px] font-medium text-amber-800">
                      429 ใน 1 ชม.: {ch.health.recent_429_1h} ครั้ง
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. Soft Daily Quota Bar + Settings */}
      {summary && (
        <div className="rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm sm:text-base font-semibold text-stone-900 flex items-center gap-2">
              <Gauge className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
              ปริมาณการเรียกใช้ API วันนี้เทียบกับเพดานโควตาที่ตั้งไว้
            </h4>
            <span className="text-xs font-semibold text-stone-800 tabular-nums">
              {summary.today.total_calls.toLocaleString()} /{" "}
              {summary.settings.daily_request_limit.toLocaleString()} ครั้ง ({quotaPct}%)
            </span>
          </div>

          <div className="w-full h-3 rounded-full bg-stone-100 border border-stone-200 overflow-hidden">
            <div
              className={`h-full ${barColor} transition-all duration-300`}
              style={{ width: `${clampedBar}%` }}
            />
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs text-stone-500">
            <p className="leading-relaxed">
              ตัวเลขนี้คำนวณจากการบันทึกจริงของระบบ OVEC GUIDE (เช่น แพ็กเกจ Gemini Free Tier ปกติอยู่ที่ ~1,500 ครั้ง/วัน)
              สามารถตั้งเพดานให้ตรงกับแพ็กเกจที่ใช้งานจริงเพื่อแจ้งเตือนล่วงหน้าได้
            </p>

            {isSuperAdmin && (
              <form onSubmit={handleSaveSettings} className="flex flex-wrap items-center gap-2 shrink-0">
                <label className="inline-flex items-center gap-1.5 text-stone-700">
                  <span>เพดาน/วัน:</span>
                  <input
                    type="number"
                    min={10}
                    max={1000000}
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(e.target.value)}
                    className="w-24 rounded-lg border border-stone-300 px-2.5 py-1 text-xs tabular-nums focus:border-ovec-maroon focus:outline-none"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-stone-700">
                  <span>เตือนที่ (%):</span>
                  <input
                    type="number"
                    min={50}
                    max={99}
                    value={warnPct}
                    onChange={(e) => setWarnPct(e.target.value)}
                    className="w-16 rounded-lg border border-stone-300 px-2 py-1 text-xs tabular-nums focus:border-ovec-maroon focus:outline-none"
                  />
                </label>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center gap-1 rounded-lg bg-ovec-maroon hover:bg-ovec-dark text-white px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.75} />
                  บันทึก
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* 3. Period Selector + 4 KPI Cards */}
      {summary && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm sm:text-base font-semibold text-stone-900 flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
              สรุปสถิติการใช้งานย้อนหลัง
            </h4>
            <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-xs">
              {[
                { val: 1, label: "วันนี้" },
                { val: 7, label: "7 วัน" },
                { val: 30, label: "30 วัน" },
              ].map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() => setDays(opt.val)}
                  className={`rounded-md px-3 py-1 font-medium transition-colors ${
                    days === opt.val
                      ? "bg-ovec-maroon text-white"
                      : "text-stone-600 hover:text-ovec-maroon"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-2xl bg-white border border-stone-200 p-4 shadow-card">
              <div className="text-xs text-stone-500">เรียกใช้งานทั้งหมด ({days === 1 ? "วันนี้" : `${days} วัน`})</div>
              <div className="mt-1.5 text-2xl font-semibold text-stone-900 tabular-nums">
                {summary.period.total_calls.toLocaleString()}
              </div>
              <div className="text-[11px] text-stone-500 mt-1 tabular-nums">
                วันนี้ {summary.today.total_calls.toLocaleString()} ครั้ง
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-stone-200 p-4 shadow-card">
              <div className="text-xs text-stone-500">อัตราความสำเร็จ (Success Rate)</div>
              <div
                className={`mt-1.5 text-2xl font-semibold tabular-nums ${
                  summary.period.success_rate_percent >= 95
                    ? "text-emerald-700"
                    : summary.period.success_rate_percent >= 80
                    ? "text-amber-700"
                    : "text-rose-700"
                }`}
              >
                {summary.period.success_rate_percent}%
              </div>
              <div className="text-[11px] text-stone-500 mt-1 tabular-nums">
                เฉลี่ย {summary.period.avg_latency_ms.toLocaleString()} ms / ครั้ง
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-stone-200 p-4 shadow-card">
              <div className="text-xs text-stone-500">ปริมาณ Token รวม</div>
              <div className="mt-1.5 text-2xl font-semibold text-stone-900 tabular-nums">
                {summary.period.total_tokens.toLocaleString()}
              </div>
              <div className="text-[11px] text-stone-500 mt-1 tabular-nums">
                เข้า {summary.period.prompt_tokens.toLocaleString()} · ออก{" "}
                {summary.period.completion_tokens.toLocaleString()}
              </div>
            </div>

            <div className="rounded-2xl bg-white border border-stone-200 p-4 shadow-card">
              <div className="text-xs text-stone-500">ติดขีดจำกัด (429) / Error</div>
              <div
                className={`mt-1.5 text-2xl font-semibold tabular-nums ${
                  summary.period.error_calls > 0 ? "text-rose-700" : "text-stone-900"
                }`}
              >
                {summary.period.rate_limit_429.toLocaleString()}{" "}
                <span className="text-sm font-normal text-stone-400">
                  / {summary.period.error_calls.toLocaleString()}
                </span>
              </div>
              <div className="text-[11px] text-stone-500 mt-1 tabular-nums">
                คีย์ผิด/401-403: {summary.period.auth_errors.toLocaleString()} ครั้ง
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4. Daily Activity Chart + Operation / Source Breakdown */}
      {summary && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Daily Bar Chart */}
          <div className="xl:col-span-5 rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-stone-900 flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-ovec-maroon" strokeWidth={1.75} />
                ปริมาณการใช้งานรายวัน
              </h4>
              <div className="flex items-center gap-3 text-[11px] text-stone-500">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-ovec-maroon" /> สำเร็จ
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> Error/429
                </span>
              </div>
            </div>

            <div className="h-44 flex items-end gap-1.5 pt-4 border-b border-stone-200 pb-2 overflow-x-auto">
              {dailySeries.map((day) => {
                const okCalls = Math.max(0, day.calls - day.errors);
                const okPct = Math.round((okCalls / maxDailyCalls) * 100);
                const errPct = Math.round((day.errors / maxDailyCalls) * 100);
                return (
                  <div
                    key={day.date}
                    title={`${formatShortDay(day.date)}: ทั้งหมด ${day.calls} ครั้ง (สำเร็จ ${okCalls}, Error ${day.errors}, ${day.tokens.toLocaleString()} tokens)`}
                    className="flex-1 min-w-[26px] h-full flex flex-col justify-end items-center gap-1 group"
                  >
                    <span className="text-[10px] text-stone-500 tabular-nums opacity-80">
                      {day.calls > 0 ? day.calls : ""}
                    </span>
                    <div className="w-full max-w-[30px] flex-1 flex flex-col justify-end gap-0.5">
                      {day.errors > 0 && (
                        <div
                          className="w-full bg-amber-500 rounded-t-sm min-h-[3px]"
                          style={{ height: `${errPct}%` }}
                        />
                      )}
                      {okCalls > 0 && (
                        <div
                          className="w-full bg-ovec-maroon group-hover:bg-ovec-dark rounded-t-sm min-h-[3px] transition-colors"
                          style={{ height: `${okPct}%` }}
                        />
                      )}
                      {day.calls === 0 && (
                        <div className="w-full h-[2px] bg-stone-200 rounded-full" />
                      )}
                    </div>
                    <span className="text-[10px] text-stone-500 whitespace-nowrap tabular-nums">
                      {formatShortDay(day.date)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Breakdown by Operation & Source (including each External Widget) */}
          <div className="xl:col-span-7 grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-3">
              <h4 className="text-sm font-semibold text-stone-900">
                แยกตามประเภทการทำงาน
              </h4>
              {summary.by_operation.length === 0 ? (
                <p className="text-xs text-stone-500 py-4 text-center">ยังไม่มีประวัติการใช้งาน</p>
              ) : (
                <div className="divide-y divide-stone-100">
                  {summary.by_operation.map((op) => (
                    <div key={op.operation} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-stone-800 truncate">{op.label}</div>
                        <div className="text-[11px] text-stone-500 tabular-nums">
                          {op.total_tokens.toLocaleString()} tokens · เฉลี่ย {op.avg_latency_ms} ms
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <div className="font-semibold text-stone-900">{op.total_calls} ครั้ง</div>
                        {op.error_calls > 0 && (
                          <div className="text-[11px] text-rose-700">Error {op.error_calls}</div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-3">
              <h4 className="text-sm font-semibold text-stone-900">
                แยกตามแหล่งที่มา / ระบบภายนอก
              </h4>
              {summary.by_source.length === 0 ? (
                <p className="text-xs text-stone-500 py-4 text-center">ยังไม่มีประวัติการใช้งาน</p>
              ) : (
                <div className="divide-y divide-stone-100">
                  {summary.by_source.map((src) => (
                    <div key={src.source} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-stone-800 truncate">{src.label}</div>
                        <div className="text-[11px] text-stone-500 tabular-nums">
                          {src.total_tokens.toLocaleString()} tokens
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <div className="font-semibold text-stone-900">{src.total_calls} ครั้ง</div>
                        {src.rate_limit_429 > 0 && (
                          <div className="text-[11px] text-amber-800">429: {src.rate_limit_429}</div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 5. Recent Errors & Activity Log Table */}
      {summary && (
        <div className="rounded-2xl bg-white border border-stone-200 p-5 shadow-card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-stone-200 bg-ovec-paper p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setLogView("errors")}
                className={`rounded-md px-3 py-1.5 font-medium transition-colors tabular-nums ${
                  logView === "errors"
                    ? "bg-ovec-maroon text-white"
                    : "text-stone-600 hover:text-ovec-maroon"
                }`}
              >
                ประวัติ Error ล่าสุด ({summary.recent_errors.length})
              </button>
              <button
                type="button"
                onClick={() => setLogView("recent")}
                className={`rounded-md px-3 py-1.5 font-medium transition-colors tabular-nums ${
                  logView === "recent"
                    ? "bg-ovec-maroon text-white"
                    : "text-stone-600 hover:text-ovec-maroon"
                }`}
              >
                รายการเรียกใช้ล่าสุด ({summary.recent_calls.length})
              </button>
            </div>

            {isSuperAdmin && (
              <button
                type="button"
                disabled={pruning}
                onClick={handlePruneLogs}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 px-2.5 py-1.5 text-xs font-medium text-stone-600 transition-colors disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                ล้าง Log เก่ากว่า 30 วัน
              </button>
            )}
          </div>

          {logView === "errors" ? (
            summary.recent_errors.length === 0 ? (
              <div className="py-8 text-center text-xs text-emerald-700 bg-emerald-50/50 rounded-xl border border-emerald-200/70 flex flex-col items-center gap-1.5">
                <CheckCircle2 className="w-5 h-5" strokeWidth={1.75} />
                <span>ไม่พบข้อผิดพลาดจากการเรียก Cloud AI API ในช่วง {days} วันที่ผ่านมา</span>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 text-stone-500">
                      <th className="py-2 pr-3 font-medium">เวลา</th>
                      <th className="py-2 px-2 font-medium">รหัส</th>
                      <th className="py-2 px-2 font-medium">ประเภท / แหล่งที่มา</th>
                      <th className="py-2 px-2 font-medium">โมเดล</th>
                      <th className="py-2 pl-2 font-medium">สาเหตุจากผู้ให้บริการ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {summary.recent_errors.map((err) => (
                      <tr key={err.id} className="hover:bg-ovec-paper/60">
                        <td className="py-2.5 pr-3 whitespace-nowrap text-stone-600 tabular-nums">
                          {formatThaiDateTime(err.created_at)}
                        </td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                              err.status_code === 429
                                ? "bg-amber-100 text-amber-950"
                                : "bg-rose-100 text-rose-800"
                            }`}
                          >
                            {err.status_code ? `HTTP ${err.status_code}` : "Timeout"}
                          </span>
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="font-medium text-stone-800">{err.operation_label}</div>
                          <div className="text-[11px] text-stone-500">{err.source_label}</div>
                        </td>
                        <td className="py-2.5 px-2 font-mono text-[11px] text-stone-600">
                          {err.model_name || "-"}
                        </td>
                        <td className="py-2.5 pl-2 text-rose-800 max-w-md break-words">
                          {err.error_message}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : summary.recent_calls.length === 0 ? (
            <div className="py-8 text-center text-xs text-stone-500 bg-stone-50 rounded-xl border border-dashed border-stone-200">
              ยังไม่มีรายการเรียกใช้ API ในช่วงเวลานี้
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-stone-200 text-stone-500">
                    <th className="py-2 pr-3 font-medium">เวลา</th>
                    <th className="py-2 px-2 font-medium">สถานะ</th>
                    <th className="py-2 px-2 font-medium">ประเภท / แหล่งที่มา</th>
                    <th className="py-2 px-2 font-medium">โมเดล</th>
                    <th className="py-2 px-2 font-medium text-right">Tokens</th>
                    <th className="py-2 pl-2 font-medium text-right">เวลาตอบ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {summary.recent_calls.map((c) => (
                    <tr key={c.id} className="hover:bg-ovec-paper/60">
                      <td className="py-2.5 pr-3 whitespace-nowrap text-stone-600 tabular-nums">
                        {formatThaiDateTime(c.created_at)}
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-medium tabular-nums ${
                            c.success ? "text-emerald-700" : "text-rose-700"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              c.success ? "bg-emerald-600" : "bg-rose-600"
                            }`}
                          />
                          {c.status_code ? `HTTP ${c.status_code}` : "Error"}
                        </span>
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="font-medium text-stone-800">{c.operation_label}</div>
                        <div className="text-[11px] text-stone-500">{c.source_label}</div>
                      </td>
                      <td className="py-2.5 px-2 font-mono text-[11px] text-stone-600">
                        {c.model_name || "-"}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums text-stone-700">
                        {c.total_tokens.toLocaleString()}
                      </td>
                      <td className="py-2.5 pl-2 text-right tabular-nums text-stone-600 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-stone-400" strokeWidth={1.75} />
                          {c.latency_ms.toLocaleString()} ms
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
