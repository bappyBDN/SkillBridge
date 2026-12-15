import { useEffect, useRef, useState } from "react";
import { BRAND, BrandMark } from "./brand.jsx";
import DocIcon from "./DocIcon.jsx";
import DocumentationSimulation, { SIM_STEPS } from "./DocumentationSimulation.jsx";
import { DOC_AI_FLOWS, DOC_FAQS, DOC_FEATURES, DOC_SCREENS, DOC_SECTIONS } from "./docsContent.js";
import walkthroughVideo from "./doc-assets/walkthrough.mp4";
import walkthroughPoster from "./doc-assets/walkthrough-poster.svg";
import "./documentation.css";

// The system map: who acts at each stage. The line is dashed while a skill is
// only claimed, and solid from the first human review onward.
const MAP_LANES = ["Candidate", "TalentForge review", "Company"];
const MAP_STATIONS = [
  { lane: 0, title: "Profile from CV", text: "Skills are claims" },
  { lane: 0, title: "Proctored exam", text: "Marked from stored keys" },
  { lane: 1, title: "Human review", text: "Marks and integrity, separately" },
  { lane: 0, title: "Skill Passport", text: "Signed, revocable evidence" },
  { lane: 2, title: "Verified role", text: "Sees what was shared" },
  { lane: 0, title: "AI interview", text: "Asks, never scores" },
  { lane: 1, title: "Admin release", text: "Decides what to share" },
  { lane: 2, title: "Hiring decision", text: "Made by a person" },
];
const REVIEW_AT = 2;

function SystemMap() {
  const x = (i) => 6 + i * (88 / (MAP_STATIONS.length - 1));
  const y = (lane) => 14 + lane * 33;
  const points = MAP_STATIONS.map((s, i) => [x(i), y(s.lane)]);
  // Right-angle connectors: along the lane, down or up between stations, along the next lane.
  const path = (list) => list.map(([px, py], i) => {
    if (!i) return `M${px} ${py}`;
    const [qx, qy] = list[i - 1];
    const mid = (qx + px) / 2;
    return qy === py ? `H${px}` : `H${mid} V${py} H${px}`;
  }).join(" ");
  return <figure className="dg-map" aria-labelledby="dg-map-caption">
    <div className="dg-map-canvas">
      <div className="dg-map-lanes" aria-hidden="true">{MAP_LANES.map((lane, i) => <span key={lane} style={{ top: `${y(i)}%` }}>{lane}</span>)}</div>
      <div className="dg-map-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="dg-map-claimed" d={path(points.slice(0, REVIEW_AT + 1))} vectorEffect="non-scaling-stroke" />
          <path className="dg-map-verified" d={path(points.slice(REVIEW_AT))} vectorEffect="non-scaling-stroke" />
        </svg>
        <ol className="dg-map-stations">
          {MAP_STATIONS.map((station, i) => <li key={station.title} className={i >= REVIEW_AT ? "verified" : undefined} style={{ left: `${x(i)}%`, top: `${y(station.lane)}%` }}>
            <span className="dg-map-dot" aria-hidden="true" />
            <strong><span className="dg-visually-hidden">{MAP_LANES[station.lane]}: </span>{station.title}</strong>
            <small>{station.text}</small>
          </li>)}
        </ol>
      </div>
    </div>
    <figcaption id="dg-map-caption"><span><i className="dg-key-dashed" />Claimed: listed on a CV, not yet checked</span><span><i className="dg-key-solid" />Verified: reviewed and approved by a person</span></figcaption>
  </figure>;
}

