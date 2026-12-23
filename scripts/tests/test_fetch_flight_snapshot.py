"""Unit tests for scripts/fetch-flight-snapshot.py (no network access)."""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "fetch-flight-snapshot.py"

spec = importlib.util.spec_from_file_location("fetch_flight_snapshot", SCRIPT)
mod = importlib.util.module_from_spec(spec)
assert spec.loader is not None
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

OBSERVED = 1_797_991_214
FETCHED = 1_797_991_230_000


def state(
    hex_code: str,
    callsign: str | None,
    country: str | None,
    lon: object,
    lat: object,
    alt: object,
    on_ground: bool,
    speed: object = 230.4,
    track: object = 274.6,
    vrate: object = -5.2,
    squawk: object = "1234",
) -> list[object]:
    row: list[object] = [hex_code, callsign, country, 0, 0, lon, lat, alt, on_ground, speed, track, vrate, None, alt, squawk]
    row.extend([False, 0])
    return row


def payload(states: list[object], time: object = OBSERVED) -> dict:
    return {"time": time, "states": states}


class CompactStatesTests(unittest.TestCase):
    def test_compacts_valid_rows_and_dedupes_countries(self) -> None:
        raw = payload(
            [
                state("4ca123", "RYR1AB  ", "Ireland", -6.271, 53.421, 10668.4, False),
                state("a39be7", "JBU1800 ", "United States", -76.3079, 36.785, 541.02, False, speed=None, track=None, vrate=None, squawk="7700"),
                state("abc123", None, None, 10.5, 51.2, None, True, speed=0.0, track=None, vrate=None, squawk=None),
            ]
        )
        snap = mod.compact_states(raw, FETCHED)
        assert snap is not None
        self.assertEqual(snap["schema_version"], 1)
        self.assertEqual(snap["source"], "OpenSky Network")
        self.assertEqual(snap["observed_at"], OBSERVED * 1000)
        self.assertEqual(snap["fetched_at"], FETCHED)
        self.assertEqual(snap["count"], 3)
        self.assertEqual(snap["countries"], ["Ireland", "United States", "Unknown"])
        by_hex = {row[0]: row for row in snap["aircraft"]}
        self.assertEqual(list(by_hex), ["4ca123", "a39be7", "abc123"])
        self.assertEqual(
            by_hex["4ca123"],
            ["4ca123", "RYR1AB", 0, -6.27, 53.42, 10668, 230.4, 275, 0, -5.2, "1234"],
        )
        self.assertEqual(by_hex["a39be7"][1], "JBU1800")
        self.assertEqual(by_hex["a39be7"][6], -1.0)
        self.assertEqual(by_hex["a39be7"][7], -1)
        self.assertIsNone(by_hex["a39be7"][9])
        self.assertEqual(by_hex["a39be7"][10], "7700")
        self.assertEqual(by_hex["abc123"][1], "")
        self.assertEqual(by_hex["abc123"][2], 2)
        self.assertEqual(by_hex["abc123"][5], -1)
        self.assertEqual(by_hex["abc123"][8], 1)
        self.assertEqual(by_hex["abc123"][10], "")

    def test_uses_geo_altitude_when_baro_altitude_is_missing(self) -> None:
        raw = payload([state("abc123", "TEST1", "Testland", 1.0, 2.0, None, False)])
        # geo_altitude (index 13) is set by the helper to the same value; build explicitly.
        row = raw["states"][0]
        row[7] = None
        row[13] = 9144.0
        snap = mod.compact_states(raw, FETCHED)
        assert snap is not None
        self.assertEqual(snap["aircraft"][0][5], 9144)

    def test_drops_rows_without_valid_position_or_hex(self) -> None:
        raw = payload(
            [
                state("4ca123", "OK1", "Ireland", 1.0, 2.0, 100.0, False),
                state("4ca123", "DUP", "Ireland", 1.0, 2.0, 100.0, False),
                state("badhex", "BAD", "Ireland", 1.0, 2.0, 100.0, False),
                state("abc124", "NOPOS", "Ireland", None, 2.0, 100.0, False),
                state("abc125", "LATOUT", "Ireland", 1.0, 95.0, 100.0, False),
                state("abc126", "LONOUT", "Ireland", 181.0, 2.0, 100.0, False),
                state("abc127", "NAN", "Ireland", float("nan"), 2.0, 100.0, False),
                ["abc128", "SHORT"],
                "not-a-row",
            ]
        )
        snap = mod.compact_states(raw, FETCHED)
        assert snap is not None
        self.assertEqual(snap["count"], 1)
        self.assertEqual(snap["aircraft"][0][0], "4ca123")
        self.assertEqual(snap["aircraft"][0][1], "OK1")

    def test_normalizes_negative_track_and_clamps_speed(self) -> None:
        raw = payload(
            [
                state("abc001", "NEG", "X", 0.0, 0.0, 1000.0, False, speed=-3.0, track=-10),
                state("abc002", "BIG", "X", 0.0, 0.0, 1000.0, False, track=360),
            ]
        )
        snap = mod.compact_states(raw, FETCHED)
        assert snap is not None
        by_hex = {row[0]: row for row in snap["aircraft"]}
        self.assertEqual(by_hex["abc001"][6], -1.0)
        self.assertEqual(by_hex["abc001"][7], 350)
        self.assertEqual(by_hex["abc002"][7], 0)

    def test_caps_aircraft_count(self) -> None:
        raw = payload(
            [state(f"abc{i:03d}", f"T{i}", "X", 0.0, 0.0, 1000.0, False) for i in range(10)]
        )
        snap = mod.compact_states(raw, FETCHED, max_aircraft=4)
        assert snap is not None
        self.assertEqual(snap["count"], 4)
        self.assertEqual(len(snap["aircraft"]), 4)

    def test_rejects_payloads_without_states_or_time(self) -> None:
        self.assertIsNone(mod.compact_states(None, FETCHED))
        self.assertIsNone(mod.compact_states({}, FETCHED))
        self.assertIsNone(mod.compact_states({"states": []}, FETCHED))
        self.assertIsNone(mod.compact_states({"time": OBSERVED}, FETCHED))
        self.assertIsNone(mod.compact_states({"time": 0, "states": []}, FETCHED))
        self.assertIsNone(mod.compact_states({"time": "soon", "states": []}, FETCHED))
        self.assertIsNone(mod.compact_states({"time": float("nan"), "states": []}, FETCHED))


