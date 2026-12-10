"""Phase 6 slice 6A: category icon registries match the taxonomy.

Every main category and subcategory (incl. jobs sectors) has exactly one
vector icon, generated into web+mobile registries with named imports.
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
import taxonomy as T  # noqa: E402

WEB = (ROOT / "frontend" / "src" / "lib" / "categoryIcons.js").read_text(encoding="utf-8")
MOBILE = (ROOT / "mobile" / "src" / "categoryIcons.js").read_text(encoding="utf-8")


def test_every_category_and_subcategory_has_generated_icon():
    mains = [c for c in T.TAXONOMY]
    assert len([c for c in mains if c["key"] != "all"]) == 20
    for cat in mains:
        assert cat["icon"], cat["key"]
        for text in (WEB, MOBILE):
            assert f'{cat["key"]}: "{cat["icon"]}"' in text, cat["key"]
        for sub in cat["subcategories"]:
            assert sub["icon"], sub["key"]
            for text in (WEB, MOBILE):
                assert f'{sub["key"]}: "{sub["icon"]}"' in text, sub["key"]


def test_registries_use_named_imports_not_namespace():
    for text in (WEB, MOBILE):
        assert "import * as Icons" not in text
        assert "strokeWidth={2}" in text


def test_generator_check_passes():
    result = subprocess.run(
        [sys.executable, str(ROOT / "tools" / "gen_category_icons.py"), "--check"],
        capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
