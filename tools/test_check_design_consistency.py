"""Guard tests for tools/check_design_consistency.py."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import check_design_consistency as guard  # noqa: E402


def _tree(tmp_path):
    (tmp_path / "frontend/src/components/ui").mkdir(parents=True)
    (tmp_path / "mobile/src/components/ui").mkdir(parents=True)
    (tmp_path / "frontend/src/index.css").write_text(
        ":root { --state-disabled-opacity: .55; --shadow-card: x; "
        "--shadow-dialog: x; --state-pressed-opacity: .88; "
        "--shadow-sheet: x; --icon-md: 22px; }\n"
        ".dark { --state-disabled-opacity: .55; --shadow-card: x; "
        "--shadow-dialog: x; }\n"
        "@media (hover: hover) and (pointer: fine) {}\n"
        ':where(button:disabled, [aria-disabled="true"]) {}\n'
        ':not(:disabled):not([aria-disabled="true"]):active {}\n'
        "::placeholder {}\n"
        '.shaary-btn[data-variant="primary"] {}\n'
        "@keyframes shaary-spin {}\n"
        "@media (forced-colors: active) {}\n")
    (tmp_path / "frontend/src/components/ui/primitives.js").write_text(
        "shaary-btn shaary-chip useId aria-describedby BUTTON_SIZES")
    icons = "const ICONS = {\n    home: Home, trash: Trash2,\n};\n"
    (tmp_path / "frontend/src/components/ui/Icon.js").write_text(icons)
    (tmp_path / "mobile/src/components/ui/Icon.js").write_text(icons)
    (tmp_path / "mobile/src/theme.js").write_text(
        "typeScale iconSize disabledOpacity pressedOpacity")
    (tmp_path / "mobile/src/components/ui/primitives.js").write_text(
        "pressed pressed pressed pressed pressed "
        "stateTokens.disabledOpacity")
    (tmp_path / "frontend/tailwind.config.js").write_text(
        "xs: ['12px'] sm: ['14px'] base: ['16px'] lg: ['20px'] "
        "'2xl': ['26px'] DEFAULT: '12px' '2xl': '20px' "
        "'3xl': '28px' full: '999px'")
    (tmp_path / "mobile/App.js").write_text(
        "palette.navActive palette.surface")
    return tmp_path


def test_clean_tree_passes(tmp_path):
    assert guard.structural(_tree(tmp_path)) == []


def test_icon_parity_break_flagged(tmp_path):
    root = _tree(tmp_path)
    (root / "mobile/src/components/ui/Icon.js").write_text(
        "const ICONS = {\n    home: Home,\n};\n")
    problems = guard.structural(root)
    assert any("parity" in p for p in problems)


def test_static_light_header_flagged(tmp_path):
    root = _tree(tmp_path)
    (root / "mobile/App.js").write_text(
        "headerStyle: { backgroundColor: colors.surface }, "
        "headerTintColor: colors.primary, #FEF3C7")
    problems = guard.structural(root)
    assert any("static light" in p for p in problems)
    assert any("hand hex" in p for p in problems)


def test_media_overlay_shadow_flagged(tmp_path):
    root = _tree(tmp_path)
    (root / "frontend/src/components/ui/feedback.js").write_text(
        'boxShadow: "0 6px 20px var(--media-overlay)"')
    problems = guard.structural(root)
    assert any("shadow colour" in p for p in problems)


def test_metrics_count_handrolled(tmp_path):
    root = _tree(tmp_path)
    (root / "frontend/src/Page.js").write_text(
        '<button className="text-[13px] rounded-[14px] font-black">x</button>'
        '<button className="hover:opacity-90">y</button>'
        # Arrow attribute before className: the '>' in => must not
        # truncate the opening tag before its hover: class.
        '<button onClick={() => go()} className="hover:opacity-90">z</button>')
    (root / "mobile/src/Screen.js").write_text(
        "<TouchableOpacity><Text style={{ fontSize: 13, "
        'fontWeight: "900", borderRadius: 14 }} /></TouchableOpacity>')
    m = guard.metrics(root)
    assert m["web_buttons_no_hover"] == 1
    assert m["web_text_offscale"] == 1
    assert m["web_rounded_offtoken"] == 1
    assert m["web_font_black"] == 1
    assert m["mob_touchable_opacity"] == 1
    assert m["mob_fontsize_offscale"] == 1
    assert m["mob_weight_800_900"] == 1
    assert m["mob_radius_offtoken"] == 1


def test_tailwind_rebind_revert_flagged(tmp_path):
    root = _tree(tmp_path)
    (root / "frontend/tailwind.config.js").write_text("module.exports = {};")
    problems = guard.structural(root)
    assert any("rebound" in p for p in problems)
