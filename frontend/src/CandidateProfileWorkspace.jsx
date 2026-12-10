import { useEffect, useId, useRef, useState } from "react";
import { api } from "./api.js";
import Avatar from "./Avatar.jsx";
import CvUpdatePanel from "./CvUpdatePanel.jsx";
import { DICT, useErrorText, useFormat, useLangValue, useT } from "./i18n.js";
import { normalizeProject, PROJECT_DEFAULTS, projectsForSave, splitTechnologies } from "./profileFields.js";
import { setUnsavedChanges } from "./unsavedChanges.js";
import { checkProfilePhoto } from "./photoCheck.js";

const SCALAR_FIELDS = ["headline", "phone", "location", "summary", "linkedin", "github", "portfolio"];
const LIST_KEYS = {
  education: (item) => [item.institution, item.degree],
  experience: (item) => [item.company, item.title],
  projects: (item) => [item.name],
  skills: (item) => [item.name],
  certifications: (item) => [item.name, item.issuer],
  achievements: (item) => [item.title],
  languages: (item) => [item.name],
  volunteer: (item) => [item.organization, item.role],
};
const itemKey = (key, item) =>
  LIST_KEYS[key](item || {}).map((part) => String(part || "").trim().toLowerCase()).join("|");

// Fold a newer CV's extraction into the form: fill empty text
// fields, and add list entries that are not already present. Nothing is
// removed, so manual edits survive; the candidate still has to press Save.
function mergeCvSuggestion(current, incoming) {
  const next = { ...current };
  let added = 0;
  for (const field of SCALAR_FIELDS) {
    const value = String(incoming[field] || "").trim();
    if (value && !String(current[field] || "").trim()) {
      next[field] = value;
      added += 1;
    }
  }
  for (const key of Object.keys(LIST_KEYS)) {
    const items = (incoming[key] || []).map((item) =>
      key === "projects"
        ? normalizeProject(item)
        : key === "skills"
          ? { ...DEFAULTS.skills, ...item, status: "claimed" }
          : { ...DEFAULTS[key], ...item },
    );
    const seen = new Set((current[key] || []).map((item) => itemKey(key, item)));
    const fresh = items.filter((item) => {
      const id = itemKey(key, item);
      if (!id.replace(/\|/g, "") || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (fresh.length) {
      next[key] = [...(current[key] || []), ...fresh];
      added += fresh.length;
    }
  }
  return { profile: next, added };
}

const EMPTY_PROFILE = {
  name: "",
  email: "",
  headline: "",
  phone: "",
  location: "",
  summary: "",
  linkedin: "",
  github: "",
  portfolio: "",
  education: [],
  experience: [],
  projects: [],
  skills: [],
  certifications: [],
  achievements: [],
  languages: [],
  references: [],
  volunteer: [],
  preferences: { job_types: [], work_mode: "", locations: [], show_photo_to_employers: false },
};

// Display titles come from i18n (profileWs.sec_<key>); the API reports
// missing sections and completeness by the English title.
const SECTIONS = [
  "personal", "snapshot", "experience", "education", "skills", "preferences",
  "certifications", "projects", "languages", "references", "club", "links",
];

const DEFAULTS = {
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

const normalizeUrl = (value) => {
  const url = String(value || "").trim();
  if (!url) return "";
  return /^https?:\/\//i.test(url) ? url.replace(/^http:/i, "https:") : `https://${url.replace(/^www\./i, "")}`;
};

const fill = (text, vars = {}) => String(text ?? "").replace(/\{(\w+)\}/g, (_, name) => (vars[name] ?? ""));

/** Strings for this workspace in the app language, falling back to English. */
function useProfileStrings() {
  const lang = useLangValue();
  const format = useFormat();
  const P = DICT[lang]?.profileWs || DICT.en.profileWs;
  const EN = DICT.en.profileWs;
  const tp = (key, vars) => fill(P[key] ?? EN[key] ?? key, vars);
  const plural = (key, n) => fill((n === 1 ? P[`${key}_one`] : undefined) ?? P[key] ?? EN[key] ?? key, { n: format.number(n) });
  return { tp, plural, format };
}

function Field({ label, value, onChange, flagged, flagText, type = "text", multiline = false, ...props }) {
  const Control = multiline ? "textarea" : "input";
  const noteId = useId();
  return (
    <label>
      {label}
      <Control
        type={multiline ? undefined : type}
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value)}
        /* Keep the accessible name to the label text; the note is a description. */
        aria-label={flagged ? label : undefined}
        aria-describedby={flagged ? noteId : undefined}
        {...props}
      />
      {flagged && <small className="profile-check-this" id={noteId}>{flagText}</small>}
    </label>
  );
}

const DIRTY_KEY = "candidate-profile";
const snapshotOf = (value) => JSON.stringify(value);

function CandidateProfileWorkspace({ onSaved, onAvatarChanged, ownerKey, draftMode = false }) {
  const { tp, plural, format } = useProfileStrings();
  const t = useT();
  const errorText = useErrorText();
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [baseline, setBaseline] = useState(() => snapshotOf(EMPTY_PROFILE));
  const [method, setMethod] = useState("");
  const [review, setReview] = useState({ low_confidence_fields: [], missing_fields: [] });
  const [completeness, setCompleteness] = useState({ total: 0, sections: {} });
  const [editing, setEditing] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(null);
  const [hasAvatar, setHasAvatar] = useState(false);
  const [avatarUpdated, setAvatarUpdated] = useState(null);
  const [avatarPreview, setAvatarPreview] = useState(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState(null);
  const [cvBusy, setCvBusy] = useState(false);
  const [cvSource, setCvSource] = useState(null);
  const avatarInput = useRef(null);
  const avatarErrorId = useId();

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const result = await api(draftMode ? "/candidate/profile/draft" : "/candidate/profile");
        if (!active) return;
        const data = result.profile || result.draft || {};
        setHasAvatar(!!result.has_avatar);
        setAvatarUpdated(result.avatar_updated || null);
        const loaded = {
          ...EMPTY_PROFILE,
          ...data,
          projects: (data.projects || []).map(normalizeProject),
          skills: (data.skills || []).map((skill) => ({ ...skill, status: "claimed" })),
          preferences: { ...EMPTY_PROFILE.preferences, ...(data.preferences || {}) },
        };
        setProfile(loaded);
        setBaseline(snapshotOf(loaded));
        setMethod(result.method || "");
        setReview(result.extraction || { low_confidence_fields: [], missing_fields: [] });
        setCompleteness(result.completeness || { total: 0, sections: {} });
      } catch (loadError) {
        if (active) setError(loadError);
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, [draftMode]);

  // Unsaved-changes guard (FUNC-12): the app shell asks before navigating
  // away, and the browser asks before a reload or closing the tab.
  const dirty = !loading && snapshotOf(profile) !== baseline;
  useEffect(() => {
    setUnsavedChanges(DIRTY_KEY, dirty);
  }, [dirty]);
  useEffect(() => () => setUnsavedChanges(DIRTY_KEY, false), []);

  useEffect(() => () => {
    if (avatarPreview) URL.revokeObjectURL(avatarPreview);
  }, [avatarPreview]);

  const update = (key, value) => setProfile((old) => ({ ...old, [key]: value }));
  const updateItem = (key, index, field, value) => setProfile((old) => ({
    ...old,
    [key]: old[key].map((item, current) => current === index ? { ...item, [field]: value } : item),
  }));
  const addItem = (key) => update(key, [...(profile[key] || []), { ...DEFAULTS[key] }]);
  const removeItem = (key, index) => update(key, profile[key].filter((_, current) => current !== index));
  // Several CV uploads can resolve back to back; merge against the latest form.
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const applyCvSuggestion = (incoming, result) => {
    const merged = mergeCvSuggestion(profileRef.current, incoming || {});
    const count = merged.added;
    profileRef.current = merged.profile;
    setProfile(merged.profile);
    if (result?.extraction) setReview(result.extraction);
    if (draftMode && result?.document?.id) {
      setMethod(result.method);
      setCvSource({ method: result.method, document_id: result.document.id });
    }
    setError(null);
    setMessage(count ? tp("cvMerged") : tp("cvNothingNew"));
  };

  const refreshAvatar = async () => {
    try {
      await onAvatarChanged?.();
    } catch {
      setAvatarError(tp("avatarRefreshFailed"));
    }
  };

  const selectAvatar = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    setAvatarError(null);
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setAvatarError(tp("avatarType"));
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setAvatarError(tp("avatarSize"));
      return;
    }
    const preview = URL.createObjectURL(file);
    setAvatarPreview(preview);
    setAvatarBusy(true);
    // The photo is what identity verification compares against (IS-02):
    // require one clear face before saving it. If the face model cannot run
    // in this browser the upload continues; the identity check repeats this.
    const check = await checkProfilePhoto(preview).catch(() => null);
    if (check && !check.ok) {
      setAvatarPreview(null);
      URL.revokeObjectURL(preview);
      setAvatarError(new Error(check.message));
      setAvatarBusy(false);
      return;
    }
    const form = new FormData();
    form.append("file", file);
    try {
      const result = await api("/candidate/avatar", { method: "POST", form });
      setHasAvatar(result.has_avatar);
      setAvatarUpdated(result.avatar_updated);
      setAvatarPreview(null);
      setMessage(tp("avatarSaved"));
      await refreshAvatar();
    } catch (uploadError) {
      setAvatarPreview(null);
      setAvatarError(uploadError);
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeAvatar = async () => {
    setAvatarError(null);
    setAvatarBusy(true);
    try {
      const result = await api("/candidate/avatar", { method: "DELETE" });
      setHasAvatar(result.has_avatar);
      setAvatarUpdated(result.avatar_updated);
      setAvatarPreview(null);
      await refreshAvatar();
    } catch (removeError) {
      setAvatarError(removeError);
    } finally {
      setAvatarBusy(false);
    }
  };

  const save = async (confirm = false) => {
    setBusy(true);
    setError(null);
    setMessage("");
    const savedSnapshot = snapshotOf(profile);
    try {
      if (draftMode) {
        const saved = await api("/candidate/profile/draft", { method: "PUT", body: { ...profile, ...cvSource, projects: projectsForSave(profile.projects) } });
        setBaseline(savedSnapshot);
        if (saved.completeness) setCompleteness(saved.completeness);
        if (saved.extraction) setReview(saved.extraction);
        if (confirm) {
          await api("/candidate/profile/confirm", { method: "POST", body: {} });
          setMessage(tp("profileSaved"));
          setUnsavedChanges(DIRTY_KEY, false);
          await onSaved?.();
        } else {
          setMessage(tp("draftSaved"));
        }
      } else {
        const saved = await api("/candidate/profile", { method: "PUT", body: { ...profile, projects: projectsForSave(profile.projects) } });
        setBaseline(savedSnapshot);
        setUnsavedChanges(DIRTY_KEY, false);
        if (saved.completeness) setCompleteness(saved.completeness);
        setMessage(tp("profileSaved"));
        await onSaved?.();
      }
    } catch (saveError) {
      setError(saveError);
    } finally {
      setBusy(false);
    }
  };

  const flagged = (section, field = "") => {
    const targets = {
      personal: ["name", "email", "phone", "location"],
      snapshot: ["headline", "summary"],
      experience: ["experience"],
      education: ["education"],
      skills: ["skills"],
      preferences: ["preferences"],
      certifications: ["certifications"],
      projects: ["projects"],
      languages: ["languages"],
      references: ["references"],
      club: ["achievements", "volunteer"],
      links: ["linkedin", "github", "portfolio"],
    }[section] || [];
    const path = field || targets[0];
    return review.low_confidence_fields.some((entry) =>
      entry === path || entry.startsWith(`${path}[`) || entry.startsWith(`${path}.`) ||
      (!field && targets.some((target) => entry.startsWith(`${target}[`) || entry.startsWith(`${target}.`))),
    );
  };

  const field = (label, value, updateValue, section, key, props = {}) => (
    <Field
      key={key || label}
      label={label}
      value={value}
      onChange={updateValue}
      flagged={flagged(section, key)}
      flagText={tp("checkThis")}
      {...props}
    />
  );

  const itemName = (key, item) =>
    LIST_KEYS[key](item || {}).map((part) => String(part || "").trim()).filter(Boolean).join(" — ") || "—";

  // labelKey selects the singular label (l_*); fields are [name, labelKey, type].
  const collectionEditor = (key, section, labelKey, fields) => {
    const label = tp(labelKey);
    return (
      <div className="profile-list-editor">
        {(profile[key] || []).map((item, index) => (
          <div className="repeat-card" key={`${key}-${index}`}>
            <div className="repeat-top">
              <strong>{label} {format.number(index + 1)}</strong>
              <button
                type="button"
                className="text-danger"
                aria-label={tp("removeItem", { label, n: format.number(index + 1), name: itemName(key, item) })}
                onClick={() => removeItem(key, index)}
              >
                {tp("remove")}
              </button>
            </div>
            <div className="form-grid">
              {fields.map(([name, fieldLabelKey, type]) => field(
                tp(fieldLabelKey),
                item[name],
                (value) => updateItem(key, index, name, value),
                section,
                `${key}[${index}].${name}`,
                { type: type || "text" },
              ))}
            </div>
            {key === "experience" && (
              <>
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={!!item.current}
                    onChange={(event) => updateItem(key, index, "current", event.target.checked)}
                  />
                  {tp("currentRole")}
                </label>
                {field(tp("description"), item.description, (value) => updateItem(key, index, "description", value), section, `${key}[${index}].description`, { multiline: true, rows: 3 })}
              </>
            )}
            {key === "projects" && (
              <>
                {field(tp("technologies"), (item.technologies || []).join(", "), (value) => updateItem(key, index, "technologies", splitTechnologies(value, { keepEmpty: true })), section, `${key}[${index}].technologies`)}
                {field(tp("projectDescription"), item.description, (value) => updateItem(key, index, "description", value), section, `${key}[${index}].description`, { multiline: true, rows: 3, maxLength: 3000 })}
              </>
            )}
            {key === "achievements" && field(tp("description"), item.description, (value) => updateItem(key, index, "description", value), section, `${key}[${index}].description`, { multiline: true, rows: 2 })}
            {key === "volunteer" && field(tp("description"), item.description, (value) => updateItem(key, index, "description", value), section, `${key}[${index}].description`, { multiline: true, rows: 2 })}
          </div>
        ))}
        <button type="button" className="btn ghost sm" onClick={() => addItem(key)}>{tp("addItem", { label: label.toLocaleLowerCase() })}</button>
        {profile[key]?.length === 0 && <p className="empty-inline">{tp("addWhenReady", { label: label.toLocaleLowerCase() })}</p>}
      </div>
    );
  };

  const content = {
    personal: (
      <div className="form-grid">
        {field(tp("f_name"), profile.name, (value) => update("name", value), "personal", "name", { maxLength: 120, autoComplete: "name" })}
        {field(tp("f_email"), profile.email, (value) => update("email", value), "personal", "email", { type: "email", autoComplete: "email" })}
        {field(tp("f_phone"), profile.phone, (value) => update("phone", value), "personal", "phone", { type: "tel", autoComplete: "tel" })}
        {field(tp("f_location"), profile.location, (value) => update("location", value), "personal", "location")}
      </div>
    ),
    snapshot: (
      <>
        {field(tp("f_headline"), profile.headline, (value) => update("headline", value), "snapshot", "headline", { maxLength: 180 })}
        {field(tp("f_summary"), profile.summary, (value) => update("summary", value), "snapshot", "summary", { multiline: true, rows: 4, maxLength: 3000 })}
      </>
    ),
    experience: collectionEditor("experience", "experience", "l_experience", [
      ["title", "f_title"], ["company", "f_company"], ["location", "f_location"],
      ["employment_type", "f_employment_type"], ["start_date", "f_start_date"], ["end_date", "f_end_date"],
    ]),
    education: collectionEditor("education", "education", "l_education", [
      ["institution", "f_institution"], ["degree", "f_degree"], ["field", "f_field"],
      ["start_year", "f_start_year"], ["end_year", "f_end_year"], ["grade", "f_grade"],
    ]),
    skills: (
      <div className="profile-list-editor">
        {(profile.skills || []).map((item, index) => (
          <div className="repeat-card form-grid" key={`skill-${index}`}>
            {field(tp("f_skill"), item.name, (value) => updateItem("skills", index, "name", value), "skills", `skills[${index}].name`)}
            <label>
              {tp("category")}
              <select value={item.category || "Other"} onChange={(event) => updateItem("skills", index, "category", event.target.value)}>
                {["Language", "Frontend", "Backend", "Database", "Tool", "Other"].map((category) => <option key={category}>{category}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="text-danger"
              aria-label={tp("removeSkill", { n: format.number(index + 1), name: item.name || "—" })}
              onClick={() => removeItem("skills", index)}
            >
              {tp("remove")}
            </button>
          </div>
        ))}
        <button type="button" className="btn ghost sm" onClick={() => addItem("skills")}>{tp("addSkill")}</button>
        {profile.skills.length === 0 && <p className="empty-inline">{tp("addSkillHint")}</p>}
      </div>
    ),
    preferences: (
      <>
        <label>
          {tp("workMode")}
          <select value={profile.preferences.work_mode || ""} onChange={(event) => update("preferences", { ...profile.preferences, work_mode: event.target.value })}>
            {["", "Any", "Remote", "Hybrid", "On-site"].map((mode) => <option key={mode} value={mode}>{mode || tp("notSpecified")}</option>)}
          </select>
        </label>
        <fieldset className="preference-options">
          <legend className="sb-sr-only">{tp("jobTypes")}</legend>
          {["Internship", "Full-time", "Part-time", "Contract", "Temporary"].map((type) => (
            <label className="check" key={type}>
              <input
                type="checkbox"
                checked={profile.preferences.job_types.includes(type)}
                onChange={(event) => update("preferences", {
                  ...profile.preferences,
                  job_types: event.target.checked
                    ? [...profile.preferences.job_types, type]
                    : profile.preferences.job_types.filter((item) => item !== type),
                })}
              />
              {type}
            </label>
          ))}
        </fieldset>
        {field(tp("preferredLocations"), profile.preferences.locations.join(", "), (value) => update("preferences", {
          ...profile.preferences,
          locations: value.split(",").map((item) => item.trim()).filter(Boolean),
        }), "preferences", "preferences.locations")}
        <label className="check inline-check">
          <input
            type="checkbox"
            checked={!!profile.preferences.show_photo_to_employers}
            aria-describedby="profile-show-photo-help"
            onChange={(event) => update("preferences", {
              ...profile.preferences,
              show_photo_to_employers: event.target.checked,
            })}
          />
          {tp("showPhoto")}
        </label>
        <small className="muted" id="profile-show-photo-help">{tp("showPhotoHelp")}</small>
      </>
    ),
    certifications: collectionEditor("certifications", "certifications", "l_certifications", [
      ["name", "f_certification"], ["issuer", "f_issuer"],
      ["issue_date", "f_issue_date"], ["expiry_date", "f_expiry_date"],
      ["credential_id", "f_credential_id"], ["credential_url", "f_credential_url"],
    ]),
    projects: collectionEditor("projects", "projects", "l_projects", [
      ["name", "f_project_title"], ["url", "f_url", "url"],
      ["start_date", "f_start_date"], ["end_date", "f_end_date"],
    ]),
    languages: collectionEditor("languages", "languages", "l_languages", [["name", "f_language"], ["proficiency", "f_proficiency"]]),
    references: collectionEditor("references", "references", "l_references", [
      ["name", "f_ref_name"], ["relationship", "f_relationship"], ["email", "f_ref_email", "email"], ["phone", "f_phone", "tel"],
    ]),
    club: (
      <>
        <h3>{tp("clubsHeading")}</h3>
        {collectionEditor("achievements", "club", "l_achievements", [["title", "f_achievement_title"], ["date", "f_date"]])}
        <h3>{tp("volunteerHeading")}</h3>
        {collectionEditor("volunteer", "club", "l_volunteer", [
          ["organization", "f_organization"], ["role", "f_role"], ["start_date", "f_start_date"], ["end_date", "f_end_date"],
        ])}
      </>
    ),
    links: (
      <div className="form-grid">
        {field(tp("f_linkedin"), profile.linkedin, (value) => update("linkedin", value), "links", "linkedin", { type: "url", placeholder: "https://linkedin.com/in/..." })}
        {field(tp("f_github"), profile.github, (value) => update("github", value), "links", "github", { type: "url", placeholder: "https://github.com/..." })}
        {field(tp("f_portfolio"), profile.portfolio, (value) => update("portfolio", value), "links", "portfolio", { type: "url", placeholder: "https://..." })}
      </div>
    ),
  };

  const summary = (key) => {
    if (key === "personal") return profile.name || profile.email || tp("sum_personal");
    if (key === "snapshot") return profile.headline || profile.summary || tp("sum_snapshot");
    if (key === "experience") return plural("sum_experience", profile.experience.length);
    if (key === "education") return plural("sum_education", profile.education.length);
    if (key === "skills") return plural("sum_skills", profile.skills.length);
    if (key === "preferences") return profile.preferences.work_mode || tp("sum_preferences");
    if (key === "certifications") return plural("sum_certifications", profile.certifications.length);
    if (key === "projects") return plural("sum_projects", profile.projects.length);
    if (key === "languages") return plural("sum_languages", profile.languages.length);
    if (key === "references") return profile.references.length ? plural("sum_references", profile.references.length) : tp("sum_referencesEmpty");
    if (key === "club") {
      const total = profile.achievements.length + profile.volunteer.length;
      return total ? plural("sum_club", total) : tp("sum_clubEmpty");
    }
    return [profile.linkedin, profile.github, profile.portfolio].filter(Boolean).length
      ? tp("sum_links")
      : tp("sum_linksEmpty");
  };

  const preview = (key) => {
    if (key === "personal") return <p>{[profile.name, profile.email, profile.phone, profile.location].filter(Boolean).join(" · ") || summary(key)}</p>;
    if (key === "snapshot") return <p>{profile.summary || summary(key)}</p>;
    if (key === "experience") return profile.experience.length
      ? profile.experience.map((item, index) => <p key={`experience-preview-${index}`}><strong>{item.title}</strong>{item.company && ` · ${item.company}`}{item.start_date && ` · ${item.start_date}–${item.current ? tp("present") : item.end_date || ""}`}</p>)
      : <p>{summary(key)}</p>;
    if (key === "education") return profile.education.length
      ? profile.education.map((item, index) => <p key={`education-preview-${index}`}><strong>{item.degree || tp("education")}</strong>{item.institution && ` · ${item.institution}`}{item.end_year && ` · ${item.end_year}`}</p>)
      : <p>{summary(key)}</p>;
    if (key === "skills") {
      const groups = profile.skills.reduce((all, item) => {
        const category = item.category || "Other";
        all[category] = [...(all[category] || []), item.name];
        return all;
      }, {});
      return Object.keys(groups).length
        ? Object.entries(groups).map(([category, names]) => <p key={`skill-group-${category}`}><strong>{category}</strong> · {names.join(", ")}</p>)
        : <p>{summary(key)}</p>;
    }
    if (key === "preferences") return <p>{[
      profile.preferences.work_mode,
      ...profile.preferences.job_types,
      ...profile.preferences.locations,
    ].filter(Boolean).join(" · ") || summary(key)}</p>;
    if (key === "certifications") return profile.certifications.length
      ? profile.certifications.map((item, index) => <p key={`cert-preview-${index}`}><strong>{item.name}</strong>{item.issuer && ` · ${item.issuer}`}</p>)
      : <p>{summary(key)}</p>;
    if (key === "projects") return profile.projects.length
      ? profile.projects.map((item, index) => <p className="profile-project-preview" key={`project-preview-${index}`}>
        <strong>{item.name || tp("untitledProject")}</strong>
        {(item.start_date || item.end_date) && <> · {[item.start_date, item.end_date].filter(Boolean).join(" – ")}</>}
        {item.url && <> · <a href={normalizeUrl(item.url)} target="_blank" rel="noreferrer">{tp("projectLink")}</a></>}
        {splitTechnologies(item.technologies).length > 0 && <><br /><small>{splitTechnologies(item.technologies).join(", ")}</small></>}
        {item.description && <><br /><small>{item.description}</small></>}
      </p>)
      : <p>{summary(key)}</p>;
    if (key === "languages") return profile.languages.length
      ? <p>{profile.languages.map((item) => [item.name, item.proficiency].filter(Boolean).join(" — ")).join(" · ")}</p>
      : <p>{summary(key)}</p>;
    if (key === "references") return profile.references.length
      ? <p>{profile.references.map((item) => [item.name, item.relationship].filter(Boolean).join(" — ")).join(" · ")}</p>
      : <p>{summary(key)}</p>;
    if (key === "club") {
      const entries = [
        ...profile.achievements.map((item) => item.title),
        ...profile.volunteer.map((item) => [item.role, item.organization].filter(Boolean).join(" — ")),
      ].filter(Boolean);
      return entries.length ? <p>{entries.join(" · ")}</p> : <p>{summary(key)}</p>;
    }
    const links = [
      ["LinkedIn", profile.linkedin],
      ["GitHub", profile.github],
      ["Portfolio", profile.portfolio],
    ].filter(([, url]) => url);
    return links.length
      ? <p>{links.map(([label, url]) => <a className="profile-social-link" key={label} href={normalizeUrl(url)} target="_blank" rel="noreferrer">{label}</a>)}</p>
      : <p>{summary(key)}</p>;
  };

  if (loading) return <div className="portal-panel" role="status">{tp("loading")}</div>;

  return (
    <div className="profile-layout">
      <aside className="profile-side-card">
        <input
          ref={avatarInput}
          className="avatar-file-input"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={selectAvatar}
          tabIndex={-1}
          aria-hidden="true"
        />
        <button
          type="button"
          className="avatar-circle avatar-trigger"
          aria-label={hasAvatar ? tp("avatarChange") : tp("avatarUpload")}
          aria-describedby={avatarError ? avatarErrorId : undefined}
          disabled={avatarBusy}
          onClick={() => avatarInput.current?.click()}
        >
          <Avatar
            name={profile.name}
            hasAvatar={hasAvatar}
            updated={avatarUpdated}
            ownerKey={ownerKey || profile.email}
            previewUrl={avatarPreview}
            className="profile-avatar-image"
          />
        </button>
        <div className="avatar-controls">
          <button
            type="button"
            className="btn ghost sm"
            disabled={avatarBusy}
            aria-busy={avatarBusy}
            aria-describedby={avatarError ? avatarErrorId : undefined}
            onClick={() => avatarInput.current?.click()}
          >
            {avatarBusy ? tp("avatarSaving") : hasAvatar ? tp("changePhoto") : tp("uploadPhoto")}
          </button>
          {hasAvatar && (
            <button type="button" className="text-danger" disabled={avatarBusy} aria-label={tp("removePhoto")} onClick={removeAvatar}>
              {tp("remove")}
            </button>
          )}
          {avatarError && <p className="err" role="alert" id={avatarErrorId}>{errorText(avatarError)}</p>}
        </div>
        <h2>{profile.name || tp("candidateProfile")}</h2>
        <p className="muted">{profile.headline || tp("addHeadline")}</p>
        <div className="completion-row"><span>{tp("completeness")}</span><strong>{format.number(completeness.total)}%</strong></div>
        <div
          className="completion-track"
          role="progressbar"
          aria-label={tp("completeness")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Number(completeness.total) || 0}
        >
          <span style={{ width: `${completeness.total}%` }} />
        </div>
        <div className="profile-mini-stat"><strong>{format.number(profile.skills.length)}</strong><span>{tp("statSkills")}</span></div>
        <div className="profile-mini-stat"><strong>{format.number(profile.experience.length)}</strong><span>{tp("statExperience")}</span></div>
        <div className="profile-mini-stat"><strong>{format.number(profile.projects.length)}</strong><span>{tp("statProjects")}</span></div>
        <p className="muted">{tp("selfReported")}</p>
      </aside>
      <form className="profile-editor" onSubmit={(event) => event.preventDefault()}>
        <CvUpdatePanel draftMode={draftMode} onSuggestion={applyCvSuggestion} onBusyChange={setCvBusy} />
        {error && <p className="err" role="alert">{errorText(error)}</p>}
        {message && <p className="success-note" role="status">{message}</p>}
        {draftMode && method.startsWith("cv") && (
          <p className="cv-profile-banner">{tp("cvBanner")}</p>
        )}
        {SECTIONS.map((key) => {
          // The API reports missing sections and completeness by English title.
          const apiTitle = DICT.en.profileWs[`sec_${key}`];
          const title = tp(`sec_${key}`);
          const sectionMissing = review.missing_fields.includes(apiTitle);
          const isFlagged = sectionMissing || flagged(key);
          const pct = completeness.sections[apiTitle] ?? 0;
          const panelId = `profile-section-${key}`;
          return (
            <section className="portal-panel profile-section-card" key={key} aria-labelledby={`${panelId}-title`}>
              <div className="profile-section-heading">
                <div>
                  <h2 id={`${panelId}-title`}>{title} <span className="profile-section-pct">{format.number(pct)}%</span></h2>
                  <div className="profile-section-preview">{preview(key)}</div>
                  {isFlagged && <small className="profile-check-this">{tp("checkThis")}</small>}
                </div>
                <button
                  type="button"
                  className="btn ghost sm"
                  aria-expanded={editing === key}
                  aria-controls={editing === key ? panelId : undefined}
                  onClick={() => setEditing(editing === key ? "" : key)}
                >
                  {editing === key ? tp("done") : tp("edit")}
                </button>
              </div>
              {editing === key && <div className="profile-section-fields" id={panelId}>{content[key]}</div>}
            </section>
          );
        })}
        <div className="profile-savebar">
          <span className="muted">
            {dirty && <strong className="profile-unsaved">{t("unsavedChangesBadge")} · </strong>}
            {draftMode ? tp("privateUntilSaved") : tp("saveWhenDone")}
          </span>
          {draftMode && (
            <button type="button" className="btn ghost" disabled={busy || cvBusy || avatarBusy} aria-busy={busy} onClick={() => save(false)}>
              {busy ? tp("saving") : tp("saveDraft")}
            </button>
          )}
          <button type="button" className="btn" disabled={busy || cvBusy || avatarBusy} aria-busy={busy} onClick={() => save(draftMode)}>
            {busy ? tp("saving") : tp("saveProfile")}
          </button>
        </div>
      </form>
    </div>
  );
}

export default CandidateProfileWorkspace;
