import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api } from "./api.js";
import { errorCode, staffError } from "./interviewErrors.js";
import { formatMeetingTime, isoToLocalInput, localInputToIso } from "./interviewMedia.js";

const MAX_CUSTOM = 5;
const MAX_CUSTOM_CHARS = 500;
const PLANNED_QUESTIONS = 12;

let customKey = 0;
function newCustom(text = "", mustAsk = false) {
  customKey += 1;
  return { key: `q${customKey}`, text, must_ask: mustAsk };
}

function utcOffsetLabel() {
  const offset = -new Date().getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** Problems with the company's own questions, by row key. */
function validateCustom(items) {
  const problems = {};
  const seen = new Map();
  items.forEach((item) => {
    const text = item.text.trim();
    if (!text) problems[item.key] = "Write the question, or remove this row.";
    else if (text.length < 3) problems[item.key] = "A question needs at least 3 characters.";
    const norm = text.toLowerCase().replace(/\s+/g, " ");
    if (norm && seen.has(norm)) problems[item.key] = "This question is already in the list.";
    if (norm) seen.set(norm, item.key);
  });
  return problems;
}

function toPayload(items) {
  return items.map((item) => ({
    text: item.text.trim().slice(0, MAX_CUSTOM_CHARS),
    must_ask: Boolean(item.must_ask),
  }));
}

function fromServer(questions) {
  return [...(questions || [])]
    .sort((a, b) => Number(a.position || 0) - Number(b.position || 0))
    .map((item) => newCustom(String(item.text || ""), Boolean(item.must_ask)));
}

/**
 * Company interview setup: manual/Zoom details or an AI interview schedule,
 * including the company's own questions (must-ask or optional) that the AI
 * interviewer reads to the candidate. The questions can be added, edited,
 * reordered and removed until the candidate starts the interview; after that
 * they are locked (server: 409 interview_already_started). A human reviews the
 * result before the company can read it.
 *
 * Native <dialog> + showModal(): focus moves in, the page behind is inert,
 * Escape closes, and focus returns to the opener.
 */
export default function CompanyInterviewModal({ application, onClose, onSaved }) {
  const appId = application?.application_id;
  const titleId = useId();
  const dialogRef = useRef(null);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState("ai");
  const [zoom, setZoom] = useState({ meeting_url: "", scheduled_at: "", note: "" });
  const [liveSaved, setLiveSaved] = useState(null);
  const [live, setLive] = useState({ scheduled_at: "", note: "", language: "en-US" });
  const [ai, setAi] = useState({
    deadline_days: 1,
    language: "en-US",
    topics_count: 5,
    max_questions: PLANNED_QUESTIONS,
    proctoring_level: "standard",
    gaze_enabled: true,
  });
  const [custom, setCustom] = useState([]);
  const [showProblems, setShowProblems] = useState(false);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = typeof document !== "undefined" ? document.activeElement : null;
    if (dialog) {
      if (typeof dialog.showModal === "function") {
        try {
          if (!dialog.open) dialog.showModal();
        } catch {
          dialog.setAttribute("open", "");
        }
      } else {
        dialog.setAttribute("open", "");
      }
    }
    return () => {
      try {
        if (dialog?.open && typeof dialog.close === "function") dialog.close();
      } catch {
        /* ignore */
      }
      if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api(`/company/applications/${appId}`)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        const summary = data.interview || {};
        if (summary.live) {
          setLive({
            scheduled_at: isoToLocalInput(summary.live.scheduled_at),
            note: summary.live.note || "",
            language: summary.live.language || "en-US",
          });
          setMethod("live");
        } else if (summary.zoom) {
          setZoom({
            meeting_url: summary.zoom.meeting_url || "",
            scheduled_at: isoToLocalInput(summary.zoom.scheduled_at),
            note: summary.zoom.note || "",
          });
          setMethod("zoom");
        } else if (summary.invite) {
          setMethod("ai");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(staffError(e, "Could not load this application."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [appId]);

  const interview = detail?.interview || {};
  const existingInvite = interview.invite || null;
  const activeInvite =
    existingInvite && !["rejected", "expired"].includes(existingInvite.status)
      ? existingInvite
      : null;
  const previousZoomTime = interview.zoom?.scheduled_at || "";
  const unconvertedZoomTime = previousZoomTime && !isoToLocalInput(previousZoomTime);

  const setField = (key, value) => setAi((current) => ({ ...current, [key]: value }));
  const problemCount = Object.keys(validateCustom(custom)).length;

  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    if (method === "ai" && problemCount) {
      setShowProblems(true);
      setError("Fix the highlighted questions before creating the interview.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      let body;
      if (method === "live") {
        body = { method: "live", ...live, scheduled_at: localInputToIso(live.scheduled_at) };
      } else if (method === "zoom") {
        // Stored with the time-zone offset so everyone sees the same instant.
        body = { method: "zoom", ...zoom, scheduled_at: localInputToIso(zoom.scheduled_at) };
      } else {
        body = { method: "ai", ...ai, custom_questions: toPayload(custom) };
      }
      const saved = await api(`/company/applications/${appId}/interview`, { method: "POST", body });
      if (method === "live" && saved?.room_path) {
        setLiveSaved(saved);
        onSaved?.();
        return;
      }
      onSaved?.();
      onClose?.();
    } catch (e) {
      setError(staffError(e, "The interview could not be saved. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="ci-modal"
      aria-labelledby={titleId}
      aria-modal="true"
      onCancel={(event) => {
        // Escape: close unless a save is in flight.
        event.preventDefault();
        if (!busyRef.current) closeRef.current?.();
      }}
      onKeyDown={(event) => {
        // Fallback for browsers without showModal (no native Escape handling).
        if (event.key === "Escape" && typeof dialogRef.current?.showModal !== "function" && !busyRef.current) {
          closeRef.current?.();
        }
      }}
    >
      <div className="ci-modal-shell">
        <header className="ci-modal-head">
          <div>
            <span className="eyebrow">Interview setup</span>
            <h2 id={titleId}>{application?.candidate_name || "Candidate"}</h2>
            <p>{application?.job_title || "Role"}</p>
          </div>
          <button type="button" className="cr-text-btn" onClick={onClose} aria-label="Close interview setup">
            ✕
          </button>
        </header>

        {loading && <p className="cr-footnote" role="status">Loading…</p>}
        {error && (
          <p className="ci-error" role="alert">
            {error}
          </p>
        )}

        {!loading && activeInvite && (
          <div className="ci-existing">
            <strong>
              AI interview already created · {String(activeInvite.status).replaceAll("_", " ")}
            </strong>
            <p>
              {activeInvite.language === "bn-BD" ? "বাংলা" : "English"} ·{" "}
              {activeInvite.max_questions} questions ·{" "}
              {activeInvite.result_available
                ? "results released to your workspace"
                : "awaiting platform admin review"}
            </p>
            <ExistingQuestions
              appId={appId}
              idBase={titleId}
              language={activeInvite.language}
              onBusy={setBusy}
            />
            <p className="cr-footnote">
              You can read the answers from the applicant page only after a human reviewer
              approves them.
            </p>
            <button type="button" className="cr-outline-btn" onClick={onClose}>
              Close
            </button>
          </div>
        )}

        {liveSaved && (
          <div className="ci-live-saved" role="status">
            <p>
              <strong>Live interview scheduled</strong> for {formatMeetingTime(liveSaved.scheduled_at)}.
              The candidate was notified and will find a Join button on their Applications page.
            </p>
            <div className="ci-modal-actions">
              <button type="button" className="btn ghost" onClick={onClose}>Close</button>
              <a className="btn" href={liveSaved.room_path} onClick={onClose}>Open interview room</a>
            </div>
          </div>
        )}

        {!loading && !activeInvite && !liveSaved && (
          <form onSubmit={submit} className="ci-form" noValidate={method === "ai"}>
            <fieldset className="ci-methods">
              <legend>Interview method</legend>
              <label className={method === "ai" ? "selected" : ""}>
                <input
                  type="radio"
                  name="method"
                  value="ai"
                  checked={method === "ai"}
                  onChange={() => setMethod("ai")}
                />
                <span>
                  <strong>AI interview</strong>
                  <small>
                    Spoken questions, transcript and optional audio. Human review before you
                    can read the answers.
                  </small>
                </span>
              </label>
              <label className={method === "zoom" ? "selected" : ""}>
                <input
                  type="radio"
                  name="method"
                  value="zoom"
                  checked={method === "zoom"}
                  onChange={() => setMethod("zoom")}
                />
                <span>
                  <strong>Manual / Zoom</strong>
                  <small>Add a meeting link and time. A human runs the interview.</small>
                </span>
              </label>
              <label className={method === "live" ? "selected" : ""}>
                <input
                  type="radio"
                  name="method"
                  value="live"
                  checked={method === "live"}
                  onChange={() => setMethod("live")}
                />
                <span>
                  <strong>Built-in live video interview</strong>
                  <small>
                    A private 1-on-1 video room on TalentForge with screen sharing, a live
                    transcript and advisory proctoring alerts. No external link needed.
                  </small>
                </span>
              </label>
            </fieldset>

            {method === "live" ? (
              <div className="ci-grid">
                <label>
                  Scheduled at ({utcOffsetLabel()})
                  <input
                    type="datetime-local"
                    required
                    value={live.scheduled_at}
                    onChange={(e) => setLive({ ...live, scheduled_at: e.target.value })}
                  />
                </label>
                <label>
                  Default transcript language
                  <select value={live.language} onChange={(e) => setLive({ ...live, language: e.target.value })}>
                    <option value="en-US">English</option>
                    <option value="bn-BD">বাংলা (Bangla)</option>
                  </select>
                </label>
                <label className="ci-span-2">
                  Note for the candidate
                  <textarea
                    rows="2"
                    value={live.note}
                    onChange={(e) => setLive({ ...live, note: e.target.value })}
                    placeholder="What to prepare, how long it takes…"
                  />
                </label>
                <p className="cr-footnote ci-span-2">
                  Only you (as the interviewer) and this candidate can open the room. Video is
                  peer-to-peer and never recorded; the transcript and proctoring log are saved to
                  this application. Proctoring alerts are advisory and never reject a candidate.
                  Works best in a current Chrome or Edge on a computer.
                </p>
              </div>
            ) : method === "zoom" ? (
              <div className="ci-grid">
                <label className="ci-span-2">
                  Meeting URL
                  <input
                    type="url"
                    required
                    placeholder="https://zoom.us/j/…"
                    value={zoom.meeting_url}
                    onChange={(e) => setZoom({ ...zoom, meeting_url: e.target.value })}
                  />
                </label>
                <label>
                  Scheduled at ({utcOffsetLabel()})
                  <input
                    type="datetime-local"
                    required
                    value={zoom.scheduled_at}
                    onChange={(e) => setZoom({ ...zoom, scheduled_at: e.target.value })}
                  />
                </label>
                <p className="cr-footnote ci-span-2">
                  Saved with your time zone, so the candidate sees the same moment in theirs.
                  {unconvertedZoomTime && ` Previously saved as “${formatMeetingTime(previousZoomTime)}”; please pick the date and time again.`}
                </p>
                <label className="ci-span-2">
                  Note for the candidate
                  <textarea
                    rows="2"
                    value={zoom.note}
                    onChange={(e) => setZoom({ ...zoom, note: e.target.value })}
                    placeholder="What to prepare, who will join…"
                  />
                </label>
              </div>
            ) : (
              <>
                <div className="ci-grid">
                  <label>
                    Deadline
                    <select
                      value={ai.deadline_days}
                      onChange={(e) => setField("deadline_days", Number(e.target.value))}
                    >
                      <option value={1}>1 day</option>
                      <option value={2}>2 days</option>
                      <option value={3}>3 days</option>
                    </select>
                  </label>
                  <label>
                    Interview language
                    <select
                      value={ai.language}
                      onChange={(e) => setField("language", e.target.value)}
                    >
                      <option value="en-US">English</option>
                      <option value="bn-BD">বাংলা</option>
                    </select>
                  </label>
                  <label>
                    Proctoring
                    <select
                      value={ai.proctoring_level}
                      onChange={(e) => setField("proctoring_level", e.target.value)}
                    >
                      <option value="standard">Standard: camera + full screen (recommended)</option>
                      <option value="strict">Strict: standard + entire-screen sharing</option>
                      <option value="light">Light: browser events only, no camera</option>
                      <option value="off">Off</option>
                    </select>
                  </label>
                  <label className="ci-check">
                    <input
                      type="checkbox"
                      checked={ai.gaze_enabled}
                      disabled={ai.proctoring_level === "off" || ai.proctoring_level === "light"}
                      onChange={(e) => setField("gaze_enabled", e.target.checked)}
                    />
                    Gaze check (can be turned off per candidate as an accommodation)
                  </label>
                </div>
                <div className="ci-structure">
                  <strong>{PLANNED_QUESTIONS} planned questions, asked in this order</strong>
                  <ol>
                    <li>1 introduction (“Please introduce yourself”)</li>
                    <li>3 questions about this job circular</li>
                    <li>2 questions about the candidate&apos;s own CV</li>
                    <li>2 project scenarios (“what if…” about their own projects)</li>
                    <li>2 fundamentals of the role</li>
                    <li>2 critical-thinking questions</li>
                  </ol>
                  <p className="cr-footnote">
                    The AI may ask a short follow-up on an answer within this plan. Flags are
                    advisory and reviewed by a person; the candidate sees the proctoring level
                    before starting. Your own questions below are added to these.
                  </p>
                </div>

                <CustomQuestionsEditor
                  idBase={titleId}
                  items={custom}
                  setItems={setCustom}
                  language={ai.language}
                  showProblems={showProblems}
                />
              </>
            )}

            <div className="ci-modal-actions">
              <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn" disabled={busy}>
                {busy ? "Saving…" : method === "ai" ? "Create AI interview" : method === "live" ? "Schedule live interview" : "Save meeting details"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}

/**
 * The company's questions for an interview that already exists:
 * GET/PUT /company/applications/{id}/interview/questions. Editable until the
 * candidate starts; read-only (with the reason) afterwards.
 */
function ExistingQuestions({ appId, idBase, language, onBusy }) {
  const [state, setState] = useState({ loading: true, editable: false, max: MAX_CUSTOM, unsupported: false });
  const [items, setItems] = useState([]);
  const [saved, setSaved] = useState([]);
  const [showProblems, setShowProblems] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const apply = useCallback((data) => {
    const loaded = fromServer(data?.questions);
    setItems(loaded);
    setSaved(toPayload(loaded));
    setState({
      loading: false,
      editable: Boolean(data?.editable),
      max: Number(data?.max_custom_questions) || MAX_CUSTOM,
      unsupported: false,
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    api(`/company/applications/${appId}/interview/questions`)
      .then((data) => { if (!cancelled) apply(data); })
      .catch((e) => {
        if (cancelled) return;
        // Older server without the endpoint: show the locked explanation only.
        setState({ loading: false, editable: false, max: MAX_CUSTOM, unsupported: e?.status === 404 || e?.status === 405 });
        if (e?.status !== 404 && e?.status !== 405) {
          setError(staffError(e, "Your questions could not be loaded."));
        }
      });
    return () => { cancelled = true; };
  }, [appId, apply]);

  const problems = validateCustom(items);
  const dirty = JSON.stringify(toPayload(items)) !== JSON.stringify(saved);

  const save = async () => {
    if (saving) return;
    if (Object.keys(problems).length) {
      setShowProblems(true);
      setError("Fix the highlighted questions before saving.");
      return;
    }
    setSaving(true);
    onBusy?.(true);
    setError("");
    setMessage("");
    try {
      const data = await api(`/company/applications/${appId}/interview/questions`, {
        method: "PUT",
        body: { questions: toPayload(items) },
      });
      apply(data);
      setShowProblems(false);
      setMessage("Saved. The AI will ask these questions.");
    } catch (e) {
      if (errorCode(e) === "interview_already_started") {
        // The candidate started meanwhile: show the locked list as stored.
        setState((current) => ({ ...current, editable: false }));
        api(`/company/applications/${appId}/interview/questions`)
          .then((data) => apply({ ...data, editable: false }))
          .catch(() => setItems(fromServer(saved.map((item, position) => ({ ...item, position })))));
      }
      setError(staffError(e, "Your questions could not be saved. Please try again."));
    } finally {
      setSaving(false);
      onBusy?.(false);
    }
  };

  if (state.loading) return <p className="cr-footnote" role="status">Loading your questions…</p>;

  if (!state.editable) {
    return (
      <div className="ci-custom">
        <p className="cr-footnote">
          {state.unsupported
            ? "Your own questions are fixed for this interview."
            : "The candidate has started (or the interview is closed), so your questions are locked: the candidate gets exactly the interview that was set up."}
        </p>
        {error && <p className="ci-error" role="alert">{error}</p>}
        {items.length > 0 && (
          <ol className="ci-locked-questions">
            {items.map((item) => (
              <li key={item.key}>
                <span>{item.text}</span>
                <span className={"ci-q-badge " + (item.must_ask ? "must" : "optional")}>
                  {item.must_ask ? "Must ask" : "Optional"}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    );
  }

  return (
    <>
      <CustomQuestionsEditor
        idBase={`${idBase}-existing`}
        items={items}
        setItems={setItems}
        language={language}
        showProblems={showProblems}
        max={state.max}
      />
      {error && <p className="ci-error" role="alert">{error}</p>}
      {message && !dirty && <p className="cr-footnote" role="status">{message}</p>}
      <div className="ci-modal-actions">
        <button type="button" className="btn" disabled={saving || !dirty} onClick={save}>
          {saving ? "Saving…" : "Save questions"}
        </button>
      </div>
    </>
  );
}

/** Add / edit / reorder / remove the company's own questions. */
function CustomQuestionsEditor({ idBase, items, setItems, language, showProblems, max = MAX_CUSTOM }) {
  const problems = validateCustom(items);
  const mustCount = items.filter((item) => item.must_ask).length;
  const optionalCount = items.length - mustCount;
  const update = (key, patch) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  const move = (index, delta) =>
    setItems((list) => {
      const target = index + delta;
      if (target < 0 || target >= list.length) return list;
      const next = [...list];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  return (
    <section className="ci-custom" aria-labelledby={`${idBase}-custom`}>
      <div className="ci-custom-head">
        <div>
          <strong id={`${idBase}-custom`}>Your own questions (optional, up to {max})</strong>
          <p className="cr-footnote">
            The AI interviewer reads each question aloud to the candidate exactly as you write
            it, in the interview language ({language === "bn-BD" ? "Bangla" : "English"}), and
            records the answer for human review. <b>Must ask</b> questions are spread through the
            interview at positions set by the platform (never before the introduction).{" "}
            <b>Optional</b> questions come at the end, after the planned questions, in the order
            listed here. You can add, edit, reorder and remove them until the candidate starts
            the interview; after that they are locked.
          </p>
        </div>
        <button
          type="button"
          className="cr-outline-btn"
          disabled={items.length >= max}
          onClick={() => setItems((list) => [...list, newCustom()])}
        >
          Add question
        </button>
      </div>
      {items.length > 0 && (
        <p className="cr-footnote" role="status">
          {items.length} of {max} · {mustCount} must ask · {optionalCount} optional ·
          {" "}{PLANNED_QUESTIONS + items.length} questions in total
        </p>
      )}
      <ol className="ci-custom-list">
        {items.map((item, index) => {
          const problem = showProblems ? problems[item.key] : "";
          const fieldId = `${idBase}-${item.key}`;
          return (
            <li className={"ci-custom-row" + (problem ? " has-error" : "")} key={item.key}>
              <label className="ci-custom-text" htmlFor={fieldId}>
                <span>Question {index + 1}</span>
                <textarea
                  id={fieldId}
                  rows="2"
                  value={item.text}
                  maxLength={MAX_CUSTOM_CHARS}
                  placeholder="For example: Tell us about a time you handled a difficult customer."
                  aria-invalid={problem ? "true" : undefined}
                  aria-describedby={problem ? `${fieldId}-err` : undefined}
                  onChange={(e) => update(item.key, { text: e.target.value })}
                />
                <small className="ci-counter">{item.text.length}/{MAX_CUSTOM_CHARS}</small>
                {problem && <small className="ci-field-error" id={`${fieldId}-err`}>{problem}</small>}
              </label>
              <fieldset className="ci-ask-mode">
                <legend className="sb-sr-only">How the AI uses question {index + 1}</legend>
                <label className={item.must_ask ? "selected" : ""}>
                  <input
                    type="radio"
                    name={`${fieldId}-mode`}
                    checked={item.must_ask}
                    onChange={() => update(item.key, { must_ask: true })}
                  />
                  Must ask
                </label>
                <label className={!item.must_ask ? "selected" : ""}>
                  <input
                    type="radio"
                    name={`${fieldId}-mode`}
                    checked={!item.must_ask}
                    onChange={() => update(item.key, { must_ask: false })}
                  />
                  Optional
                </label>
              </fieldset>
              <div className="ci-custom-tools">
                <button type="button" className="cr-text-btn" disabled={index === 0}
                        onClick={() => move(index, -1)}
                        aria-label={`Move question ${index + 1} up`}>
                  ↑
                </button>
                <button type="button" className="cr-text-btn" disabled={index === items.length - 1}
                        onClick={() => move(index, 1)}
                        aria-label={`Move question ${index + 1} down`}>
                  ↓
                </button>
                <button
                  type="button"
                  className="cr-text-btn"
                  onClick={() => setItems((list) => list.filter((entry) => entry.key !== item.key))}
                  aria-label={`Remove question ${index + 1}`}
                >
                  Remove
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      {!items.length && (
        <p className="cr-muted-box">
          No questions of your own yet. The AI asks the {PLANNED_QUESTIONS} planned questions only.
        </p>
      )}
    </section>
  );
}
