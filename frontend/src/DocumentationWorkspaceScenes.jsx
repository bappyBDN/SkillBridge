import { createContext, useContext, useState } from "react";
import DocIcon from "./DocIcon.jsx";

// Deliberately independent of the real workspace, API client and auth helpers.
// Every state change here exists only in this mounted documentation preview.
export const DOC_SCENARIO = { candidateName: "Sadia Rahman", companyName: "Northstar Analytics", jobTitle: "Junior Data Analyst" };
export const DocumentationScenarioContext = createContext({ scenario: DOC_SCENARIO, updateScenario: () => {} });
export const DOC_WORKSPACE_NAV = {
  candidate: [["overview", "Overview", "grid"], ["profile", "My profile", "users"], ["apply", "Find jobs", "briefcase"], ["applications", "Applications", "file"], ["examsetup", "Assessments", "check"], ["learn", "Learning", "book"], ["passport", "Skill Passport", "badge"], ["copilot", "AI Copilot", "spark"], ["privacy", "Privacy & account", "shield"]],
  company: [["overview", "Overview", "grid"], ["job", "Jobs", "briefcase"], ["applicants", "Applicants", "users"], ["analytics", "Analytics", "grid"], ["copilot", "AI Copilot", "spark"], ["team", "Team", "users"], ["verification", "Settings", "building"], ["security", "Security", "shield"]],
};

export const DOC_SCREEN_AREAS = {
  access: "Account access", profile: "My profile", overview: "Overview", examsetup: "Assessments / Setup", exam: "Assessments / Initial exam", review: "Assessments / Result review", learn: "Learning", retake: "Skill Journey / Profile retake", passport: "Skill Passport", apply: "Find jobs", applications: "Applications", interview: "Assessments / Voice AI interview", live: "Live interview room", copilot: "AI Copilot", privacy: "Privacy & account", organisation: "Settings / Organisation", verification: "Settings / Verification", job: "Jobs / New job", publish: "Jobs / Publication", lifecycle: "Jobs / History", applicants: "Applicants / Candidate detail", pipeline: "Applicants / Pipeline", results: "Applicants / Interview result", team: "Team", analytics: "Analytics", security: "Security / Sessions",
};

function Badge({ children, pending = false }) {
  return <span className={`dg-pill${pending ? " dg-pill-warning" : ""}`}>{children}</span>;
}

function LocalField({ label, initial = "", multiline = false, options, onUpdate }) {
  const [value, setValue] = useState(initial);
  const update = event => { setValue(event.target.value); onUpdate?.(event.target.value); };
  return <label className="dgx-field"><span>{label}</span>{options
    ? <select aria-label={label} value={value} onChange={update}>{options.map(option => <option key={option}>{option}</option>)}</select>
    : multiline ? <textarea aria-label={label} rows={3} value={value} onChange={update} spellCheck={false} />
      : <input aria-label={label} value={value} onChange={update} autoComplete="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true" />}</label>;
}

function Switches({ labels, value, onChange, label }) {
  return <div className="dgx-tabs" role="group" aria-label={label}>{labels.map(item => <button type="button" key={item} aria-pressed={value === item} onClick={() => onChange(item)}>{item}</button>)}</div>;
}

function MiniAction({ children, onClick, pressed, disabled = false }) {
  return <button type="button" className="dgx-action" onClick={onClick} aria-pressed={pressed} disabled={disabled}>{children}</button>;
}

function Panel({ title, caption, children, icon = "grid" }) {
  return <div className="dgx-panel"><div className="dgx-panel-title"><span><DocIcon name={icon} size={17} />{title}</span>{caption && <small>{caption}</small>}</div>{children}</div>;
}

function Person({ name, detail = "Junior Data Analyst · SQL / Python", initials = "SR" }) {
  const { scenario } = useContext(DocumentationScenarioContext);
  return <div className="dg-person"><span className="dg-avatar">{initials}</span><div><strong>{name || scenario.candidateName}</strong><small>{detail}</small></div><Badge>MOCK</Badge></div>;
}

function AccountScene({ company, authMode, setAuthMode, stage }) {
  const [google, setGoogle] = useState(false);
  const [reset, setReset] = useState(false);
  return <div className="dgx-auth"><div className="dgx-auth-brand">TF <Badge>Secure account access</Badge></div><span className="dgx-muted">Your TalentForge account</span><h4>{authMode === "signin" ? "Welcome back" : "Create your account"}</h4><p>{company ? "One workspace for your next great hire." : "Build your profile. Make your skills visible."}</p><Switches label="Mock account mode" labels={["Sign up", "Sign in"]} value={authMode === "signin" ? "Sign in" : "Sign up"} onChange={value => { setAuthMode(value === "Sign in" ? "signin" : "signup"); setGoogle(false); setReset(false); }} />
    {authMode === "signup" && <div className="dgx-form-pair"><LocalField label="Account type" initial={company ? "Company" : "Candidate"} options={[company ? "Company" : "Candidate"]} /><LocalField label="Example name" initial={company ? "Demo Recruiter" : "Sadia Rahman"} /></div>}
    <LocalField label="Example email · fictional data only" initial={company ? "recruiter@example.invalid" : "candidate@example.invalid"} /><div className="dg-dummy-password"><span>Password · illustration only</span><div>•••••••••••• <small>No password needed</small></div></div>
    {authMode === "signin" && <MiniAction onClick={() => setReset(!reset)}>Preview password reset</MiniAction>}
    {reset && <div className="dg-scene-notice">MOCK reset flow: enter your email → request a reset link → choose a new password. No email is sent.</div>}
    <div className="dgx-or"><span />or<span /></div><button type="button" className="dgx-google" onClick={() => setGoogle(true)}><span aria-hidden="true">G</span>Preview Google sign-in<DocIcon name="arrow" size={16} /></button><p className="dgx-muted">Shown in the live app when Google authentication is configured.</p>
    {google && <div className="dg-scene-notice">MOCK Google flow: choose a Google account → backend verifies the ID token → your workspace opens. No Google popup or sign-in request was made.</div>}{stage > 0 && <div className="dg-scene-notice">MOCK account access complete · role-specific workspace opens next.</div>}
  </div>;
}

