/**
 * Job revision history (IS-13): every saved revision with its date, author and
 * what changed, plus submissions, platform review decisions and status changes,
 * newest first. Opens inline under the job, like the interview guide.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { useErrorText, useFormat } from "./i18n.js";
import { WorkspaceIcon } from "./WorkspaceUI.jsx";
import { jobHistoryTimeline } from "./jobHistoryTimeline.js";

export default function JobHistory({ jobId, jobTitle, onClose }) {
  const F = useFormat();
  const errorText = useErrorText();
  // useErrorText returns a new function each render; keep the loader stable.
  const errorTextRef = useRef(errorText);
  errorTextRef.current = errorText;
  const [state, setState] = useState({ status: "loading", result: null, error: "" });
  const heading = useRef(null);
  const load = useCallback(async () => {
    setState({ status: "loading", result: null, error: "" });
    try {
      const result = await api("/company/jobs/" + encodeURIComponent(jobId) + "/revisions");
      setState({ status: "ready", result, error: "" });
    } catch (e) {
      setState({ status: "error", result: null, error: errorTextRef.current(e) || "Could not load the job history." });
    }
  }, [jobId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { heading.current?.focus(); }, []);
  const timeline = jobHistoryTimeline(state.result);
  const latest = state.result?.items?.[0]?.revision;
  return (
    <section className="cr-panel cr-job-history" aria-labelledby={`job-history-${jobId}`}>
      <div className="cr-job-history-head">
        <div>
          <div className="cr-kicker">Revision history</div>
          <h3 id={`job-history-${jobId}`} ref={heading} tabIndex={-1}>{jobTitle}</h3>
          {latest ? <p>Current revision: {latest}</p> : null}
        </div>
        <button type="button" className="cr-outline-btn" onClick={onClose}>Close</button>
      </div>
      <div aria-live="polite">
        {state.status === "loading" && <p className="cr-footnote" role="status">Loading history…</p>}
        {state.status === "error" && (
          <p className="cr-error" role="alert">
            {state.error} <button type="button" className="cr-text-btn" onClick={load}>Try again</button>
          </p>
        )}
      </div>
      {state.status === "ready" && (
        <ol className="cr-history-timeline">
          {timeline.map(({ kind, item }) => kind === "revision" ? (
            <li key={`r${item.revision}`} className="cr-history-entry">
              <span className="cr-history-dot" aria-hidden="true"><WorkspaceIcon name="edit" size={13} /></span>
              <div>
                <strong>
                  {item.legacy ? "Job created" : item.revision === 1 ? "Revision 1 · job created" : `Revision ${item.revision} · edited`}
                </strong>
                <small>
                  {F.dateTime(item.created)}{item.actor_name ? ` · ${item.actor_name}` : ""}
                </small>
                {item.legacy && <p className="cr-footnote">This job was created before revisions were recorded.</p>}
                {item.changes?.length > 0 && (
                  <ul className="cr-history-changes">
                    {item.changes.map((change) => (
                      <li key={change.field}>
                        <b>{change.label}:</b> <span className="cr-history-before">{change.before}</span>
                        <span aria-hidden="true"> → </span><span className="sb-sr-only"> changed to </span>
                        <span className="cr-history-after">{change.after}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {item.revision > 1 && !item.changes?.length && <p className="cr-footnote">Saved without changes.</p>}
              </div>
            </li>
          ) : (
            <li key={`e${item.action}${item.created}`} className="cr-history-entry is-event">
              <span className="cr-history-dot" aria-hidden="true"><WorkspaceIcon name="history" size={13} /></span>
              <div>
                <strong>{item.label}{item.detail ? `: ${item.detail}` : ""}</strong>
                <small>{F.dateTime(item.created)}{item.actor_name ? ` · ${item.actor_name}` : ""}</small>
                {item.reason && <p className="cr-footnote">{item.reason}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
