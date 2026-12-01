"""Google sign-in: verified ID tokens create or link accounts; nothing else does."""
import os
import sys
import tempfile
import uuid

from fastapi.testclient import TestClient

_TMP = tempfile.mkdtemp(prefix="sb_google_auth_")
os.environ.setdefault("DB_PATH", os.path.join(_TMP, "test.db"))
os.environ.setdefault("PBKDF2_ITERATIONS", "1000")
os.environ["SEED_DEMO"] = "false"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import main

client = TestClient(main.app)
PASSWORD = "Str0ng-Passw0rd-2026"
CLIENT_ID = "test-client.apps.googleusercontent.com"


def google(monkeypatch, claims=None, error=None):
    monkeypatch.setattr(main, "GOOGLE_CLIENT_IDS", [CLIENT_ID])

    def fake_verify(credential):
        if error:
            raise error
        return claims

    monkeypatch.setattr(main, "_verify_google_credential", fake_verify)


def claims_for(email, sub=None, verified=True):
    return {"iss": "https://accounts.google.com", "aud": CLIENT_ID, "sub": sub or uuid.uuid4().hex,
            "email": email, "email_verified": verified, "name": "Google Person"}


def sign_in(role="candidate"):
    return client.post("/api/auth/google", json={"credential": "x" * 40, "role": role})


def me(token):
    return client.get("/api/auth/sessions", headers={"Authorization": "Bearer " + token})


def test_providers_exposes_only_the_public_client_id(monkeypatch):
    monkeypatch.setattr(main, "GOOGLE_CLIENT_IDS", [])
    assert client.get("/api/auth/providers").json() == {"google_client_id": None}
    monkeypatch.setattr(main, "GOOGLE_CLIENT_IDS", [CLIENT_ID])
    assert client.get("/api/auth/providers").json() == {"google_client_id": CLIENT_ID}


def test_disabled_without_client_id(monkeypatch):
    monkeypatch.setattr(main, "GOOGLE_CLIENT_IDS", [])
    assert sign_in().status_code == 404


def test_new_google_user_gets_verified_account_with_requested_role(monkeypatch):
    email = uuid.uuid4().hex + "@gmail.com"
    google(monkeypatch, claims_for(email))
    r = sign_in("company")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["created"] is True and body["token"]
    row = main.one("SELECT * FROM users WHERE email=?", (email,))
    assert row["email_verified"] and row["google_sub"]
    assert main.one("SELECT role FROM user_roles WHERE user_id=?", (row["id"],))["role"] == "company"
    # No local password exists, so password login cannot succeed.
    assert client.post("/api/auth/login", json={"email": email, "password": ""}).status_code in (401, 422)

    again = sign_in("candidate")
    assert again.status_code == 200 and again.json()["created"] is False
    roles = main.allr("SELECT role FROM user_roles WHERE user_id=?", (row["id"],))
    assert [r["role"] for r in roles] == ["company"]


def test_rejects_invalid_or_unverified_tokens(monkeypatch):
    google(monkeypatch, error=ValueError("bad signature"))
    assert sign_in().status_code == 401
    main.run("DELETE FROM auth_throttle")
    google(monkeypatch, claims_for(uuid.uuid4().hex + "@gmail.com", verified=False))
    assert sign_in().status_code == 401
    main.run("DELETE FROM auth_throttle")


def test_invalid_role_rejected_for_new_account(monkeypatch):
    google(monkeypatch, claims_for(uuid.uuid4().hex + "@gmail.com"))
    assert sign_in("admin").status_code == 422


def test_links_existing_verified_account_and_keeps_password(monkeypatch):
    email = uuid.uuid4().hex + "@example.com"
    client.post("/api/auth/register", json={"email": email, "name": "Existing", "password": PASSWORD})
    main.run("UPDATE users SET email_verified=1 WHERE email=?", (email,))
    google(monkeypatch, claims_for(email))
    r = sign_in()
    assert r.status_code == 200 and r.json()["created"] is False
    assert me(r.json()["token"]).status_code == 200
    assert client.post("/api/auth/login", json={"email": email, "password": PASSWORD}).status_code == 200


