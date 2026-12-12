import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import { useLangValue } from "./i18n.js";
import { canStartInterview, deadlineRemaining } from "./interviewMachine.js";
import { formatRemainingT, localDigits, useInterviewT } from "./interviewI18n.js";

function statusTone(status) {
  if (status === "approved") return "valid";
  if (status === "rejected" || status === "expired") return "invalid";
  return "review";
}

/**
 * Candidate "AI Interview" cards for the Assessments page.
 *
 * Shows the company, job, deadline countdown and Start, in the app's
 * language (English or Bangla). The server owns status and consent; nothing is
 * scored here.
 */
export default function AIInterviewCards({ onOpen, refreshKey = 0 }) {
  const appLang = useLangValue();
  const t = useInterviewT(appLang === "bn" ? "bn-BD" : "en-US");
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState("loading");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const result = await api("/interviews");
      setItems(Array.isArray(result?.items) ? result.items : []);
      setStatus("ready");
    } catch (error) {
      if (error?.status === 404 || error?.status === 405) {
        setItems([]);
        setStatus("unavailable");
      } else {
        setStatus("error");
      }
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (status === "unavailable" || !items.length) return null;

  const proctorNote = (level) => {
    if (level === "off") return t("cardProctorOff");
    if (level === "light") return t("cardProctorLight");
    if (level === "strict") return t("cardProctorStrict");
    return t("cardProctorStandard");
  };

  return (
    <section className="ai-invites" aria-labelledby="ai-invites-title">
      <div className="section-toolbar">
        <div>
          <h2 id="ai-invites-title">{t("cardsTitle")}</h2>
          <p>{t("cardsBody")}</p>
        </div>
        {status === "error" && (
          <button type="button" className="btn ghost sm" onClick={load}>
            {t("retry")}
          </button>
        )}
      </div>
      <div className="ai-invite-grid">
        {items.map((invite) => {
          const remaining = deadlineRemaining(invite.deadline_at, now);
          const open = canStartInterview(invite, now);
          const label = t.has(`status_${invite.status}`) ? t(`status_${invite.status}`) : invite.status;
          return (
            <article className="ai-invite-card" key={invite.invite_id}>
              <div className="ai-invite-top">
                <span className="ai-invite-logo" aria-hidden="true">
                  AI
                </span>
                <div>
                  <h3>{invite.job_title || t("interviewFallback")}</h3>
                  <p>{invite.company_name || t("companyFallback")}</p>
                </div>
                <span className={`status-pill status-${statusTone(invite.status)}`}>{label}</span>
              </div>
              <dl className="ai-invite-meta">
                <div>
                  <dt>{t("cardLanguage")}</dt>
                  <dd>{invite.language === "bn-BD" ? t("langBangla") : t("langEnglish")}</dd>
                </div>
                <div>
                  <dt>{t("cardQuestions")}</dt>
                  <dd>
                    {t("cardQuestionsValue", {
                      n: localDigits(invite.asked || 0, t),
                      total: localDigits(invite.max_questions || 0, t),
                    })}
                  </dd>
                </div>
                <div>
                  <dt>{t("cardTimeLeft")}</dt>
                  <dd className={remaining > 0 ? "" : "expired"}>
                    {formatRemainingT(remaining, t)}
                  </dd>
                </div>
              </dl>
              {open && <p className="ai-invite-note">{proctorNote(invite.proctoring_level)}</p>}
              {invite.status === "in_progress" ? (
                <p className="ai-invite-note">{t("cardInProgress")}</p>
              ) : (invite.status === "submitted" || invite.status === "in_review") && invite.ended_reason === "left" ? (
                <p className="ai-invite-note">{t("cardEndedLeft")}</p>
              ) : invite.status === "submitted" || invite.status === "in_review" ? (
                <p className="ai-invite-note">{t("cardWaiting")}</p>
              ) : invite.status === "approved" ? (
                <p className="ai-invite-note">{t("cardApproved")}</p>
              ) : invite.status === "expired" ? (
                <p className="ai-invite-note">{t("cardExpired")}</p>
              ) : (
                <p className="ai-invite-note">{t("cardHow")}</p>
              )}
              <div className="ai-invite-actions">
                {open ? (
                  <button type="button" className="btn sm" onClick={() => onOpen?.(invite)}>
                    {invite.consent_required ? t("cardReviewStart") : t("cardStart")}
                  </button>
                ) : (
                  <button type="button" className="btn ghost sm" onClick={() => onOpen?.(invite)}>
                    {t("cardDetails")}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
