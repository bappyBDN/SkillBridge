import { useEffect, useRef, useState } from "react";
import { BRAND, BrandMark } from "./brand.jsx";
import DocIcon from "./DocIcon.jsx";
import DocumentationTour from "./DocumentationTour.jsx";
import { DOC_AI_FLOWS, DOC_FAQS, DOC_FEATURES, DOC_SECTIONS, DOC_TOURS } from "./docsContent.js";
import walkthroughVideo from "./doc-assets/walkthrough.mp4";
import walkthroughPoster from "./doc-assets/walkthrough-poster.svg";
import "./documentation.css";
import "./documentation-workspaces.css";

function SectionHeading({ eyebrow, title, children }) {
  return <div className="dg-section-heading"><span className="dg-label">{eyebrow}</span><h2>{title}</h2>{children && <p>{children}</p>}</div>;
}

function IntelligenceExplorer() {
  const [selected, setSelected] = useState(0);
  const flow = DOC_AI_FLOWS[selected];
  return <div className="dg-intelligence"><div className="dg-ai-select" role="group" aria-label="Explore AI workflows">{DOC_AI_FLOWS.map((item, i) => <button type="button" key={item.id} aria-pressed={selected === i} onClick={() => setSelected(i)}><DocIcon name={item.icon} size={19} /><span>{item.title}</span><DocIcon name="chevron" size={14} /></button>)}</div><div className="dg-ai-detail" aria-live="polite" aria-atomic="true"><span className="dg-label">ASSISTIVE BY DESIGN</span><h3>{flow.summary}</h3><p>{flow.detail}</p><ol className="dg-ai-pipeline">{flow.stages.map((stage, i) => <li key={stage}><span>{String(i + 1).padStart(2, "0")}</span><strong>{stage}</strong>{i === flow.stages.length - 1 && <DocIcon name="users" size={18} />}</li>)}</ol><div className="dg-ai-boundary"><DocIcon name="shield" size={20} /><p>{flow.boundary}</p></div></div></div>;
}

