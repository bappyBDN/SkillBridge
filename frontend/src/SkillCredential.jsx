import { useState } from "react";
import { useT } from "./i18n.js";
import { BRAND, BrandMark } from "./brand.jsx";

const TRUST_KEYS = { High: "trustHigh", Medium: "trustMedium", "Needs review": "trustNeedsReview" };

/**
 * The integrity review is shown only as the advisory trust label
 * (High / Medium / Needs review), never as a number. Older records without a
 * label show "Reviewed".
 */
export function trustLabelText(t, label) {
  return TRUST_KEYS[label] ? t(TRUST_KEYS[label]) : t("trustReviewed");
}

export default function SkillCredential({ passport, verification, preview = false }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const total = passport.skills.reduce((count, skill) => count + (skill.questions || 0), 0);
  const overall = passport.assessment?.overall ?? passport.overall;
  const trustLabel = passport.honesty?.trust_label;
  // Preview shows an approved assessment; a public record shows the signature
  // check. An invalid or missing signature is a warning, never a check mark (UI-01).
  const signatureOk = preview || verification?.signature_valid === true;
  const statusText = preview ? t("credApproved") : signatureOk ? t("credSignatureVerified") : t("credSignatureNotVerified");
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard_unavailable");
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
      setCopyError("");
    } catch {
      setCopyError(t("credCopyFailed"));
    }
  };
  const section = (value) => (value === "fundamental" ? t("credSectionFundamental") : value === "cv" ? t("credSectionCv") : t("credSectionOther"));
  return <article className="skill-credential">
    <header className="credential-header">
      <div className="credential-brand"><BrandMark className="" /><div>{BRAND.name}<small>{t("credTagline")}</small></div></div>
      <span className={"credential-verified" + (signatureOk ? "" : " is-warning")} role={signatureOk ? undefined : "status"} data-state={signatureOk ? "ok" : "warning"}>
        <span aria-hidden="true">{signatureOk ? "✓" : "⚠"}</span> {statusText}
      </span>
    </header>
    {!preview && !signatureOk && <p className="credential-warning" role="alert">{t("credSignatureWarning")}</p>}
    <section className="credential-hero"><div><span className="credential-kicker">{t("credKicker")}</span><h1>{passport.holder}</h1><p>{t("credLead")}</p><code>{t("credId")} · {passport.pid || t("credPreview")}</code></div><div className="credential-seal" aria-label={t("credSealLabel")}><BrandMark className="" /><b>{t("credSealTitle")}</b><small>{t("passportTitle")}</small></div></section>
    {verification?.expired && <p className="credential-warning" role="alert">{t("credExpired")}</p>}
    <div className="credential-scores">
      <div><small>{t("credTechnical")}</small><strong>{overall ?? "—"}<span>/100</span></strong><p>{t("credTechnicalSub")}</p></div>
      <div><small>{t("credIntegrity")}</small><strong className="credential-trust" data-trust={trustLabel || "reviewed"}>{trustLabelText(t, trustLabel)}</strong><p>{t("credIntegritySub")}</p></div>
      <div><small>{t("credCoverage")}</small><strong>{passport.skills.length}<span>{t("credTopics")}</span></strong><p>{total ? t("credReviewedQuestions").replace("{n}", String(total)) : t("credSeeTopics")}</p></div>
    </div>
    <div className="credential-meta"><div><small>{t("issued")}</small><b>{passport.issued || t("credAfterReview")}</b></div><div><small>{t("credValidUntil")}</small><b>{passport.expires || "—"}</b></div><div><small>{t("credStandard")}</small><b>{t("credStandardValue")}</b></div><div><small>{t("credRevision")}</small><b>{passport.release_id?.slice(0, 12) || t("credReviewedResult")}</b></div></div>
    <section className="credential-topics"><div className="credential-section-title"><div><span className="credential-kicker">{t("credTopicKicker")}</span><h2>{t("credTopicTitle")}</h2></div><small>{t("credTopicSub")}</small></div><div className="credential-table-wrap"><table><thead><tr><th>{t("credThTopic")}</th><th>{t("credThLevel")}</th><th>{t("credThQuestions")}</th><th>{t("credThScore")}</th></tr></thead><tbody>{passport.skills.map((skill) => <tr key={skill.skill}><td><strong>{skill.name}</strong><small>{section(skill.section)}</small></td><td>{t("levels")[skill.level] || skill.level || t("trustReviewed")}</td><td>{skill.questions ?? "—"}</td><td><div className="credential-topic-score"><b>{skill.score}%</b><span><i style={{ width: `${Math.max(0, Math.min(100, Number(skill.score) || 0))}%` }} /></span></div></td></tr>)}</tbody></table></div></section>
    <div className="credential-disclosure"><span aria-hidden="true">ⓘ</span><p>{t("credDisclosure")}</p></div>
    <footer className="credential-footer"><div><b>{passport.issuer || `${BRAND.name} Global R0 prototype`} · {t("credMock")}</b><small>{t("credFooterSub")}</small></div>{!preview && <div className="credential-actions"><button type="button" className="btn ghost sm" onClick={copy}>{copied ? t("credLinkCopied") : t("credCopyLink")}</button><button type="button" className="btn sm" onClick={() => window.print()}>{t("credPrint")}</button></div>}</footer>
    {copyError && <p className="credential-warning" role="status">{copyError}</p>}
  </article>;
}
