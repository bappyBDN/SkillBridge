/**
 * Project entries on the candidate profile. Field names follow the
 * experience entries the CV extraction already uses (description,
 * technologies, start_date, end_date) so nothing typed by the candidate is
 * dropped between load, edit and save.
 */
export const PROJECT_DEFAULTS = { name: "", url: "", description: "", role: "", technologies: [], start_date: "", end_date: "" };

export function splitTechnologies(value, { keepEmpty = false } = {}) {
  const parts = Array.isArray(value) ? value.map(String) : String(value || "").split(",");
  const cleaned = keepEmpty ? parts.map((part) => part.replace(/^\s+/, "")) : parts.map((part) => part.trim()).filter(Boolean);
  return cleaned;
}

/** Normalise one project for the form; unknown extra fields are kept. */
export function normalizeProject(item) {
  const source = item && typeof item === "object" ? item : {};
  const { project_url, ...rest } = source;
  return {
    ...PROJECT_DEFAULTS,
    ...rest,
    name: String(source.name || ""),
    url: String(source.url || project_url || ""),
    description: String(source.description || ""),
    role: String(source.role || ""),
    technologies: splitTechnologies(source.technologies),
    start_date: String(source.start_date || ""),
    end_date: String(source.end_date || ""),
  };
}

/** Clean projects for saving: trims text and removes empty technologies. */
export function projectsForSave(projects) {
  return (projects || []).map((item) => {
    const project = normalizeProject(item);
    return {
      ...project,
      name: project.name.trim(),
      url: project.url.trim(),
      description: project.description.trim(),
      start_date: project.start_date.trim(),
      end_date: project.end_date.trim(),
    };
  });
}

/** Empty entry of each repeatable profile section; also the fields the API accepts. */
export const ITEM_DEFAULTS = {
  education: { institution: "", degree: "", field: "", location: "", start_year: "", end_year: "", grade: "", details: "" },
  experience: { company: "", title: "", location: "", employment_type: "", start_date: "", end_date: "", current: false, duration_months: 0, description: "", achievements: [], technologies: [] },
  projects: PROJECT_DEFAULTS,
  skills: { name: "", category: "Other", status: "claimed" },
  certifications: { name: "", issuer: "", issue_date: "", expiry_date: "", credential_id: "", credential_url: "" },
  achievements: { title: "", description: "", date: "" },
  languages: { name: "", proficiency: "" },
  references: { name: "", relationship: "", email: "", phone: "" },
  volunteer: { organization: "", role: "", start_date: "", end_date: "", description: "" },
};

/** What identifies an entry, for duplicates and for the "Remove" button label. */
export const LIST_KEYS = {
  education: (item) => [item.institution, item.degree],
  experience: (item) => [item.company, item.title],
  projects: (item) => [item.name],
  skills: (item) => [item.name],
  certifications: (item) => [item.name, item.issuer],
  achievements: (item) => [item.title],
  languages: (item) => [item.name],
  references: (item) => [item.name, item.relationship],
  volunteer: (item) => [item.organization, item.role],
};

export const itemKey = (key, item) =>
  (LIST_KEYS[key] || (() => []))(item || {}).map((part) => String(part || "").trim().toLowerCase()).join("|");

const TEXT_FIELDS = ["name", "email", "headline", "phone", "location", "summary", "linkedin", "github", "portfolio"];
const PREFERENCE_DEFAULTS = { job_types: [], work_mode: "", locations: [], show_photo_to_employers: false };

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** One value shaped like its default: text stays text, lists stay lists, and so on. */
function coerce(value, fallback) {
  if (Array.isArray(fallback)) {
    return Array.isArray(value) ? value.map((part) => String(part ?? "").trim()).filter(Boolean) : [];
  }
  if (typeof fallback === "boolean") return Boolean(value);
  if (typeof fallback === "number") {
    const number = Math.round(Number(value));
    return Number.isFinite(number) && number > 0 ? number : 0;
  }
  return value === null || value === undefined ? "" : String(value);
}

/** Only the fields in ``defaults``, each in the shape the API expects. */
function pickFields(source, defaults) {
  const out = {};
  for (const [field, fallback] of Object.entries(defaults)) out[field] = coerce(source?.[field], fallback);
  return out;
}

/**
 * The body for saving the profile (IS-09). The profile API refuses unknown
 * fields, and what the page loaded carries read-only extras such as the
 * ``updated`` timestamp, so only the editable fields are sent.
 */
export function profileForSave(profile) {
  const source = isObject(profile) ? profile : {};
  const body = {};
  for (const field of TEXT_FIELDS) body[field] = coerce(source[field], "");
  for (const [key, defaults] of Object.entries(ITEM_DEFAULTS)) {
    const items = (Array.isArray(source[key]) ? source[key] : []).filter(isObject);
    body[key] = items.map((item) => {
      const clean = pickFields(key === "projects" ? normalizeProject(item) : item, defaults);
      if (key === "skills") clean.status = "claimed";
      if (key === "projects") {
        for (const field of ["name", "url", "description", "role", "start_date", "end_date"]) clean[field] = clean[field].trim();
      }
      return clean;
    });
  }
  body.preferences = pickFields(isObject(source.preferences) ? source.preferences : {}, PREFERENCE_DEFAULTS);
  return body;
}

/** Whether the profile already holds anything a new CV would replace. */
export function hasProfileDetails(profile) {
  const source = isObject(profile) ? profile : {};
  if (["headline", "phone", "location", "summary", "linkedin", "github", "portfolio"]
    .some((field) => String(source[field] || "").trim())) return true;
  return Object.keys(ITEM_DEFAULTS).some((key) => Array.isArray(source[key]) && source[key].length > 0);
}

/** One section's entries from a CV extraction, shaped for the form and without duplicates. */
function cvEntries(key, incoming) {
  const seen = new Set();
  return (Array.isArray(incoming) ? incoming : []).filter(isObject).map((item) => (
    key === "projects"
      ? normalizeProject(item)
      : key === "skills"
        ? { ...ITEM_DEFAULTS.skills, ...item, status: "claimed" }
        : { ...ITEM_DEFAULTS[key], ...item }
  )).filter((item) => {
    const id = itemKey(key, item);
    if (!id.replace(/\|/g, "") || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * The profile form after a new CV (IS-08): everything a CV describes is
 * replaced by the new CV's details; nothing from the previous CV is kept or
 * merged. Job preferences are the candidate's own settings, not CV content,
 * so they stay. The result is unsaved until the candidate presses Save.
 */
export function profileFromCv(current, incoming) {
  const source = isObject(incoming) ? incoming : {};
  const base = isObject(current) ? current : {};
  const next = { ...base };
  for (const field of ["headline", "phone", "location", "summary", "linkedin", "github", "portfolio"]) {
    next[field] = String(source[field] || "").trim();
  }
  next.name = String(source.name || "").trim() || String(base.name || "");
  next.email = String(source.email || "").trim() || String(base.email || "");
  for (const key of Object.keys(ITEM_DEFAULTS)) next[key] = cvEntries(key, source[key]);
  return next;
}
