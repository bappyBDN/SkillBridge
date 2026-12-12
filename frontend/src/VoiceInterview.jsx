import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getToken, sendExitBeacon } from "./api.js";
import useBrowserRecognition from "./useBrowserRecognition.js";
import useCameraAnalysis from "./useCameraAnalysis.js";
import useCameraStream from "./useCameraStream.js";
import useDeviceDetection from "./useDeviceDetection.js";
import useInterviewRecording from "./useInterviewRecording.js";
import useInterviewMachine from "./useInterviewMachine.js";
import useProctor from "./useProctor.js";
import useQuestionVoice from "./useQuestionVoice.js";
import useRecorder from "./useRecorder.js";
import useSpeechSynthesis from "./useSpeechSynthesis.js";
import InterviewPrecheck from "./InterviewPrecheck.jsx";
import CandidateInterviewFlags from "./CandidateInterviewFlags.jsx";
import { mergeProctorRules } from "./proctorLogic.js";
import { answerAudioFor, isMobileBrowser, readingAllowanceMs } from "./interviewMedia.js";
import {
  formatRemainingT,
  friendlyError,
  localDigits,
  useInterviewT,
} from "./interviewI18n.js";
import {
  answerCapMs,
  PHASES,
  READY_MS,
  deadlineRemaining,
  formatClock,
} from "./interviewMachine.js";

const ACTIVE_PHASES = [
  PHASES.ASKING,
  PHASES.READY,
  PHASES.LISTENING,
  PHASES.CONFIRM,
  PHASES.SUBMITTING,
];
const PLAN_RETRY_MS = 1500;
const PLAN_RETRY_MAX = 40;

function inviteIdOf(invite) {
  return String(invite?.invite_id ?? invite?.id ?? "");
}

function mobileDevice() {
  if (typeof navigator === "undefined") return false;
  return isMobileBrowser(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
}

/** Re-render only the component that shows a clock. */
function useNow(intervalMs, enabled = true) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, enabled]);
  return now;
}

