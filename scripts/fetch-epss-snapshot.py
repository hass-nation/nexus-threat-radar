#!/usr/bin/env python3
"""Daily FIRST EPSS scores for every CVE in the CISA KEV catalog.

Sources (both keyless):
  - CISA KEV, official GitHub mirror: https://github.com/cisagov/kev-data
  - FIRST EPSS API: https://www.first.org/epss/api  (api.first.org/data/v1/epss)

The browser cannot rely on cross-origin access to the EPSS API, so this job
writes web/data/epss-kev.json for the static site. Scores are copied as FIRST
publishes them (probability and percentile, 0..1); nothing is estimated.
A CVE FIRST has not scored is simply absent. If too few CVEs could be scored,
the script exits non-zero and leaves the previous snapshot in place.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web/data/epss-kev.json"
KEV_URL = "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json"
EPSS_URL = "https://api.first.org/data/v1/epss"
EPSS_DOCS = "https://www.first.org/epss/api"
SCHEMA = 1
BATCH = 100
MAX_BYTES = 8_000_000
MIN_COVERAGE = 0.9
MAX_CONSECUTIVE_FAILURES = 3
CVE_RE = re.compile(r"^CVE-\d{4}-\d{4,}$")
USER_AGENT = "NexusRadar/1.0 (public research dashboard)"


def fetch_json(url: str, timeout: int = 30) -> dict:
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("response too large")
    result = json.loads(raw)
    if not isinstance(result, dict):
        raise ValueError("invalid response")
    return result


def fetch_with_retry(url: str, attempts: int = 3, sleep=time.sleep) -> dict:
    last: Exception | None = None
    for attempt in range(attempts):
        try:
            return fetch_json(url)
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            last = error
            if attempt + 1 < attempts:
                sleep(2 * (attempt + 1))
    raise RuntimeError(f"request failed after {attempts} attempts: {last}")


def kev_cves(raw: dict) -> list[str]:
    """Unique, valid CVE IDs from the KEV catalog, in catalog order."""
    seen: set[str] = set()
    out: list[str] = []
    for row in raw.get("vulnerabilities", []):
        if not isinstance(row, dict):
            continue
        cve = str(row.get("cveID", "")).strip().upper()
        if CVE_RE.match(cve) and cve not in seen:
            seen.add(cve)
            out.append(cve)
    return out


def batch_url(cves: list[str]) -> str:
    return EPSS_URL + "?" + urllib.parse.urlencode({"cve": ",".join(cves), "limit": len(cves)})


def unit_interval(value) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if 0.0 <= number <= 1.0 else None


def parse_epss(raw: dict, wanted: set[str]) -> tuple[dict[str, list[float]], set[str], str]:
    """Return scores for requested CVEs, the score dates seen and any model version."""
    if raw.get("status") not in (None, "OK"):
        raise ValueError(f"EPSS status {raw.get('status')!r}")
    scores: dict[str, list[float]] = {}
    dates: set[str] = set()
    model = str(raw.get("model_version") or "")
    for row in raw.get("data", []):
        if not isinstance(row, dict):
            continue
        cve = str(row.get("cve", "")).strip().upper()
        epss = unit_interval(row.get("epss"))
        pct = unit_interval(row.get("percentile"))
        if cve not in wanted or epss is None or pct is None:
            continue
        scores[cve] = [round(epss, 5), round(pct, 5)]
        date = str(row.get("date", ""))
        if re.match(r"^\d{4}-\d{2}-\d{2}$", date):
            dates.add(date)
        model = model or str(row.get("model_version") or "")
    return scores, dates, model


def build_snapshot(cves: list[str], fetch=fetch_with_retry, now: datetime | None = None) -> dict:
    scores: dict[str, list[float]] = {}
    dates: set[str] = set()
    model = ""
    errors: list[str] = []
    consecutive = 0
    for start in range(0, len(cves), BATCH):
        chunk = cves[start : start + BATCH]
        try:
            got, got_dates, got_model = parse_epss(fetch(batch_url(chunk)), set(chunk))
        except Exception as error:  # one failed batch is reported, not fatal
            errors.append(f"batch {start // BATCH + 1}: {error}")
            consecutive += 1
            if consecutive >= MAX_CONSECUTIVE_FAILURES:
                errors.append("stopped after repeated failures")
                break
            continue
        consecutive = 0
        scores.update(got)
        dates |= got_dates
        model = model or got_model
    coverage = len(scores) / len(cves) if cves else 0.0
    if coverage < MIN_COVERAGE:
        raise RuntimeError(
            f"only {len(scores)} of {len(cves)} KEV CVEs scored ({coverage:.0%}); keeping previous snapshot. "
            + "; ".join(errors[:3])
        )
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "schema": SCHEMA,
        "generated_at": stamp,
        "score_date": max(dates) if dates else None,
        "model_version": model,
        "source": "FIRST EPSS API",
        "source_url": EPSS_DOCS,
        "kev_source_url": "https://github.com/cisagov/kev-data",
        "kev_cves": len(cves),
        "scored": len(scores),
        "errors": errors,
        "notice": "EPSS is FIRST's estimated probability of exploitation activity in the next 30 days. "
        "Unscored CVEs are absent, not zero.",
        "scores": dict(sorted(scores.items())),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args(argv)
    try:
        cves = kev_cves(fetch_with_retry(KEV_URL))
        if not cves:
            raise RuntimeError("KEV catalog returned no CVEs")
        snapshot = build_snapshot(cves)
    except Exception as error:
        print(f"::error::EPSS snapshot failed: {error}", file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.out.with_suffix(".tmp")
    tmp.write_text(json.dumps(snapshot, separators=(",", ":")) + "\n", encoding="utf-8")
    tmp.replace(args.out)
    print(f"wrote {args.out} ({snapshot['scored']}/{snapshot['kev_cves']} KEV CVEs scored, date {snapshot['score_date']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
