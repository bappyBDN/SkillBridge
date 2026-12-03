import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIO_MIME_CANDIDATES,
  answerAudioFor,
  audioBaseType,
  audioExtension,
  classifyShareSurface,
  formatMeetingTime,
  isFatalRecognitionError,
  isMobileBrowser,
  isoToLocalInput,
  localInputToIso,
  pickAudioMime,
  readingAllowanceMs,
  recognitionBackoffMs,
  splitSpeechText,
  RECOGNITION_BACKOFF_CAP_MS,
} from "../src/interviewMedia.js";
import { INTERVIEW_DICT, formatRemainingT, friendlyError, makeInterviewT } from "../src/interviewI18n.js";
import { GAZE_NAMES, gazeVector } from "../src/useCameraAnalysis.js";
import { errorCode, staffError } from "../src/interviewErrors.js";
import { isSpeechPath } from "../src/useQuestionVoice.js";

test("BRW-01: recorder format falls back WebM → MP4 → Ogg → browser default", () => {
  assert.equal(pickAudioMime((mime) => mime.startsWith("audio/webm")), "audio/webm;codecs=opus");
  // Safari before 18.4: no WebM at all.
  assert.equal(pickAudioMime((mime) => mime.startsWith("audio/mp4")), "audio/mp4;codecs=mp4a.40.2");
  assert.equal(pickAudioMime((mime) => mime === "audio/mp4"), "audio/mp4");
  assert.equal(pickAudioMime((mime) => mime === "audio/ogg;codecs=opus"), "audio/ogg;codecs=opus");
  assert.equal(pickAudioMime(() => false), "", "omit mimeType when nothing is reported");
  assert.equal(pickAudioMime(undefined), "");
  assert.equal(pickAudioMime(() => { throw new Error("boom"); }), "");
  assert.equal(AUDIO_MIME_CANDIDATES[0], "audio/webm;codecs=opus");
});

test("BRW-01: upload type and extension follow the real recorder.mimeType", () => {
  assert.equal(audioBaseType("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(audioExtension("audio/webm;codecs=opus"), "webm");
  assert.equal(audioBaseType("audio/mp4;codecs=mp4a.40.2"), "audio/mp4");
  assert.equal(audioExtension("audio/mp4"), "m4a");
  assert.equal(audioExtension("audio/x-m4a"), "m4a");
  assert.equal(audioExtension("audio/ogg;codecs=opus"), "ogg");
  assert.equal(audioBaseType("video/webm;codecs=opus"), "audio/webm");
  assert.equal(audioBaseType(""), "audio/webm");
});

test("FUNC-01: only the audio recorded for this question is uploaded", () => {
  const blob = { size: 1200 };
  const recorded = { blob, turnId: "turn-1", mimeType: "audio/webm", extension: "webm" };
  assert.strictEqual(answerAudioFor(recorded, "turn-1"), recorded);
  assert.equal(answerAudioFor(recorded, "turn-2"), null, "a previous answer is never re-uploaded");
  assert.equal(answerAudioFor({ ...recorded, blob: { size: 0 } }, "turn-1"), null);
  assert.equal(answerAudioFor(null, "turn-1"), null);
  assert.equal(answerAudioFor({ ...recorded, turnId: "" }, ""), null);
});

test("FUNC-01: the recorder clears the last blob on start and after handing it out", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/useRecorder.js", import.meta.url), "utf8");
  const start = source.slice(source.indexOf("const start = useCallback"));
  assert.ok(/resultRef\.current = null;/.test(start.slice(0, 900)), "start() resets the previous result");
  const finish = source.slice(source.indexOf("const finishStop"), source.indexOf("const stop = useCallback"));
  assert.ok(/resultRef\.current = null;/.test(finish), "stop() hands the blob out once");
  assert.ok(/turnId: recordingTurn/.test(source), "every blob is tagged with its turn id");
});

test("BRW-06: fatal recognition errors stop; others back off with a cap", () => {
  for (const code of ["network", "language-not-supported", "audio-capture", "not-allowed", "service-not-allowed"]) {
    assert.equal(isFatalRecognitionError(code), true, code);
  }
  assert.equal(isFatalRecognitionError("no-speech"), false);
  assert.equal(isFatalRecognitionError("aborted"), false);
  assert.equal(recognitionBackoffMs(0), 250);
  assert.equal(recognitionBackoffMs(1), 500);
  assert.equal(recognitionBackoffMs(3), 2000);
  assert.equal(recognitionBackoffMs(50), RECOGNITION_BACKOFF_CAP_MS);
});

test("mobile detection includes iPadOS desktop mode", () => {
  assert.equal(isMobileBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), true);
  assert.equal(isMobileBrowser("Mozilla/5.0 (Linux; Android 14) Mobile"), true);
  assert.equal(isMobileBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5), true);
  assert.equal(isMobileBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32", 0), false);
});

