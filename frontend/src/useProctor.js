import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiUrl, getToken } from "./api.js";
import { classifyShareSurface } from "./interviewMedia.js";
import { bindProctorListeners, clipboardHandlers, proctorOverlay } from "./proctorLogic.js";

function tabId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function eventForm(type, turnNo, durationMs, detail, now) {
  const form = new FormData();
  form.append("event", JSON.stringify({
    type,
    turn_no: Math.max(0, Number(turnNo) || 0),
    client_ts: now / 1000,
    duration_ms: Math.max(0, Number(durationMs) || 0),
    detail: { ...detail, source: "client_proctor_v1" },
  }));
  return form;
}

/**
 * Browser-event proctoring, independent of the interview state machine.
 * It never changes the interview content; it only records factual events and
 * exposes a `blocked` overlay for fullscreen/camera/second-tab violations.
 *
 * Listeners are created once per effect run and removed by the same reference
 * (see bindProctorListeners), so nothing keeps posting events after the
 * interview ends. It never shows a "leave page?" prompt itself; the page does
 * that only while the interview is live. Leaving is reported on `pagehide`
 * with a keepalive request, which survives the unload on mobile browsers.
 * Error/notice values are codes (`shareError`, `notice`); the page translates.
 */
export default function useProctor({
  inviteId,
  level = "standard",
  enabled = false,
  config,
  currentTurn = 0,
  cameraStream = null,
  cameraLive = false,
  enterFullscreenOnStart = false,
}) {
  const [fullscreenActive, setFullscreenActive] = useState(
    typeof document !== "undefined" && Boolean(document.fullscreenElement),
  );
  const [secondTab, setSecondTab] = useState(false);
  const [shareActive, setShareActive] = useState(false);
  const [shareError, setShareError] = useState("");
  const [shareSurface, setShareSurface] = useState("");
  const [notice, setNotice] = useState("");
  const [reportedCameraLost, setReportedCameraLost] = useState(false);

  const queueRef = useRef(Promise.resolve());
  const turnRef = useRef(currentTurn);
  const enabledRef = useRef(enabled);
  const shareStreamRef = useRef(null);
  const shareTrackRef = useRef(null);
  const hiddenSince = useRef(0);
  const blurSince = useRef(0);
  const lastEvent = useRef({});
  const channelRef = useRef(null);
  const selfIdRef = useRef(tabId());

  turnRef.current = currentTurn;
  enabledRef.current = enabled;

  const report = useCallback((type, detail = {}, durationMs = 0, shot = null, turnNo = null) => {
    if (!enabledRef.current && type !== "fullscreen_exit") return Promise.resolve(null);
    const now = Date.now();
    const key = `${type}:${Math.floor(durationMs / 1000)}`;
    if (lastEvent.current[key] && now - lastEvent.current[key] < 1000) {
      return Promise.resolve(null); // 1 s client dedupe; the server also enforces 30 s
    }
    lastEvent.current[key] = now;
    const form = eventForm(type, turnNo == null ? turnRef.current : turnNo, durationMs, detail, now);
    if (shot) form.append("shot", shot, "snapshot.jpg");
    queueRef.current = queueRef.current
      .catch(() => {})
      .then(() => api(`/interviews/${inviteId}/proctor/events`, { method: "POST", form }))
      .catch(() => null);
    return queueRef.current;
  }, [inviteId]);

  const reportRef = useRef(report);
  reportRef.current = report;

  const enterFullscreen = useCallback(async () => {
    try {
      if (!document.documentElement.requestFullscreen) throw new Error("unsupported");
      await document.documentElement.requestFullscreen();
      setFullscreenActive(Boolean(document.fullscreenElement));
      try { await navigator.keyboard?.lock?.(["Escape"]); } catch { /* best effort */ }
      return true;
    } catch {
      setNotice("fullscreen_failed");
      return false;
    }
  }, []);

  useEffect(() => {
    if (!enabled || level === "off" || level === "light") return undefined;
    if (enterFullscreenOnStart && !document.fullscreenElement) {
      // Must be called from the Start click; the caller invokes before mounting
      // when possible. This is only a best-effort fallback.
      enterFullscreen();
    }
    return undefined;
  }, [enabled, level, enterFullscreenOnStart, enterFullscreen]);

  useEffect(() => {
    if (level === "off" || typeof document === "undefined") return undefined;
    const send = (type, detail = {}, durationMs = 0) => reportRef.current(type, detail, durationMs);
    const fullscreen = () => {
      if (level === "light") return;
      const active = Boolean(document.fullscreenElement);
      setFullscreenActive(active);
      if (active) {
        send("fullscreen_enter");
        setNotice("");
        try { navigator.keyboard?.lock?.(["Escape"])?.catch?.(() => {}); } catch { /* ignore */ }
      } else if (enabledRef.current) {
        send("fullscreen_exit");
        setNotice("fullscreen_exit");
      }
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenSince.current = Date.now();
        send("tab_hidden");
      } else {
        const lasted = hiddenSince.current ? Date.now() - hiddenSince.current : 0;
        hiddenSince.current = 0;
        send("tab_visible", { visible: true }, lasted);
      }
    };
    const blur = () => {
      if (blurSince.current) return;
      blurSince.current = Date.now();
      send("window_blur");
    };
    const focus = () => {
      if (!blurSince.current) return;
      const lasted = Date.now() - blurSince.current;
      blurSince.current = 0;
      send("window_blur_end", {}, lasted);
    };
    const keydown = (event) => {
      const key = String(event.key || "").toLowerCase();
      const mod = event.ctrlKey || event.metaKey;
      if (key === "printscreen") {
        send("printscreen");
        return;
      }
      if (key === "f12") {
        send("devtools_shortcut", { reason: "f12" });
        return;
      }
      if (mod && event.shiftKey && ["i", "j", "c"].includes(key)) {
        send("devtools_shortcut", { reason: "ctrl_shift_" + key });
        return;
      }
      if (mod && key === "u") {
        send("devtools_shortcut", { reason: "ctrl_u" });
      }
    };
    // Leaving the page: a normal fetch is usually cancelled during unload, so
    // use keepalive (it can carry the bearer header, unlike sendBeacon).
    const pagehide = () => {
      if (!enabledRef.current) return;
      try {
        const token = getToken();
        fetch(apiUrl(`/interviews/${inviteId}/proctor/events`), {
          method: "POST",
          keepalive: true,
          headers: token ? { Authorization: "Bearer " + token } : {},
          body: eventForm("beforeunload", turnRef.current, 0, { via: "pagehide" }, Date.now()),
        }).catch(() => {});
      } catch {
        /* best effort */
      }
    };
    const unbind = bindProctorListeners(document, window, {
      fullscreen,
      visibility,
      blur,
      focus,
      keydown,
      pagehide,
      ...clipboardHandlers(send),
    });
    return () => {
      unbind();
      try { navigator.keyboard?.unlock?.(); } catch { /* ignore */ }
    };
  }, [enabled, level, inviteId]);

  // Camera track loss -> overlay + advisory event.
  useEffect(() => {
    if (!enabled || !cameraStream || !["standard", "strict"].includes(level)) return undefined;
    const tracks = cameraStream.getVideoTracks();
    const lost = () => {
      setReportedCameraLost(true);
      reportRef.current("camera_lost", { reason: "track_ended_or_muted" }, 0);
      setNotice("camera_lost");
    };
    const restored = () => {
      setReportedCameraLost(false);
      setNotice("");
    };
    tracks.forEach((track) => {
      track.addEventListener("ended", lost);
      track.addEventListener("mute", lost);
      track.addEventListener("unmute", restored);
    });
    const device = () => reportRef.current("camera_lost", { reason: "devicechange" }, 0);
    navigator.mediaDevices?.addEventListener?.("devicechange", device);
    return () => {
      tracks.forEach((track) => {
        track.removeEventListener("ended", lost);
        track.removeEventListener("mute", lost);
        track.removeEventListener("unmute", restored);
      });
      navigator.mediaDevices?.removeEventListener?.("devicechange", device);
    };
  }, [enabled, level, cameraStream]);

  // Strict: the same entire-screen rule as the exam.
  const stopScreenShare = useCallback(() => {
    shareTrackRef.current = null;
    shareStreamRef.current?.getTracks?.().forEach((track) => track.stop());
    shareStreamRef.current = null;
    setShareActive(false);
  }, []);

  const startScreenShare = useCallback(async () => {
    setShareError("");
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setShareError("share_unsupported");
        return false;
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 5, displaySurface: "monitor" }, audio: false,
      });
      const track = stream.getVideoTracks()[0];
      const { verdict, surface } = classifyShareSurface(track);
      if (verdict === "wrong") {
        stream.getTracks().forEach((item) => item.stop());
        setShareError("share_wrong_surface");
        return false;
      }
      // Replace an earlier share (for example after it was stopped).
      shareStreamRef.current?.getTracks?.().forEach((item) => item.stop());
      shareStreamRef.current = stream;
      shareTrackRef.current = track;
      setShareActive(track?.readyState === "live");
      setShareSurface(surface);
      track?.addEventListener("ended", () => {
        if (shareTrackRef.current !== track) return;
        setShareActive(false);
        reportRef.current("screen_share_stopped", { reason: "track_ended" }, 0);
      });
      // A browser that cannot report the surface is accepted and noted for
      // the human reviewer; it never blocks the candidate.
      reportRef.current("screen_share_started", verdict === "unverified"
        ? { surface: "unverified", advisory: "display_surface_not_reported" }
        : { surface }, 0);
      return true;
    } catch (error) {
      setShareError(error?.name === "NotAllowedError" ? "share_denied" : "share_failed");
      return false;
    }
  }, []);

  useEffect(() => () => {
    shareStreamRef.current?.getTracks?.().forEach((track) => track.stop());
    shareStreamRef.current = null;
  }, []);

  // Second tab detection (best effort; the server also stores the event).
  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === "undefined") return undefined;
    const channel = new BroadcastChannel(`ai-interview-${inviteId}`);
    channelRef.current = channel;
    const selfId = selfIdRef.current;
    channel.onmessage = (event) => {
      const message = event.data || {};
      if (!message || message.from === selfId) return;
      if (message.type === "claim") {
        setSecondTab(true);
        reportRef.current("second_tab", { reason: "claimed_elsewhere" }, 0);
      } else if (message.type === "hello") {
        setSecondTab(true);
        reportRef.current("second_tab", { reason: "second_tab_opened" }, 0);
      }
    };
    channel.postMessage({ type: "hello", from: selfId });
    return () => {
      channel.onmessage = null;
      channel.close();
      channelRef.current = null;
    };
  }, [enabled, inviteId]);

  const claimTab = useCallback(() => {
    setSecondTab(false);
    channelRef.current?.postMessage({ type: "claim", from: selfIdRef.current });
  }, []);

  const overlay = useMemo(() => proctorOverlay({
    level,
    fullscreenActive,
    cameraLive,
    shareLive: shareActive,
    secondTab,
  }), [level, fullscreenActive, cameraLive, shareActive, secondTab]);

  const blocked = Boolean(overlay);

  return {
    report,
    blocked,
    overlay,
    fullscreenActive,
    enterFullscreen,
    shareActive,
    shareError,
    shareSurface,
    startScreenShare,
    stopScreenShare,
    secondTab,
    claimTab,
    notice,
    setNotice,
    cameraLost: reportedCameraLost || (["standard", "strict"].includes(level) && !cameraLive && enabled),
    config,
  };
}
