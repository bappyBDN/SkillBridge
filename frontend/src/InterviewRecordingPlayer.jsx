import { useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { staffError } from "./interviewErrors.js";

function megabytes(bytes) {
  return `${(Number(bytes || 0) / 1_000_000).toFixed(1)} MB`;
}

function clock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function stamp(value) {
  return value ? new Date(Number(value) * 1000).toLocaleString() : "—";
}

/**
 * Plays one recorded piece of the interview. Browser recordings carry no
 * length in the file, so the length is found once (seek far, then back),
 * after which the question list can jump to each question.
 */
function Segment({ segment, chapters, label }) {
  const [src, setSrc] = useState("");
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const videoRef = useRef(null);
  const pendingSeek = useRef(null);
  const fixingDuration = useRef(false);

  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);

  const load = async (seekTo = null) => {
    if (status === "loading") return;
    pendingSeek.current = seekTo;
    setStatus("loading");
    setError("");
    try {
      const blob = await api(segment.url, { responseType: "blob" });
      setSrc(URL.createObjectURL(blob));
      setStatus("ready");
    } catch (e) {
      setError(e?.status === 410
        ? "This video was deleted automatically after its retention period."
        : staffError(e, "The video could not be loaded."));
      setStatus("error");
    }
  };

  const seek = (seconds) => {
    const video = videoRef.current;
    if (!video || status !== "ready") {
      load(seconds);
      return;
    }
    video.currentTime = seconds;
    video.play().catch(() => {});
  };

  const onLoaded = () => {
    const video = videoRef.current;
    if (!video) return;
    if (!Number.isFinite(video.duration)) {
      fixingDuration.current = true;
      video.currentTime = 1e101;
      return;
    }
    if (pendingSeek.current != null) {
      video.currentTime = pendingSeek.current;
      pendingSeek.current = null;
    }
  };

  const onTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !fixingDuration.current) return;
    fixingDuration.current = false;
    video.currentTime = pendingSeek.current ?? 0;
    pendingSeek.current = null;
  };

  return (
    <div className="ai-recording-segment">
      <div className="ai-recording-head">
        <strong>{label}</strong>
        <span className="cr-footnote">
          {clock(segment.duration_ms / 1000)} · {megabytes(segment.bytes)} · started {stamp(segment.started_at)}
        </span>
      </div>
      {status === "ready" ? (
        <video
          ref={videoRef}
          className="ai-recording-video"
          src={src}
          controls
          playsInline
          preload="metadata"
          onLoadedMetadata={onLoaded}
          onTimeUpdate={onTimeUpdate}
        >
          Your browser cannot play this video.
        </video>
      ) : (
        <button type="button" className="btn ghost sm" disabled={status === "loading"} onClick={() => load()}>
          {status === "loading" ? "Loading video…" : `Load video (${megabytes(segment.bytes)})`}
        </button>
      )}
      {error && <p className="ci-error" role="alert">{error}</p>}
      {chapters.length > 0 && (
        <ol className="ai-recording-chapters" aria-label="Jump to a question">
          {chapters.map((chapter) => (
            <li key={`${chapter.segment}-${chapter.turn_no}`}>
              <button type="button" className="cr-text-btn" onClick={() => seek(chapter.at_seconds)}>
                {clock(chapter.at_seconds)} · Q{chapter.turn_no}
              </button>
              <span>{chapter.question}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The interview video for an admin or a company the admin shared it with. */
export default function InterviewRecordingPlayer({ recording, note }) {
  if (!recording) return null;
  const segments = recording.segments || [];
  return (
    <section className="ai-recording" aria-label="Interview video">
      <h3>Interview video</h3>
      {recording.deleted_at ? (
        <p className="cr-muted-box">
          The video was deleted automatically on {stamp(recording.deleted_at)} after its retention period.
        </p>
      ) : !segments.length ? (
        <p className="cr-muted-box">No video was recorded for this interview (camera off, or the browser could not record).</p>
      ) : (
        <>
          <p className="cr-footnote">
            Low-resolution recording of the camera and microphone. It is deleted automatically on{" "}
            <strong>{stamp(recording.delete_after)}</strong>.
            {recording.capped_at ? " The recording reached its size limit, so the end is missing." : ""}
            {note ? ` ${note}` : ""}
          </p>
          {segments.map((segment, index) => (
            <Segment
              key={segment.segment}
              segment={segment}
              label={segments.length > 1 ? `Part ${index + 1}` : "Recording"}
              chapters={(recording.chapters || []).filter((chapter) => chapter.segment === segment.segment)}
            />
          ))}
        </>
      )}
    </section>
  );
}
