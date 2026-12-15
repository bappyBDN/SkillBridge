import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import DocIcon from "./DocIcon.jsx";

// One connected, fictional hiring story for the public product guide.
// Deliberately independent of the real workspace, API client and auth helpers:
// every state change lives only in this mounted preview. Nothing is sent,
// uploaded, recorded or stored, and no AI provider is called.

const COMPANY = "Northstar Analytics";
const JOB = "Junior Data Analyst";

const ACTORS = {
  candidate: { label: "Candidate", workspace: "Candidate workspace" },
  admin: { label: "TalentForge admin", workspace: "Admin console" },
  company: { label: "Company", workspace: "Company workspace" },
};

const INITIAL = {
  name: "Sadia Rahman",
  done: {},
  log: [],
  google: false,
  cvAnalysed: false,
  skills: { SQL: true, Excel: true, Python: true, Git: false },
  checks: 0,
  answer: null,
  passportLink: "private",
  academic: false,
  integrity: false,
  jobStatus: "draft",
  shareResults: false,
  interviewType: "Voice AI",
  language: "English",
  turn: 0,
  shareVideo: false,
  shareIntegrity: true,
  decision: null,
};

const READINESS_CHECKS = [
  "Monitoring consent accepted",
  "On-device face and object models loaded",
  "Camera and microphone on",
  "Identity: face match, or manual review requested",
  "Entire screen shared",
  "Full screen entered",
];

const firstName = (name) => (name || "the candidate").trim().split(/\s+/)[0];

