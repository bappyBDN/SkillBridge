"""create_admin.py recovers existing admins: password reset, verified email, MFA drop."""
import os
import sys
import tempfile
import uuid

from fastapi.testclient import TestClient

_TMP = tempfile.mkdtemp(prefix="sb_create_admin_")
os.environ.setdefault("DB_PATH", os.path.join(_TMP, "test.db"))
os.environ.setdefault("PBKDF2_ITERATIONS", "1000")
os.environ["SEED_DEMO"] = "false"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import main
import create_admin

client = TestClient(main.app)
OLD = "0ld-Admin-Passw0rd"
NEW = "N3w-Admin-Passw0rd"


def run_script(monkeypatch, *args):
    monkeypatch.setattr(sys, "argv", ["create_admin.py", *args])
    create_admin.main()


def test_new_admin_is_verified(monkeypatch):
    email = uuid.uuid4().hex + "@example.com"
    run_script(monkeypatch, "--email", email, "--name", "New Admin", "--password", OLD)
    row = main.one("SELECT * FROM users WHERE email=?", (email,))
    assert row["email_verified"]
    assert main.one("SELECT role FROM user_roles WHERE user_id=?", (row["id"],))["role"] == "admin"
    assert client.post("/api/auth/login", json={"email": email, "password": OLD}).status_code == 200


def test_existing_admin_password_reset_mfa_drop_and_lockout_cleared(monkeypatch):
    email = uuid.uuid4().hex + "@example.com"
    run_script(monkeypatch, "--email", email, "--name", "Admin", "--password", OLD)
    # Simulate the lost-password state plus MFA and an active lockout.
    main.run("UPDATE users SET pw_hash='', salt=NULL, mfa_enabled=1, mfa_secret='JBSWY3DPEHPK3PXP' WHERE email=?", (email,))
    for _ in range(6):
        main.throttle_fail(f"login:email:{email}")

    run_script(monkeypatch, "--email", email, "--password", NEW, "--disable-mfa")

    row = main.one("SELECT * FROM users WHERE email=?", (email,))
    assert int(row["mfa_enabled"]) == 0 and row["mfa_secret"] is None
    r = client.post("/api/auth/login", json={"email": email, "password": NEW})
    assert r.status_code == 200, r.text
    assert "token" in r.json()
    main.run("DELETE FROM auth_throttle")
