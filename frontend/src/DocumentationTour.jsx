import { useEffect, useRef, useState } from "react";
import DocIcon from "./DocIcon.jsx";
import { DOC_TOURS } from "./docsContent.js";
import DocumentationWorkspaceScene, { DOC_SCENARIO, DOC_SCREEN_AREAS, DOC_WORKSPACE_NAV, DocumentationScenarioContext } from "./DocumentationWorkspaceScenes.jsx";

export default function DocumentationTour({ startRequest }) {
  const [role, setRole] = useState("candidate");
  const [index, setIndex] = useState(0);
  const [stages, setStages] = useState({});
  const [sharing, setSharing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [authMode, setAuthMode] = useState("signup");
  const [resetKey, setResetKey] = useState(0);
  const [scenario, setScenario] = useState(DOC_SCENARIO);
  const updateScenario = (key, value) => setScenario(current => ({ ...current, [key]: value }));
  const stepsRef = useRef(null);
  const steps = DOC_TOURS[role];
  const step = steps[index];
  const stepKey = `${role}/${step.id}`;
  const stage = stages[stepKey] || 0;
  const last = index === steps.length - 1;
  const twoStage = ["verification", "publish"].includes(step.id);
  const action = step.id === "access" && authMode === "signin" ? "Simulate signing in" : step.action;
  const success = step.id === "access" && authMode === "signin" ? "MOCK sign-in complete. A returning user opens their existing role-specific workspace." : step.success;
  const explored = steps.filter(item => stages[`${role}/${item.id}`] > 0).length;
  const setStage = value => { setPlaying(false); setStages(current => ({ ...current, [stepKey]: value })); };
  const go = next => { setPlaying(false); setIndex(next); };
  const navigate = id => { const next = steps.findIndex(item => item.id === id); if (next >= 0) go(next); };
  const selectRole = next => { setRole(next); setIndex(0); setPlaying(false); setAuthMode("signup"); };
  const reset = () => { setIndex(0); setStages({}); setSharing(false); setPlaying(false); setAuthMode("signup"); setScenario(DOC_SCENARIO); setResetKey(current => current + 1); };

  useEffect(() => {
    if (!startRequest || !DOC_TOURS[startRequest.role]) return;
    setRole(startRequest.role);
    setIndex(0);
    setPlaying(false);
    setAuthMode("signup");
  }, [startRequest]);

  useEffect(() => {
    const list = stepsRef.current;
    const current = list?.querySelector('[aria-current="step"]');
    if (current && list.scrollWidth > list.clientWidth) list.scrollLeft = current.offsetLeft - list.clientWidth / 2 + current.clientWidth / 2;
  }, [index, role]);
  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setTimeout(() => {
      if (last) { setPlaying(false); return; }
      setIndex(current => current + 1);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [playing, index, last]);

  return <div className="dg-tour dg-tour-workspace" data-testid="docs-tour">
    <div className="dg-tour-toolbar">
      <div className="dg-role-switch" role="group" aria-label="Choose walkthrough">
        <button type="button" aria-label="For candidates" aria-pressed={role === "candidate"} onClick={() => selectRole("candidate")}><DocIcon name="users" size={18} />For candidates<span>{DOC_TOURS.candidate.length}</span></button>
        <button type="button" aria-label="For companies" aria-pressed={role === "company"} onClick={() => selectRole("company")}><DocIcon name="building" size={18} />For companies<span>{DOC_TOURS.company.length}</span></button>
      </div>
      <div className="dg-tour-tools"><button type="button" className="dg-text-button" aria-pressed={playing} onClick={() => { if (last && !playing) setIndex(0); setPlaying(!playing); }}><DocIcon name={playing ? "pause" : "play"} size={17} />{playing ? "Pause tour" : "Play tour"}</button><button type="button" className="dg-text-button" onClick={reset}><DocIcon name="reset" size={16} />Reset</button></div>
    </div>
    <div className="dgx-tour-context"><span><i />GUIDED WORKSPACE / {role === "candidate" ? "CANDIDATE" : "COMPANY"}</span><span>{explored} of {steps.length} screens explored · safe local interactions</span></div>
    <div className="dg-tour-body">
      <nav className="dg-tour-steps" aria-label={`${role} walkthrough steps`}>
        <span className="dg-label">YOUR END-TO-END JOURNEY</span>
        <ol ref={stepsRef}>{steps.map((item, i) => <li key={item.id}><button type="button" aria-current={index === i ? "step" : undefined} onClick={() => go(i)}><span className={stages[`${role}/${item.id}`] > 0 ? "dgx-step-done" : ""}>{stages[`${role}/${item.id}`] > 0 ? <DocIcon name="check" size={13} /> : String(i + 1).padStart(2, "0")}</span>{item.label}<DocIcon name="chevron" size={13} /></button></li>)}</ol>
        <div className="dg-tour-safe"><DocIcon name="shield" size={19} /><p>Same workflow. Safe examples.<br /><span>No real accounts or actions.</span></p></div>
      </nav>
      <div className="dg-tour-content">
        <div className="dg-tour-explanation" aria-live="polite" aria-atomic="true"><span className="dg-label">{DOC_SCREEN_AREAS[step.id]} <span> / </span> STEP {String(index + 1).padStart(2, "0")} OF {steps.length}</span><h3>{step.title}</h3><p>{step.description}</p></div>
        <div className="dg-browser dgx-app-window" onClickCapture={() => setPlaying(false)} onChangeCapture={() => setPlaying(false)}>
          <div className="dg-browser-bar"><span className="dg-window-dots" aria-hidden="true"><i /><i /><i /></span><span><DocIcon name="lock" size={12} />TalentForge / {role} workspace</span><span className="dg-pill dg-pill-warning">MOCK simulation</span></div>
          <div className="dgx-app-shell">
            <nav className="dgx-app-sidebar" aria-label={`Simulated ${role} workspace`}><div className="dgx-app-brand"><span>TF</span>TalentForge</div><div className="dgx-app-identity"><span>{role === "candidate" ? "SR" : "NA"}</span><strong>{role === "candidate" ? "Sadia Rahman" : "Northstar Analytics"}<small>{role === "candidate" ? "Candidate workspace" : "Company workspace"}</small></strong></div>{DOC_WORKSPACE_NAV[role].map(([id, label, icon]) => <button type="button" key={id} aria-current={step.id === id ? "page" : undefined} onClick={() => navigate(id)}><DocIcon name={icon} size={15} />{label}</button>)}<small className="dgx-app-safe"><DocIcon name="shield" size={13} />MOCK / SAFE PREVIEW</small></nav>
            <div className="dgx-app-main"><div className="dgx-app-topbar"><span>{DOC_SCREEN_AREAS[step.id]}</span><div><span>EN / বাংলা</span><span className="dgx-app-avatar">{role === "candidate" ? "SR" : "NA"}</span></div></div>
              <div className="dg-scene" key={`${stepKey}-${resetKey}`}><DocumentationScenarioContext.Provider value={{ scenario, updateScenario }}><DocumentationWorkspaceScene role={role} step={step} stage={stage} setStage={setStage} sharing={sharing} authMode={authMode} setAuthMode={value => { setStage(0); setAuthMode(value); }} setSharing={setSharing} navigate={navigate} /></DocumentationScenarioContext.Provider>
                <div className="dg-scene-actions">{stage === 0 ? <button type="button" className="dg-button dg-button-primary dg-simulate-action" onClick={() => setStage(1)}>{action}<DocIcon size={16} /></button> : twoStage && stage === 1 ? <button type="button" className="dg-button dg-button-primary" onClick={() => setStage(2)}>Simulate admin approval<DocIcon name="check" size={16} /></button> : <button type="button" className="dg-text-button" onClick={() => { setStage(0); setResetKey(current => current + 1); }}><DocIcon name="reset" size={15} />Try this step again</button>}</div>
                <div className="dg-action-result" role="status">{stage > 0 && <><DocIcon name="check" size={17} /><span>{stage === 2 && twoStage ? step.id === "verification" ? "MOCK company verified by an admin. Publishing eligibility unlocked." : "MOCK job approved by an admin and published to the marketplace." : success}</span></>}</div>
              </div>
            </div>
          </div>
        </div>
        <div className="dg-tour-note"><DocIcon name="help" size={18} /><p>{step.note}</p></div>
        <div className="dg-tour-pagination"><button type="button" className="dg-text-button" disabled={index === 0} onClick={() => go(index - 1)}><DocIcon name="back" size={17} />Previous</button><span>{index + 1} of {steps.length}</span><button type="button" className="dg-text-button" onClick={() => last ? reset() : go(index + 1)}>{last ? "Restart tour" : "Next step"}<DocIcon name={last ? "reset" : "arrow"} size={17} /></button></div>
      </div>
    </div>
    <div className="dg-tour-progress" role="progressbar" aria-label="Walkthrough position" aria-valuenow={index + 1} aria-valuemin={1} aria-valuemax={steps.length}><span style={{ width: `${((index + 1) / steps.length) * 100}%` }} /></div>
  </div>;
}
