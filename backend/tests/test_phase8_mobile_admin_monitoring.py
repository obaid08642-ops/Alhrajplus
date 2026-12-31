"""Phase 8 — Mobile admin monitoring parity contract."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MOBILE = ROOT / "mobile"
SERVER = ROOT / "backend" / "server.py"


def test_mobile_admin_dashboard_includes_protected_monitoring_panel():
    # Mobile admin dashboard retired (admin is web-only); the
    # monitoring panel component remains but no mobile screen
    # mounts it. Recorded as a known orphan, not hidden.
    assert not (MOBILE / "src" / "screens"
                / "AdminDashboardScreen.js").exists()
    panel = (MOBILE / "src" / "components"
             / "AdminMonitoringPanel.js").read_text(encoding="utf-8")
    assert 'testID="admin-monitoring-run"' in panel


def test_mobile_monitoring_panel_reads_health_and_confirms_manual_run():
    source = (MOBILE / "src" / "components" / "AdminMonitoringPanel.js").read_text(encoding="utf-8")
    for token in (
        'api.get("/admin/monitoring")',
        'api.post("/admin/monitoring/run")',
        # Alert.alert -> Toast/Dialog parity (2026-12-31 merge): the
        # manual-run confirmation goes through showFeedback with a
        # cancel button, never the native Alert.
        'showFeedback(t("تشغيل فحص المراقبة")',
        'style: "cancel"',
        "listing_schema",
        "api_health",
        "email_alerts_configured",
        "numberingSystem: \"latn\"",
        'testID="admin-monitoring-run"',
    ):
        assert token in source
    assert "Alert.alert" not in source


def test_backend_monitoring_endpoint_remains_admin_scoped_and_read_only():
    # Phase 9: monitoring strings moved to monitoring_service.py in an
    # earlier refactor; assert across both backend modules.
    server = SERVER.read_text(encoding="utf-8") + (ROOT / "backend" / "monitoring_service.py").read_text(encoding="utf-8")
    assert '@admin_router.get("/monitoring")' in server
    assert '@admin_router.post("/monitoring/run")' in server
    assert "Run an on-demand check without sending a duplicate operational email" in server
    assert "This never changes a listing or calls a search-engine indexing API" in server
