"""Guard tests for tools/check_touch_targets.py (Task C)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import check_touch_targets as guard  # noqa: E402


def _tree(tmp_path, mobile_js, css=None):
    (tmp_path / "mobile/src").mkdir(parents=True)
    (tmp_path / "mobile/src/Screen.js").write_text(mobile_js)
    (tmp_path / "mobile/App.js").write_text("")
    (tmp_path / "frontend/src").mkdir(parents=True)
    (tmp_path / "frontend/src/index.css").write_text(css if css is not None
        else "@media (pointer: coarse) { button { min-height: 44px; "
             "min-width: 44px; } }")
    return tmp_path


def test_small_touchable_flagged(tmp_path):
    root = _tree(tmp_path, """
        const s = StyleSheet.create({ btn: { width: 32, height: 32 } });
        const X = () => <TouchableOpacity style={s.btn}><Text>x</Text>
        </TouchableOpacity>;""")
    assert len(guard.mobile_violations(root)) == 1
    assert guard.web_violations(root) == []


def test_hitslop_compensation_passes(tmp_path):
    root = _tree(tmp_path, """
        const s = StyleSheet.create({ btn: { width: 24, height: 24 } });
        const X = () => <TouchableOpacity style={s.btn} hitSlop={10}>
        <Text>x</Text></TouchableOpacity>;""")
    assert guard.mobile_violations(root) == []


def test_44_and_content_led_pass_icon_glyph_ignored(tmp_path):
    root = _tree(tmp_path, """
        const s = StyleSheet.create({
          btn: { height: 44 }, chip: { paddingVertical: 6 },
          glyph: { width: 18, height: 18 } });
        const X = () => <>
          <TouchableOpacity style={s.btn}><View style={s.glyph} />
          </TouchableOpacity>
          <Pressable style={s.chip}><Text>c</Text></Pressable></>;""")
    assert guard.mobile_violations(root) == []


def test_web_floor_required(tmp_path):
    root = _tree(tmp_path, "", css="button { min-height: 32px; }")
    assert len(guard.web_violations(root)) == 3


def test_real_tree_is_clean():
    assert guard.web_violations() == []
    assert guard.mobile_violations() == []
