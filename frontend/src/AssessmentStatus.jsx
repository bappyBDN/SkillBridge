import { DICT, useFormat, useLangValue } from "./i18n.js";

const fill = (text, vars = {}) => String(text ?? "").replace(/\{(\w+)\}/g, (_, name) => (vars[name] ?? ""));
const TRUST_LABELS = new Set(["High", "Medium", "Needs review"]);

/**
 * Review progress for one assessment. The honesty outcome is shown as the
 * advisory trust label (High / Medium / Needs review), never as a number.
 */
export default function AssessmentStatus({ publication, objective, onRefresh }) {
  const lang = useLangValue();
  const format = useFormat();
  if (!publication) return null;
  const S = DICT[lang]?.assessmentStatus || DICT.en.assessmentStatus;
  const s = (key, vars) => fill(S[key] ?? DICT.en.assessmentStatus[key] ?? key, vars);
  const statusText = (value) => {
    if (!value) return s("pending");
    const key = `status_${value}`;
    return S[key] ?? DICT.en.assessmentStatus[key] ?? String(value).replaceAll("_", " ");
  };
  const honesty = publication.honesty;
  const trust = TRUST_LABELS.has(honesty?.trust_label) ? honesty.trust_label : null;
  const steps = [
    ["responseEvaluation", publication.pending_evaluations === 0, publication.pending_evaluations ? s("marksAwait", { n: format.number(publication.pending_evaluations) }) : s("checksComplete")],
    ["academicReview", publication.academic_status === "approved", statusText(publication.academic_status)],
    ["honestyReview", publication.honesty_status === "approved", statusText(publication.honesty_status)],
    ["learningPassport", publication.ready, publication.ready ? s("releasedTogether") : s("lockedUntil")],
  ];
  return <section className={`assessment-status ${publication.ready ? "is-ready" : "is-pending"}`} aria-label={s("ariaLabel")}>
    <div className="assessment-status-head"><div><small>{s("workflow")}</small><h3>{S[`stage_${publication.stage}`] || s("stageDefault")}</h3></div>{onRefresh && <button type="button" className="btn ghost sm" onClick={onRefresh}>{s("refresh")}</button>}</div>
    {!publication.ready && <p>{s("explainer")}</p>}
    {objective?.mcq_questions > 0 && !publication.ready && <div className="assessment-objective"><strong>{objective.mcq_score != null ? format.number(objective.mcq_score) : "—"}%</strong><span>{s("mcqOnly", { n: format.number(objective.mcq_questions) })}<br /><small>{s("provisional")}</small></span></div>}
    <ol>{steps.map(([key, done, detail]) => <li key={key} className={done ? "done" : "waiting"}><span aria-hidden="true">{done ? "✓" : "○"}</span><div><b>{s(key)}</b><small>{detail}</small></div></li>)}</ol>
    {honesty && <p className="assessment-honesty-note">{s("honestyLabel")} <b>{honesty.status === "approved" ? (trust ? s("trustReviewed", { label: s(`trust_${trust}`) }) : s("reviewed")) : s("pendingHuman")}</b>. {s("advisory")}</p>}
  </section>;
}
