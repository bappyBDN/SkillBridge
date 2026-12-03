"""Provision a TalentForge Super Admin from the running backend environment.

Run from the backend directory on the deployed service:
    python create_admin.py

The password is entered interactively (not stored in source or shell history).
Existing accounts are promoted only after an explicit confirmation.

Non-interactive (CI / provisioning):
    python create_admin.py --email you@example.com --name "Your Name" --password '...'

    python create_admin.py --email you@example.com --name "Your Name" --promote

Recover an existing admin (reset password, optionally drop a lost authenticator):
    python create_admin.py --email you@example.com --password '...' [--disable-mfa]
"""
import getpass
import os
import re
import secrets
import sys
import time

# Load the repo-root .env so DATABASE_URL (e.g. Neon) is picked up locally, but
# only when no database was chosen explicitly: DB_PATH must never be silently
# overridden by the production DATABASE_URL in .env.
if not os.getenv("DB_PATH") and not os.getenv("DATABASE_URL") and os.getenv("SKILLBRIDGE_NO_DOTENV") != "1":
    try:
        from dotenv import load_dotenv
        for candidate in (os.path.join(os.path.dirname(__file__), "..", ".env"),
                          os.path.join(os.path.dirname(__file__), ".env")):
            if os.path.exists(candidate):
                load_dotenv(candidate)
    except ImportError:
        pass

from main import email_fingerprint, hash_pw, one, run
from enterprise import ensure_admin_console_schema


def _arg(name, default=None):
    flag = "--" + name
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return default


def main():
    ensure_admin_console_schema()
    email = (_arg("email") or input("Admin email: ")).strip().lower()
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise SystemExit("A valid email address is required.")

    promote = "--promote" in sys.argv
    password = _arg("password")
    name = _arg("name")

    existing = one("SELECT id,name FROM users WHERE email=?", (email,))
    if existing:
        if promote or (password is not None):
            user_id = existing["id"]
            if password is not None:
                if len(password) < 8:
                    raise SystemExit("Use a password with at least 8 characters.")
                # Reset the password on the existing account (account recovery).
                run("UPDATE users SET pw_hash=?, salt=NULL WHERE id=?", (hash_pw(password), user_id))
                print("Password reset for the existing account.")
        else:
            print(f"Found existing account: {existing['name']} ({email})")
            confirm = input("Promote this account to Super Admin? Type PROMOTE: ").strip()
            if confirm != "PROMOTE":
                raise SystemExit("No changes made.")
            user_id = existing["id"]
    else:
        if not name:
            name = input("Admin display name: ").strip()
        if not name:
            raise SystemExit("A display name is required.")
        if not password:
            password = getpass.getpass("New admin password (minimum 8 characters): ")
            confirm_password = getpass.getpass("Confirm password: ")
            if len(password) < 8:
                raise SystemExit("Use a password with at least 8 characters.")
            if password != confirm_password:
                raise SystemExit("Passwords do not match.")
        elif len(password) < 8:
            raise SystemExit("Use a password with at least 8 characters.")
        salt = secrets.token_hex(16)
        user_id = run(
            "INSERT INTO users(email,name,salt,pw_hash,created) VALUES (?,?,?,?,?)",
            (email, name, salt, hash_pw(password, salt), time.time()),
        )

    # The operator chose this address, so treat it as verified.
    run("UPDATE users SET email_verified=COALESCE(email_verified, ?) WHERE id=?", (time.time(), user_id))
    if "--disable-mfa" in sys.argv:
        # Two-step verification is permanently off platform-wide; this only
        # clears stale columns left from when it existed.
        run("UPDATE users SET mfa_enabled=0, mfa_secret=NULL, mfa_recovery=NULL WHERE id=?", (user_id,))
        print("Cleared any stored two-step verification data for this account.")
    # Clear sign-in lockouts left by earlier failed attempts: the legacy
    # per-email key and every per-(email, IP) key (SEC-17).
    run("DELETE FROM auth_throttle WHERE key=? OR key LIKE ?",
        (f"login:email:{email}", f"login:email-ip:{email_fingerprint(email)}:%"))

    run(
        """INSERT INTO user_roles(user_id,role) VALUES (?, 'admin')
           ON CONFLICT(user_id) DO UPDATE SET role='admin'""",
        (user_id,),
    )
    run(
        """INSERT INTO admin_staff_roles(user_id,admin_role,updated_by,updated_at)
           VALUES (?, 'super_admin', ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET admin_role='super_admin',
           updated_by=excluded.updated_by, updated_at=excluded.updated_at""",
        (user_id, user_id, time.time()),
    )
    print("\nSuper Admin provisioned successfully.")
    print(f"Email: {email}")
    print("Sign in through the TalentForge sign-in page; the Admin Console appears automatically for admin accounts.")


if __name__ == "__main__":
    main()
