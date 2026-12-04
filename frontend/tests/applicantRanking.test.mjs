import test from "node:test";
import assert from "node:assert/strict";
import { skillMatchSummary, sortApplicants } from "../src/applicantRanking.js";

const assessed = (id, overall, created, extra = {}) => ({
  application_id: id,
  results_shared: true,
  candidate_data_available: true,
  latest_assessment: { overall },
  created,
  ...extra,
});

test("keeps all assessed candidates above unassessed candidates", () => {
  const rows = [
    { application_id: "unassessed-new", results_shared: false, created: 30, profile_skill_matches: ["SQL"] },
    assessed("low-score", 6, 10),
    assessed("high-score", 84, 5),
    { application_id: "unassessed-match", results_shared: false, created: 20, profile_skill_matches: ["SQL"] },
    { application_id: "awaiting-review", results_shared: true, created: 15, latest_assessment: { overall: null } },
  ];
  assert.deepEqual(
    sortApplicants(rows, { sortBy: "overall", selectedSkills: ["SQL"] }).map((row) => row.application_id),
    ["high-score", "low-score", "awaiting-review", "unassessed-new", "unassessed-match"],
  );
  assert.deepEqual(
    sortApplicants(rows, { sortBy: "overall", includeUnassessed: false }).map((row) => row.application_id),
    ["high-score", "low-score", "awaiting-review"],
  );
});

test("sorts verified skill coverage first, then average skill score and application date", () => {
  const rows = [
    assessed("one-of-three", 99, 30, { verified_skill_scores: { React: 95 } }),
    assessed("two-of-three-lower", 80, 20, { verified_skill_scores: { React: 70, SQL: 80 } }),
    assessed("two-of-three-higher", 70, 10, { verified_skill_scores: { React: 90, SQL: 90 } }),
  ];
  assert.deepEqual(
    sortApplicants(rows, { sortBy: "skills", selectedSkills: ["React", "SQL", "Python"] })
      .map((row) => row.application_id),
    ["two-of-three-higher", "two-of-three-lower", "one-of-three"],
  );
});

test("skill toggles recalculate matches and an empty selection falls back to overall marks", () => {
  const sql = assessed("sql", 50, 10, { verified_skill_scores: { SQL: 80 } });
  const python = assessed("python", 90, 20, { verified_skill_scores: { Python: 75 } });
  const unshared = {
    application_id: "unshared",
    results_shared: false,
    verified_skill_scores: { SQL: 100 },
  };
  assert.equal(skillMatchSummary(unshared, ["SQL"]).matched, 0);
  assert.deepEqual(
    sortApplicants([sql, python], { sortBy: "skills", selectedSkills: ["SQL"] }).map((row) => row.application_id),
    ["sql", "python"],
  );
  assert.deepEqual(
    sortApplicants([sql, python], { sortBy: "skills", selectedSkills: ["Python"] }).map((row) => row.application_id),
    ["python", "sql"],
  );
  assert.deepEqual(skillMatchSummary(sql, []), { matched: 0, total: 0, average: 50 });
});

test("supports latest-applied and pipeline-stage ordering and hiding unassessed rows", () => {
  const older = assessed("older", 90, 10, { status: "submitted" });
  const newer = assessed("newer", 50, 20, { status: "submitted" });
  const stageLater = assessed("stage-later", 95, 30, { status: "in_review" });
  const unassessed = { application_id: "unassessed", results_shared: false, created: 40 };
  assert.deepEqual(
    sortApplicants([older, newer, stageLater], { sortBy: "latest" }).map((row) => row.application_id),
    ["stage-later", "newer", "older"],
  );
  assert.deepEqual(
    sortApplicants([stageLater, newer], {
      sortBy: "stage",
      stageOrder: ["submitted", "in_review"],
    }).map((row) => row.application_id),
    ["newer", "stage-later"],
  );
  assert.deepEqual(
    sortApplicants([older, unassessed], { includeUnassessed: false }).map((row) => row.application_id),
    ["older"],
  );
});
