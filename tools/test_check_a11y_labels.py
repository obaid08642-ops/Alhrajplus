#!/usr/bin/env python3
"""Fixture tests for the accessibility-label guard helpers.

Run: python3 -m unittest tools.test_check_a11y_labels
     python3 tools/test_check_a11y_labels.py
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_a11y_labels as guard


class HtmlForValuesTest(unittest.TestCase):
    def test_quoted_template_and_bare_forms(self):
        s = ('<label htmlFor="name-gate-input">x</label>'
             '<label htmlFor={`row-${id}`}>y</label>'
             '<label htmlFor={inputId}>z</label>')
        self.assertEqual(guard.html_for_values(s),
                         {"name-gate-input", "row-${id}", "inputId"})


class CommentAndTestFileTest(unittest.TestCase):
    def test_comment_mentioning_select_is_not_a_field(self):
        s = "// A <select> value is a string\nconst x = 1;\n"
        self.assertTrue(guard.in_comment_line(s, s.index("<select>")))
        s2 = "const el = <select id=\"a\" />;\n"
        self.assertFalse(guard.in_comment_line(s2, s2.index("<select")))

    def test_test_files(self):
        self.assertTrue(guard.is_test_file(
            "frontend/src/hooks/useFocusTrap.test.js"))
        self.assertTrue(guard.is_test_file(
            "frontend/src/__tests__/designSystemBatch1.test.js"))
        self.assertFalse(guard.is_test_file(
            "frontend/src/pages/WorkflowPage.js"))


if __name__ == "__main__":
    unittest.main()
