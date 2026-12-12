import assert from "node:assert/strict";
import test from "node:test";

import {
  CAP_WARNING_MS,
  COUNTDOWN_MS,
  HARD_CAP_MS,
  NO_SPEECH_MS,
  PHASES,
  SILENCE_MS,
  READY_MS,
  answerCapMs,
  canStartInterview,
  capWarningMs,
  deadlineRemaining,
  formatRemaining,
  initialInterviewState,
  reduce,
} from "../src/interviewMachine.js";

const T0 = 1_000_000;
const QUESTION = {
  turn_id: "turn-1",
  turn_no: 1,
  text: "Tell me about your most recent project.",
  kind: "opening",
  topic: "Recent work",
};

function loaded(now = T0) {
  return reduce(initialInterviewState(), {
    type: "question_loaded",
    question: QUESTION,
    questionCount: 1,
    maxQuestions: 10,
    now,
  });
}

function asking(now = T0) {
  return loaded(now);
}

function listening(now = T0) {
  const ready = reduce(asking(now), { type: "tts_end", now });
  return reduce(ready, { type: "answer_now", now });
}

function speak(state, now) {
  return reduce(state, { type: "speech_detected", now });
}

test("the AI can never enter ASKING while the candidate is LISTENING", () => {
  const state = listening();
  assert.equal(state.phase, PHASES.LISTENING);

  const strayQuestion = reduce(state, {
    type: "question_loaded",
    question: { ...QUESTION, turn_id: "turn-2", text: "A new question the AI tried to ask" },
    now: T0 + 1000,
  });
  assert.strictEqual(strayQuestion, state, "question_loaded must be ignored");

  const strayStart = reduce(state, { type: "start_question", now: T0 + 1000 });
  assert.strictEqual(strayStart, state, "start_question must be ignored");

  const strayTts = reduce(state, { type: "tts_end", now: T0 + 1000 });
  assert.strictEqual(strayTts.phase, PHASES.LISTENING);
});

test("ASKING keeps the microphone off and ignores speech", () => {
  const state = asking();
  assert.equal(state.phase, PHASES.ASKING);
  const noisy = reduce(state, { type: "speech_detected", now: T0 + 500 });
  assert.strictEqual(noisy.phase, PHASES.ASKING);
  assert.equal(noisy.speechDetected, false);
  const after = reduce(noisy, { type: "tick", now: T0 + 20000 });
  assert.equal(after.phase, PHASES.ASKING, "ASKING has no listening clock");
});

test("READY is a 3-second hand-over", () => {
  assert.equal(READY_MS, 3000);
});

test("recording auto-starts 3 seconds after the AI finishes, with no click", () => {
  const ended = T0 + 4000;
  let state = reduce(asking(), { type: "tts_end", now: ended });
  assert.equal(state.phase, PHASES.READY);
  assert.equal(state.readyEndsAt, ended + 3000);
  // The hook ticks every 200 ms; nothing else is dispatched.
  for (let at = ended + 200; at < ended + 3000; at += 200) {
    state = reduce(state, { type: "tick", now: at });
    assert.equal(state.phase, PHASES.READY, `still READY at +${at - ended} ms`);
  }
  state = reduce(state, { type: "tick", now: ended + 3000 });
  assert.equal(state.phase, PHASES.LISTENING, "recording starts by itself");
  assert.equal(state.answerStartedAt, ended + 3000);
});

test("Start now skips the countdown; Repeat question returns to ASKING", () => {
  const ready = reduce(asking(), { type: "tts_end", now: T0 });
  const now = reduce(ready, { type: "answer_now", now: T0 + 1200 });
  assert.equal(now.phase, PHASES.LISTENING);
  assert.equal(now.answerStartedAt, T0 + 1200);

  const replay = reduce(ready, { type: "replay", now: T0 + 500 });
  assert.equal(replay.phase, PHASES.ASKING, "mic stays off while the question is repeated");
  assert.equal(reduce(replay, { type: "tick", now: T0 + 60000 }).phase, PHASES.ASKING);
  const again = reduce(replay, { type: "tts_end", now: T0 + 9000 });
  assert.equal(again.phase, PHASES.READY);
  assert.equal(again.readyEndsAt, T0 + 9000 + READY_MS);
  // Replay is never possible while recording.
  assert.equal(reduce(listening(), { type: "replay", now: T0 }).phase, PHASES.LISTENING);
});

