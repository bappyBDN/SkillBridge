import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import { formatMeetingTime } from "./interviewMedia.js";
import { eventTime, formatDuration, RETURN_FOR, RETURN_TYPES } from "./liveInterview.js";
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
                        <span className="li-avatar sm">{entry.role === "INTERVIEWER" ? "I" : "C"}</span>
                        <div className="li-bubble">
                          <span className="li-who">
                            {entry.role === "INTERVIEWER" ? "Interviewer" : "Candidate"}
                            <span className="li-kind">{entry.role === "INTERVIEWER" ? "Question" : "Answer"}</span>
                            <EventTime at={entry.created_at} startedAt={startedAt} />
                          </span>
                          <p lang={entry.language === "bn-BD" ? "bn" : "en"}>{entry.text}</p>
                        </div>
                      </li>
                    ))}
                    {!report.transcript.length && <li className="li-empty">No transcript was captured.</li>}
                  </ol>
                  <p className="cr-footnote">
                    Produced by speech recognition (Groq Whisper on the server, or the browser when Whisper is unavailable); it can mishear words. Check the meaning, not the spelling.
                  </p>
                  <h4>Proctoring integrity log</h4>
                  <p className="cr-footnote">{report.integrity?.note}</p>
                  <ol className="li-timeline">
                    {report.alerts.map((alert) => {
                      const isReturn = RETURN_TYPES.includes(alert.type);
                      const isLeave = Boolean(RETURN_FOR[alert.type]);
                      const returnedAt = alert.detail?.returned_at;
                      const { offset, clock } = eventTime(alert.created_at, startedAt);
                      return (
                        <li key={alert.id} className="li-tl-item" data-severity={isReturn ? "ok" : alert.severity}
                            data-review={alert.review_status}>
                          <span className="li-tl-dot" aria-hidden="true">{isReturn ? "↩" : isLeave ? "↪" : "!"}</span>
                          <div className="li-tl-body">
                            <strong>{alert.message}</strong>
                            <span className="li-tl-time">
                              {offset && <time>{offset}</time>}
                              <time>{clock}</time>
                              {!isReturn && alert.severity !== "info" && <span className="li-sev">{alert.severity}</span>}
                              {alert.review_status !== "unreviewed" && <span className="li-sev">{alert.review_status}</span>}
                            </span>
                            {isLeave && returnedAt && (
                              <span className="li-tl-note">
                                Away {formatDuration(alert.duration_ms)} · returned at {eventTime(returnedAt, startedAt).clock}
                              </span>
                            )}
                            {isLeave && !returnedAt && (
                              <span className="li-tl-note">No return was recorded (the call ended or the page was closed)</span>
                            )}
                            {!isLeave && !isReturn && alert.duration_ms > 0 && (
                              <span className="li-tl-note">Lasted at least {formatDuration(alert.duration_ms)}</span>
                            )}
                            {!isReturn && (
                              <span className="li-review-actions">
                                <button type="button" className="cr-outline-btn" onClick={() => review(alert.id, "dismissed")}
                                        disabled={alert.review_status === "dismissed"}>Dismiss</button>
                                <button type="button" className="cr-outline-btn" onClick={() => review(alert.id, "confirmed")}
                                        disabled={alert.review_status === "confirmed"}>Confirm</button>
                              </span>
                            )}
                          </div>
                        </li>
                      );
                    })}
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

function EventTime({ at, startedAt }) {
  const { offset, clock } = eventTime(at, startedAt);
  return <time title={clock}>{offset ? `${offset} · ${clock}` : clock}</time>;
}