function ProfileScene({ stage }) {
  const { scenario, updateScenario } = useContext(DocumentationScenarioContext);
  const [mode, setMode] = useState("CV import");
  const [parsed, setParsed] = useState(false);
  const [section, setSection] = useState("Experience");
  return <><Person detail="Professional profile · editable draft" /><Switches label="Profile creation method" labels={["CV import", "Manual entry"]} value={mode} onChange={setMode} />
    {mode === "CV import" && <div className="dgx-upload"><DocIcon name="file" size={27} /><div><strong>sample-cv.pdf</strong><small>Bundled fictional example · no file picker or upload</small></div><MiniAction onClick={() => setParsed(true)}>{parsed ? "Sample analysed" : "Analyse sample CV"}</MiniAction></div>}
    {parsed && <div className="dgx-data-flow"><span>CV text</span><DocIcon size={14} /><span>Redact PII</span><DocIcon size={14} /><span>Validated draft</span><DocIcon size={14} /><span>Your review</span></div>}
    <LocalField label="Candidate display name · fictional only" initial={scenario.candidateName} onUpdate={value => updateScenario("candidateName", value)} /><div className="dgx-form-pair"><LocalField label="Headline" initial="Junior Data Analyst" /><LocalField label="Location" initial="Dhaka, Bangladesh" /></div><Switches label="Profile sections" labels={["Experience", "Education", "Projects"]} value={section} onChange={setSection} />
    <LocalField key={section} label={`${section} · editable example`} multiline initial={section === "Experience" ? "Analytics intern · prepared SQL reports and documented data-quality checks." : section === "Education" ? "BSc in Computer Science · university coursework in databases and statistics." : "Sales reporting dashboard · SQL, Python and Power BI. Built the cleaning and reporting workflow."} />
    <div className="dg-inline-heading">Confirmed skills <Badge pending={!stage}>{stage ? "Confirmed" : "Awaiting your confirmation"}</Badge></div><div className="dg-skill-chips">{["SQL", "Python", "Git"].map(skill => <span key={skill}>{skill}</span>)}</div><p className="dgx-muted">Edit examples freely. Your changes stay inside this preview.</p>
  </>;
}

function OverviewScene({ company, stage, navigate }) {
  const items = company ? [["3", "Jobs", "job"], ["8", "Applicants", "applicants"], ["2", "Interview invitations", "interview"]] : [["3", "Confirmed skills", "profile"], ["2", "Applications", "applications"], ["1", "Interview invitation", "interview"]];
  return <><div className="dgx-welcome"><span>YOUR {company ? "HIRING" : "CAREER"} WORKSPACE</span><h4>{company ? "Good morning, Northstar." : "Welcome back, Sadia."}</h4><p>{company ? "Keep roles, people and next steps connected." : "Your next opportunity starts with a clear next step."}</p><Badge>MOCK scenario data</Badge></div><div className="dgx-metrics">{items.map(([value, label, id]) => <button type="button" key={label} onClick={() => navigate(id)}><small>{label}</small><strong>{value}</strong><span>Explore <DocIcon size={14} /></span></button>)}</div><Panel title="What needs your attention" icon="check"><div className="dgx-task-row"><span className="dgx-task-dot" /><div><strong>{company ? "Junior Data Analyst · applicants to review" : "Northstar Analytics · interview invitation"}</strong><small>{company ? "Evidence visibility depends on candidate consent." : "Review the invitation, session consent and deadline."}</small></div></div><div className="dgx-task-row"><span className="dgx-task-dot" /><div><strong>{company ? "Keep your job requirements up to date" : "Complete your verified-skill journey"}</strong><small>{company ? "Revisions remain in the job history." : "Profile → assess → learn → Skill Passport."}</small></div></div></Panel>{stage > 0 && <div className="dg-scene-notice">MOCK notification read. Use the dashboard cards to explore another screen.</div>}</>;
}

function SetupScene({ stage }) {
  const labels = ["Monitoring consent", "Local models ready", "Camera & microphone", "Identity check / manual-review acknowledgement", "Entire-screen sharing", "Full-screen mode"];
  const [checks, setChecks] = useState([]);
  const ready = stage > 0 || checks.length === labels.length;
  return <><div className="dg-inline-heading">Before your assessment <Badge pending={!ready}>{ready ? "Ready · MOCK" : "Setup required"}</Badge></div><div className="dgx-checklist">{labels.map((label, i) => <label key={label}><input type="checkbox" checked={stage > 0 || checks.includes(label)} onChange={event => setChecks(current => event.target.checked ? [...current, label] : current.filter(item => item !== label))} /><span><strong>{String(i + 1).padStart(2, "0")} · {label}</strong><small>{i === 3 ? "A mismatch can be referred to a person; it is not an automatic rejection." : i === 4 ? "The real browser picker must report the whole monitor." : "Simulated readiness only—no device or permission is used."}</small></span><DocIcon name="check" size={18} /></label>)}</div><div className="dgx-readiness"><span style={{ width: `${stage ? 100 : checks.length / labels.length * 100}%` }} /></div><p className="dgx-muted">{stage ? labels.length : checks.length} of {labels.length} checks illustrated. On the real exam, required readiness is enforced before starting.</p></>;
}

