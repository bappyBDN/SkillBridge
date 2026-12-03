import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { DICT, useErrorText, useFormat, useLangValue } from "./i18n.js";

const ACCEPT = ".pdf,.docx,.txt,.md";
const MAX_FILES = 3;
const MAX_BYTES = 5_000_000;

const fill = (text, vars = {}) => String(text ?? "").replace(/\{(\w+)\}/g, (_, name) => (vars[name] ?? ""));

/*
 * Upload one or more CVs into an editable draft or a confirmed profile. Each file is
 * read on the server in parallel; extracted values are merged into the form
 * as suggestions and nothing is saved until the candidate presses Save.
 */
export default function CvUpdatePanel({ onSuggestion, draftMode = false, onBusyChange }) {
  const lang = useLangValue();
  const format = useFormat();
  const errorText = useErrorText();
  const P = DICT[lang]?.profileWs || DICT.en.profileWs;
  const tp = (key, vars) => fill(P[key] ?? DICT.en.profileWs[key] ?? key, vars);
  const oneDecimal = { maximumFractionDigits: 1, minimumFractionDigits: 1 };
  const sizeLabel = (bytes) =>
    bytes >= 1_000_000
      ? `${format.number(bytes / 1_000_000, oneDecimal)} MB`
      : `${format.number(Math.max(1, Math.round(bytes / 1000)))} KB`;
  const input = useRef(null);
  const [jobs, setJobs] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [keep, setKeep] = useState(3);
  const [dragging, setDragging] = useState(false);
  const busy = jobs.some((job) => job.state === "reading");

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const loadDocuments = useCallback(() => {
    api("/cv/documents")
      .then((result) => {
        setDocuments(result.documents || []);
        if (result.keep) setKeep(result.keep);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  const setJob = (id, patch) =>
    setJobs((list) => list.map((job) => (job.id === id ? { ...job, ...patch } : job)));

  const uploadFiles = async (fileList) => {
    const files = Array.from(fileList || []).slice(0, MAX_FILES);
    if (!files.length) return;
    const batch = files.map((file, index) => ({
      id: `${Date.now()}-${index}`,
      name: file.name,
      size: file.size,
      file,
      state: "reading",
      started: performance.now(),
      note: "",
    }));
    setJobs(batch);
    await Promise.all(
      batch.map(async (job) => {
        if (!/\.(pdf|docx|txt|md)$/i.test(job.name)) {
          setJob(job.id, { state: "error", note: tp("cv_badType") });
          return;
        }
        if (job.size > MAX_BYTES) {
          setJob(job.id, { state: "error", note: tp("cv_tooBig") });
          return;
        }
        try {
          const form = new FormData();
          form.append("file", job.file);
          if (draftMode) form.append("draft_mode", "true");
          const result = await api("/cv/profile-update", { method: "POST", form });
          const seconds = format.number((performance.now() - job.started) / 1000, oneDecimal);
          onSuggestion?.(result.profile || {}, result);
          setJob(job.id, {
            state: "done",
            note: tp("cv_readIn", {
              how: result.method === "cv_ai" ? tp("cv_readAi") : tp("cv_readOffline"),
              s: seconds,
              n: format.number(result.extraction?.fields_found ?? 0),
            }),
          });
        } catch (error) {
          setJob(job.id, { state: "error", note: errorText(error) || tp("cv_readFailed") });
        }
      }),
    );
    loadDocuments();
  };

  const pick = (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    uploadFiles(files);
  };

  return (
    <section className="portal-panel cv-update" aria-labelledby="cv-update-title">
      <div className="cv-update-head">
        <div>
          <h2 id="cv-update-title">{tp("cv_title")}</h2>
          <p className="muted">{tp("cv_help", { max: format.number(MAX_FILES) })}</p>
        </div>
        <button type="button" className="btn" disabled={busy} aria-busy={busy} onClick={() => input.current?.click()}>
          {busy ? tp("cv_reading") : tp("cv_upload")}
        </button>
      </div>
      <input ref={input} className="cv-update-input" type="file" accept={ACCEPT} multiple onChange={pick} tabIndex={-1} aria-hidden="true" />
      <div
        className={"cv-update-drop" + (dragging ? " over" : "")}
        role="button"
        tabIndex={0}
        aria-label={tp("cv_dropLabel")}
        aria-disabled={busy || undefined}
        onClick={() => !busy && input.current?.click()}
        onKeyDown={(event) => {
          if ((event.key === "Enter" || event.key === " ") && !busy) {
            event.preventDefault();
            input.current?.click();
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (!busy) uploadFiles(event.dataTransfer.files);
        }}
      >
        <strong>{tp("cv_dropTitle")}</strong>
        <span>{tp("cv_dropTypes")}</span>
      </div>

      {jobs.length > 0 && (
        <ul className="cv-update-jobs" aria-live="polite">
          {jobs.map((job) => (
            <li key={job.id} className={"cv-update-job " + job.state}>
              <span className="cv-update-state" aria-hidden="true">
                {job.state === "reading" ? <i className="cv-update-spin" /> : job.state === "done" ? "✓" : "!"}
              </span>
              <div>
                <b>{job.name}</b>
                <small>{job.state === "reading" ? tp("cv_readingSize", { size: sizeLabel(job.size) }) : job.note}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      {jobs.some((job) => job.state === "done") && !busy && (
        <p className="cv-update-hint" role="status">{tp("cv_added")}</p>
      )}

      {documents.length > 0 && (
        <div className="cv-update-docs">
          <span className="muted">{tp("cv_stored", { n: format.number(keep) })}</span>
          <ul>
            {documents.map((doc) => (
              <li key={doc.id}>
                <b>{doc.filename}</b>
                <small>
                  {sizeLabel(doc.size_bytes || 0)}
                  {doc.created ? ` · ${format.date(doc.created)}` : ""}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
