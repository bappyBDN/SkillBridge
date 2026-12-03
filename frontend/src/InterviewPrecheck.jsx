import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "./api.js";
import { captureFrame } from "./useCameraAnalysis.js";
import { friendlyError, localDigits, makeInterviewT } from "./interviewI18n.js";
import { isMobileBrowser } from "./interviewMedia.js";

const CALIBRATION_SECONDS = 5;

function mobileBrowser() {
  if (typeof navigator === "undefined") return false;
  return isMobileBrowser(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
}

function canRecordAudio() {
  return typeof navigator !== "undefined"
    && Boolean(navigator.mediaDevices?.getUserMedia)
    && typeof window !== "undefined"
    && typeof window.MediaRecorder !== "undefined";
}

function canFullscreen() {
  return typeof document !== "undefined" && typeof document.documentElement?.requestFullscreen === "function";
}

/**
 * Pre-check before the first question (and again on resume): browser support,
 * camera/mic, live face feedback, 5 s calibration, baseline photo, full screen
 * (only when the proctoring level needs it), entire-screen share (strict) and
 * the proctoring consent. Every reason Start is disabled is listed next to it.
 */
export default function InterviewPrecheck({
  invite,
  config,
  proctor,
  camera,
  videoRef,
  analysis,
  onComplete,
  onCancel,
  onUserGesture,
  t: tProp,
  busy = false,
}) {
  const t = useMemo(() => tProp || makeInterviewT(invite?.language), [tProp, invite?.language]);
  const level = config?.proctoring_level || "standard";
  const needsCamera = level === "standard" || level === "strict";
  const needsFullscreen = needsCamera;
  const needsShare = level === "strict";
  const retentionDays = Number(invite?.retention_days || 90);
  const shotRetention = Number(config?.shot_retention_days || 30);
  const reasonsId = useId();

  const [consent, setConsent] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [baseline, setBaseline] = useState(null);
  const [baselineShot, setBaselineShot] = useState(null);
  const [cameraUnavailable, setCameraUnavailable] = useState(false);
  const [fullscreenTested, setFullscreenTested] = useState(
    typeof document !== "undefined" && Boolean(document.fullscreenElement),
  );
  const [micStatus, setMicStatus] = useState("");
  const [error, setError] = useState("");
  const [accommodationNote, setAccommodationNote] = useState("");
  const [accommodationNotice, setAccommodationNotice] = useState("");
  const [accommodationBusy, setAccommodationBusy] = useState(false);
  const countdownTimer = useRef(0);

  useEffect(() => () => clearInterval(countdownTimer.current), []);

  const metrics = analysis?.metrics;
  const faceDetected = (metrics?.face_count || 0) >= 1;
  const lighting = metrics?.lighting || "unknown";
  const recordingSupported = canRecordAudio();
  const fullscreenSupported = canFullscreen();

  // Every reason the Start button is disabled, in the order to fix them.
  const reasons = useMemo(() => {
    const list = [];
    if (!recordingSupported) list.push(t("pcReasonBrowser"));
    if (needsFullscreen && !fullscreenSupported) list.push(t("pcReasonFullscreen"));
    if (needsCamera && !cameraUnavailable && !baseline) list.push(t("pcReasonCalibrate"));
    if (needsShare && !proctor?.shareActive) list.push(t("pcReasonShare"));
    if (!consent) list.push(t("pcReasonConsent"));
    return list;
  }, [t, recordingSupported, needsFullscreen, fullscreenSupported, needsCamera, cameraUnavailable,
    baseline, needsShare, proctor?.shareActive, consent]);
  const startDisabled = busy || reasons.length > 0;

  const testMic = async () => {
    setMicStatus("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      stream.getTracks().forEach((track) => track.stop());
      setMicStatus(t("pcMicOk"));
    } catch {
      setMicStatus(t("pcMicDenied"));
    }
  };

  const calibrate = async () => {
    setError("");
    if (!faceDetected) {
      setError(t("pcCalibrateFace"));
      return;
    }
    setCalibrating(true);
    setCountdown(CALIBRATION_SECONDS);
    clearInterval(countdownTimer.current);
    const startedAt = Date.now();
    countdownTimer.current = setInterval(() => {
      const left = CALIBRATION_SECONDS - Math.floor((Date.now() - startedAt) / 1000);
      setCountdown(Math.max(1, left));
    }, 250);
    const baselineResult = await analysis.sampleBaseline(CALIBRATION_SECONDS * 1000);
    clearInterval(countdownTimer.current);
    setCalibrating(false);
    setCountdown(0);
    if (!baselineResult) {
      setError(t("pcCalibrateNoFace"));
      return;
    }
    const shot = await captureFrame(videoRef.current);
    if (!shot) {
      setError(t("pcCalibrateShot"));
      return;
    }
    setBaseline(baselineResult);
    setBaselineShot(shot);
  };

  const enterFullscreen = async () => {
    const ok = await proctor?.enterFullscreen?.();
    setFullscreenTested(ok || Boolean(document.fullscreenElement));
  };

  const requestAccommodation = async () => {
    if (accommodationNote.trim().length < 3) {
      setError(t("pcAccommodationShort"));
      return;
    }
    setAccommodationBusy(true);
    setError("");
    try {
      await api(`/interviews/${invite?.invite_id || invite?.id}/proctor/accommodation-request`, {
        method: "POST",
        body: {
          note: accommodationNote.trim(),
          gaze_enabled: false,
          prefer_manual: true,
        },
      });
      setAccommodationNotice(t("pcAccommodationSent"));
      setAccommodationNote("");
    } catch (e) {
      setError(friendlyError(e, t, "pcAccommodationFailed"));
    } finally {
      setAccommodationBusy(false);
    }
  };

  const start = async () => {
    if (startDisabled) return;
    // Unlock audio, speech and the AudioContext inside this click (iOS).
    onUserGesture?.();
    // Fullscreen must be requested inside this user gesture.
    if (needsFullscreen && !document.fullscreenElement) {
      await proctor?.enterFullscreen?.();
    }
    onComplete?.({
      baseline: baseline || {},
      baselineShot,
      cameraUnavailable: needsCamera && (!camera.live || cameraUnavailable),
    });
  };

  const shareMessage = proctor?.shareError && t.has(proctor.shareError) ? t(proctor.shareError) : "";

  return (
    <div className="vi-precheck">
      <header className="vi-precheck-head">
        <div>
          <span className="eyebrow">{t("pcEyebrow")}</span>
          <h2>{t("pcTitle")}</h2>
          <p>{t("pcLevel", { level: t(`level_${level}`) })}</p>
        </div>
      </header>

      {mobileBrowser() && needsFullscreen && (
        <p className="vi-note" role="status">{t("pcMobile")}</p>
      )}

      <section className="vi-precheck-grid">
        <div className="vi-precheck-camera">
          <video ref={videoRef} autoPlay muted playsInline className="vi-preview" />
          {!camera.live && (
            <div className="vi-preview-empty">
              <p>{needsCamera ? t("pcCamOffNeeded") : t("pcCamNotNeeded")}</p>
              {needsCamera && (
                <button type="button" className="btn sm" onClick={() => camera.start()} disabled={camera.busy}>
                  {camera.busy ? t("pcStarting") : t("pcEnableCamera")}
                </button>
              )}
            </div>
          )}
          {camera.live && (
            <div className="vi-preview-status">
              <span className={faceDetected ? "ok" : "warn"}>
                {faceDetected ? t("pcFaceDetected") : t("pcNoFace")}
              </span>
              <span className={lighting === "good" ? "ok" : "warn"}>
                {lighting === "good" ? t("pcLightGood") : lighting === "low" ? t("tooDark") : lighting === "bright" ? t("tooBright") : t("pcLightChecking")}
              </span>
            </div>
          )}
          {camera.error && <p className="vi-error" role="alert">{camera.error}</p>}
          {needsCamera && !cameraUnavailable && (
            <button
              type="button"
              className="cr-text-btn"
              onClick={() => {
                camera.stop();
                setCameraUnavailable(true);
                setBaseline(null);
              }}
            >
              {t("pcContinueNoCam")}
            </button>
          )}
          {cameraUnavailable && (
            <p className="vi-note" role="status">{t("pcNoCamNote")}</p>
          )}
          {analysis?.unavailable && !cameraUnavailable && (
            <p className="vi-note" role="status">{t("pcModelFailed")}</p>
          )}
        </div>

        <div className="vi-precheck-steps">
          <div className="vi-check-step">
            <h3>{t("pcStep1")}</h3>
            <p>{t("pcStep1Body")}</p>
            <div className="vi-actions">
              {needsCamera && (
                <button type="button" className="btn ghost sm" onClick={() => camera.start()} disabled={camera.live}>
                  {camera.live ? t("pcCameraReady") : t("pcEnableCamera")}
                </button>
              )}
              <button type="button" className="btn ghost sm" onClick={testMic}>{t("pcTestMic")}</button>
            </div>
            {micStatus && <p className="vi-note" role="status">{micStatus}</p>}
          </div>

          {needsCamera && (
            <div className="vi-check-step">
              <h3>{t("pcStep2")}</h3>
              <p>{t("pcStep2Body")}</p>
              <div className="vi-actions">
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={calibrate}
                  disabled={!camera.live || calibrating || !faceDetected || analysis?.loading || !analysis}
                >
                  {calibrating
                    ? t("pcCalibrating", { n: localDigits(countdown, t) })
                    : baseline ? t("pcRecalibrate") : t("pcStartCalibration")}
                </button>
                {baseline && <span className="vi-done-chip">{t("pcPoseSaved")}</span>}
              </div>
            </div>
          )}

          {needsFullscreen && fullscreenSupported && (
            <div className="vi-check-step">
              <h3>{t("pcStep3")}</h3>
              <p>{t("pcStep3Body")}</p>
              <div className="vi-actions">
                <button type="button" className="btn ghost sm" onClick={enterFullscreen}>
                  {fullscreenTested || proctor?.fullscreenActive ? t("pcFullscreenReady") : t("pcTestFullscreen")}
                </button>
              </div>
            </div>
          )}

          {needsShare && (
            <div className="vi-check-step">
              <h3>{t("pcStep4")}</h3>
              <p>{t("pcStep4Body")}</p>
              <div className="vi-actions">
                <button type="button" className="btn ghost sm" onClick={() => proctor?.startScreenShare?.()}>
                  {proctor?.shareActive ? t("pcScreenShared") : t("pcShareScreen")}
                </button>
              </div>
              {proctor?.shareActive && proctor?.shareSurface === "unverified" && (
                <p className="vi-note">{t("pcShareUnverified")}</p>
              )}
              {shareMessage && <p className="vi-error" role="alert">{shareMessage}</p>}
            </div>
          )}
        </div>
      </section>

      <section className="vi-consent-compact">
        <h3>{t("pcConsentTitle")}</h3>
        <ul>
          <li>{t("pcConsent1")}</li>
          {needsCamera && <li>{t("pcConsent2")}</li>}
          {needsCamera && <li>{t("pcConsent3")}</li>}
          <li>{t("pcConsent4")}</li>
          <li>{t("pcConsent5", { days: localDigits(retentionDays, t), shots: localDigits(shotRetention, t) })}</li>
          <li>{t("pcConsent6")}</li>
        </ul>
        <label className="vi-check">
          <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
          <span>{t("pcConsentCheck")}</span>
        </label>
        <div className="vi-accommodation">
          <strong>{t("pcAccommodationTitle")}</strong>
          <p className="cr-footnote">{t("pcAccommodationBody")}</p>
          <textarea
            rows="2"
            maxLength={1000}
            value={accommodationNote}
            placeholder={t("pcAccommodationPlaceholder")}
            aria-label={t("pcAccommodationTitle")}
            onChange={(event) => setAccommodationNote(event.target.value)}
          />
          <button type="button" className="btn ghost sm" disabled={accommodationBusy}
                  onClick={requestAccommodation}>
            {accommodationBusy ? t("pcSending") : t("pcSendRequest")}
          </button>
          {accommodationNotice && <p className="success-note" role="status">{accommodationNotice}</p>}
        </div>
        {error && <p className="vi-error" role="alert">{error}</p>}
        <div className="vi-actions vi-start-row">
          <button
            type="button"
            className="btn"
            onClick={start}
            disabled={startDisabled}
            aria-describedby={reasons.length ? reasonsId : undefined}
          >
            {busy ? t("pcPreparing") : t("pcStart")}
          </button>
          <button type="button" className="btn ghost" onClick={onCancel}>{t("notNow")}</button>
        </div>
        {reasons.length > 0 && !busy && (
          <div className="vi-start-reasons" id={reasonsId}>
            <strong>{t("pcWhyDisabled")}</strong>
            <ul>
              {reasons.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
