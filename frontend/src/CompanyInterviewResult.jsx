import { useEffect, useState } from "react";
import { api } from "./api.js";
import { staffError } from "./interviewErrors.js";
import { formatMeetingTime } from "./interviewMedia.js";
import InterviewRecordingPlayer from "./InterviewRecordingPlayer.jsx";

const FLAG_LABEL = {
  face_absent: "Face not visible",
  multiple_faces: "More than one face",
  head_turned: "Head turned away",
  gaze_away: "Looking away from the screen",
  gaze_pattern: "Repeated looking away",
  camera_lost: "Camera stopped",
  tab_hidden: "Tab hidden",
  window_blur: "Window lost focus",
  fullscreen_exit: "Full screen exited",
  copy: "Copy", cut: "Cut", paste: "Paste",
  context_menu: "Context menu",
  printscreen: "Print screen key",
  devtools_shortcut: "Developer tools shortcut",
  second_tab: "Second tab opened",
  beforeunload: "Left or reloaded the page",
  screen_share_stopped: "Screen sharing stopped",
  screen_share_unavailable: "Screen sharing unavailable",
  phone_detected: "Phone or other device in view",
  multiple_displays: "Second display connected",
  voice_not_answering: "Sound while not answering",
  microphone_lost: "Microphone stopped",
};

