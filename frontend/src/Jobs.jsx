/**
 * Candidate job marketplace: compact job cards (IS-08), a job details page
 * with its own URL (IS-09) and a public, shareable job page. Expired or
 * closed jobs never appear in the list and their links show "This job is no
 * longer available" for everyone (IS-10, IS-11): the server answers 410.
 */
import { useCallback, useEffect, useState } from "react";
import { api, getToken } from "./api.js";
import { currentErrorText, useLangValue } from "./i18n.js";
import { WorkspaceIcon } from "./WorkspaceUI.jsx";
import { formatDate, formatNumber } from "./format.js";
import { jobShareUrl, rememberRouteForLogin, workspaceHash } from "./workspaceRoute.js";
import { BRAND, BrandMark } from "./brand.jsx";

const EMPLOYMENT_TYPES = ["Internship", "Full-time", "Part-time", "Contract", "Temporary"];
const DAY = 86400;

/** "BDT 40,000–60,000", "From BDT 40,000", or "" when not disclosed. */
export function salaryText(job, lang = "en") {
  const currency = job?.salary_currency || "";
  const min = Number.isFinite(Number(job?.salary_min)) && job?.salary_min !== null && job?.salary_min !== "" ? Number(job.salary_min) : null;
  const max = Number.isFinite(Number(job?.salary_max)) && job?.salary_max !== null && job?.salary_max !== "" ? Number(job.salary_max) : null;
  const n = (value) => formatNumber(value, lang);
  if (min != null && max != null) return min === max ? `${currency} ${n(min)}` : `${currency} ${n(min)}–${n(max)}`;
  if (min != null) return `From ${currency} ${n(min)}`;
  if (max != null) return `Up to ${currency} ${n(max)}`;
  return "";
}

/** Deadline label and urgency: { text, tone } or null when the job has no deadline. */
export function deadlineInfo(job, lang = "en", now = Date.now() / 1000) {
  if (!job?.deadline) return null;
  const date = formatDate(`${job.deadline.slice(0, 10)}T12:00:00`, lang);
  const closes = Number(job.closes_at) || 0;
  if (!closes) return { text: `Apply by ${date}`, tone: "" };
  const left = closes - now;
  if (left < 0) return { text: `Closed on ${date}`, tone: "closed" };
  const days = Math.floor(left / DAY);
  const when = days === 0 ? "closes today" : days === 1 ? "1 day left" : `${days} days left`;
  return { text: `Apply by ${date} · ${when}`, tone: days <= 3 ? "soon" : "" };
}

function JobFacts({ job, lang }) {
  const salary = salaryText(job, lang);
  const deadline = deadlineInfo(job, lang);
  return (
    <ul className="job-facts" aria-label="Key details">
      {job.location && <li><WorkspaceIcon name="location" size={14} /><span>{job.location}</span></li>}
      {job.employment_type && <li><span>{job.employment_type}</span></li>}
      {job.work_mode && <li><span>{job.work_mode}</span></li>}
      <li className={salary ? "job-fact-salary" : "job-fact-muted"}><span>{salary || "Salary not disclosed"}</span></li>
      {deadline && <li className={"job-fact-deadline " + deadline.tone}><span>{deadline.text}</span></li>}
    </ul>
  );
}

function SkillTags({ skills, limit = 5 }) {
  const list = (skills || []).filter(Boolean);
  if (!list.length) return null;
  const shown = limit ? list.slice(0, limit) : list;
  return (
    <div className="job-skill-tags">
      {shown.map((skill) => <span key={skill}>{skill}</span>)}
      {list.length > shown.length && <span className="job-skill-more">+{list.length - shown.length}</span>}
    </div>
  );
}

async function copyJobLink(jobId) {
  const url = jobShareUrl(jobId);
  if (!navigator.clipboard) throw new Error("Copy this link: " + url);
  await navigator.clipboard.writeText(url);
}