function ExamScene({ stage }) {
  const [question, setQuestion] = useState(0);
  const [answers, setAnswers] = useState(["", "", ""]);
  const [saved, setSaved] = useState([]);
  const [flagged, setFlagged] = useState([]);
  const prompts = ["Outline how you would validate a new dashboard’s source data.", "Describe the trade-off between a clear report and a very detailed report.", "Explain how you would document a reproducible analysis for a teammate."];
  return <><div className="dgx-exam-top"><span><DocIcon name="check" size={16} />Initial assessment</span><Badge pending>{stage ? "Submitted for review" : "Timer illustration · 40:00"}</Badge></div><div className="dgx-exam-layout"><div className="dgx-question-palette"><small>PREVIEW ITEMS</small>{prompts.map((_, i) => <button type="button" key={i} aria-pressed={question === i} className={saved.includes(i) ? "is-saved" : ""} onClick={() => setQuestion(i)}>{i + 1}{flagged.includes(i) ? " ⚑" : ""}</button>)}<span>3 illustrations<br />not the full 40-question exam</span></div><div><div className="dg-inline-heading">Question {question + 1}<MiniAction onClick={() => setFlagged(current => current.includes(question) ? current.filter(item => item !== question) : [...current, question])}>{flagged.includes(question) ? "Unflag question" : "Flag question"}</MiniAction></div><span className="dgx-muted">MOCK SCENARIO · NOT A STORED EXAM QUESTION</span><h4 className="dgx-question-text">{prompts[question]}</h4><label className="dgx-field"><span>Try a fictional answer · never sent for grading</span><textarea rows={4} value={answers[question]} onChange={event => setAnswers(current => current.map((value, i) => i === question ? event.target.value : value))} placeholder="Describe your approach…" /></label><MiniAction onClick={() => setSaved(current => current.includes(question) ? current : [...current, question])}>Save preview answer</MiniAction>{saved.includes(question) && <span className="dgx-save-note">Saved locally for this preview</span>}</div></div><div className="dgx-monitor-strip">{["Camera", "Mic", "Screen", "Full screen"].map(item => <span key={item}><i />{item} · simulated</span>)}</div><p className="dgx-muted">The real server owns the deadline. Stored keys and rubrics—not this preview or a live LLM—drive scoring.</p></>;
}

function ReviewScene({ stage, onReopen }) {
  const [academic, setAcademic] = useState(false);
  const [integrity, setIntegrity] = useState(false);
  const toggle = (label, done, change) => {
    if (stage > 0) {
      onReopen();
      setAcademic(label !== "Academic review");
      setIntegrity(label !== "Integrity review");
    } else change(!done);
  };
  const released = stage > 0 || academic && integrity;
  return <><Person detail="Initial assessment · review & publication" /><div className="dgx-approval-grid">{[["Academic review", academic || stage > 0, setAcademic], ["Integrity review", integrity || stage > 0, setIntegrity]].map(([label, done, change]) => <div key={label}><DocIcon name={done ? "check" : "lock"} size={24} /><strong>{label}</strong><small>{label === "Academic review" ? "Stored keys, rubrics and reviewer marks" : "Separate advisory signals and context"}</small><MiniAction onClick={() => toggle(label, done, change)}>{done ? `Reopen ${label.toLowerCase()}` : `Preview ${label.toLowerCase()} approval`}</MiniAction></div>)}</div><div className={`dgx-release ${released ? "is-released" : ""}`}><DocIcon name={released ? "badge" : "lock"} size={25} /><div><strong>{released ? "Verified release · MOCK" : "Verified result stays locked"}</strong><small>{released ? "Approved result → learning plan → signed Skill Passport" : "Both academic and integrity approval are required."}</small></div><Badge pending={!released}>{released ? "Published" : "Pending"}</Badge></div><p className="dgx-muted">This simulates authorised reviewer decisions. Candidates cannot approve their own results.</p></>;
}

function LearningScene({ stage }) {
  const [topic, setTopic] = useState("SQL");
  const [progress, setProgress] = useState({});
  return <><div className="dg-inline-heading">Your next learning steps <Badge>MOCK / Curated</Badge></div><Switches label="Learning topics" labels={["SQL", "Python", "Git"]} value={topic} onChange={setTopic} /><div className="dgx-learning-card"><span className="dgx-course-icon"><DocIcon name="book" size={30} /></span><div><small>ILLUSTRATIVE CATALOGUE RESOURCE</small><h4>{topic === "SQL" ? "Working with joined tables" : topic === "Python" ? "A reproducible data-cleaning workflow" : "A clearer project history"}</h4><p>Matched to assessed topic evidence. Real resources include reviewed source links and a reason for the recommendation.</p><Badge>{progress[topic] || (stage && topic === "SQL" ? "In progress" : "Suggested")}</Badge></div></div><div className="dgx-inline-actions"><MiniAction onClick={() => setProgress(current => ({ ...current, [topic]: "In progress" }))}>Start this sample resource</MiniAction><MiniAction onClick={() => setProgress(current => ({ ...current, [topic]: "Completed" }))}>Mark sample completed</MiniAction></div><Panel title="What completion means" icon="help"><p>Learning progress does not change exam marks or automatically certify a skill. A later eligible retake provides new evidence.</p></Panel></>;
}

