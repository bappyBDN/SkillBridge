import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getToken } from "./api.js";
import { BRAND, BrandMark } from "./brand.jsx";
import { describeError } from "./errors.js";
import { formatMeetingTime } from "./interviewMedia.js";
import { DEFAULT_PROCTOR_RULES } from "./proctorLogic.js";
import useCameraAnalysis from "./useCameraAnalysis.js";
import { isMobileBrowser } from "./interviewMedia.js";
import useLiveTranscriber from "./useLiveTranscriber.js";
import useSpeechSegments, { segmentsSupported } from "./useSpeechSegments.js";
import {
  eventTime,
  formatDuration,
  formatOffset,
  mergeAlerts,
  mergeTranscript,
  newEventId,
  openAwayEpisode,
  PROCTOR_TYPES,
  RETURN_FOR,
  RETURN_TYPES,
  ROLES,
  roomSocketUrl,
  SPEECH_LANGUAGES,
  speechRecognitionAvailable,
} from "./liveInterview.js";
import LiveIntegrityBadge from "./LiveIntegrityBadge.jsx";
import {
  AlertIcon, CameraIcon, CameraOffIcon, CheckIcon, EndCallIcon, LeaveIcon, MicIcon, MicOffIcon,
  RefreshIcon, ReturnIcon, ScreenShareIcon, ShieldIcon, StopShareIcon, TranscriptIcon,
} from "./LiveRoomIcons.jsx";
import "./live-interview.css";

const API_BASE = import.meta.env?.VITE_API_BASE_URL || "";
const PING_MS = 25000;
const MAX_RECONNECTS = 6;
// A blur followed by "hidden" within this window is one tab switch, dated at the blur.
const BLUR_SETTLE_MS = 300;
const MAX_UPLOAD_ATTEMPTS = 8;
// On phones the browser recognizer fights the recorder for the microphone (as in the Voice AI interview).
const MOBILE = typeof navigator !== "undefined"
  && isMobileBrowser(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);

function errText(e, fallback) {
  try {
    return describeError(e) || e?.message || fallback;
  } catch {
    return e?.message || fallback;
  }
}

