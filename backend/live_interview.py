"""Built-in live 1-on-1 interview room (WebRTC + WebSocket signaling).

A company that shortlisted a candidate can choose "Built-in live video
interview" instead of an external Zoom link. The recruiter who schedules it is
the INTERVIEWER; the applicant is the CANDIDATE. Nobody else can join.

What runs where (zero third-party cost):

* Video, audio and screen sharing are peer-to-peer WebRTC between the two
  browsers (public STUN by default; ``LIVE_INTERVIEW_ICE_SERVERS`` can add a
  TURN server). Media never passes through this server and is never recorded.
* This module is the signaling server: one WebSocket per participant at
  ``/api/live-interviews/{id}/ws``. It relays SDP/ICE messages, persists every
  finalized transcript line and every proctoring alert, and forwards alerts to
  the interviewer only.
* Speech-to-text works like the Voice AI interview: each browser records its
  own microphone (MediaRecorder), cuts it into one clip per spoken phrase and
  uploads it to ``POST .../speech``; the server transcribes it with Groq
  Whisper (``ai_interview._transcribe``, ``GROQ_STT_MODEL``, default
  whisper-large-v3-turbo) and never stores the audio. The browser's Web Speech
  API only shows live captions and is the fallback text when Whisper is not
  configured or fails. The server tags each line with the speaker's role from
  the authenticated user; a client can never claim to be the other participant.

Product rules (AGENTS.md):

* Proctoring alerts are advisory observations for the human interviewer. They
  never score, fail or reject a candidate; the summary label is
  High trust / Medium / Needs review, computed by ``interview_integrity``.
* No emotion, personality or demographic inference: the browser reports only
  face count, head pose / gaze direction and tab/window focus.
* The candidate sees and accepts a notice (camera, microphone, transcript,
  alerts shown to the interviewer) before a join ticket is issued.

State is in the database; the in-memory hub only holds the open sockets, so a
deployment must route both participants of a room to the same worker (the
default ``WEB_CONCURRENCY=1`` does).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import time
import unicodedata
import uuid
from typing import Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

import interview_integrity as INTEGRITY
import main

router = APIRouter(tags=["live-interview"])
log = logging.getLogger("skillbridge.live_interview")

INTERVIEWER = "INTERVIEWER"
CANDIDATE = "CANDIDATE"
ROLES = (INTERVIEWER, CANDIDATE)
KIND_FOR_ROLE = {INTERVIEWER: "QUESTION", CANDIDATE: "ANSWER"}

ACTIVE_STATUSES = ("scheduled", "live")
# v2: speech is transcribed on the server (Groq Whisper) instead of only in the browser.
CONSENT_VERSION = "live-interview-v2"
LANGUAGES = ("en-US", "bn-BD")

TICKET_TTL_SECONDS = 120
MAX_TEXT_CHARS = 2000
MAX_INTERIM_CHARS = 600
MAX_TRANSCRIPT_ENTRIES = 3000
MAX_SPEECH_BYTES = 3_000_000       # one phrase clip (~30 s of Opus is ~120 KB)
MAX_SPEECH_MS = 60_000
SPEECH_RATE_LIMIT = 400            # clips per participant per hour
# Whisper invents these on near-silent clips; ignored unless the browser heard them too.
WHISPER_PHANTOMS = {
    "thank you", "thank you.", "thanks for watching", "thanks for watching!", "thank you for watching",
    "you", "bye", "bye.", ".", "subtitles by the amara.org community", "so", "okay.",
}
MAX_PROCTOR_EVENTS = 400
MAX_MESSAGE_BYTES = 64 * 1024
PROCTOR_COOLDOWN_SECONDS = 15
# How far back a client may date an event (it measures the delay itself, on
# its own monotonic clock, so client/server clock skew never matters).
MAX_EVENT_AGE_MS = 30 * 60 * 1000

# Browser-reported observations the candidate client may send. Severity is
# always recomputed on the server (interview_integrity.evaluate_event).
PROCTOR_TYPES = (
    "tab_hidden", "window_blur", "tab_visible", "window_blur_end",
    "face_absent", "multiple_faces",
    "head_turned", "gaze_away", "camera_lost", "camera_analysis_unavailable",
)
# "Away" episodes: the candidate left the interview tab / window, then came back.
# Every leave is recorded (no cooldown) and its return is recorded too, so the
# interviewer sees when the candidate left, when they returned and for how long.
RETURN_FOR = {"tab_hidden": "tab_visible", "window_blur": "window_blur_end"}
RETURN_TYPES = tuple(RETURN_FOR.values())
EPISODE_TYPES = tuple(RETURN_FOR) + RETURN_TYPES
ALERT_MESSAGES = {
    "tab_hidden": "Candidate left the interview tab (switched tabs or minimised the browser)",
    "window_blur": "Candidate left the interview window (another app or window was focused)",
    "tab_visible": "Candidate returned to the interview tab",
    "window_blur_end": "Candidate returned to the interview window",
    "face_absent": "No face detected on the candidate's camera",
    "multiple_faces": "Multiple faces detected on the candidate's camera",
    "head_turned": "Candidate looking away from the screen",
    "gaze_away": "Candidate looking away from the screen",
    "camera_lost": "Candidate's camera stopped",
    "camera_analysis_unavailable": "On-device camera analysis is unavailable for this candidate",
}
ADVISORY_NOTE = (
    "Advisory browser observations for the interviewer. They can have innocent causes "
    "(lighting, notes, a second monitor, accessibility tools) and never score, fail or "
    "reject a candidate."
)

SCHEMA = [
    """CREATE TABLE IF NOT EXISTS live_interviews(
        id TEXT PRIMARY KEY, application_id TEXT NOT NULL, company_id TEXT NOT NULL,
        job_id TEXT NOT NULL, candidate_id INTEGER NOT NULL, interviewer_id INTEGER NOT NULL,
        scheduled_at TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT 'en-US', status TEXT NOT NULL DEFAULT 'scheduled',
        consent_version TEXT, candidate_consent_at REAL,
        started_at REAL, ended_at REAL, ended_by INTEGER,
        integrity_json TEXT NOT NULL DEFAULT '{}', content_purged_at REAL,
        created_at REAL NOT NULL, updated_at REAL NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS live_interview_transcripts(
        id TEXT PRIMARY KEY, interview_id TEXT NOT NULL, role TEXT NOT NULL,
        kind TEXT NOT NULL, text TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'en-US',
        created_at REAL NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS live_interview_proctor_events(
        id TEXT PRIMARY KEY, interview_id TEXT NOT NULL, type TEXT NOT NULL,
        severity TEXT NOT NULL, duration_ms REAL NOT NULL DEFAULT 0,
        detail TEXT NOT NULL DEFAULT '{}', review_status TEXT NOT NULL DEFAULT 'unreviewed',
        created_at REAL NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS idx_live_interviews_application ON live_interviews(application_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_live_interviews_candidate ON live_interviews(candidate_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_live_transcripts_interview ON live_interview_transcripts(interview_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_live_proctor_interview ON live_interview_proctor_events(interview_id, created_at)",
]


def _columns(table: str) -> set:
    if main.DATABASE_URL:
        rows = main.allr("SELECT column_name FROM information_schema.columns "
                         "WHERE table_schema=current_schema() AND table_name=?", (table,))
        return {row["column_name"] for row in rows}
    return {row["name"] for row in main.allr(f"PRAGMA table_info({table})")}


def ensure_schema() -> None:
    for statement in SCHEMA:
        main.run(statement)
    # Where a line's text came from: 'whisper' (server) or 'browser' (Web Speech API).
    if "source" not in _columns("live_interview_transcripts"):
        main.run("ALTER TABLE live_interview_transcripts ADD COLUMN source TEXT NOT NULL DEFAULT 'browser'")
    # Transcription is a room setting only the interviewer can change (IS-16).
    if "transcription_enabled" not in _columns("live_interviews"):
        main.run("ALTER TABLE live_interviews ADD COLUMN transcription_enabled INTEGER NOT NULL DEFAULT 1")


ensure_schema()


# --------------------------------------------------------------------------- helpers
def _now() -> float:
    return time.time()


def _json(value, fallback):
    try:
        return json.loads(value) if value else fallback
    except (TypeError, ValueError):
        return fallback


def retention_days() -> int:
    try:
        return max(1, int(os.getenv("LIVE_INTERVIEW_RETENTION_DAYS", "90")))
    except ValueError:
        return 90


def server_transcription() -> bool:
    """True when speech clips can be transcribed by Groq Whisper on the server."""
    if os.getenv("LIVE_INTERVIEW_SERVER_STT", "1").strip().lower() in ("0", "false", "no", "off"):
        return False
    try:
        from ai_providers import get_provider_keys
        return bool(get_provider_keys("groq"))
    except Exception:
        return False


def ice_servers() -> List[dict]:
    """STUN (and optional TURN) servers handed to both browsers.

    Configured server-side so TURN credentials can be added without a frontend
    rebuild. Invalid JSON falls back to Google's free public STUN server.
    """
    default = [{"urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"]}]
    raw = os.getenv("LIVE_INTERVIEW_ICE_SERVERS", "").strip()
    if not raw:
        return default
    servers = _json(raw, None)
    if not isinstance(servers, list) or not all(isinstance(s, dict) and s.get("urls") for s in servers):
        log.warning("LIVE_INTERVIEW_ICE_SERVERS is not a JSON list of {urls: ...}; using public STUN")
        return default
    return servers


def _load(interview_id: str) -> dict:
    row = main.one("SELECT * FROM live_interviews WHERE id=?", (str(interview_id)[:64],))
    if not row:
        raise HTTPException(404, "Interview room not found")
    return dict(row)


def _role_for(user: dict, interview: dict) -> str:
    """INTERVIEWER or CANDIDATE, or 404 (a stranger learns nothing)."""
    if int(user["id"]) == int(interview["candidate_id"]):
        app_row = main.one("SELECT status FROM applications WHERE id=?", (interview["application_id"],))
        if not app_row or app_row["status"] == "withdrawn":
            raise HTTPException(404, "Interview room not found")
        return CANDIDATE
    if int(user["id"]) == int(interview["interviewer_id"]):
        import enterprise as ent
        try:
            company = ent.company_for_access(user)
            ent.require_company_permission(user, company, "owner", "recruiter", "hiring_manager")
        except HTTPException:
            raise HTTPException(404, "Interview room not found")
        if company["id"] != interview["company_id"]:
            raise HTTPException(404, "Interview room not found")
        return INTERVIEWER
    raise HTTPException(404, "Interview room not found")


def _valid_id(value) -> Optional[str]:
    """A client-generated 32-hex id (makes resends after a reconnect idempotent)."""
    text = str(value or "").strip().lower()
    return text if len(text) == 32 and all(c in "0123456789abcdef" for c in text) else None


def _occurred_at(now: float, ago_ms) -> float:
    """When the event happened: server receive time minus the client-measured delay."""
    try:
        ago = float(ago_ms or 0)
    except (TypeError, ValueError):
        ago = 0.0
    if ago != ago:  # NaN
        ago = 0.0
    return now - max(0.0, min(ago, MAX_EVENT_AGE_MS)) / 1000.0


def _duration_text(duration_ms) -> str:
    seconds = max(0, int(round(float(duration_ms or 0) / 1000.0)))
    if seconds < 60:
        return f"{seconds} s"
    minutes, seconds = divmod(seconds, 60)
    return f"{minutes} min {seconds} s" if seconds else f"{minutes} min"


def _message(kind: str, duration_ms=0) -> str:
    text = ALERT_MESSAGES.get(kind, kind.replace("_", " "))
    if kind in RETURN_TYPES and duration_ms:
        text += f" after {_duration_text(duration_ms)} away"
    return text


def _transcript(interview_id: str) -> List[dict]:
    rows = main.allr(
        "SELECT id,role,kind,text,language,source,created_at FROM live_interview_transcripts "
        "WHERE interview_id=? ORDER BY created_at, id", (interview_id,))
    return [dict(r) for r in rows]


def _events(interview_id: str) -> List[dict]:
    rows = main.allr(
        "SELECT id,type,severity,duration_ms,detail,review_status,created_at "
        "FROM live_interview_proctor_events WHERE interview_id=? ORDER BY created_at, id",
        (interview_id,))
    events = []
    for r in rows:
        item = dict(r)
        item["detail"] = _json(item.get("detail"), {})
        item["message"] = _message(item["type"], item.get("duration_ms"))
        events.append(item)
    return events


def integrity_summary(events: List[dict]) -> dict:
    """Advisory label from stored events (never a score or a decision).

    "Returned" events are informational context for a leave event, not
    observations of their own, so they are not counted."""
    observations = [e for e in events if e.get("type") not in RETURN_TYPES]
    label = INTEGRITY.trust_label(observations)
    after = label["after_review"]
    return {
        "label": after["label"], "points": after["points"], "counts": after["counts"],
        "reasons": after["reasons"], "event_count": len(observations),
        "rule_version": label["rule_version"], "advisory": True, "note": ADVISORY_NOTE,
    }


def _public(interview: dict) -> dict:
    return {
        "id": interview["id"], "status": interview["status"],
        "scheduled_at": interview["scheduled_at"], "note": interview["note"],
        "language": interview["language"], "room_path": "#/interview/room/" + interview["id"],
        "started_at": interview.get("started_at"), "ended_at": interview.get("ended_at"),
        "transcription_enabled": _transcription_on(interview),
    }


def _transcription_on(interview: dict) -> bool:
    value = interview.get("transcription_enabled")
    return True if value is None else bool(int(value))


def _room_transcription_on(interview_id: str) -> bool:
    row = main.one("SELECT transcription_enabled FROM live_interviews WHERE id=?", (interview_id,))
    return bool(row) and _transcription_on(dict(row))


def _set_transcription(interview_id: str, enabled: bool, user_id: int) -> None:
    main.run("UPDATE live_interviews SET transcription_enabled=?,updated_at=? WHERE id=?",
             (1 if enabled else 0, _now(), interview_id))
    main.audit(user_id, "live_interview_transcription_" + ("on" if enabled else "off"), interview_id)


# --------------------------------------------------------------------------- scheduling
def cancel_for_application(application_id: str, user_id: int) -> int:
    """Cancel scheduled rooms when the company switches to another method.

    A room that is live right now cannot be replaced (409)."""
    rows = main.allr("SELECT id,status FROM live_interviews WHERE application_id=? AND status IN ('scheduled','live')",
                     (application_id,))
    if any(r["status"] == "live" for r in rows):
        raise HTTPException(409, "live_interview_in_progress")
    now = _now()
    for r in rows:
        main.run("UPDATE live_interviews SET status='cancelled',updated_at=? WHERE id=? AND status='scheduled'",
                 (now, r["id"]))
        main.audit(user_id, "live_interview_cancelled", r["id"])
    return len(rows)


def schedule(company: dict, app_row: dict, user: dict, scheduled_at: str, note: str, language: str) -> dict:
    """Create (or reschedule) the built-in room for one shortlisted application."""
    scheduled_at = (scheduled_at or "").strip()
    if not scheduled_at or len(scheduled_at) > 80:
        raise HTTPException(422, "A scheduled time is required")
    language = language if language in LANGUAGES else "en-US"
    note = (note or "").strip()[:2000]
    application_id = app_row["application_id"]
    now = _now()
    with main.transaction() as conn:
        current = conn.execute(
            "SELECT id,status FROM live_interviews WHERE application_id=? AND status IN ('scheduled','live') "
            "ORDER BY created_at DESC LIMIT 1" + main._for_update(), (application_id,)).fetchone()
        if current and current["status"] == "live":
            raise HTTPException(409, "live_interview_in_progress")
        if current:
            interview_id = current["id"]
            # Whoever (re)schedules runs the interview.
            conn.execute("UPDATE live_interviews SET scheduled_at=?,note=?,language=?,interviewer_id=?,updated_at=? "
                         "WHERE id=?", (scheduled_at, note, language, user["id"], now, interview_id))
        else:
            interview_id = uuid.uuid4().hex  # 128-bit, unguessable room id
            conn.execute(
                "INSERT INTO live_interviews(id,application_id,company_id,job_id,candidate_id,interviewer_id,"
                "scheduled_at,note,language,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?,?)",
                (interview_id, application_id, company["id"], app_row["job_id"], app_row["candidate_id"],
                 user["id"], scheduled_at, note, language, now, now))
        conn.execute("UPDATE applications SET interview_method='live' WHERE id=?", (application_id,))
    main.audit(user["id"], "interview_method_live", application_id + ":" + interview_id)
    import enterprise as ent
    ent._notify(
        app_row["candidate_id"], "interview_scheduled",
        "Live interview scheduled: " + (app_row.get("job_title") or "your application"),
        "Open your Applications page to see the time and join the interview room.",
        "applications", dedupe_key=f"interview_live:{interview_id}:{scheduled_at}",
    )
    return {"application_id": application_id, "interview_method": "live", "interview_id": interview_id,
            **_public(_load(interview_id))}


def latest_for_application(application_id: str) -> Optional[dict]:
    row = main.one("SELECT * FROM live_interviews WHERE application_id=? ORDER BY created_at DESC LIMIT 1",
                   (application_id,))
    return dict(row) if row else None


def company_summary(application_id: str, user_id: int) -> Optional[dict]:
    interview = latest_for_application(application_id)
    if not interview or interview["status"] == "cancelled":
        return None
    return {**_public(interview), "is_interviewer": int(interview["interviewer_id"]) == int(user_id)}


def candidate_summaries(candidate_id: int) -> Dict[str, dict]:
    """{application_id: room info} for the candidate's applications page."""
    out: Dict[str, dict] = {}
    for row in main.allr("SELECT * FROM live_interviews WHERE candidate_id=? AND status<>'cancelled' "
                         "ORDER BY created_at DESC", (candidate_id,)):
        out.setdefault(row["application_id"], _public(dict(row)))
    return out


# --------------------------------------------------------------------------- tickets
def make_ticket(interview_id: str, user_id: int, role: str, now: Optional[float] = None) -> str:
    payload = {"iid": interview_id, "uid": int(user_id), "role": role,
               "exp": (now or _now()) + TICKET_TTL_SECONDS, "n": uuid.uuid4().hex[:8]}
    body = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
    sig = hmac.new(main.SECRET.encode(), ("live:" + body).encode(), hashlib.sha256).hexdigest()
    return body + "." + sig


def read_ticket(ticket: str, interview_id: str) -> Optional[dict]:
    try:
        body, sig = str(ticket or "").split(".")
        expected = hmac.new(main.SECRET.encode(), ("live:" + body).encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        data = json.loads(base64.urlsafe_b64decode(body))
    except Exception:
        return None
    if data.get("iid") != interview_id or data.get("role") not in ROLES or float(data.get("exp", 0)) < _now():
        return None
    return data


# --------------------------------------------------------------------------- REST: participants
class ConsentBody(BaseModel):
    accept: bool = True


class ReviewBody(BaseModel):
    review_status: Literal["unreviewed", "dismissed", "confirmed"]


@router.get("/api/live-interviews/{interview_id}")
def room_info(interview_id: str, user=Depends(main.current_user)):
    interview = _load(interview_id)
    role = _role_for(user, interview)
    job = main.one("SELECT j.title,c.name AS company_name FROM jobs j JOIN companies c ON c.id=j.company_id "
                   "WHERE j.id=?", (interview["job_id"],))
    counterpart_id = interview["interviewer_id"] if role == CANDIDATE else interview["candidate_id"]
    counterpart = main.one("SELECT name FROM users WHERE id=?", (counterpart_id,))
    data = {
        **_public(interview), "role": role,
        "job_title": job["title"] if job else "", "company_name": job["company_name"] if job else "",
        "counterpart_name": counterpart["name"] if counterpart else "",
        "consent_required": role == CANDIDATE and not _consented(interview),
        "consent_version": CONSENT_VERSION,
        # "server": record + upload clips (Groq Whisper); "browser": Web Speech API only.
        "transcription": "server" if server_transcription() else "browser",
        "ice_servers": ice_servers(),
        "transcript": _transcript(interview["id"]),
    }
    if role == INTERVIEWER:
        events = _events(interview["id"])
        data["alerts"] = events
        data["integrity"] = _json(interview.get("integrity_json"), {}) or integrity_summary(events)
    return data


def _consented(interview: dict) -> bool:
    return bool(interview.get("candidate_consent_at")) and interview.get("consent_version") == CONSENT_VERSION


@router.post("/api/live-interviews/{interview_id}/consent")
def room_consent(interview_id: str, body: ConsentBody, user=Depends(main.current_user)):
    interview = _load(interview_id)
    if _role_for(user, interview) != CANDIDATE:
        raise HTTPException(403, "Only the candidate gives consent")
    if not body.accept:
        raise HTTPException(422, "Consent is required to join the interview room")
    if interview["status"] not in ACTIVE_STATUSES:
        raise HTTPException(409, "interview_closed")
    main.run("UPDATE live_interviews SET candidate_consent_at=?,consent_version=?,updated_at=? WHERE id=?",
             (_now(), CONSENT_VERSION, _now(), interview["id"]))
    main.audit(user["id"], "live_interview_consent", interview["id"])
    return {"ok": True, "consent_version": CONSENT_VERSION}


@router.post("/api/live-interviews/{interview_id}/ticket")
def room_ticket(interview_id: str, user=Depends(main.current_user)):
    interview = _load(interview_id)
    role = _role_for(user, interview)
    if interview["status"] not in ACTIVE_STATUSES:
        raise HTTPException(409, "interview_closed")
    if role == CANDIDATE and not _consented(interview):
        raise HTTPException(409, "consent_required")
    main.rate_limit(f"live-ticket:{user['id']}", 30, 300)
    return {"ticket": make_ticket(interview["id"], user["id"], role), "expires_in": TICKET_TTL_SECONDS,
            "role": role}


def _finish(interview_id: str, user_id: int) -> Optional[dict]:
    """Mark the room completed and freeze the integrity summary. Idempotent."""
    events = _events(interview_id)
    summary = integrity_summary(events)
    now = _now()
    with main.transaction() as conn:
        row = conn.execute("SELECT status FROM live_interviews WHERE id=?" + main._for_update(),
                           (interview_id,)).fetchone()
        if not row or row["status"] not in ACTIVE_STATUSES:
            return None
        conn.execute("UPDATE live_interviews SET status='completed',ended_at=?,ended_by=?,integrity_json=?,"
                     "updated_at=? WHERE id=?", (now, user_id, json.dumps(summary), now, interview_id))
    main.audit(user_id, "live_interview_completed", interview_id)
    return summary


@router.post("/api/live-interviews/{interview_id}/end")
async def room_end(interview_id: str, user=Depends(main.current_user)):
    interview = await run_in_threadpool(_load, interview_id)
    role = await run_in_threadpool(_role_for, user, interview)
    if role != INTERVIEWER:
        raise HTTPException(403, "Only the interviewer can end the interview")
    summary = await run_in_threadpool(_finish, interview["id"], user["id"])
    await HUB.close_room(interview["id"], {"event": "room:ended", "data": {"by": INTERVIEWER}})
    if summary is None:
        current = await run_in_threadpool(_load, interview["id"])
        return {"status": current["status"], "integrity": _json(current.get("integrity_json"), {})}
    return {"status": "completed", "integrity": summary}


class TranscriptionBody(BaseModel):
    enabled: bool


@router.post("/api/live-interviews/{interview_id}/transcription")
async def room_transcription(interview_id: str, body: TranscriptionBody, user=Depends(main.current_user)):
    """Turn the room's transcript on or off. Interviewer only (IS-16)."""
    interview = await run_in_threadpool(_load, interview_id)
    role = await run_in_threadpool(_role_for, user, interview)
    if role != INTERVIEWER:
        raise HTTPException(403, "Only the interviewer controls transcription")
    if interview["status"] not in ACTIVE_STATUSES:
        raise HTTPException(409, "interview_closed")
    await run_in_threadpool(_set_transcription, interview["id"], body.enabled, user["id"])
    await HUB.broadcast(interview["id"], {"event": "transcript:control", "data": {"enabled": body.enabled}})
    return {"transcription_enabled": body.enabled}


# --------------------------------------------------------------------------- REST: company report
@router.get("/api/company/applications/{application_id}/live-interview")
def company_live_report(application_id: str, user=Depends(main.current_user)):
    import ai_interview
    company, _app = ai_interview._company_app(user, application_id, write=False)
    interview = latest_for_application(application_id)
    if not interview or interview["status"] == "cancelled" or interview["company_id"] != company["id"]:
        raise HTTPException(404, "No built-in live interview for this application")
    events = _events(interview["id"])
    stored = _json(interview.get("integrity_json"), {})
    return {
        **_public(interview),
        "interviewer": (main.one("SELECT name FROM users WHERE id=?", (interview["interviewer_id"],)) or {"name": ""})["name"],
        "transcript": _transcript(interview["id"]),
        "alerts": events,
        "integrity": stored or integrity_summary(events),
        "content_purged": bool(interview.get("content_purged_at")),
        "retention_days": retention_days(),
    }


@router.patch("/api/company/applications/{application_id}/live-interview/alerts/{event_id}")
def company_review_alert(application_id: str, event_id: str, body: ReviewBody, user=Depends(main.current_user)):
    """The human dismisses or confirms one advisory alert (nothing automatic)."""
    import ai_interview
    company, _app = ai_interview._company_app(user, application_id, write=False)
    interview = latest_for_application(application_id)
    if not interview or interview["company_id"] != company["id"]:
        raise HTTPException(404, "No built-in live interview for this application")
    row = main.one("SELECT id FROM live_interview_proctor_events WHERE id=? AND interview_id=?",
                   (event_id, interview["id"]))
    if not row:
        raise HTTPException(404, "Alert not found")
    main.run("UPDATE live_interview_proctor_events SET review_status=? WHERE id=?", (body.review_status, event_id))
    events = _events(interview["id"])
    summary = integrity_summary(events)
    if interview["status"] == "completed":
        main.run("UPDATE live_interviews SET integrity_json=?,updated_at=? WHERE id=?",
                 (json.dumps(summary), _now(), interview["id"]))
    main.audit(user["id"], "live_interview_alert_reviewed", f"{event_id}:{body.review_status}")
    return {"ok": True, "integrity": summary}


# --------------------------------------------------------------------------- signaling hub
class _Hub:
    """Open sockets per room. One socket per role; a reconnect replaces the old one."""

    def __init__(self):
        self.rooms: Dict[str, Dict[str, WebSocket]] = {}
        self.cooldowns: Dict[tuple, float] = {}

    def peer(self, interview_id: str, role: str) -> Optional[WebSocket]:
        return self.rooms.get(interview_id, {}).get(role)

    async def add(self, interview_id: str, role: str, ws: WebSocket) -> None:
        room = self.rooms.setdefault(interview_id, {})
        old = room.get(role)
        room[role] = ws
        if old is not None and old is not ws:
            try:
                await old.send_json({"event": "room:replaced", "data": {}})
                await old.close(code=4001)
            except Exception:
                pass

    def remove(self, interview_id: str, role: str, ws: WebSocket) -> bool:
        room = self.rooms.get(interview_id, {})
        if room.get(role) is ws:
            del room[role]
            if not room:
                self.rooms.pop(interview_id, None)
                self._forget(interview_id)
            return True
        return False

    async def send(self, interview_id: str, role: str, message: dict) -> None:
        ws = self.peer(interview_id, role)
        if ws is None:
            return
        try:
            await ws.send_json(message)
        except Exception:
            pass

    async def broadcast(self, interview_id: str, message: dict) -> None:
        for role in ROLES:
            await self.send(interview_id, role, message)

    async def close_room(self, interview_id: str, message: dict) -> None:
        room = dict(self.rooms.get(interview_id, {}))
        for ws in room.values():
            try:
                await ws.send_json(message)
                await ws.close(code=1000)
            except Exception:
                pass
        self.rooms.pop(interview_id, None)
        self._forget(interview_id)

    def _forget(self, interview_id: str) -> None:
        for key in [k for k in self.cooldowns if k[0] == interview_id]:
            self.cooldowns.pop(key, None)

    def cooled_down(self, interview_id: str, kind: str, now: float) -> bool:
        key = (interview_id, kind)
        if now - self.cooldowns.get(key, 0) < PROCTOR_COOLDOWN_SECONDS:
            return False
        self.cooldowns[key] = now
        return True


HUB = _Hub()
OTHER = {INTERVIEWER: CANDIDATE, CANDIDATE: INTERVIEWER}


def _mark_live(interview_id: str) -> None:
    now = _now()
    main.run("UPDATE live_interviews SET status='live',started_at=COALESCE(started_at,?),updated_at=? "
             "WHERE id=? AND status='scheduled'", (now, now, interview_id))


def _started_at(interview_id: str) -> Optional[float]:
    row = main.one("SELECT started_at FROM live_interviews WHERE id=?", (interview_id,))
    return float(row["started_at"]) if row and row["started_at"] is not None else None


def _existing(table: str, entry_id: Optional[str], interview_id: str):
    """(row or None, usable id). A client id already used by another room is replaced."""
    if not entry_id:
        return None, uuid.uuid4().hex
    row = main.one(f"SELECT * FROM {table} WHERE id=?", (entry_id,))
    if row is None:
        return None, entry_id
    if row["interview_id"] == interview_id:
        return dict(row), entry_id
    return None, uuid.uuid4().hex


TRANSCRIPT_FIELDS = ("id", "role", "kind", "text", "language", "source", "created_at")


def _save_transcript(interview_id: str, role: str, text: str, language: str,
                     entry_id=None, ago_ms=0, source: str = "browser") -> Optional[dict]:
    """Store one finalized line. Idempotent on the client id; dated when it was spoken."""
    existing, entry_id = _existing("live_interview_transcripts", _valid_id(entry_id), interview_id)
    if existing:
        return {k: existing.get(k) for k in TRANSCRIPT_FIELDS}
    count = main.one("SELECT COUNT(*) AS n FROM live_interview_transcripts WHERE interview_id=?", (interview_id,))
    if int(count["n"] or 0) >= MAX_TRANSCRIPT_ENTRIES:
        return None
    entry = {"id": entry_id, "role": role, "kind": KIND_FOR_ROLE[role], "text": text,
             "language": language if language in LANGUAGES else "en-US",
             "source": source if source in ("whisper", "browser") else "browser",
             "created_at": _occurred_at(_now(), ago_ms)}
    main.run("INSERT INTO live_interview_transcripts(id,interview_id,role,kind,text,language,source,created_at) "
             "VALUES (?,?,?,?,?,?,?,?)",
             (entry["id"], interview_id, role, entry["kind"], text, entry["language"], entry["source"],
              entry["created_at"]))
    return entry


def _clean_text(value, limit: int = MAX_TEXT_CHARS) -> str:
    # NFC: decomposed Bengali vowel signs render as broken glyphs in some fonts (IS-17).
    return unicodedata.normalize("NFC", " ".join(str(value or "").split()))[:limit]


BENGALI_BLOCK = (0x0980, 0x09FF)
JOINERS = ("\u200c", "\u200d")


def _is_bengali(ch: str) -> bool:
    return BENGALI_BLOCK[0] <= ord(ch) <= BENGALI_BLOCK[1]


def _is_mark(ch: str) -> bool:
    return unicodedata.category(ch) in ("Mn", "Mc")


def _has_base(previous: str) -> bool:
    """A combining mark needs a letter (or another mark / joiner) right before it."""
    return previous.isalpha() or _is_mark(previous) or previous in JOINERS


# Bengali syllable structure (IS-02). A sign is only drawn correctly after the
# right kind of letter; anything else is shown as a dotted circle, which is
# the "broken font" seen in Whisper's Bangla output.
BN_CONSONANTS = frozenset([chr(c) for c in range(0x0995, 0x09BA)] + ["\u09dc", "\u09dd", "\u09df", "\u09f0", "\u09f1"])
BN_VOWELS = frozenset(chr(c) for c in range(0x0985, 0x0995))
BN_NUKTA = "\u09bc"
BN_HASANTA = "\u09cd"
BN_VOWEL_SIGNS = frozenset([chr(c) for c in range(0x09be, 0x09cd)] + ["\u09d7", "\u09e2", "\u09e3"])
BN_NASALS = frozenset(("\u0981", "\u0982", "\u0983"))  # candrabindu, anusvara, visarga
# NFD spells O / AU as E-sign + AA-sign / AU length mark.
BN_SPLIT_VOWELS = {"\u09be": "\u09c7", "\u09d7": "\u09c7"}


def _bengali_mark_ok(ch: str, previous: str, before_joiner: str) -> bool:
    """Whether Bengali sign ``ch`` may follow ``previous`` (None when ``ch`` is not one)."""
    consonant = previous in BN_CONSONANTS or (previous == BN_NUKTA)
    if ch == BN_NUKTA:
        return previous in BN_CONSONANTS
    if ch == BN_HASANTA:
        # RA + ZWJ + hasanta writes the ya-phala after ra: "\u09b0\u200d\u09cd\u09af".
        return consonant or (previous in JOINERS and before_joiner in BN_CONSONANTS)
    if ch in BN_VOWEL_SIGNS:
        return consonant or BN_SPLIT_VOWELS.get(ch) == previous
    if ch in BN_NASALS:
        return consonant or previous in BN_VOWELS or previous in BN_VOWEL_SIGNS
    return None


def _bad_marks(text: str) -> list:
    """Indexes of combining marks that cannot attach to the character before them."""
    bad = []
    previous, before_joiner = " ", " "
    for index, ch in enumerate(text):
        if _is_mark(ch):
            verdict = _bengali_mark_ok(ch, previous, before_joiner) if _is_bengali(ch) else None
            if verdict is None:
                verdict = _has_base(previous)
            if not verdict:
                bad.append(index)
                continue  # a dropped mark does not become the base of the next one
        if ch in JOINERS:
            before_joiner = previous
        previous = ch
    return bad


def _orphan_marks(text: str) -> int:
    """Combining marks with no valid base before them: shown as dotted circles."""
    return len(_bad_marks(text))


def _repair_text(text: str) -> str:
    """Drop replacement characters and marks that cannot attach to anything."""
    text = text.replace("\ufffd", "")
    bad = set(_bad_marks(text))
    return " ".join("".join(ch for i, ch in enumerate(text) if i not in bad).split())


def _text_is_clean(text: str, language: str) -> bool:
    """False for text that cannot render properly in the chosen language.

    Whisper decodes byte-level tokens; on Bangla it sometimes returns broken
    UTF-8 (U+FFFD), stray vowel signs or the wrong script. Such a line falls
    back to the browser caption, which was already shown correctly."""
    if not text or "\ufffd" in text or _orphan_marks(text):
        return False
    if str(language or "").startswith("bn"):
        letters = [ch for ch in text if ch.isalpha() or _is_mark(ch)]
        if letters and sum(1 for ch in letters if _is_bengali(ch)) / len(letters) < 0.5:
            return False
    return True


def _speech_text(whisper_text: str, browser_text: str, language: str = "en-US") -> tuple:
    """(text, source). Whisper wins when its text is clean; the browser caption is the fallback.

    Bangla is the exception (IS-02): the browser caption is what the speaker
    just saw rendered correctly, so a clean caption is kept as the final line
    instead of being swapped for Whisper's Bangla, which is often malformed.

    A known silence phantom only counts if the browser heard it too."""
    whisper_text = _clean_text(whisper_text)
    browser_text = _clean_text(browser_text)
    if whisper_text and whisper_text.lower().strip() in WHISPER_PHANTOMS \
            and whisper_text.lower().strip(" .!") not in browser_text.lower():
        whisper_text = ""
    if str(language or "").startswith("bn") and browser_text and _text_is_clean(browser_text, language):
        return browser_text, "browser"
    if whisper_text and _text_is_clean(whisper_text, language):
        return whisper_text, "whisper"
    if browser_text:
        return (browser_text if _text_is_clean(browser_text, language) else _repair_text(browser_text)), "browser"
    repaired = _repair_text(whisper_text)
    if repaired and _text_is_clean(repaired, language):
        return repaired, "whisper"
    return "", ""


@router.post("/api/live-interviews/{interview_id}/speech")
async def room_speech(
    interview_id: str,
    id: str = Form(""),
    language: str = Form("en-US"),
    ago_ms: float = Form(0),
    duration_ms: float = Form(0),
    browser_text: str = Form(""),
    audio: Optional[UploadFile] = File(None),
    user=Depends(main.current_user),
):
    """One spoken phrase from the signed-in participant: transcribe, store, broadcast.

    Same pipeline as the Voice AI interview answers: the audio is validated,
    sent to Groq Whisper and discarded (never stored). The browser caption
    text is the fallback. Resending the same clip id stores it once."""
    import ai_interview
    interview = await run_in_threadpool(_load, interview_id)
    role = await run_in_threadpool(_role_for, user, interview)
    if interview["status"] not in ACTIVE_STATUSES:
        raise HTTPException(409, "interview_closed")
    if role == CANDIDATE and not _consented(interview):
        raise HTTPException(409, "consent_required")
    clip_id = _valid_id(id)
    if not clip_id:
        raise HTTPException(422, "A clip id is required")
    language = language if language in LANGUAGES else interview.get("language") or "en-US"
    if not _transcription_on(interview):
        # The interviewer paused the transcript: the clip is dropped, never transcribed.
        return {"entry": None, "source": "", "transcription_enabled": False}

    existing, _ = await run_in_threadpool(_existing, "live_interview_transcripts", clip_id, interview["id"])
    if existing:  # a retry after a lost reply: no second transcription
        return {"entry": {k: existing.get(k) for k in TRANSCRIPT_FIELDS}, "source": existing.get("source")}

    audio_bytes = b""
    content_type = ""
    if audio is not None:
        content_type = ai_interview._allowed_audio_type(audio.content_type or "", audio.filename or "")
        if not content_type:
            raise HTTPException(415, "Only audio uploads are accepted")
        audio_bytes = await run_in_threadpool(main._read_bounded, audio, MAX_SPEECH_BYTES,
                                              "A speech clip must be 3 MB or smaller")
        if not ai_interview._valid_audio_bytes(audio_bytes, content_type):
            raise HTTPException(415, "The uploaded file is not a supported audio recording")
    await run_in_threadpool(main.rate_limit, f"live-speech:{user['id']}:{interview['id']}",
                            int(os.getenv("LIVE_INTERVIEW_SPEECH_RATE_LIMIT", str(SPEECH_RATE_LIMIT))), 3600)

    whisper_text = ""
    if audio_bytes and server_transcription():
        clip_ms = max(0.0, min(float(duration_ms or 0), MAX_SPEECH_MS))
        whisper_text = await run_in_threadpool(
            ai_interview._transcribe, audio_bytes, audio.filename or "", content_type, language,
            clip_ms, "live_interview_stt")
    text, source = _speech_text(whisper_text, browser_text, language)
    if not text:
        return {"entry": None, "source": ""}
    entry = await run_in_threadpool(_save_transcript, interview["id"], role, text, language,
                                    clip_id, ago_ms, source)
    if entry:
        await HUB.broadcast(interview["id"], {"event": "transcript:new_entry", "data": entry})
    return {"entry": entry, "source": source}


def _event_out(row: dict) -> dict:
    item = {k: row[k] for k in ("id", "type", "severity", "duration_ms", "review_status", "created_at")}
    item["detail"] = row["detail"] if isinstance(row["detail"], dict) else _json(row["detail"], {})
    item["message"] = _message(item["type"], item["duration_ms"])
    return item


def _save_alert(interview_id: str, kind: str, duration_ms, detail, event_id=None, ago_ms=0):
    """Store one observation, dated when it happened (not when it arrived).

    Camera events report how long the condition had lasted when they fired, so
    they are dated at its start: ``ago_ms`` (send delay) + ``duration_ms``.
    Returns ``(event, is_new)``; ``(None, False)`` when dropped."""
    existing, event_id = _existing("live_interview_proctor_events", _valid_id(event_id), interview_id)
    if existing:
        return _event_out(existing), False
    evaluated = INTEGRITY.evaluate_event(kind, duration_ms, detail if isinstance(detail, dict) else {})
    if not evaluated:
        return None, False
    count = main.one("SELECT COUNT(*) AS n FROM live_interview_proctor_events WHERE interview_id=?", (interview_id,))
    if int(count["n"] or 0) >= MAX_PROCTOR_EVENTS:
        return None, False
    occurred = _occurred_at(_now(), ago_ms)
    if kind not in EPISODE_TYPES:
        occurred -= float(evaluated["duration_ms"] or 0) / 1000.0
    event = {"id": event_id, "type": kind, "severity": evaluated["severity"],
             "duration_ms": evaluated["duration_ms"], "detail": evaluated["detail"],
             "review_status": "unreviewed", "created_at": occurred,
             "message": _message(kind, evaluated["duration_ms"])}
    main.run("INSERT INTO live_interview_proctor_events(id,interview_id,type,severity,duration_ms,detail,"
             "review_status,created_at) VALUES (?,?,?,?,?,?,'unreviewed',?)",
             (event["id"], interview_id, kind, event["severity"], event["duration_ms"],
              json.dumps(event["detail"]), event["created_at"]))
    return event, True


def _close_episode(interview_id: str, start_id, returned: dict) -> Optional[dict]:
    """Copy a return onto its leave event: how long the candidate was away and when they came back."""
    start_id = _valid_id(start_id)
    if not start_id:
        return None
    row = main.one("SELECT * FROM live_interview_proctor_events WHERE id=? AND interview_id=?",
                   (start_id, interview_id))
    if not row or RETURN_FOR.get(row["type"]) != returned["type"]:
        return None
    start = dict(row)
    detail = _json(start.get("detail"), {})
    duration = max(0.0, (float(returned["created_at"]) - float(start["created_at"])) * 1000.0)
    detail.update({"returned_at": returned["created_at"], "return_id": returned["id"]})
    main.run("UPDATE live_interview_proctor_events SET duration_ms=?,detail=? WHERE id=?",
             (duration, json.dumps(detail), start_id))
    start.update({"duration_ms": duration, "detail": detail})
    return _event_out(start)


def _still_active(interview_id: str) -> bool:
    row = main.one("SELECT status FROM live_interviews WHERE id=?", (interview_id,))
    return bool(row and row["status"] in ACTIVE_STATUSES)


@router.websocket("/api/live-interviews/{interview_id}/ws")
async def room_socket(websocket: WebSocket, interview_id: str, ticket: str = ""):
    """Signaling + live transcript + proctor alerts for one participant.

    Messages are JSON ``{"event": name, "data": {...}}``. Browsers cannot set an
    Authorization header on a WebSocket, so the client first obtains a
    short-lived ticket from POST .../ticket (bearer-authenticated)."""
    claims = read_ticket(ticket, interview_id)
    if not claims or not await run_in_threadpool(_still_active, interview_id):
        await websocket.close(code=4403)
        return
    role = claims["role"]
    await websocket.accept()
    await HUB.add(interview_id, role, websocket)
    other = OTHER[role]
    peer_present = HUB.peer(interview_id, other) is not None
    if peer_present:
        await run_in_threadpool(_mark_live, interview_id)
    started_at = await run_in_threadpool(_started_at, interview_id)
    # server_time lets the browser line its call clock up with stored timestamps.
    transcription_on = await run_in_threadpool(_room_transcription_on, interview_id)
    await websocket.send_json({"event": "room:joined", "data": {
        "role": role, "peer_present": peer_present, "started_at": started_at, "server_time": _now(),
        "transcription_enabled": transcription_on}})
    await HUB.send(interview_id, other, {"event": "peer:joined", "data": {"role": role, "started_at": started_at}})
    try:
        while True:
            raw = await websocket.receive_text()
            if len(raw) > MAX_MESSAGE_BYTES:
                continue
            try:
                message = json.loads(raw)
                event = str(message.get("event") or "")
                data = message.get("data") if isinstance(message.get("data"), dict) else {}
            except (ValueError, AttributeError):
                continue
            if event == "signal":
                # SDP offers/answers and ICE candidates, relayed untouched.
                await HUB.send(interview_id, other, {"event": "signal", "data": data})
            elif event == "media:state":
                state = {k: bool(data.get(k)) for k in ("camera", "microphone", "screen")}
                await HUB.send(interview_id, other, {"event": "media:state", "data": state})
            elif event == "transcript:control":
                # Only the interviewer turns the room transcript on or off (IS-16).
                if role != INTERVIEWER:
                    continue
                transcription_on = bool(data.get("enabled"))
                await run_in_threadpool(_set_transcription, interview_id, transcription_on, claims["uid"])
                await HUB.broadcast(interview_id, {"event": "transcript:control",
                                                   "data": {"enabled": transcription_on}})
            elif event == "transcript:interim":
                if not await run_in_threadpool(_room_transcription_on, interview_id):
                    continue
                text = _clean_text(data.get("text"), MAX_INTERIM_CHARS)
                await HUB.send(interview_id, other, {"event": "transcript:interim",
                                                      "data": {"role": role, "text": text}})
            elif event == "transcript:new_entry":
                language = str(data.get("language") or "")
                text = _clean_text(data.get("text"))
                if text and not _text_is_clean(text, language):
                    text = _repair_text(text)
                if not text or not await run_in_threadpool(_room_transcription_on, interview_id):
                    continue
                entry = await run_in_threadpool(_save_transcript, interview_id, role, text,
                                                language, data.get("id"), data.get("ago_ms"))
                if entry:
                    # The echo to the speaker doubles as the delivery acknowledgement.
                    await HUB.broadcast(interview_id, {"event": "transcript:new_entry", "data": entry})
            elif event == "proctor:alert":
                kind = str(data.get("type") or "")
                if role != CANDIDATE or kind not in PROCTOR_TYPES:
                    continue
                client_id = _valid_id(data.get("id"))
                ack = {"event": "proctor:ack", "data": {"id": client_id}} if client_id else None
                # Leave/return episodes are never dropped; camera events keep a cooldown.
                if kind not in EPISODE_TYPES and not HUB.cooled_down(interview_id, kind, _now()):
                    if ack:
                        await websocket.send_json(ack)
                    continue
                alert, is_new = await run_in_threadpool(_save_alert, interview_id, kind,
                                                        data.get("duration_ms"), data.get("detail"),
                                                        client_id, data.get("ago_ms"))
                if ack:
                    # Only the id: the candidate never sees alert content.
                    await websocket.send_json(ack)
                if alert and is_new:
                    # Visible only to the interviewer.
                    await HUB.send(interview_id, INTERVIEWER, {"event": "proctor:alert", "data": alert})
                    if kind in RETURN_TYPES:
                        updated = await run_in_threadpool(_close_episode, interview_id,
                                                          data.get("start_id"), alert)
                        if updated:
                            await HUB.send(interview_id, INTERVIEWER, {"event": "proctor:update", "data": updated})
            elif event == "room:end":
                if role != INTERVIEWER:
                    continue
                summary = await run_in_threadpool(_finish, interview_id, claims["uid"])
                await HUB.close_room(interview_id, {"event": "room:ended",
                                                    "data": {"by": INTERVIEWER, "integrity": summary}})
                return
            elif event == "ping":
                await websocket.send_json({"event": "pong", "data": {}})
    except WebSocketDisconnect:
        pass
    except Exception:
        log.warning("live interview socket error", exc_info=True)
    finally:
        if HUB.remove(interview_id, role, websocket):
            await HUB.send(interview_id, other, {"event": "peer:left", "data": {"role": role}})


# --------------------------------------------------------------------------- data rights
def _delete_content(conn, interview_ids: List[str]) -> None:
    for iid in interview_ids:
        conn.execute("DELETE FROM live_interview_transcripts WHERE interview_id=?", (iid,))
        conn.execute("DELETE FROM live_interview_proctor_events WHERE interview_id=?", (iid,))


def purge_for_candidate(user_id: int) -> int:
    ids = [r["id"] for r in main.allr("SELECT id FROM live_interviews WHERE candidate_id=?", (user_id,))]
    with main.transaction() as conn:
        _delete_content(conn, ids)
        conn.execute("DELETE FROM live_interviews WHERE candidate_id=?", (user_id,))
    return len(ids)


def purge_for_application(application_id: str) -> int:
    ids = [r["id"] for r in main.allr("SELECT id FROM live_interviews WHERE application_id=?", (application_id,))]
    with main.transaction() as conn:
        _delete_content(conn, ids)
        conn.execute("DELETE FROM live_interviews WHERE application_id=?", (application_id,))
    return len(ids)


def purge_expired(now: Optional[float] = None) -> int:
    """Drop transcripts and alerts of finished rooms after the retention window.

    The room row (status, times, frozen summary) stays as non-content history."""
    now = now or _now()
    cutoff = now - retention_days() * 86400
    ids = [r["id"] for r in main.allr(
        "SELECT id FROM live_interviews WHERE content_purged_at IS NULL AND status IN ('completed','cancelled') "
        "AND COALESCE(ended_at,updated_at)<?", (cutoff,))]
    if not ids:
        return 0
    with main.transaction() as conn:
        _delete_content(conn, ids)
        for iid in ids:
            conn.execute("UPDATE live_interviews SET content_purged_at=? WHERE id=?", (now, iid))
    return len(ids)


def export_for_candidate(user_id: int) -> List[dict]:
    out = []
    for row in main.allr("SELECT * FROM live_interviews WHERE candidate_id=? ORDER BY created_at", (user_id,)):
        item = dict(row)
        item["integrity"] = _json(item.pop("integrity_json", None), {})
        item["transcript"] = _transcript(item["id"])
        item["proctor_events"] = _events(item["id"])
        out.append(item)
    return out
