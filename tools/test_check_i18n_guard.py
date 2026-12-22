#!/usr/bin/env python3
"""Fixture tests for the prevent-new-untranslated-copy guard.

Run: python3 -m unittest tools.test_check_i18n_guard
     python3 tools/test_check_i18n_guard.py
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_i18n_guard as guard

ARABIC_LINE = '    "مرحبا": "Hello",'


class DictionaryExemptionTest(unittest.TestCase):
    def test_mobile_dictionaries_are_exempt(self):
        for lang in ("en", "ur", "hi", "bn", "fr"):
            self.assertFalse(
                guard.is_violation(f"mobile/src/i18n/{lang}.js", ARABIC_LINE),
                lang)

    def test_web_chunks_still_exempt(self):
        self.assertFalse(
            guard.is_violation("frontend/src/i18n/auto_en.json", ARABIC_LINE))

    def test_lookalike_paths_are_not_exempt(self):
        for path in ("mobile/src/i18n/ar.js", "mobile/src/i18n/xx.js",
                     "mobile/src/screens/i18n/en.js",
                     "mobile/src/i18n/en.test.js",
                     "frontend/src/i18n/auto_xx.json"):
            self.assertTrue(guard.is_violation(path, ARABIC_LINE), path)

    def test_new_untranslated_copy_still_fails(self):
        self.assertTrue(guard.is_violation(
            "mobile/src/screens/HomeScreen.js", '<Text>مرحبا بالعالم</Text>'))
        self.assertFalse(guard.is_violation(
            "mobile/src/screens/HomeScreen.js", '<Text>{t("مرحبا بالعالم")}</Text>'))


if __name__ == "__main__":
    unittest.main()