function AiFlows() {
  const [selected, setSelected] = useState(0);
  const flow = DOC_AI_FLOWS[selected];
  return <div className="dg-ai">
    <div className="dg-ai-list" role="group" aria-label="Choose an AI workflow">
      {DOC_AI_FLOWS.map((item, i) => <button type="button" key={item.id} aria-pressed={selected === i} onClick={() => setSelected(i)}>
        <span className="dg-ai-num">{String(i + 1).padStart(2, "0")}</span>{item.title}
      </button>)}
    </div>
    <div className="dg-ai-detail" aria-live="polite" aria-atomic="true">
      <h3>{flow.summary}</h3>
      <p>{flow.detail}</p>
      <ol className="dg-ai-pipeline">
        {flow.stages.map((stage, i) => <li key={stage} className={i === flow.stages.length - 1 ? "human" : undefined}><span>{i + 1}</span>{stage}</li>)}
      </ol>
      <p className="dg-ai-boundary"><DocIcon name="shield" size={16} /><span><strong>Boundary</strong>{flow.boundary}</span></p>
    </div>
  </div>;
}

function ScreenReference() {
  const [role, setRole] = useState("candidate");
  const screens = DOC_SCREENS[role];
  return <div className="dg-screens">
    <div className="dg-seg" role="group" aria-label="Workspace">
      <button type="button" aria-pressed={role === "candidate"} onClick={() => setRole("candidate")}>Candidate workspace <span>{DOC_SCREENS.candidate.length}</span></button>
      <button type="button" aria-pressed={role === "company"} onClick={() => setRole("company")}>Company workspace <span>{DOC_SCREENS.company.length}</span></button>
    </div>
    <div className="dg-screen-list">
      {screens.map((screen, i) => <details key={role + screen.id}>
        <summary><span className="dg-screen-num">{String(i + 1).padStart(2, "0")}</span><span className="dg-screen-label">{screen.label}</span><span className="dg-screen-title">{screen.title.replace(/\.$/, "")}</span><DocIcon name="chevron" size={14} /></summary>
        <div><p>{screen.description}</p><p className="dg-screen-note"><DocIcon name="shield" size={15} />{screen.note}</p></div>
      </details>)}
    </div>
  </div>;
}

