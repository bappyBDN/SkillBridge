import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { staffError } from "./interviewErrors.js";

const TYPE_LABEL = {
  face_absent: "Face not visible",
  multiple_faces: "More than one face",
  head_turned: "Head turned away",
  gaze_away: "Gaze away",
  gaze_pattern: "Gaze pattern",
  camera_analysis_unavailable: "Camera analysis unavailable",
  camera_lost: "Camera stopped",
  tab_hidden: "Tab hidden",
  tab_visible: "Tab visible",
  window_blur: "Window blur",
  window_blur_end: "Window focus returned",
  fullscreen_exit: "Full screen exited",
  fullscreen_enter: "Full screen entered",
  copy: "Copy", cut: "Cut", paste: "Paste",
  context_menu: "Context menu",
  printscreen: "Print screen",
  devtools_shortcut: "DevTools shortcut",
  second_tab: "Second tab",
  beforeunload: "Leave page",
  screen_share_started: "Screen share started",
  screen_share_stopped: "Screen share stopped",
  screen_share_unavailable: "Screen share unavailable",
  phone_detected: "Phone or other device in view",
  multiple_displays: "Second display connected",
  voice_not_answering: "Sound while not answering",
  microphone_lost: "Microphone stopped",
  recording_unavailable: "Video recording unavailable",
};

/**
 * Advisory honesty score, reviewed like the initial skill exam's: the admin
 * approves, rejects or edits it. It never changes the interview marks and is
 * never an automatic rejection.
 */
function HonestyReview({ inviteId, honesty, onSaved, onNotice }) {
  const [score, setScore] = useState(String(honesty?.score ?? ""));
  const [reason, setReason] = useState(honesty?.reason || "");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    setScore(String(honesty?.score ?? ""));
    setReason(honesty?.reason || "");
  }, [honesty?.score, honesty?.reason, honesty?.status]);
  if (!honesty) return null;
  const save = async (decision) => {
    setBusy(decision);
    setError("");
    const value = Number(score);
    try {
      await api(`/admin/interviews/${inviteId}/honesty`, {
        method: "POST",
        body: {
          decision,
          ...(decision !== "pending" && score !== "" && Number.isFinite(value)
            ? { score: Math.max(0, Math.min(100, Math.round(value))) } : {}),
          reason: reason.trim(),
        },
      });
      onNotice?.(decision === "pending" ? "Honesty review reset to pending." : `Honesty score ${decision}.`);
      await onSaved?.();
    } catch (e) {
      setError(staffError(e, "The honesty review could not be saved."));
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="ai-honesty">
      <h3>Honesty score</h3>
      <div className="ai-honesty-values">
        <div><span className="cr-footnote">From the flags</span><strong>{honesty.auto_score}/100</strong></div>
        <div><span className="cr-footnote">Current</span><strong>{honesty.score}/100</strong></div>
        <div>
          <span className="cr-footnote">Trust label</span>
          <strong className={honesty.trust_label === "Needs review" ? "bad" : "ok"}>{honesty.trust_label}</strong>
        </div>
        <div>
          <span className="cr-footnote">Review</span>
          <strong>{honesty.status === "pending" ? "Pending" : honesty.status === "approved" ? "Approved" : "Rejected"}</strong>
          {honesty.reviewed_at && <small>{stamp(honesty.reviewed_at)}</small>}
        </div>
      </div>
      <p className="cr-footnote">
        100 minus 10 for each flag point (dismissed flags do not count); at most 40 when you confirmed a
        high flag. Advisory only: it never changes the interview marks and never rejects anyone by itself.
      </p>
      <div className="ai-honesty-form">
        <label>
          Score (0–100)
          <input type="number" min="0" max="100" value={score} onChange={(e) => setScore(e.target.value)} />
        </label>
        <label>
          Review note (optional)
          <input value={reason} maxLength={2000} placeholder="Reason (optional)"
                 onChange={(e) => setReason(e.target.value)} />
        </label>
        <div className="ai-review-actions">
          <button type="button" className="btn sm" disabled={Boolean(busy)} onClick={() => save("approved")}>
            {busy === "approved" ? "Saving…" : "Approve score"}
          </button>
          <button type="button" className="btn ghost sm" disabled={Boolean(busy)} onClick={() => save("rejected")}>
            {busy === "rejected" ? "Saving…" : "Reject score"}
          </button>
          {honesty.status !== "pending" && (
            <button type="button" className="cr-text-btn" disabled={Boolean(busy)} onClick={() => save("pending")}>
              Reset to pending
            </button>
          )}
        </div>
      </div>
      {error && <p className="ci-error" role="alert">{error}</p>}
    </div>
  );
}