function PassportScene({ stage }) {
  const { scenario } = useContext(DocumentationScenarioContext);
  const [revoked, setRevoked] = useState(false);
  const [verify, setVerify] = useState(false);
  return <><div className="dg-passport"><div className="dg-inline-heading"><strong>TalentForge</strong><DocIcon name="badge" size={32} /></div><small>MOCK · SKILL PASSPORT</small><h4>{scenario.candidateName}</h4><p>Reviewed assessment evidence · linked to an approved release</p><div className="dg-skill-chips">{["SQL", "Python", "Git"].map(skill => <span key={skill}>{skill}</span>)}</div><div className="dg-passport-bottom"><DocIcon name={revoked ? "lock" : "shield"} size={18} /><span>{revoked ? "Revoked in preview · no longer publicly valid" : "Signature + current review state + release revision checked"}</span></div></div><div className="dgx-inline-actions"><MiniAction onClick={() => setVerify(!verify)}>Preview public verification</MiniAction><MiniAction disabled={revoked} onClick={() => setRevoked(true)}>Revoke sample link</MiniAction></div>{verify && <div className="dgx-release"><DocIcon name={revoked ? "lock" : "check"} /><div><strong>{revoked ? "Verification: revoked · MOCK" : "Verification: valid · MOCK"}</strong><small>No public link was issued. This is a simulated verification response.</small></div></div>}{stage > 0 && <div className="dg-scene-notice">MOCK sharing preview opened. Real passports can be shared or printed from the account.</div>}<p className="dgx-muted">A Skill Passport records reviewed evidence. It is not an accredited qualification.</p></>;
}

function JobSearchScene({ sharing, setSharing, stage }) {
  const { scenario } = useContext(DocumentationScenarioContext);
  const [search, setSearch] = useState("");
  const [location, setLocation] = useState("All locations");
  const jobs = [{ title: scenario.jobTitle, place: "Dhaka · Hybrid", skills: "SQL · Python · Data visualisation" }, { title: "Reporting Analyst", place: "Remote", skills: "SQL · Excel · Reporting" }];
  const visible = jobs.filter(job => `${job.title} ${job.skills}`.toLowerCase().includes(search.toLowerCase()) && (location === "All locations" || job.place.includes(location)));
  return <><div className="dgx-search-row"><label className="dgx-field"><span>Search sample jobs</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Job title or skill" /></label><label className="dgx-field"><span>Location</span><select value={location} onChange={event => setLocation(event.target.value)}>{["All locations", "Dhaka", "Remote"].map(item => <option key={item}>{item}</option>)}</select></label></div><div className="dgx-job-list">{visible.map(job => <div key={job.title}><span className="dg-avatar">NA</span><div><strong>{job.title}</strong><small>Northstar Analytics · {job.place}</small><span>{job.skills}</span></div><Badge>MOCK</Badge></div>)}{visible.length === 0 && <p>No sample jobs match. Try SQL or clear your filters.</p>}</div><label className="dg-sharing"><input type="checkbox" checked={sharing} onChange={event => setSharing(event.target.checked)} /><span><strong>Share my released assessment results</strong><small>Separate from the CV visible with your application. Optional and revocable.</small></span></label><div className="dg-employer-view"><small>SIMULATED EMPLOYER VIEW</small><div><DocIcon name="file" size={18} />Application profile & CV <Badge>Visible</Badge></div><div><DocIcon name={sharing ? "badge" : "lock"} size={18} />Scores & Skill Passport <Badge pending={!sharing}>{sharing ? "Shared with consent" : "Hidden"}</Badge></div></div>{stage > 0 && <div className="dg-scene-notice">MOCK application received · no company was contacted.</div>}</>;
}

function ApplicationsScene({ stage }) {
  const [filter, setFilter] = useState("Active");
  const [withdrawn, setWithdrawn] = useState(false);
  return <><Switches label="Application list filter" labels={["Active", "History"]} value={filter} onChange={setFilter} /><Panel title={filter === "Active" ? "Junior Data Analyst" : "Application history"} caption="Northstar Analytics · MOCK" icon="briefcase"><div className="dgx-status-timeline">{["Applied", "In review", "Interview invitation"].map((item, i) => <div key={item}><span>{i + 1}</span><div><strong>{item}</strong><small>{i === 2 ? stage ? "Invitation accepted in preview" : "Review the session details before accepting" : "Recorded in the fictional application history"}</small></div></div>)}</div><Badge pending={withdrawn}>{withdrawn ? "Withdrawn · MOCK" : stage ? "Interview accepted · MOCK" : "Invitation awaiting response"}</Badge></Panel><div className="dgx-inline-actions"><MiniAction onClick={() => setWithdrawn(true)} disabled={withdrawn}>Withdraw sample application</MiniAction><span className="dgx-muted">A real withdrawal is permission- and status-checked.</span></div></>;
}

