"""Shared test configuration.

The backend fails closed (SEC-05): one-time tokens are echoed in API responses
and the unlimited-exam QA list is honoured only when ENV is *explicitly* a
development/test value. The suite runs as ENV=test so registration returns a
sign-in token, exactly like a local development deployment.
"""
import os

os.environ.setdefault("ENV", "test")
