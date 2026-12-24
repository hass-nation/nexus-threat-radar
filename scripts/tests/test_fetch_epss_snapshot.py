"""Offline unit tests for the KEV + EPSS snapshot job."""
import importlib.util
import sys
import unittest
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "fetch_epss_snapshot", Path(__file__).resolve().parents[1] / "fetch-epss-snapshot.py"
)
mod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

NOW = datetime(2026, 12, 24, 6, 10, tzinfo=timezone.utc)


def epss_response(cves, model="v2025.03.14"):
    return {
        "status": "OK",
        "status-code": 200,
        "data": [
            {"cve": c, "epss": "0.123456789", "percentile": "0.9", "date": "2026-12-23", "model_version": model}
            for c in cves
        ],
    }


def requested(url):
    return urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["cve"][0].split(",")


class KevTests(unittest.TestCase):
    def test_unique_valid_cves_in_order(self):
        raw = {"vulnerabilities": [{"cveID": "CVE-2021-44228"}, {"cveID": "cve-2020-0001"},
                                   {"cveID": "CVE-2021-44228"}, {"cveID": "bad"}, "x"]}
        self.assertEqual(mod.kev_cves(raw), ["CVE-2021-44228", "CVE-2020-0001"])


class EpssParseTests(unittest.TestCase):
    def test_keeps_requested_in_range_scores_rounded(self):
        raw = {"status": "OK", "data": [
            {"cve": "CVE-2021-44228", "epss": "0.943581", "percentile": "0.999611", "date": "2026-12-23"},
            {"cve": "CVE-2099-0001", "epss": "0.5", "percentile": "0.5"},
            {"cve": "CVE-2020-0001", "epss": "1.5", "percentile": "0.5"},
            {"cve": "CVE-2020-0002", "epss": None, "percentile": "0.5"},
        ]}
        scores, dates, _ = mod.parse_epss(raw, {"CVE-2021-44228", "CVE-2020-0001", "CVE-2020-0002"})
        self.assertEqual(scores, {"CVE-2021-44228": [0.94358, 0.99961]})
        self.assertEqual(dates, {"2026-12-23"})

    def test_rejects_error_status(self):
        with self.assertRaises(ValueError):
            mod.parse_epss({"status": "ERROR", "data": []}, set())


class SnapshotTests(unittest.TestCase):
    def test_batches_of_100_and_full_snapshot(self):
        cves = [f"CVE-2026-{i:04d}" for i in range(1, 251)]
        calls = []

        def fetch(url):
            calls.append(url)
            return epss_response(requested(url))

        snap = mod.build_snapshot(cves, fetch=fetch, now=NOW)
        self.assertEqual([len(requested(u)) for u in calls], [100, 100, 50])
        self.assertEqual(snap["scored"], 250)
        self.assertEqual(snap["score_date"], "2026-12-23")
        self.assertEqual(snap["model_version"], "v2025.03.14")
        self.assertEqual(snap["generated_at"], "2026-12-24T06:10:00Z")
        self.assertEqual(snap["scores"]["CVE-2026-0001"], [0.12346, 0.9])
        self.assertEqual(snap["errors"], [])

    def test_one_failed_batch_is_reported_when_coverage_is_enough(self):
        cves = [f"CVE-2026-{i:04d}" for i in range(1, 1001)]

        def fetch(url):
            if "CVE-2026-0001" in requested(url):
                raise RuntimeError("boom")
            return epss_response(requested(url))

        snap = mod.build_snapshot(cves, fetch=fetch, now=NOW)
        self.assertEqual(snap["scored"], 900)
        self.assertEqual(len(snap["errors"]), 1)

    def test_low_coverage_keeps_previous_snapshot(self):
        calls = []

        def fetch(url):
            calls.append(url)
            raise RuntimeError("down")

        cves = [f"CVE-2026-{i:04d}" for i in range(1, 1001)]
        with self.assertRaises(RuntimeError):
            mod.build_snapshot(cves, fetch=fetch, now=NOW)
        self.assertEqual(len(calls), mod.MAX_CONSECUTIVE_FAILURES)

    def test_retry_backs_off_then_raises(self):
        sleeps = []
        original = mod.fetch_json
        mod.fetch_json = lambda url: (_ for _ in ()).throw(ValueError("bad"))
        try:
            with self.assertRaises(RuntimeError):
                mod.fetch_with_retry("https://x", attempts=3, sleep=sleeps.append)
        finally:
            mod.fetch_json = original
        self.assertEqual(sleeps, [2, 4])


if __name__ == "__main__":
    unittest.main()