export const SIM_STEPS = [
  {
    id: "account",
    actor: "candidate",
    area: "Sign up",
    title: "Create a candidate account",
    body: "A candidate signs up with a name, email and password, and chooses Candidate as the account type. Returning users sign in the same way. Google sign-in appears when the deployment has it configured.",
    rules: ["Sign-in and company verification are separate. There is no email-code or two-step login step."],
    log: (s) => `${s.name} created a candidate account`,
    complete: () => ({}),
    Scene: AccountScene,
  },
  {
    id: "profile",
    actor: "candidate",
    area: "My profile",
    title: "Turn the CV into a profile the candidate confirms",
    body: "The CV is read, personal details are redacted before any text reaches a language model, and the extracted draft is validated. The candidate edits the draft and confirms which skills are theirs.",
    rules: ["CV text is treated as data, never as instructions.", "Extraction never certifies a skill. Confirmed skills are still only claims until tested."],
    log: (s) => `${s.name} confirmed a profile with ${Object.keys(s.skills).filter((k) => s.skills[k]).join(", ") || "no"} skills`,
    complete: () => ({ cvAnalysed: true }),
    Scene: ProfileScene,
  },
  {
    id: "checks",
    actor: "candidate",
    area: "Assessments / Setup",
    title: "Pass the readiness checks",
    body: "Every exam is proctored. Before the first question the candidate accepts monitoring consent, loads the on-device models, turns on camera and microphone, completes the identity check, shares the entire screen and enters full screen.",
    rules: ["In the real exam these are browser permission prompts. Here they are simulated and no device is accessed."],
    log: () => "Readiness checks passed: camera, microphone, identity, screen and full screen",
    complete: () => ({ checks: READINESS_CHECKS.length }),
    Scene: ChecksScene,
  },
  {
    id: "exam",
    actor: "candidate",
    area: "Assessments / Initial exam",
    title: "Take the initial exam",
    body: "The initial exam draws 40 questions from the approved question bank for the confirmed skills and runs on a 40-minute server clock. Answers are marked by the scoring engine against stored keys.",
    rules: ["No live AI grading, and no AI-generated questions or keys during an exam.", "Correct answers are never shown while the exam is running."],
    log: () => "Initial exam submitted: 40 questions, marked from stored keys",
    complete: (s) => ({ answer: s.answer ?? 1 }),
    Scene: ExamScene,
  },
  {
    id: "review",
    actor: "admin",
    area: "Review queue / Initial exam",
    title: "A person reviews marks and integrity separately",
    body: "An authorised reviewer checks the academic result and the integrity evidence as two separate decisions. Both approvals are needed before a verified result, learning plan and Skill Passport are released.",
    rules: ["Integrity flags never change marks and never fail anyone automatically.", "The trust label is High, Medium or Needs review. The honesty score is advisory and the reviewer can edit it."],
    log: () => "Admin approved the marks and the integrity review, and released the result",
    complete: () => ({ academic: true, integrity: true }),
    Scene: ReviewScene,
  },
  {
    id: "passport",
    actor: "candidate",
    area: "Skill Passport",
    title: "The candidate receives a signed Skill Passport",
    body: "The released result issues a signed Skill Passport. Verified skills now carry evidence; skills that were only on the CV stay marked as untested, and the learning plan points at the gap.",
    rules: ["The passport records reviewed evidence. It is not an accredited qualification or a hiring decision.", "The candidate can revoke the public verification link at any time."],
    log: (s) => `Skill Passport issued to ${s.name}: SQL 84, Excel 80`,
    complete: () => ({}),
    Scene: PassportScene,
  },
  {
    id: "job",
    actor: "company",
    area: "Jobs / New job",
    title: "A verified company publishes a role",
    body: `${COMPANY} is a verified organisation. A recruiter writes the role with required skills and minimum scores, then submits it. By default a platform admin moderates the job before candidates can see it.`,
    rules: ["Registration alone does not verify a company. Publishing stays locked until an admin approves the organisation.", "The Hiring Copilot can draft skill requirements, but a person enters and submits the job."],
    log: () => `${COMPANY} published “${JOB}” after admin moderation`,
    complete: () => ({ jobStatus: "published" }),
    Scene: JobScene,
  },
  {
    id: "apply",
    actor: "candidate",
    area: "Find jobs",
    title: "The candidate applies and chooses what to share",
    body: "The employer always sees the application profile and CV of people who apply to its own jobs. Assessment results and the passport are a separate, optional choice for each application, and the candidate can withdraw it later.",
    rules: ["Without this consent, scores and the passport stay hidden from the employer."],
    log: (s) => `${s.name} applied${s.shareResults ? " and shared assessment results" : " without sharing assessment results"}`,
    complete: () => ({}),
    Scene: ApplyScene,
  },
  {
    id: "applicants",
    actor: "company",
    area: "Applicants / Candidate detail",
    title: "The recruiter reviews evidence and shortlists",
    body: "The recruiter sees applicants for their own jobs only. What the candidate chose in the previous step decides whether verified scores appear here. Shortlisting is a person's decision.",
    rules: ["Copilot shortlist suggestions are drafts. Nothing is ranked, rejected or hired automatically."],
    log: (s) => `Recruiter shortlisted ${s.name}`,
    complete: () => ({}),
    Scene: ApplicantsScene,
  },
  {
    id: "invite",
    actor: "company",
    area: "Applicants / Interview setup",
    title: "The company invites the candidate to an interview",
    body: "For a shortlisted applicant the company picks a Voice AI interview, a live interview room or Manual / Zoom details. For Voice AI it sets the language, deadline, topics, must-ask questions and proctoring.",
    rules: ["The AI plans questions from redacted CV and job context. If the provider fails, it falls back to a fixed question plan."],
    log: (s) => `Voice AI interview invitation sent to ${s.name} (${s.language})`,
    complete: () => ({ interviewType: "Voice AI" }),
    Scene: InviteScene,
  },
  {
    id: "interview",
    actor: "candidate",
    area: "Assessments / Voice AI interview",
    title: "The candidate completes a proctored AI interview",
    body: "The AI interviewer asks, listens and follows up without interrupting. Camera, microphone, face presence and second-device signals are monitored, and the session video is recorded with consent.",
    rules: ["The AI never scores, judges or fails the candidate.", "The interview video is deleted automatically 3 days after the interview by default."],
    log: () => "Voice AI interview finished and sent for admin review",
    complete: () => ({ turn: INTERVIEW.length }),
    Scene: InterviewScene,
  },
  {
    id: "release",
    actor: "admin",
    area: "Interview review",
    title: "An admin reviews the interview and decides what to share",
    body: "A platform admin reviews the transcript, proctoring events and honesty score, then approves the result. The admin decides separately whether the company may see the video and the integrity report.",
    rules: ["Baseline photos and dismissed flags are never shared with a company.", "The company cannot read an AI interview result until an admin approves it."],
    log: (s) => `Admin released the interview to ${COMPANY} (video ${s.shareVideo ? "shared" : "not shared"}, integrity report ${s.shareIntegrity ? "shared" : "not shared"})`,
    complete: () => ({}),
    Scene: ReleaseScene,
  },
  {
    id: "decision",
    actor: "company",
    area: "Applicants / Interview result",
    title: "The recruiter makes the hiring decision",
    body: "The company sees only what the admin released, next to the candidate's shared evidence. The recruiter decides the next stage and is accountable for it.",
    rules: ["A shortlist or interview is not an offer. Stage changes are permission-checked and made by people."],
    log: (s) => `Recruiter decision: ${s.decision || "Invite to human interview"}`,
    complete: (s) => ({ decision: s.decision || "Invite to human interview" }),
    Scene: DecisionScene,
  },
];