class MainTests(unittest.TestCase):
    def test_writes_compact_json(self) -> None:
        raw = payload([state("4ca123", "RYR1AB", "Ireland", -6.271, 53.421, 10668.4, False)])
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "flight-snapshot.json"
            with mock.patch.object(mod, "fetch_opensky", return_value=raw):
                with mock.patch.object(mod.time, "time", return_value=OBSERVED + 16):
                    with redirect_stdout(StringIO()) as stdout:
                        code = mod.main(["--out", str(out)])
            self.assertEqual(code, 0)
            self.assertFalse(out.read_text(encoding="utf-8").startswith("{" + "\n"))
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["count"], 1)
            self.assertEqual(data["fetched_at"], (OBSERVED + 16) * 1000)
            self.assertIn("wrote", stdout.getvalue())
            self.assertLess(out.stat().st_size, 1000)

    def test_fetch_failure_keeps_previous_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "flight-snapshot.json"
            out.write_text("previous", encoding="utf-8")
            with mock.patch.object(mod, "fetch_opensky", side_effect=RuntimeError("OpenSky HTTP 429")):
                with redirect_stderr(StringIO()) as stderr:
                    code = mod.main(["--out", str(out)])
            self.assertEqual(code, 1)
            self.assertEqual(out.read_text(encoding="utf-8"), "previous")
            self.assertIn("429", stderr.getvalue())

    def test_empty_result_keeps_previous_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "flight-snapshot.json"
            out.write_text("previous", encoding="utf-8")
            with mock.patch.object(mod, "fetch_opensky", return_value=payload([])):
                with redirect_stderr(StringIO()):
                    code = mod.main(["--out", str(out)])
            self.assertEqual(code, 1)
            self.assertEqual(out.read_text(encoding="utf-8"), "previous")

    def test_invalid_payload_keeps_previous_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "flight-snapshot.json"
            out.write_text("previous", encoding="utf-8")
            with mock.patch.object(mod, "fetch_opensky", return_value={"error": "nope"}):
                with redirect_stderr(StringIO()):
                    code = mod.main(["--out", str(out)])
            self.assertEqual(code, 1)
            self.assertEqual(out.read_text(encoding="utf-8"), "previous")


if __name__ == "__main__":
    unittest.main()
