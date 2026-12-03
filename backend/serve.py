"""Render entrypoint: the FastAPI app plus the built frontend served as static files.

The API routes live in main.py. This module mounts the compiled React bundle
(WEB_DIR) at "/" so a single process serves both the SPA and /api/*. The API
routes are registered before the mount, so /api/* always wins.

NFR-19: in this single-container mode there is no nginx in front, so the same
security headers as frontend/nginx.conf are added here by one middleware.
Keep SPA_CSP / AGENT_CONSOLE_CSP in step with frontend/nginx.conf.
"""
import os
from pathlib import Path

from fastapi.staticfiles import StaticFiles

import main

app = main.app

# Same policy as frontend/nginx.conf (server block).
SPA_CSP = (
    "default-src 'self'; "
    "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' https://cdn.jsdelivr.net https://accounts.google.com/gsi/client; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style; "
    "font-src 'self' data: https://fonts.gstatic.com; "
    "img-src 'self' data: blob:; "
    "media-src 'self' blob: mediastream:; "
    "connect-src 'self' https://storage.googleapis.com https://cdn.jsdelivr.net https://accounts.google.com/gsi/; "
    "worker-src 'self' blob:; "
    "frame-src 'self' blob: https://accounts.google.com/gsi/; "
    "object-src 'self' blob:; "
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
)
# Same policy as nginx's `location = /agent-console.html` (inline script).
AGENT_CONSOLE_CSP = (
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; "
    "base-uri 'self'; form-action 'self'"
)
SECURITY_HEADERS = {
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": (
        "camera=(self), microphone=(self), display-capture=(self), fullscreen=(self), "
        "geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()"
    ),
}


def security_headers_for(path: str) -> dict:
    headers = dict(SECURITY_HEADERS)
    headers["content-security-policy"] = AGENT_CONSOLE_CSP if path == "/agent-console.html" else SPA_CSP
    return headers


class SecurityHeadersMiddleware:
    """Pure ASGI: adds the headers to every HTTP response unless already set."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            return await self.inner(scope, receive, send)
        extra = security_headers_for(scope.get("path") or "/")

        async def send_with_headers(message):
            if message.get("type") == "http.response.start":
                headers = list(message.get("headers") or [])
                present = {name.lower() for name, _value in headers}
                for name, value in extra.items():
                    key = name.encode("latin-1")
                    if key not in present:
                        headers.append((key, value.encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        await self.inner(scope, receive, send_with_headers)


if not getattr(app.state, "sb_security_headers", False):
    try:
        app.add_middleware(SecurityHeadersMiddleware)
        app.state.sb_security_headers = True
    except RuntimeError:  # only when imported after the app already started (tests)
        main.log.warning("Security headers middleware not added: the app has already started")

WEB_DIR = Path(os.getenv("WEB_DIR", "")).resolve() if os.getenv("WEB_DIR") else None
if WEB_DIR and WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")