const INTERVIEW = [
  ["ai", (s) => `Hi ${firstName(s.name)}. Your CV mentions a sales reporting dashboard. What problem was it solving?`, (s) => `হ্যালো ${firstName(s.name)}। আপনার সিভিতে একটি সেলস রিপোর্টিং ড্যাশবোর্ডের কথা আছে। এটি কোন সমস্যার সমাধান করছিল?`],
  ["you", () => "Weekly sales came from three spreadsheets with different region names. I cleaned them in SQL and built one Power BI report.", () => "সাপ্তাহিক বিক্রির তথ্য তিনটি স্প্রেডশিট থেকে আসত, অঞ্চলের নাম ছিল ভিন্ন। আমি SQL দিয়ে সেগুলো পরিষ্কার করে একটি Power BI রিপোর্ট বানিয়েছিলাম।"],
  ["ai", () => "How did you check that the cleaned numbers were right?", () => "পরিষ্কার করা সংখ্যাগুলো ঠিক আছে কি না, তা কীভাবে যাচাই করেছিলেন?"],
  ["you", () => "I reconciled the totals against the finance export every week and logged any gap above one percent.", () => "প্রতি সপ্তাহে ফাইন্যান্সের এক্সপোর্টের সঙ্গে মোট হিসাব মিলিয়ে দেখতাম, আর এক শতাংশের বেশি পার্থক্য হলে লিখে রাখতাম।"],
  ["ai", () => `${COMPANY} asked me to include this: tell us about a report you automated.`, () => `${COMPANY} এই প্রশ্নটি রাখতে বলেছে: আপনি স্বয়ংক্রিয় করেছেন এমন একটি রিপোর্টের কথা বলুন।`],
  ["you", () => "I scheduled the weekly refresh and added an alert when a source file arrived late, which removed two hours of manual work.", () => "সাপ্তাহিক রিফ্রেশ নির্দিষ্ট সময়ে চালু করেছিলাম এবং কোনো সোর্স ফাইল দেরিতে এলে সতর্কবার্তা যোগ করেছিলাম। এতে প্রতি সপ্তাহে দুই ঘণ্টার হাতের কাজ কমেছে।"],
];

function reducer(state, action) {
  if (action.type === "reset") return { ...INITIAL, name: state.name };
  if (action.type === "set") return { ...state, ...action.patch };
  if (action.type === "complete") {
    let next = state;
    for (const step of SIM_STEPS.slice(0, action.through + 1)) {
      if (next.done[step.id]) continue;
      if (step.id !== SIM_STEPS[action.through].id && action.only) continue;
      next = { ...next, ...step.complete(next), ...(step.id === SIM_STEPS[action.through].id ? action.patch : null) };
      next = { ...next, done: { ...next.done, [step.id]: true }, log: [...next.log, { id: step.id, actor: step.actor, text: step.log(next) }] };
    }
    return next;
  }
  return state;
}

/* ---------- small UI pieces used inside the mock workspace ---------- */

function Button({ children, variant = "primary", ...props }) {
  return <button type="button" className={`sim-btn sim-btn-${variant}`} {...props}>{children}</button>;
}

function Status({ children, tone = "neutral" }) {
  return <span className={`sim-status sim-status-${tone}`}><i aria-hidden="true" />{children}</span>;
}

function Note({ children }) {
  return <p className="sim-note" role="status">{children}</p>;
}

function SkillLine({ name, value, claimed = false, label }) {
  return <li className={claimed ? "sim-claimed" : undefined}>
    <span>{name}</span>
    <span className="sim-line" aria-hidden="true">{!claimed && <i style={{ width: `${value}%` }} />}</span>
    {claimed ? <small>{label || "From CV · not yet tested"}</small> : <b>{value}</b>}
  </li>;
}

function Check({ label, checked, onChange, disabled }) {
  return <label className="sim-check">
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
    <span>{label}</span>
  </label>;
}

/* ---------- scenes ---------- */

function AccountScene({ s, set, finish, done }) {
  const [companyNote, setCompanyNote] = useState(false);
  return <div className="sim-auth">
    <h4>Create your account</h4>
    <div className="sim-seg" role="group" aria-label="Account type">
      <button type="button" aria-pressed="true">Candidate</button>
      <button type="button" aria-pressed="false" onClick={() => setCompanyNote(true)}>Company</button>
    </div>
    {companyNote && <Note>Companies sign up the same way and then create an organisation profile. This story follows the candidate first.</Note>}
    <label className="sim-field"><span>Full name · fictional only</span>
      <input value={s.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} autoComplete="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true" />
    </label>
    <label className="sim-field"><span>Email</span><input value="candidate@example.invalid" readOnly tabIndex={-1} /></label>
    <div className="sim-field"><span>Password</span><div className="sim-fake-input">•••••••••• <small>not needed in this preview</small></div></div>
    {done
      ? <Note>Account created. In the real product the consent screen comes next.</Note>
      : <Button onClick={() => finish()} disabled={!s.name.trim()}>Create account</Button>}
    <div className="sim-or"><span />or<span /></div>
    <Button variant="secondary" onClick={() => set({ google: true })}><span className="sim-g" aria-hidden="true">G</span>Preview Google sign-in</Button>
    {s.google && <Note>MOCK Google flow: choose an account, the backend verifies the ID token, the workspace opens. No Google popup or sign-in request was made.</Note>}
  </div>;
}

