"""Forgot-password sends the reset link over SMTP; SMTP alone does not force
email verification at sign-up."""
import os
import smtplib
import sys
import tempfile
import uuid

from fastapi.testclient import TestClient

_TMP = tempfile.mkdtemp(prefix="sb_reset_mail_")
os.environ.setdefault("DB_PATH", os.path.join(_TMP, "test.db"))
os.environ.setdefault("PBKDF2_ITERATIONS", "1000")
os.environ["SEED_DEMO"] = "false"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import main

client = TestClient(main.app)
PASSWORD = "Str0ng-Passw0rd-2026"
NEW_PASSWORD = "N3w-Str0ng-Passw0rd-2027"


class FakeSMTP:
    sent = []
    logins = []

    def __init__(self, host, port, timeout=None):
        self.host, self.port = host, port

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def starttls(self):
        self.tls = True

    def login(self, user, password):
        FakeSMTP.logins.append(user)

    def send_message(self, message):
        FakeSMTP.sent.append(message)


def smtp(monkeypatch):
    for key, value in {"SMTP_HOST": "smtp-relay.example.test", "SMTP_PORT": "587",
                       "SMTP_FROM": "noreply@example.test", "SMTP_USER": "relay-user",
                       "SMTP_PASSWORD": "relay-secret", "APP_BASE_URL": "https://app.example.test"}.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("REQUIRE_EMAIL_VERIFICATION", raising=False)
    FakeSMTP.sent.clear()
    FakeSMTP.logins.clear()
    monkeypatch.setattr(smtplib, "SMTP", FakeSMTP)


def test_signup_still_auto_verifies_when_smtp_is_configured(monkeypatch):
    smtp(monkeypatch)
    email = uuid.uuid4().hex + "@example.com"
    r = client.post("/api/auth/register", json={"email": email, "name": "Mail User", "password": PASSWORD})
    assert r.status_code == 200 and r.json()["email_verification"] == "auto"
    assert main.one("SELECT email_verified FROM users WHERE email=?", (email,))["email_verified"]
    assert FakeSMTP.sent == []


def test_forgot_password_emails_a_working_reset_link(monkeypatch):
    smtp(monkeypatch)
    email = uuid.uuid4().hex + "@example.com"
    client.post("/api/auth/register", json={"email": email, "name": "Reset User", "password": PASSWORD})

    r = client.post("/api/auth/forgot-password", json={"email": email})
    assert r.status_code == 200
    assert len(FakeSMTP.sent) == 1 and FakeSMTP.logins == ["relay-user"]
    message = FakeSMTP.sent[0]
    assert message["To"] == email and message["From"] == "noreply@example.test"
    text = message.get_body(("plain",)).get_content()
    html = message.get_body(("html",)).get_content()
    link = next(line for line in text.splitlines() if "reset-password?token=" in line).strip()
    assert link.startswith("https://app.example.test/#/reset-password?token=")
    assert "Choose a new password" in html

    token = link.split("token=", 1)[1]
    reset = client.post("/api/auth/reset-password", json={"token": token, "password": NEW_PASSWORD})
    assert reset.status_code == 200, reset.text
    assert client.post("/api/auth/login", json={"email": email, "password": NEW_PASSWORD}).status_code == 200
    main.run("DELETE FROM auth_throttle")


def test_unknown_address_sends_nothing_and_reveals_nothing(monkeypatch):
    smtp(monkeypatch)
    r = client.post("/api/auth/forgot-password", json={"email": "nobody-" + uuid.uuid4().hex + "@example.com"})
    assert r.status_code == 200 and "reset link" in r.json()["message"]
    assert FakeSMTP.sent == []
    main.run("DELETE FROM auth_throttle")
