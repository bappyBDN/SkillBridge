import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import AdminProctorPanel from "./AdminProctorPanel.jsx";
import InterviewRecordingPlayer from "./InterviewRecordingPlayer.jsx";
import { MarkSourceBadge } from "./CompanyInterviewResult.jsx";
import { staffError } from "./interviewErrors.js";

const STATUS_OPTIONS = [
  ["submitted,in_review", "Awaiting review"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["redo_requested", "Redo requested"],
  ["expired", "Expired"],
];

const SOURCE_LABEL = {
  opening: "Opening",
  follow_up: "Follow-up",
  company_custom: "Company question",
};

function stamp(value) {
  return value ? new Date(Number(value) * 1000).toLocaleString() : "—";
}

/** Server timing for reviewers, when the backend provides it. */
function TurnTiming({ turn }) {
  const parts = [];
  if (turn.answer_started_at) parts.push(`Recording started ${stamp(turn.answer_started_at)}`);
  const raw = turn.timings ?? turn.timing;
  const timing = raw && typeof raw === "object" ? raw : null;
  if (timing) {
    Object.entries(timing).forEach(([key, value]) => {
      if (value == null || value === "" || typeof value === "object") return;
      const label = key.replaceAll("_", " ");
      parts.push(/_ms$/.test(key) ? `${label.replace(/ ms$/, "")}: ${duration(value)}` : `${label}: ${value}`);
    });
  }
  const elapsed = turn.server_elapsed_ms ?? turn.server_answer_ms;
  if (elapsed != null) parts.push(`Server-measured answer time ${duration(elapsed)}`);
  if (turn.audio_mime) parts.push(`Audio ${turn.audio_mime}`);
  if (!parts.length) return null;
  return <p className="cr-footnote ai-turn-timing">{parts.join(" · ")}</p>;
}

function duration(ms) {
  if (!ms) return "—";
  const seconds = Math.round(Number(ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Admin human-review queue for Voice AI interviews.
 *
 * The reviewer edits transcript typos, adds an optional 1–5 mark and note, then
 * approves (releases to the company), requests one redo, or rejects with a
 * reason. Nothing here is automatic and no AI score exists.
 */
export default function AdminInterviews() {
  const [statusFilter, setStatusFilter] = useState(STATUS_OPTIONS[0][0]);
  const [items, setItems] = useState([]);
  const [queueStatus, setQueueStatus] = useState("loading");
  const [queueError, setQueueError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState(null);
  const [detailStatus, setDetailStatus] = useState("idle");
  const [detailError, setDetailError] = useState("");
  const [drafts, setDrafts] = useState({});
  const [turnBusy, setTurnBusy] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const [decisionBusy, setDecisionBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("interview");
  const [aiBusy, setAiBusy] = useState("");
  const [unmarked, setUnmarked] = useState(null);
  // What the company may see with an approved result: the admin decides.
  const [shareRecording, setShareRecording] = useState(true);
  const [shareIntegrity, setShareIntegrity] = useState(false);
  const [sharingBusy, setSharingBusy] = useState(false);

  const loadQueue = useCallback(async () => {
    setQueueStatus("loading");
    setQueueError("");
    try {
      const data = await api(`/admin/interviews?status=${encodeURIComponent(statusFilter)}`);
      setItems(Array.isArray(data?.items) ? data.items : []);
      setQueueStatus("ready");
    } catch (e) {
      setQueueError(staffError(e, "The review queue could not be loaded."));
      setQueueStatus("error");
    }
  }, [statusFilter]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const loadDetail = useCallback(async (inviteId) => {
    if (!inviteId) {
      setDetail(null);
      return;
    }
    setDetailStatus("loading");
    setDetailError("");
    try {
      const data = await api(`/admin/interviews/${inviteId}`);
      setDetail(data);
      setDecisionNote("");
      setShareRecording(data.sharing?.shared_at ? Boolean(data.sharing.share_recording) : true);
      setShareIntegrity(Boolean(data.sharing?.share_integrity));
      setDrafts(
        Object.fromEntries(
          (data.turns || []).map((turn) => [
            turn.turn_id,
            {
              transcript: turn.transcript || "",
              mark: turn.mark == null ? "" : String(turn.mark),
              note: turn.note || "",
            },
          ]),
        ),
      );
      setDetailStatus("ready");
    } catch (e) {
      setDetailError(staffError(e, "This interview could not be loaded."));
      setDetailStatus("error");
    }
  }, []);

  const select = (inviteId) => {
    setSelectedId(inviteId);
    setNotice("");
    setUnmarked(null);
    setTab("interview");
    loadDetail(inviteId);
  };


  const saveTurn = async (turn) => {
    const draft = drafts[turn.turn_id];
    if (!draft) return;
    setTurnBusy(turn.turn_id);
    setNotice("");
    try {
      await api(`/admin/interviews/${selectedId}/turns/${turn.turn_id}`, {
        method: "PATCH",
        body: {
          transcript: draft.transcript,
          ...(draft.mark ? { mark: Number(draft.mark) } : {}),
          note: draft.note,
        },
      });
      setNotice(`Turn ${turn.turn_no} saved. The original transcript is kept.`);
      await loadDetail(selectedId);
    } catch (e) {
      setDetailError(staffError(e, "The turn could not be saved."));
    } finally {
      setTurnBusy("");
    }
  };

  const runAi = async (kind) => {
    if (aiBusy) return;
    setAiBusy(kind);
    setDetailError("");
    setNotice("");
    try {
      if (kind === "evaluate") {
        const result = await api(`/admin/interviews/${selectedId}/ai-evaluate`, { method: "POST" });
        setNotice(result.status === "done"
          ? "AI draft marks refreshed. They are suggestions only; your marks decide."
          : "The AI provider is unavailable. Please mark the answers yourself.");
      } else {
        const result = await api(`/admin/interviews/${selectedId}/accept-ai-marks`, { method: "POST" });
        const summary = result.marks_summary;
        setNotice(`${result.filled ?? 0} AI draft mark(s) copied and labelled “AI draft accepted”. Adjust any you disagree with; a changed mark becomes your own.`
          + (summary ? ` Now: ${summary.human ?? 0} human, ${summary.ai_accepted ?? 0} AI draft accepted, ${summary.unmarked ?? 0} unmarked.` : ""));
      }
      await loadDetail(selectedId);
    } catch (e) {
      setDetailError(staffError(e, "The AI draft action failed."));
    } finally {
      setAiBusy("");
    }
  };

  const unmarkedTurns = (detail?.turns || []).filter((turn) => turn.answered_at && turn.mark == null);

  // "Go mark them": jump to the first unmarked answer and focus its mark.
  const goMarkUnmarked = () => {
    const ids = unmarked?.turnIds || [];
    const first = (ids.length && (detail?.turns || []).find((turn) => ids.includes(String(turn.turn_id))))
      || unmarkedTurns[0];
    setTab("interview");
    if (!first) return;
    // Wait one frame in case the Interview tab was just switched back to.
    window.requestAnimationFrame(() => {
      const row = document.getElementById(`ai-turn-${first.turn_id}`);
      row?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      row?.querySelector?.("select, input, button")?.focus?.();
    });
  };

  const decide = async (decision, { acceptAiDrafts = false } = {}) => {
    if (decisionBusy) return;
    const note = decisionNote.trim();
    if ((decision === "redo" || decision === "reject") && note.length < 3) {
      setDetailError("A short reason is required for a redo or rejection.");
      return;
    }
    const verb = decision === "approve" ? "release the results to the company" : decision === "redo" ? "issue one new interview invitation" : "reject this interview";
    // Accepting AI drafts is its own explicit button, so it needs no second prompt.
    if (!acceptAiDrafts && !window.confirm(`Are you sure you want to ${verb}?`)) return;
    setDecisionBusy(decision);
    setDetailError("");
    setNotice("");
    try {
      const send = (confirmAppeals) => api(`/admin/interviews/${selectedId}/decision`, {
        method: "POST",
        body: {
          decision,
          note,
          confirm_appeals: Boolean(confirmAppeals),
          ...(acceptAiDrafts ? { accept_ai_drafts: true } : {}),
          ...(decision === "approve" ? { share_recording: shareRecording, share_integrity: shareIntegrity } : {}),
        },
      });
      let result;
      try {
        result = await send(false);
      } catch (first) {
        const code = String(first?.detail?.code || first?.code || "");
        if (decision === "approve" && first?.status === 409 && code === "unmarked_answers") {
          // Approval would release AI marks as the score: the reviewer decides.
          setUnmarked({
            count: Number(first?.detail?.count) || unmarkedTurns.length,
            turnIds: Array.isArray(first?.detail?.turn_ids) ? first.detail.turn_ids.map(String) : [],
          });
          setDecisionBusy("");
          return;
        }
        if (decision === "approve" && first?.status === 409
            && String(first?.detail || first?.message || "").includes("honesty_review_required")) {
          setDetailError("Review the honesty score in the Proctoring tab before sharing the integrity report with the company.");
          setDecisionBusy("");
          return;
        }
        if (decision === "approve" && first?.status === 409
            && (code === "unresolved_appeals" || String(first?.message || "").includes("unresolved_appeals"))) {
          const proceed = window.confirm(
            "This interview has unresolved flag appeals. Approve and release anyway? "
            + "The appeal text and your decision are kept in the audit trail.",
          );
          if (!proceed) {
            setDecisionBusy("");
            return;
          }
          result = await send(true);
        } else {
          throw first;
        }
      }
      setUnmarked(null);
      setNotice(
        decision === "approve"
          ? acceptAiDrafts
            ? "Approved. Unmarked answers took the AI draft mark and are labelled “AI draft accepted” for the company."
            : "Approved. The company can now read the reviewed answers."
          : decision === "redo"
            ? `Redo requested. New invitation ${result.new_invite_id}.`
            : "Rejected. The reason was recorded in the audit trail.",
      );
      setDecisionNote("");
      await loadQueue();
      await loadDetail(selectedId);
    } catch (e) {
      setDetailError(staffError(e, "The decision could not be saved."));
    } finally {
      setDecisionBusy("");
    }
  };

  const saveSharing = async () => {
    setSharingBusy(true);
    setDetailError("");
    try {
      await api(`/admin/interviews/${selectedId}/sharing`, {
        method: "PATCH",
        body: { share_recording: shareRecording, share_integrity: shareIntegrity },
      });
      setNotice("Sharing updated. The company sees only what you allowed.");
      await loadDetail(selectedId);
    } catch (e) {
      setDetailError(String(e?.detail || e?.message || "").includes("honesty_review_required")
        ? "Review the honesty score in the Proctoring tab before sharing the integrity report with the company."
        : staffError(e, "Sharing could not be updated."));
    } finally {
      setSharingBusy(false);
    }
  };

  const sharingChoices = (
    <fieldset className="ai-share-choices">
      <legend>Share with the company</legend>
      <label className="ci-check-inline">
        <input type="checkbox" checked={shareRecording} onChange={(e) => setShareRecording(e.target.checked)} />
        Interview video
      </label>
      <label className="ci-check-inline">
        <input type="checkbox" checked={shareIntegrity} onChange={(e) => setShareIntegrity(e.target.checked)} />
        Integrity report (honesty score, confirmed flags and their snapshots)
      </label>
      <p className="cr-footnote">
        Nothing is shared unless you tick it. The integrity report needs a reviewed honesty score first. The
        baseline photo, dismissed flags and your flag notes are never shared.
      </p>
    </fieldset>
  );

  const turnDraft = (turn) => drafts[turn.turn_id] || { transcript: "", mark: "", note: "" };
  const editable = detail && ["submitted", "in_review"].includes(detail.status);

  return (
    <div className="ai-review">
      <div className="cr-page-heading">
        <div>
          <div className="cr-kicker">Human review gate</div>
          <h1>Voice AI interviews</h1>
          <p>
            Read the questions and transcripts, correct transcription typos and add optional
            human marks. The company sees nothing until you approve.
          </p>
        </div>
      </div>

      {notice && (
        <p className="success-note" role="status">
          {notice}
        </p>
      )}

      <div className="ai-review-layout">
        <section className="cr-panel ai-review-queue" aria-label="Interview review queue">
          <div className="cr-panel-head">
            <div>
              <h2>Queue</h2>
              <p>{items.length} interviews</p>
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              {STATUS_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {queueStatus === "loading" && <p className="cr-footnote">Loading…</p>}
          {queueError && (
            <p className="ci-error" role="alert">
              {queueError}
            </p>
          )}
          {queueStatus === "ready" && !items.length && (
            <p className="cr-muted-box">No interviews in this queue.</p>
          )}
          <ul className="ai-review-list">
            {items.map((row) => (
              <li key={row.invite_id}>
                <button
                  type="button"
                  className={selectedId === row.invite_id ? "active" : ""}
                  onClick={() => select(row.invite_id)}
                >
                  <span>
                    <strong>{row.candidate_name}</strong>
                    <small>
                      {row.job_title} · {row.company_name}
                    </small>
                  </span>
                  <span className="ai-review-list-meta">
                    <span>{row.answered}/{row.asked} answered</span>
                    <small>{stamp(row.submitted_at)}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="cr-panel ai-review-detail" aria-live="polite">
          {!selectedId && <p className="cr-muted-box">Select an interview from the queue.</p>}
          {selectedId && detailStatus === "loading" && <p className="cr-footnote">Loading interview…</p>}
          {selectedId && detailStatus === "error" && (
            <p className="ci-error" role="alert">
              {detailError}
            </p>
          )}

          {detail && detailStatus === "ready" && (
            <>
              <header className="ai-review-detail-head">
                <div>
                  <h2>{detail.candidate_name}</h2>
                  <p>
                    {detail.job_title} · {detail.company_name} ·{" "}
                    {detail.language === "bn-BD" ? "বাংলা" : "English"}
                  </p>
                  <p className="cr-footnote">
                    Submitted {stamp(detail.submitted_at)} · {detail.turns.length} turns ·
                    audio mode: {String(detail.audio_mode).replaceAll("_", " ")}
                  </p>
                  {detail.plan_source && (
                    <p className="cr-footnote">
                      Questions:{" "}
                      {detail.plan_source === "ai" || detail.plan_source === "mixed"
                        ? `${detail.plan_cv_used
                          ? "AI-planned from the candidate's CV and the job"
                          : "AI-planned from the job (no CV on file)"}${detail.plan_provider ? ` · written by ${detail.plan_provider === "deepseek" ? "DeepSeek (Groq fallback)" : detail.plan_provider}` : ""}${detail.plan_source === "mixed" ? " · some sections from templates" : ""}`
                        : detail.plan_source === "cv_template"
                          ? "CV-based templates (AI planner was unavailable)"
                          : "job-based templates (AI planner unavailable, no CV on file)"}
                    </p>
                  )}
                </div>
                <span
                  className={
                    "status-pill " +
                    (detail.status === "approved"
                      ? "status-valid"
                      : detail.status === "rejected"
                        ? "status-invalid"
                        : "status-review")
                  }
                >
                  {String(detail.status).replaceAll("_", " ")}
                </span>
              </header>

              <div className="ai-review-tabs" role="tablist" aria-label="Review sections">
                <button type="button" role="tab" aria-selected={tab === "interview"}
                        className={tab === "interview" ? "active" : ""}
                        onClick={() => setTab("interview")}>
                  Interview
                </button>
                <button type="button" role="tab" aria-selected={tab === "proctor"}
                        className={tab === "proctor" ? "active" : ""}
                        onClick={() => setTab("proctor")}>
                  Proctoring
                </button>
              </div>

              {tab === "proctor" && (
                <AdminProctorPanel inviteId={selectedId} onNotice={setNotice} />
              )}

              {tab === "interview" && (
                <>
              {detailError && (
                <p className="ci-error" role="alert">
                  {detailError}
                </p>
              )}

              <section className="ai-score-panel" aria-label="Scores">
                <div className="ai-score-box">
                  <span>AI draft score</span>
                  <strong>{detail.ai_score == null ? "—" : `${detail.ai_score}%`}</strong>
                  <small>
                    {detail.ai_eval_status === "done"
                      ? "Advisory only — never shown to the company"
                      : detail.ai_eval_status === "unavailable"
                        ? "AI provider unavailable — mark by hand"
                        : "Created when the interview is opened"}
                  </small>
                </div>
                <div className="ai-score-box human">
                  <span>{detail.final_score != null ? "Final score (released)" : "Your score so far"}</span>
                  <strong>
                    {detail.final_score != null
                      ? `${detail.final_score}%`
                      : detail.human_score == null ? "—" : `${detail.human_score}%`}
                  </strong>
                  <small>Average of the 1–5 marks. This is what the company sees.</small>
                  {detail.marks_summary && (
                    <small>
                      {detail.marks_summary.human ?? 0} human · {detail.marks_summary.ai_accepted ?? 0} AI draft accepted
                      {detail.marks_summary.unmarked ? ` · ${detail.marks_summary.unmarked} unmarked` : ""}
                    </small>
                  )}
                  {Number(detail.over_time_count) > 0 && (
                    <small>
                      {detail.over_time_count} {Number(detail.over_time_count) === 1 ? "answer" : "answers"} ran
                      past the {Math.round(Number(detail.time_limit_seconds || 180) / 60)}-minute limit
                    </small>
                  )}
                </div>
                {editable && (
                  <div className="ai-score-actions">
                    <button type="button" className="cr-outline-btn" disabled={Boolean(aiBusy)}
                            onClick={() => runAi("evaluate")}>
                      {aiBusy === "evaluate" ? "Evaluating…" : "Re-run AI draft"}
                    </button>
                    <button type="button" className="cr-outline-btn"
                            disabled={Boolean(aiBusy) || detail.ai_eval_status !== "done"}
                            onClick={() => runAi("accept")}>
                      {aiBusy === "accept" ? "Copying…" : "Use AI drafts for unmarked answers"}
                    </button>
                  </div>
                )}
              </section>

              <InterviewRecordingPlayer recording={detail.recording} />

              <ol className="ai-review-turns">
                {detail.turns.map((turn) => {
                  const draft = turnDraft(turn);
                  const answered = Boolean(turn.answered_at);
                  return (
                    <li key={turn.turn_id} id={`ai-turn-${turn.turn_id}`}
                        className={"ai-review-turn" + (unmarked && answered && turn.mark == null ? " needs-mark" : "")}>
                      <div className="ai-review-turn-head">
                        <strong>Q{turn.turn_no}</strong>
                        <span className="ci-source">
                          {turn.section_label || SOURCE_LABEL[turn.source] || String(turn.source).replaceAll("_", " ")}
                        </span>
                        <span className="cr-footnote">
                          Asked {stamp(turn.asked_at)} · Answered {stamp(turn.answered_at)} ·{" "}
                          {duration(turn.audio_ms)}
                        </span>
                        {turn.over_time && (
                          <span className="ai-turn-flag" title="The server-measured answer time went past the answer time limit plus its grace period. Advisory only.">
                            Over time
                          </span>
                        )}
                        {turn.mark != null && <MarkSourceBadge source={turn.mark_source} />}
                      </div>
                      <TurnTiming turn={turn} />
                      <p className="ci-question">{turn.question}</p>

                      {!answered ? (
                        <p className="cr-muted-box">The candidate did not answer this question.</p>
                      ) : (
                        <>
                          <label className="ai-review-field">
                            Transcript
                            <textarea
                              rows="4"
                              value={draft.transcript}
                              onChange={(e) =>
                                setDrafts((current) => ({
                                  ...current,
                                  [turn.turn_id]: { ...draft, transcript: e.target.value },
                                }))
                              }
                            />
                          </label>
                          {turn.original_transcript &&
                            turn.original_transcript !== draft.transcript && (
                              <details className="ai-review-original">
                                <summary>Original transcript (kept)</summary>
                                <p>{turn.original_transcript}</p>
                              </details>
                            )}
                          {turn.ai_mark != null && (
                            <div className="ai-draft-box">
                              <span className="ai-draft-mark">AI draft {turn.ai_mark} / 5</span>
                              <span>{turn.ai_rationale}</span>
                            </div>
                          )}
                          <div className="ai-review-mark-row">
                            <label>
                              Your mark
                              <select
                                value={draft.mark}
                                onChange={(e) =>
                                  setDrafts((current) => ({
                                    ...current,
                                    [turn.turn_id]: { ...draft, mark: e.target.value },
                                  }))
                                }
                              >
                                <option value="">No mark</option>
                                {[1, 2, 3, 4, 5].map((value) => (
                                  <option key={value} value={value}>
                                    {value} / 5
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="ai-review-note">
                              Reviewer note
                              <input
                                value={draft.note}
                                maxLength={2000}
                                onChange={(e) =>
                                  setDrafts((current) => ({
                                    ...current,
                                    [turn.turn_id]: { ...draft, note: e.target.value },
                                  }))
                                }
                              />
                            </label>
                            <button
                              type="button"
                              className="cr-outline-btn"
                              disabled={!editable || turnBusy === turn.turn_id}
                              onClick={() => saveTurn(turn)}
                            >
                              {turnBusy === turn.turn_id ? "Saving…" : "Save turn"}
                            </button>
                          </div>
                        </>
                      )}

                      {turn.audio_url ? (
                        <audio controls preload="none" src={turn.audio_url} className="ci-audio">
                          Your browser cannot play this audio.
                        </audio>
                      ) : (
                        <p className="cr-footnote">
                          {detail.audio_mode === "stored"
                            ? "Audio is no longer available for this answer."
                            : "Transcript-only deployment: no audio was stored."}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>

              {editable ? (
                <div className="ai-review-decision">
                  <h3>Review decision</h3>
                  <p className="cr-footnote">
                    Approve releases the Q/A pairs, your marks, the final score and your note to
                    the company. If some answers are unmarked you will be asked to mark them or to
                    explicitly accept their AI draft marks; accepted drafts are labelled
                    “AI draft accepted” for the company. A redo is allowed once.
                  </p>
                  {unmarkedTurns.length > 0 && !unmarked && (
                    <p className="cr-footnote">
                      {unmarkedTurns.length} answered {unmarkedTurns.length === 1 ? "question has" : "questions have"} no mark yet.
                    </p>
                  )}
                  {sharingChoices}
                  <label>
                    Reason / note (required for redo or reject)
                    <textarea
                      rows="3"
                      value={decisionNote}
                      maxLength={3000}
                      onChange={(e) => setDecisionNote(e.target.value)}
                    />
                  </label>
                  <div className="ai-review-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={Boolean(decisionBusy)}
                      onClick={() => decide("approve")}
                    >
                      {decisionBusy === "approve" ? "Approving…" : "Approve & release"}
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      disabled={Boolean(decisionBusy)}
                      onClick={() => decide("redo")}
                    >
                      {decisionBusy === "redo" ? "Saving…" : "Request redo"}
                    </button>
                    <button
                      type="button"
                      className="btn danger"
                      disabled={Boolean(decisionBusy)}
                      onClick={() => decide("reject")}
                    >
                      {decisionBusy === "reject" ? "Saving…" : "Reject"}
                    </button>
                  </div>
                  {unmarked && (
                    <div className="ai-unmarked" role="alert">
                      <strong>
                        {unmarked.count} {unmarked.count === 1 ? "answer is" : "answers are"} not marked
                      </strong>
                      <p>
                        The released score is the average of the marks. Mark the remaining answers
                        yourself, or accept the AI draft marks for exactly those answers. Accepted
                        drafts are shown to the company as “AI draft accepted”, never as your own marks.
                      </p>
                      <div className="ai-review-actions">
                        <button type="button" className="btn ghost" onClick={goMarkUnmarked}>
                          Go mark them
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={Boolean(decisionBusy)}
                          onClick={() => decide("approve", { acceptAiDrafts: true })}
                        >
                          {decisionBusy === "approve" ? "Approving…" : "Accept AI draft marks for unmarked answers"}
                        </button>
                        <button type="button" className="cr-text-btn" onClick={() => setUnmarked(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="ai-review-decision">
                  <h3>Decision history</h3>
                  {(detail.reviews || []).length ? (
                    <ul className="ai-review-history">
                      {detail.reviews.map((review, index) => (
                        <li key={index}>
                          <strong>{String(review.decision).replaceAll("_", " ")}</strong>
                          <span>{stamp(review.created_at)}</span>
                          {review.note && <p>{review.note}</p>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="cr-footnote">No decision recorded.</p>
                  )}
                  {detail.status === "approved" && (
                    <>
                      {sharingChoices}
                      <button type="button" className="btn ghost sm" disabled={sharingBusy} onClick={saveSharing}>
                        {sharingBusy ? "Saving…" : "Save sharing"}
                      </button>
                    </>
                  )}
                </div>
              )}
                </>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
