// Seconds -> mm:ss or hh:mm:ss, used by timers and evidence logs.
export const fmt = (s) => {
  const n = Math.max(0, Math.floor(Number(s) || 0));
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = n % 60;
  return h
    ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};

/* ---------- app-locale dates and numbers (UI-08) ----------
 * Every visible date or number goes through these helpers so Bangla users see
 * bn-BD formatting and English users a consistent en-GB style, instead of the
 * browser's default locale. `lang` is the app language ("en" | "bn").
 */
export const localeFor = (lang) => (lang === "bn" ? "bn-BD" : "en-GB");

/** Accepts epoch seconds (API style), epoch milliseconds, ISO strings or Date. */
export function toDate(value) {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number" || /^\d+(\.\d+)?$/.test(String(value))) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    // Epoch seconds are < 1e11 until the year 5138; milliseconds are larger.
    const date = new Date(n < 1e11 ? n * 1000 : n);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const safe = (fn, fallback) => {
  try { return fn(); } catch { return fallback; }
};

export function formatDateTime(value, lang = "en", options = {}, empty = "—") {
  const date = toDate(value);
  if (!date) return empty;
  const opts = { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", ...options };
  return safe(() => date.toLocaleString(localeFor(lang), opts), date.toISOString());
}

export function formatDate(value, lang = "en", options = {}, empty = "—") {
  const date = toDate(value);
  if (!date) return empty;
  const opts = { day: "numeric", month: "short", year: "numeric", ...options };
  return safe(() => date.toLocaleDateString(localeFor(lang), opts), date.toISOString().slice(0, 10));
}

export function formatNumber(value, lang = "en", options = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return safe(() => n.toLocaleString(localeFor(lang), options), String(n));
}

/** Money stored in minor units (paisa / cents). */
export function formatMoneyMinor(amountMinor, currency = "BDT", lang = "en") {
  const n = Number(amountMinor);
  if (!Number.isFinite(n)) return "—";
  return safe(
    () => (n / 100).toLocaleString(localeFor(lang), { style: "currency", currency: String(currency || "BDT").toUpperCase(), maximumFractionDigits: 2 }),
    `${(n / 100).toFixed(2)} ${currency || ""}`.trim(),
  );
}
