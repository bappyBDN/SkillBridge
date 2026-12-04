import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import { formatMeetingTime } from "./interviewMedia.js";
import { formatOffset } from "./liveInterview.js";
import LiveIntegrityBadge from "./LiveIntegrityBadge.jsx";
import "./live-interview.css";

const STATUS_TEXT = {
  scheduled: "Scheduled",
  live: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
};

/**
 * Company Application Report: the built-in live interview — room link while
 * it is upcoming, then the saved transcript and the proctoring integrity
 * summary. Alerts are advisory; the reviewer can dismiss or confirm each one.
 */
export default function LiveInterviewReport({ applicationId, live }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setReport(await api(`/company/applications/${applicationId}/live-interview`));
    } catch (e) {
      setError(e.status === 404 ? "" : e.message || "Could not load the live interview report.");
    }
  }, [applicationId]);

  useEffect(() => {
    if (live && live.status !== "scheduled") load();
    else setReport(null);
  }, [live, load]);

  const review = async (eventId, reviewStatus) => {
    try {
      const result = await api(`/company/applications/${applicationId}/live-interview/alerts/${eventId}`, {
        method: "PATCH",
        body: { review_status: reviewStatus },
      });
      setReport((current) => current && {
        ...current,
        integrity: result.integrity,
        alerts: current.alerts.map((a) => (a.id === eventId ? { ...a, review_status: reviewStatus } : a)),
      });
    } catch (e) {
      setError(e.message || "Could not update the alert.");
    }
  };

  if (!live) return null;
  const data = report || live;
  const startedAt = Number(data.started_at) || Number(report?.transcript?.[0]?.created_at) || 0;
  const canJoin = live.status === "scheduled" || live.status === "live";

  return (
    <section className="li-report" aria-label="Built-in live interview">
      <div className="li-report-head">
        <div>
          <strong>Built-in live interview</strong>
          <small>
            {STATUS_TEXT[data.status] || data.status}
            {data.scheduled_at ? ` · ${formatMeetingTime(data.scheduled_at)}` : ""}
            {report?.interviewer ? ` · Interviewer: ${report.interviewer}` : ""}
          </small>
        </div>
        {canJoin && live.is_interviewer && (
          <a className="btn sm" href={live.room_path}>{live.status === "live" ? "Rejoin room" : "Open interview room"}</a>
        )}
        {canJoin && !live.is_interviewer && (
          <small className="cr-footnote">Only the recruiter who scheduled it can join this room.</small>
        )}
      </div>
      {error && <p className="li-error" role="alert">{error}</p>}
      {report && (
        <>
          <LiveIntegrityBadge summary={report.integrity} />
          {report.content_purged ? (
            <p className="cr-footnote">The transcript and alerts were deleted after the {report.retention_days}-day retention period.</p>
          ) : (
            <>
              <button type="button" className="cr-outline-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
                {open ? "Hide" : "Show"} transcript ({report.transcript.length}) and proctoring log ({report.alerts.length})
              </button>
              {open && (
                <div className="li-report-body">
                  <h4>Transcript</h4>
                  <ol className="li-transcript">
                    {report.transcript.map((entry) => (
                      <li key={entry.id} className={"li-line " + (entry.role === "INTERVIEWER" ? "question" : "answer")}>
                        <span className="li-who">
                          {entry.role === "INTERVIEWER" ? "Interviewer · Question" : "Candidate · Answer"}
                          {startedAt > 0 && <time>{formatOffset(entry.created_at - startedAt)}</time>}
                        </span>
                        <p lang={entry.language === "bn-BD" ? "bn" : "en"}>{entry.text}</p>
                      </li>
                    ))}
                    {!report.transcript.length && <li className="li-empty">No transcript was captured.</li>}
                  </ol>
                  <p className="cr-footnote">
                    Produced by browser speech recognition; it can mishear words. Check the meaning, not the spelling.
                  </p>
                  <h4>Proctoring integrity log</h4>
                  <p className="cr-footnote">{report.integrity?.note}</p>
                  <ol className="li-alerts">
                    {report.alerts.map((alert) => (
                      <li key={alert.id} data-severity={alert.severity} data-review={alert.review_status}>
                        <strong>{alert.message}</strong>
                        <small>
                          {startedAt > 0 ? formatOffset(alert.created_at - startedAt) : new Date(alert.created_at * 1000).toLocaleString()}
                          {" · "}{alert.severity}
                          {alert.review_status !== "unreviewed" && ` · ${alert.review_status}`}
                        </small>
                        <span className="li-review-actions">
                          <button type="button" className="cr-outline-btn" onClick={() => review(alert.id, "dismissed")}
                                  disabled={alert.review_status === "dismissed"}>Dismiss</button>
                          <button type="button" className="cr-outline-btn" onClick={() => review(alert.id, "confirmed")}
                                  disabled={alert.review_status === "confirmed"}>Confirm</button>
                        </span>
                      </li>
                    ))}
                    {!report.alerts.length && <li className="li-empty">No proctoring alerts were raised.</li>}
                  </ol>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