function VoiceScene({ company, stage }) {
  const [method, setMethod] = useState("Voice AI");
  const [turn, setTurn] = useState(0);
  const [language, setLanguage] = useState("English");
  const [questions, setQuestions] = useState(["What did you personally build in your project?"]);
  const states = ["Question visible · AI asks", "Hand-over · get ready", "Listening · candidate answers", "Answer saved · follow-up", "Submitted · admin review pending"];
  if (company) return <><Switches label="Interview method" labels={["Voice AI", "Live room", "Manual / Zoom"]} value={method} onChange={setMethod} /><div className="dgx-form-pair"><LocalField label="Language" initial="English" options={["English", "Bangla"]} /><LocalField label={method === "Voice AI" ? "Deadline" : "Scheduled time"} initial={method === "Voice AI" ? "3 days" : "Example: 18 December, 10:00 UTC"} /></div>{method === "Voice AI" ? <><div className="dgx-form-pair"><LocalField label="Proctoring level" initial="Standard" options={["Off", "Light", "Standard", "Strict"]} /><LocalField label="Topics / question budget" initial="5 topics · up to 12 questions" /></div><Panel title="Company questions" caption="Must-ask · retained by server" icon="file">{questions.map((question, i) => <LocalField key={i} label={`Question ${i + 1}`} initial={question} />)}<MiniAction onClick={() => setQuestions(current => current.length < 5 ? [...current, "Describe a technical trade-off you made."] : current)} disabled={questions.length >= 5}>Add sample question</MiniAction></Panel></> : method === "Live room" ? <Panel title="Human-led live room" icon="users"><p>A scheduled room connects candidate and interviewer. Transcription and reporting follow the session’s controls and consent.</p><LocalField label="Invitation note" initial="Please join the scheduled room after the device checks." /></Panel> : <><LocalField label="Example meeting link" initial="https://example.invalid/mock-meeting" /><LocalField label="Candidate instructions" initial="Join at the agreed time. This is an illustrative meeting, not a real booking." multiline /></>}{stage > 0 && <div className="dg-scene-notice">MOCK {method} invitation prepared · no message, room or meeting was created.</div>}</>;
  const current = stage > 0 ? 4 : turn;
  return <><div className="dg-inline-heading">Voice AI interview <Badge pending>{states[current]}</Badge></div><Switches label="Interview preview language" labels={["English", "Bangla"]} value={language} onChange={setLanguage} /><div className={`dgx-voice-stage voice-stage-${current}`}><span className="dg-voice-orb"><DocIcon name="mic" size={35} /></span><h4>{current === 2 ? "Your answer has the floor." : current === 4 ? "Ready for human review." : "One question. Your own experience."}</h4><div className="dg-chat-bubble"><small>ILLUSTRATIVE QUESTION · NOT A LIVE INTERVIEW</small><p lang={language === "Bangla" ? "bn" : "en"}>{language === "Bangla" ? "আপনার ড্যাশবোর্ড প্রকল্পে আপনি নিজে কী কাজ করেছেন?" : "Tell me about your dashboard project. What was your own contribution?"}</p></div>{current >= 2 && current < 4 && <div className="dgx-transcript"><small>MOCK ANSWER PREVIEW</small>I cleaned the source data, checked totals and documented the reporting assumptions.</div>}</div><div className="dgx-voice-state-path">{["Asking", "Ready", "Listening", "Saved", "Review"].map((item, i) => <span key={item} className={current === i ? "is-current" : ""}>{item}</span>)}</div><MiniAction onClick={() => setTurn(value => (value + 1) % states.length)}>Preview next interview state</MiniAction><p className="dgx-muted">No speech, microphone or AI call. In a real session the interviewer never asks over an active answer; company results stay locked until admin approval.</p></>;
}

function LiveScene({ company, stage }) {
  const [muted, setMuted] = useState(false);
  const [camera, setCamera] = useState(true);
  const [transcript, setTranscript] = useState(false);
  return <><div className="dg-inline-heading">Junior Data Analyst · live room <Badge>MOCK call</Badge></div><div className="dgx-call-grid">{[["SR", "Sadia · Candidate"], ["DR", "Demo Recruiter · Interviewer"]].map(([initials, label], i) => <div key={label}><span>{!camera && (company ? i === 1 : i === 0) ? <DocIcon name="users" size={28} /> : initials}</span><small>{label}</small><Badge>{muted && (company ? i === 1 : i === 0) ? "Muted" : "Illustration"}</Badge></div>)}</div><div className="dgx-call-controls"><MiniAction onClick={() => setMuted(!muted)} pressed={muted}><DocIcon name="mic" size={16} />{muted ? "Unmute preview" : "Mute preview"}</MiniAction><MiniAction onClick={() => setCamera(!camera)} pressed={camera}>{camera ? "Hide preview camera" : "Show preview camera"}</MiniAction>{company && <MiniAction onClick={() => setTranscript(!transcript)} pressed={transcript}>{transcript ? "Pause sample transcript" : "Preview transcription"}</MiniAction>}</div><Panel title={company ? "Interviewer panel" : "Session status"} icon="file">{company && transcript ? <div className="dgx-transcript"><small>MOCK TRANSCRIPT</small><p>Interviewer: What did you build yourself?</p><p>Candidate: The source-data cleaning and dashboard checks.</p></div> : <p>{company ? "You control transcription for this session. Review timeline events as context, not verdicts." : "The interviewer controls transcription. The live app shows its current status; this guide does not connect to a room."}</p>}</Panel>{stage > 0 && <div className="dg-scene-notice">{company ? "MOCK report: session timeline, permitted transcript and human review context." : "MOCK call ended. Your real devices were never used."}</div>}</>;
}

function CopilotScene({ company, stage }) {
  const prompts = company ? ["Job → skills", "Shortlist draft", "Evidence summary", "Feedback draft"] : ["Study plan", "Skill gaps", "Practice prompts", "Application note"];
  const [intent, setIntent] = useState(prompts[0]);
  const [generated, setGenerated] = useState(false);
  return <><div className="dgx-copilot-head"><span><DocIcon name="spark" size={26} /></span><div><h4>{company ? "Hiring Copilot" : "Career Coach"}</h4><p>Role-scoped context. Useful drafts. Human control.</p></div></div><div className="dgx-prompt-grid">{prompts.map(prompt => <button type="button" key={prompt} aria-pressed={intent === prompt} onClick={() => { setIntent(prompt); setGenerated(false); }}>{prompt}<DocIcon name="arrow" size={15} /></button>)}</div><LocalField key={intent} label="Example request · fictional text only" initial={company ? `Create a ${intent.toLowerCase()} for the Junior Data Analyst role.` : `Help me with a ${intent.toLowerCase()} based on my reviewed skills.`} multiline /><MiniAction onClick={() => setGenerated(true)}>Show sample copilot response</MiniAction>{(generated || stage > 0) && <Panel title={`${intent} · MOCK draft`} caption="Not applied automatically" icon="spark"><p>{company ? "Review SQL, Python and data-visualisation evidence for applicants who consented to share it. Treat the shortlist and feedback as drafts; a recruiter must decide and record the next action." : "Start with a reviewed SQL resource, practise explaining data-quality checks, then revisit your eligible retake. Any application note should describe only evidence you can support."}</p><div className="dgx-data-flow"><span>Scoped context</span><DocIcon size={14} /><span>Advisory draft</span><DocIcon size={14} /><span>Human review</span></div></Panel>}<p className="dgx-muted">This is a prewritten illustration, not an AI-generated recommendation. No provider or MCP server is called.</p></>;
}