test("BRW-09: long questions are spoken as sentence-sized parts (incl. Bangla danda)", () => {
  const long = "Tell me about a project. " + "It had many parts, ".repeat(20) + "and it ended well! What did you learn?";
  const parts = splitSpeechText(long, 120);
  assert.ok(parts.length >= 3);
  assert.ok(parts.every((part) => part.length <= 120), "no part over the limit");
  assert.equal(parts.join(" ").replace(/\s+/g, " "), long.replace(/\s+/g, " ").trim());
  assert.deepEqual(splitSpeechText("আপনার নাম কী। আপনি কোথায় থাকেন?"), ["আপনার নাম কী।", "আপনি কোথায় থাকেন?"]);
  assert.deepEqual(splitSpeechText("   "), []);
});

test("reading allowance for a question shown as text only", () => {
  assert.equal(readingAllowanceMs(""), 2000);
  assert.equal(readingAllowanceMs("one two three four five six seven eight nine ten"), 3000);
  assert.equal(readingAllowanceMs("word ".repeat(500)), 15000);
});

test("BRW-20: entire screen accepted, wrong surface rejected, unknown accepted as unverified", () => {
  const track = (surface) => ({ getSettings: () => (surface ? { displaySurface: surface } : {}) });
  assert.deepEqual(classifyShareSurface(track("monitor")), { verdict: "monitor", surface: "monitor" });
  assert.deepEqual(classifyShareSurface(track("window")), { verdict: "wrong", surface: "window" });
  assert.deepEqual(classifyShareSurface(track("browser")), { verdict: "wrong", surface: "browser" });
  assert.equal(classifyShareSurface(track("")).verdict, "unverified");
  assert.equal(classifyShareSurface({}).verdict, "unverified");
  assert.equal(classifyShareSurface({ getSettings() { throw new Error("x"); } }).verdict, "unverified");
});

test("FUNC-13: datetime-local is stored as ISO with the browser offset and round-trips", () => {
  const iso = localInputToIso("2026-12-05T14:30");
  assert.match(iso, /^2026-12-05T14:30:00[+-]\d{2}:\d{2}$/);
  assert.equal(new Date(iso).getTime(), new Date(2026, 11, 5, 14, 30).getTime(), "same instant");
  assert.equal(isoToLocalInput(iso), "2026-12-05T14:30");
  assert.equal(isoToLocalInput("2026-12-05T14:30"), "2026-12-05T14:30");
  assert.equal(isoToLocalInput("next Tuesday"), "");
  assert.equal(formatMeetingTime("next Tuesday 3pm"), "next Tuesday 3pm", "free text is shown as typed");
  assert.notEqual(formatMeetingTime(iso), iso);
});

test("UI-05: Bangla interview strings cover every English key", () => {
  const missing = Object.keys(INTERVIEW_DICT.en).filter((key) => !(key in INTERVIEW_DICT.bn)
    && !["langEnglish", "langBangla"].includes(key));
  assert.deepEqual(missing, []);
  const bn = makeInterviewT("bn-BD");
  assert.equal(bn.lang, "bn");
  assert.equal(bn("done"), "শেষ");
  assert.equal(bn("questionOf", { n: "২", total: "১২" }), "প্রশ্ন ২ / ১২");
  const en = makeInterviewT("en-US");
  assert.equal(en("readyIn", { n: 3 }), "Get ready — recording starts in 3 s");
  assert.equal(formatRemainingT(90 * 1000, en), "1m 30s");
  assert.equal(formatRemainingT(0, bn), "মেয়াদ শেষ");
});

