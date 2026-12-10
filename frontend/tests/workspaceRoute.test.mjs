import assert from "node:assert/strict";
import { test } from "node:test";
import {
  jobShareUrl,
  parseWorkspaceRoute,
  publicJobHash,
  publicJobIdFromHash,
  workspaceHash,
} from "../src/workspaceRoute.js";
import { jobHistoryTimeline } from "../src/jobHistoryTimeline.js";
import { assessFaceDetections, describeFaceMatch } from "../src/photoFaceRules.js";

test("workspace routes round-trip and ignore landing anchors (IS-05)", () => {
  assert.deepEqual(parseWorkspaceRoute("#/candidate/jobs"), { workspace: "candidate", section: "jobs", param: "" });
  assert.deepEqual(parseWorkspaceRoute("#/candidate/jobs/abc123"), { workspace: "candidate", section: "jobs", param: "abc123" });
  assert.deepEqual(parseWorkspaceRoute("#/company/applicants/"), { workspace: "company", section: "applicants", param: "" });
  assert.deepEqual(parseWorkspaceRoute("#/admin"), { workspace: "admin", section: "", param: "" });
  for (const hash of ["", "#signin", "#faq", "#candidate-content", "#/p/abc", "#/interview/room/abcdef0123456789", "#/hacker/x"]) {
    assert.equal(parseWorkspaceRoute(hash), null, hash);
  }
  assert.equal(workspaceHash("candidate", "journey", "assess"), "#/candidate/journey/assess");
  assert.equal(workspaceHash("company", "jobs"), "#/company/jobs");
  const odd = workspaceHash("candidate", "jobs", "a b/c");
  assert.deepEqual(parseWorkspaceRoute(odd), { workspace: "candidate", section: "jobs", param: "a b/c" });
});

test("public job links are shareable and parse back (IS-09, IS-11)", () => {
  assert.equal(publicJobHash("job-1"), "#/jobs/job-1");
  assert.equal(publicJobIdFromHash("#/jobs/job-1"), "job-1");
  assert.equal(publicJobIdFromHash("#/jobs/"), null);
  assert.equal(publicJobIdFromHash("#/candidate/jobs/job-1"), null);
  const url = jobShareUrl("job-1", { origin: "https://talentforge.example", pathname: "/", search: "" });
  assert.equal(url, "https://talentforge.example/#/jobs/job-1");
});

test("job history is one newest-first timeline (IS-13)", () => {
  const timeline = jobHistoryTimeline({
    items: [{ revision: 2, created: 300 }, { revision: 1, created: 100 }],
    events: [{ action: "company_job_submitted", created: 200 }],
  });
  assert.deepEqual(timeline.map((entry) => entry.at), [300, 200, 100]);
  assert.deepEqual(jobHistoryTimeline(null), []);
});

test("profile photo rules need one clear, large-enough face (IS-02)", () => {
  const face = (width, score = 0.9) => ({ detection: { box: { width }, score } });
  assert.equal(assessFaceDetections([], 400, 400).reason, "no_face");
  assert.equal(assessFaceDetections([face(120), face(120)], 400, 400).reason, "multiple_faces");
  assert.equal(assessFaceDetections([face(40)], 400, 400).reason, "face_too_small");
  assert.equal(assessFaceDetections([face(120, 0.45)], 400, 400).reason, "unclear");
  assert.equal(assessFaceDetections([face(120)], 400, 400).ok, true);
});

test("face match results are explained in words, not a bare percentage (IS-02)", () => {
  assert.equal(describeFaceMatch(0.3).label, "Strong match");
  assert.equal(describeFaceMatch(0.58).match, true);
  assert.equal(describeFaceMatch(0.65).match, false);
  assert.equal(describeFaceMatch(0.743).label, "No match");
  assert.equal(describeFaceMatch(undefined).match, false);
});