test("a proctor overlay freezes READY and leaves at least 3 seconds after it clears", () => {
  let state = reduce(asking(), { type: "tts_end", now: T0 });
  state = reduce(state, { type: "tick", now: T0 + 2500, blocked: true });
  assert.equal(state.phase, PHASES.READY);
  assert.equal(state.readyPausedMs, READY_MS, "never less than the full hand-over");
  const frozen = reduce(state, { type: "tick", now: T0 + 60000, blocked: true });
  assert.strictEqual(frozen, state, "blocked ticks do not change state");
  // Unblocked: the clock restarts from the frozen remainder.
  state = reduce(frozen, { type: "resume", now: T0 + 61000 });
  assert.equal(state.phase, PHASES.READY);
  assert.equal(state.readyEndsAt, T0 + 61000 + READY_MS);
  assert.equal(reduce(state, { type: "tick", now: T0 + 61000 + READY_MS - 1 }).phase, PHASES.READY);
  assert.equal(reduce(state, { type: "tick", now: T0 + 61000 + READY_MS }).phase, PHASES.LISTENING);
  // The same also works when the first unblocked tick arrives before "resume".
  let viaTick = reduce(reduce(asking(), { type: "tts_end", now: T0 }), { type: "tick", now: T0 + 100, blocked: true });
  viaTick = reduce(viaTick, { type: "tick", now: T0 + 20000 });
  assert.equal(viaTick.phase, PHASES.READY);
  assert.ok(viaTick.readyEndsAt >= T0 + 20000 + READY_MS - 100);
});

test("a question without voice gets reading time before recording", () => {
  const state = reduce(asking(), { type: "tts_unavailable", readingMs: 6000, now: T0 });
  assert.equal(state.phase, PHASES.READY);
  assert.equal(state.ttsUnavailable, true);
  assert.equal(state.readingMs, 6000);
  assert.equal(reduce(state, { type: "tick", now: T0 + READY_MS + 5999 }).phase, PHASES.READY);
  assert.equal(reduce(state, { type: "tick", now: T0 + READY_MS + 6000 }).phase, PHASES.LISTENING);
});

test("Done → submit → the next question is asked immediately", () => {
  let state = speak(listening(), T0 + 1000);
  state = reduce(state, { type: "done", now: T0 + 9000 });
  assert.equal(state.phase, PHASES.SUBMITTING);
  assert.equal(state.countdownReason, "manual");
  const next = { ...QUESTION, turn_id: "turn-2", turn_no: 2, text: "What did you learn?" };
  state = reduce(state, {
    type: "submitted",
    finished: false,
    question: next,
    questionCount: 2,
    maxQuestions: 12,
    now: T0 + 10000,
  });
  assert.equal(state.phase, PHASES.ASKING, "no extra click between questions");
  assert.equal(state.question.turn_id, "turn-2");
  assert.equal(state.questionCount, 2);
  assert.equal(state.maxQuestions, 12);
  assert.equal(state.speechDetected, false, "previous answer state is cleared");
  assert.equal(state.answerStartedAt, null);
  assert.equal(state.readyEndsAt, null);
  // And the new question flows on: read → 3 s → recording.
  state = reduce(state, { type: "tts_end", now: T0 + 14000 });
  state = reduce(state, { type: "tick", now: T0 + 14000 + READY_MS });
  assert.equal(state.phase, PHASES.LISTENING);
  // A reply without a question (and not finished) stops safely in IDLE.
  const missing = reduce(reduce(listening(), { type: "done", now: T0 }), {
    type: "submitted", finished: false, question: null, now: T0 + 1,
  });
  assert.equal(missing.phase, PHASES.IDLE);
});

test("Send now during the silence countdown submits", () => {
  let state = speak(listening(), T0 + 1000);
  state = reduce(state, { type: "tick", now: T0 + 1000 + SILENCE_MS });
  assert.equal(state.phase, PHASES.CONFIRM);
  state = reduce(state, { type: "done", now: T0 + 1000 + SILENCE_MS + 500 });
  assert.equal(state.phase, PHASES.SUBMITTING);
  assert.equal(state.countdownReason, "manual");
  // Done is still ignored outside answering.
  const ready = reduce(asking(), { type: "tts_end", now: T0 });
  assert.equal(reduce(ready, { type: "done", now: T0 }).phase, PHASES.READY);
});

