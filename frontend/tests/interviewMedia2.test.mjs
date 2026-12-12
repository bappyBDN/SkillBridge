import test from "node:test";
import assert from "node:assert/strict";
import { phoneInDetections } from "../src/useDeviceDetection.js";
import { pickRecordingMime, RECORDING, rmsLevel } from "../src/useInterviewRecording.js";
import { DEFAULT_PROCTOR_RULES } from "../src/proctorLogic.js";

test("a phone is found in the object detector result, other objects are not", () => {
  const detections = [
    { categories: [{ categoryName: "person", score: 0.9 }] },
    { categories: [{ categoryName: "cell phone", score: 0.62 }] },
    { categories: [{ categoryName: "Cell Phone", score: 0.71 }] },
  ];
  assert.deepEqual(phoneInDetections(detections), { label: "cell phone", score: 0.71 });
  assert.equal(phoneInDetections([{ categories: [{ categoryName: "cup", score: 0.9 }] }]), null);
  assert.equal(phoneInDetections(undefined), null);
});

test("the recording uses the lightest format the browser supports", () => {
  assert.equal(pickRecordingMime(true, (type) => type.startsWith("video/webm;codecs=vp8")), "video/webm;codecs=vp8,opus");
  assert.equal(pickRecordingMime(true, (type) => type === "video/mp4"), "video/mp4");
  assert.equal(pickRecordingMime(false, (type) => type === "audio/webm"), "audio/webm");
  assert.equal(pickRecordingMime(true, () => false), "");
  // Under 1 MB a minute: (90 + 24) kbit/s * 60 s / 8 = 855 kB.
  assert.ok(((RECORDING.videoBitsPerSecond + RECORDING.audioBitsPerSecond) * 60) / 8 < 1_000_000);
});

test("the sound check measures loudness only", () => {
  assert.equal(rmsLevel(new Float32Array(16)), 0);
  assert.ok(Math.abs(rmsLevel(Float32Array.from([0.5, -0.5, 0.5, -0.5])) - 0.5) < 1e-9);
  assert.equal(rmsLevel([]), 0);
});

test("client fallback rules include the device and voice checks", () => {
  assert.equal(DEFAULT_PROCTOR_RULES.rule_version, "interview-proctor-v2");
  assert.equal(DEFAULT_PROCTOR_RULES.severity.phone_detected, "high");
  assert.equal(DEFAULT_PROCTOR_RULES.thresholds.voice_not_answering.min_ms, 3000);
});
