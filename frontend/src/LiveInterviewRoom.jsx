import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getToken } from "./api.js";
import { describeError } from "./errors.js";
import { formatMeetingTime } from "./interviewMedia.js";
import { DEFAULT_PROCTOR_RULES } from "./proctorLogic.js";
import useCameraAnalysis from "./useCameraAnalysis.js";
import useLiveTranscriber from "./useLiveTranscriber.js";
import {
  formatOffset,
  mergeTranscript,
  PROCTOR_TYPES,
  ROLES,
  roomSocketUrl,
  SPEECH_LANGUAGES,
  speechRecognitionAvailable,
} from "./liveInterview.js";
import LiveIntegrityBadge from "./LiveIntegrityBadge.jsx";
import {
  CameraIcon, CameraOffIcon, EndCallIcon, MicIcon, MicOffIcon,
  ScreenShareIcon, ShieldIcon, StopShareIcon, TranscriptIcon,
} from "./LiveRoomIcons.jsx";
import "./live-interview.css";

const API_BASE = import.meta.env?.VITE_API_BASE_URL || "";
const PING_MS = 25000;
const MAX_RECONNECTS = 6;

function errText(e, fallback) {
  try {
    return describeError(e) || e?.message || fallback;
  } catch {
    return e?.message || fallback;
  }
}

/**
 * Built-in 1-on-1 interview room: #/interview/room/:id
 *
 * Media is peer-to-peer WebRTC (never recorded, never sent to our server). The
 * server only relays signaling, stores finalized transcript lines (tagged with
 * the speaker's authenticated role) and stores advisory proctoring alerts that
 * are shown to the interviewer only.
 */