test("TTS end gives a 3-second READY hand-over, then LISTENING starts the clock", () => {
  const ready = reduce(asking(), { type: "tts_end", now: T0 + 4000 });
  assert.equal(ready.phase, PHASES.READY);
  const noisy = reduce(ready, { type: "speech_detected", now: T0 + 4500 });
  assert.equal(noisy.speechDetected, false, "microphone stays off during READY");
  const early = reduce(ready, { type: "tick", now: T0 + 4000 + READY_MS - 1 });
  assert.equal(early.phase, PHASES.READY);
  const state = reduce(ready, { type: "tick", now: T0 + 4000 + READY_MS });
  assert.equal(state.phase, PHASES.LISTENING);
  assert.equal(state.answerStartedAt, T0 + 4000 + READY_MS);
  assert.equal(state.speechDetected, false);
});

test("the candidate can answer immediately; an overlay holds READY", () => {
  const ready = reduce(asking(), { type: "tts_end", now: T0 });
  const now = reduce(ready, { type: "answer_now", now: T0 + 300 });
  assert.equal(now.phase, PHASES.LISTENING);
  const held = reduce(ready, { type: "tick", now: T0 + 5000, blocked: true });
  assert.equal(held.phase, PHASES.READY, "a proctor overlay never hands over the turn");
  const stray = reduce(listening(), { type: "answer_now", now: T0 + 100 });
  assert.equal(stray.phase, PHASES.LISTENING);
});

test("silence after speech opens a cancellable 5-second countdown", () => {
  let state = listening();
  state = speak(state, T0 + 3000);
  assert.equal(state.speechDetected, true);

  const early = reduce(state, { type: "tick", now: T0 + 3000 + SILENCE_MS - 500 });
  assert.equal(early.phase, PHASES.LISTENING);

  const confirm = reduce(state, { type: "tick", now: T0 + 3000 + SILENCE_MS });
  assert.equal(confirm.phase, PHASES.CONFIRM);
  assert.equal(confirm.countdownRemaining, COUNTDOWN_MS);
  assert.equal(confirm.countdownReason, "silence");

  const kept = reduce(confirm, { type: "keep_speaking", now: T0 + 9000 });
  assert.equal(kept.phase, PHASES.LISTENING, "tap to keep speaking returns to LISTENING");
  assert.equal(kept.countdownRemaining, 0);
  assert.equal(kept.countdownEndsAt, null);
  assert.equal(kept.speechDetected, true);

  const secondSilence = reduce(kept, { type: "tick", now: T0 + 9000 + SILENCE_MS });
  assert.equal(secondSilence.phase, PHASES.CONFIRM);

  const nearly = reduce(secondSilence, {
    type: "tick",
    now: T0 + 9000 + SILENCE_MS + COUNTDOWN_MS - 1000,
  });
  assert.equal(nearly.phase, PHASES.CONFIRM);
  assert.ok(nearly.countdownRemaining <= 1000);

  const submitted = reduce(secondSilence, {
    type: "tick",
    now: T0 + 9000 + SILENCE_MS + COUNTDOWN_MS,
  });
  assert.equal(submitted.phase, PHASES.SUBMITTING, "countdown expiry submits");
  assert.equal(submitted.countdownReason, "silence");
});

test("no speech for 20 seconds never auto-advances", () => {
  let state = listening();
  state = reduce(state, { type: "tick", now: T0 + NO_SPEECH_MS - 100 });
  assert.equal(state.wakePrompt, false);
  state = reduce(state, { type: "tick", now: T0 + NO_SPEECH_MS });
  assert.equal(state.phase, PHASES.LISTENING);
  assert.equal(state.wakePrompt, true);
  state = reduce(state, { type: "tick", now: T0 + NO_SPEECH_MS + 60000 });
  assert.equal(state.phase, PHASES.LISTENING, "still waiting after a minute without speech");
  assert.equal(reduce(state, { type: "still_here", now: T0 + 90000 }).wakePrompt, false);
});

test("Done submits immediately from LISTENING", () => {
  const state = reduce(listening(), { type: "done", now: T0 + 5000 });
  assert.equal(state.phase, PHASES.SUBMITTING);
  assert.equal(state.countdownReason, "manual");
});

test("three-minute hard cap warns at 2:30 and submits at 3:00", () => {
  let state = listening();
  state = reduce(state, { type: "tick", now: T0 + CAP_WARNING_MS });
  assert.equal(state.phase, PHASES.LISTENING);
  assert.equal(state.capWarning, true);
  state = reduce(state, { type: "tick", now: T0 + HARD_CAP_MS });
  assert.equal(state.phase, PHASES.SUBMITTING);
  assert.equal(state.countdownReason, "cap");
});

