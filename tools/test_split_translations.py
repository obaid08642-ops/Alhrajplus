#!/usr/bin/env python3
"""Unit tests for the Phase 9 translation bundle split + i18n guard rules.

Run: python3 tools/test_split_translations.py

The deliberately-broken cases are the point: each one previously passed
silently (unknown language dropped, non-string shipped, hand-written
auto_xx.json exempted from the Arabic-literal guard).
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_i18n_guard as guard
import split_translations as split

TABLE = {
    "بحث": {"en": "Search", "ur": "تلاش", "hi": "खोज", "bn": "অনুসন্ধান", "fr": "Rechercher"},
    "حفظ": {"en": "Save", "ur": "", "hi": "सहेजें", "bn": "সংরক্ষণ", "fr": "Enregistrer"},
}


class SplitTest(unittest.TestCase):
    def test_chunks_carry_only_their_language(self):
        chunks = split.expected(TABLE)
        self.assertEqual(chunks["en"], {"بحث": "Search", "حفظ": "Save"})
        self.assertEqual(chunks["fr"]["بحث"], "Rechercher")

    def test_empty_translation_is_dropped_for_arabic_fallback(self):
        self.assertNotIn("حفظ", split.expected(TABLE)["ur"])

    def test_unknown_language_fails_instead_of_dropping(self):
        bad = {"بحث": {**TABLE["بحث"], "de": "Suche"}}
        with self.assertRaises(ValueError):
            split.expected(bad)

    def test_non_string_translation_fails(self):
        bad = {"بحث": {**TABLE["بحث"], "en": 42}}
        with self.assertRaises(ValueError):
            split.expected(bad)

    def test_non_map_entry_fails(self):
        with self.assertRaises(ValueError):
            split.expected({"بحث": "Search"})

    def test_committed_chunks_match_canonical_table(self):
        # The drift guard CI now runs; keep it honest in the unit suite too.
        chunks = split.expected()
        for lang, chunk in chunks.items():
            path = split.OUT_DIR / f"auto_{lang}.json"
            self.assertEqual(path.read_text(encoding="utf-8"), split.render(chunk), str(path))


class GuardExemptionTest(unittest.TestCase):
    ARABIC_LINE = 'const label = "نص عربي";'

    def test_generated_chunks_are_exempt(self):
        for lang in split.LANGS:
            self.assertFalse(guard.is_violation(f"frontend/src/i18n/auto_{lang}.json", self.ARABIC_LINE))

    def test_handwritten_chunk_names_are_not_exempt(self):
        self.assertTrue(guard.is_violation("frontend/src/i18n/auto_de.json", self.ARABIC_LINE))
        self.assertTrue(guard.is_violation("mobile/src/i18n/auto_en.json", self.ARABIC_LINE))
        self.assertTrue(guard.is_violation("frontend/src/pages/auto_en.json", self.ARABIC_LINE))

    def test_new_arabic_literal_is_caught_and_wrapped_is_not(self):
        self.assertTrue(guard.is_violation("frontend/src/pages/New.js", self.ARABIC_LINE))
        self.assertFalse(guard.is_violation("frontend/src/pages/New.js", 'const label = tr("نص عربي");'))


if __name__ == "__main__":
    unittest.main()
