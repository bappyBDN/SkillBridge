import "./live-interview.css";

/** Advisory integrity label (High trust / Medium / Needs review), never a score. */
export default function LiveIntegrityBadge({ summary }) {
  if (!summary?.label) return null;
  const tone = summary.label === "High trust" ? "ok" : summary.label === "Medium" ? "warn" : "review";
  return (
    <div className="li-integrity" data-tone={tone}>
      <strong>Integrity summary: {summary.label}</strong>
      <small>
        {summary.event_count || 0} observation{summary.event_count === 1 ? "" : "s"} · advisory only, never a score or decision
      </small>
    </div>
  );
}
