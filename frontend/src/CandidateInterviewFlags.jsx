import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import { friendlyError, localDigits, makeInterviewT } from "./interviewI18n.js";

function stamp(value, t) {
  if (!value) return "—";
  try {
    return new Date(Number(value) * 1000).toLocaleString(t?.lang === "bn" ? "bn-BD" : undefined);
  } catch {
    return new Date(Number(value) * 1000).toLocaleString();
  }
}

function trustKey(label) {
  if (label === "Needs review") return "trust_review";
  if (label === "Medium") return "trust_medium";
  return "trust_high";
}

/**
 * Candidate transparency: their own advisory flags after submission, each with
 * an appeal box, plus an accommodation request. Never shows images or other
 * candidates' data. Strings follow the interview language.
 */
export default function CandidateInterviewFlags({ inviteId, language, t: tProp }) {
  const t = useMemo(() => tProp || makeInterviewT(language), [tProp, language]);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState({});
  const [busyId, setBusyId] = useState("");
  const [accommodation, setAccommodation] = useState({
    note: "", gaze_enabled: false, prefer_manual: false,
  });
  const [accommodationBusy, setAccommodationBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api(`/interviews/${inviteId}/proctor/mine`);
      setData(result);
      setError("");
    } catch (e) {
      setError(friendlyError(e, t, "flLoadFailed"));
    }
  }, [inviteId, t]);

  useEffect(() => {
    load();
  }, [load]);

  const appeal = async (eventId) => {
    const note = (drafts[eventId] || "").trim();
    if (note.length < 3) {
      setError(t("flAppealShort"));
      return;
    }
    setBusyId(eventId);
    setError("");
    try {
      await api(`/interviews/${inviteId}/proctor/events/${eventId}/appeal`, {
        method: "POST", body: { note },
      });
      setNotice(t("flAppealSent"));
      setDrafts((current) => ({ ...current, [eventId]: "" }));
      await load();
    } catch (e) {
      setError(friendlyError(e, t, "flAppealFailed"));
    } finally {
      setBusyId("");
    }
  };

  const requestAccommodation = async (event) => {
    event.preventDefault();
    if (accommodation.note.trim().length < 3) {
      setError(t("pcAccommodationShort"));
      return;
    }
    setAccommodationBusy(true);
    setError("");
    try {
      await api(`/interviews/${inviteId}/proctor/accommodation-request`, {
        method: "POST",
        body: {
          note: accommodation.note.trim(),
          gaze_enabled: accommodation.gaze_enabled ? false : null,
          prefer_manual: accommodation.prefer_manual,
        },
      });
      setNotice(t("flAccSent"));
      setAccommodation({ note: "", gaze_enabled: false, prefer_manual: false });
    } catch (e) {
      setError(friendlyError(e, t, "pcAccommodationFailed"));
    } finally {
      setAccommodationBusy(false);
    }
  };

  if (error && !data) return <p className="vi-error" role="alert">{error}</p>;
  if (!data) return <p className="cr-footnote">{t("flLoading")}</p>;

  const events = data.events || [];
  const submitted = Boolean(data.submitted);
  const label = data.trust?.after_review?.label || "High";
  const typeLabel = (type) => (t.has(`flag_${type}`) ? t(`flag_${type}`) : String(type).replaceAll("_", " "));
  const reviewLabel = (status) => (t.has(`review_${status}`) ? t(`review_${status}`) : String(status || "").replaceAll("_", " "));
  const severityLabel = (severity) => (t.has(`severity_${severity}`) ? t(`severity_${severity}`) : severity);

  return (
    <section className="vi-flags" aria-labelledby="vi-flags-title">
      <div className="vi-flags-head">
        <div>
          <h3 id="vi-flags-title">{t("flTitle")}</h3>
          <p className="cr-footnote">{t("flBody")}</p>
        </div>
        <span className={"status-pill " + (label === "Needs review" ? "status-review" : "status-valid")}>
          {t(trustKey(label))}
        </span>
      </div>

      {notice && <p className="success-note" role="status">{notice}</p>}
      {error && <p className="vi-error" role="alert">{error}</p>}
      {!events.length && <p className="cr-muted-box">{t("flNone")}</p>}

      {events.length > 0 && (
        <ol className="vi-flag-list">
          {events.map((event) => {
            const appealed = Boolean(event.appeal_text);
            const canAppeal = submitted && !appealed;
            return (
              <li key={event.event_id} className="vi-flag">
                <div className="vi-flag-head">
                  <strong>{typeLabel(event.type)}</strong>
                  <span className={"vi-flag-severity " + event.severity}>{severityLabel(event.severity)}</span>
                  <span className="cr-footnote">
                    {t("flQuestion", {
                      n: event.turn_no ? localDigits(event.turn_no, t) : "—",
                      time: stamp(event.server_ts, t),
                    })}
                  </span>
                </div>
                <p className="cr-footnote">{t("flStatus", { status: reviewLabel(event.review_status) })}</p>
                {appealed ? (
                  <div className="vi-appeal-sent">
                    <strong>{t("flYourAppeal")}</strong>
                    <p>{event.appeal_text}</p>
                    <small>{t("flSent", { time: stamp(event.appeal_at, t) })}</small>
                  </div>
                ) : canAppeal ? (
                  <div className="vi-appeal-box">
                    <label>
                      {t("flAppeal")}
                      <textarea
                        rows="2"
                        maxLength={2000}
                        value={drafts[event.event_id] || ""}
                        placeholder={t("flAppealPlaceholder")}
                        onChange={(e) => setDrafts((current) => ({
                          ...current, [event.event_id]: e.target.value,
                        }))}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn ghost sm"
                      disabled={busyId === event.event_id}
                      onClick={() => appeal(event.event_id)}
                    >
                      {busyId === event.event_id ? t("pcSending") : t("flSendAppeal")}
                    </button>
                  </div>
                ) : (
                  <p className="cr-footnote">{t("flAppealLater")}</p>
                )}
              </li>
            );
          })}
        </ol>
      )}

      <form className="vi-accommodation" onSubmit={requestAccommodation}>
        <h4>{t("flAccTitle")}</h4>
        <p className="cr-footnote">{t("flAccBody")}</p>
        <textarea
          rows="2"
          maxLength={1000}
          value={accommodation.note}
          aria-label={t("flAccTitle")}
          placeholder={t("pcAccommodationPlaceholder")}
          onChange={(e) => setAccommodation({ ...accommodation, note: e.target.value })}
        />
        <label className="ci-check-inline">
          <input
            type="checkbox"
            checked={accommodation.gaze_enabled}
            onChange={(e) => setAccommodation({ ...accommodation, gaze_enabled: e.target.checked })}
          />
          {t("flAccGaze")}
        </label>
        <label className="ci-check-inline">
          <input
            type="checkbox"
            checked={accommodation.prefer_manual}
            onChange={(e) => setAccommodation({ ...accommodation, prefer_manual: e.target.checked })}
          />
          {t("flAccManual")}
        </label>
        <button type="submit" className="btn ghost sm" disabled={accommodationBusy}>
          {accommodationBusy ? t("pcSending") : t("pcSendRequest")}
        </button>
      </form>
    </section>
  );
}
