#!/usr/bin/env python3
"""Build the static market snapshot used by the backend-free web client.

The scheduler is `.github/workflows/market-snapshot.yml` (every 30 minutes).
Sources that block browser fetches are fetched here, in CI, and written to
`web/data/market-snapshot.json` (committed like `web/data/demo-overview.json`).
`web/scripts/sync-assets.mjs` copies it into `web/public/data/` so the static
site serves it from its own origin:

  fed    Federal Reserve press releases RSS
  ecb    ECB press releases RSS
  gdelt  GDELT DOC 2.0 API (best effort; slow and rate-limited)
  oil    U.S. EIA daily spot prices, Brent + WTI (legacy .xls, keyless)
  macro  U.S. Treasury daily par yield curve, 10Y + 2Y (CSV, keyless)

A failed source keeps the last good data from the previous snapshot and is
marked status "error" with its error text; nothing is invented. Usage:

  python scripts/fetch-market-snapshot.py [output-path]

`xlrd` (pip install xlrd==2.0.1) is required only for the EIA .xls files.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "web" / "data" / "market-snapshot.json"

UA = (
    "Mozilla/5.0 (compatible; nexus-threat-radar-market-snapshot/1.0; "
    "+https://github.com/hass-nation/nexus-threat-radar)"
)

SNAPSHOT_NOTICE = (
    "Scheduled static snapshot refreshed by GitHub Actions from public sources "
    "(Federal Reserve and ECB RSS, GDELT, U.S. EIA, U.S. Treasury). "
    "Informational only — not investment advice."
)

FED_RSS_URL = "https://www.federalreserve.gov/feeds/press_all.xml"
ECB_RSS_URL = "https://www.ecb.europa.eu/rss/press.html"
GDELT_URL = "https://api.gdeltproject.org/api/v2/doc/doc"
GDELT_QUERY = (
    '(oil OR OPEC OR tanker OR "central bank" OR inflation OR tariffs '
    'OR sanctions OR "interest rates") sourcelang:english'
)
EIA_SERIES = (
    ("BRENT", "Brent crude spot (Europe)", "https://www.eia.gov/dnav/pet/hist_xls/RBRTEd.xls"),
    ("WTI", "WTI crude spot (Cushing)", "https://www.eia.gov/dnav/pet/hist_xls/RWTCd.xls"),
)
TREASURY_CSV = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "daily-treasury-rates.csv/{year}/all?type=daily_treasury_yield_curve"
    "&field_tdr_date_value={year}&page&_format=csv"
)

NEWS_SOURCE_IDS = ("fed", "ecb", "gdelt")
QUOTE_SOURCE_IDS = ("oil", "macro")
QUOTE_ORDER = ("BRENT", "WTI", "US10Y", "US2Y")
MAX_NEWS_ITEMS = 40
MAX_NEWS_PER_SOURCE = 10
MAX_GDELT_ITEMS = 15


def now_ms() -> int:
    return int(time.time() * 1000)


def http_get(url: str, timeout: int = 30) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def date_str_to_ms(value: str) -> int | None:
    try:
        dt = datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None
    return int(dt.timestamp() * 1000)


def rfc2822_to_ms(value: str) -> int | None:
    try:
        dt = parsedate_to_datetime(value)
    except (TypeError, ValueError, IndexError):
        return None
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def gdelt_seendate_to_ms(value: str) -> int | None:
    try:
        dt = datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None
    return int(dt.timestamp() * 1000)


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def child_text(item: ET.Element, name: str) -> str:
    for child in item:
        if local_name(child.tag) == name:
            return (child.text or "").strip()
    return ""


def item_id(source_id: str, key: str) -> str:
    digest = hashlib.sha1(key.encode("utf-8", errors="replace")).hexdigest()[:12]
    return f"{source_id}:{digest}"


# --------------------------------------------------------------------------
# News sources
# --------------------------------------------------------------------------


def fetch_rss(source_id: str, source_name: str, url: str) -> list[dict]:
    raw = http_get(url, timeout=30)
    root = ET.fromstring(raw)
    items: list[dict] = []
    for elem in root.iter():
        if local_name(elem.tag) != "item":
            continue
        title = " ".join(child_text(elem, "title").split())
        link = child_text(elem, "link")
        if not title or not link.startswith(("http://", "https://")):
            continue
        published = rfc2822_to_ms(child_text(elem, "pubdate"))
        items.append(
            {
                "id": item_id(source_id, link),
                "source_id": source_id,
                "source": source_name,
                "title": title,
                "url": link,
                "domain": urllib.parse.urlparse(link).netloc.lower() or None,
                "published_at": published,
                "country": None,
                "language": "English",
            }
        )
        if len(items) >= MAX_NEWS_PER_SOURCE:
            break
    items.sort(key=lambda i: i.get("published_at") or 0, reverse=True)
    return items


def fetch_gdelt() -> list[dict]:
    params = urllib.parse.urlencode(
        {
            "query": GDELT_QUERY,
            "mode": "artlist",
            "maxrecords": str(MAX_GDELT_ITEMS),
            "format": "json",
            "sort": "datedesc",
        }
    )
    url = f"{GDELT_URL}?{params}"
    payload: dict | None = None
    last_error = ""
    # GDELT is slow (10-20 s) and rate-limits to roughly one request per 5 s.
    # Retry on 429 or network errors with backoff; the workflow runs it alone.
    for attempt, wait in enumerate((0, 25, 45)):
        if wait:
            time.sleep(wait)
        try:
            raw = http_get(url, timeout=60)
            parsed = json.loads(raw.decode("utf-8", errors="replace"))
            if not isinstance(parsed, dict):
                raise ValueError("GDELT response is not a JSON object")
            payload = parsed
            break
        except urllib.error.HTTPError as exc:
            last_error = f"HTTP {exc.code}"
            if exc.code == 429 and attempt < 2:
                continue
            raise RuntimeError(f"GDELT {last_error}") from exc
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            last_error = str(exc)[:160]
            if attempt < 2:
                continue
            raise RuntimeError(f"GDELT {last_error}") from exc
    if payload is None:
        raise RuntimeError(f"GDELT failed: {last_error or 'no response'}")

    items: list[dict] = []
    articles = payload.get("articles")
    if not isinstance(articles, list):
        raise RuntimeError("GDELT response has no articles list")
    for article in articles:
        if not isinstance(article, dict):
            continue
        title = " ".join(str(article.get("title") or "").split())
        link = str(article.get("url") or "").strip()
        if not title or not link.startswith(("http://", "https://")):
            continue
        domain = str(article.get("domain") or "").strip().lower()
        items.append(
            {
                "id": item_id("gdelt", link),
                "source_id": "gdelt",
                "source": "GDELT",
                "title": title,
                "url": link,
                "domain": domain or urllib.parse.urlparse(link).netloc.lower() or None,
                "published_at": gdelt_seendate_to_ms(str(article.get("seendate") or "")),
                "country": str(article.get("sourcecountry") or "").strip() or None,
                "language": str(article.get("language") or "").strip() or None,
            }
        )
        if len(items) >= MAX_GDELT_ITEMS:
            break
    items.sort(key=lambda i: i.get("published_at") or 0, reverse=True)
    return items


# --------------------------------------------------------------------------
# Oil (U.S. EIA legacy .xls) and macro (U.S. Treasury CSV)
# --------------------------------------------------------------------------


def parse_eia_xls(raw: bytes) -> tuple[str, float]:
    try:
        import xlrd  # type: ignore
    except ImportError as exc:  # pragma: no cover - workflow installs xlrd
        raise RuntimeError("xlrd is not installed (pip install xlrd==2.0.1)") from exc

    book = xlrd.open_workbook(file_contents=raw)
    sheet = None
    for name in book.sheet_names():
        if name.strip().lower().startswith("data"):
            sheet = book.sheet_by_name(name)
            break
    if sheet is None:
        raise RuntimeError("EIA workbook has no Data sheet")

    header_row = None
    for row in range(min(sheet.nrows, 12)):
        if str(sheet.cell_value(row, 0)).strip().lower() == "date":
            header_row = row
            break
    if header_row is None:
        raise RuntimeError("EIA data sheet has no Date header")

    for row in range(sheet.nrows - 1, header_row, -1):
        value = sheet.cell_value(row, 1)
        if not isinstance(value, (int, float)) or value != value:
            continue
        date_value = sheet.cell_value(row, 0)
        if isinstance(date_value, (int, float)):
            dt = xlrd.xldate_as_datetime(date_value, book.datemode)
        else:
            try:
                dt = datetime.strptime(str(date_value).strip(), "%Y-%m-%d")
            except ValueError:
                continue
        return dt.strftime("%Y-%m-%d"), float(value)
    raise RuntimeError("EIA data sheet has no numeric rows")


def fetch_eia_oil() -> list[dict]:
    quotes: list[dict] = []
    for symbol, label, url in EIA_SERIES:
        date_str, value = parse_eia_xls(http_get(url, timeout=45))
        quotes.append(
            {
                "symbol": symbol,
                "source_id": "oil",
                "label": label,
                "value": round(value, 3),
                "unit": "USD/bbl",
                "date": date_str,
                "observed_at": date_str_to_ms(date_str),
                "source": "U.S. EIA",
            }
        )
    return quotes


def fetch_treasury_macro() -> list[dict]:
    year = datetime.now(timezone.utc).year
    url = TREASURY_CSV.format(year=year)
    raw = http_get(url, timeout=45).decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw))
    if not reader.fieldnames:
        raise RuntimeError("Treasury CSV has no header")
    fields = {name.strip(): name for name in reader.fieldnames if name}
    date_key = fields.get("Date")
    ten_key = fields.get("10 Yr")
    two_key = fields.get("2 Yr")
    if not date_key or not ten_key or not two_key:
        raise RuntimeError("Treasury CSV header changed")

    latest: tuple[datetime, dict] | None = None
    for row in reader:
        date_text = str(row.get(date_key) or "").strip()
        try:
            dt = datetime.strptime(date_text, "%m/%d/%Y")
        except ValueError:
            continue
        if latest is None or dt > latest[0]:
            latest = (dt, row)
    if latest is None:
        raise RuntimeError("Treasury CSV has no dated rows")

    dt, row = latest
    date_str = dt.strftime("%Y-%m-%d")
    quotes: list[dict] = []
    for symbol, column, label in (
        ("US10Y", ten_key, "US 10Y Treasury yield"),
        ("US2Y", two_key, "US 2Y Treasury yield"),
    ):
        try:
            value = float(str(row.get(column) or "").strip())
        except ValueError:
            continue
        quotes.append(
            {
                "symbol": symbol,
                "source_id": "macro",
                "label": label,
                "value": round(value, 3),
                "unit": "%",
                "date": date_str,
                "observed_at": date_str_to_ms(date_str),
                "source": "U.S. Treasury",
            }
        )
    if not quotes:
        raise RuntimeError("Treasury CSV has no yield values")
    return quotes


# --------------------------------------------------------------------------
# Snapshot assembly
# --------------------------------------------------------------------------


def load_previous(path: Path) -> dict:
    try:
        with path.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def main() -> int:
    out_path = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else DEFAULT_OUT
    previous = load_previous(out_path)
    prev_sources = previous.get("sources") if isinstance(previous.get("sources"), dict) else {}
    prev_news = previous.get("news") if isinstance(previous.get("news"), list) else []
    prev_quotes = previous.get("quotes") if isinstance(previous.get("quotes"), list) else []

    news_by_source: dict[str, list[dict]] = {source_id: [] for source_id in NEWS_SOURCE_IDS}
    for item in prev_news:
        if isinstance(item, dict) and item.get("source_id") in news_by_source:
            news_by_source[item["source_id"]].append(item)
    quotes_by_source: dict[str, list[dict]] = {source_id: [] for source_id in QUOTE_SOURCE_IDS}
    for quote in prev_quotes:
        if isinstance(quote, dict) and quote.get("source_id") in quotes_by_source:
            quotes_by_source[quote["source_id"]].append(quote)

    now = now_ms()
    sources_out: dict[str, dict] = {}

    def record(source_id: str, ok: bool, observed_at: int | None, error: str | None) -> None:
        old = prev_sources.get(source_id) if isinstance(prev_sources.get(source_id), dict) else {}
        if ok:
            sources_out[source_id] = {
                "status": "ok",
                "fetched_at": now,
                "observed_at": observed_at,
                "error": None,
            }
            print(f"[market-snapshot] {source_id}: ok")
        else:
            sources_out[source_id] = {
                "status": "error",
                "fetched_at": old.get("fetched_at"),
                "observed_at": old.get("observed_at"),
                "error": (error or "source failed")[:240],
            }
            print(f"[market-snapshot] {source_id}: ERROR {error}")

    def run_news(source_id: str, fetch) -> None:
        try:
            items = fetch()
            if not items:
                raise RuntimeError("source returned no items")
            items.sort(key=lambda i: i.get("published_at") or 0, reverse=True)
            news_by_source[source_id] = items
            observed = max((item.get("published_at") or 0) for item in items) or now
            record(source_id, True, observed, None)
        except Exception as exc:  # keep the previous items for this source
            record(source_id, False, None, f"{type(exc).__name__}: {exc}")

    def run_quotes(source_id: str, fetch) -> None:
        try:
            items = fetch()
            if not items:
                raise RuntimeError("source returned no quotes")
            quotes_by_source[source_id] = items
            observed = max((quote.get("observed_at") or 0) for quote in items) or now
            record(source_id, True, observed, None)
        except Exception as exc:  # keep the previous quotes for this source
            record(source_id, False, None, f"{type(exc).__name__}: {exc}")

    run_news("fed", lambda: fetch_rss("fed", "Federal Reserve", FED_RSS_URL))
    run_news("ecb", lambda: fetch_rss("ecb", "ECB", ECB_RSS_URL))
    run_news("gdelt", fetch_gdelt)
    run_quotes("oil", fetch_eia_oil)
    run_quotes("macro", fetch_treasury_macro)

    merged_news: list[dict] = []
    for source_id in NEWS_SOURCE_IDS:
        merged_news.extend(news_by_source.get(source_id, []))
    seen: set[str] = set()
    news: list[dict] = []
    for item in sorted(merged_news, key=lambda i: i.get("published_at") or 0, reverse=True):
        key = str(item.get("url") or item.get("title") or "").strip().lower()
        if not key or key in seen:
            continue
        seen.add(key)
        news.append(item)
    news = news[:MAX_NEWS_ITEMS]

    merged_quotes: list[dict] = []
    for source_id in QUOTE_SOURCE_IDS:
        merged_quotes.extend(quotes_by_source.get(source_id, []))
    order = {symbol: index for index, symbol in enumerate(QUOTE_ORDER)}
    quotes = sorted(merged_quotes, key=lambda q: order.get(str(q.get("symbol")), 99))

    fetch_times = [
        entry.get("fetched_at")
        for entry in sources_out.values()
        if isinstance(entry.get("fetched_at"), (int, float)) and entry.get("fetched_at") > 0
    ]
    overall_fetched = int(max(fetch_times)) if fetch_times else now

    snapshot = {
        "schema_version": 1,
        "fetched_at": overall_fetched,
        "checked_at": now,
        "notice": SNAPSHOT_NOTICE,
        "sources": sources_out,
        "news": news,
        "quotes": quotes,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print(
        f"[market-snapshot] wrote {out_path} ({out_path.stat().st_size} bytes, "
        f"{len(news)} news items, {len(quotes)} quotes)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