export default function VoiceInterview({ invite, onExit, onFinished }) {
  const inviteId = inviteIdOf(invite);
  const language = invite?.language || "en-US";
  const t = useInterviewT(language);
  const languageLabel = String(language).startsWith("bn") ? t("langBangla") : t("langEnglish");
  const retentionDays = Number(invite?.retention_days || 90);
  const maxQuestions = Number(invite?.max_questions || 10);
  const initialLevel = invite?.proctoring_level || "standard";
  const finishedStatus = ["submitted", "in_review", "approved", "rejected",
    "redo_requested", "expired"].includes(String(invite?.status || ""));

  const [stage, setStage] = useState(
    initialLevel !== "off" && !finishedStatus
      ? "precheck"
      : invite?.consent_required ? "consent" : "loading",
  );
  // One attempt (IS-07): this page visit's id goes with every /start, so the
  // server can tell a retry in this visit from opening the interview again.
  const visitIdRef = useRef("");
  if (!visitIdRef.current) visitIdRef.current = newVisitId();
  const visitId = visitIdRef.current;
  const [endedReason, setEndedReason] = useState("");
  const [proctorLevel, setProctorLevel] = useState(initialLevel);
  const [proctorMeta, setProctorMeta] = useState({
    consent_version: "ai-interview-proctoring-v1",
    shot_retention_days: invite?.shot_retention_days || 30,
  });
  const [rules, setRules] = useState(() => mergeProctorRules());
  const [baseline, setBaseline] = useState(null);
  const [cameraUnavailable, setCameraUnavailable] = useState(false);
  const [questionShownAt, setQuestionShownAt] = useState(0);
  const [turnNo, setTurnNo] = useState(0);
  const camera = useCameraStream();
  const videoRef = useRef(null);
  const needsCamera = proctorLevel === "standard" || proctorLevel === "strict";
  const proctor = useProctor({
    inviteId,
    level: proctorLevel,
    enabled: stage === "interview",
    config: rules,
    currentTurn: turnNo,
    cameraStream: camera.stream,
    cameraLive: cameraUnavailable ? true : camera.live,
  });
  const machine = useInterviewMachine(stage === "interview" && proctor.blocked);
  const { state } = machine;
  const phaseRef = useRef(state.phase);
  phaseRef.current = state.phase;
  const tts = useSpeechSynthesis();
  const voice = useQuestionVoice({ inviteId, language, tts });
  const { markSpeech } = machine;
  const onSpeech = useCallback(() => {
    if (phaseRef.current === PHASES.LISTENING) markSpeech();
  }, [markSpeech]);
  const recorder = useRecorder({ onSpeech });
  const mobile = useMemo(() => mobileDevice(), []);
  const recognition = useBrowserRecognition({
    lang: language,
    active: state.phase === PHASES.LISTENING,
    // On phones the recognizer fights the recorder for the microphone.
    disabled: mobile,
  });
  const analysis = useCameraAnalysis({
    videoRef,
    stream: camera.stream,
    enabled: needsCamera && camera.live && (stage === "precheck" || stage === "interview"),
    paused: proctor.blocked,
    config: rules,
    calibration: baseline,
    questionShownAt,
    turnNo: state.question?.turn_no || 0,
    onFlag: stage === "interview"
      ? (event) => proctor.report(event.type, event.detail, event.duration_ms, event.shot, event.turn_no)
      : undefined,
    onUnavailable: (reason) => {
      if (stage === "interview") {
        proctor.report("camera_analysis_unavailable", { reason }, 0);
      }
    },
  });

  // Other-device checks (phone in view, second display) and the full
  // interview video with its sound check, like the initial exam proctoring.
  const reportFlag = stage === "interview"
    ? (event) => proctor.report(event.type, event.detail || {}, event.duration_ms || 0, event.shot || null)
    : undefined;
  useDeviceDetection({
    videoRef,
    enabled: needsCamera && camera.live && stage === "interview",
    paused: proctor.blocked,
    minMs: rules?.thresholds?.phone_detected?.min_ms || 2000,
    onFlag: reportFlag,
    onUnavailable: (reason) => reportFlag?.({ type: "camera_analysis_unavailable", detail: { reason } }),
  });
  const videoRecording = useInterviewRecording({
    inviteId,
    enabled: needsCamera && camera.live && stage === "interview",
    cameraStream: camera.stream,
    mobile,
    // The AI's own voice (asking) and the answer itself are never flagged.
    quietPhase: () => [PHASES.READY, PHASES.CONFIRM, PHASES.SUBMITTING].includes(phaseRef.current),
    onFlag: reportFlag,
    onUnavailable: (reason) => reportFlag?.({ type: "recording_unavailable", detail: { reason } }),
  });

  const [consentChecked, setConsentChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState("");
  const [audioMode, setAudioMode] = useState(invite?.audio_mode || "transcript_only");
  // The server's exact consent text (names every processor), once consented.
  const [recordingNotice, setRecordingNotice] = useState("");
  const [planPreparing, setPlanPreparing] = useState(false);
  // Live call transcript (this candidate's own questions and answers).
  const [history, setHistory] = useState([]);
  // The next question starts by itself unless the candidate asked for a pause.
  const [holdNext, setHoldNext] = useState(false);
  const holdNextRef = useRef(false);
  holdNextRef.current = holdNext;
  const [confirmLeave, setConfirmLeave] = useState(false);
  const transcriptEndRef = useRef(null);
  const prefetchedFor = useRef("");
  const retryTimer = useRef(0);
  const mountedRef = useRef(true);

  const transcriptRef = useRef("");
  const startedRef = useRef(false);
  const submitLock = useRef(false);
  // The stopped recording for the answer being sent, kept for a retry.
  const pendingAnswer = useRef(null);
  const audioConsentRef = useRef(!invite?.consent_required);

  const questionId = state.question?.turn_id || "";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimeout(retryTimer.current);
    };
  }, []);

  // Proctor events carry the real question number.
  useEffect(() => {
    setTurnNo(Number(state.question?.turn_no || 0));
  }, [state.question?.turn_no]);

  /** Inside any click: unlock audio playback, speech and the AudioContext. */
  const primeMedia = useCallback(() => {
    voice.prime();
    recorder.prime();
  }, [voice, recorder]);

  const startSessionRef = useRef(null);
  const startSession = useCallback(async (attempt = 0) => {
    clearTimeout(retryTimer.current);
    setStage("loading");
    setServerError("");
    try {
      const data = await api(`/interviews/${inviteId}/start`, { method: "POST", body: { visit_id: visitId } });
      if (!mountedRef.current) return;
      if (data.ended_reason) setEndedReason(data.ended_reason);
      if (data.proctor_precheck_required) {
        setStage("precheck");
        return;
      }
      if (data.calibration && Object.keys(data.calibration).length) {
        setBaseline(data.calibration);
      }
      if (data.audio_mode) setAudioMode(data.audio_mode);
      if (data.finished) {
        setStage("done");
        return;
      }
      if (!data.question) {
        // The server may still be planning questions from the CV and job.
        if (data.plan_ready === false && data.plan_status !== "failed" && attempt < PLAN_RETRY_MAX) {
          // Stay on this screen (camera/full screen stay up) with a visible status.
          setPlanPreparing(true);
          retryTimer.current = setTimeout(() => startSessionRef.current?.(attempt + 1), PLAN_RETRY_MS);
          return;
        }
        setPlanPreparing(false);
        setServerError(t("noQuestion"));
        setStage("error");
        return;
      }
      setPlanPreparing(false);
      setHistory(Array.isArray(data.history) ? data.history : []);
      machine.loadQuestion(data.question, {
        questionCount: data.progress?.asked || data.question.turn_no,
        maxQuestions: data.progress?.max || maxQuestions,
      });
      setStage("interview");
    } catch (error) {
      if (!mountedRef.current) return;
      setPlanPreparing(false);
      if (error?.code === "consent_required") {
        setServerError(t("consentNeeded"));
        setStage("consent");
        return;
      }
      setServerError(friendlyError(error, t, "startFailed"));
      setStage("error");
    }
    // machine.loadQuestion is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inviteId, maxQuestions, t]);
  startSessionRef.current = startSession;

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (initialLevel !== "off" && !finishedStatus) {
      setStage("precheck");
      return;
    }
    if (invite?.consent_required && !finishedStatus) setStage("consent");
    else startSession(0);
    // Started once for this invite; resuming is handled by the server.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fetch the live proctoring config (the server owns the thresholds).
  useEffect(() => {
    if (stage !== "precheck") return undefined;
    let cancelled = false;
    api(`/interviews/${inviteId}/proctor/config`)
      .then((data) => {
        if (cancelled) return;
        setProctorLevel(data.proctoring_level || initialLevel);
        setRules(mergeProctorRules(data.rules));
        setProctorMeta(data);
      })
      .catch(() => { /* defaults keep the pre-check usable */ });
    return () => { cancelled = true; };
  }, [stage, inviteId, initialLevel]);

  // "Leave this page?" only while an answer or question is actually live.
  const live = stage === "interview" && ACTIVE_PHASES.includes(state.phase);
  useEffect(() => {
    if (!live) return undefined;
    const handler = (event) => {
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [live]);

  // Reset the live preview for each new question and clear the speech buffer.
  useEffect(() => {
    transcriptRef.current = "";
    recognition.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId]);

  // The AI reads the question only in ASKING (microphone off): the server AI
  // voice if it starts within 1.5 s, else the browser voice, else text with
  // reading time. While a proctor overlay covers the UI the AI stays silent.
  const blockedNow = stage === "interview" && proctor.blocked;
  useEffect(() => {
    if (stage !== "interview" || blockedNow) return undefined;
    if (state.phase !== PHASES.ASKING || !state.question) return undefined;
    const text = state.question.text || "";
    return voice.speak({ turnId: state.question.turn_id, text, speechUrl: state.question.speech_url }, {
      onEnd: () => machine.finishReading(),
      onTextOnly: () => machine.ttsUnavailable(readingAllowanceMs(text)),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, state.phase, questionId, blockedNow]);

  // Pause/resume browser speech for the overlay without discarding it.
  useEffect(() => {
    if (blockedNow) tts.pause();
    else tts.resume();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blockedNow]);

  // Timestamp for the gaze reading-suppression window.
  useEffect(() => {
    if (state.phase === PHASES.ASKING && questionId) setQuestionShownAt(Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId, state.phase === PHASES.ASKING]);

  // Microphone and recorder are live only while the candidate is answering.
  // While they answer, ask the server to voice the NEXT question in advance.
  useEffect(() => {
    if (stage !== "interview" || state.phase !== PHASES.LISTENING || !questionId) return;
    recorder.start(questionId);
    if (prefetchedFor.current !== questionId) {
      prefetchedFor.current = questionId;
      api(`/interviews/${inviteId}/speech/prefetch`, { method: "POST" }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, state.phase, questionId]);

  // Browser preview text is the fallback transcript.
  useEffect(() => {
    transcriptRef.current = recognition.transcript || "";
    if (recognition.transcript && state.phase === PHASES.LISTENING) machine.markSpeech();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recognition.transcript, state.phase]);

  const recordHistory = useCallback((asked, answeredAt, answerText) => {
    setHistory((items) => [
      ...items.filter((item) => item.turn_no !== asked?.turn_no),
      {
        turn_no: asked?.turn_no,
        question: asked?.text || "",
        section: asked?.section || "",
        asked_at: asked?.asked_at,
        answered_at: answeredAt / 1000,
        answer: answerText,
      },
    ]);
  }, []);

  // One place performs the network submission, after the recorder flushes.
  useEffect(() => {
    if (state.phase !== PHASES.SUBMITTING || submitLock.current) return;
    submitLock.current = true;
    const asked = state.question;
    const turnId = asked?.turn_id || "";
    (async () => {
      let answer = pendingAnswer.current?.turnId === turnId ? pendingAnswer.current : null;
      if (!answer) {
        const recorded = await recorder.stop();
        answer = {
          turnId,
          // Only audio recorded for THIS question is ever uploaded.
          audio: answerAudioFor(recorded, turnId),
          answeredAt: Date.now(),
          transcript: transcriptRef.current || "",
          speech: Boolean(state.speechDetected),
        };
        pendingAnswer.current = answer;
      }
      const started = Number(state.answerStartedAt || answer.answeredAt);
      const form = new FormData();
      form.append("turn_id", turnId);
      form.append("browser_transcript", answer.transcript);
      form.append("transcript_source", "browser");
      form.append("answer_started_at", String(started / 1000));
      form.append("answered_at", String(answer.answeredAt / 1000));
      form.append("audio_ms", String(Math.max(0, Math.min(answer.answeredAt - started, answerCapMs(state.question)))));
      form.append("speech_detected", answer.speech ? "true" : "false");
      if (answer.audio) form.append("audio", answer.audio.blob, `answer.${answer.audio.extension}`);
      try {
        const data = await api(`/interviews/${inviteId}/answer`, { method: "POST", form });
        if (!mountedRef.current) return;
        pendingAnswer.current = null;
        recordHistory(asked, answer.answeredAt, data.answer?.transcript || answer.transcript);
        // The next question text appears now; its voice starts right away.
        machine.submitted({
          finished: Boolean(data.finished),
          question: data.question || null,
          questionCount: data.question?.turn_no,
          maxQuestions: data.progress?.max,
          submittedAt: answer.answeredAt / 1000,
          pause: holdNextRef.current,
        });
        onFinished?.();
      } catch (error) {
        if (!mountedRef.current) return;
        // Saved on an earlier attempt whose reply was lost: resync and go on.
        if (error?.status === 409) {
          try {
            const data = await api(`/interviews/${inviteId}/start`, { method: "POST", body: { visit_id: visitId } });
            if (data.finished || (data.question && data.question.turn_id !== turnId)) {
              pendingAnswer.current = null;
              if (Array.isArray(data.history)) setHistory(data.history);
              machine.submitted({
                finished: Boolean(data.finished),
                question: data.question || null,
                questionCount: data.question?.turn_no,
                maxQuestions: data.progress?.max,
                pause: holdNextRef.current,
              });
              return;
            }
          } catch {
            /* fall through to the normal error */
          }
        }
        machine.submitFailed(friendlyError(error, t, "saveFailed"));
      } finally {
        submitLock.current = false;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [history.length, questionId, recognition.transcript, state.phase]);

  const completePrecheck = useCallback(async ({ baseline: base, baselineShot, cameraUnavailable: camOff }) => {
    setBusy(true);
    setServerError("");
    try {
      if (!audioConsentRef.current) {
        const consent = await api(`/interviews/${inviteId}/consent`, { method: "POST", body: { language } });
        if (typeof consent?.recording_notice === "string") setRecordingNotice(consent.recording_notice);
        audioConsentRef.current = true;
      }
      const form = new FormData();
      form.append("consent_version", proctorMeta.consent_version || "ai-interview-proctoring-v1");
      form.append("calibration", JSON.stringify(base || {}));
      form.append("camera_analysis_unavailable", camOff ? "true" : "false");
      if (baselineShot) form.append("baseline", baselineShot, "baseline.jpg");
      const result = await api(`/interviews/${inviteId}/precheck`, { method: "POST", form });
      setBaseline(base || {});
      setCameraUnavailable(Boolean(camOff));
      if (result.audio_mode) setAudioMode(result.audio_mode);
      await startSession(0);
    } catch (error) {
      setServerError(friendlyError(error, t, "precheckFailed"));
      setStage("precheck");
    } finally {
      setBusy(false);
    }
  }, [inviteId, language, proctorMeta.consent_version, startSession, t]);

  const acceptConsent = async () => {
    if (!consentChecked || busy) return;
    primeMedia();
    setBusy(true);
    setServerError("");
    try {
      const result = await api(`/interviews/${inviteId}/consent`, {
        method: "POST",
        body: { language },
      });
      if (result.audio_mode) setAudioMode(result.audio_mode);
      if (typeof result.recording_notice === "string") setRecordingNotice(result.recording_notice);
      audioConsentRef.current = true;
      startedRef.current = true;
      if (proctorLevel !== "off") setStage("precheck");
      else await startSession(0);
    } catch (error) {
      setServerError(friendlyError(error, t, "consentFailed"));
    } finally {
      setBusy(false);
    }
  };

  const skipReading = () => {
    primeMedia();
    voice.stop();
    machine.skipReading();
  };

  // "Tap to listen" / "Repeat question" (never while the mic is open).
  const listenAgain = () => {
    primeMedia();
    if (state.phase === PHASES.READY) {
      machine.replay();
    } else if (state.phase === PHASES.ASKING) {
      if (!voice.playNow(() => machine.finishReading())) machine.skipReading();
    }
  };

  const startNow = () => {
    primeMedia();
    machine.answerNow();
  };

  const done = () => {
    primeMedia();
    machine.submitNow();
  };

  const continueInterview = () => {
    primeMedia();
    setHoldNext(false);
    machine.startQuestion();
  };

  const togglePause = () => {
    primeMedia();
    if (state.phase === PHASES.IDLE && state.question && holdNext) {
      continueInterview();
      return;
    }
    setHoldNext((value) => !value);
  };

  const exit = () => {
    onExit?.();
  };

  // ------------------------------------------------------------ one attempt (IS-07)
  // Leaving a started interview ends it: the answers given so far are
  // submitted for review and it cannot be resumed.
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const leftRef = useRef(false);
  const attemptLive = () => stageRef.current === "interview" && phaseRef.current !== PHASES.FINISHED && !leftRef.current;

  const leaveInterview = async () => {
    setConfirmLeave(false);
    if (attemptLive()) {
      leftRef.current = true;
      try {
        await api(`/interviews/${inviteId}/leave`, { method: "POST", body: { visit_id: visitId } });
      } catch {
        // The server also ends an interview whose page has gone quiet.
      }
      onFinished?.();
    }
    exit();
  };

  // Closing or reloading the tab is leaving too.
  useEffect(() => {
    const onPageHide = () => {
      if (!attemptLive()) return;
      leftRef.current = true;
      sendExitBeacon(`/interviews/${inviteId}/leave`, { visit_id: visitId, authorization: getToken() || "" });
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      // Leaving inside the app (another page opened) ends the attempt as well.
      if (attemptLive()) {
        leftRef.current = true;
        api(`/interviews/${inviteId}/leave`, { method: "POST", body: { visit_id: visitId } }).catch(() => {});
      }
    };
  }, [inviteId, visitId]);

  // While the page is open, tell the server the candidate is still here, so a
  // long pause between questions is not taken for leaving.
  useEffect(() => {
    if (stage !== "interview") return undefined;
    const beat = () => {
      api(`/interviews/${inviteId}/heartbeat`, { method: "POST", body: { visit_id: visitId } }).catch(() => {});
    };
    const timer = setInterval(beat, 60_000);
    return () => clearInterval(timer);
  }, [stage, inviteId, visitId]);

  const questionNo = state.question?.turn_no || state.questionCount || 0;
  const maxNo = state.maxQuestions || maxQuestions;
  const isFirstQuestion = history.length === 0;
  const sectionKey = state.question?.section ? `section_${state.question.section}` : "";
  const sectionLabel = sectionKey && t.has(sectionKey) ? t(sectionKey) : "";
  const answering = state.phase === PHASES.LISTENING || state.phase === PHASES.CONFIRM;
  const voicePreparing = state.phase === PHASES.ASKING && voice.status === "loading";
  const canRepeat = voice.listenReady || (tts.supported && tts.hasVoiceFor(language));

  // One polite live region announces phase changes (not countdown ticks).
  const phaseLabel = useMemo(() => {
    switch (state.phase) {
      case PHASES.ASKING:
        if (voicePreparing) return isFirstQuestion ? t("preparingFirst") : t("preparingNext");
        return t("asking");
      case PHASES.READY:
        return t(state.readingMs ? "readIn" : "readyIn", {
          n: localDigits(Math.ceil((READY_MS + (state.readingMs || 0)) / 1000), t),
        });
      case PHASES.LISTENING:
        return t("recording");
      case PHASES.CONFIRM:
        return t("confirmHint");
      case PHASES.SUBMITTING:
        return t("sending");
      case PHASES.ERROR:
        return t("notSaved");
      case PHASES.FINISHED:
        return t("liveComplete");
      case PHASES.IDLE:
        return t("paused");
      default:
        return t("interviewFallback");
    }
  }, [state.phase, state.readingMs, voicePreparing, isFirstQuestion, t]);

  const micMessage = recorder.errorCode ? t(recorder.errorCode) : "";
  const voiceMessage = voice.notice && (state.phase === PHASES.ASKING || state.phase === PHASES.READY)
    ? t(voice.notice, { lang: languageLabel })
    : "";
  const captionNote = mobile
    ? t("captionsOffMobile")
    : !recognition.supported
      ? t("noCaptions")
      : recognition.fatalError ? t("captionsStopped") : "";
  const showOverlay = stage === "interview" && proctor.blocked && proctor.overlay
    && state.phase !== PHASES.FINISHED;

  return (
    <div className="vi-overlay" role="dialog" aria-modal="true" aria-labelledby="vi-title"
         lang={t.lang === "bn" ? "bn" : "en"}>
      <div className={"vi-shell" + (stage === "interview" ? " is-call" : "")}>
        <header className="vi-head">
          <div>
            <span className="eyebrow">{t("eyebrow")}</span>
            <h1 id="vi-title">{invite?.job_title || t("interviewFallback")}</h1>
            <p>
              {invite?.company_name || t("companyFallback")} · {languageLabel} ·{" "}
              <DeadlineText deadlineAt={invite?.deadline_at} t={t} className="vi-deadline" />
            </p>
          </div>
          {stage === "interview" && videoRecording.recording && (
            <span className="vi-rec-badge" role="status" title={t("videoRecordingHint")}>
              <span aria-hidden="true" /> {t("videoRecording")}
            </span>
          )}
          {stage === "interview" && state.phase === PHASES.IDLE && !confirmLeave && (
            <button type="button" className="btn ghost sm" onClick={() => setConfirmLeave(true)}>
              {t("pauseExit")}
            </button>
          )}
          {(stage === "done" || stage === "error" || stage === "consent" || stage === "precheck") && (
            <button type="button" className="btn ghost sm" onClick={exit}>
              {t("close")}
            </button>
          )}
        </header>

        {planPreparing && (stage === "consent" || stage === "precheck") && (
          <p className="vi-note vi-center-row" role="status">
            <span className="vi-spinner sm" aria-hidden="true" />
            {t("planPreparing")}
          </p>
        )}

        {stage === "precheck" && (
          <>
            {recordingNotice && <RecordingNotice text={recordingNotice} t={t} />}
            <InterviewPrecheck
              invite={invite}
              config={{ ...proctorMeta, proctoring_level: proctorLevel, rules }}
              proctor={proctor}
              camera={camera}
              videoRef={videoRef}
              analysis={analysis}
              busy={busy || planPreparing}
              t={t}
              onUserGesture={primeMedia}
              onComplete={completePrecheck}
              onCancel={exit}
            />
            {serverError && <p className="vi-error" role="alert">{serverError}</p>}
          </>
        )}

        {stage === "consent" && (
          <section className="vi-panel vi-consent" aria-labelledby="vi-consent-title">
            <h2 id="vi-consent-title">{t("consentTitle")}</h2>
            <ul>
              <li>{t("consentRecorded")}</li>
              <li>{t("consentProcessors")}</li>
              <li>{t("consentCaptions")}</li>
              <li>{t("consentAiOnly")}</li>
              <li>{t("consentPause")}</li>
              <li>{t("consentRetention", { days: localDigits(retentionDays, t) })}</li>
              {needsCamera && (
                <li>{t("consentVideo", { days: localDigits(Number(invite?.video_retention_days || 3), t) })}</li>
              )}
            </ul>
            <label className="vi-check">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(event) => setConsentChecked(event.target.checked)}
              />
              <span>{t("consentCheck")}</span>
            </label>
            {captionNote && <p className="vi-note">{captionNote}</p>}
            {serverError && (
              <p className="vi-error" role="alert">
                {serverError}
              </p>
            )}
            <div className="vi-actions">
              <button
                type="button"
                className="btn"
                disabled={!consentChecked || busy || planPreparing}
                onClick={acceptConsent}
              >
                {busy ? t("saving") : t("consentContinue")}
              </button>
              <button type="button" className="btn ghost" onClick={exit} disabled={busy}>
                {t("notNow")}
              </button>
            </div>
          </section>
        )}

        {stage === "loading" && (
          <section className="vi-panel vi-center" role="status">
            <div className="vi-spinner" aria-hidden="true" />
            <p>{t(planPreparing ? "planPreparing" : "preparingInterview")}</p>
          </section>
        )}

        {stage === "error" && (
          <section className="vi-panel vi-center" role="alert">
            <h2>{t("startFailedTitle")}</h2>
            <p>{serverError || t("checkConnection")}</p>
            <div className="vi-actions">
              <button type="button" className="btn" onClick={() => { primeMedia(); startSession(0); }}>
                {t("tryAgain")}
              </button>
              <button type="button" className="btn ghost" onClick={exit}>
                {t("close")}
              </button>
            </div>
          </section>
        )}

        {stage === "done" && (
          <section className="vi-panel vi-center">
            <div className="vi-done-mark" aria-hidden="true">
              ✓
            </div>
            <h2>{endedReason === "left" ? t("endedLeftTitle") : t("completeTitle")}</h2>
            <p>{endedReason === "left" ? t("endedLeftBody") : t("completeBody")}</p>
            <div className="vi-actions">
              <button type="button" className="btn" onClick={exit}>
                {t("backToWorkspace")}
              </button>
            </div>
            <CandidateInterviewFlags inviteId={inviteId} t={t} />
          </section>
        )}

        {stage === "interview" && (
          <div className="vc-call">
            <section className="vc-stage" aria-label={t("callLabel")}>
              <div className="vc-topbar">
                <span className={"vc-live" + (state.phase === PHASES.FINISHED ? " done" : "")}>
                  <i aria-hidden="true" />
                  {state.phase === PHASES.FINISHED ? t("liveComplete") : t("liveInProgress")}
                </span>
                <span className="vc-progress-chip">
                  {t("questionOf", {
                    n: localDigits(Math.min(questionNo, maxNo) || 1, t),
                    total: localDigits(maxNo, t),
                  })}
                </span>
                {sectionLabel && state.phase !== PHASES.FINISHED && (
                  <span className="vc-section-chip">
                    {state.question?.kind === "follow_up" ? `${sectionLabel} · ${t("followUp")}` : sectionLabel}
                  </span>
                )}
                <DeadlineText deadlineAt={invite?.deadline_at} t={t} chip />
              </div>

              <div className={"vc-ai-tile phase-" + state.phase}>
                <AiInterviewerAvatar
                  speaking={state.phase === PHASES.ASKING && !voicePreparing}
                  listening={answering}
                />
                <div className="vc-ai-name">
                  <strong>{t("aiInterviewer")}</strong>
                  <span role="status" aria-live="polite">{phaseLabel}</span>
                </div>
                {state.question && state.phase !== PHASES.FINISHED && (
                  <p className="vc-caption">
                    {state.question.text}
                  </p>
                )}
                {voicePreparing && (
                  <div className="vc-ready vc-preparing">
                    <div className="vi-spinner sm" aria-hidden="true" />
                    <span>{isFirstQuestion ? t("preparingFirst") : t("preparingNext")}</span>
                  </div>
                )}
                {state.phase === PHASES.ASKING && (voice.status === "needs_tap" || voice.status === "blocked") && (
                  <div className="vc-ready">
                    <button type="button" className="btn" onClick={listenAgain}>
                      {t("tapToListen")}
                    </button>
                  </div>
                )}
                {state.phase === PHASES.READY && (
                  <ReadyCountdown
                    endsAt={state.readyEndsAt}
                    held={state.readyPausedMs != null}
                    reading={Boolean(state.readingMs)}
                    t={t}
                    onStartNow={startNow}
                    onListen={canRepeat ? listenAgain : null}
                    listenLabel={state.ttsUnavailable ? t("tapToListen") : t("repeatQuestion")}
                  />
                )}
                {state.phase === PHASES.SUBMITTING && (
                  <div className="vc-ready">
                    <div className="vi-spinner sm" aria-hidden="true" />
                    <span>{t("sending")}</span>
                  </div>
                )}
                {state.phase === PHASES.IDLE && state.question && (
                  <div className="vc-ready">
                    <span>{state.notice === "answer_saved_paused" ? t("answerSavedPaused") : t("paused")}</span>
                    <button type="button" className="btn sm" onClick={continueInterview}>
                      {t("continueInterview")}
                    </button>
                  </div>
                )}
                {state.phase === PHASES.FINISHED && (
                  <div className="vc-finished">
                    <div className="vi-done-mark" aria-hidden="true">✓</div>
                    <h2>{t("finishedTitle")}</h2>
                    <p>{t("finishedBody")}</p>
                    <button type="button" className="btn" onClick={exit}>
                      {t("backToWorkspace")}
                    </button>
                  </div>
                )}
              </div>

              {needsCamera && (
                <SelfView
                  videoRef={videoRef}
                  stream={camera.stream}
                  live={camera.live}
                  floating={proctor.blocked}
                  metrics={analysis.metrics}
                  analysing={!analysis.unavailable && !cameraUnavailable}
                  loading={analysis.loading}
                  onRestore={() => camera.start()}
                  t={t}
                />
              )}

              {answering && (
                <div className={"vc-answer-bar" + (state.phase === PHASES.CONFIRM ? " is-confirm" : "")}
                     role="group" aria-label={t("yourAnswer")}>
                  <span className={"vi-mic " + (state.phase === PHASES.LISTENING ? "on" : "warn")} aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="9" y="2" width="6" height="12" rx="3" />
                      <path d="M5 10a7 7 0 0 0 14 0M12 19v3" />
                    </svg>
                  </span>
                  <div className="vc-answer-status">
                    <strong>
                      {state.phase === PHASES.CONFIRM
                        ? <ConfirmCountdown remaining={state.countdownRemaining} t={t} />
                        : recorder.active ? t("recording") : recorder.errorCode ? t("micProblem") : t("startingMic")}
                    </strong>
                    <LevelMeter levelRef={recorder.levelRef} active={recorder.active && state.phase === PHASES.LISTENING} />
                  </div>
                  <ElapsedClock startedAt={state.answerStartedAt} warn={state.capWarning} label={t("elapsed")} />
                  {state.phase === PHASES.LISTENING ? (
                    <button type="button" className="btn vc-done-btn" onClick={done}>
                      {t("done")}
                    </button>
                  ) : (
                    <span className="vc-confirm-actions">
                      <button type="button" className="btn ghost sm" onClick={machine.keepSpeaking}>
                        {t("keepSpeaking")}
                      </button>
                      <button type="button" className="btn sm" onClick={done}>
                        {t("sendNow")}
                      </button>
                    </span>
                  )}
                </div>
              )}

              <div className="vc-notices">
                <DeadlineGone deadlineAt={invite?.deadline_at} t={t} />
                {voiceMessage && <p className="vi-note" role="status">{voiceMessage}</p>}
                {micMessage && answering && (
                  <div className="vi-error" role="alert">
                    <span>{micMessage}</span>
                    <button type="button" className="btn ghost sm" onClick={() => recorder.start(questionId)}>
                      {t("tryMic")}
                    </button>
                  </div>
                )}
                {state.wakePrompt && (
                  <div className="vi-wake" role="status">
                    <strong>{t("stillThere")}</strong>
                    <span>{t("stillThereBody")}</span>
                    <button type="button" className="btn ghost sm" onClick={machine.stillHere}>
                      {t("imHere")}
                    </button>
                  </div>
                )}
                {state.capWarning && answering && (
                  <p className="vi-warning" role="status">{t("capWarning", { limit: localDigits(formatCap(answerCapMs(state.question)), t) })}</p>
                )}
                {state.phase === PHASES.ERROR && (
                  <div className="vi-error" role="alert">
                    <span>{state.error || t("saveFailed")}</span>
                    <button type="button" className="btn ghost sm" onClick={() => { primeMedia(); machine.retry(); }}>
                      {t("retrySaving")}
                    </button>
                  </div>
                )}
              </div>

              <nav className="vc-controls" aria-label={t("callControls")}>
                <button
                  type="button"
                  className={"vc-ctrl" + (holdNext ? " active" : "")}
                  onClick={togglePause}
                  disabled={state.phase === PHASES.FINISHED}
                  title={holdNext ? t("ctrlResumeTitle") : t("ctrlPauseTitle")}
                  aria-pressed={holdNext}
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                    {holdNext ? <path d="M8 5v14l11-7z" /> : <path d="M7 5h3v14H7zM14 5h3v14h-3z" />}
                  </svg>
                  <span>{holdNext ? t("ctrlResume") : t("ctrlPause")}</span>
                </button>
                <span className={"vc-ctrl" + (state.phase === PHASES.LISTENING ? " on" : "")} title={state.phase === PHASES.LISTENING ? t("micOn") : t("micOff")}>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10a7 7 0 0 0 14 0M12 19v3" />
                  </svg>
                  <span>{state.phase === PHASES.LISTENING ? t("micOn") : t("micOff")}</span>
                </span>
                <PrimaryControl
                  phase={state.phase}
                  t={t}
                  onSkip={skipReading}
                  onStartNow={startNow}
                  onDone={done}
                />
                <span className={"vc-ctrl" + (needsCamera && camera.live ? " on" : "")}>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <rect x="2" y="6" width="14" height="12" rx="2" />
                    <path d="M16 10l6-3v10l-6-3z" />
                  </svg>
                  <span>{needsCamera ? (camera.live ? t("cameraOn") : t("cameraOff")) : t("noCamera")}</span>
                </span>
                {confirmLeave ? (
                  <LeaveConfirm t={t} onLeave={leaveInterview} onStay={() => setConfirmLeave(false)} />
                ) : (
                  <button
                    type="button"
                    className="vc-ctrl end"
                    onClick={() => (state.phase === PHASES.FINISHED ? exit() : setConfirmLeave(true))}
                    title={t("leaveTitle")}
                  >
                    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
                      <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.996.996 0 0 1 0-1.41C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28a11.27 11.27 0 0 0-2.67-1.85.996.996 0 0 1-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z" />
                    </svg>
                    <span>{t("leave")}</span>
                  </button>
                )}
              </nav>
            </section>

            <aside className="vc-transcript" aria-label={t("transcriptTitle")}>
              <header>
                <h2>{t("transcriptTitle")}</h2>
                <span>{t("answeredOf", { n: localDigits(history.length, t), total: localDigits(maxNo, t) })}</span>
              </header>
              <ol className="vc-messages">
                {history.map((item) => (
                  <li key={`turn-${item.turn_no}`} className="vc-pair">
                    <TranscriptMessage who="ai" at={item.asked_at} text={item.question} t={t} />
                    <TranscriptMessage
                      who="me"
                      at={item.answered_at}
                      text={item.answer || t("noSpeech")}
                      t={t}
                    />
                  </li>
                ))}
                {state.question && state.phase !== PHASES.FINISHED && !history.some((item) => item.turn_no === state.question.turn_no) && (
                  <li className="vc-pair current">
                    <TranscriptMessage who="ai" at={state.question.asked_at} text={state.question.text} t={t} />
                    {(answering || state.phase === PHASES.SUBMITTING) && (
                      <TranscriptMessage
                        who="me"
                        live
                        text={recognition.transcript || (recorder.active ? t("listeningLive") : t("startingMic"))}
                        t={t}
                      />
                    )}
                  </li>
                )}
              </ol>
              <div ref={transcriptEndRef} />
              {captionNote && <p className="vi-note">{captionNote}</p>}
              {state.phase === PHASES.FINISHED && <CandidateInterviewFlags inviteId={inviteId} t={t} />}
              <footer className="vc-transcript-foot">
                {audioMode === "stored" ? t("footStored") : t("footTranscriptOnly")}{" "}
                {t("keptDays", { days: localDigits(retentionDays, t) })}
              </footer>
            </aside>
          </div>
        )}
      </div>

      {showOverlay && (
        <ProctorOverlay
          overlay={proctor.overlay}
          notice={proctor.notice}
          t={t}
          onFullscreen={() => proctor.enterFullscreen()}
          onCamera={() => camera.start()}
          onShare={() => proctor.startScreenShare()}
          onClaim={proctor.claimTab}
          shareError={proctor.shareError}
        />
      )}
    </div>
  );
}

function DeadlineText({ deadlineAt, t, chip = false, className = "" }) {
  const now = useNow(1000);
  const remaining = deadlineRemaining(deadlineAt, now);
  const text = remaining > 0 ? t("timeLeft", { time: formatRemainingT(remaining, t) }) : t("deadlinePassed");
  if (chip) return <span className={remaining > 0 ? "vc-chip" : "vc-chip bad"}>{text}</span>;
  return <span className={className + (remaining > 0 ? "" : " expired")}>{text}</span>;
}

function DeadlineGone({ deadlineAt, t }) {
  const now = useNow(5000);
  if (deadlineRemaining(deadlineAt, now) > 0) return null;
  return <p className="vi-error" role="alert">{t("deadlineGone")}</p>;
}

/** The server's exact recording notice (English server text), collapsed. */
function RecordingNotice({ text, t }) {
  return (
    <details className="vi-recording-notice">
      <summary>{t("recordingNoticeTitle")}</summary>
      <p lang="en">{text}</p>
    </details>
  );
}

/** "Get ready — recording starts in 3 s" with Start now; ticks on its own. */
function ReadyCountdown({ endsAt, held, reading, t, onStartNow, onListen, listenLabel }) {
  const now = useNow(200, !held);
  const seconds = Math.max(1, Math.ceil((Number(endsAt || now) - now) / 1000));
  return (
    <div className="vc-ready vc-ready-count">
      <strong className="vc-ready-number" aria-hidden="true">{held ? "‖" : localDigits(seconds, t)}</strong>
      <span className="vc-ready-label">
        {held ? t("readyHeld") : t(reading ? "readIn" : "readyIn", { n: localDigits(seconds, t) })}
      </span>
      <span className="vc-ready-actions">
        <button type="button" className="btn sm" onClick={onStartNow}>
          {t("startNow")}
        </button>
        {onListen && (
          <button type="button" className="btn ghost sm vc-ghost-light" onClick={onListen}>
            {listenLabel}
          </button>
        )}
      </span>
    </div>
  );
}

function ConfirmCountdown({ remaining, t }) {
  const seconds = Math.max(1, Math.ceil(Number(remaining || 0) / 1000));
  return <>{t("confirmSending", { n: localDigits(seconds, t) })}</>;
}

/** "3:00" for a cap in ms. */
function formatCap(ms) {
  const seconds = Math.round(Number(ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The answer timer re-renders only itself. */
function ElapsedClock({ startedAt, warn, label }) {
  const now = useNow(500, Boolean(startedAt));
  const elapsed = startedAt ? Math.max(0, now - startedAt) : 0;
  return (
    <span className={"vi-timer" + (warn ? " warn" : "")} aria-label={label} title={label}>
      {formatClock(elapsed)}
    </span>
  );
}

/**
 * Microphone level meter. Reads the recorder's level ref on animation frames
 * and writes transforms directly, so the interview page never re-renders for it.
 */
function LevelMeter({ levelRef, active }) {
  const barsRef = useRef([]);
  const shapes = useMemo(
    () => Array.from({ length: 16 }, (_, index) => 0.25 + Math.abs(Math.sin((index + 1) * 1.7)) * 0.75),
    [],
  );
  useEffect(() => {
    const bars = barsRef.current;
    if (!active) {
      bars.forEach((bar) => { if (bar) bar.style.transform = "scaleY(0.12)"; });
      return undefined;
    }
    let frame = 0;
    const draw = () => {
      const level = Number(levelRef?.current || 0);
      for (let i = 0; i < bars.length; i += 1) {
        const bar = bars[i];
        if (bar) bar.style.transform = `scaleY(${Math.max(0.12, Math.min(1, level * 9 * shapes[i]))})`;
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [active, levelRef, shapes]);
  return (
    <div className="vi-wave" aria-hidden="true">
      {shapes.map((_, index) => (
        <span key={index} ref={(node) => { barsRef.current[index] = node; }} style={{ transform: "scaleY(0.12)" }} />
      ))}
    </div>
  );
}

function PrimaryControl({ phase, t, onSkip, onStartNow, onDone }) {
  if (phase === PHASES.ASKING) {
    return (
      <button type="button" className="vc-ctrl primary" onClick={onSkip} title={t("skipReading")}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
          <path d="M5 5l9 7-9 7zM15 5h3v14h-3z" />
        </svg>
        <span>{t("skipReading")}</span>
      </button>
    );
  }
  const ready = phase === PHASES.READY;
  const enabled = ready || phase === PHASES.LISTENING || phase === PHASES.CONFIRM;
  const label = ready ? t("startNow") : phase === PHASES.CONFIRM ? t("sendNow") : t("done");
  return (
    <button
      type="button"
      className="vc-ctrl primary"
      onClick={ready ? onStartNow : onDone}
      disabled={!enabled}
      title={label}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
        {ready
          ? <path d="M8 5v14l11-7z" />
          : <path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" />}
      </svg>
      <span>{label}</span>
    </button>
  );
}

/** Random id for one page visit of the interview (IS-07). */
function newVisitId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().replace(/-/g, "");
  } catch {
    /* fall back below */
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Inline leave confirmation; focus moves into it and Escape closes it. */
function LeaveConfirm({ t, onLeave, onStay }) {
  const stayRef = useRef(null);
  useEffect(() => {
    const opener = document.activeElement;
    stayRef.current?.focus();
    return () => {
      if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus();
    };
  }, []);
  return (
    <span
      className="vc-leave-confirm"
      role="alertdialog"
      aria-label={t("leaveTitle")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onStay();
        }
      }}
    >
      <span>{t("leaveBody")}</span>
      <button type="button" className="btn sm danger" onClick={onLeave}>{t("leave")}</button>
      <button type="button" className="btn ghost sm" onClick={onStay} ref={stayRef}>{t("stay")}</button>
    </span>
  );
}

function ProctorOverlay({ overlay, notice, t, onFullscreen, onCamera, onShare, onClaim, shareError }) {
  const actionRef = useRef(null);
  useEffect(() => {
    actionRef.current?.focus();
  }, [overlay.reason]);
  const noticeKey = notice ? `notice_${notice}` : "";
  const body = noticeKey && t.has(noticeKey) ? t(noticeKey) : t("overlayBody");
  const shareMessage = shareError && t.has(shareError) ? t(shareError) : "";
  return (
    <div className="vi-proctor-overlay" role="alertdialog" aria-modal="true"
         aria-labelledby="vi-proctor-title" aria-describedby="vi-proctor-body">
      <div className="vi-proctor-card">
        <span className="vi-proctor-icon" aria-hidden="true">!</span>
        <h2 id="vi-proctor-title">{t(`overlay_${overlay.reason}`)}</h2>
        <p id="vi-proctor-body">{body}</p>
        <div className="vi-actions vi-center-row">
          {overlay.reason === "fullscreen_exit" && (
            <button type="button" className="btn" ref={actionRef} onClick={onFullscreen}>
              {t("returnFullscreen")}
            </button>
          )}
          {overlay.reason === "camera_lost" && (
            <button type="button" className="btn" ref={actionRef} onClick={onCamera}>
              {t("restoreCamera")}
            </button>
          )}
          {overlay.reason === "screen_share_stopped" && (
            <button type="button" className="btn" ref={actionRef} onClick={onShare}>
              {t("shareAgain")}
            </button>
          )}
          {overlay.reason === "second_tab" && (
            <button type="button" className="btn" ref={actionRef} onClick={onClaim}>
              {t("useThisTab")}
            </button>
          )}
        </div>
        {shareMessage && overlay.reason === "screen_share_stopped" && (
          <p className="vi-error" role="alert">{shareMessage}</p>
        )}
        <p className="cr-footnote">{t("overlayFoot")}</p>
      </div>
    </div>
  );
}

function clockTime(seconds, t) {
  if (!seconds) return "";
  try {
    return new Date(Number(seconds) * 1000).toLocaleTimeString(t?.lang === "bn" ? "bn-BD" : [], {
      hour: "numeric", minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function TranscriptMessage({ who, text, at, live = false, t }) {
  return (
    <div className={"vc-msg " + who + (live ? " live" : "")}>
      <span className="vc-msg-avatar" aria-hidden="true">{who === "ai" ? "AI" : t("you")}</span>
      <div>
        <div className="vc-msg-meta">
          <strong>{who === "ai" ? t("aiInterviewer") : t("you")}</strong>
          {live ? <em>{t("speakingLive")}</em> : <time>{clockTime(at, t)}</time>}
        </div>
        <p>{text}</p>
      </div>
    </div>
  );
}

/** An honest, animated AI presence (not a fake human face). */
function AiInterviewerAvatar({ speaking, listening }) {
  return (
    <div className={"vc-avatar" + (speaking ? " speaking" : "") + (listening ? " listening" : "")} aria-hidden="true">
      <span className="vc-ring r1" />
      <span className="vc-ring r2" />
      <span className="vc-ring r3" />
      <span className="vc-core">
        {/* A friendly robot face: clearly an AI. The mouth moves while it asks a question. */}
        <svg className="vc-face" viewBox="0 0 64 64" width="72" height="72" fill="none">
          <line x1="32" y1="6" x2="32" y2="13" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <circle className="vc-antenna" cx="32" cy="5" r="3" fill="currentColor" />
          <rect x="12" y="13" width="40" height="38" rx="12" fill="rgba(255,255,255,0.14)" stroke="currentColor" strokeWidth="2.4" />
          <rect x="8" y="27" width="4" height="10" rx="2" fill="currentColor" />
          <rect x="52" y="27" width="4" height="10" rx="2" fill="currentColor" />
          <g className="vc-eyes" fill="currentColor">
            <ellipse cx="24" cy="28" rx="3.6" ry="4.2" />
            <ellipse cx="40" cy="28" rx="3.6" ry="4.2" />
          </g>
          <rect className="vc-mouth" x="23" y="38" width="18" height="6" rx="3" fill="currentColor" />
        </svg>
      </span>
    </div>
  );
}

/**
 * Announce a value to screen readers only after it has been stable for a
 * moment and differs from the last announcement (the face check updates
 * about 2.5 times a second; it must not be read out every time).
 */
function useStableAnnouncement(value, delayMs = 1500) {
  const [announced, setAnnounced] = useState("");
  useEffect(() => {
    if (!value || value === announced) return undefined;
    const timer = setTimeout(() => setAnnounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, announced, delayMs]);
  return announced;
}

/**
 * Always-visible camera self-view for the whole interview. The same <video>
 * feeds on-device analysis (frames never leave the browser). It sits above the
 * proctoring overlays so the candidate can always see their own face.
 */
function SelfView({ videoRef, stream, live, floating = false, metrics, analysing, loading, onRestore, t }) {
  // Attach the stream directly so the face stays visible even when on-device
  // analysis is unavailable (model failed to load, slow device).
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      video.play().catch(() => {});
    }
  }, [videoRef, stream]);
  const faces = metrics?.face_count;
  let face = { cls: "", text: loading ? t("faceStarting") : t("faceOff") };
  if (analysing && metrics) {
    face = faces === 1
      ? { cls: "ok", text: t("faceVisible") }
      : faces > 1
        ? { cls: "bad", text: t("faceMany") }
        : { cls: "bad", text: t("faceNone") };
  }
  const lighting = metrics?.lighting;
  const spoken = live ? face.text : t("cameraIsOff");
  const announcement = useStableAnnouncement(spoken);
  return (
    <aside className={"vi-selfview" + (live ? "" : " is-off") + (floating ? " is-floating" : "")} aria-label={t("yourCamera")}>
      <video ref={videoRef} autoPlay muted playsInline className="vi-selfview-video" />
      {!live && (
        <div className="vi-selfview-off">
          <strong>{t("cameraIsOff")}</strong>
          <span className="vi-selfview-you">{t("you")}</span>
          <button type="button" className="btn sm" onClick={onRestore}>{t("turnCameraOn")}</button>
        </div>
      )}
      <div className="vi-selfview-status">
        <span className={live ? "ok" : "bad"}>{live ? `● ${t("camLive")}` : `● ${t("camOff")}`}</span>
        {live && <span className={face.cls}>{face.text}</span>}
        {live && analysing && lighting === "low" && <span className="warn">{t("tooDark")}</span>}
        {live && analysing && lighting === "bright" && <span className="warn">{t("tooBright")}</span>}
      </div>
      <span className="vi-sr-only" aria-live="polite">
        {announcement ? t("faceAnnounce", { status: announcement }) : ""}
      </span>
    </aside>
  );
}