export default function LiveInterviewRoom({ interviewId }) {
  const [info, setInfo] = useState(null);
  const [phase, setPhase] = useState(getToken() ? "loading" : "signin");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [localStream, setLocalStream] = useState(null);
  const [camOn, setCamOn] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [peerPresent, setPeerPresent] = useState(false);
  const [peerMedia, setPeerMedia] = useState({ camera: true, microphone: true, screen: false });
  const [connState, setConnState] = useState("new");
  const [socketState, setSocketState] = useState("closed");
  const [transcript, setTranscript] = useState([]);
  const [myInterim, setMyInterim] = useState("");
  const [peerInterim, setPeerInterim] = useState("");
  const [speechLang, setSpeechLang] = useState("en-US");
  const [transcriptOn, setTranscriptOn] = useState(true);
  const [alerts, setAlerts] = useState([]);
  const [toast, setToast] = useState(null);
  const [drawerTab, setDrawerTab] = useState("transcript");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [summary, setSummary] = useState(null);
  const [calibration, setCalibration] = useState(null);

  const role = info?.role;
  const isInterviewer = role === ROLES.INTERVIEWER;
  const inCall = phase === "in_call";

  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const analysisVideoRef = useRef(null);
  const transcriptEndRef = useRef(null);
  const wsRef = useRef(null);
  const pcRef = useRef(null);
  const videoSenderRef = useRef(null);
  const localStreamRef = useRef(null);
  const screenTrackRef = useRef(null);
  const makingOfferRef = useRef(false);
  const ignoreOfferRef = useRef(false);
  const queueRef = useRef(Promise.resolve());
  const infoRef = useRef(null);
  const phaseRef = useRef(phase);
  const endedRef = useRef(false);
  const reconnectsRef = useRef(0);
  const pendingFinalsRef = useRef([]);
  const lastInterimSentRef = useRef(0);
  const suppressFocusUntilRef = useRef(0);
  const toastTimerRef = useRef(0);
  infoRef.current = info;
  phaseRef.current = phase;

  // ------------------------------------------------------------------ load
  const load = useCallback(async () => {
    try {
      const data = await api(`/live-interviews/${interviewId}`);
      setInfo(data);
      setSpeechLang(data.language || "en-US");
      setTranscript(mergeTranscript([], data.transcript));
      if (data.alerts) setAlerts([...data.alerts].reverse());
      if (data.status === "completed" || data.status === "cancelled") {
        setSummary(data.integrity || null);
        setPhase("closed");
      } else {
        setPhase(data.consent_required ? "consent" : "lobby");
      }
    } catch (e) {
      setError(e.status === 404 ? "This interview room does not exist or you are not a participant." : errText(e, "Could not open the interview room."));
      setPhase(e.status === 401 ? "signin" : "error");
    }
  }, [interviewId]);

  useEffect(() => {
    if (phase === "loading") load();
  }, [phase, load]);

  // ------------------------------------------------------------------ media
  const stopMedia = useCallback(() => {
    for (const track of localStreamRef.current?.getTracks() || []) track.stop();
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    localStreamRef.current = null;
    setLocalStream(null);
    setSharing(false);
  }, []);

  const startMedia = useCallback(async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot use a camera or microphone. Use a current Chrome, Edge or Firefox on a desktop computer.");
      return;
    }
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (e) {
      if (infoRef.current?.role === ROLES.CANDIDATE) {
        setError("Camera and microphone access are required for this interview. Allow both in your browser's site settings, then try again.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setError("Camera unavailable: you will join with audio only.");
      } catch {
        setError(errText(e, "Microphone access is required to join."));
        return;
      }
    }
    localStreamRef.current = stream;
    setLocalStream(stream);
    setCamOn(stream.getVideoTracks().length > 0);
    setMicOn(true);
  }, []);

  useEffect(() => {
    if (phase === "lobby" && !localStreamRef.current) startMedia();
  }, [phase, startMedia]);

  // Local preview shows the screen while sharing, otherwise the camera.
  useEffect(() => {
    const video = localVideoRef.current;
    if (!video) return;
    if (sharing && screenTrackRef.current) video.srcObject = new MediaStream([screenTrackRef.current]);
    else video.srcObject = localStream;
  }, [localStream, sharing, phase]);

  // ------------------------------------------------------------------ signaling
  const send = useCallback((event, data = {}) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ event, data }));
      return true;
    }
    return false;
  }, []);

  const sendMediaState = useCallback((next = {}) => {
    const stream = localStreamRef.current;
    send("media:state", {
      camera: next.camera ?? Boolean(stream?.getVideoTracks()[0]?.enabled),
      microphone: next.microphone ?? Boolean(stream?.getAudioTracks()[0]?.enabled),
      screen: next.screen ?? Boolean(screenTrackRef.current),
    });
  }, [send]);

  const closePeer = useCallback(() => {
    const pc = pcRef.current;
    pcRef.current = null;
    videoSenderRef.current = null;
    if (pc) {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.onnegotiationneeded = null;
      pc.onconnectionstatechange = null;
      try { pc.close(); } catch { /* ignore */ }
    }
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    setConnState("new");
  }, []);

  const createPeer = useCallback(() => {
    closePeer();
    const current = infoRef.current;
    const pc = new RTCPeerConnection({ iceServers: current?.ice_servers || [{ urls: "stun:stun.l.google.com:19302" }] });
    pcRef.current = pc;
    makingOfferRef.current = false;
    ignoreOfferRef.current = false;
    const stream = localStreamRef.current;
    const audio = stream?.getAudioTracks()[0];
    const video = screenTrackRef.current || stream?.getVideoTracks()[0];
    if (audio) pc.addTrack(audio, stream);
    if (video) videoSenderRef.current = pc.addTrack(video, stream);
    else videoSenderRef.current = pc.addTransceiver("video", { direction: "sendrecv" }).sender;
    pc.ontrack = ({ track, streams }) => {
      const remote = remoteVideoRef.current;
      if (!remote) return;
      const target = streams?.[0] || (remote.srcObject instanceof MediaStream ? remote.srcObject : new MediaStream());
      if (!streams?.[0] && !target.getTracks().includes(track)) target.addTrack(track);
      if (remote.srcObject !== target) remote.srcObject = target;
      remote.play?.().catch(() => {});
    };
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) send("signal", { candidate });
    };
    pc.onnegotiationneeded = async () => {
      try {
        makingOfferRef.current = true;
        await pc.setLocalDescription();
        send("signal", { description: pc.localDescription });
      } catch {
        /* a newer negotiation supersedes this one */
      } finally {
        makingOfferRef.current = false;
      }
    };
    pc.onconnectionstatechange = () => {
      setConnState(pc.connectionState);
      if (pc.connectionState === "failed") {
        try { pc.restartIce(); } catch { /* ignore */ }
      }
    };
    return pc;
  }, [closePeer, send]);

  // Perfect negotiation: the candidate is the "polite" peer.
  const onSignal = useCallback(async ({ description, candidate }) => {
    const pc = pcRef.current || createPeer();
    const polite = infoRef.current?.role === ROLES.CANDIDATE;
    try {
      if (description) {
        const collision = description.type === "offer"
          && (makingOfferRef.current || pc.signalingState !== "stable");
        ignoreOfferRef.current = !polite && collision;
        if (ignoreOfferRef.current) return;
        await pc.setRemoteDescription(description);
        if (description.type === "offer") {
          await pc.setLocalDescription();
          send("signal", { description: pc.localDescription });
        }
      } else if (candidate) {
        try {
          await pc.addIceCandidate(candidate);
        } catch (e) {
          if (!ignoreOfferRef.current) throw e;
        }
      }
    } catch {
      /* transient negotiation error; ICE restart / the next offer recovers */
    }
  }, [createPeer, send]);

  const showToast = useCallback((alert) => {
    setToast(alert);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 6000);
  }, []);

  const finishLocally = useCallback((integrity) => {
    endedRef.current = true;
    closePeer();
    try { wsRef.current?.close(); } catch { /* ignore */ }
    wsRef.current = null;
    stopMedia();
    if (integrity) setSummary(integrity);
    setPhase("ended");
  }, [closePeer, stopMedia]);

  const handleMessage = useCallback(async ({ event, data = {} }) => {
    switch (event) {
      case "room:joined":
        reconnectsRef.current = 0;
        setPhase("in_call");
        setPeerPresent(Boolean(data.peer_present));
        if (data.peer_present) createPeer();
        sendMediaState();
        for (const final of pendingFinalsRef.current.splice(0)) send("transcript:new_entry", final);
        break;
      case "peer:joined":
        setPeerPresent(true);
        setPeerInterim("");
        createPeer();
        sendMediaState();
        break;
      case "peer:left":
        setPeerPresent(false);
        setPeerInterim("");
        closePeer();
        break;
      case "signal":
        await onSignal(data);
        break;
      case "media:state":
        setPeerMedia(data);
        break;
      case "transcript:new_entry":
        setTranscript((current) => mergeTranscript(current, [data]));
        if (data.role !== infoRef.current?.role) setPeerInterim("");
        break;
      case "transcript:interim":
        setPeerInterim(data.text || "");
        break;
      case "proctor:alert":
        setAlerts((current) => [data, ...current]);
        showToast(data);
        break;
      case "room:ended":
        finishLocally(data.integrity || null);
        break;
      case "room:replaced":
        endedRef.current = true;
        closePeer();
        stopMedia();
        setPhase("replaced");
        break;
      default:
        break;
    }
  }, [closePeer, createPeer, finishLocally, onSignal, send, sendMediaState, showToast, stopMedia]);

  const connect = useCallback(async () => {
    setError("");
    setBusy(true);
    try {
      const { ticket } = await api(`/live-interviews/${interviewId}/ticket`, { method: "POST" });
      const ws = new WebSocket(roomSocketUrl(interviewId, ticket, { apiBase: API_BASE }));
      wsRef.current = ws;
      setSocketState("connecting");
      let ping = 0;
      ws.onopen = () => {
        setSocketState("open");
        ping = setInterval(() => send("ping"), PING_MS);
      };
      ws.onmessage = (message) => {
        let parsed;
        try { parsed = JSON.parse(message.data); } catch { return; }
        // Process strictly in order: WebRTC negotiation steps are async.
        queueRef.current = queueRef.current.then(() => handleMessage(parsed)).catch(() => {});
      };
      ws.onclose = (closeEvent) => {
        clearInterval(ping);
        if (wsRef.current === ws) wsRef.current = null;
        setSocketState("closed");
        if (endedRef.current || phaseRef.current === "left") return;
        if (closeEvent.code === 4403) {
          setPhase("loading"); // ticket refused: the room may have closed; reload its state
          return;
        }
        if (reconnectsRef.current < MAX_RECONNECTS) {
          reconnectsRef.current += 1;
          setTimeout(() => {
            if (!endedRef.current && phaseRef.current === "in_call") connect();
          }, 1500 * reconnectsRef.current);
        } else {
          setError("The connection to the interview room was lost. Check your network and rejoin.");
          setPhase("left");
        }
      };
    } catch (e) {
      if (e.code === "interview_closed") setPhase("loading");
      else setError(errText(e, "Could not join the interview room."));
    } finally {
      setBusy(false);
    }
  }, [handleMessage, interviewId, send]);

  const join = () => {
    endedRef.current = false;
    reconnectsRef.current = 0;
    connect();
  };

  // Close everything when the page goes away.
  useEffect(() => () => {
    endedRef.current = true;
    clearTimeout(toastTimerRef.current);
    try { wsRef.current?.close(); } catch { /* ignore */ }
    try { pcRef.current?.close(); } catch { /* ignore */ }
    for (const track of localStreamRef.current?.getTracks() || []) track.stop();
    screenTrackRef.current?.stop();
  }, []);

  // ------------------------------------------------------------------ controls
  const toggleCamera = () => {
    const track = localStreamRef.current?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setCamOn(track.enabled);
    sendMediaState({ camera: track.enabled });
  };

  const toggleMic = () => {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setMicOn(track.enabled);
    sendMediaState({ microphone: track.enabled });
  };

  const stopShare = useCallback(async () => {
    const screen = screenTrackRef.current;
    screenTrackRef.current = null;
    setSharing(false);
    const camera = localStreamRef.current?.getVideoTracks()[0] || null;
    try { await videoSenderRef.current?.replaceTrack(camera); } catch { /* ignore */ }
    screen?.stop();
    sendMediaState({ screen: false });
  }, [sendMediaState]);

  const shareScreen = async () => {
    if (sharing) {
      stopShare();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("Screen sharing is not supported in this browser.");
      return;
    }
    // The browser's picker takes focus; that is not a proctoring event.
    suppressFocusUntilRef.current = Date.now() + 15000;
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const track = display.getVideoTracks()[0];
      if (!track) return;
      track.onended = () => stopShare();
      screenTrackRef.current = track;
      // Same sender, new track: no renegotiation, the call never drops.
      await videoSenderRef.current?.replaceTrack(track);
      setSharing(true);
      sendMediaState({ screen: true });
    } catch (e) {
      if (e?.name !== "NotAllowedError") setError(errText(e, "Screen sharing could not start."));
    } finally {
      suppressFocusUntilRef.current = Date.now() + 2000;
    }
  };

  const endInterview = async () => {
    if (!window.confirm("End the interview for both participants? The transcript and proctoring log will be saved.")) return;
    setBusy(true);
    try {
      if (!send("room:end")) {
        const result = await api(`/live-interviews/${interviewId}/end`, { method: "POST" });
        finishLocally(result.integrity || null);
      }
    } catch (e) {
      setError(errText(e, "Could not end the interview."));
    } finally {
      setBusy(false);
    }
  };

  const togglePanel = (tab) => {
    if (drawerOpen && drawerTab === tab) setDrawerOpen(false);
    else {
      setDrawerTab(tab);
      setDrawerOpen(true);
    }
  };

  const leave = () => {
    setPhase("left");
    closePeer();
    try { wsRef.current?.close(); } catch { /* ignore */ }
    wsRef.current = null;
  };

  const giveConsent = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/live-interviews/${interviewId}/consent`, { method: "POST", body: { accept: true } });
      setPhase("lobby");
    } catch (e) {
      setError(errText(e, "Could not save your consent."));
    } finally {
      setBusy(false);
    }
  };

  // ------------------------------------------------------------------ transcript
  const onFinal = useCallback((text) => {
    const payload = { text, language: speechLang };
    if (!send("transcript:new_entry", payload)) pendingFinalsRef.current.push(payload);
    setMyInterim("");
  }, [send, speechLang]);

  const onInterim = useCallback((text) => {
    setMyInterim(text);
    const now = Date.now();
    if (!text || now - lastInterimSentRef.current > 400) {
      lastInterimSentRef.current = now;
      send("transcript:interim", { text });
    }
  }, [send]);

  const speechStatus = useLiveTranscriber({
    enabled: inCall && micOn && transcriptOn,
    language: speechLang,
    onFinal,
    onInterim,
  });

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [transcript, myInterim, peerInterim]);

  // ------------------------------------------------------------------ proctoring (candidate only)
  const sendAlert = useCallback((type, durationMs = 0, detail = {}) => {
    if (!PROCTOR_TYPES.includes(type)) return;
    send("proctor:alert", { type, duration_ms: durationMs || 0, detail: detail || {} });
  }, [send]);

  useEffect(() => {
    if (!inCall || role !== ROLES.CANDIDATE) return undefined;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") sendAlert("tab_hidden");
    };
    const onBlur = () => {
      if (Date.now() > suppressFocusUntilRef.current && document.visibilityState === "visible") sendAlert("window_blur");
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    const camera = localStreamRef.current?.getVideoTracks()[0];
    const onEnded = () => sendAlert("camera_lost");
    camera?.addEventListener("ended", onEnded);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      camera?.removeEventListener("ended", onEnded);
    };
  }, [inCall, role, sendAlert]);

  const analysisStream = useMemo(() => {
    const camera = localStream?.getVideoTracks()[0];
    return camera ? new MediaStream([camera]) : null;
  }, [localStream]);

  const analysis = useCameraAnalysis({
    videoRef: analysisVideoRef,
    stream: role === ROLES.CANDIDATE ? analysisStream : null,
    enabled: inCall && role === ROLES.CANDIDATE && camOn && Boolean(analysisStream),
    config: DEFAULT_PROCTOR_RULES,
    calibration,
    questionShownAt: null,
    turnNo: 0,
    onFlag: ({ type, duration_ms: durationMs, detail }) => sendAlert(type, durationMs, detail),
    onUnavailable: () => sendAlert("camera_analysis_unavailable"),
  });
  const { sampleBaseline } = analysis;

  // A short neutral-pose baseline once the call starts, so "looking away" is
  // measured relative to how this candidate normally sits.
  useEffect(() => {
    if (!inCall || role !== ROLES.CANDIDATE || calibration) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      sampleBaseline(3000).then((baseline) => {
        if (!cancelled && baseline) setCalibration(baseline);
      });
    }, 4000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [inCall, role, calibration, sampleBaseline]);

  // ------------------------------------------------------------------ render
  const startedAt = Number(info?.started_at) || Number(transcript[0]?.created_at) || 0;
  const counterpartLabel = isInterviewer ? "Candidate" : "Interviewer";

  if (phase === "signin") {
    return (
      <RoomShell>
        <div className="li-card">
          <h1>Sign in to join</h1>
          <p>Sign in with the account that was invited to this interview, then open the link again.</p>
          <a className="btn" href="#/" onClick={() => sessionStorage.setItem("sb_after_login", `#/interview/room/${interviewId}`)}>Go to sign in</a>
        </div>
      </RoomShell>
    );
  }
  if (phase === "loading") {
    return <RoomShell><p className="li-status" role="status">Opening the interview room…</p></RoomShell>;
  }
  if (phase === "error") {
    return (
      <RoomShell>
        <div className="li-card">
          <h1>Interview room unavailable</h1>
          <p className="li-error" role="alert">{error}</p>
          <a className="btn ghost" href="#/">Back to TalentForge</a>
        </div>
      </RoomShell>
    );
  }

  const header = (
    <div className="li-head">
      <div>
        <span className="eyebrow">{isInterviewer ? "Live interview · you are the interviewer" : "Live interview"}</span>
        <h1>{info?.job_title || "Interview"}</h1>
        <p>
          {info?.company_name}
          {info?.counterpart_name ? ` · ${counterpartLabel}: ${info.counterpart_name}` : ""}
          {info?.scheduled_at ? ` · ${formatMeetingTime(info.scheduled_at)}` : ""}
        </p>
      </div>
    </div>
  );

  if (phase === "consent") {
    return (
      <RoomShell>
        <div className="li-card li-consent">
          {header}
          <h2>Before you join</h2>
          <ul>
            <li>Your camera and microphone connect directly to the interviewer&apos;s browser. The video is not recorded or stored.</li>
            <li>What both of you say is converted to text by your browser&apos;s speech recognition and saved as an interview transcript the company can review. In Chrome and Edge the browser vendor processes the audio to produce the text.</li>
            <li>During the call your browser checks, on your device only, whether a face is visible, whether more than one face is visible, whether you look away for a long time, and whether you leave this tab. These observations are shown to the interviewer and saved with a timestamp.</li>
            <li>They are advisory notes for a human. They never score, fail or reject you, and nothing about emotions, personality or appearance is analysed.</li>
            <li>The transcript and observations are kept for {info?.retention_days || 90} days at most, are included in your data export and are deleted with your account.</li>
          </ul>
          {error && <p className="li-error" role="alert">{error}</p>}
          <div className="li-actions">
            <a className="btn ghost" href="#/">Not now</a>
            <button type="button" className="btn" onClick={giveConsent} disabled={busy}>
              {busy ? "Saving…" : "I understand, continue"}
            </button>
          </div>
        </div>
      </RoomShell>
    );
  }

  if (phase === "closed" || phase === "ended") {
    return (
      <RoomShell>
        <div className="li-card">
          {header}
          <h2>{info?.status === "cancelled" ? "This interview was cancelled" : "The interview has ended"}</h2>
          {isInterviewer ? (
            <>
              <p>The transcript and the proctoring log are saved in the candidate&apos;s application report.</p>
              {summary?.label && <LiveIntegrityBadge summary={summary} />}
            </>
          ) : (
            <p>Thank you for attending. The company will contact you about the next step.</p>
          )}
          <a className="btn" href="#/">Back to TalentForge</a>
        </div>
      </RoomShell>
    );
  }

  if (phase === "replaced" || phase === "left") {
    return (
      <RoomShell>
        <div className="li-card">
          {header}
          <h2>{phase === "replaced" ? "You joined from another tab or device" : "You left the interview"}</h2>
          {error && <p className="li-error" role="alert">{error}</p>}
          <div className="li-actions">
            <a className="btn ghost" href="#/">Back to TalentForge</a>
            <button type="button" className="btn" onClick={() => { setError(""); setPhase("loading"); }}>
              Rejoin
            </button>
          </div>
        </div>
      </RoomShell>
    );
  }

  const lobby = phase === "lobby";
  const statusText = !peerPresent
    ? `Waiting for the ${counterpartLabel.toLowerCase()} to join…`
    : connState === "connected" ? "Connected"
      : connState === "failed" ? "Connection failed. Your networks may block peer-to-peer video; try another network."
        : "Connecting video…";

  return (
    <RoomShell wide>
      {header}
      {error && <p className="li-error" role="alert">{error}</p>}
      <div className={"li-layout" + (drawerOpen && !lobby ? " with-drawer" : "")}>
        <div className="li-stage">
          {!lobby && (
            <div className="li-remote">
              <video ref={remoteVideoRef} autoPlay playsInline />
              {(!peerPresent || connState !== "connected") && <div className="li-remote-overlay">{statusText}</div>}
              {peerPresent && connState === "connected" && (
                <div className="li-peer-badges">
                  {!peerMedia.microphone && <span className="muted"><MicOffIcon /> Muted</span>}
                  {!peerMedia.camera && !peerMedia.screen && <span><CameraOffIcon /> Camera off</span>}
                  {peerMedia.screen && <span><ScreenShareIcon /> Presenting</span>}
                </div>
              )}
            </div>
          )}
          <div className={lobby ? "li-preview" : "li-self"}>
            <video ref={localVideoRef} autoPlay playsInline muted className={sharing ? "" : "mirrored"} />
            {!camOn && <div className="li-self-off">Camera off</div>}
            <span className="li-self-label">{sharing ? "Your screen" : "You"}</span>
          </div>
          {role === ROLES.CANDIDATE && <video ref={analysisVideoRef} className="li-hidden" muted playsInline aria-hidden="true" />}

          {lobby ? (
            <div className="li-lobby">
              <p>Check your camera and microphone, then join. {info?.note ? `Note from the company: ${info.note}` : ""}</p>
              {!speechRecognitionAvailable() && (
                <p className="cr-footnote">Live transcription needs Chrome or Edge. In this browser the call works, but no transcript is produced.</p>
              )}
              <div className="li-actions">
                {!localStream && <button type="button" className="btn ghost" onClick={startMedia}>Allow camera and microphone</button>}
                <button type="button" className="btn" onClick={join} disabled={busy || !localStream}>
                  {busy ? "Joining…" : "Join interview"}
                </button>
              </div>
            </div>
          ) : (
            <div className="li-callbar" role="toolbar" aria-label="Call controls">
              <div className="li-callbar-side">
                <CallClock running={inCall} />
                <span className="li-net" data-state={socketState}>
                  <i aria-hidden="true" />{socketState === "open" ? "Online" : "Reconnecting…"}
                </span>
              </div>
              <div className="li-callbar-main">
                <CallButton label={micOn ? "Mute microphone" : "Unmute microphone"} caption={micOn ? "Mute" : "Unmute"}
                            tone={micOn ? "" : "off"} pressed={!micOn} onClick={toggleMic}>
                  {micOn ? <MicIcon /> : <MicOffIcon />}
                </CallButton>
                <CallButton label={camOn ? "Turn camera off" : "Turn camera on"} caption={camOn ? "Camera" : "Camera off"}
                            tone={camOn ? "" : "off"} pressed={!camOn} onClick={toggleCamera}
                            disabled={!localStream?.getVideoTracks().length}>
                  {camOn ? <CameraIcon /> : <CameraOffIcon />}
                </CallButton>
                <CallButton label={sharing ? "Stop presenting" : "Present your screen"} caption={sharing ? "Stop" : "Present"}
                            tone={sharing ? "active" : ""} pressed={sharing} onClick={shareScreen}>
                  {sharing ? <StopShareIcon /> : <ScreenShareIcon />}
                </CallButton>
                {isInterviewer ? (
                  <CallButton label="End interview for everyone" caption="End" tone="end" onClick={endInterview} disabled={busy}>
                    <EndCallIcon />
                  </CallButton>
                ) : (
                  <CallButton label="Leave the interview" caption="Leave" tone="end" onClick={leave}>
                    <EndCallIcon />
                  </CallButton>
                )}
              </div>
              <div className="li-callbar-side end">
                <CallButton label={drawerOpen && drawerTab === "transcript" ? "Hide transcript" : "Show transcript"}
                            caption="Transcript" small tone={drawerOpen && drawerTab === "transcript" ? "selected" : ""}
                            pressed={drawerOpen && drawerTab === "transcript"}
                            onClick={() => togglePanel("transcript")}>
                  <TranscriptIcon />
                </CallButton>
                {isInterviewer && (
                  <CallButton label={drawerOpen && drawerTab === "alerts" ? "Hide proctoring alerts" : "Show proctoring alerts"}
                              caption="Alerts" small badge={alerts.length}
                              tone={drawerOpen && drawerTab === "alerts" ? "selected" : ""}
                              pressed={drawerOpen && drawerTab === "alerts"}
                              onClick={() => togglePanel("alerts")}>
                    <ShieldIcon />
                  </CallButton>
                )}
              </div>
            </div>
          )}
        </div>

        {!lobby && drawerOpen && (
          <aside className="li-drawer" aria-label="Interview panel">
            <div className="li-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={drawerTab === "transcript"} onClick={() => setDrawerTab("transcript")}>
                Live transcript
              </button>
              {isInterviewer && (
                <button type="button" role="tab" aria-selected={drawerTab === "alerts"} onClick={() => setDrawerTab("alerts")}>
                  Proctoring alerts {alerts.length > 0 && <span className="li-count">{alerts.length}</span>}
                </button>
              )}
            </div>
            {drawerTab === "transcript" || !isInterviewer ? (
              <div className="li-transcript-panel">
                <div className="li-transcript-tools">
                  <label>
                    I speak
                    <select value={speechLang} onChange={(e) => setSpeechLang(e.target.value)}>
                      {SPEECH_LANGUAGES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </label>
                  <label className="li-check">
                    <input type="checkbox" checked={transcriptOn} onChange={(e) => setTranscriptOn(e.target.checked)} />
                    Transcribe me
                  </label>
                  <SpeechStatus status={speechStatus} micOn={micOn} transcriptOn={transcriptOn} />
                </div>
                <ol className="li-transcript" aria-live="polite">
                  {transcript.map((entry) => (
                    <TranscriptLine key={entry.id} entry={entry} startedAt={startedAt} mine={entry.role === role} />
                  ))}
                  {peerInterim && <li className="li-line interim"><span className="li-who">{counterpartLabel}</span><p>{peerInterim}…</p></li>}
                  {myInterim && <li className="li-line interim mine"><span className="li-who">You</span><p>{myInterim}…</p></li>}
                  {!transcript.length && !peerInterim && !myInterim && (
                    <li className="li-empty">The conversation appears here as you speak. Interviewer lines are tagged as questions, candidate lines as answers.</li>
                  )}
                  <li ref={transcriptEndRef} aria-hidden="true" />
                </ol>
              </div>
            ) : (
              <div className="li-alerts-panel">
                <p className="cr-footnote">
                  Advisory, on-device observations of the candidate. Lighting, notes, a second monitor or
                  accessibility tools can cause them. They never score or reject the candidate.
                </p>
                <ol className="li-alerts">
                  {alerts.map((alert) => (
                    <li key={alert.id} data-severity={alert.severity}>
                      <strong>{alert.message}</strong>
                      <small>{startedAt ? formatOffset(alert.created_at - startedAt) : new Date(alert.created_at * 1000).toLocaleTimeString()} · {alert.severity}</small>
                    </li>
                  ))}
                  {!alerts.length && <li className="li-empty">No alerts so far.</li>}
                </ol>
              </div>
            )}
          </aside>
        )}
      </div>
      {isInterviewer && toast && (
        <div className="li-toast" role="status" data-severity={toast.severity}>
          <strong>{toast.message}</strong>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss alert">✕</button>
        </div>
      )}
    </RoomShell>
  );
}