function initials(name, fallback = "?") {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return fallback;
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/**
 * Built-in 1-on-1 interview room: #/interview/room/:id
 *
 * Media is peer-to-peer WebRTC (never recorded, never sent to our server). The
 * server only relays signaling, stores finalized transcript lines (tagged with
 * the speaker's authenticated role) and stores advisory proctoring alerts that
 * are shown to the interviewer only.
 *
 * Timing: every transcript line and alert carries ``ago_ms`` (how long ago it
 * happened, measured on this browser's clock), so the server dates it when it
 * happened even if it was queued during a reconnect. Lines and alerts carry a
 * browser-made id and are re-sent until acknowledged; the server stores each
 * once.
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
  // Room setting owned by the interviewer; the candidate only follows it (IS-16).
  const [transcriptOn, setTranscriptOn] = useState(true);
  const [transcriptBusy, setTranscriptBusy] = useState(false);
  const [transcriptError, setTranscriptError] = useState("");
  const [alerts, setAlerts] = useState([]);
  const [toast, setToast] = useState(null);
  const [drawerTab, setDrawerTab] = useState("transcript");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [summary, setSummary] = useState(null);
  const [calibration, setCalibration] = useState(null);
  const [startedAt, setStartedAt] = useState(null);
  const [unsent, setUnsent] = useState(0);

  const role = info?.role;
  const isInterviewer = role === ROLES.INTERVIEWER;
  const inCall = phase === "in_call";
  // Same speech pipeline as the Voice AI interview: record clips, Groq Whisper on the server.
  const serverStt = info?.transcription === "server" && segmentsSupported();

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
  // id -> { payload, at } until the server acknowledges it.
  const pendingFinalsRef = useRef(new Map());
  const pendingAlertsRef = useRef(new Map());
  // Speech clips waiting for (or retrying) upload: id -> clip.
  const uploadsRef = useRef(new Map());
  // retryUploads is defined further down; handleMessage reaches it through this ref.
  const retryUploadsRef = useRef(() => {});
  // Browser captions heard since the last clip: Whisper's fallback text.
  const browserTextRef = useRef("");
  const myInterimRef = useRef("");
  const lastInterimSentRef = useRef(0);
  const suppressFocusUntilRef = useRef(0);
  const toastTimerRef = useRef(0);
  // server clock - browser clock, in ms (from room:joined).
  const clockOffsetRef = useRef(0);
  const awayRef = useRef(null);
  infoRef.current = info;
  phaseRef.current = phase;

  const serverNow = useCallback(() => (Date.now() + clockOffsetRef.current) / 1000, []);

  // ------------------------------------------------------------------ load
  const load = useCallback(async () => {
    try {
      const data = await api(`/live-interviews/${interviewId}`);
      setInfo(data);
      setSpeechLang(data.language || "en-US");
      setStartedAt(Number(data.started_at) || null);
      setTranscript(mergeTranscript([], data.transcript));
      setTranscriptOn(data.transcription_enabled !== false);
      if (data.alerts) setAlerts(mergeAlerts([], data.alerts));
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

  const countUnsent = useCallback(() => {
    setUnsent(pendingFinalsRef.current.size + uploadsRef.current.size);
  }, []);

  /** (Re)send everything not yet acknowledged, each with its current age. */
  const flushPending = useCallback(() => {
    const now = Date.now();
    for (const [id, item] of pendingFinalsRef.current) {
      if (!send("transcript:new_entry", { ...item.payload, id, ago_ms: now - item.at })) break;
    }
    for (const [id, item] of pendingAlertsRef.current) {
      if (!send("proctor:alert", { ...item.payload, id, ago_ms: now - item.at })) break;
    }
  }, [send]);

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
    toastTimerRef.current = setTimeout(() => setToast(null), 7000);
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
        if (Number(data.server_time)) clockOffsetRef.current = Number(data.server_time) * 1000 - Date.now();
        if (Number(data.started_at)) setStartedAt(Number(data.started_at));
        setPhase("in_call");
        if (typeof data.transcription_enabled === "boolean") setTranscriptOn(data.transcription_enabled);
        setPeerPresent(Boolean(data.peer_present));
        if (data.peer_present) createPeer();
        sendMediaState();
        flushPending();
        retryUploadsRef.current();
        // Catch up on lines/alerts stored while this socket was down.
        api(`/live-interviews/${interviewId}`).then((fresh) => {
          setTranscript((current) => mergeTranscript(current, fresh.transcript));
          if (fresh.alerts) setAlerts((current) => mergeAlerts(current, fresh.alerts));
          if (Number(fresh.started_at)) setStartedAt(Number(fresh.started_at));
        }).catch(() => {});
        break;
      case "peer:joined":
        if (Number(data.started_at)) setStartedAt(Number(data.started_at));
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
        if (pendingFinalsRef.current.delete(data.id)) countUnsent();
        setTranscript((current) => mergeTranscript(current, [data]));
        if (data.role !== infoRef.current?.role) setPeerInterim("");
        break;
      case "transcript:interim":
        setPeerInterim(data.text || "");
        break;
      case "transcript:control":
        setTranscriptOn(Boolean(data.enabled));
        if (!data.enabled) { setPeerInterim(""); setMyInterim(""); }
        break;
      case "proctor:ack":
        pendingAlertsRef.current.delete(data.id);
        break;
      case "proctor:alert":
        setAlerts((current) => mergeAlerts(current, [data]));
        showToast(data);
        break;
      case "proctor:update":
        setAlerts((current) => mergeAlerts(current, [data]));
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
  }, [closePeer, countUnsent, createPeer, finishLocally, flushPending, interviewId, onSignal, sendMediaState, showToast, stopMedia]);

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
  /** Upload one speech clip; retried with back-off until stored or clearly refused. */
  const uploadClip = useCallback(async (id) => {
    const clip = uploadsRef.current.get(id);
    if (!clip || clip.inFlight) return;
    clip.inFlight = true;
    const form = new FormData();
    form.append("id", id);
    form.append("language", clip.language);
    form.append("ago_ms", String(Math.max(0, Date.now() - clip.at)));
    form.append("duration_ms", String(clip.durationMs));
    form.append("browser_text", clip.browserText || "");
    form.append("audio", clip.blob, `speech.${clip.extension}`);
    try {
      const result = await api(`/live-interviews/${interviewId}/speech`, { method: "POST", form });
      uploadsRef.current.delete(id);
      if (result?.entry) setTranscript((current) => mergeTranscript(current, [result.entry]));
    } catch (e) {
      clip.inFlight = false;
      clip.attempts += 1;
      const status = Number(e?.status) || 0;
      const refused = status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (refused || clip.attempts >= MAX_UPLOAD_ATTEMPTS) {
        uploadsRef.current.delete(id);
      } else {
        clearTimeout(clip.timer);
        clip.timer = setTimeout(() => uploadClip(id), Math.min(30000, 1000 * 2 ** clip.attempts));
      }
    } finally {
      countUnsent();
    }
  }, [countUnsent, interviewId]);

  const retryUploads = useCallback(() => {
    for (const [id, clip] of uploadsRef.current) {
      clearTimeout(clip.timer);
      uploadClip(id);
    }
  }, [uploadClip]);
  retryUploadsRef.current = retryUploads;

  const onClip = useCallback((recorded) => {
    const id = newEventId();
    const browserText = `${browserTextRef.current} ${myInterimRef.current}`.replace(/\s+/g, " ").trim();
    browserTextRef.current = "";
    uploadsRef.current.set(id, {
      ...recorded,
      at: recorded.startedAt || Date.now(),
      language: speechLang,
      browserText,
      attempts: 0,
      inFlight: false,
      timer: 0,
    });
    countUnsent();
    uploadClip(id);
  }, [countUnsent, speechLang, uploadClip]);

  const onFinal = useCallback((text, meta = {}) => {
    if (serverStt) {
      // Whisper produces the stored line; the caption is kept as its fallback.
      browserTextRef.current = `${browserTextRef.current} ${text}`.trim();
      setMyInterim("");
      return;
    }
    const id = newEventId();
    const at = Number(meta.startedAt) || Date.now();
    const payload = { text, language: speechLang };
    pendingFinalsRef.current.set(id, { payload, at });
    send("transcript:new_entry", { ...payload, id, ago_ms: Date.now() - at });
    countUnsent();
    setMyInterim("");
  }, [countUnsent, send, serverStt, speechLang]);

  const onInterim = useCallback((text) => {
    myInterimRef.current = text;
    setMyInterim(text);
    const now = Date.now();
    if (!text || now - lastInterimSentRef.current > 400) {
      lastInterimSentRef.current = now;
      send("transcript:interim", { text });
    }
  }, [send]);

  /** Interviewer only: turn the transcript on or off for both participants. */
  const changeTranscription = async (enabled) => {
    if (!isInterviewer) return;
    setTranscriptOn(enabled);
    setTranscriptBusy(true);
    setTranscriptError("");
    try {
      await api(`/live-interviews/${interviewId}/transcription`, { method: "POST", body: { enabled } });
    } catch (e) {
      setTranscriptOn(!enabled);
      setTranscriptError(errText(e, "Could not change transcription. Try again."));
    } finally {
      setTranscriptBusy(false);
    }
  };

  const transcribing = inCall && micOn && transcriptOn;
  // Browser recognition: the transcript itself in "browser" mode, live captions in "server" mode.
  const speech = useLiveTranscriber({
    enabled: transcribing && !(serverStt && MOBILE),
    language: speechLang,
    onFinal,
    onInterim,
  });
  const micTrack = localStream?.getAudioTracks()[0] || null;
  const clips = useSpeechSegments({ track: micTrack, enabled: serverStt && transcribing, onClip });
  const speechStatus = serverStt ? clips.status : speech.status;
  const restartSpeech = useCallback(() => {
    speech.restart();
    clips.restart();
    retryUploads();
  }, [clips, retryUploads, speech]);

  // Drop pending retries when the room is left for good.
  useEffect(() => () => {
    for (const clip of uploadsRef.current.values()) clearTimeout(clip.timer);
  }, []);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [transcript, myInterim, peerInterim, drawerTab, drawerOpen]);

  // ------------------------------------------------------------------ proctoring (candidate only)
  /**
   * Queue one observation and send it. ``at`` is when it happened (browser
   * clock); the server dates it from the age sent along with it.
   */
  const sendAlert = useCallback((type, { durationMs = 0, detail = {}, at = Date.now(), id = newEventId(), startId } = {}) => {
    if (!PROCTOR_TYPES.includes(type)) return id;
    const payload = { type, duration_ms: durationMs || 0, detail: detail || {} };
    if (startId) payload.start_id = startId;
    pendingAlertsRef.current.set(id, { payload, at });
    send("proctor:alert", { ...payload, id, ago_ms: Date.now() - at });
    return id;
  }, [send]);

  // Leaving and returning to the interview tab/window, as one timed episode.
  useEffect(() => {
    if (!inCall || role !== ROLES.CANDIDATE) return undefined;
    let blurAt = 0;
    let blurTimer = 0;

    const startAway = (type, at) => {
      if (awayRef.current) return;
      const id = newEventId();
      awayRef.current = { id, type, at };
      sendAlert(type, { id, at, detail: { source: type === "tab_hidden" ? "visibility" : "focus" } });
    };
    const endAway = () => {
      const episode = awayRef.current;
      if (!episode) return;
      awayRef.current = null;
      const now = Date.now();
      sendAlert(RETURN_FOR[episode.type], { at: now, durationMs: now - episode.at, startId: episode.id });
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        clearTimeout(blurTimer);
        const now = Date.now();
        startAway("tab_hidden", blurAt && now - blurAt < 1500 ? blurAt : now);
      } else if (awayRef.current?.type === "tab_hidden" || document.hasFocus()) {
        endAway();
      }
    };
    const onBlur = () => {
      if (Date.now() < suppressFocusUntilRef.current) return;
      blurAt = Date.now();
      clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (document.visibilityState === "visible" && !document.hasFocus()) startAway("window_blur", blurAt);
      }, BLUR_SETTLE_MS);
    };
    const onFocus = () => {
      clearTimeout(blurTimer);
      blurAt = 0;
      if (document.visibilityState === "visible") endAway();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    const camera = localStreamRef.current?.getVideoTracks()[0];
    const onEnded = () => sendAlert("camera_lost");
    camera?.addEventListener("ended", onEnded);
    return () => {
      clearTimeout(blurTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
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
    // Fired when the condition has lasted duration_ms; the server dates it at its start.
    onFlag: ({ type, duration_ms: durationMs, detail }) => sendAlert(type, { durationMs, detail }),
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

  const micLevel = useAudioLevel(localStream, phase === "lobby" && micOn);
  const awayEpisode = isInterviewer && peerPresent ? openAwayEpisode(alerts) : null;
  const alertCount = alerts.filter((a) => !RETURN_TYPES.includes(a.type)).length;

  // ------------------------------------------------------------------ render
  const timeBase = startedAt || Number(transcript[0]?.created_at) || 0;
  const counterpartLabel = isInterviewer ? "Candidate" : "Interviewer";
  const counterpartName = info?.counterpart_name || counterpartLabel;

  if (phase === "signin") {
    return (
      <RoomShell>
        <div className="li-card li-card-narrow">
          <h1>Sign in to join</h1>
          <p className="li-muted">Sign in with the account that was invited to this interview, then open the link again.</p>
          <div className="li-actions">
            <a className="li-btn primary" href="#/" onClick={() => sessionStorage.setItem("sb_after_login", `#/interview/room/${interviewId}`)}>Go to sign in</a>
          </div>
        </div>
      </RoomShell>
    );
  }
  if (phase === "loading") {
    return (
      <RoomShell>
        <div className="li-status" role="status"><span className="li-spinner" aria-hidden="true" />Opening the interview room…</div>
      </RoomShell>
    );
  }
  if (phase === "error") {
    return (
      <RoomShell>
        <div className="li-card li-card-narrow">
          <h1>Interview room unavailable</h1>
          <p className="li-error" role="alert"><AlertIcon />{error}</p>
          <div className="li-actions">
            <a className="li-btn" href="#/">Back to {BRAND.name}</a>
          </div>
        </div>
      </RoomShell>
    );
  }

  const meta = (
    <dl className="li-meta">
      {info?.company_name && <div><dt>Company</dt><dd>{info.company_name}</dd></div>}
      {info?.counterpart_name && <div><dt>{counterpartLabel}</dt><dd>{info.counterpart_name}</dd></div>}
      {info?.scheduled_at && <div><dt>Scheduled</dt><dd>{formatMeetingTime(info.scheduled_at)}</dd></div>}
    </dl>
  );

  if (phase === "consent") {
    return (
      <RoomShell info={info}>
        <div className="li-card li-consent">
          <div className="li-card-head">
            <span className="li-eyebrow">Live interview · before you join</span>
            <h1>{info?.job_title || "Interview"}</h1>
            {meta}
          </div>
          <ul className="li-consent-list">
            <li><CameraIcon /><span>Your camera and microphone connect directly to the interviewer&apos;s browser. The video is not recorded or stored.</span></li>
            <li><TranscriptIcon /><span>What both of you say is saved as an interview transcript the company can review. {info?.transcription === "server"
              ? "Your browser records each phrase you speak and sends it to our server, which has it converted to text by a speech-recognition service (Groq Whisper). The audio is deleted right after; only the text is kept. Your browser's speech recognition also shows live captions, and in Chrome and Edge the browser vendor processes that audio."
              : "Your browser's speech recognition converts speech to text; in Chrome and Edge the browser vendor processes the audio to produce the text."}</span></li>
            <li><ShieldIcon /><span>During the call your browser checks, on your device only, whether a face is visible, whether more than one face is visible, whether you look away for a long time, and when you leave and return to this tab. These observations are shown to the interviewer and saved with a timestamp.</span></li>
            <li><CheckIcon size={22} /><span>They are advisory notes for a human. They never score, fail or reject you, and nothing about emotions, personality or appearance is analysed.</span></li>
            <li><RefreshIcon size={22} /><span>The transcript and observations are kept for {info?.retention_days || 90} days at most, are included in your data export and are deleted with your account.</span></li>
          </ul>
          {error && <p className="li-error" role="alert"><AlertIcon />{error}</p>}
          <div className="li-actions">
            <a className="li-btn" href="#/">Not now</a>
            <button type="button" className="li-btn primary" onClick={giveConsent} disabled={busy}>
              {busy ? "Saving…" : "I understand, continue"}
            </button>
          </div>
        </div>
      </RoomShell>
    );
  }

  if (phase === "closed" || phase === "ended") {
    const cancelled = info?.status === "cancelled";
    return (
      <RoomShell info={info}>
        <div className="li-card li-card-narrow li-done">
          <span className={"li-done-icon" + (cancelled ? " muted" : "")} aria-hidden="true">{cancelled ? <AlertIcon size={26} /> : <CheckIcon size={26} />}</span>
          <h1>{cancelled ? "This interview was cancelled" : "The interview has ended"}</h1>
          <p className="li-muted">{info?.job_title}{info?.company_name ? ` · ${info.company_name}` : ""}</p>
          {isInterviewer ? (
            <>
              <p>The transcript and the proctoring log are saved in the candidate&apos;s application report.</p>
              {summary?.label && <LiveIntegrityBadge summary={summary} />}
            </>
          ) : (
            <p>Thank you for attending. The company will contact you about the next step.</p>
          )}
          <div className="li-actions center">
            <a className="li-btn primary" href="#/">Back to {BRAND.name}</a>
          </div>
        </div>
      </RoomShell>
    );
  }

  if (phase === "replaced" || phase === "left") {
    return (
      <RoomShell info={info}>
        <div className="li-card li-card-narrow li-done">
          <span className="li-done-icon muted" aria-hidden="true"><LeaveIcon size={26} /></span>
          <h1>{phase === "replaced" ? "You joined from another tab or device" : "You left the interview"}</h1>
          <p className="li-muted">{info?.job_title}{info?.company_name ? ` · ${info.company_name}` : ""}</p>
          {error && <p className="li-error" role="alert"><AlertIcon />{error}</p>}
          <div className="li-actions center">
            <a className="li-btn" href="#/">Back to {BRAND.name}</a>
            <button type="button" className="li-btn primary" onClick={() => { setError(""); setPhase("loading"); }}>
              Rejoin
            </button>
          </div>
        </div>
      </RoomShell>
    );
  }

  // ------------------------------------------------------------------ lobby
  if (phase === "lobby") {
    const hasCamera = Boolean(localStream?.getVideoTracks().length);
    const hasMic = Boolean(localStream?.getAudioTracks().length);
    return (
      <RoomShell info={info}>
        <div className="li-lobby">
          <div className="li-lobby-preview">
            <div className="li-preview">
              <video ref={localVideoRef} autoPlay playsInline muted className="mirrored" />
              {(!camOn || !hasCamera) && (
                <div className="li-tile-off">
                  <span className="li-avatar lg">{initials(isInterviewer ? "Interviewer" : "You", "Y")}</span>
                  <span>{localStream ? "Camera is off" : "Waiting for camera access…"}</span>
                </div>
              )}
              <div className="li-preview-controls">
                <CallButton label={micOn ? "Mute microphone" : "Unmute microphone"} tone={micOn ? "" : "off"}
                            pressed={!micOn} onClick={toggleMic} disabled={!hasMic}>
                  {micOn ? <MicIcon /> : <MicOffIcon />}
                </CallButton>
                <CallButton label={camOn ? "Turn camera off" : "Turn camera on"} tone={camOn ? "" : "off"}
                            pressed={!camOn} onClick={toggleCamera} disabled={!hasCamera}>
                  {camOn ? <CameraIcon /> : <CameraOffIcon />}
                </CallButton>
              </div>
              {hasMic && micOn && <MicMeter level={micLevel} />}
            </div>
          </div>
          <div className="li-card li-lobby-card">
            <div className="li-card-head">
              <span className="li-eyebrow">{isInterviewer ? "Live interview · you are the interviewer" : "Live interview"}</span>
              <h1>Ready to join?</h1>
              <p className="li-lede">{info?.job_title || "Interview"}</p>
              {meta}
            </div>
            <ul className="li-checks">
              <CheckRow ok={hasCamera} label="Camera" detail={hasCamera ? (camOn ? "Working" : "Turned off") : "Not available"} />
              <CheckRow ok={hasMic} label="Microphone" detail={hasMic ? (micOn ? "Working" : "Muted") : "Not available"} />
              {isInterviewer && (
                <CheckRow ok={speechRecognitionAvailable()} warn label="Live transcription"
                          detail={speechRecognitionAvailable() ? "Supported in this browser" : "Needs Chrome or Edge (the call still works)"} />
              )}
            </ul>
            {info?.note && (
              <div className="li-note">
                <strong>Note from {info?.company_name || "the company"}</strong>
                <p>{info.note}</p>
              </div>
            )}
            {error && <p className="li-error" role="alert"><AlertIcon />{error}</p>}
            <div className="li-actions">
              {!localStream && <button type="button" className="li-btn" onClick={startMedia}>Allow camera and microphone</button>}
              <button type="button" className="li-btn primary lg" onClick={join} disabled={busy || !localStream}>
                {busy ? "Joining…" : "Join interview"}
              </button>
            </div>
          </div>
        </div>
      </RoomShell>
    );
  }

  // ------------------------------------------------------------------ in call
  const connected = peerPresent && connState === "connected";
  const statusText = !peerPresent
    ? `Waiting for ${info?.counterpart_name || `the ${counterpartLabel.toLowerCase()}`} to join…`
    : connState === "failed" ? "Connection failed. Your networks may block peer-to-peer video; try another network."
      : "Connecting video…";
  // The transcript panel and its controls are the interviewer's (IS-01); the
  // candidate only sees a status chip saying whether the call is transcribed.
  const panelOpen = drawerOpen && isInterviewer;

  return (
    <main className="li-room in-call">
      <header className="li-topbar">
        <div className="li-topbar-brand">
          <a href="#/" className="li-home" aria-label={`${BRAND.name} home`}>
            <BrandMark className="li-mark" />
          </a>
          <div className="li-topbar-title">
            <strong>{info?.job_title || "Interview"}</strong>
            <small>{info?.company_name}{info?.counterpart_name ? ` · with ${info.counterpart_name}` : ""}</small>
          </div>
        </div>
        <div className="li-topbar-center">
          <span className="li-live-pill" data-live={peerPresent ? "true" : "false"}>
            <i aria-hidden="true" />{peerPresent ? "Live" : "Waiting"}
          </span>
          <CallClock startedAt={startedAt} serverNow={serverNow} />
        </div>
        <div className="li-topbar-end">
          <span className="li-net" data-state={socketState}>
            <i aria-hidden="true" />{socketState === "open" ? "Connected" : "Reconnecting…"}
          </span>
          <span className="li-role-chip">{isInterviewer ? "Interviewer" : "Candidate"}</span>
        </div>
      </header>

      {error && <p className="li-error floating" role="alert"><AlertIcon />{error}<button type="button" onClick={() => setError("")} aria-label="Dismiss">✕</button></p>}

      <div className={"li-body" + (panelOpen ? " with-panel" : "")}>
        <section className="li-stage" aria-label="Video">
          <div className="li-remote">
            <video ref={remoteVideoRef} autoPlay playsInline />
            {!connected && (
              <div className="li-remote-overlay">
                <span className={"li-avatar xl" + (peerPresent ? "" : " pulse")}>{initials(info?.counterpart_name, counterpartLabel[0])}</span>
                <p>{statusText}</p>
              </div>
            )}
            {connected && !peerMedia.camera && !peerMedia.screen && (
              <div className="li-remote-overlay soft">
                <span className="li-avatar xl">{initials(info?.counterpart_name, counterpartLabel[0])}</span>
              </div>
            )}
            {awayEpisode && <AwayBanner episode={awayEpisode} serverNow={serverNow} />}
            {connected && (
              <div className="li-peer-badges">
                {peerMedia.screen && <span><ScreenShareIcon /> Presenting</span>}
                {!peerMedia.camera && !peerMedia.screen && <span><CameraOffIcon /> Camera off</span>}
              </div>
            )}
            {peerPresent && (
              <span className="li-nametag">
                {!peerMedia.microphone && <span className="li-nametag-muted" aria-label="Muted"><MicOffIcon /></span>}
                {counterpartName}
                <small>{counterpartLabel}</small>
              </span>
            )}
            {peerInterim && !panelOpen && <p className="li-caption">{peerInterim}</p>}
          </div>
          <div className="li-self">
            <video ref={localVideoRef} autoPlay playsInline muted className={sharing ? "" : "mirrored"} />
            {!camOn && !sharing && <div className="li-tile-off"><span className="li-avatar">You</span></div>}
            <span className="li-self-label">
              {!micOn && <MicOffIcon />}
              {sharing ? "Your screen" : "You"}
            </span>
          </div>
          {role === ROLES.CANDIDATE && <video ref={analysisVideoRef} className="li-hidden" muted playsInline aria-hidden="true" />}
        </section>

        {panelOpen && (
          <aside className="li-panel" aria-label="Interview panel">
            <div className="li-panel-head">
              <div className="li-seg" role="tablist">
                <button type="button" role="tab" aria-selected={drawerTab === "transcript" || !isInterviewer}
                        onClick={() => setDrawerTab("transcript")}>
                  <TranscriptIcon /> Transcript
                </button>
                {isInterviewer && (
                  <button type="button" role="tab" aria-selected={drawerTab === "alerts"} onClick={() => setDrawerTab("alerts")}>
                    <ShieldIcon /> Integrity {alertCount > 0 && <span className="li-count">{alertCount}</span>}
                  </button>
                )}
              </div>
              <button type="button" className="li-icon-btn" onClick={() => setDrawerOpen(false)} aria-label="Close panel">✕</button>
            </div>
            {drawerTab === "transcript" || !isInterviewer ? (
              <div className="li-transcript-panel">
                <ol className="li-transcript" aria-live="polite">
                  {transcript.map((entry) => (
                    <TranscriptLine key={entry.id} entry={entry} timeBase={timeBase} mine={entry.role === role}
                                    counterpartName={counterpartName} />
                  ))}
                  {peerInterim && (
                    <li className={"li-line interim " + (isInterviewer ? "answer" : "question")}>
                      <span className="li-avatar sm">{initials(info?.counterpart_name, counterpartLabel[0])}</span>
                      <div className="li-bubble"><span className="li-who">{counterpartName}<em>speaking…</em></span><p lang={textLang(peerInterim)}>{peerInterim.normalize("NFC")}</p></div>
                    </li>
                  )}
                  {myInterim && (
                    <li className={"li-line interim mine " + (isInterviewer ? "question" : "answer")}>
                      <span className="li-avatar sm">You</span>
                      <div className="li-bubble"><span className="li-who">You<em>speaking…</em></span><p lang={textLang(myInterim, speechLang)}>{myInterim.normalize("NFC")}</p></div>
                    </li>
                  )}
                  {!transcript.length && !peerInterim && !myInterim && (
                    <li className="li-empty">
                      <TranscriptIcon />
                      <span>The conversation appears here as you speak. Interviewer lines are saved as questions, candidate lines as answers.</span>
                    </li>
                  )}
                  <li ref={transcriptEndRef} aria-hidden="true" />
                </ol>
                <div className="li-transcript-tools">
                  <SpeechStatus status={speechStatus} micOn={micOn} transcriptOn={transcriptOn} server={serverStt}
                                interviewer={isInterviewer}
                                unsent={unsent} socketOpen={socketState === "open"} onRestart={restartSpeech} />
                  <div className="li-tool-row">
                    <label className="li-select">
                      <span>I speak</span>
                      <select value={speechLang} onChange={(e) => setSpeechLang(e.target.value)}>
                        {SPEECH_LANGUAGES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                      </select>
                    </label>
                    {isInterviewer ? (
                      <label className="li-switch" title="Records a transcript of both participants">
                        <input type="checkbox" role="switch" checked={transcriptOn} disabled={transcriptBusy}
                               onChange={(e) => changeTranscription(e.target.checked)} />
                        <span aria-hidden="true" />
                        Transcribe interview
                      </label>
                    ) : (
                      <span className="li-transcript-owner">{transcriptOn ? "Transcript on · set by the interviewer" : "Transcript paused by the interviewer"}</span>
                    )}
                  </div>
                  {transcriptError && <p className="li-error-text" role="alert">{transcriptError}</p>}
                </div>
              </div>
            ) : (
              <div className="li-alerts-panel">
                <p className="li-advisory">
                  <ShieldIcon />
                  <span>Advisory, on-device observations. Lighting, notes, a second monitor or accessibility tools can cause them. They never score or reject the candidate.</span>
                </p>
                <ol className="li-timeline">
                  {alerts.map((alert) => (
                    <AlertItem key={alert.id} alert={alert} timeBase={timeBase}
                               open={awayEpisode?.id === alert.id} serverNow={serverNow} />
                  ))}
                  {!alerts.length && <li className="li-empty"><CheckIcon /><span>No observations so far.</span></li>}
                </ol>
              </div>
            )}
          </aside>
        )}
      </div>

      <footer className="li-callbar" role="toolbar" aria-label="Call controls">
        <div className="li-callbar-side">
          <SpeechChip status={speechStatus} micOn={micOn} transcriptOn={transcriptOn} interviewer={isInterviewer}
                      onRestart={isInterviewer ? null : restartSpeech} />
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
          {isInterviewer && (
            <CallButton label={drawerOpen && drawerTab === "transcript" ? "Hide transcript" : "Show transcript"}
                        caption="Transcript" small tone={drawerOpen && drawerTab === "transcript" ? "selected" : ""}
                        pressed={drawerOpen && drawerTab === "transcript"}
                        onClick={() => togglePanel("transcript")}>
              <TranscriptIcon />
            </CallButton>
          )}
          {isInterviewer && (
            <CallButton label={drawerOpen && drawerTab === "alerts" ? "Hide integrity log" : "Show integrity log"}
                        caption="Integrity" small badge={alertCount}
                        tone={drawerOpen && drawerTab === "alerts" ? "selected" : ""}
                        pressed={drawerOpen && drawerTab === "alerts"}
                        onClick={() => togglePanel("alerts")}>
              <ShieldIcon />
            </CallButton>
          )}
        </div>
      </footer>

      {isInterviewer && toast && (
        <div className="li-toast" role="status" data-severity={RETURN_TYPES.includes(toast.type) ? "ok" : toast.severity}>
          <span className="li-toast-icon" aria-hidden="true">{RETURN_TYPES.includes(toast.type) ? <ReturnIcon /> : <AlertIcon />}</span>
          <div>
            <strong>{toast.message}</strong>
            <small>{eventTime(toast.created_at, timeBase).clock}</small>
          </div>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss alert">✕</button>
        </div>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------- pieces
function RoomShell({ children, info }) {
  return (
    <main className="li-room">
      <header className="li-topbar">
        <div className="li-topbar-brand">
          <a href="#/" className="li-home">
            <BrandMark className="li-mark" />
            <span className="li-brand-name">{BRAND.name}</span>
          </a>
          {info?.company_name && <span className="li-topbar-sep" aria-hidden="true" />}
          {info?.company_name && <small className="li-topbar-sub">{info.company_name} · Live interview</small>}
        </div>
      </header>
      <div className="li-page">{children}</div>
    </main>
  );
}

function CallButton({ label, caption, tone = "", pressed, onClick, disabled, small = false, badge = 0, children }) {
  return (
    <div className={"li-cb" + (small ? " small" : "")}>
      <button type="button" className={"li-cb-btn " + tone} onClick={onClick} disabled={disabled}
              aria-label={label} title={label} aria-pressed={pressed === undefined ? undefined : Boolean(pressed)}>
        {children}
        {badge > 0 && <span className="li-cb-badge" aria-label={`${badge} observations`}>{badge > 99 ? "99+" : badge}</span>}
      </button>
      {caption && <span className="li-cb-caption" aria-hidden="true">{caption}</span>}
    </div>
  );
}

/** Time since both participants were in the room, on the server's clock (same for both). */
function CallClock({ startedAt, serverNow }) {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(timer);
  }, [serverNow]);
  if (!startedAt) return <time className="li-clock" aria-label="Call has not started">--:--</time>;
  return <time className="li-clock" aria-label="Time in call">{formatOffset(now - startedAt)}</time>;
}

function AwayBanner({ episode, serverNow }) {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(timer);
  }, [serverNow]);
  const where = episode.type === "tab_hidden" ? "left the interview tab" : "is in another window";
  return (
    <div className="li-away" role="status">
      <LeaveIcon />
      <span>Candidate {where}</span>
      <strong>{formatOffset(Math.max(0, now - Number(episode.created_at)))}</strong>
    </div>
  );
}

/**
 * Transcript status in the call bar. The interviewer controls transcription in
 * the panel; the candidate has no panel (IS-01), only this read-only notice
 * and, if their recorder stops, a Restart link.
 */
function SpeechChip({ status, micOn, transcriptOn, interviewer, onRestart }) {
  let text = "Transcription off";
  let state = "off";
  let canRestart = false;
  if (!transcriptOn) { text = interviewer ? "Transcription paused" : "Transcript paused by the interviewer"; }
  else if (status === "unsupported") { text = "No transcription in this browser"; state = "warn"; }
  else if (!micOn) { text = "Muted · not transcribing"; }
  else if (status === "listening") { text = interviewer ? "Transcribing" : "The interviewer is transcribing this call"; state = "on"; }
  else if (status === "blocked") { text = "Transcription blocked"; state = "warn"; canRestart = true; }
  else if (status === "error") { text = interviewer ? "Recorder stopped · restart in the panel" : "Recorder stopped"; state = "warn"; canRestart = true; }
  else { text = "Starting transcription…"; state = "pending"; }
  return (
    <span className="li-speech-chip" data-state={state}>
      <i aria-hidden="true" />{text}
      {canRestart && onRestart && (
        <button type="button" className="li-link" onClick={onRestart}><RefreshIcon size={14} /> Restart</button>
      )}
    </span>
  );
}

function SpeechStatus({ status, micOn, transcriptOn, server, interviewer, unsent, socketOpen, onRestart }) {
  let text = "";
  let tone = "muted";
  let canRestart = false;
  if (!transcriptOn) {
    text = interviewer
      ? "Transcription is paused for both of you. Turn on “Transcribe interview” to save the conversation."
      : "The interviewer has paused the transcript. Nothing you say is being saved.";
  }
  else if (status === "unsupported") { text = "Transcription needs Chrome or Edge."; tone = "warn"; }
  else if (!micOn) text = "You are muted, so nothing is transcribed.";
  else if (status === "listening") {
    text = server
      ? "Listening. Each phrase is transcribed on the server (Whisper) and saved."
      : "Listening. What you say is saved to the transcript.";
    tone = "ok";
  } else if (status === "error") {
    text = "The microphone recorder stopped.";
    tone = "warn";
    canRestart = true;
  }
  else if (status === "blocked") {
    text = "The browser blocked speech recognition. Allow microphone access for this site, then restart.";
    tone = "warn";
    canRestart = true;
  } else { text = "Reconnecting speech recognition…"; canRestart = status === "restarting"; }
  return (
    <div className="li-speech" data-tone={tone}>
      <i aria-hidden="true" />
      <span>
        {text}
        {unsent > 0 && <em> {unsent} phrase{unsent === 1 ? "" : "s"} {server ? "being transcribed" : socketOpen ? "waiting to be saved" : "will send when the connection returns"}…</em>}
      </span>
      {canRestart && (
        <button type="button" className="li-link" onClick={onRestart}><RefreshIcon size={14} /> Restart</button>
      )}
    </div>
  );
}

/**
 * Language tag for a transcript line. Bengali script gets lang="bn" so the
 * Bengali font shapes the whole line (IS-17), whatever language was selected.
 */
function textLang(text, language = "") {
  if (/[\u0980-\u09FF]/.test(String(text || ""))) return "bn";
  return String(language).startsWith("bn") ? "bn" : "en";
}

function TranscriptLine({ entry, timeBase, mine, counterpartName }) {
  const { offset, clock } = eventTime(entry.created_at, timeBase);
  const interviewer = entry.role === ROLES.INTERVIEWER;
  const name = mine ? "You" : counterpartName;
  return (
    <li className={"li-line" + (mine ? " mine" : "") + (interviewer ? " question" : " answer")}>
      <span className="li-avatar sm">{mine ? "You" : initials(counterpartName, interviewer ? "I" : "C")}</span>
      <div className="li-bubble">
        <span className="li-who">
          {name}
          <span className="li-kind">{interviewer ? "Question" : "Answer"}</span>
          <time title={clock}>{offset || clock}</time>
        </span>
        <p lang={textLang(entry.text, entry.language)}>{String(entry.text || "").normalize("NFC")}</p>
      </div>
    </li>
  );
}

function AlertItem({ alert, timeBase, open, serverNow }) {
  const { offset, clock } = eventTime(alert.created_at, timeBase);
  const isReturn = RETURN_TYPES.includes(alert.type);
  const isLeave = Boolean(RETURN_FOR[alert.type]);
  const returnedAt = alert.detail?.returned_at;
  return (
    <li className="li-tl-item" data-severity={isReturn ? "ok" : alert.severity} data-review={alert.review_status}>
      <span className="li-tl-dot" aria-hidden="true">{isReturn ? <ReturnIcon size={14} /> : isLeave ? <LeaveIcon size={14} /> : <AlertIcon size={14} />}</span>
      <div className="li-tl-body">
        <strong>{alert.message}</strong>
        <span className="li-tl-time">
          {offset && <time>{offset}</time>}
          <time>{clock}</time>
          {!isReturn && alert.severity !== "info" && <span className="li-sev">{alert.severity}</span>}
        </span>
        {isLeave && returnedAt && (
          <span className="li-tl-note">Away {formatDuration(alert.duration_ms)} · returned at {eventTime(returnedAt, timeBase).clock}</span>
        )}
        {isLeave && !returnedAt && open && <span className="li-tl-note live">Still away · <LiveSince since={alert.created_at} serverNow={serverNow} /></span>}
        {!isLeave && !isReturn && alert.duration_ms > 0 && <span className="li-tl-note">Lasted at least {formatDuration(alert.duration_ms)}</span>}
      </div>
    </li>
  );
}

function LiveSince({ since, serverNow }) {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(timer);
  }, [serverNow]);
  return <span>{formatOffset(Math.max(0, now - Number(since)))}</span>;
}

function CheckRow({ ok, warn = false, label, detail }) {
  return (
    <li data-state={ok ? "ok" : warn ? "warn" : "bad"}>
      <span className="li-check-icon" aria-hidden="true">{ok ? <CheckIcon size={14} /> : <AlertIcon size={14} />}</span>
      <strong>{label}</strong>
      <small>{detail}</small>
    </li>
  );
}

function MicMeter({ level }) {
  const bars = 8;
  const lit = Math.round(Math.min(1, level * 1.6) * bars);
  return (
    <div className="li-meter" aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => <i key={i} data-on={i < lit ? "true" : "false"} />)}
    </div>
  );
}

/** 0..1 microphone level for the lobby meter (Web Audio, local only). */
function useAudioLevel(stream, enabled) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const track = stream?.getAudioTracks()[0];
    const AudioCtx = typeof window !== "undefined" ? window.AudioContext || window.webkitAudioContext : null;
    if (!enabled || !track || !AudioCtx) {
      setLevel(0);
      return undefined;
    }
    let ctx;
    let frame = 0;
    let last = 0;
    try {
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const tick = (t) => {
        frame = requestAnimationFrame(tick);
        if (t - last < 80) return;
        last = t;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += ((v - 128) / 128) ** 2;
        setLevel(Math.sqrt(sum / data.length) * 3);
      };
      frame = requestAnimationFrame(tick);
    } catch {
      return undefined;
    }
    return () => {
      cancelAnimationFrame(frame);
      ctx?.close?.().catch?.(() => {});
    };
  }, [stream, enabled]);
  return level;
}