/** Find jobs: short, equal-height cards. Clicking a card opens its details page. */
export function CandidateJobs({ onOpen }) {
  const lang = useLangValue();
  const [jobs, setJobs] = useState([]);
  const [apps, setApps] = useState([]);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("All");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    try {
      const [j, a] = await Promise.all([api("/jobs"), api("/applications/mine")]);
      setJobs(j.items || []);
      setApps(a.items || []);
      setError("");
    } catch (e) {
      setError(currentErrorText(e) || "Could not load jobs");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  const applied = new Set(apps.map((a) => a.job_id));
  const needle = search.trim().toLowerCase();
  const filtered = jobs.filter(
    (j) =>
      (kind === "All" || j.employment_type === kind) &&
      [j.title, j.summary, j.company_name, j.location, ...(j.skills || [])].join(" ").toLowerCase().includes(needle),
  );
  if (loading) return <div className="portal-panel" role="status">Loading jobs…</div>;
  return (
    <section>
      <div className="job-filters">
        <input aria-label="Search jobs" value={search} onChange={(e) => setSearch(e.target.value)}
               placeholder="Search title, company, location or skill…" />
        <select aria-label="Employment type" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option>All</option>
          {EMPLOYMENT_TYPES.map((x) => <option key={x}>{x}</option>)}
        </select>
      </div>
      {error && <p className="err" role="alert">{error} <button type="button" className="cr-text-btn" onClick={load}>Retry</button></p>}
      <p className="job-count muted" aria-live="polite">{filtered.length} open {filtered.length === 1 ? "role" : "roles"}</p>
      <div className="job-grid">
        {filtered.map((j) => (
          <article className="job-card" key={j.id}>
            <div className="job-card-top">
              <span className="job-icon" aria-hidden="true"><WorkspaceIcon name="jobs" size={18} /></span>
              {j.is_mock && <span className="chip chip-mock">MOCK DATA</span>}
              {applied.has(j.id) && <span className="status-pill status-valid">Applied</span>}
            </div>
            <h3>
              <a href={workspaceHash("candidate", "jobs", j.id)} className="job-card-link"
                 onClick={(event) => { event.preventDefault(); onOpen(j.id); }}>
                {j.title}
              </a>
            </h3>
            <p className="job-company">{j.company_name}</p>
            <JobFacts job={j} lang={lang} />
            {j.summary && <p className="job-summary">{j.summary}</p>}
            <SkillTags skills={j.skills} />
            <div className="job-card-actions">
              <button type="button" className="btn" onClick={() => onOpen(j.id)}>View details</button>
            </div>
          </article>
        ))}
      </div>
      {!filtered.length && !error && (
        <div className="empty-state">
          <h3>No matching jobs</h3>
          <p>{jobs.length ? "Try another search term or filter." : "There are no open roles right now. Check back soon."}</p>
        </div>
      )}
    </section>
  );
}

function useJob(jobId) {
  const [state, setState] = useState({ status: "loading", job: null, error: "" });
  const load = useCallback(async () => {
    setState((current) => ({ ...current, status: "loading" }));
    try {
      const job = await api("/jobs/" + encodeURIComponent(jobId));
      setState({ status: "ready", job, error: "" });
    } catch (e) {
      const status = e?.status === 410 ? "gone" : e?.status === 404 ? "missing" : "error";
      setState({ status, job: null, error: currentErrorText(e) || "Could not load this job." });
    }
  }, [jobId]);
  useEffect(() => { load(); }, [load]);
  // A page left open past the deadline closes too: reload at closing time so
  // the server's 410 replaces the Apply button.
  const closesAt = Number(state.job?.closes_at) || 0;
  useEffect(() => {
    if (state.status !== "ready" || !closesAt) return undefined;
    const wait = closesAt * 1000 - Date.now() + 1000;
    if (wait > 2147483647) return undefined;
    const timer = setTimeout(load, Math.max(0, wait));
    return () => clearTimeout(timer);
  }, [state.status, closesAt, load]);
  return { ...state, reload: load };
}

function JobUnavailable({ status, error, onBack, backLabel, onRetry }) {
  return (
    <section className="portal-panel job-unavailable" role="status">
      <span className="job-icon" aria-hidden="true"><WorkspaceIcon name="jobs" size={20} /></span>
      <h1>{status === "gone" ? "This job is no longer available" : status === "missing" ? "Job not found" : "This job could not be loaded"}</h1>
      <p className="muted">
        {status === "gone"
          ? "The application deadline has passed or the employer closed this role, so it is not accepting applications."
          : status === "missing"
            ? "The link may be mistyped, or the job was removed."
            : error}
      </p>
      <div className="row">
        {onBack && <button type="button" className="btn" onClick={onBack}>{backLabel}</button>}
        {status === "error" && <button type="button" className="btn ghost" onClick={onRetry}>Try again</button>}
      </div>
    </section>
  );
}

function JobBody({ job, lang, actions, notice, error }) {
  return (
    <article className="job-detail">
      <header className="job-detail-head portal-panel">
        <div className="job-card-top">
          <span className="job-icon" aria-hidden="true"><WorkspaceIcon name="jobs" size={20} /></span>
          {job.is_mock && <span className="chip chip-mock">MOCK DATA</span>}
        </div>
        <h1>{job.title}</h1>
        <p className="job-company">{job.company_name}</p>
        <JobFacts job={job} lang={lang} />
        <div className="job-detail-actions">{actions}</div>
        <div aria-live="polite">
          {notice && <p className="success-note" role="status">{notice}</p>}
          {error && <p className="err" role="alert">{error}</p>}
        </div>
      </header>
      <div className="job-detail-grid">
        <section className="portal-panel">
          <h2>About the role</h2>
          <p className="job-description">{job.description}</p>
          {job.eligibility && (<><h3>Eligibility</h3><p className="job-description">{job.eligibility}</p></>)}
          {job.hard_requirements?.length > 0 && (
            <>
              <h3>Requirements</h3>
              <ul className="job-requirements">{job.hard_requirements.map((r) => <li key={r}>{r}</li>)}</ul>
            </>
          )}
        </section>
        <aside className="portal-panel job-detail-side">
          <h2>At a glance</h2>
          <dl>
            <dt>Experience</dt><dd>{job.experience_level || "Not specified"}</dd>
            <dt>Work arrangement</dt><dd>{job.work_mode || "Not specified"}</dd>
            <dt>Salary</dt><dd>{salaryText(job, lang) || "Not disclosed"}</dd>
            <dt>Deadline</dt><dd>{deadlineInfo(job, lang)?.text || "Open until filled"}</dd>
            <dt>Posted</dt><dd>{formatDate(job.created, lang)}</dd>
          </dl>
          {(job.required_skills?.length > 0 || job.skills?.length > 0) && (
            <>
              <h3>Required skills</h3>
              <SkillTags skills={job.required_skills?.length ? job.required_skills : job.skills} limit={0} />
            </>
          )}
          {job.preferred_skills?.length > 0 && (
            <>
              <h3>Nice to have</h3>
              <SkillTags skills={job.preferred_skills} limit={0} />
            </>
          )}
        </aside>
      </div>
    </article>
  );
}

/** #/candidate/jobs/<id>: full details, apply and share. */
export function CandidateJobDetail({ jobId, onBack }) {
  const lang = useLangValue();
  const { status, job, error, reload } = useJob(jobId);
  const [applied, setApplied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  useEffect(() => {
    api("/applications/mine")
      .then((r) => setApplied((r.items || []).some((a) => a.job_id === jobId)))
      .catch(() => {});
  }, [jobId]);
  const apply = async () => {
    setBusy(true);
    setActionError("");
    try {
      const r = await api("/jobs/" + encodeURIComponent(jobId) + "/apply", { method: "POST" });
      setApplied(true);
      setNotice(r.status === "already_applied" ? "You have already applied to this job." : "Application submitted. Track it under Applications.");
    } catch (e) {
      if (e?.status === 410) reload();
      setActionError(currentErrorText(e) || "Could not apply");
    } finally {
      setBusy(false);
    }
  };
  const share = async () => {
    setActionError("");
    try {
      await copyJobLink(jobId);
      setNotice("Job link copied.");
    } catch (e) {
      setActionError(e.message);
    }
  };
  const back = <button type="button" className="job-back" onClick={onBack}>← All jobs</button>;
  if (status === "loading") return <>{back}<div className="portal-panel" role="status">Loading job…</div></>;
  if (status !== "ready") return <>{back}<JobUnavailable status={status} error={error} onBack={onBack} backLabel="Browse open jobs" onRetry={reload} /></>;
  return (
    <>
      {back}
      <JobBody job={job} lang={lang} notice={notice} error={actionError} actions={(
        <>
          <button type="button" className={"btn" + (applied ? " ghost" : "")} disabled={applied || busy} onClick={apply} aria-busy={busy}>
            {applied ? "Application sent" : busy ? "Applying…" : "Apply now"}
          </button>
          <button type="button" className="btn ghost" onClick={share}>Copy link</button>
        </>
      )} />
    </>
  );
}

/** #/jobs/<id>: the shareable job page, signed in or not. */
export function PublicJob({ jobId }) {
  const lang = useLangValue();
  const { status, job, error, reload } = useJob(jobId);
  const signedIn = Boolean(getToken());
  const candidateRoute = workspaceHash("candidate", "jobs", jobId);
  const [copied, setCopied] = useState("");
  const apply = () => {
    if (!signedIn) {
      rememberRouteForLogin(candidateRoute);
      location.hash = "#signin";
      return;
    }
    location.hash = candidateRoute;
  };
  const share = () => copyJobLink(jobId).then(() => setCopied("Job link copied."), (e) => setCopied(e.message));
  const home = () => { location.hash = ""; };
  useEffect(() => {
    if (job?.title) document.title = `${job.title} · ${job.company_name} · ${BRAND.name}`;
  }, [job]);
  return (
    <main className="wrap public-job">
      <a className="brand public-job-brand" href="#top" onClick={(e) => { e.preventDefault(); home(); }}>
        <BrandMark className="sb-brand-mark" /> <span>{BRAND.name}</span>
      </a>
      {status === "loading" && <div className="portal-panel" role="status">Loading job…</div>}
      {status !== "loading" && status !== "ready" && (
        <JobUnavailable status={status} error={error} onBack={home} backLabel={`Go to ${BRAND.name}`} onRetry={reload} />
      )}
      {status === "ready" && (
        <JobBody job={job} lang={lang} notice={copied} actions={(
          <>
            <button type="button" className="btn" onClick={apply}>{signedIn ? "Apply in your workspace" : "Sign in to apply"}</button>
            <button type="button" className="btn ghost" onClick={share}>Copy link</button>
          </>
        )} />
      )}
    </main>
  );
}