function OrganisationScene() {
  const { scenario, updateScenario } = useContext(DocumentationScenarioContext);
  return <><Panel title="Company profile" caption="Owner-managed" icon="building"><LocalField label="Organisation name" initial={scenario.companyName} onUpdate={value => updateScenario("companyName", value)} /><LocalField label="Website" initial="https://example.invalid" /></Panel><div className="dgx-release"><DocIcon name="lock" size={24} /><div><strong>Verification is a separate review</strong><small>Save your profile, submit business details, then wait for the platform-admin decision.</small></div></div></>;
}

function JobEditorScene({ stage }) {
  const { scenario, updateScenario } = useContext(DocumentationScenarioContext);
  const [skills, setSkills] = useState(["SQL", "Python"]);
  return <><div className="dg-inline-heading">Create a job <Badge pending>{stage ? "Draft saved" : "New draft"}</Badge></div><LocalField label="Job title" initial={scenario.jobTitle} onUpdate={value => updateScenario("jobTitle", value)} /><div className="dgx-form-pair"><LocalField label="Location / work mode" initial="Dhaka · Hybrid" /><LocalField label="Employment type" initial="Full-time" options={["Full-time", "Part-time", "Contract", "Internship"]} /></div><LocalField label="Role description" initial="Write SQL reports, validate data quality and explain dashboard findings to non-technical colleagues." multiline /><div className="dg-inline-heading">Required skills <small>Click to select</small></div><div className="dgx-skill-select">{["SQL", "Python", "Data visualisation", "Git"].map(skill => <button type="button" key={skill} aria-pressed={skills.includes(skill)} onClick={() => setSkills(current => current.includes(skill) ? current.filter(item => item !== skill) : [...current, skill])}>{skills.includes(skill) && <DocIcon name="check" size={14} />}{skill}</button>)}</div><div className="dgx-form-pair"><LocalField label="Salary range · example" initial="BDT 35,000–50,000 / month" /><LocalField label="Application deadline · example" initial="A future date, checked on submission" /></div><p className="dgx-muted">This editor only changes a sample draft. The real form validates required details, salary bounds, deadline and permissions.</p></>;
}

function LifecycleScene({ stage }) {
  const [paused, setPaused] = useState(false);
  const [tab, setTab] = useState("Job details");
  return <><div className="dg-inline-heading">Junior Data Analyst <Badge pending={paused}>{paused ? "Paused · MOCK" : "Published · MOCK"}</Badge></div><Switches label="Job management view" labels={["Job details", "History"]} value={tab} onChange={setTab} />{tab === "Job details" ? <><LocalField label="Example job description revision" initial="Build reliable SQL reports and document the data checks." multiline /><MiniAction onClick={() => setPaused(!paused)}>{paused ? "Resume sample role" : "Pause sample role"}</MiniAction><p className="dgx-muted">Pausing stops the fictional role’s application flow. Closed jobs are final and cannot be edited.</p></> : <div className="dgx-status-timeline">{[...(stage ? ["Revision 3 · saved in this preview"] : []), "Revision 2 · description updated", "Revision 1 · role created"].map(item => <div key={item}><span><DocIcon name="file" size={14} /></span><div><strong>{item}</strong><small>MOCK history snapshot · actor and time retained in the real app</small></div></div>)}</div>}</>;
}

function ApplicantsScene({ stage }) {
  const [shared, setShared] = useState(false);
  const [tab, setTab] = useState("Profile & CV");
  return <><Person /><Switches label="Applicant evidence tabs" labels={["Profile & CV", "Assessment evidence", "Private notes"]} value={tab} onChange={setTab} />{tab === "Profile & CV" ? <Panel title="Application profile" caption="Own applicant only" icon="file"><p>Dashboard project · SQL and Python · experience from analytics coursework.</p><div className="dgx-upload"><DocIcon name="file" size={24} /><div><strong>sample-cv.pdf</strong><small>Fictional file illustration · no personal document</small></div></div></Panel> : tab === "Assessment evidence" ? <><label className="dg-sharing"><input type="checkbox" checked={shared} onChange={event => setShared(event.target.checked)} /><span><strong>Preview candidate sharing consent</strong><small>Only the real candidate can grant this permission.</small></span></label><div className="dgx-release"><DocIcon name={shared ? "badge" : "lock"} size={24} /><div><strong>{shared ? "Released evidence visible · MOCK" : "Assessment scores hidden"}</strong><small>{shared ? "A published assessment and passport can now be included in the employer view." : "No result-sharing consent for this fictional application."}</small></div></div></> : <LocalField label="Private recruiter note · fictional only" initial="Ask about the candidate’s own contribution to the data-validation workflow." multiline />}<div className="dg-pipeline">{["Applied", "In review", "Shortlisted"].map((item, i) => <div key={item} className={(stage ? i === 2 : i === 1) ? "is-current" : ""}><span>{item}</span>{(stage ? i === 2 : i === 1) && <span className="dg-pipeline-person">SR <small>Sadia · MOCK</small></span>}</div>)}</div></>;
}