def test_linking_unverified_account_keeps_password_and_verifies_email(monkeypatch):
    # Admins created by create_admin.py have no email_verified timestamp; a
    # Google sign-in must never lock them out of password sign-in.
    email = uuid.uuid4().hex + "@example.com"
    client.post("/api/auth/register", json={"email": email, "name": "Provisioned Admin", "password": PASSWORD})
    main.run("UPDATE users SET email_verified=NULL WHERE email=?", (email,))
    existing = client.post("/api/auth/login", json={"email": email, "password": PASSWORD}).json()["token"]
    google(monkeypatch, claims_for(email))
    r = sign_in()
    assert r.status_code == 200
    assert me(existing).status_code == 200
    assert me(r.json()["token"]).status_code == 200
    assert client.post("/api/auth/login", json={"email": email, "password": PASSWORD}).status_code == 200
    assert main.one("SELECT email_verified FROM users WHERE email=?", (email,))["email_verified"]


def test_mfa_off_by_default_google_and_password_sign_in_skip_codes(monkeypatch):
    email = uuid.uuid4().hex + "@gmail.com"
    google(monkeypatch, claims_for(email))
    sign_in()
    main.run("UPDATE users SET mfa_enabled=1, mfa_secret='JBSWY3DPEHPK3PXP' WHERE email=?", (email,))
    body = sign_in().json()
    assert body.get("token") and "mfa_required" not in body
    assert client.post("/api/auth/mfa/enroll", json={"email": email, "password": "x"}).status_code == 404


def test_mfa_still_required_for_google_sign_in(monkeypatch):
    monkeypatch.setattr(main, "MFA_ENABLED", True)
    email = uuid.uuid4().hex + "@gmail.com"
    google(monkeypatch, claims_for(email))
    sign_in()
    main.run("UPDATE users SET mfa_enabled=1, mfa_secret='JBSWY3DPEHPK3PXP' WHERE email=?", (email,))
    body = sign_in().json()
    assert body["mfa_required"] is True and "token" not in body


def test_google_only_account_sets_first_password_then_signs_in_manually(monkeypatch):
    email = uuid.uuid4().hex + "@gmail.com"
    google(monkeypatch, claims_for(email))
    token = sign_in().json()["token"]
    headers = {"Authorization": "Bearer " + token}
    assert client.get("/api/auth/mfa/status", headers=headers).json()["has_password"] is False

    r = client.post("/api/auth/change-password", headers=headers,
                    json={"current_password": "", "new_password": PASSWORD})
    assert r.status_code == 200, r.text
    assert client.get("/api/auth/mfa/status", headers=headers).json()["has_password"] is True
    assert client.post("/api/auth/login", json={"email": email, "password": PASSWORD}).status_code == 200

    # Once a password exists, changing it requires the current one again.
    again = client.post("/api/auth/change-password", headers=headers,
                        json={"current_password": "", "new_password": "An0ther-Passw0rd-2026"})
    assert again.status_code == 401
    main.run("DELETE FROM auth_throttle")


def test_admin_and_company_owner_endpoints_skip_mfa_gate_when_mfa_is_off(monkeypatch):
    import enterprise
    monkeypatch.setattr(enterprise, "IS_PRODUCTION", True)
    for role in ("admin", "company_owner"):
        user = {"id": -1, "_mfa_verified": False}
        monkeypatch.setattr(enterprise, "role_of", lambda u, r=role: r)
        monkeypatch.setattr(enterprise, "MFA_ENABLED", False)
        enterprise.require_role(user, role)  # no mfa_enrollment_required
        monkeypatch.setattr(enterprise, "MFA_ENABLED", True)
        try:
            enterprise.require_role(user, role)
            raise AssertionError("expected mfa_enrollment_required")
        except main.HTTPException as exc:
            assert exc.detail == "mfa_enrollment_required"
