import assert from "node:assert/strict";
import test from "node:test";

import {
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
