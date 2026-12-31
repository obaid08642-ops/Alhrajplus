"""Phase 11 — Premium bottom-navigation parity contracts."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_web_bottom_navigation_uses_premium_outline_icons_and_transparent_notch():
    source = (ROOT / "frontend" / "src" / "components" / "layout" / "BottomNav.js").read_text(encoding="utf-8")

    for token in (
        'data-testid={`nav-icon-${key}`}',
        'fill="none"',
        'backgroundColor: "var(--lime)"',
        'color: "var(--on-lime)"',
        'backgroundColor: active ? "var(--nav-active-bg)" : "transparent"',
        'data-testid="nav-post-fab"',
    ):
        assert token in source


def test_mobile_navigation_variants_share_dimensions_icon_halos_and_lime_fab():
    primary = (ROOT / "mobile" / "src" / "components" / "FloatingTabBar.js").read_text(encoding="utf-8")
    standalone = (ROOT / "mobile" / "src" / "components" / "StandaloneFloatingTabBar.js").read_text(encoding="utf-8")

    # Batch 2 unified both bars into one FloatingTabBar core;
    # standalone is a re-export shim, dimensions live once.
    for token in (
        'export const BAR_HEIGHT = 68',
        'export const FAB_W = 52',
        'export const FAB_H = 76',
        'export const FAB_PROTRUDE = 24',
        'export const FAB_RING = 7',
        "iconHalo:",
    ):
        assert token in primary
    assert 'from "./FloatingTabBar"' in standalone
    assert "pulseRing" not in standalone
    assert "burstRing" not in standalone
