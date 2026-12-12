import test from "node:test";
import assert from "node:assert/strict";
import {
  hasProfileDetails, itemKey, LIST_KEYS, profileForSave, profileFromCv,
} from "../src/profileFields.js";

test("save body drops read-only fields such as updated (IS-09)", () => {
  const body = profileForSave({
    name: "Rafi", headline: "QA", updated: 1765500000, user_id: 7,
    skills: [{ name: "SQL", category: "Data", status: "verified", id: "x" }],
    references: [{ name: "Mina", relationship: "Manager", note: "extra" }],
    preferences: { work_mode: "Remote", job_types: ["Full-time"], extra: true },
  });
  assert.equal("updated" in body, false);
  assert.equal("user_id" in body, false);
  assert.deepEqual(body.skills, [{ name: "SQL", category: "Data", status: "claimed" }]);
  assert.deepEqual(body.references, [{ name: "Mina", relationship: "Manager", email: "", phone: "" }]);
  assert.deepEqual(body.preferences, { job_types: ["Full-time"], work_mode: "Remote", locations: [], show_photo_to_employers: false });
  assert.deepEqual(body.education, []);
});

test("every list section, references included, has an identity (IS-03)", () => {
  assert.ok(LIST_KEYS.references);
  assert.equal(itemKey("references", { name: "Mina ", relationship: "Manager" }), "mina|manager");
  assert.equal(itemKey("unknown", { name: "x" }), "");
});

test("a new CV replaces the old CV details instead of merging (IS-08)", () => {
  const current = {
    name: "Rafi", email: "r@example.com", headline: "Old headline", summary: "Old summary",
    skills: [{ name: "Java" }], experience: [{ company: "Old Co", title: "Dev" }],
    preferences: { work_mode: "Remote" },
  };
  const next = profileFromCv(current, {
    headline: "New headline",
    skills: [{ name: "SQL" }, { name: "sql" }],
    experience: [{ company: "New Co", title: "QA" }],
  });
  assert.equal(next.headline, "New headline");
  assert.equal(next.summary, "");
  assert.deepEqual(next.skills.map((s) => s.name), ["SQL"]);
  assert.deepEqual(next.experience.map((e) => e.company), ["New Co"]);
  assert.equal(next.name, "Rafi");
  assert.deepEqual(next.preferences, { work_mode: "Remote" });
});

test("asking before replacing only when there is something to replace", () => {
  assert.equal(hasProfileDetails({ name: "Rafi", email: "r@example.com" }), false);
  assert.equal(hasProfileDetails({ skills: [{ name: "SQL" }] }), true);
  assert.equal(hasProfileDetails({ summary: "Hi" }), true);
});