function ProfileScene({ s, set, finish, done }) {
  const toggle = (skill) => set({ skills: { ...s.skills, [skill]: !s.skills[skill] } });
  const chosen = Object.keys(s.skills).filter((k) => s.skills[k]);
  return <div className="sim-stack">
    <div className="sim-file">
      <DocIcon name="file" size={20} />
      <div><strong>{(s.name || "candidate").toLowerCase().replace(/\s+/g, "-")}-cv.pdf</strong><small>Sample file bundled with this guide. Nothing is uploaded.</small></div>
      <Button variant="secondary" onClick={() => set({ cvAnalysed: true })} disabled={s.cvAnalysed}>{s.cvAnalysed ? "Analysed" : "Analyse sample CV"}</Button>
    </div>
    {s.cvAnalysed ? <>
      <ol className="sim-flow" aria-label="What happens to the CV">
        {["CV text", "Redact PII", "Validated draft", "Your review"].map((item) => <li key={item}>{item}</li>)}
      </ol>
      <dl className="sim-draft">
        <div><dt>Headline</dt><dd>Junior Data Analyst · Dhaka</dd></div>
        <div><dt>Experience</dt><dd>Analytics intern, 2025. Weekly SQL sales reports and data-quality checks.</dd></div>
        <div><dt>Project</dt><dd>Sales reporting dashboard with SQL, Python and Power BI</dd></div>
      </dl>
      <fieldset className="sim-skills" disabled={done}>
        <legend>Skills found in the CV. Keep the ones that are yours</legend>
        {Object.keys(s.skills).map((skill) => <label key={skill} className={s.skills[skill] ? "on" : undefined}>
          <input type="checkbox" checked={s.skills[skill]} onChange={() => toggle(skill)} />{skill}
        </label>)}
      </fieldset>
      {done
        ? <Note>Profile confirmed with {chosen.join(", ") || "no skills"}. These are claims until an assessment verifies them.</Note>
        : <Button onClick={() => finish()} disabled={!chosen.length}>Confirm profile</Button>}
    </> : <p className="sim-empty">Analyse the sample CV to see the draft the candidate reviews.</p>}
  </div>;
}

function ChecksScene({ s, set, finish, done }) {
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!running) return undefined;
    if (s.checks >= READINESS_CHECKS.length) { setRunning(false); return undefined; }
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => set({ checks: s.checks + 1 }), reduce ? 0 : 320);
    return () => window.clearTimeout(timer);
  }, [running, s.checks, set]);
  const ready = s.checks >= READINESS_CHECKS.length;
  return <div className="sim-stack">
    <ol className="sim-checklist">
      {READINESS_CHECKS.map((label, i) => <li key={label} className={i < s.checks ? "ok" : undefined}>
        <span className="sim-tick" aria-hidden="true">{i < s.checks && <DocIcon name="tick" size={14} />}</span>
        <span>{label}</span>
        <small>{i < s.checks ? "Passed" : "Waiting"}</small>
      </li>)}
    </ol>
    {done
      ? <Note>All checks passed. The exam opens in full screen.</Note>
      : ready
        ? <Button onClick={() => finish()}>Start initial exam</Button>
        : <Button onClick={() => setRunning(true)} disabled={running}>{running ? "Checking…" : "Run checks"}</Button>}
  </div>;
}

function ExamScene({ s, set, finish, done }) {
  const options = ["20%", "25%", "30%", "40%"];
  return <div className="sim-stack">
    <div className="sim-exam-bar">
      <span>Question 12 of 40</span>
      <span className="sim-mono">31:08 left</span>
      <span className="sim-proctor">{["Camera", "Microphone", "Screen", "Full screen"].map((item) => <Status key={item} tone="good">{item}</Status>)}</span>
    </div>
    <fieldset className="sim-question" disabled={done}>
      <legend><small>Sample question, written for this guide. Not from the real bank</small>A sales table has 1,200 rows. A filter returns 300 of them. What share of the rows did the filter return?</legend>
      {options.map((option, i) => <label key={option} className={s.answer === i ? "on" : undefined}>
        <input type="radio" name="sim-answer" checked={s.answer === i} onChange={() => set({ answer: i })} />{option}
      </label>)}
    </fieldset>
    {done
      ? <Note>Exam submitted. Marks come from stored answer keys and wait for human review. No result is shown yet.</Note>
      : <Button onClick={() => finish()} disabled={s.answer === null}>Submit exam</Button>}
  </div>;
}