function PipelineScene({ stage }) {
  const [selected, setSelected] = useState("Human interview");
  const [decision, setDecision] = useState("");
  return <><Person detail="Application workflow · recruiter decision" /><div className="dgx-pipeline-board">{["In review", "Human interview", "On hold", "Offer"].map(item => <button type="button" key={item} aria-pressed={(decision || (stage ? "Human interview" : selected)) === item} onClick={() => setSelected(item)}><span>{item}</span>{(decision || (stage ? "Human interview" : selected)) === item && <div>SR <strong>Sadia Rahman</strong><small>MOCK applicant</small></div>}</button>)}</div><LocalField label="Reason / private decision note" initial="Discuss project ownership and explain the next interview step." multiline /><MiniAction onClick={() => setDecision(selected)}>Preview selected stage</MiniAction><div className="dgx-muted">Preview: {decision || selected}. In the real app, only permitted stage transitions are accepted and reasons are required where applicable.</div></>;
}

function TeamScene({ stage }) {
  const [role, setRole] = useState("Recruiter");
  const [revoked, setRevoked] = useState(false);
  const abilities = role === "Recruiter" ? "Manage jobs and applicant pipeline within company permissions." : role === "Hiring Manager" ? "Review applicants and permitted interview/pipeline actions; no owner-only settings." : "Read permitted workspace information; no job publishing or stage changes.";
  return <><LocalField label="Fictional teammate email" initial="teammate@example.invalid" /><label className="dgx-field"><span>Invitation role</span><select value={role} onChange={event => setRole(event.target.value)}>{["Recruiter", "Hiring Manager", "Viewer"].map(item => <option key={item}>{item}</option>)}</select></label><Panel title={`${role} permissions`} icon="shield"><p>{abilities}</p></Panel><div className="dgx-member"><span className="dg-avatar">DR</span><div><strong>Demo Recruiter</strong><small>{revoked ? "Access revoked · MOCK" : "Active fictional membership"}</small></div><MiniAction onClick={() => setRevoked(true)} disabled={revoked}>Revoke sample access</MiniAction></div>{stage > 0 && <div className="dg-scene-notice">MOCK invitation token: example-only-not-a-real-token. In the app, share the generated token securely with the invited teammate.</div>}</>;
}

function AnalyticsScene() {
  const [view, setView] = useState("Pipeline stages");
  const rows = view === "Pipeline stages" ? [["Applied", 8], ["In review", 5], ["Interview", 2], ["Offer", 1]] : [["Published", 3], ["Draft", 2], ["Paused", 1]];
  return <><div className="dg-inline-heading">Workspace activity <Badge>MOCK counts</Badge></div><Switches label="Analytics breakdown" labels={["Pipeline stages", "Job status"]} value={view} onChange={setView} /><div className="dgx-chart" role="img" aria-label={`Fictional ${view.toLowerCase()} counts: ${rows.map(([name, count]) => `${name} ${count}`).join(", ")}`}>{rows.map(([name, count]) => <div key={name}><span>{name}</span><div><i style={{ width: `${count / 8 * 100}%` }} /></div><strong>{count}</strong></div>)}</div><p className="dgx-muted">Illustrative scenario data only. Stage counts are not conversion rates, model accuracy or proof of business uplift.</p></>;
}

function PrivacyScene({ company, stage }) {
  const [revoked, setRevoked] = useState(false);
  const [tab, setTab] = useState(company ? "Sessions" : "Data controls");
  return <><Switches label="Account preview section" labels={company ? ["Sessions", "Account access"] : ["Data controls", "Account access"]} value={tab} onChange={setTab} />{tab === "Account access" ? <Panel title="Password & sign-in settings" icon="lock"><p>Update your profile, change a password with the required current-password check, or request a password reset. Google-only accounts can set a password through the supported account flow.</p><Badge>No two-step or email-code verification</Badge></Panel> : company ? <Panel title="Active sessions" icon="shield"><div className="dgx-task-row"><DocIcon name="globe" /><div><strong>This browser · current session</strong><small>Unaffected by the guide</small></div><Badge>Current</Badge></div><div className="dgx-task-row"><DocIcon name="globe" /><div><strong>Fictional second browser</strong><small>{revoked || stage > 0 ? "Revoked in preview" : "Example active session"}</small></div><MiniAction onClick={() => setRevoked(true)} disabled={revoked || stage > 0}>Revoke example session</MiniAction></div></Panel> : <><Panel title="Your data controls" icon="file"><div className="dgx-task-row"><DocIcon name="file" /><div><strong>Export account data</strong><small>Profile, assessment and application records within the export policy.</small></div></div><div className="dgx-task-row"><DocIcon name="lock" /><div><strong>Request account deletion</strong><small>Read the real confirmation and consequences first. This guide has no delete action.</small></div></div></Panel>{stage > 0 && <div className="dg-scene-notice">MOCK export contents: profile.json · assessments.json · applications.json. No files were downloaded.</div>}</>}</>;
}

function RetakeScene({ stage }) {
  return <><div className="dg-inline-heading">Profile retake <Badge>Eligibility preview</Badge></div><div className="dgx-checklist">{["Current result has a human-review decision", "Cooldown policy checked", "Attempt limit checked", "Required credits available", "Confirmed-skill question coverage checked"].map(label => <div className="dgx-readonly-check" key={label}><DocIcon name="check" size={19} /><span>{label}</span><Badge>MOCK</Badge></div>)}</div><Panel title="The next blueprint" icon="file"><p>25 fundamental questions + five per covered confirmed CV skill. The duration is calculated from the selected questions.</p></Panel>{stage > 0 && <div className="dg-scene-notice">MOCK eligibility preview only. Nothing consumed a credit or created an attempt.</div>}</>;
}

