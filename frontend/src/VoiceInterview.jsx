import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.js";
import useBrowserRecognition from "./useBrowserRecognition.js";
import useCameraAnalysis from "./useCameraAnalysis.js";
import useCameraStream from "./useCameraStream.js";
import useInterviewMachine from "./useInterviewMachine.js";
import useProctor from "./useProctor.js";
import useRecorder from "./useRecorder.js";
import useSpeechSynthesis from "./useSpeechSynthesis.js";
import InterviewPrecheck from "./InterviewPrecheck.jsx";
import CandidateInterviewFlags from "./CandidateInterviewFlags.jsx";
import { mergeProctorRules } from "./proctorLogic.js";
import {
  CAP_WARNING_MS,
  HARD_CAP_MS,
  PHASES,
  deadlineRemaining,
  formatClock,
  formatRemaining,
} from "./interviewMachine.js";

const LANGUAGE_LABEL = { "bn-BD": "বাংলা", "en-US": "English" };
const ACTIVE_PHASES = [
  PHASES.ASKING,
  PHASES.READY,
  PHASES.LISTENING,
  PHASES.CONFIRM,
  PHASES.SUBMITTING,
];

function inviteIdOf(invite) {
  return String(invite?.invite_id ?? invite?.id ?? "");
}

export default function VoiceInterview({ invite, onExit, onFinished }) {
  const inviteId = inviteIdOf(invite);
  const language = invite?.language || "en-US";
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
  const [proctorLevel, setProctorLevel] = useState(initialLevel);
  const [proctorMeta, setProctorMeta] = useState({
    consent_version: "ai-interview-proctoring-v1",
    shot_retention_days: invite?.shot_retention_days || 30,
  });
  const [rules, setRules] = useState(() => mergeProctorRules());
  const [baseline, setBaseline] = useState(null);
  const [cameraUnavailable, setCameraUnavailable] = useState(false);
  const [questionShownAt, setQuestionShownAt] = useState(0);
  const camera = useCameraStream();
  const videoRef = useRef(null);
  const needsCamera = proctorLevel === "standard" || proctorLevel === "strict";
  const proctor = useProctor({
    inviteId,
    level: proctorLevel,
    enabled: stage === "interview",
    config: rules,
    currentTurn: 0,
    cameraStream: camera.stream,
    cameraLive: cameraUnavailable ? true : camera.live,
  });
  const machine = useInterviewMachine(proctor.blocked);
  const { state } = machine;
  const tts = useSpeechSynthesis();
  const recorder = useRecorder();
  const recognition = useBrowserRecognition({
    lang: language,
    active: state.phase === PHASES.LISTENING,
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

  const [consentChecked, setConsentChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState("");
  const [audioMode, setAudioMode] = useState(invite?.audio_mode || "transcript_only");
  const [now, setNow] = useState(() => Date.now());
  const [ttsNotice, setTtsNotice] = useState("");
  // Live call transcript (this candidate's own questions and answers).
  const [history, setHistory] = useState([]);
  // The next question starts by itself unless the candidate asked for a pause.
  const [holdNext, setHoldNext] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const transcriptEndRef = useRef(null);
  // The interviewer's AI voice for the current question.
  const audioRef = useRef(null);
  const audioUrlRef = useRef(null);
  const [needsTap, setNeedsTap] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const prefetchedFor = useRef("");

  const transcriptRef = useRef("");
  const startedRef = useRef(false);
  const submitLock = useRef(false);
  const audioConsentRef = useRef(!invite?.consent_required);
  const speakRef = useRef(tts.speak);
  const hasVoiceRef = useRef(tts.hasVoiceFor);
  speakRef.current = tts.speak;
  hasVoiceRef.current = tts.hasVoiceFor;

  const questionId = state.question?.turn_id || "";

  const startSession = useCallback(async () => {
    setStage("loading");
    setServerError("");
    try {
      const data = await api(`/interviews/${inviteId}/start`, { method: "POST" });
      if (data.proctor_precheck_required) {
        setStage("precheck");
        return;
      }
      if (data.calibration && Object.keys(data.calibration).length) {
        setBaseline(data.calibration);
      }
      if (data.finished) {
        setStage("done");
        return;
      }
      if (!data.question) {
        setServerError("The interview did not return a question. Please reload and try again.");
        setStage("error");
        return;
      }
      setHistory(Array.isArray(data.history) ? data.history : []);
      machine.loadQuestion(data.question, {
        questionCount: data.progress?.asked || data.question.turn_no,
        maxQuestions: data.progress?.max || maxQuestions,
      });
      setStage("interview");
    } catch (error) {
      if (error?.code === "consent_required") {
        setServerError("Please confirm the privacy notice before you begin.");
        setStage("consent");
        return;
      }
      setServerError(error?.message || "The interview could not start.");
      setStage("error");
    }
  }, [inviteId, machine, maxQuestions]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (initialLevel !== "off" && !finishedStatus) {
      setStage("precheck");
      return;
    }
    if (invite?.consent_required && !finishedStatus) setStage("consent");
    else startSession();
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

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const handler = (event) => {
      if (!ACTIVE_PHASES.includes(state.phase)) return undefined;
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [state.phase]);

  // Reset the live preview for each new question and clear the speech buffer.
  useEffect(() => {
    transcriptRef.current = "";
    recognition.reset();
    setTtsNotice("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId]);

  // The AI reads the question once, only in ASKING (microphone off), with a
  // real AI voice generated by the server; the browser voice is the fallback.
  // While a proctor overlay covers the UI the AI stays silent.
  useEffect(() => {
    if (proctor.blocked) return undefined;
    if (state.phase !== PHASES.ASKING || !state.question) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const text = state.question.text || "";
    const turnId = state.question.turn_id;
    setNeedsTap(false);
    setTtsNotice("");
    setVoiceLoading(true);
    // While this question is read and answered, voice the next one ahead of time.
    if (prefetchedFor.current !== turnId) {
      prefetchedFor.current = turnId;
      api(`/interviews/${inviteId}/speech/prefetch`, { method: "POST" }).catch(() => {});
    }

    const browserVoice = () => {
      if (cancelled) return;
      setVoiceLoading(false);
      if (!tts.supported || !hasVoiceRef.current(language)) {
        setTtsNotice(
          tts.supported
            ? `No ${LANGUAGE_LABEL[language] || language} voice is available on this device. The question is shown as text and listening works normally.`
            : "This browser cannot read questions aloud. The question is shown as text and listening works normally.",
        );
        machine.ttsUnavailable();
        return;
      }
      speakRef.current(text, language).then((result) => {
        if (cancelled) return;
        if (result.spoken) {
          machine.finishReading();
        } else if (result.reason === "no_voice" || result.reason === "unsupported") {
          setTtsNotice(
            `No ${LANGUAGE_LABEL[language] || language} voice is available on this device. The question is shown as text and listening works normally.`,
          );
          machine.ttsUnavailable();
        } else {
          // Never talk over the candidate: stay in ASKING; Skip reading is always there.
          setTtsNotice("Question audio could not play. Tap “Skip reading” to answer.");
        }
      });
    };

    (async () => {
      let blob = null;
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        blob = await api(`/interviews/${inviteId}/turns/${turnId}/speech`, {
          responseType: "blob",
          signal: controller.signal,
        });
      } catch {
        blob = null;
      } finally {
        clearTimeout(timer);
      }
      if (cancelled) return;
      setVoiceLoading(false);
      if (!blob || !blob.size) {
        browserVoice();
        return;
      }
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      const audio = new Audio(url);
      audio.volume = 1;
      audio.preload = "auto";
      audioRef.current = audio;
      audio.onended = () => {
        if (!cancelled) machine.finishReading();
      };
      audio.onerror = () => browserVoice();
      try {
        await audio.play();
      } catch (error) {
        if (cancelled) return;
        // Autoplay with sound was refused: one tap from the candidate plays it.
        if (error?.name === "NotAllowedError") setNeedsTap(true);
        else browserVoice();
      }
    })();

    return () => {
      cancelled = true;
      setVoiceLoading(false);
      controller.abort();
      const audio = audioRef.current;
      if (audio) {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
      }
      audioRef.current = null;
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase, questionId, language, tts.supported, proctor.blocked]);

  const playQuestionAudio = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = 1;
    audio.play().then(() => setNeedsTap(false)).catch(() => {
      setNeedsTap(false);
      setTtsNotice("Question audio could not play. Tap “Skip reading” to answer.");
    });
  };

  // Pause/resume TTS for the overlay without cancelling the utterance (only the
  // candidate's Skip button may cancel).
  useEffect(() => {
    if (proctor.blocked) tts.pause();
    else tts.resume();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proctor.blocked]);

  // Timestamp for the gaze reading-suppression window.
  useEffect(() => {
    if (state.phase === PHASES.ASKING && questionId) setQuestionShownAt(Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId, state.phase === PHASES.ASKING]);

  // Microphone and recorder are live only while the candidate is answering.
  useEffect(() => {
    if (state.phase === PHASES.LISTENING) recorder.start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  // Analyser level counts as detected speech (after the mic starts).
  useEffect(() => {
    if (state.phase !== PHASES.LISTENING) return;
    if (recorder.level > recorder.speechLevel) machine.markSpeech();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder.level, state.phase]);

  // Browser preview text is the fallback transcript.
  useEffect(() => {
    transcriptRef.current = recognition.transcript || "";
    if (recognition.transcript && state.phase === PHASES.LISTENING) machine.markSpeech();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recognition.transcript, state.phase]);

  // One place performs the network submission, after the recorder flushes.
  useEffect(() => {
    if (state.phase !== PHASES.SUBMITTING || submitLock.current) return;
    submitLock.current = true;
    let cancelled = false;
    (async () => {
      const blob = await recorder.stop();
      const started = Number(state.answerStartedAt || Date.now());
      const answeredAt = Date.now();
      const form = new FormData();
      form.append("turn_id", state.question?.turn_id || "");
      form.append("browser_transcript", transcriptRef.current || "");
      form.append("transcript_source", "browser");
      form.append("answer_started_at", String(started / 1000));
      form.append("answered_at", String(answeredAt / 1000));
      form.append("audio_ms", String(Math.max(0, Math.min(answeredAt - started, HARD_CAP_MS))));
      form.append("speech_detected", state.speechDetected ? "true" : "false");
      if (blob && blob.size > 0) form.append("audio", blob, "answer.webm");
      try {
        const data = await api(`/interviews/${inviteId}/answer`, { method: "POST", form });
        if (cancelled) return;
        const asked = state.question;
        setHistory((items) => [
          ...items.filter((item) => item.turn_no !== asked?.turn_no),
          {
            turn_no: asked?.turn_no,
            question: asked?.text || "",
            section: asked?.section || "",
            asked_at: asked?.asked_at,
            answered_at: answeredAt / 1000,
            answer: data.answer?.transcript || transcriptRef.current || "",
          },
        ]);
        onFinished?.();
        machine.submitted({
          finished: Boolean(data.finished),
          question: data.question || null,
          questionCount: data.question?.turn_no,
          maxQuestions: data.progress?.max,
          submittedAt: answeredAt / 1000,
        });
      } catch (error) {
        if (cancelled) return;
        machine.submitFailed(error?.message || "Could not save this answer.");
      } finally {
        submitLock.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  useEffect(() => {
    if (state.phase === PHASES.ERROR && state.error) setServerError("");
  }, [state.phase, state.error]);

  // Like a real call: after an answer is saved the interviewer moves on by
  // itself after a short beat, unless the candidate pressed Pause.
  useEffect(() => {
    if (stage !== "interview" || state.phase !== PHASES.IDLE || !state.question) return undefined;
    if (holdNext || proctor.blocked) return undefined;
    const timer = setTimeout(() => machine.startQuestion(), 1200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, state.phase, questionId, holdNext, proctor.blocked]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [history.length, questionId, recognition.transcript, state.phase]);

  const completePrecheck = useCallback(async ({ baseline: base, baselineShot, cameraUnavailable: camOff }) => {
    setBusy(true);
    setServerError("");
    try {
      if (!audioConsentRef.current) {
        await api(`/interviews/${inviteId}/consent`, { method: "POST", body: { language } });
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
      await startSession();
    } catch (error) {
      setServerError(error?.message || "The pre-check could not be saved.");
      setStage("precheck");
    } finally {
      setBusy(false);
    }
  }, [inviteId, language, proctorMeta.consent_version, startSession]);

  const acceptConsent = async () => {
    if (!consentChecked || busy) return;
    setBusy(true);
    setServerError("");
    try {
      const result = await api(`/interviews/${inviteId}/consent`, {
        method: "POST",
        body: { language },
      });
      if (result.audio_mode) setAudioMode(result.audio_mode);
      audioConsentRef.current = true;
      startedRef.current = true;
      if (proctorLevel !== "off") setStage("precheck");
      else await startSession();
    } catch (error) {
      setServerError(error?.message || "Could not save your consent.");
    } finally {
      setBusy(false);
    }
  };

  const skipReading = () => {
    audioRef.current?.pause();
    setNeedsTap(false);
    tts.cancel();
    machine.skipReading();
  };

  const exit = () => {
    onExit?.();
  };

  const remaining = deadlineRemaining(invite?.deadline_at, now);
  const elapsed = state.answerStartedAt ? Math.max(0, now - state.answerStartedAt) : 0;
  const warning = state.capWarning || elapsed >= CAP_WARNING_MS;
  const questionNo = state.question?.turn_no || state.questionCount || 0;
  const maxNo = state.maxQuestions || maxQuestions;

  const phaseLabel = useMemo(() => {
    switch (state.phase) {
      case PHASES.ASKING:
        return "Speaking…";
      case PHASES.READY:
        return "Your turn next";
      case PHASES.LISTENING:
        return "Listening — the AI is silent";
      case PHASES.CONFIRM:
        return "Submitting after silence";
      case PHASES.SUBMITTING:
        return "Saving your answer";
      case PHASES.ERROR:
        return "Answer not saved";
      case PHASES.FINISHED:
        return "Interview complete";
      case PHASES.IDLE:
        return state.question ? "Ready for the next question" : "Paused";
      default:
        return "Interview";
    }
  }, [state.phase, state.question]);

  return (
    <div className="vi-overlay" role="dialog" aria-modal="true" aria-labelledby="vi-title">
      <div className={"vi-shell" + (stage === "interview" ? " is-call" : "")}>
        <header className="vi-head">
          <div>
            <span className="eyebrow">Voice AI interview</span>
            <h1 id="vi-title">{invite?.job_title || "Interview"}</h1>
            <p>
              {invite?.company_name || "Company"} · {LANGUAGE_LABEL[language] || language} ·{" "}
              <span className={remaining > 0 ? "vi-deadline" : "vi-deadline expired"}>
                {remaining > 0 ? `${formatRemaining(remaining)} left` : "Deadline passed"}
              </span>
            </p>
          </div>
          {stage === "interview" && state.phase === PHASES.IDLE && (
            <button type="button" className="btn ghost sm" onClick={exit}>
              Pause &amp; exit
            </button>
          )}
          {(stage === "done" || stage === "error" || stage === "consent" || stage === "precheck") && (
            <button type="button" className="btn ghost sm" onClick={exit}>
              Close
            </button>
          )}
        </header>

        {stage === "precheck" && (
          <InterviewPrecheck
            invite={invite}
            config={{ ...proctorMeta, proctoring_level: proctorLevel, rules }}
            proctor={proctor}
            camera={camera}
            videoRef={videoRef}
            analysis={analysis}
            busy={busy}
            onComplete={completePrecheck}
            onCancel={exit}
          />
        )}

        {stage === "consent" && (
          <section className="vi-panel vi-consent" aria-labelledby="vi-consent-title">
            <h2 id="vi-consent-title">Before you begin</h2>
            <ul>
              <li>
                Your spoken answers are <strong>recorded</strong> and transcribed for{" "}
                <strong>human review</strong>. Audio is stored in private object storage and is
                never kept in the application database.
              </li>
              <li>
                In Chrome or Edge the live transcript preview may send audio to the browser
                vendor. In Safari or Firefox the preview is unavailable; recording and
                server-side transcription still work.
              </li>
              <li>
                The AI only asks questions. It never scores, judges or fails you. A person
                reviews the interview before any company sees it.
              </li>
              <li>
                You can pause between questions and resume until the deadline. A question
                that was interrupted is asked again.
              </li>
              <li>
                Recordings are kept for <strong>{retentionDays} days</strong> unless you ask
                for deletion.
              </li>
            </ul>
            <label className="vi-check">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(event) => setConsentChecked(event.target.checked)}
              />
              <span>
                I understand my answers are recorded and reviewed by a person, and I consent
                to this interview.
              </span>
            </label>
            {!recognition.supported && (
              <p className="vi-note" role="status">
                Live transcript preview is unavailable in this browser (Safari/Firefox).
                Recording and server-side transcription still work.
              </p>
            )}
            {serverError && (
              <p className="vi-error" role="alert">
                {serverError}
              </p>
            )}
            <div className="vi-actions">
              <button
                type="button"
                className="btn"
                disabled={!consentChecked || busy}
                onClick={acceptConsent}
              >
                {busy ? "Saving…" : "I consent and continue"}
              </button>
              <button type="button" className="btn ghost" onClick={exit} disabled={busy}>
                Not now
              </button>
            </div>
          </section>
        )}

        {stage === "loading" && (
          <section className="vi-panel vi-center" aria-live="polite">
            <div className="vi-spinner" aria-hidden="true" />
            <p>Preparing your interview…</p>
          </section>
        )}

        {stage === "error" && (
          <section className="vi-panel vi-center" role="alert">
            <h2>The interview could not start</h2>
            <p>{serverError || "Please check your connection and try again."}</p>
            <div className="vi-actions">
              <button type="button" className="btn" onClick={startSession}>
                Try again
              </button>
              <button type="button" className="btn ghost" onClick={exit}>
                Close
              </button>
            </div>
          </section>
        )}

        {stage === "done" && (
          <section className="vi-panel vi-center" aria-live="polite">
            <div className="vi-done-mark" aria-hidden="true">
              ✓
            </div>
            <h2>Interview complete</h2>
            <p>
              Your answers are saved and now wait for a human review. No score is produced by
              the AI. You can close this window.
            </p>
            <div className="vi-actions">
              <button type="button" className="btn" onClick={exit}>
                Back to my workspace
              </button>
            </div>
            <CandidateInterviewFlags inviteId={inviteId} />
          </section>
        )}

        {stage === "interview" && (
          <div className="vc-call">
            <section className="vc-stage" aria-label="Interview call">
              <div className="vc-topbar">
                <span className={"vc-live" + (state.phase === PHASES.FINISHED ? " done" : "")}>
                  <i aria-hidden="true" />
                  {state.phase === PHASES.FINISHED ? "Interview complete" : "Interview in progress"}
                </span>
                <span className="vc-progress-chip">
                  Question {Math.min(questionNo, maxNo) || 1} of {maxNo}
                </span>
                <span className={remaining > 0 ? "vc-chip" : "vc-chip bad"}>
                  {remaining > 0 ? `${formatRemaining(remaining)} left` : "Deadline passed"}
                </span>
              </div>

              <div className={"vc-ai-tile phase-" + state.phase}>
                <AiInterviewerAvatar
                  speaking={state.phase === PHASES.ASKING}
                  listening={state.phase === PHASES.LISTENING || state.phase === PHASES.CONFIRM}
                />
                <div className="vc-ai-name">
                  <strong>AI Interviewer</strong>
                  <span aria-live="polite">
                    {state.phase === PHASES.ASKING && voiceLoading ? "Preparing voice…" : phaseLabel}
                  </span>
                </div>
                {state.question && state.phase !== PHASES.FINISHED && (
                  <p className="vc-caption" aria-live="polite">
                    {state.question.section && SECTION_NAME[state.question.section] && (
                      <span className="vc-caption-tag">{SECTION_NAME[state.question.section]}</span>
                    )}
                    {state.question.text}
                  </p>
                )}
                {needsTap && state.phase === PHASES.ASKING && (
                  <div className="vc-ready" role="status">
                    <button type="button" className="btn" onClick={playQuestionAudio}>
                      🔊 Tap to hear the question
                    </button>
                  </div>
                )}
                {state.phase === PHASES.READY && (
                  <div className="vc-ready" role="status">
                    <span>Your turn in</span>
                    <strong>{Math.max(1, Math.ceil(((state.readyEndsAt || now) - now) / 1000))}</strong>
                    <button type="button" className="btn sm" onClick={machine.answerNow}>
                      Answer now
                    </button>
                  </div>
                )}
                {state.phase === PHASES.SUBMITTING && (
                  <div className="vc-ready" role="status">
                    <div className="vi-spinner" aria-hidden="true" />
                    <span>Saving your answer…</span>
                  </div>
                )}
                {state.phase === PHASES.IDLE && state.question && holdNext && (
                  <div className="vc-ready" role="status">
                    <span>Paused. The deadline still applies.</span>
                    <button type="button" className="btn sm" onClick={() => { setHoldNext(false); machine.startQuestion(); }}>
                      Continue interview
                    </button>
                  </div>
                )}
                {state.phase === PHASES.FINISHED && (
                  <div className="vc-finished" aria-live="polite">
                    <div className="vi-done-mark" aria-hidden="true">✓</div>
                    <h2>Thank you, that was the last question</h2>
                    <p>
                      Your answers are saved. A human reviewer checks the interview before the
                      company sees anything.
                    </p>
                    <button type="button" className="btn" onClick={exit}>
                      Back to my workspace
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
                />
              )}

              {(state.phase === PHASES.LISTENING || state.phase === PHASES.CONFIRM) && (
                <div className="vc-answer-bar" aria-label="Your answer">
                  <span className={"vi-mic " + (state.phase === PHASES.LISTENING ? "on" : "warn")} aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="9" y="2" width="6" height="12" rx="3" />
                      <path d="M5 10a7 7 0 0 0 14 0M12 19v3" />
                    </svg>
                  </span>
                  <div className="vi-wave" aria-hidden="true">
                    {Array.from({ length: 16 }).map((_, index) => {
                      const shape = 0.25 + Math.abs(Math.sin((index + 1) * 1.7)) * 0.75;
                      const value = Math.max(0.12, Math.min(1, recorder.level * 9 * shape));
                      return <span key={index} style={{ transform: `scaleY(${value})` }} />;
                    })}
                  </div>
                  <span className={"vi-timer" + (warning ? " warn" : "")}>{formatClock(elapsed)}</span>
                  {state.phase === PHASES.LISTENING ? (
                    <button type="button" className="btn sm" onClick={machine.submitNow}>
                      Done answering
                    </button>
                  ) : (
                    <button type="button" className="btn sm" onClick={machine.keepSpeaking}>
                      Keep speaking ({Math.ceil(state.countdownRemaining / 1000)}s)
                    </button>
                  )}
                </div>
              )}

              <div className="vc-notices">
                {remaining <= 0 && (
                  <p className="vi-error" role="alert">
                    The deadline has passed. Answers you already submitted are kept.
                  </p>
                )}
                {ttsNotice && <p className="vi-note" role="status">{ttsNotice}</p>}
                {recorder.error && (
                  <div className="vi-error" role="alert">
                    <span>{recorder.error}</span>
                    <button type="button" className="btn ghost sm" onClick={() => recorder.start()}>
                      Try microphone again
                    </button>
                  </div>
                )}
                {state.wakePrompt && (
                  <div className="vi-wake" role="status">
                    <strong>Still there?</strong>
                    <span>No speech detected yet. Take your time; nothing is submitted automatically.</span>
                    <button type="button" className="btn ghost sm" onClick={machine.stillHere}>
                      I&apos;m here
                    </button>
                  </div>
                )}
                {warning && elapsed < HARD_CAP_MS && (state.phase === PHASES.LISTENING || state.phase === PHASES.CONFIRM) && (
                  <p className="vi-warning" role="status">
                    Thirty seconds left. Your answer is submitted at three minutes.
                  </p>
                )}
                {state.phase === PHASES.ERROR && (
                  <div className="vi-error" role="alert">
                    <span>{state.error || "Your answer was not saved. Check your connection."}</span>
                    <button type="button" className="btn ghost sm" onClick={machine.retry}>
                      Retry saving
                    </button>
                  </div>
                )}
              </div>

              <nav className="vc-controls" aria-label="Call controls">
                <button
                  type="button"
                  className={"vc-ctrl" + (holdNext ? " active" : "")}
                  onClick={() => setHoldNext((value) => !value)}
                  disabled={state.phase === PHASES.FINISHED}
                  title={holdNext ? "Resume after this answer" : "Pause after this answer"}
                  aria-pressed={holdNext}
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                    {holdNext ? <path d="M8 5v14l11-7z" /> : <path d="M7 5h3v14H7zM14 5h3v14h-3z" />}
                  </svg>
                  <span>{holdNext ? "Resume" : "Pause"}</span>
                </button>
                <span className={"vc-ctrl" + (state.phase === PHASES.LISTENING ? " on" : "")} title="Microphone">
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10a7 7 0 0 0 14 0M12 19v3" />
                  </svg>
                  <span>{state.phase === PHASES.LISTENING ? "Mic on" : "Mic off"}</span>
                </span>
                {state.phase === PHASES.ASKING ? (
                  <button type="button" className="vc-ctrl primary" onClick={skipReading} title="Skip reading">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                      <path d="M5 5l9 7-9 7zM15 5h3v14h-3z" />
                    </svg>
                    <span>Skip reading</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="vc-ctrl primary"
                    onClick={state.phase === PHASES.READY ? machine.answerNow : machine.submitNow}
                    disabled={state.phase !== PHASES.LISTENING && state.phase !== PHASES.READY}
                    title={state.phase === PHASES.READY ? "Answer now" : "Done answering"}
                  >
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                      <path d="M3 10h2v4H3zM7 7h2v10H7zM11 4h2v16h-2zM15 7h2v10h-2zM19 10h2v4h-2z" />
                    </svg>
                    <span>{state.phase === PHASES.READY ? "Answer now" : "Done"}</span>
                  </button>
                )}
                <span className={"vc-ctrl" + (needsCamera && camera.live ? " on" : "")} title="Camera">
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <rect x="2" y="6" width="14" height="12" rx="2" />
                    <path d="M16 10l6-3v10l-6-3z" />
                  </svg>
                  <span>{needsCamera ? (camera.live ? "Camera on" : "Camera off") : "No camera"}</span>
                </span>
                {confirmLeave ? (
                  <span className="vc-leave-confirm" role="alertdialog" aria-label="Leave the interview?">
                    <span>Leave now? You can resume before the deadline.</span>
                    <button type="button" className="btn sm danger" onClick={exit}>Leave</button>
                    <button type="button" className="btn ghost sm" onClick={() => setConfirmLeave(false)}>Stay</button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="vc-ctrl end"
                    onClick={() => (state.phase === PHASES.FINISHED ? exit() : setConfirmLeave(true))}
                    title="Leave interview"
                  >
                    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
                      <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.996.996 0 0 1 0-1.41C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28a11.27 11.27 0 0 0-2.67-1.85.996.996 0 0 1-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z" />
                    </svg>
                    <span>Leave</span>
                  </button>
                )}
              </nav>
            </section>

            <aside className="vc-transcript" aria-label="Transcript">
              <header>
                <h2>Transcript</h2>
                <span>{history.length} of {maxNo} answered</span>
              </header>
              <ol className="vc-messages">
                {history.map((item) => (
                  <li key={`turn-${item.turn_no}`} className="vc-pair">
                    <TranscriptMessage who="ai" at={item.asked_at} text={item.question} />
                    <TranscriptMessage
                      who="me"
                      at={item.answered_at}
                      text={item.answer || "(No speech was captured for this answer.)"}
                    />
                  </li>
                ))}
                {state.question && state.phase !== PHASES.FINISHED && !history.some((item) => item.turn_no === state.question.turn_no) && (
                  <li className="vc-pair current">
                    <TranscriptMessage who="ai" at={state.question.asked_at} text={state.question.text} />
                    {(state.phase === PHASES.LISTENING || state.phase === PHASES.CONFIRM || state.phase === PHASES.SUBMITTING) && (
                      <TranscriptMessage
                        who="me"
                        live
                        text={recognition.transcript || (recorder.active ? "Listening…" : "Starting your microphone…")}
                      />
                    )}
                  </li>
                )}
              </ol>
              <div ref={transcriptEndRef} />
              {!recognition.supported && (
                <p className="vi-note">
                  Live captions are unavailable in this browser. Your answer is still recorded and
                  transcribed after you submit.
                </p>
              )}
              {state.phase === PHASES.FINISHED && <CandidateInterviewFlags inviteId={inviteId} />}
              <footer className="vc-transcript-foot">
                {audioMode === "stored"
                  ? "Audio is recorded and stored privately."
                  : "Transcript-only mode: audio is not stored."}{" "}
                Kept for {retentionDays} days.
              </footer>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

const SECTION_NAME = {
  intro: "Introduction",
  job: "About the role",
  cv: "Your experience",
  fundamental: "Fundamentals",
  critical: "Critical thinking",
  custom: "Company question",
};

function clockTime(seconds) {
  if (!seconds) return "";
  try {
    return new Date(Number(seconds) * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

function TranscriptMessage({ who, text, at, live = false }) {
  return (
    <div className={"vc-msg " + who + (live ? " live" : "")}>
      <span className="vc-msg-avatar" aria-hidden="true">{who === "ai" ? "AI" : "You"}</span>
      <div>
        <div className="vc-msg-meta">
          <strong>{who === "ai" ? "AI Interviewer" : "You"}</strong>
          {live ? <em>speaking…</em> : <time>{clockTime(at)}</time>}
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
        <svg viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M14 24h2M19 18v12M24 13v22M29 18v12M34 24h-2" />
        </svg>
      </span>
    </div>
  );
}

/**
 * Always-visible camera self-view for the whole interview. The same <video>
 * feeds on-device analysis (frames never leave the browser). It sits above the
 * proctoring overlays so the candidate can always see their own face.
 */
function SelfView({ videoRef, stream, live, floating = false, metrics, analysing, loading, onRestore }) {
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
  let face = { cls: "", text: loading ? "Starting face check…" : "Face check off" };
  if (analysing && metrics) {
    face = faces === 1
      ? { cls: "ok", text: "Face visible" }
      : faces > 1
        ? { cls: "bad", text: "More than one face" }
        : { cls: "bad", text: "Face not visible" };
  }
  const lighting = metrics?.lighting;
  return (
    <aside className={"vi-selfview" + (live ? "" : " is-off") + (floating ? " is-floating" : "")} aria-label="Your camera">
      <video ref={videoRef} autoPlay muted playsInline className="vi-selfview-video" />
      {!live && (
        <div className="vi-selfview-off">
          <strong>Camera is off</strong>
          <span className="vi-selfview-you">You</span>
          <button type="button" className="btn sm" onClick={onRestore}>Turn camera on</button>
        </div>
      )}
      <div className="vi-selfview-status" aria-live="polite">
        <span className={live ? "ok" : "bad"}>{live ? "● Live" : "● Off"}</span>
        {live && <span className={face.cls}>{face.text}</span>}
        {live && analysing && lighting === "low" && <span className="warn">Too dark</span>}
        {live && analysing && lighting === "bright" && <span className="warn">Too bright</span>}
      </div>
    </aside>
  );
}