function RoomShell({ children, wide = false }) {
  return (
    <main className={"li-room" + (wide ? " wide" : "")}>
      <div className="li-brand"><a href="#/">TalentForge</a></div>
      {children}
    </main>
  );
}

function CallButton({ label, caption, tone = "", pressed, onClick, disabled, small = false, badge = 0, children }) {
  return (
    <div className={"li-cb" + (small ? " small" : "")}>
      <button type="button" className={"li-cb-btn " + tone} onClick={onClick} disabled={disabled}
              aria-label={label} title={label} aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}>
        {children}
        {badge > 0 && <span className="li-cb-badge" aria-label={`${badge} alerts`}>{badge > 99 ? "99+" : badge}</span>}
      </button>
      <span className="li-cb-caption" aria-hidden="true">{caption}</span>
    </div>
  );
}

function CallClock({ running }) {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return <time className="li-clock" aria-label="Time in call">{formatOffset((now - start) / 1000)}</time>;
}

function SpeechStatus({ status, micOn, transcriptOn }) {
  let text = "";
  if (!transcriptOn) text = "Transcription paused";
  else if (!micOn) text = "Muted: not transcribing";
  else if (status === "listening") text = "Listening";
  else if (status === "unsupported") text = "Transcription needs Chrome or Edge";
  else if (status === "blocked") text = "Speech recognition was blocked by the browser";
  else if (status === "error") text = "Speech recognition stopped";
  else text = "Starting…";
  return <span className="li-speech" data-status={status}>{text}</span>;
}

function TranscriptLine({ entry, startedAt, mine }) {
  const offset = startedAt ? formatOffset(Number(entry.created_at) - startedAt) : "";
  const interviewer = entry.role === ROLES.INTERVIEWER;
  return (
    <li className={"li-line" + (mine ? " mine" : "") + (interviewer ? " question" : " answer")}>
      <span className="li-who">
        {interviewer ? "Interviewer · Q" : "Candidate · A"}
        {offset && <time>{offset}</time>}
      </span>
      <p lang={entry.language === "bn-BD" ? "bn" : "en"}>{entry.text}</p>
    </li>
  );
}
