#!/usr/bin/env python3
"""Unit tests for tools/check_deploy_env.py (Workers env truth).

Run: python3 -m unittest tools.test_check_deploy_env
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_deploy_env as guard  # noqa: E402

GOOD = {
    "ENVIRONMENT": "production",
    "SESSION_SIGNING_KEY": "x" * 40,
    "PUBLIC_SITE_URL": "https://www.example.com",
    "CORS_ORIGINS": "https://www.example.com",
    "DEFAULT_COUNTRY": "SA",
    "CRON_SECRET": "dummy-cron-secret",
}


class DeployEnvGuardTest(unittest.TestCase):
    def test_good_production_env_passes(self):
        errors, _warnings = guard.check(dict(GOOD))
        self.assertEqual(errors, [])

    def test_missing_required_fails_closed(self):
        errors, _ = guard.check({"ENVIRONMENT": "production"})
        for name in ("SESSION_SIGNING_KEY", "PUBLIC_SITE_URL",
                     "CORS_ORIGINS", "DEFAULT_COUNTRY", "CRON_SECRET"):
            self.assertTrue(any(name in e for e in errors), name)

    def test_retired_backend_names_do_not_satisfy_the_guard(self):
        env = {"APP_ENV": "production", "MONGO_URL": "mongodb://x",
               "DB_NAME": "shaary", "JWT_SECRET": "y" * 40,
               "REDIS_URL": "redis://x", "SITE_URL": "https://x.example"}
        errors, warnings = guard.check(env)
        self.assertTrue(errors)
        self.assertTrue(any("retired-backend" in w for w in warnings))

    def test_short_signing_key_and_wildcard_cors_rejected(self):
        env = dict(GOOD, SESSION_SIGNING_KEY="short", CORS_ORIGINS="*")
        errors, _ = guard.check(env)
        self.assertTrue(any("SESSION_SIGNING_KEY" in e for e in errors))
        self.assertTrue(any("CORS_ORIGINS" in e for e in errors))

    def test_half_vapid_pair_rejected(self):
        env = dict(GOOD, VAPID_PUBLIC_KEY="pub")
        errors, _ = guard.check(env)
        self.assertTrue(any("VAPID" in e for e in errors))

    def test_every_checked_name_is_declared_in_env_ts(self):
        declared = guard.declared_env_names()
        for name, _required, _note in guard.CHECKS:
            self.assertIn(name, declared)

    def test_wrangler_bindings_present(self):
        self.assertEqual(guard.wiring_errors(), [])


if __name__ == "__main__":
    unittest.main()