function ReviewScene({ s, set, finish, done }) {
  return <div className="sim-stack">
    <div className="sim-two">
      <section className="sim-card" aria-labelledby="sim-academic">
        <header><h5 id="sim-academic">Academic review</h5>{s.academic ? <Status tone="good">Approved</Status> : <Status>Pending</Status>}</header>
        <ul className="sim-skill-lines">
          <SkillLine name="SQL" value={84} />
          <SkillLine name="Excel" value={80} />
          <SkillLine name="Python" claimed label="No approved questions yet" />
        </ul>
        <p className="sim-small">Overall 82 / 100 from the scoring engine</p>
        {!s.academic && <Button variant="secondary" onClick={() => set({ academic: true })}>Approve marks</Button>}
      </section>
      <section className="sim-card" aria-labelledby="sim-integrity">
        <header><h5 id="sim-integrity">Integrity review</h5>{s.integrity ? <Status tone="good">Approved</Status> : <Status>Pending</Status>}</header>
        <dl className="sim-facts">
          <div><dt>Trust label</dt><dd>Medium</dd></div>
          <div><dt>Honesty score</dt><dd>70 / 100 · advisory</dd></div>
        </dl>
        <ul className="sim-events">
          <li><span className="sim-mono">14:32</span>Tab hidden for 6 s</li>
          <li><span className="sim-mono">22:05</span>Face not visible for 3 s · 1 snapshot</li>
        </ul>
        {!s.integrity && <Button variant="secondary" onClick={() => set({ integrity: true })}>Approve integrity</Button>}
      </section>
    </div>
    {done
      ? <Note>Verified result released. The candidate now sees the result, learning plan and Skill Passport.</Note>
      : <Button onClick={() => finish()} disabled={!(s.academic && s.integrity)}>Release verified result</Button>}
  </div>;
}

function PassportCard({ s, compact = false }) {
  return <article className={`sim-passport${compact ? " compact" : ""}`} aria-label={`Skill Passport for ${s.name}`}>
    <header>
      <div><small>TalentForge · Skill Passport</small><strong>{s.name}</strong></div>
      <span className="sim-seal" aria-hidden="true"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" /><path d="M13 20.5l4.5 4.5 9-9.5" /></svg></span>
    </header>
    <ul className="sim-skill-lines">
      <SkillLine name="SQL" value={84} />
      <SkillLine name="Excel" value={80} />
      {s.skills.Python && <SkillLine name="Python" claimed />}
    </ul>
    {!compact && <footer><span>Issued 15 Dec 2026 · reviewed by a person</span><code>TF-4M8R-27</code></footer>}
  </article>;
}

function PassportScene({ s, set, finish, done }) {
  return <div className="sim-two sim-two-wide">
    <PassportCard s={s} />
    <div className="sim-stack">
      <section className="sim-card">
        <header><h5>Learning plan</h5></header>
        <p className="sim-small">Next: Python fundamentals. A reviewed resource matched to the untested skill. Optional AI can explain the plan, but cannot change a mark.</p>
      </section>
      {done ? <>
        <Note>MOCK verification link copied. No public link was created.</Note>
        <div className="sim-row">
          <Button variant="secondary" onClick={() => set({ passportLink: "valid" })}>Preview public verification</Button>
          <Button variant="secondary" onClick={() => set({ passportLink: "revoked" })} disabled={s.passportLink === "revoked"}>Revoke link</Button>
        </div>
        {s.passportLink !== "private" && <p className={`sim-verify sim-verify-${s.passportLink}`} role="status">
          {s.passportLink === "valid" ? "Verification: valid. The signature and current review state both check out" : "Verification: revoked. Anyone opening the old link now sees that it was withdrawn"}
        </p>}
      </> : <Button onClick={() => finish()}>Copy verification link</Button>}
    </div>
  </div>;
}

function JobScene({ s, set, finish, done }) {
  const stages = ["Draft", "Moderation", "Published"];
  const at = { draft: 0, moderation: 1, published: 2 }[s.jobStatus];
  return <div className="sim-stack">
    <p className="sim-banner"><DocIcon name="shield" size={16} />{COMPANY} is a verified organisation. Publishing is unlocked</p>
    <dl className="sim-draft">
      <div><dt>Job title</dt><dd>{JOB}</dd></div>
      <div><dt>Location</dt><dd>Dhaka · full time</dd></div>
      <div><dt>Required</dt><dd><span className="sim-chip">SQL ≥ 70</span><span className="sim-chip">Excel ≥ 70</span></dd></div>
      <div><dt>Deadline</dt><dd>31 Dec 2026</dd></div>
    </dl>
    <ol className="sim-track" aria-label="Job status">
      {stages.map((stage, i) => <li key={stage} className={i <= at ? "on" : undefined} aria-current={i === at ? "step" : undefined}>{stage}</li>)}
    </ol>
    {s.jobStatus === "draft" && <Button onClick={() => set({ jobStatus: "moderation" })}>Submit for publication</Button>}
    {s.jobStatus === "moderation" && <section className="sim-card sim-handoff">
      <header><h5>TalentForge admin · Moderation queue</h5><Status>Waiting</Status></header>
      <p className="sim-small">An admin checks the job before candidates can see it.</p>
      <Button onClick={() => finish({ jobStatus: "published" })}>Approve publication</Button>
    </section>}
    {done && <Note>“{JOB}” is live in the job marketplace.</Note>}
  </div>;
}

