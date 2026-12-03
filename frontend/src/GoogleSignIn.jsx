import { useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { useT } from "./i18n.js";

// "Sign in with Google" via Google Identity Services. The browser only receives
// an ID token; the backend verifies it (POST /api/auth/google) and issues our own
// session. The client ID comes from the backend at runtime, so the button stays
// hidden on deployments without GOOGLE_CLIENT_ID.
const GSI_SRC = "https://accounts.google.com/gsi/client";
let providersPromise;
let scriptPromise;

function loadProviders() {
  providersPromise ??= api("/auth/providers").catch(() => ({}));
  return providersPromise;
}

function loadScript() {
  scriptPromise ??= new Promise((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve();
    const s = document.createElement("script");
    s.src = GSI_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error("Google sign-in could not load. Check your connection and try again."));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export default function GoogleSignIn({ role, mode, onResult, onError, disabled }) {
  const slot = useRef(null);
  const latest = useRef({ role, onResult, onError });
  latest.current = { role, onResult, onError };
  const [clientId, setClientId] = useState(null);
  const [busy, setBusy] = useState(false);
  const t = useT();

  useEffect(() => {
    let live = true;
    loadProviders().then((p) => live && setClientId(p?.google_client_id || null));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!clientId || !slot.current) return undefined;
    let live = true;
    loadScript()
      .then(() => {
        if (!live || !slot.current) return;
        window.google.accounts.id.initialize({
          client_id: clientId,
          ux_mode: "popup",
          callback: async ({ credential }) => {
            const { role: r, onResult: done, onError: fail } = latest.current;
            setBusy(true);
            try {
              done(await api("/auth/google", { method: "POST", body: { credential, role: r } }));
            } catch (x) {
              fail(x);
            } finally {
              setBusy(false);
            }
          },
        });
        slot.current.innerHTML = "";
        window.google.accounts.id.renderButton(slot.current, {
          type: "standard",
          theme: "outline",
          size: "large",
          shape: "pill",
          text: mode === "register" ? "signup_with" : "signin_with",
          width: Math.min(360, slot.current.offsetWidth || 320),
        });
      })
      .catch((x) => live && latest.current.onError(x));
    return () => {
      live = false;
    };
  }, [clientId, mode]);

  if (!clientId) return null;
  return (
    <div className="sb-google" aria-busy={busy}>
      <div className="sb-google-divider">
        <span>{t("authOr")}</span>
      </div>
      <div
        ref={slot}
        className="sb-google-button"
        style={disabled || busy ? { pointerEvents: "none", opacity: 0.6 } : undefined}
      />
    </div>
  );
}