/** The integrity report, present only when the platform admin shared it. */
function SharedIntegrity({ integrity }) {
  const flags = integrity.flags || [];
  return (
    <div className="ci-integrity shared">
      <div className="ci-integrity-head">
        <span className="status-pill status-valid">Integrity review completed</span>
        <span className={"status-pill " + (integrity.trust_label === "Needs review" ? "status-invalid" : integrity.trust_label === "Medium" ? "status-review" : "status-valid")}>
          Trust: {integrity.trust_label}
        </span>
        <strong>Honesty score {integrity.honesty_score}/100</strong>
      </div>
      <p className="cr-footnote">{integrity.notice}</p>
      {flags.length ? (
        <ul className="ci-flag-list">
          {flags.map((flag, index) => (
            <li key={index}>
              <strong>{FLAG_LABEL[flag.type] || String(flag.type).replaceAll("_", " ")}</strong>
              <span className="cr-footnote">
                {flag.severity} · Q{flag.turn_no || "—"} · {stamp(flag.server_ts)}
              </span>
              {flag.shot_url && <img className="ci-flag-shot" src={flag.shot_url} alt={`Snapshot: ${flag.type}`} />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="cr-footnote">The reviewer confirmed no proctoring flags.</p>
      )}
    </div>
  );
}

const STATUS_LABEL = {
  invited: "Invitation sent",
  in_progress: "Candidate is taking the interview",
  submitted: "Awaiting admin review",
  in_review: "Awaiting admin review",
  approved: "Approved — results available",
  rejected: "Rejected after human review",
  redo_requested: "Redo requested",
  expired: "Expired before completion",
};

function stamp(value) {
  return value ? new Date(Number(value) * 1000).toLocaleString() : "—";
}

/** Where a released mark came from: the reviewer, or an AI draft they accepted. */
export function MarkSourceBadge({ source }) {
  if (source === "ai_accepted") {
    return (
      <span className="ci-mark-source ai" title="The reviewer accepted the AI draft mark for this answer">
        AI draft accepted
      </span>
    );
  }
  if (source === "human") {
    return <span className="ci-mark-source human" title="Marked by a human reviewer">Human</span>;
  }
  return null;
}

/** Honest count of human marks vs accepted AI drafts (absent on older servers). */
function MarksSummary({ summary, turns }) {
  let human = Number(summary?.human);
  let aiAccepted = Number(summary?.ai_accepted);
  if (!summary) {
    const sources = (turns || []).map((turn) => turn.mark_source).filter(Boolean);
    if (!sources.length) return null;
    human = sources.filter((source) => source === "human").length;
    aiAccepted = sources.filter((source) => source === "ai_accepted").length;
  }
  if (!Number.isFinite(human)) human = 0;
  if (!Number.isFinite(aiAccepted)) aiAccepted = 0;
  if (!human && !aiAccepted) return null;
  return (
    <p className="ci-marks-summary">
      {human} {human === 1 ? "mark" : "marks"} set by the human reviewer
      {aiAccepted > 0
        ? ` · ${aiAccepted} AI draft ${aiAccepted === 1 ? "mark" : "marks"} accepted by the reviewer without changes`
        : " · no AI draft marks were used"}
    </p>
  );
}

/**
 * Company-facing AI interview results. Before approval this only shows status:
 * the result endpoint stays locked (403) until an admin releases it.
 */
export default function CompanyInterviewResult({ applicationId, interview }) {
  const invite = interview?.invite || null;
  const method = interview?.method || interview?.interview_method || "none";
  const [result, setResult] = useState(null);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [deciding, setDeciding] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [decisionError, setDecisionError] = useState("");

  const decide = async (decision) => {
    if (deciding) return;
    if (decision === "reject" && reason.trim().length < 3) {
      setDecisionError("Please add a short reason for the rejection.");
      return;
    }
    setDeciding(decision);
    setDecisionError("");
    try {
      await api(`/company/applications/${applicationId}/interview/decision`, {
        method: "POST",
        body: { decision, reason: reason.trim() },
      });
      setResult((current) => ({
        ...current,
        company_decision: decision,
        company_decision_reason: reason.trim(),
        company_decision_at: Date.now() / 1000,
      }));
      setRejectOpen(false);
    } catch (e) {
      setDecisionError(staffError(e, "The decision could not be saved. Please try again."));
    } finally {
      setDeciding("");
    }
  };

  useEffect(() => {
    setResult(null);
    setError("");
    if (!invite?.result_available) {
      setStatus("locked");
      return undefined;
    }
    let cancelled = false;
    setStatus("loading");
    api(`/company/applications/${applicationId}/interview/result`)
      .then((data) => {
        if (!cancelled) {
          setResult(data);
          setStatus("ready");
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError(staffError(e, "Results could not be loaded. Please try again."));
          setStatus("error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [applicationId, invite?.result_available, invite?.status]);

  if (!invite && method !== "zoom") return null;

  return (
    <div className="cr-report-section ci-result">
      <h3>Interview</h3>

      {method === "zoom" && interview?.zoom && (
        <div className="ci-zoom-box">
          <strong>Manual / Zoom interview</strong>
          <p>
            <a href={interview.zoom.meeting_url} target="_blank" rel="noreferrer">
              {interview.zoom.meeting_url}
            </a>
          </p>
          <p>Scheduled: {formatMeetingTime(interview.zoom.scheduled_at) || "—"}</p>
          {interview.zoom.note && <p>{interview.zoom.note}</p>}
        </div>
      )}

      {!invite && method !== "zoom" && (
        <p className="cr-muted-box">No interview has been set up for this application.</p>
      )}

      {invite && (
        <>
          <div className="ci-status">
            <span
              className={
                "status-pill " +
                (invite.status === "approved"
                  ? "status-valid"
                  : invite.status === "rejected" || invite.status === "expired"
                    ? "status-invalid"
                    : "status-review")
              }
            >
              {STATUS_LABEL[invite.status] || invite.status}
            </span>
            <span className="ci-meta">
              {invite.language === "bn-BD" ? "বাংলা" : "English"} · deadline{" "}
              {stamp(invite.deadline_at)} · {invite.asked || 0} of {invite.max_questions} asked
            </span>
          </div>

          {!invite.result_available && (
            <p className="cr-muted-box">
              {invite.status === "rejected"
                ? "A human reviewer rejected this interview. No AI score was produced."
                : invite.status === "expired"
                  ? "The candidate did not finish before the deadline. Partial answers remain with the platform reviewer."
                  : "The answers are visible only after a platform admin reviews and releases them."}
            </p>
          )}

          {status === "loading" && <p className="cr-footnote">Loading the reviewed answers…</p>}
          {status === "error" && (
            <p className="ci-error" role="alert">
              {error}
            </p>
          )}

          {status === "ready" && result && (
            <div className="ci-result-body">
              <div className="ci-score-card">
                <div className="ci-score-value">
                  <strong>{result.final_score == null ? "—" : `${Math.round(result.final_score)}%`}</strong>
                  <span>Interview score</span>
                </div>
                <div className="ci-score-text">
                  <p>
                    Approved by a human platform reviewer: each answer is marked 1–5 and the score
                    is the average. {(result.turns || []).length} questions answered.
                  </p>
                  <MarksSummary summary={result.marks_summary} turns={result.turns} />
                  {result.reviewer_note && <p className="ci-admin-note">Reviewer: {result.reviewer_note}</p>}
                </div>
                <div className="ci-decision">
                  {result.company_decision ? (
                    <span className={"status-pill " + (result.company_decision === "accept" ? "status-valid" : "status-invalid")}>
                      {result.company_decision === "accept" ? "Accepted — moved to interview stage" : "Rejected"}
                    </span>
                  ) : rejectOpen ? (
                    <div className="ci-reject-form">
                      <label>
                        Reason (shared in your hiring record, not with the candidate)
                        <textarea rows="2" maxLength={2000} value={reason}
                                  onChange={(e) => setReason(e.target.value)} />
                      </label>
                      <div className="ci-decision-actions">
                        <button type="button" className="btn danger sm" disabled={Boolean(deciding)}
                                onClick={() => decide("reject")}>
                          {deciding === "reject" ? "Saving…" : "Confirm reject"}
                        </button>
                        <button type="button" className="btn ghost sm" onClick={() => setRejectOpen(false)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="ci-decision-actions">
                      <button type="button" className="btn sm" disabled={Boolean(deciding)}
                              onClick={() => decide("accept")}>
                        {deciding === "accept" ? "Saving…" : "Accept candidate"}
                      </button>
                      <button type="button" className="btn ghost sm" disabled={Boolean(deciding)}
                              onClick={() => setRejectOpen(true)}>
                        Reject
                      </button>
                    </div>
                  )}
                  {decisionError && <p className="ci-error" role="alert">{decisionError}</p>}
                </div>
              </div>
              {/* Integrity details only when the platform admin shared them. */}
              {result.integrity?.shared && <SharedIntegrity integrity={result.integrity} />}
              {result.integrity?.review_completed && !result.integrity?.shared && (
                <div className="ci-integrity">
                  <span className="status-pill status-valid">Integrity review completed</span>
                  <p className="cr-footnote">
                    {typeof result.integrity.notice === "string" && result.integrity.notice
                      ? result.integrity.notice
                      : "A platform reviewer checked the proctoring signals before approval. Details are not shared with companies and never changed the answers or the score."}
                  </p>
                </div>
              )}
              <p className="cr-footnote">
                {result.marks_are_human_review_only === false
                  ? "Marks and notes are the platform reviewer’s final decision. Some marks are AI drafts the reviewer explicitly accepted; those answers are labelled “AI draft accepted”."
                  : "Marks and notes are the platform reviewer’s final decision; every mark was set by a human reviewer."}
              </p>
              {result.score_scale && <p className="cr-footnote">{result.score_scale}</p>}
              {result.recording && (
                <InterviewRecordingPlayer recording={result.recording} note="Shared with you by the platform reviewer." />
              )}
              {result.audio_mode === "transcript_only" && (
                <p className="cr-footnote">
                  Transcript-only deployment: audio was not stored for this interview.
                </p>
              )}
              <ol className="ci-turn-list">
                {(result.turns || []).map((turn) => (
                  <li key={turn.turn_id} className="ci-turn">
                    <div className="ci-turn-head">
                      <strong>Q{turn.turn_no}</strong>
                      <span className="ci-source">{turn.section_label || String(turn.source).replaceAll("_", " ")}</span>
                      <span className="ci-turn-time">{stamp(turn.asked_at)}</span>
                    </div>
                    <p className="ci-question">{turn.question}</p>
                    <div className="ci-answer">
                      {turn.transcript ? (
                        turn.transcript
                      ) : (
                        <span className="cr-footnote">No transcript was captured.</span>
                      )}
                    </div>
                    <div className="ci-turn-foot">
                      <span>Answered {stamp(turn.answered_at)}</span>
                      {turn.answer_ms ? (
                        <span>{Math.round(turn.answer_ms / 1000)}s answer</span>
                      ) : null}
                      {turn.admin_mark != null && <span className="ci-mark">Mark: {turn.admin_mark}/5</span>}
                      {turn.admin_mark != null && turn.mark_source && (
                        <MarkSourceBadge source={turn.mark_source} />
                      )}
                    </div>
                    {turn.admin_note && <p className="ci-admin-note">Reviewer note: {turn.admin_note}</p>}
                    {turn.audio_url && (
                      <audio controls preload="none" src={turn.audio_url} className="ci-audio">
                        Your browser cannot play this audio.
                      </audio>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </>
      )}
    </div>
  );
}