test("the answer cap follows the server's time_limit_seconds", () => {
  assert.equal(answerCapMs(QUESTION), HARD_CAP_MS, "default 3:00");
  assert.equal(answerCapMs({ time_limit_seconds: 120 }), 120000);
  assert.equal(capWarningMs({ time_limit_seconds: 120 }), 90000, "warning 30 s before");
  assert.equal(answerCapMs({ time_limit_seconds: 5 }), 30000, "clamped like the server");
  assert.equal(answerCapMs({ time_limit_seconds: 5000 }), 900000);
  assert.equal(answerCapMs({ time_limit_seconds: "x" }), HARD_CAP_MS);
  let state = reduce(initialInterviewState(), {
    type: "question_loaded",
    question: { ...QUESTION, time_limit_seconds: 120 },
    now: T0,
  });
  state = reduce(reduce(state, { type: "tts_end", now: T0 }), { type: "answer_now", now: T0 });
  state = reduce(state, { type: "tick", now: T0 + 90000 });
  assert.equal(state.capWarning, true);
  assert.equal(state.phase, PHASES.LISTENING);
  state = reduce(state, { type: "tick", now: T0 + 120000 });
  assert.equal(state.phase, PHASES.SUBMITTING);
  assert.equal(state.countdownReason, "cap");
});

test("a follow-up question also auto-starts recording after the same 3 s READY", () => {
  let state = reduce(listening(), { type: "done", now: T0 + 2000 });
  state = reduce(state, {
    type: "submitted",
    finished: false,
    question: { ...QUESTION, turn_id: "turn-2", turn_no: 2, kind: "follow_up" },
    now: T0 + 3000,
  });
  assert.equal(state.phase, PHASES.ASKING);
  state = reduce(state, { type: "tts_end", now: T0 + 4000 });
  assert.equal(state.readyEndsAt, T0 + 4000 + READY_MS);
  state = reduce(state, { type: "tick", now: T0 + 4000 + READY_MS });
  assert.equal(state.phase, PHASES.LISTENING);
});

test("a candidate-requested pause stops in IDLE and only the candidate starts ASKING", () => {
  let state = reduce(listening(), { type: "done", now: T0 + 2000 });
  state = reduce(state, {
    type: "submitted",
    finished: false,
    question: { ...QUESTION, turn_id: "turn-2", turn_no: 2, kind: "follow_up" },
    questionCount: 2,
    maxQuestions: 10,
    pause: true,
    now: T0 + 3000,
  });
  assert.equal(state.phase, PHASES.IDLE, "paused between questions");
  assert.equal(state.notice, "answer_saved_paused");
  assert.equal(state.question.turn_id, "turn-2");
  assert.equal(state.speechDetected, false);
  assert.equal(state.answerStartedAt, null);

  state = reduce(state, { type: "start_question", now: T0 + 10000 });
  assert.equal(state.phase, PHASES.ASKING);
  assert.equal(state.question.turn_id, "turn-2");

  const finished = reduce(
    reduce(listening(), { type: "done", now: T0 + 2000 }),
    { type: "submitted", finished: true, now: T0 + 3000 },
  );
  assert.equal(finished.phase, PHASES.FINISHED);
  assert.equal(finished.finished, true);
  assert.equal(finished.question, null);
});

test("submitted is ignored unless the machine is SUBMITTING", () => {
  const state = listening();
  const stray = reduce(state, { type: "submitted", finished: true, now: T0 });
  assert.strictEqual(stray, state);
});

test("deadline helpers use 1-3 day invitations and expire cleanly", () => {
  const now = Date.UTC(2026, 10, 28, 12, 0, 0);
  const threeDays = (now + 3 * 86400 * 1000) / 1000;
  assert.equal(Math.round(deadlineRemaining(threeDays, now) / 86400000), 3);
  assert.equal(formatRemaining(3 * 86400 * 1000), "3d 0h");
  assert.equal(formatRemaining(45 * 60 * 1000), "45m 0s");
  assert.equal(formatRemaining(0), "Expired");

  assert.equal(canStartInterview({ status: "invited", deadline_at: threeDays }, now), true);
  assert.equal(canStartInterview({ status: "submitted", deadline_at: threeDays }, now), false);
  assert.equal(canStartInterview({ status: "invited", deadline_at: now / 1000 - 1 }, now), false);
  // One attempt (IS-07): a started interview is never offered again.
  assert.equal(canStartInterview({ status: "in_progress", deadline_at: threeDays }, now), false);
  assert.equal(canStartInterview({ status: "invited", can_start: false, deadline_at: threeDays }, now), false);
});
