import assert from "node:assert/strict";
import test from "node:test";

import {
  SEGMENT_RULES,
  segmentDecision,
  eventTime,
  formatDuration,
  mergeAlerts,
  newEventId,
  openAwayEpisode,
  formatOffset,
  mergeTranscript,
  roomIdFromHash,
  roomSocketUrl,
  speechRecognitionAvailable,
} from "../src/liveInterview.js";

const ID = "0123456789abcdef0123456789abcdef";

test("roomIdFromHash accepts only room routes with a hex id", () => {
  assert.equal(roomIdFromHash(`#/interview/room/${ID}`), ID);
  assert.equal(roomIdFromHash(`#/interview/room/${ID}/`), ID);
  assert.equal(roomIdFromHash("#/interview/room/not-an-id"), null);
  assert.equal(roomIdFromHash("#/p/abc"), null);
  assert.equal(roomIdFromHash(""), null);
});

test("roomSocketUrl uses the same origin, or the split API origin, with ws schemes", () => {
  assert.equal(
    roomSocketUrl(ID, "t.k", { origin: "https://app.example.com" }),
    `wss://app.example.com/api/live-interviews/${ID}/ws?ticket=t.k`,
  );
  assert.equal(
    roomSocketUrl(ID, "x", { origin: "http://localhost:5173" }),
    `ws://localhost:5173/api/live-interviews/${ID}/ws?ticket=x`,
  );
  assert.equal(
    roomSocketUrl(ID, "x", { apiBase: "https://api.onrender.com/api/", origin: "https://ui.vercel.app" }),
    `wss://api.onrender.com/api/live-interviews/${ID}/ws?ticket=x`,
  );
});

test("formatOffset renders mm:ss and h:mm:ss", () => {
  assert.equal(formatOffset(0), "00:00");
  assert.equal(formatOffset(65.9), "01:05");
  assert.equal(formatOffset(3725), "1:02:05");
  assert.equal(formatOffset(-4), "00:00");
});

test("mergeTranscript de-duplicates by id and sorts by time", () => {
  const merged = mergeTranscript(
    [{ id: "b", created_at: 2 }, { id: "a", created_at: 1 }],
    [{ id: "b", created_at: 2, text: "again" }, { id: "c", created_at: 3 }, null],
  );
  assert.deepEqual(merged.map((e) => e.id), ["a", "b", "c"]);
  assert.equal(merged[1].text, "again");
});

test("speechRecognitionAvailable detects the prefixed API", () => {
  assert.equal(speechRecognitionAvailable({ webkitSpeechRecognition: function W() {} }), true);
  assert.equal(speechRecognitionAvailable({}), false);
  assert.equal(speechRecognitionAvailable(undefined), false);
});


test("newEventId makes 32-hex ids the server accepts", () => {
  const a = newEventId();
  assert.match(a, /^[a-f0-9]{32}$/);
  assert.notEqual(a, newEventId());
  assert.match(newEventId(null), /^[a-f0-9]{32}$/);
});

test("formatDuration reads naturally", () => {
  assert.equal(formatDuration(0), "0 s");
  assert.equal(formatDuration(18400), "18 s");
  assert.equal(formatDuration(120000), "2 min");
  assert.equal(formatDuration(125000), "2 min 5 s");
});

test("eventTime gives the offset into the call and the clock time", () => {
  const start = 1_800_000_000;
  const t = eventTime(start + 723, start, "en-US");
  assert.equal(t.offset, "12:03");
  assert.ok(t.clock.length > 0);
  // Unknown start or a line from before the call: clock time only.
  assert.equal(eventTime(start + 5, 0).offset, "");
  assert.equal(eventTime(start - 60, start).offset, "");
});

test("mergeAlerts sorts newest first and applies updates by id", () => {
  const merged = mergeAlerts(
    [{ id: "a", created_at: 10, type: "tab_hidden" }, { id: "b", created_at: 30, type: "face_absent" }],
    [{ id: "a", created_at: 10, duration_ms: 5000, detail: { returned_at: 15 } }, { id: "c", created_at: 20 }],
  );
  assert.deepEqual(merged.map((a) => a.id), ["b", "c", "a"]);
  assert.equal(merged[2].type, "tab_hidden");
  assert.equal(merged[2].duration_ms, 5000);
});

test("openAwayEpisode is the latest leave without a return", () => {
  assert.equal(openAwayEpisode([]), null);
  const open = { id: "2", type: "window_blur", created_at: 50, detail: {} };
  const closed = { id: "1", type: "tab_hidden", created_at: 40, detail: { returned_at: 45 } };
  assert.equal(openAwayEpisode([closed, open, { id: "3", type: "face_absent", created_at: 60 }]), open);
  assert.equal(openAwayEpisode([closed]), null);
  // An older unclosed leave (page reloaded) is not "still away" once a newer one closed.
  const stale = { id: "0", type: "tab_hidden", created_at: 10, detail: {} };
  assert.equal(openAwayEpisode([stale, closed]), null);
});


test("segmentDecision cuts one clip per phrase", () => {
  const d = (speechMs, silenceMs, clipMs) => segmentDecision({ speechMs, silenceMs, clipMs });
  assert.equal(d(0, 0, 3000), "continue");
  assert.equal(d(0, 0, SEGMENT_RULES.idleRestartMs), "recycle");
  assert.equal(d(1200, 300, 4000), "continue");          // short pause inside a phrase
  assert.equal(d(1200, 900, 4000), "cut");                // the phrase ended
  assert.equal(d(150, 1000, 2000), "recycle");            // a click, not speech
  assert.equal(d(9000, 260, 21000), "cut");               // long speech: cut at a short pause
  assert.equal(d(9000, 0, 21000), "continue");
  assert.equal(d(20000, 0, 30000), "cut");                // hard cap
});