export default function DocumentationPage() {
  const [active, setActive] = useState("overview");
  const [videoError, setVideoError] = useState(false);
  const [startRequest, setStartRequest] = useState(null);
  const videoRef = useRef(null);
  const sectionNavRef = useRef(null);
  useEffect(() => {
    const previousTitle = document.title;
    const previousLang = document.documentElement.lang;
    document.title = `Product guide & interactive tours | ${BRAND.name}`;
    document.documentElement.lang = "en";
    return () => { document.title = previousTitle; document.documentElement.lang = previousLang; };
  }, []);
  useEffect(() => {
    let frame = null;
    const update = () => {
      frame = null;
      const header = document.querySelector(".dg-header");
      const sidebar = document.querySelector(".dg-sidebar");
      const mobileNav = window.matchMedia("(max-width: 900px)").matches ? sidebar?.offsetHeight || 0 : 0;
      const top = (header?.offsetHeight || 80) + mobileNav + 35;
      const rootPadding = parseFloat(window.getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      let current = "overview";
      for (const section of DOC_SECTIONS) {
        const element = document.getElementById(section.id);
        if (!element) continue;
        // The existing shell defines root scroll-padding. Honour it in the
        // guide's scrollspy without changing global styles for other pages.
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
    <header className="dg-header"><a className="dg-brand" href="/" aria-label={`${BRAND.name} home`}><BrandMark className="dg-brand-mark" /><span>{BRAND.name}<small>PLATFORM GUIDE</small></span></a><span className="dg-header-divider" /><a className="dg-header-current" href="/doc" aria-current="page">Documentation <span>WORKSPACE TOURS</span></a><nav aria-label="Guide navigation"><a className="dg-header-home" href="/"><DocIcon name="back" size={16} />Back to website</a><a className="dg-header-signin" href="/#signin">Sign in</a><a className="dg-button dg-button-primary" href="/#signup">Get started<DocIcon size={16} /></a></nav></header>
    <div className="dg-layout"><aside className="dg-sidebar"><div className="dg-sidebar-title"><DocIcon name="book" size={18} /><strong>Explore TalentForge</strong></div><p>One guide. The whole journey.</p><nav ref={sectionNavRef} aria-label="On this page">{DOC_SECTIONS.map(section => <a key={section.id} href={`#${section.id}`} aria-current={active === section.id ? "location" : undefined} onClick={() => setActive(section.id)}><DocIcon name={section.icon} size={18} /><span>{section.label}</span>{active === section.id && <span className="dg-nav-dot" />}</a>)}</nav><div className="dg-sidebar-note"><span className="dg-sidebar-note-icon"><DocIcon name="cursor" size={20} /></span><strong>Try before you sign up.</strong><p>Step inside both workspaces with our safe, interactive tours.</p><a href="#explore">Explore the simulations<DocIcon size={15} /></a></div><div className="dg-sidebar-bottom"><DocIcon name="globe" size={15} /><span>Skills · Evidence · Opportunity</span></div></aside>
      <main className="dg-main" id="doc-main" tabIndex={-1}>
        <section id="overview" className="dg-overview" aria-labelledby="dg-title"><div className="dg-breadcrumb">Documentation<DocIcon name="chevron" size={12} /><span>Welcome to TalentForge</span></div><div className="dg-hero"><div><span className="dg-label"><span className="dg-live-dot" />THE PLATFORM, EXPLAINED</span><h1 id="dg-title">Real skills.<br />Clear evidence.<br /><em>Better possibilities.</em></h1><p className="dg-hero-lead">A bridge between what candidates can do and what companies need to know.</p><p>TalentForge brings profiles, skill assessments, learning and hiring into one connected journey—with AI to assist and people to decide.</p><div className="dg-hero-actions"><a className="dg-button dg-button-primary" href="#explore"><DocIcon name="cursor" size={18} />Try the interactive tour<DocIcon size={16} /></a><a className="dg-text-button" href="#watch"><DocIcon name="play" size={19} />Watch the walkthrough</a></div><div className="dg-hero-footnote"><DocIcon name="shield" size={15} />Human-reviewed evidence. Candidate-controlled sharing.</div></div>
          <div className="dg-journey-map" aria-label="Candidates build skill evidence; human review connects it to company opportunities"><div className="dg-map-heading"><span className="dg-map-dot" />ONE CONNECTED ECOSYSTEM<DocIcon name="spark" size={19} /></div><div className="dg-map-node"><span><DocIcon name="users" size={23} /></span><div><small>FOR CANDIDATES</small><strong>Build your evidence</strong><p>Profile → Assess → Learn → Passport</p></div></div><div className="dg-map-connector"><i /><span>AI assists. Humans decide.</span><i /></div><div className="dg-map-review"><DocIcon name="shield" size={21} /><div><strong>Human review</strong><small>Separate marks and integrity decisions</small></div><DocIcon name="check" size={19} /></div><div className="dg-map-connector"><i /><span>Share with your consent</span><i /></div><div className="dg-map-node"><span><DocIcon name="building" size={23} /></span><div><small>FOR COMPANIES</small><strong>Hire with context</strong><p>Verify → Publish → Review → Interview</p></div></div><div className="dg-map-footer"><span>Candidate control</span><span>Company accountability</span></div></div>
        </div><div className="dg-guide-highlights"><a href="#explore" onClick={() => setStartRequest({ role: "candidate" })}><DocIcon name="users" size={21} /><div><strong>Candidate workspace</strong><span>{DOC_TOURS.candidate.length} guided screens · profile to opportunity</span></div><DocIcon size={18} /></a><a href="#explore" onClick={() => setStartRequest({ role: "company" })}><DocIcon name="building" size={21} /><div><strong>Company workspace</strong><span>{DOC_TOURS.company.length} guided screens · verification to hiring</span></div><DocIcon size={18} /></a><a href="#intelligence"><DocIcon name="spark" size={21} /><div><strong>AI, with accountability</strong><span>Understand the data and review boundaries</span></div><DocIcon size={18} /></a></div><div className="dg-purpose"><span className="dg-purpose-icon"><DocIcon name="briefcase" size={25} /></span><div><h2>Why we built TalentForge</h2><p>A CV can tell a story, but it cannot show the whole picture. Candidates need a way to demonstrate skills and know what to learn next. Employers need relevant, permissioned evidence—not just claims. We built a shared workflow that connects both, without handing the decision to AI.</p></div></div></section>

        <section id="watch" className="dg-section" aria-labelledby="dg-watch-title"><SectionHeading eyebrow="01 / SEE IT IN ACTION" title={<span id="dg-watch-title">The product, from start to finish.</span>}>Watch the supplied walkthrough, then explore each workflow at your own pace below.</SectionHeading><div className="dg-video-card"><div className="dg-video-frame"><video ref={videoRef} controls playsInline preload="none" poster={walkthroughPoster} aria-label="TalentForge product walkthrough" aria-describedby="dg-video-description" onError={() => setVideoError(true)}><source src={walkthroughVideo} type="video/mp4" />Your browser does not support embedded video. <a href={walkthroughVideo}>Open the walkthrough video</a>.</video></div><div className="dg-video-caption"><div><span className="dg-label">TALENTFORGE / PRODUCT WALKTHROUGH</span><p id="dg-video-description">A closer look at the system. Pause, seek or switch to full screen using the player controls.</p></div><button type="button" className="dg-button dg-button-secondary" onClick={playVideo}><DocIcon name="play" size={18} />Play video</button></div>{videoError && <div className="dg-video-error" role="alert">The embedded player could not load this video. <a href={walkthroughVideo} target="_blank" rel="noreferrer">Open the MP4 directly</a> or <button type="button" className="dg-text-button" onClick={() => { setVideoError(false); videoRef.current?.load(); }}>retry the player</button>.</div>}</div><p className="dg-caption-note">Prefer reading? The tours and explanations below cover the platform’s workflows and review rules. Video screens may reflect an earlier build.</p></section>

        <section id="explore" className="dg-section" aria-labelledby="dg-explore-title"><SectionHeading eyebrow="02 / STEP INSIDE THE WORKSPACE" title={<span id="dg-explore-title">The full journey. Not just a slideshow.</span>}>Explore the current candidate and company workflows: edit a sample profile, try an assessment, follow a review, create a job, manage a pipeline and explore interviews. Click the workspace controls or follow the guided steps.</SectionHeading><div className="dg-simulation-disclosure"><DocIcon name="cursor" size={19} /><p><strong>MOCK · Interactive simulation.</strong> Current product workflows, fictional scenario data. Changes stay in this preview—not an account. No AI calls, sign-in requests, device permissions or real transactions. You can open any step independently and reset at any time.</p></div><DocumentationTour startRequest={startRequest} /></section>

        <section id="intelligence" className="dg-section" aria-labelledby="dg-ai-title"><SectionHeading eyebrow="03 / INTELLIGENCE WITH BOUNDARIES" title={<span id="dg-ai-title">What AI does. And what it doesn’t.</span>}>Select a workflow to follow the data from input to outcome. Assistance is automated; accountability is not.</SectionHeading><IntelligenceExplorer /></section>

        <section id="features" className="dg-section" aria-labelledby="dg-features-title"><SectionHeading eyebrow="04 / THE SERVICE AT A GLANCE" title={<span id="dg-features-title">Everything connects to the next step.</span>}>From the first profile to the next interview, each part has a clear purpose.</SectionHeading><div className="dg-feature-grid">{DOC_FEATURES.map(feature => <article key={feature.title} className="dg-feature-card"><span className="dg-feature-icon"><DocIcon name={feature.icon} size={22} /></span><small>{feature.audience}</small><h3>{feature.title}</h3><p>{feature.text}</p></article>)}</div><div className="dg-availability-note"><DocIcon name="help" size={19} /><p><strong>What you see in your workspace.</strong> Access depends on your role, organisation verification and sharing permissions. AI-dependent tools follow the deployment’s provider settings; assessments and learning depend on reviewed content coverage. The guide uses labelled fictional examples, never real customer data or invented performance claims.</p></div></section>

        <section id="trust" className="dg-section" aria-labelledby="dg-trust-title"><div className="dg-trust-panel"><SectionHeading eyebrow="05 / TRUST IS A WORKFLOW" title={<span id="dg-trust-title">Built to support people.<br />Not replace their judgement.</span>}>Evidence needs context. Permission, review and clear limitations are part of the product—not a footnote.</SectionHeading><div className="dg-trust-grid"><article><DocIcon name="lock" size={22} /><h3>Your data, with boundaries</h3><p>PII is redacted before text reaches an LLM. CV content is data, never instructions. Company access is scoped to its own applicants, and result sharing is opt-in and revocable.</p></article><article><DocIcon name="users" size={22} /><h3>Human approval matters</h3><p>Academic and integrity reviews are separate. Required approvals gate verified results. Voice AI interview results reach a company only after admin approval.</p></article><article><DocIcon name="shield" size={22} /><h3>Signals, not verdicts</h3><p>Proctoring alerts can be wrong. They never change technical marks or automatically reject someone. There is no emotion, personality or demographic inference.</p></article><article><DocIcon name="file" size={22} /><h3>Clear collection & retention</h3><p>Read each session’s consent. Exam monitoring uses local analysis and limited alert evidence; interview recording follows its own disclosure and retention. Account export and deletion controls are available.</p></article></div><div className="dg-trust-bottom"><span><DocIcon name="check" size={17} />Stored keys, not live AI grading</span><span><DocIcon name="check" size={17} />Appeals & human review</span><span><DocIcon name="check" size={17} />Revocable credentials</span></div></div></section>

        <section id="questions" className="dg-section" aria-labelledby="dg-faq-title"><SectionHeading eyebrow="06 / A FEW USEFUL ANSWERS" title={<span id="dg-faq-title">Before you begin.</span>} /><div className="dg-faq-list">{DOC_FAQS.map(([question, answer], i) => <details key={question} open={i === 0 ? true : undefined}><summary>{question}<span aria-hidden="true">+</span></summary><p>{answer}</p></details>)}</div></section>
        <section className="dg-final-cta"><div><span className="dg-label">YOUR NEXT CHAPTER</span><h2>Less guesswork.<br />More meaningful evidence.</h2><p>Start as a candidate or company from the sign-up screen.</p></div><div><a className="dg-button dg-button-primary" href="/#signup">Get started with TalentForge<DocIcon size={18} /></a><a className="dg-text-button" href="/#signin">Already have an account? Sign in<DocIcon size={16} /></a></div></section>
        <footer className="dg-footer"><span>{BRAND.name} <span> / </span> Platform guide · Candidate & company workspaces</span><nav aria-label="Documentation footer"><a href="/">Website</a><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a><a href="#overview">Back to top ↑</a></nav></footer>
      </main></div>
  </div>;
}