function ApplyScene({ s, set, finish, done }) {
  return <div className="sim-stack">
    <section className="sim-card">
      <header><div><h5>{JOB}</h5><p className="sim-small">{COMPANY} · Dhaka · closes 31 Dec 2026</p></div><Status tone="good">Meets 2 of 2</Status></header>
      <p className="sim-small">Requires SQL ≥ 70 and Excel ≥ 70. Your verified SQL is 84 and Excel 80.</p>
    </section>
    <dl className="sim-draft">
      <div><dt>Always visible to {COMPANY}</dt><dd>Application profile and CV</dd></div>
    </dl>
    <Check label={`Share my released assessment results with ${COMPANY}`} checked={s.shareResults} onChange={(value) => set({ shareResults: value })} />
    <p className="sim-small">Optional. You can turn this off later from Applications.</p>
    {done
      ? <Note>Application submitted {s.shareResults ? "with" : "without"} assessment results. Open the next step to see the employer's view.</Note>
      : <Button onClick={() => finish()}>Submit application</Button>}
  </div>;
}

function ApplicantsScene({ s, finish, done, goTo }) {
  const people = [[s.name, "Applied today"], ["Arif Hossain", "Applied 2 days ago"], ["Mitu Das", "Applied 3 days ago"]];
  return <div className="sim-two sim-two-list">
    <ul className="sim-people" aria-label="Applicants">
      {people.map(([name, when], i) => <li key={name + i} className={i === 0 ? "on" : undefined}>
        <span className="sim-avatar">{name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase()}</span>
        <span><strong>{name}</strong><small>{when}</small></span>
      </li>)}
    </ul>
    <div className="sim-stack">
      <dl className="sim-draft">
        <div><dt>Profile and CV</dt><dd>Visible</dd></div>
      </dl>
      <section className="sim-card sim-employer-view" aria-label="Assessment results as the employer sees them">
        <header><h5>Assessment results</h5>{s.shareResults ? <Status tone="good">Shared with consent</Status> : <Status>Hidden</Status>}</header>
        {s.shareResults
          ? <ul className="sim-skill-lines"><SkillLine name="SQL" value={84} /><SkillLine name="Excel" value={80} /></ul>
          : <p className="sim-small">{firstName(s.name)} has not shared assessment results for this application. <button type="button" className="sim-link" onClick={() => goTo("apply")}>Change the candidate's choice</button></p>}
      </section>
      {done
        ? <Note>{firstName(s.name)} is shortlisted by the recruiter.</Note>
        : <Button onClick={() => finish()}>Shortlist {firstName(s.name)}</Button>}
    </div>
  </div>;
}

function InviteScene({ s, set, finish, done }) {
  const types = {
    "Voice AI": "An AI interviewer asks planned and follow-up questions. A platform admin reviews the result before the company sees it.",
    "Live room": "A human interviewer meets the candidate in the platform's interview room. The interviewer controls transcription.",
    "Manual · Zoom": "The company shares its own meeting details. TalentForge records the invitation, not the call.",
  };
  const voice = s.interviewType === "Voice AI";
  return <div className="sim-stack">
    <div className="sim-seg" role="group" aria-label="Interview type">
      {Object.keys(types).map((type) => <button type="button" key={type} aria-pressed={s.interviewType === type} disabled={done} onClick={() => set({ interviewType: type })}>{type}</button>)}
    </div>
    <p className="sim-small">{types[s.interviewType]}</p>
    {voice ? <>
      <dl className="sim-draft">
        <div><dt>Language</dt><dd>
          <span className="sim-seg sim-seg-small" role="group" aria-label="Interview language">
            {["English", "বাংলা"].map((lang) => <button type="button" key={lang} aria-pressed={s.language === lang} disabled={done} onClick={() => set({ language: lang })}>{lang}</button>)}
          </span>
        </dd></div>
        <div><dt>Deadline</dt><dd>3 days after the invitation</dd></div>
        <div><dt>Topics</dt><dd><span className="sim-chip">SQL joins</span><span className="sim-chip">Data cleaning</span></dd></div>
        <div><dt>Must-ask</dt><dd>Tell us about a report you automated</dd></div>
        <div><dt>Proctoring</dt><dd>Camera, microphone and second-device checks on</dd></div>
      </dl>
      {done
        ? <Note>Invitation sent. It appears in the candidate's Assessments page. No message left this preview.</Note>
        : <Button onClick={() => finish()}>Send invitation</Button>}
    </> : <Note>This story continues with a Voice AI interview. <button type="button" className="sim-link" onClick={() => set({ interviewType: "Voice AI" })}>Switch back to Voice AI</button></Note>}
  </div>;
}

function InterviewScene({ s, set, finish, done }) {
  const shown = Math.max(1, Math.min(INTERVIEW.length, s.turn + 1));
  const transcriptRef = useRef(null);
  useEffect(() => {
    const box = transcriptRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [shown]);
  const finished = s.turn >= INTERVIEW.length - 1;
  const bangla = s.language === "বাংলা";
  return <div className="sim-stack">
    <div className="sim-exam-bar">
      <span className="sim-proctor">
        <Status tone="good">Camera · one face</Status>
        <Status tone="good">Microphone</Status>
        <Status tone="good">No second device</Status>
        <Status tone="rec">Recording · deleted after 3 days</Status>
      </span>
    </div>
    <ol className="sim-transcript" ref={transcriptRef} aria-label="Interview transcript" aria-live="polite">
      {INTERVIEW.slice(0, shown).map(([who, en, bn], i) => <li key={i} className={`sim-turn-${who}`}>
        <small>{who === "ai" ? "AI interviewer" : firstName(s.name)}</small>
        {bangla ? <p lang="bn">{bn(s)}</p> : <p>{en(s)}</p>}
      </li>)}
    </ol>
    {done
      ? <Note>Interview finished and sent for admin review. {COMPANY} cannot see it yet.</Note>
      : finished
        ? <Button onClick={() => finish()}>Finish interview</Button>
        : <Button onClick={() => set({ turn: s.turn + 2 > INTERVIEW.length - 1 ? INTERVIEW.length - 1 : s.turn + 2 })}>Answer</Button>}
  </div>;
}

function ReleaseScene({ s, set, finish, done }) {
  return <div className="sim-stack">
    <div className="sim-two">
      <section className="sim-card">
        <header><h5>Integrity</h5><Status tone="good">High</Status></header>
        <dl className="sim-facts">
          <div><dt>Honesty score</dt><dd>90 / 100 · advisory, editable</dd></div>
          <div><dt>Video</dt><dd>Kept 3 days, then deleted</dd></div>
        </dl>
        <ul className="sim-events"><li><span className="sim-mono">06:12</span>Looked away from the screen for 4 s</li></ul>
      </section>
      <section className="sim-card">
        <header><h5>Share with {COMPANY}</h5></header>
        <div className="sim-stack sim-tight">
          <Check label="Interview video" checked={s.shareVideo} onChange={(value) => set({ shareVideo: value })} disabled={done} />
          <Check label="Integrity report and snapshots" checked={s.shareIntegrity} onChange={(value) => set({ shareIntegrity: value })} disabled={done} />
          <p className="sim-small">The transcript and reviewer marks are released with approval. Baseline photos and dismissed flags never leave the admin console.</p>
        </div>
      </section>
    </div>
    {done
      ? <Note>Interview approved and released to {COMPANY}.</Note>
      : <Button onClick={() => finish()}>Approve and release</Button>}
  </div>;
}

function DecisionScene({ s, set, finish, done }) {
  const decisions = ["Invite to human interview", "Make an offer", "Not progressing"];
  return <div className="sim-stack">
    <dl className="sim-draft">
      <div><dt>Transcript</dt><dd>3 questions, 3 answers</dd></div>
      <div><dt>Reviewer marks</dt><dd>Communication 4 / 5 · SQL reasoning 4 / 5</dd></div>
      <div><dt>Interview video</dt><dd>{s.shareVideo ? "Shared · available until 18 Dec 2026" : "Not shared by the admin"}</dd></div>
      <div><dt>Integrity report</dt><dd>{s.shareIntegrity ? "Shared · trust label High" : "Not shared by the admin"}</dd></div>
      <div><dt>Assessment results</dt><dd>{s.shareResults ? "Shared by the candidate · SQL 84, Excel 80" : "Hidden by the candidate"}</dd></div>
    </dl>
    <div className="sim-seg sim-seg-wrap" role="group" aria-label="Recruiter decision">
      {decisions.map((d) => <button type="button" key={d} aria-pressed={s.decision === d} disabled={done} onClick={() => set({ decision: d })}>{d}</button>)}
    </div>
    {done
      ? <Note>Decision recorded by the recruiter: {s.decision}.</Note>
      : <Button onClick={() => finish()} disabled={!s.decision}>Record decision</Button>}
  </div>;
}

/* ---------- the simulation shell ---------- */

export default function DocumentationSimulation() {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const stageRef = useRef(null);
  const step = SIM_STEPS[index];
  const done = Boolean(state.done[step.id]);
  const finishedAll = SIM_STEPS.every((item) => state.done[item.id]);

  const set = useCallback((patch) => dispatch({ type: "set", patch }), []);
  const finish = (patch) => dispatch({ type: "complete", through: index, patch, only: true });
  const goTo = useCallback((target) => {
    setPlaying(false);
    const next = typeof target === "number" ? target : SIM_STEPS.findIndex((item) => item.id === target);
    if (next < 0 || next >= SIM_STEPS.length) return;
    // Jumping ahead fills in the earlier steps with their default outcome,
    // so every screen always shows a consistent story.
    if (next > 0) dispatch({ type: "complete", through: next - 1 });
    setIndex(next);
    const stage = stageRef.current;
    if (stage && stage.getBoundingClientRect().top < 0) stage.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, []);
  const restart = () => { setPlaying(false); dispatch({ type: "reset" }); setIndex(0); };

  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setTimeout(() => {
      if (!state.done[step.id]) dispatch({ type: "complete", through: index, only: true });
      else if (index < SIM_STEPS.length - 1) setIndex(index + 1);
      else setPlaying(false);
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [playing, index, state.done, step.id]);

  const Scene = step.Scene;
  const actor = ACTORS[step.actor];
  return <div className="sim" data-testid="docs-simulation" ref={stageRef}>
    <div className="sim-top">
      <p className="sim-mock"><b>MOCK</b> Fictional people and data. Nothing here is saved, sent, recorded or checked by AI</p>
      <div className="sim-controls">
        <button type="button" className="sim-ghost" onClick={() => setPlaying(!playing)} aria-pressed={playing}>
          <DocIcon name={playing ? "pause" : "play"} size={16} />{playing ? "Pause" : "Play the story"}
        </button>
        <button type="button" className="sim-ghost" onClick={restart}><DocIcon name="reset" size={16} />Restart</button>
      </div>
    </div>

    <div className="sim-body">
      <nav className="sim-outline" aria-label="Simulation steps">
        <ol>
          {SIM_STEPS.map((item, i) => <li key={item.id} className={`${state.done[item.id] ? "done" : ""}${i === index ? " current" : ""}`}>
            <button type="button" onClick={() => goTo(i)} aria-current={i === index ? "step" : undefined}>
              <span className="sim-outline-num">{state.done[item.id] ? <DocIcon name="tick" size={12} /> : i + 1}</span>
              <span><strong>{item.title}</strong><small>{ACTORS[item.actor].label}</small></span>
            </button>
          </li>)}
        </ol>
      </nav>

      <div className="sim-main">
        <header className="sim-step-head">
          <p className="sim-step-meta">Step {index + 1} of {SIM_STEPS.length} · <span className={`sim-actor sim-actor-${step.actor}`}>{actor.label}</span></p>
          <h3>{step.title}</h3>
          <p>{step.body}</p>
        </header>

        <div className={`sim-window sim-window-${step.actor}`}>
          <div className="sim-window-bar">
            <span className="sim-window-dots" aria-hidden="true"><i /><i /><i /></span>
            <span className="sim-window-title"><strong>{actor.workspace}</strong><span>{step.area}</span></span>
            <span className="sim-window-who">{step.actor === "company" ? COMPANY : step.actor === "admin" ? "Review team" : state.name}</span>
          </div>
          <div className="sim-screen" key={step.id}>
            <Scene s={state} set={set} finish={finish} done={done} goTo={goTo} />
          </div>
        </div>

        <ul className="sim-rules" aria-label="Rules that apply to this step">
          {step.rules.map((rule) => <li key={rule}><DocIcon name="shield" size={15} />{rule}</li>)}
        </ul>

        <div className="sim-nav">
          <button type="button" className="sim-btn sim-btn-secondary" onClick={() => goTo(index - 1)} disabled={index === 0}><DocIcon name="back" size={16} />Previous</button>
          <div className="sim-progress" role="progressbar" aria-label="Simulation progress" aria-valuemin={1} aria-valuemax={SIM_STEPS.length} aria-valuenow={index + 1}>
            <i style={{ width: `${((index + 1) / SIM_STEPS.length) * 100}%` }} />
          </div>
          {index < SIM_STEPS.length - 1
            ? <button type="button" className={`sim-btn ${done ? "sim-btn-primary" : "sim-btn-secondary"}`} onClick={() => goTo(index + 1)}>{done ? "Next step" : "Skip to next step"}<DocIcon size={16} /></button>
            : <button type="button" className="sim-btn sim-btn-secondary" onClick={restart}><DocIcon name="reset" size={16} />Restart story</button>}
        </div>

        {finishedAll && <section className="sim-trail" aria-labelledby="sim-trail-title">
          <h4 id="sim-trail-title">Evidence trail</h4>
          <p className="sim-small">Every step above, in order, with who acted. In the real product each of these is an audited record.</p>
          <ol>{state.log.map((entry, i) => <li key={entry.id + i}><span className={`sim-actor sim-actor-${entry.actor}`}>{ACTORS[entry.actor].label}</span>{entry.text}</li>)}</ol>
        </section>}
      </div>
    </div>
  </div>;
}