function stamp(value) {
  return value ? new Date(Number(value) * 1000).toLocaleString() : "—";
}

/** An evidence image that asks for a fresh presigned URL once when it fails. */
function EvidenceImage({ src, alt, className, retryKey, onExpired }) {
  const [failed, setFailed] = useState(false);
  const [failedSrc, setFailedSrc] = useState("");
  // A new URL (after a refresh) gets a fresh chance to load.
  const broken = failed && failedSrc === src;
  if (broken) {
    return <p className="cr-muted-box">This image could not be loaded. Reload the panel to try again.</p>;
  }
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      onError={() => {
        if (!onExpired?.(retryKey)) {
          setFailed(true);
          setFailedSrc(src);
        }
      }}
    />
  );
}

/**
 * Admin Proctoring tab: baseline, timeline, signed thumbnails, per-flag human
 * review, appeals, caps and raw/after-review labels.
 */
export default function AdminProctorPanel({ inviteId, onNotice }) {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState("");
  const [accommodation, setAccommodation] = useState({
    gaze_enabled: true, proctoring_level: "", note: "",
  });
  const [accommodationBusy, setAccommodationBusy] = useState(false);

  const load = useCallback(async () => {
    setStatus("loading");
    setError("");
    try {
      const result = await api(`/admin/interviews/${inviteId}/proctor`);
      setData(result);
      setDrafts(Object.fromEntries((result.events || []).map((event) => [
        event.event_id,
        { review_status: event.review_status || "unreviewed", note: event.review_note || "" },
      ])));
      setAccommodation({
        gaze_enabled: Boolean(result.gaze_enabled),
        proctoring_level: result.proctoring_level || "",
        note: "",
      });
      setStatus("ready");
    } catch (e) {
      setError(staffError(e, "The proctoring timeline could not be loaded."));
      setStatus("error");
    }
  }, [inviteId]);

  useEffect(() => {
    load();
  }, [load]);

  // Presigned image URLs expire (about 10 minutes). On the first load error of
  // an image, fetch the timeline again quietly for fresh URLs; each image is
  // retried once so a truly missing file cannot loop.
  const retriedRef = useRef(new Set());
  const refreshingRef = useRef(null);
  const refreshUrls = useCallback((retryKey) => {
    if (retriedRef.current.has(retryKey)) return false;
    retriedRef.current.add(retryKey);
    if (!refreshingRef.current) {
      refreshingRef.current = api(`/admin/interviews/${inviteId}/proctor`)
        .then((result) => {
          setData((current) => (current ? {
            ...current,
            calibration: result.calibration ?? current.calibration,
            events: (current.events || []).map((event) => {
              const fresh = (result.events || []).find((item) => item.event_id === event.event_id);
              return fresh ? { ...event, shot_url: fresh.shot_url } : event;
            }),
          } : result));
        })
        .catch(() => {})
        .finally(() => { refreshingRef.current = null; });
    }
    return true;
  }, [inviteId]);

  const review = async (event) => {
    const draft = drafts[event.event_id] || {};
    setBusy(event.event_id);
    setError("");
    try {
      await api(`/admin/interviews/${inviteId}/proctor/events/${event.event_id}`, {
        method: "PATCH",
        body: { review_status: draft.review_status || "unreviewed", note: draft.note || "" },
      });
      onNotice?.("Flag reviewed. The integrity label was recomputed.");
      await load();
    } catch (e) {
      setError(staffError(e, "The flag could not be reviewed."));
    } finally {
      setBusy("");
    }
  };

  const applyAccommodation = async () => {
    setAccommodationBusy(true);
    setError("");
    try {
      await api(`/admin/interviews/${inviteId}/proctor/accommodation`, {
        method: "POST",
        body: {
          gaze_enabled: accommodation.gaze_enabled,
          ...(accommodation.proctoring_level
            ? { proctoring_level: accommodation.proctoring_level } : {}),
          note: accommodation.note || "Reviewed with the candidate request.",
        },
      });
      onNotice?.("Accommodation applied and the candidate was notified.");
      await load();
    } catch (e) {
      setError(staffError(e, "The accommodation could not be applied."));
    } finally {
      setAccommodationBusy(false);
    }
  };

  if (status === "loading") return <p className="cr-footnote">Loading proctoring timeline…</p>;
  if (status === "error") {
    return (
      <div>
        <p className="ci-error" role="alert">{error}</p>
        <button type="button" className="btn ghost sm" onClick={load}>Retry</button>
      </div>
    );
  }
  if (!data) return null;

  const raw = data.trust?.raw || {};
  const after = data.trust?.after_review || {};
  const counts = data.counts || {};
  const requests = data.accommodation_requests || [];

  return (
    <div className="ai-proctor">
      <div className="ai-proctor-summary">
        <div className="ai-proctor-label">
          <span className="cr-footnote">Raw label</span>
          <strong>{raw.label || "—"}</strong>
          <small>{raw.points ?? 0} points</small>
        </div>
        <div className="ai-proctor-label">
          <span className="cr-footnote">After human review</span>
          <strong className={after.label === "Needs review" ? "bad" : "ok"}>
            {after.label || "—"}
          </strong>
          <small>
            {after.points ?? 0} points ·{" "}
            {data.sharing?.share_integrity ? "shared with the company" : "not shared with the company"}
          </small>
        </div>
        <div className="ai-proctor-counters">
          <span>Events {counts.events}/{counts.max_events}{data.events_capped_at ? " (capped)" : ""}</span>
          <span>Snapshots {counts.shots}/{counts.max_shots}{data.shots_capped_at ? " (capped)" : ""}</span>
          <span>ML unavailable {counts.camera_analysis_unavailable || 0}</span>
          <span>Appeals open {data.unresolved_appeals || 0}</span>
          <span>Storage: {data.shot_storage_mode}</span>
        </div>
      </div>

      <HonestyReview inviteId={inviteId} honesty={data.honesty} onSaved={load} onNotice={onNotice} />

      <div className="ai-proctor-baseline">
        <div>
          <h3>Baseline photo</h3>
          <p className="cr-footnote">
            Human comparison only. The company never sees this image. Level:{" "}
            {String(data.proctoring_level).replaceAll("_", " ")} · gaze{" "}
            {data.gaze_enabled ? "enabled" : "disabled"}
          </p>
          {data.calibration?.baseline_url ? (
            <EvidenceImage src={data.calibration.baseline_url} alt="Candidate baseline for human review"
                           retryKey="baseline" onExpired={refreshUrls} />
          ) : (
            <p className="cr-muted-box">No baseline photo was captured.</p>
          )}
        </div>
        <div className="ai-proctor-consent">
          <h3>Consent</h3>
          <p className="cr-footnote">
            {data.consent_version || "No proctor consent recorded"}
            {data.consent_at ? ` · ${stamp(data.consent_at)}` : ""}
          </p>
          <p className="cr-footnote">Rule version: {data.rule_version}</p>
        </div>
      </div>

      {requests.length > 0 && (
        <div className="ai-proctor-requests">
          <h3>Accommodation requests</h3>
          {requests.map((request) => (
            <div key={request.id} className="ai-proctor-request">
              <strong>{String(request.status).replaceAll("_", " ")}</strong>
              <p>{request.note}</p>
              <small>
                {stamp(request.created_at)}
                {request.prefer_manual ? " · prefers manual/Zoom" : ""}
                {request.gaze_enabled === 0 ? " · requested gaze off" : ""}
              </small>
            </div>
          ))}
        </div>
      )}

      <div className="ai-proctor-apply">
        <h3>Apply an accommodation</h3>
        <label className="ci-check-inline">
          <input
            type="checkbox"
            checked={accommodation.gaze_enabled}
            onChange={(e) => setAccommodation({ ...accommodation, gaze_enabled: e.target.checked })}
          />
          Gaze analysis enabled
        </label>
        <label>
          Proctoring level
          <select
            value={accommodation.proctoring_level}
            onChange={(e) => setAccommodation({ ...accommodation, proctoring_level: e.target.value })}
          >
            <option value="">Keep current</option>
            <option value="off">Off</option>
            <option value="light">Light</option>
            <option value="standard">Standard</option>
            <option value="strict">Strict</option>
          </select>
        </label>
        <label>
          Note (audited)
          <input
            value={accommodation.note}
            maxLength={1000}
            onChange={(e) => setAccommodation({ ...accommodation, note: e.target.value })}
          />
        </label>
        <button type="button" className="btn ghost sm" disabled={accommodationBusy}
                onClick={applyAccommodation}>
          {accommodationBusy ? "Saving…" : "Apply accommodation"}
        </button>
      </div>

      <h3>Event timeline</h3>
      {error && <p className="ci-error" role="alert">{error}</p>}
      {!data.events.length && <p className="cr-muted-box">No proctoring events were recorded.</p>}
      <ol className="ai-proctor-events">
        {data.events.map((event) => {
          const draft = drafts[event.event_id] || { review_status: "unreviewed", note: "" };
          return (
            <li key={event.event_id} className={"ai-proctor-event " + event.severity}>
              <div className="ai-proctor-event-head">
                <strong>{TYPE_LABEL[event.type] || event.type}</strong>
                <span className={"vi-flag-severity " + event.severity}>{event.severity}</span>
                <span className="cr-footnote">
                  Q{event.turn_no || "—"} · {stamp(event.server_ts)}
                </span>
              </div>
              {Object.keys(event.detail || {}).length > 0 && (
                <p className="cr-footnote">
                  {Object.entries(event.detail)
                    .filter(([, value]) => value !== null && value !== "")
                    .map(([key, value]) => `${key}: ${value}`)
                    .join(" · ")}
                </p>
              )}
              {event.shot_url && (
                <EvidenceImage className="ai-proctor-shot" src={event.shot_url}
                               alt={`Snapshot for ${event.type}`}
                               retryKey={`shot:${event.event_id}`} onExpired={refreshUrls} />
              )}
              {event.appeal_text && (
                <div className="ai-proctor-appeal">
                  <strong>Candidate appeal</strong>
                  <p>{event.appeal_text}</p>
                  <small>{stamp(event.appeal_at)}</small>
                </div>
              )}
              <div className="ai-proctor-review">
                <select
                  value={draft.review_status}
                  onChange={(e) => setDrafts((current) => ({
                    ...current,
                    [event.event_id]: { ...draft, review_status: e.target.value },
                  }))}
                >
                  <option value="unreviewed">Unreviewed</option>
                  <option value="dismissed">Dismiss</option>
                  <option value="confirmed">Confirm</option>
                </select>
                <input
                  value={draft.note}
                  maxLength={2000}
                  placeholder="Reviewer note (audited)"
                  onChange={(e) => setDrafts((current) => ({
                    ...current,
                    [event.event_id]: { ...draft, note: e.target.value },
                  }))}
                />
                <button type="button" className="cr-outline-btn"
                        disabled={busy === event.event_id}
                        onClick={() => review(event)}>
                  {busy === event.event_id ? "Saving…" : "Save review"}
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