test("FUNC-06: candidates never see raw codes or English server text in Bangla", () => {
  const en = makeInterviewT("en-US");
  const bn = makeInterviewT("bn-BD");
  const coded = Object.assign(new Error("jpeg_snapshot_required"), { status: 422, code: "jpeg_snapshot_required" });
  // Known codes get the shared friendly text in the interview language, never the raw code.
  assert.equal(friendlyError(coded, en, "saveFailed"), "The snapshot must be a JPEG image. Please try again.");
  assert.equal(friendlyError(coded, bn, "saveFailed"), "স্ন্যাপশটটি JPEG ছবি হতে হবে। আবার চেষ্টা করুন।");
  const unknown = Object.assign(new Error("totally_unknown_code"), { status: 422, code: "totally_unknown_code" });
  assert.ok(!/totally_unknown_code/.test(friendlyError(unknown, en, "saveFailed")), "raw codes never shown");
  const sentence = Object.assign(new Error("This interview is not in progress"), { status: 409 });
  assert.equal(friendlyError(sentence, en, "saveFailed"), "This interview is not in progress");
  assert.equal(friendlyError(sentence, bn, "saveFailed"), bn("saveFailed"));
  assert.equal(friendlyError(Object.assign(new Error("gone"), { status: 410 }), bn), bn("errExpired"));
  assert.equal(friendlyError(new TypeError("Failed to fetch"), en), en("errNetwork"));
  assert.equal(friendlyError(Object.assign(new Error("x"), { status: 503 }), en), en("errServer"));
});

test("WS2a contract: speech_url is used only for this invite's turn speech path", () => {
  assert.equal(isSpeechPath("/api/interviews/inv-1/turns/t-9/speech", "inv-1"), true);
  assert.equal(isSpeechPath("/api/interviews/inv-2/turns/t-9/speech", "inv-1"), false, "another invite");
  assert.equal(isSpeechPath("https://evil.test/api/interviews/inv-1/turns/t/speech", "inv-1"), false);
  assert.equal(isSpeechPath("/api/interviews/inv-1/turns/t/speech?x=1", "inv-1"), false);
  assert.equal(isSpeechPath("/api/interviews/inv-1/answer", "inv-1"), false);
  assert.equal(isSpeechPath(null, "inv-1"), false);
});

test("WS2a contract: staff screens show friendly text for interview error codes", () => {
  const err = (status, detail) => Object.assign(new Error(typeof detail === "string" ? detail : "x"), {
    status, detail, code: typeof detail === "string" ? detail : null,
  });
  assert.match(staffError(err(410, "application_withdrawn"), "fallback"), /withdrew/);
  assert.match(staffError(err(409, "application_closed"), "fallback"), /closed/);
  assert.match(staffError(err(409, "interview_already_started"), "fallback"), /locked/);
  assert.equal(errorCode(err(409, { code: "unmarked_answers", count: 2, turn_ids: ["a"] })), "unmarked_answers");
  assert.equal(staffError(err(422, "some_unknown_code"), "fallback"), "fallback", "never a bare code");
  assert.equal(staffError(err(400, "Meeting URL must start with https"), "fallback"), "Meeting URL must start with https");
  assert.equal(staffError(err(503, "x"), "fallback"), "The server could not complete this request. Please try again.");
});

test("WS2a contract: the scenario section and follow-up label exist in both languages", () => {
  const en = makeInterviewT("en-US");
  const bn = makeInterviewT("bn-BD");
  assert.equal(en("section_scenario"), "Project scenarios");
  assert.ok(bn.has("section_scenario") && bn("section_scenario") !== "Project scenarios");
  assert.ok(en.has("followUp") && bn.has("followUp"));
  assert.match(en("consentProcessors"), /Groq/);
  assert.match(bn("consentProcessors"), /Groq/);
  assert.equal(en("capWarning", { limit: "2:00" }), "Time is almost up. Your answer is sent automatically at 2:00.");
});

test("UI-12: only the eight eyeLook* blendshapes are ever read (no emotion inference)", () => {
  assert.equal(GAZE_NAMES.length, 8);
  assert.ok(GAZE_NAMES.every((name) => name.startsWith("eyeLook")));
  const categories = [
    ...GAZE_NAMES.map((name, index) => ({ categoryName: name, score: index / 10 })),
    { categoryName: "mouthSmileLeft", score: 0.9 },
    { categoryName: "browInnerUp", score: 0.8 },
  ];
  const vector = gazeVector({ faceBlendshapes: [{ categories }] });
  assert.deepEqual(vector, GAZE_NAMES.map((_, index) => index / 10));
  assert.equal(gazeVector({ faceBlendshapes: [{ categories: categories.slice(0, 3) }] }), null);
  assert.equal(gazeVector({}), null);
});
