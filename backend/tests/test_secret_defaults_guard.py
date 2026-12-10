"""Fail-closed secret defaults: repository-known JWT/admin credentials are
refused at startup unless APP_ENV/ENVIRONMENT explicitly declares a
dev/test environment. Previously they were refused only when the runtime
looked like production (APP_ENV=prod/staging or RENDER=true), so a deploy
that forgot to mark itself production silently ran on known credentials.
"""
import pytest

import server


@pytest.fixture()
def known_defaults(monkeypatch):
    monkeypatch.setattr(server, "JWT_SECRET", server._KNOWN_JWT_SECRET_DEFAULT)
    monkeypatch.setattr(server, "ADMIN_PASSWORD", server._KNOWN_ADMIN_PASSWORD_DEFAULT)


def test_rejects_defaults_when_env_unset(monkeypatch, known_defaults):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    with pytest.raises(RuntimeError) as exc:
        server._assert_no_known_secret_defaults()
    assert "JWT_SECRET" in str(exc.value)
    assert "ADMIN_PASSWORD" in str(exc.value)


def test_rejects_defaults_in_production_like_env(monkeypatch, known_defaults):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    with pytest.raises(RuntimeError):
        server._assert_no_known_secret_defaults()


def test_rejects_defaults_in_unknown_env(monkeypatch, known_defaults):
    monkeypatch.setenv("APP_ENV", "qa-cluster-7")
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    with pytest.raises(RuntimeError):
        server._assert_no_known_secret_defaults()


@pytest.mark.parametrize("env", ["dev", "development", "test", "local"])
def test_allows_defaults_only_in_explicit_dev_env(monkeypatch, known_defaults, env):
    monkeypatch.setenv("APP_ENV", env)
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    server._assert_no_known_secret_defaults()  # must not raise


def test_environment_var_also_counts(monkeypatch, known_defaults):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.setenv("ENVIRONMENT", "development")
    server._assert_no_known_secret_defaults()  # must not raise


def test_real_secrets_pass_without_dev_env(monkeypatch):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    monkeypatch.setattr(server, "JWT_SECRET", "x" * 48)
    monkeypatch.setattr(server, "ADMIN_PASSWORD", "y" * 32)
    server._assert_no_known_secret_defaults()  # must not raise
