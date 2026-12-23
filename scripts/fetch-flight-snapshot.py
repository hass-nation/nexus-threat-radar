#!/usr/bin/env python3
"""Publish a compact OpenSky Network state-vector snapshot for the static site.

OpenSky blocks direct browser requests (its CORS header only allows
https://opensky-network.org), so `.github/workflows/flight-snapshot.yml` fetches
the global state vector in CI every 15 minutes and force-pushes this compact
JSON to the orphan `flight-data` branch. The web app reads the file from
raw.githubusercontent.com, which allows any origin. Anonymous OpenSky quota is
400 credits per day; a global /states/all call costs 4 credits, so 96 runs per
day (every 15 minutes) stay inside the quota.

Compact rows keep the file small. Each aircraft row is:

  [icao24, callsign, country_index, lon, lat, alt_m, speed_ms, track_deg,
   on_ground, vertical_rate_ms, squawk]

-1 marks an unknown altitude, speed or track. Rows without a valid position or
ICAO address are dropped. Nothing is invented. On a fetch or validation error
the script exits 1 and the previous snapshot stays in place.

Usage:

  python scripts/fetch-flight-snapshot.py [--out flight-snapshot.json]
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "flight-snapshot.json"

OPENSKY_URL = "https://opensky-network.org/api/states/all"
OPENSKY_SOURCE_URL = "https://opensky-network.org/"
OPENSKY_DOCS_URL = "https://openskynetwork.github.io/opensky-api/"

UA = (
    "nexus-threat-radar-flight-snapshot/1.0 "
    "(+https://github.com/hass-nation/nexus-threat-radar)"
)

SCHEMA_VERSION = 1
MAX_AIRCRAFT = 15000

SNAPSHOT_NOTICE = (
    "Global aircraft state vectors from the OpenSky Network (opensky-network.org), "
    "fetched server-side by GitHub Actions every 15 minutes. This is a snapshot, "
    "not real-time tracking; coverage varies with volunteer receiver locations. "
    "OpenSky data is for non-commercial research use."
)

HEX_RE = None  # compiled lazily to keep imports side-effect free


def _finite(value: object) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _valid_hex(value: object) -> str:
    if not isinstance(value, str):
        return ""
    text = value.strip().lower()
    if len(text) != 6:
        return ""
    for ch in text:
        if ch not in "0123456789abcdef":
            return ""
    return text


def compact_states(
    raw: object,
    fetched_at_ms: int,
    *,
    max_aircraft: int = MAX_AIRCRAFT,
) -> dict | None:
    """Convert an OpenSky /states/all response to the compact snapshot schema.

    Returns None when the payload is not a valid OpenSky response (missing
    states list or observation time).
    """
    if not isinstance(raw, dict):
        return None
    states = raw.get("states")
    if not isinstance(states, list):
        return None
    observed_sec = raw.get("time")
    if not _finite(observed_sec) or observed_sec <= 0:
        return None

    countries: list[str] = []
    country_index: dict[str, int] = {}
    rows: list[list[object]] = []
    seen: set[str] = set()

    def country_id(name: str) -> int:
        index = country_index.get(name)
        if index is None:
            index = len(countries)
            countries.append(name)
            country_index[name] = index
        return index

    for item in states:
        if not isinstance(item, (list, tuple)) or len(item) < 15:
            continue
        hex_code = _valid_hex(item[0])
        if not hex_code or hex_code in seen:
            continue
        lon = item[5]
        lat = item[6]
        if not (_finite(lon) and _finite(lat)):
            continue
        if lat < -90 or lat > 90 or lon < -180 or lon > 180:
            continue
        seen.add(hex_code)

        callsign = item[1] if isinstance(item[1], str) else ""
        callsign = callsign.strip()[:12]
        country = item[2] if isinstance(item[2], str) and item[2].strip() else "Unknown"

        on_ground = 1 if item[8] else 0
        alt = item[7]
        if not _finite(alt):
            alt = item[13] if _finite(item[13]) else None
        alt_m = int(round(alt)) if _finite(alt) else -1

        speed = item[9]
        speed_ms = round(float(speed), 1) if _finite(speed) and speed >= 0 else -1.0

        track = item[10]
        track_deg = int(round(float(track))) % 360 if _finite(track) else -1

        vrate = item[11]
        # Vertical rate can be negative (descending), so unknown stays null.
        vrate_ms = round(float(vrate), 1) if _finite(vrate) else None

        squawk = item[14] if isinstance(item[14], str) else ""
        squawk = squawk.strip()
        if len(squawk) != 4 or any(ch not in "01234567" for ch in squawk):
            squawk = ""

        rows.append(
            [
                hex_code,
                callsign,
                country_id(country),
                round(float(lon), 2),
                round(float(lat), 2),
                alt_m,
                speed_ms,
                track_deg,
                on_ground,
                vrate_ms,
                squawk,
            ]
        )

    rows.sort(key=lambda row: row[0])
    limit = max(1, int(max_aircraft))
    if len(rows) > limit:
        rows = rows[:limit]

    return {
        "schema_version": SCHEMA_VERSION,
        "source": "OpenSky Network",
        "source_url": OPENSKY_SOURCE_URL,
        "source_docs": OPENSKY_DOCS_URL,
        "notice": SNAPSHOT_NOTICE,
        "observed_at": int(round(float(observed_sec) * 1000)),
        "fetched_at": int(fetched_at_ms),
        "count": len(rows),
        "countries": countries,
        "aircraft": rows,
    }


def fetch_opensky(url: str = OPENSKY_URL, timeout: int = 45) -> object:
    request = urllib.request.Request(
        url, headers={"User-Agent": UA, "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read()
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"OpenSky HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"OpenSky request failed: {exc.reason}") from exc
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"OpenSky returned invalid JSON: {exc}") from exc


def write_snapshot(snapshot: dict, out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False) + "\n"
    out_path.write_text(text, encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch an OpenSky flight snapshot")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="output JSON path")
    parser.add_argument("--url", default=OPENSKY_URL, help="OpenSky states endpoint")
    args = parser.parse_args(argv)

    fetched_at_ms = int(time.time() * 1000)
    try:
        raw = fetch_opensky(args.url)
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    snapshot = compact_states(raw, fetched_at_ms)
    if snapshot is None:
        print("ERROR: OpenSky response has no valid states list or time", file=sys.stderr)
        return 1
    if snapshot["count"] == 0:
        print("ERROR: OpenSky returned zero valid aircraft; keeping previous snapshot", file=sys.stderr)
        return 1
    out_path = Path(args.out)
    write_snapshot(snapshot, out_path)
    print(
        f"wrote {out_path}: {snapshot['count']} aircraft, "
        f"{len(snapshot['countries'])} countries, observed_at={snapshot['observed_at']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