function VerificationScene({ stage }) {
  return <><div className="dg-inline-heading">Organisation verification <Badge pending={stage < 2}>{stage === 2 ? "Verified · MOCK" : stage ? "Pending review" : "Not submitted"}</Badge></div><LocalField label="Legal company name" initial="Northstar Analytics Ltd · MOCK" /><div className="dgx-form-pair"><LocalField label="Country" initial="Bangladesh" /><LocalField label="Business identifier" initial="MOCK-BUSINESS-001" /></div><LocalField label="Evidence note" initial="Fictional organisation details, provided by the owner for the walkthrough." multiline /><div className="dgx-status-timeline">{["Owner submits business details", "Platform admin reviews evidence", "Publishing eligibility unlocked"].map((label, i) => <div key={label}><span><DocIcon name={stage >= 2 || stage === 1 && i === 0 ? "check" : "lock"} size={16} /></span><div><strong>{label}</strong><small>{i === 2 ? "Only after verification approval" : "Separate from account sign-in"}</small></div></div>)}</div><div className="dg-scene-notice">{stage === 2 ? "MOCK company approved by an admin. Jobs can now be submitted for publication." : "Drafts may be saved while pending, but publishing stays locked."}</div></>;
}

function PublicationScene({ stage }) {
  const { scenario } = useContext(DocumentationScenarioContext);
  return <><div className="dgx-upload"><DocIcon name="briefcase" size={28} /><div><strong>{scenario.jobTitle}</strong><small>{scenario.companyName} · fictional job</small></div><Badge pending={stage < 2}>{stage === 2 ? "Published" : stage ? "In review" : "Draft"}</Badge></div><div className="dgx-checklist">{["Company verified", "Required job details complete", "Application deadline is in the future", "Platform publication decision"].map((label, i) => <div className="dgx-readonly-check" key={label}><DocIcon name={i < 3 || stage === 2 ? "check" : "lock"} size={20} /><span>{label}</span><Badge pending={i === 3 && stage < 2}>{i < 3 ? "Ready · MOCK" : stage === 2 ? "Approved" : "Pending"}</Badge></div>)}</div><div className={`dgx-release ${stage === 2 ? "is-released" : ""}`}><DocIcon name={stage === 2 ? "globe" : "lock"} size={24} /><div><strong>{stage === 2 ? "Visible in the sample marketplace" : "Not public yet"}</strong><small>Default policy: verified company → job submission → admin moderation → publication.</small></div></div><p className="dgx-muted">Direct publishing is a separate deployment policy, not an automatic right granted by this simulation.</p></>;
}

function InterviewResultScene({ stage }) {
  const [video, setVideo] = useState(false);
  const [report, setReport] = useState(false);
  return <><Person detail="Voice AI interview · employer result view" /><div className={`dgx-release ${stage ? "is-released" : ""}`}><DocIcon name={stage ? "check" : "lock"} size={25} /><div><strong>{stage ? "Admin-approved result · MOCK" : "Result pending platform-admin review"}</strong><small>{stage ? "Approved answers and human-entered marks may be read by the company." : "A company cannot read the unapproved result or release it itself."}</small></div></div>{stage > 0 && <Panel title="Reviewed interview evidence" icon="file"><p><strong>Question:</strong> What was your own contribution?</p><p><strong>Sample answer:</strong> Source-data cleaning, validation and dashboard documentation.</p><Badge>Marks are human-entered · no AI score</Badge></Panel>}<Panel title="Preview admin-authorised sharing" caption="Not a company-controlled permission" icon="shield"><label className="dgx-check-row"><input type="checkbox" disabled={!stage} checked={video} onChange={event => setVideo(event.target.checked)} /><span>Admin permits interview-video access</span></label><label className="dgx-check-row"><input type="checkbox" disabled={!stage} checked={report} onChange={event => setReport(event.target.checked)} /><span>Admin permits reviewed integrity-report access</span></label><div className="dgx-permission-items"><span><DocIcon name={stage && video ? "check" : "lock"} size={16} />Video: {stage && video ? "permitted · MOCK" : "not shared"}</span><span><DocIcon name={stage && report ? "check" : "lock"} size={16} />Reviewed report: {stage && report ? "permitted · MOCK" : "not shared"}</span></div></Panel><p className="dgx-muted">Report access requires the reviewed honesty score and explicit admin permission. Baseline photos and dismissed flags are never included.</p></>;
}

export default function DocumentationWorkspaceScene(props) {
  const { role, step, stage, navigate } = props;
  const company = role === "company";
  switch (step.id) {
    case "access": return <AccountScene company={company} {...props} />;
    case "profile": return <ProfileScene stage={stage} />;
    case "overview": return <OverviewScene company={company} stage={stage} navigate={navigate} />;
    case "examsetup": return <SetupScene stage={stage} />;
    case "exam": return <ExamScene stage={stage} />;
    case "review": return <ReviewScene stage={stage} onReopen={() => props.setStage(0)} />;
    case "learn": return <LearningScene stage={stage} />;
    case "retake": return <RetakeScene stage={stage} />;
    case "passport": return <PassportScene stage={stage} />;
    case "apply": return <JobSearchScene {...props} />;
    case "applications": return <ApplicationsScene stage={stage} />;
    case "interview": return <VoiceScene company={company} stage={stage} />;
    case "live": return <LiveScene company={company} stage={stage} />;
    case "copilot": return <CopilotScene company={company} stage={stage} />;
    case "privacy": return <PrivacyScene company={false} stage={stage} />;
    case "organisation": return <OrganisationScene />;
    case "verification": return <VerificationScene stage={stage} />;
    case "job": return <JobEditorScene stage={stage} />;
    case "publish": return <PublicationScene stage={stage} />;
    case "lifecycle": return <LifecycleScene stage={stage} />;
    case "applicants": return <ApplicantsScene stage={stage} />;
    case "pipeline": return <PipelineScene stage={stage} />;
    case "results": return <InterviewResultScene stage={stage} />;
    case "team": return <TeamScene stage={stage} />;
    case "analytics": return <AnalyticsScene />;
    case "security": return <PrivacyScene company stage={stage} />;
    default: return <p>Select a workspace screen from the walkthrough navigation.</p>;
  }
}
