"""Loopback guard proof for tools/load_burst.py + tools/load_http.py.

Run: python3 -m unittest tools.test_load_guard  (from repo root)
 or: python3 tools/test_load_guard.py
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from load_guard import (  # noqa: E402
    assert_loopback_http_base,
    assert_loopback_mongo_uri,
)

ENV = {}


class HttpBaseTest(unittest.TestCase):
    def test_loopback_accepted(self):
        for base in ("http://127.0.0.1:8124", "http://localhost:8123",
                     "http://127.0.0.2:8124", "http://[::1]:8124",
                     "https://localhost:8443"):
            self.assertTrue(
                assert_loopback_http_base(base, env=ENV).startswith("http"),
                base)
        self.assertEqual(
            assert_loopback_http_base("http://127.0.0.1:8124/", env=ENV),
            "http://127.0.0.1:8124")

    def test_production_and_remote_refused(self):
        for base in ("https://shaary.net", "https://api.shaary.net",
                     "https://staging.shaary.net",
                     "https://staging.example.com",
                     "http://192.168.1.10:8124", "http://10.0.0.5:8124",
                     "http://0.0.0.0:8124"):
            with self.assertRaises(ValueError, msg=base):
                assert_loopback_http_base(base, env=ENV)

    def test_host_confusion_refused(self):
        for base in ("https://staging@shaary.net",
                     "https://user:pass@localhost:8124",
                     "https://shaary.net.", "http://localhost.",
                     "https://shaary%2enet", "http://2130706433:8124",
                     "http://0x7f000001:8124", "http://0177.0.0.1:8124",
                     "http://127.1:8124", "http://[::ffff:127.0.0.1]:8124",
                     "http://localhost:8124/path",
                     "http://localhost:8124?x=1",
                     "ftp://localhost:8124", "", "localhost:8124"):
            with self.assertRaises(ValueError, msg=base):
                assert_loopback_http_base(base, env=ENV)

    def test_no_override(self):
        with self.assertRaises(ValueError):
            assert_loopback_http_base(
                "http://127.0.0.1:8124", env={"ALLOW_PROD": "1"})


class MongoUriTest(unittest.TestCase):
    def test_loopback_accepted(self):
        for uri in ("mongodb://127.0.0.1:27099",
                    "mongodb://localhost:27099/shaary_load",
                    "mongodb://[::1]:27099",
                    "mongodb://127.0.0.1:27099,127.0.0.2:27099/db"):
            self.assertEqual(assert_loopback_mongo_uri(uri, env=ENV), uri)

    def test_remote_and_confusion_refused(self):
        for uri in ("mongodb://db.shaary.net:27017/prod",
                     "mongodb://user:pass@127.0.0.1:27099",
                     "mongodb+srv://cluster.example.net/db",
                     "mongodb://127.0.0.1:27099,db.example.net:27017/db",
                     "mongodb://2130706433:27099",
                     "mongodb://staging@shaary.net:27017"):
            with self.assertRaises(ValueError, msg=uri):
                assert_loopback_mongo_uri(uri, env=ENV)


if __name__ == "__main__":
    unittest.main()
