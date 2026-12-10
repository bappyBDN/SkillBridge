import { useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import { useErrorText } from "./i18n.js";
import "./interview-guide.css";

const CATEGORIES = ["Skill Verification", "Evidence Gap", "Situational"];
let questionSequence = 0;

function withKeys(questions) {
  return questions.map((question) => ({
    ...question,
    guideKey: `interview-question-${++questionSequence}`,
    pinned: false,
  }));
}

function questionText(question) {
  return [
    `[${question.category}] ${question.targetSkill}`,
    question.question,
    `Why this question: ${question.rationale}`,
    "What to look for:",
    ...question.whatToLookFor.map((signal) => `- ${signal}`),
  ].join("\n");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export default function InterviewGuide({
  jobId,
  jobTitle,
  applicationId,
  candidateName,
  applicantOptions = [],
  copilot = false,
  onClose,
}) {
  const errorText = useErrorText();
  const [jobs, setJobs] = useState([]);
  const [applications, setApplications] = useState([]);
  const [selectedJobId, setSelectedJobId] = useState(jobId || "");
  const [selectedApplicationId, setSelectedApplicationId] = useState(applicationId || "");
  const [questions, setQuestions] = useState([]);
  const [filterSkill, setFilterSkill] = useState("all");
  const [busy, setBusy] = useState(false);
  const [regenerating, setRegenerating] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!copilot) return undefined;
    let active = true;
    Promise.allSettled([
      api("/company/jobs?limit=500"),
      api("/company/applications?limit=500"),
    ])
      .then(([jobResult, applicationResult]) => {
        if (!active) return;
        if (jobResult.status === "rejected") {
          setError(`Could not load roles: ${jobResult.reason?.message || "Please try again."}`);
          return;
        }
        setJobs(jobResult.value.items || []);
        setSelectedJobId((current) => current || jobResult.value.items?.[0]?.id || "");
        if (applicationResult.status === "fulfilled") {
          setApplications(applicationResult.value.items || []);
        } else {
          setError(`Applicant options are unavailable; you can still generate a job-only guide. ${applicationResult.reason?.message || ""}`);
        }
      })
    return () => {
      active = false;
    };
  }, [copilot]);

  useEffect(() => {
    if (!copilot) {
      setSelectedJobId(jobId || "");
      setSelectedApplicationId(applicationId || "");
    }
  }, [applicationId, copilot, jobId]);

  const applicationsForJob = useMemo(
    () => applications.filter(
      (application) => application.job_id === selectedJobId && application.candidate_data_available !== false,
    ),
    [applications, selectedJobId],
  );
  const availableSkills = useMemo(
    () => [...new Set(questions.map((question) => question.targetSkill))],
    [questions],
  );
  const visibleQuestions = questions.filter(
    (question) => filterSkill === "all" || question.targetSkill === filterSkill,
  );
  const pinnedQuestions = questions.filter((question) => question.pinned);
  const exportQuestions = pinnedQuestions.length ? pinnedQuestions : questions;
  const currentJob = jobs.find((job) => job.id === selectedJobId) || { title: jobTitle };
  const selectableApplications = copilot ? applicationsForJob : applicantOptions;
  const selectedApplication = selectableApplications.find(
    (application) => application.application_id === selectedApplicationId,
  );
  const pdfCandidateName = candidateName || selectedApplication?.candidate_name || "";

  const generate = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const body = { job_id: selectedJobId };
      if (selectedApplicationId) body.application_id = selectedApplicationId;
      const result = await api("/company/interview-guide", { method: "POST", body });
      setQuestions(withKeys(result.questions || []));
      setFilterSkill("all");
      setStatus([
        result.notice,
        result.assessment_status === "not_shared"
          ? "Assessment results were not shared. These are foundational live-screening prompts."
          : "Suggested evidence prompts only — use human judgment for every hiring decision.",
      ].filter(Boolean).join(" "));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const regenerate = async (question) => {
    setRegenerating(question.guideKey);
    setError("");
    setStatus("");
    try {
      const body = {
        job_id: selectedJobId,
        regenerate_question: {
          question: question.question,
          targetSkill: question.targetSkill,
          category: question.category,
          rationale: question.rationale,
          whatToLookFor: question.whatToLookFor,
        },
      };
      if (selectedApplicationId) body.application_id = selectedApplicationId;
      const result = await api("/company/interview-guide", { method: "POST", body });
      if (!result.questions?.[0]) throw new Error("The replacement question was empty.");
      const replacement = {
        ...question,
        ...result.questions[0],
        guideKey: question.guideKey,
      };
      setQuestions((current) =>
        current.map((item) => item.guideKey === question.guideKey ? replacement : item),
      );
      setStatus(result.standard_questions_used
        ? "AI suggestions were unavailable, so a standard evidence-focused question was used. Review it before adding it to your interview sheet."
        : "Question regenerated. Review it before adding it to your interview sheet.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setRegenerating("");
    }
  };

  const copyGuide = async () => {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable in this browser.");
      const title = currentJob?.title || "Interview guide";
      await navigator.clipboard.writeText(
        `${title}\n\n${exportQuestions.map(questionText).join("\n\n---\n\n")}`,
      );
      setStatus(`Copied ${pinnedQuestions.length ? "selected" : "all"} questions to the clipboard.`);
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const exportGuide = () => {
    if (!exportQuestions.length) return;
    const title = currentJob?.title || "Interview guide";
    const blob = new Blob(
      [`${title}\n\n${exportQuestions.map(questionText).join("\n\n---\n\n")}`],
      { type: "text/plain;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "interview-guide"}.txt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setStatus(`Exported ${pinnedQuestions.length ? "selected" : "all"} questions.`);
  };

  const makePdf = async () => {
    if (!exportQuestions.length) return;
    const title = currentJob?.title || "Interview guide";
    if (!pdfCandidateName) {
      setError("Select an applicant before downloading the PDF so the filename includes their name.");
      return;
    }
    const safeFilePart = (value) => [...String(value)]
      .filter((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127 && !'<>:"/\\|?*'.includes(character);
      })
      .join("")
      .trim()
      .replace(/\s+/g, "-");
    const safeName = (value) => [...safeFilePart(value)].slice(0, 80).join("") || "Candidate";
    const filename = `${safeName(pdfCandidateName)}-${safeName(title)}-Interview-Guide.pdf`;
    const cards = exportQuestions.map((question) => `
      <article class="question">
        <div class="meta">${escapeHtml(question.category)} · ${escapeHtml(question.targetSkill)}</div>
        <h2>${escapeHtml(question.question)}</h2>
        <p class="rationale">${escapeHtml(question.rationale)}</p>
        <h3>What to look for</h3>
        <ul>${question.whatToLookFor.map((signal) => `<li>${escapeHtml(signal)}</li>`).join("")}</ul>
      </article>
    `).join("");
    const html = `<div class="tf-pdf-guide">
      <style>
        .tf-pdf-guide{box-sizing:border-box;width:210mm;padding:12mm;background:#fff;color:#213b33;font:14px/1.55 Arial,sans-serif}
        .tf-pdf-guide h1{font-size:24px;margin:0 0 6px}
        .tf-pdf-guide h2{font-size:16px;margin:12px 0 6px}
        .tf-pdf-guide h3{font-size:13px;margin:12px 0 4px}
        .tf-pdf-guide .sub,.tf-pdf-guide .meta,.tf-pdf-guide .rationale{color:#60736d}
        .tf-pdf-guide .meta{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em}
        .tf-pdf-guide .question{border:1px solid #dcebe6;border-radius:10px;padding:16px;margin:14px 0;break-inside:avoid}
        .tf-pdf-guide .rationale{font-size:12px}
        .tf-pdf-guide li{margin:3px 0}
      </style>
      <h1>${escapeHtml(title)} · Interview guide</h1>
      <p class="sub">Candidate: ${escapeHtml(pdfCandidateName)}</p>
      <p class="sub">Suggested evidence prompts. Use human judgment for all hiring decisions.</p>
      ${cards}
    </div>`;
    setBusy(true);
    setError("");
    setStatus("");
    let exportRoot;
    try {
      const { default: html2pdf } = await import("html2pdf.js");
      exportRoot = document.createElement("div");
      exportRoot.style.cssText = "position:fixed;left:0;top:0;z-index:-1;background:#fff";
      exportRoot.innerHTML = html;
      document.body.appendChild(exportRoot);
      await html2pdf()
        .set({
          filename,
          margin: 0,
          image: { type: "jpeg", quality: 0.98 },
          html2canvas: { scale: 2, backgroundColor: "#ffffff" },
          jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
          pagebreak: { mode: ["css", "legacy"], avoid: [".question"] },
        })
        .from(exportRoot.firstElementChild)
        .save();
      setStatus(`Downloaded ${filename}`);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      exportRoot?.remove();
      setBusy(false);
    }
  };

  return (
    <section className={`tf-interview-guide${copilot ? " is-copilot" : ""}`} aria-label="Interview guide">
      <header className="tf-interview-guide-head">
        <div>
          <span className="tf-interview-guide-kicker">Hiring with evidence</span>
          <h3>Interview guide</h3>
          <p>Suggested evidence prompts, not automated hiring decisions.</p>
        </div>
        {onClose && (
          <button type="button" className="cr-text-btn" onClick={onClose} aria-label="Close interview guide">
            Close
          </button>
        )}
      </header>

      {copilot && (
        <div className="tf-interview-guide-context">
          <label>
            Job
            <select
              value={selectedJobId}
              onChange={(event) => {
                setSelectedJobId(event.target.value);
                setSelectedApplicationId("");
                setQuestions([]);
                setStatus("");
              }}
              aria-label="Choose a job for the interview guide"
            >
              <option value="">Choose a job</option>
              {jobs.map((job) => <option value={job.id} key={job.id}>{job.title}</option>)}
            </select>
          </label>
        </div>
      )}

      {(copilot || applicantOptions.length > 0) && (
        <label className="tf-interview-guide-applicant">
          Applicant
          <select
            value={selectedApplicationId}
            onChange={(event) => {
              setSelectedApplicationId(event.target.value);
              setQuestions([]);
              setStatus("");
            }}
            aria-label="Choose an applicant for the interview guide"
            disabled={copilot && !selectedJobId}
          >
            <option value="">Job only</option>
            {selectableApplications.map((application) => (
              <option value={application.application_id} key={application.application_id}>
                {application.candidate_name || "Applicant"} · {application.status?.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
      )}

      {!copilot && (
        <p className="tf-interview-guide-fixed-context">
          {applicationId ? "Questions tailored to this applicant and the role." : "Questions tailored to this job."}
        </p>
      )}

      <div className="tf-interview-guide-actions">
        <button
          type="button"
          className="cr-primary"
          disabled={busy || Boolean(regenerating) || !selectedJobId}
          onClick={generate}
        >
          {busy ? "Generating…" : questions.length ? "Generate again" : "Generate questions"}
        </button>
        {questions.length > 0 && (
          <>
            <button type="button" className="cr-outline-btn" onClick={copyGuide}>Copy guide</button>
            <button type="button" className="cr-outline-btn" onClick={exportGuide}>Export guide</button>
            <button
              type="button"
              className="cr-outline-btn"
              onClick={makePdf}
              disabled={busy || Boolean(regenerating) || !pdfCandidateName}
              title={!pdfCandidateName ? "Select an applicant to name the PDF." : "Download a PDF interview guide"}
            >
              {busy ? "Creating PDF…" : "Download PDF"}
            </button>
          </>
        )}
      </div>

      {error && <p className="tf-interview-guide-error" role="alert">{error}</p>}
      {status && <p className="tf-interview-guide-status" role="status">{status}</p>}

      {questions.length > 0 && (
        <>
          <div className="tf-interview-guide-filter">
            <label>
              Filter by required skill
              <select value={filterSkill} onChange={(event) => setFilterSkill(event.target.value)}>
                <option value="all">All skills</option>
                {availableSkills.map((skill) => <option value={skill} key={skill}>{skill}</option>)}
              </select>
            </label>
            <span>{pinnedQuestions.length} selected for interview</span>
          </div>
          <div className="tf-interview-guide-questions">
            {CATEGORIES.map((category) => {
              const categoryQuestions = visibleQuestions.filter((question) => question.category === category);
              if (!categoryQuestions.length) return null;
              return (
                <section key={category} className="tf-interview-guide-category">
                  <h4>{category}</h4>
                  {categoryQuestions.map((question) => (
                    <article className="tf-interview-question" key={question.guideKey}>
                      <header>
                        <span className="tf-interview-skill">{question.targetSkill}</span>
                        {question.source === "standard" && (
                          <span className="tf-interview-standard" title="A fixed evidence-focused question, used when the AI suggestion was unavailable">Standard question</span>
                        )}
                        <button
                          type="button"
                          className={`tf-interview-select${question.pinned ? " selected" : ""}`}
                          aria-pressed={question.pinned}
                          onClick={() => setQuestions((current) => current.map((item) =>
                            item.guideKey === question.guideKey ? { ...item, pinned: !item.pinned } : item,
                          ))}
                        >
                          {question.pinned ? "Selected" : "Select"}
                        </button>
                      </header>
                      <p className="tf-interview-question-text">{question.question}</p>
                      <p className="tf-interview-rationale">{question.rationale}</p>
                      <h5>What to look for</h5>
                      <ul>
                        {question.whatToLookFor.map((signal, index) => <li key={`${index}-${signal}`}>{signal}</li>)}
                      </ul>
                      <button
                        type="button"
                        className="cr-text-btn"
                        disabled={busy || Boolean(regenerating)}
                        onClick={() => regenerate(question)}
                      >
                        {regenerating === question.guideKey ? "Regenerating…" : "Regenerate question"}
                      </button>
                    </article>
                  ))}
                </section>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
