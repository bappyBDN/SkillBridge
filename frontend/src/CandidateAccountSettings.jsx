import { useId, useState } from "react";
import { api } from "./api.js";
import { useErrorText, useT } from "./i18n.js";

/**
 * Candidate account actions shown under Settings. Changing a password always
 * requires the current password server-side; the reset link stays a separate
 * one-time email flow for signed-out users.
 *
 * Two-step sign-in (MFA) and email verification are not part of this product
 * (user decision), so neither appears here.
 */
export default function CandidateAccountSettings({ st, onEditProfile }) {
  const t = useT();
  const errorText = useErrorText();
  const mismatchId = useId();
  const hintId = useId();
  const newHintId = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [resetNotice, setResetNotice] = useState("");
  const [resetLink, setResetLink] = useState("");
  const mismatch = Boolean(confirmPassword) && confirmPassword !== newPassword;
  // Google-only accounts have no password yet; they set one without a current
  // password. The server reports this as user.has_password when it knows; when
  // it is unknown the current-password field is optional.
  const [hasPasswordOverride, setHasPassword] = useState(null);
  const reported = st.user?.has_password;
  const hasPassword = hasPasswordOverride ?? (typeof reported === "boolean" ? reported : undefined);
  const unknown = hasPassword === undefined;

  const changePassword = async (event) => {
    event.preventDefault();
    setError(null);
    setToast("");
    if (newPassword !== confirmPassword) {
      setError(t("settingsPasswordMismatch"));
      return;
    }
    setBusy(true);
    try {
      const result = await api("/auth/change-password", {
        method: "POST",
        body: { current_password: hasPassword === false ? "" : currentPassword, new_password: newPassword },
      });
      setToast(result.message || t("settingsPasswordUpdated"));
      setHasPassword(true);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (x) {
      setError(x);
    } finally {
      setBusy(false);
    }
  };

  const requestReset = async () => {
    setError(null);
    setToast("");
    setResetNotice("");
    setResetLink("");
    setResetBusy(true);
    try {
      const result = await api("/auth/forgot-password", {
        method: "POST",
        body: { email: st.user?.email || "" },
      });
      setResetNotice(result.message || t("settingsResetSent"));
      if (result.reset_token) {
        setResetLink(`#/reset-password?token=${encodeURIComponent(result.reset_token)}`);
      }
    } catch (x) {
      setError(x);
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <section className="sec-panel candidate-settings">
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

      <div className="card">
        <div className="sec-row">
          <div>
            <strong>{t("settingsProfileTitle")}</strong>
            <small>{st.user?.name} · {st.user?.email}</small>
          </div>
          <button type="button" className="btn ghost sm" onClick={onEditProfile}>
            {t("settingsUpdateProfile")}
          </button>
        </div>
        <p className="muted">{t("settingsProfileHelp")}</p>
      </div>

      <div className="card">
        <div className="sec-row">
          <div>
            <strong>{hasPassword === false ? t("secSetPasswordTitle") : t("settingsChangePassword")}</strong>
            <small>{hasPassword === false ? t("secPasswordGoogleOnly") : t("settingsChangePasswordHelp")}</small>
          </div>
        </div>
        <form className="sec-form" onSubmit={changePassword}>
          {hasPassword !== false && (
            <label>
              {t("settingsCurrentPassword")}
              <input
                type="password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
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
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              required
              minLength={8}
              maxLength={128}
              autoComplete="new-password"
              aria-label={t("settingsNewPassword")}
              aria-describedby={newHintId}
            />
            <small className="muted" id={newHintId}>{t("settingsPasswordHint")}</small>
          </label>
          <label>
            {t("settingsConfirmPassword")}
            <input
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
              autoComplete="new-password"
              aria-label={t("settingsConfirmPassword")}
              aria-invalid={mismatch || undefined}
              aria-describedby={mismatch ? mismatchId : undefined}
            />
            {mismatch && <small className="err" id={mismatchId}>{t("settingsPasswordMismatch")}</small>}
          </label>
          <div className="row">
            <button className="btn" disabled={busy || mismatch || newPassword.length < 8} aria-busy={busy}>
              {busy ? t("saving") : t("settingsSavePassword")}
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        <div className="sec-row">
          <div>
            <strong>{t("settingsForgotPassword")}</strong>
            <small>{t("settingsForgotPasswordHelp")}</small>
          </div>
          <button type="button" className="btn ghost sm" onClick={requestReset} disabled={resetBusy} aria-busy={resetBusy}>
            {resetBusy ? t("saving") : t("settingsSendReset")}
          </button>
        </div>
        {resetNotice && <p className="note" role="status">{resetNotice}</p>}
        {resetLink && (
          <p className="note">
            <a href={resetLink}>{t("settingsResetDevLink")}</a>
          </p>
        )}
      </div>
    </section>
  );
}
