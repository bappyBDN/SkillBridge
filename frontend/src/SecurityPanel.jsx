import { useCallback, useEffect, useId, useState } from "react";
import { api } from "./api.js";
import { useErrorText, useFormat, useT } from "./i18n.js";

/**
 * Shared account-security panel (SB-003): password change plus a revocable
 * session list. Used by both the admin console and the company workspace.
 *
 * Two-step sign-in (MFA) and email verification are not part of this product
 * (user decision): there is no MFA enrolment, recovery or disable UI here.
 *
 * ``S`` is the localised string bundle (admin.security / company.security).
 * ``hasPassword`` is optional: when unknown, the current-password field is
 * optional so accounts created with Google sign-in can set a first password.
 */
export default function SecurityPanel({ S, hasPassword }) {
  const [sessions, setSessions] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState("");
  const [busySession, setBusySession] = useState("");
  const errorText = useErrorText();
  const t = useT();
  const format = useFormat();

  const load = useCallback(async () => {
    try {
      const list = await api("/auth/sessions");
      setSessions(list.sessions || []);
    } catch (e) {
      setError(e);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const revoke = async (sid) => {
    if (busySession) return;
    setBusySession(sid);
    try {
      await api("/auth/sessions/" + encodeURIComponent(sid), { method: "DELETE" });
      setToast(S.sessionRevoked);
      await load();
    } catch (x) {
      setError(x);
    } finally {
      setBusySession("");
    }
  };

  const when = (value) => format.dateTime(value);

  return (
    <section className="sec-panel">
      <header>
        <h2>{S.title}</h2>
        <p>{S.subtitle}</p>
      </header>

      <div className="sec-live" role="status" aria-live="polite">
        {toast && (
          <div className="cr-toast">
            <span aria-hidden="true">✓</span>
            {toast}
            <button type="button" aria-label={t("secDismiss")} onClick={() => setToast("")}>×</button>
          </div>
        )}
      </div>
      {error && (
        <div className="cr-error-banner" role="alert">
          {errorText(error)}
          <button type="button" aria-label={t("secDismiss")} onClick={() => setError(null)}>×</button>
        </div>
      )}

      <PasswordCard hasPassword={hasPassword} onSaved={load} />

      <div className="card">
        <div className="sec-row">
          <div>
            <strong>{S.sessionsTitle}</strong>
            <small>{S.sessionsHelp}</small>
          </div>
        </div>
        <table className="ad-table">
          <thead>
            <tr>
              <th scope="col">{S.lastSeen}</th>
              <th scope="col">{S.created}</th>
              <th scope="col">IP</th>
              <th scope="col"><span className="sb-sr-only">{S.sessionRevoke}</span></th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => (
              <tr key={session.id}>
                <td>
                  {when(session.last_seen)}
                  {session.current && <span className="sec-badge on">{S.sessionCurrent}</span>}
                </td>
                <td>{when(session.created)}</td>
                <td className="mono">{session.ip || "—"}</td>
                <td>
                  {!session.current && !session.revoked && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => revoke(session.id)}
                      disabled={Boolean(busySession)}
                      aria-busy={busySession === session.id}
                      aria-label={`${S.sessionRevoke}: ${when(session.last_seen)}${session.ip ? ` · ${session.ip}` : ""}`}
                    >
                      {S.sessionRevoke}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {loaded && !sessions.length && (
              <tr>
                <td colSpan={4}>—</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * Set or change the account password. Accounts created or recovered through
 * Google sign-in have no password yet, so they only choose a new one.
 */
function PasswordCard({ hasPassword, onSaved }) {
  const t = useT();
  const errorText = useErrorText();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState("");
  const mismatch = Boolean(confirm) && confirm !== next;
  const mismatchId = useId();
  const hintId = useId();
  const unknown = hasPassword === undefined || hasPassword === null;

  const save = async (e) => {
    e.preventDefault();
    setError(null);
    setToast("");
    if (next !== confirm) {
      setError(t("settingsPasswordMismatch"));
      return;
    }
    setBusy(true);
    try {
      const r = await api("/auth/change-password", {
        method: "POST",
        body: { current_password: hasPassword === false ? "" : current, new_password: next },
      });
      setToast(hasPassword === false ? t("secPasswordSetDone") : r.message || t("settingsPasswordUpdated"));
      setCurrent("");
      setNext("");
      setConfirm("");
      onSaved?.();
    } catch (x) {
      setError(x);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="sec-row">
        <div>
          <strong>{t("secPasswordTitle")}</strong>
          <small>{hasPassword === false ? t("secPasswordGoogleOnly") : t("settingsChangePasswordHelp")}</small>
        </div>
        {!unknown && <span className={"sec-badge" + (hasPassword ? " on" : "")}>{hasPassword ? t("secPasswordSet") : t("secPasswordNotSet")}</span>}
      </div>
      <form className="sec-form" onSubmit={save}>
        {hasPassword !== false && (
          <label>
            {t("settingsCurrentPassword")}
            <input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required={!unknown}
              autoComplete="current-password"
              aria-label={t("settingsCurrentPassword")}
              aria-describedby={unknown ? hintId : undefined}
            />
            {unknown && <small className="muted" id={hintId}>{t("secCurrentPasswordGoogleHint")}</small>}
          </label>
        )}
        <label>
          {t("settingsNewPassword")}
          <input
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
          />
        </label>
        <label>
          {t("settingsConfirmPassword")}
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            autoComplete="new-password"
            aria-label={t("settingsConfirmPassword")}
            aria-invalid={mismatch || undefined}
            aria-describedby={mismatch ? mismatchId : undefined}
          />
          {mismatch && <small className="err" id={mismatchId}>{t("settingsPasswordMismatch")}</small>}
        </label>
        {error && <p className="err" role="alert">{errorText(error)}</p>}
        {toast && <p className="sec-ok" role="status">✓ {toast}</p>}
        <div className="row">
          <button className="btn" disabled={busy || mismatch} aria-busy={busy}>
            {busy ? t("saving") : hasPassword === false ? t("secPasswordSetBtn") : t("settingsSavePassword")}
          </button>
        </div>
      </form>
    </div>
  );
}