export default function DocumentationPage() {
  const [active, setActive] = useState("overview");
  const [videoError, setVideoError] = useState(false);
  const videoRef = useRef(null);
  const sectionNavRef = useRef(null);
  useEffect(() => {
    const previousTitle = document.title;
    const previousLang = document.documentElement.lang;
    document.title = `Product guide and live simulation | ${BRAND.name}`;
    document.documentElement.lang = "en";
    return () => { document.title = previousTitle; document.documentElement.lang = previousLang; };
  }, []);
  useEffect(() => {
    let frame = null;
    const update = () => {
      frame = null;
      const header = document.querySelector(".dg-header");
      const sidebar = document.querySelector(".dg-sidebar");
      const mobileNav = window.matchMedia("(max-width: 1080px)").matches ? sidebar?.offsetHeight || 0 : 0;
      const top = (header?.offsetHeight || 64) + mobileNav + 32;
      const rootPadding = parseFloat(window.getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      let current = "overview";
      for (const section of DOC_SECTIONS) {
        const element = document.getElementById(section.id);
        if (!element) continue;
        // The app shell defines a root scroll-padding. Honour it here without
        // changing global styles for other pages.
        const anchorOffset = (parseFloat(window.getComputedStyle(element).scrollMarginTop) || 0) + rootPadding;
        if (element.getBoundingClientRect().top <= Math.max(top, anchorOffset + 12)) current = section.id;
      }
      setActive(current);
    };
    const schedule = () => { if (frame === null) frame = window.requestAnimationFrame(update); };
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => { if (frame !== null) window.cancelAnimationFrame(frame); window.removeEventListener("scroll", schedule); window.removeEventListener("resize", schedule); };
  }, []);
  useEffect(() => {
    const nav = sectionNavRef.current;
    const selected = nav?.querySelector('[aria-current="location"]');
    if (selected && nav.scrollWidth > nav.clientWidth) nav.scrollLeft += selected.getBoundingClientRect().left - nav.getBoundingClientRect().left - nav.clientWidth / 2 + selected.clientWidth / 2;
  }, [active]);
  const playVideo = async () => {
    const video = videoRef.current;
    if (!video) return;
    video.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    video.focus({ preventScroll: true });
    try { await video.play(); } catch { /* Native controls and the retry link remain available. */ }
  };

  return <div className="dg-page">
    <a className="dg-skip" href="#doc-main">Skip to guide</a>
    <header className="dg-header">
      <a className="dg-brand" href="/" aria-label={`${BRAND.name} home`}><BrandMark className="dg-brand-mark" /><span>{BRAND.name}</span></a>
      <a className="dg-header-current" href="/doc" aria-current="page">Product guide</a>
      <nav aria-label="Guide navigation">
        <a className="dg-header-link dg-header-home" href="/"><DocIcon name="back" size={16} />Back to website</a>
        <a className="dg-header-link" href="/#signin">Sign in</a>
        <a className="dg-button dg-button-primary dg-button-small" href="/#signup">Get started</a>
      </nav>
    </header>

    <div className="dg-layout">
      <aside className="dg-sidebar">
        <p className="dg-sidebar-title">On this page</p>
        <nav ref={sectionNavRef} aria-label="On this page">
          {DOC_SECTIONS.map((section) => <a key={section.id} href={`#${section.id}`} aria-current={active === section.id ? "location" : undefined} onClick={() => setActive(section.id)}>{section.label}</a>)}
        </nav>
        <p className="dg-sidebar-note">Everything in this guide uses fictional people and data. No account is needed.</p>
      </aside>

      <main className="dg-main" id="doc-main" tabIndex={-1}>
        <section id="overview" className="dg-overview" aria-labelledby="dg-title">
          <p className="dg-kicker">Product guide</p>
          <h1 id="dg-title">How TalentForge turns a CV into evidence a company can trust</h1>
          <p className="dg-lead">A CV lists skills. TalentForge checks them. Candidates take a proctored, human-reviewed assessment and earn a signed Skill Passport. Companies see that evidence only when the candidate shares it, interview with AI or in person, and make the hiring decision themselves.</p>
          <div className="dg-actions">
            <a className="dg-button dg-button-primary" href="#explore">Run the live simulation<DocIcon size={16} /></a>
            <a className="dg-button dg-button-secondary" href="#watch"><DocIcon name="play" size={16} />Watch the walkthrough</a>
          </div>
          <SystemMap />
          <div className="dg-why">
            <div><h2>The problem</h2><p>Every CV lists the same skills, so ability is hard to see. Good candidates without well-known names get skipped, and recruiters spend hours finding out that a candidate can't do what the CV promised.</p></div>
            <div><h2>What TalentForge does</h2><p>It turns claims into reviewed evidence and keeps people accountable for every decision. AI reads CVs, plans interview questions and drafts suggestions. Scores come from stored answer keys, and people approve results, sharing and hiring.</p></div>
          </div>
        </section>

        <section id="watch" className="dg-section" aria-labelledby="dg-watch-title">
          <div className="dg-section-head"><h2 id="dg-watch-title">Walkthrough video</h2><p>The product from start to finish. Some screens in the video may come from an earlier build; the simulation below follows the current workflow.</p></div>
          <div className="dg-video">
            <div className="dg-video-frame"><video ref={videoRef} controls playsInline preload="none" poster={walkthroughPoster} aria-label="TalentForge product walkthrough" aria-describedby="dg-video-description" onError={() => setVideoError(true)}><source src={walkthroughVideo} type="video/mp4" />Your browser does not support embedded video. <a href={walkthroughVideo}>Open the walkthrough video</a>.</video></div>
            <div className="dg-video-caption"><p id="dg-video-description">Pause, seek or go full screen with the player controls.</p><button type="button" className="dg-button dg-button-secondary dg-button-small" onClick={playVideo}><DocIcon name="play" size={16} />Play video</button></div>
            {videoError && <div className="dg-video-error" role="alert">The embedded player could not load this video. <a href={walkthroughVideo} target="_blank" rel="noreferrer">Open the MP4 directly</a> or <button type="button" className="dg-link-button" onClick={() => { setVideoError(false); videoRef.current?.load(); }}>retry the player</button>.</div>}
          </div>
        </section>

        <section id="explore" className="dg-section" aria-labelledby="dg-explore-title">
          <div className="dg-section-head"><h2 id="dg-explore-title">Live simulation: one hire, from CV to decision</h2><p>Follow {SIM_STEPS.length} steps across the candidate workspace, the TalentForge admin console and the company workspace. What you choose carries forward: if the candidate doesn't share results, the recruiter won't see them. Use the buttons inside each screen, or press Play to watch the whole story.</p></div>
          <DocumentationSimulation />
        </section>

        <section id="intelligence" className="dg-section" aria-labelledby="dg-ai-title">
          <div className="dg-section-head"><h2 id="dg-ai-title">Where AI helps, and where it stops</h2><p>Choose a workflow to follow the data from input to outcome. Every workflow ends with a person.</p></div>
          <AiFlows />
        </section>

        <section id="features" className="dg-section" aria-labelledby="dg-features-title">
          <div className="dg-section-head"><h2 id="dg-features-title">Every screen, explained</h2><p>What each part of the product does, and the rule that governs it. Access depends on your role, organisation verification and sharing permissions; AI tools depend on the deployment's provider settings.</p></div>
          <table className="dg-features">
            <caption className="dg-visually-hidden">Platform features</caption>
            <thead><tr><th scope="col">Feature</th><th scope="col">For</th><th scope="col">What it does</th></tr></thead>
            <tbody>{DOC_FEATURES.map((feature) => <tr key={feature.title}><th scope="row">{feature.title}</th><td>{feature.audience}</td><td>{feature.text}</td></tr>)}</tbody>
          </table>
          <ScreenReference />
        </section>

        <section id="trust" className="dg-section" aria-labelledby="dg-trust-title">
          <div className="dg-section-head"><h2 id="dg-trust-title">Safety rules built into the workflow</h2><p>These rules hold on every screen, for every role.</p></div>
          <ol className="dg-rules">
            <li><h3>Data stays bounded</h3><p>Personal details are redacted before text reaches a language model, and CV content is treated as data, never instructions. A company sees CVs only for its own applicants, and result sharing is opt-in and revocable.</p></li>
            <li><h3>People approve what matters</h3><p>Academic and integrity reviews are separate decisions, and both gate a verified result. A Voice AI interview reaches a company only after an admin approves it and chooses what to share.</p></li>
            <li><h3>Signals, not verdicts</h3><p>Proctoring alerts can be wrong. They never change marks or reject anyone automatically, and the trust label is High, Medium or Needs review. There is no emotion, personality or demographic inference.</p></li>
            <li><h3>Clear collection and retention</h3><p>Each session shows its own consent. Exams use on-device analysis and limited alert snapshots, not continuous recording. Interview video is kept 3 days by default. Candidates can export or delete their account data.</p></li>
          </ol>
        </section>

        <section id="questions" className="dg-section" aria-labelledby="dg-faq-title">
          <div className="dg-section-head"><h2 id="dg-faq-title">Common questions</h2></div>
          <div className="dg-faq">{DOC_FAQS.map(([question, answer], i) => <details key={question} open={i === 0 ? true : undefined}><summary>{question}<span aria-hidden="true" /></summary><p>{answer}</p></details>)}</div>
        </section>

        <section className="dg-final" aria-labelledby="dg-final-title">
          <div><h2 id="dg-final-title">Start with your CV, or with a role</h2><p>Candidates join free. Companies set up a workspace and verify their organisation before publishing.</p></div>
          <div className="dg-actions"><a className="dg-button dg-button-light" href="/#signup">Get started<DocIcon size={16} /></a><a className="dg-button dg-button-outline-light" href="/#signin">Sign in</a></div>
        </section>

        <footer className="dg-footer"><span>{BRAND.name} · Product guide</span><nav aria-label="Documentation footer"><a href="/">Website</a><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a><a href="#overview">Back to top</a></nav></footer>
      </main>
    </div>
  </div>;
}
