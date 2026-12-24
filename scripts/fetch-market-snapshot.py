#!/usr/bin/env python3
"""Build the static market snapshot used by the backend-free web client.

The scheduler is `.github/workflows/market-snapshot.yml` (every 30 minutes).
Sources that block browser fetches are fetched here, in CI, and written to
`web/data/market-snapshot.json` (committed like `web/data/demo-overview.json`).
`web/scripts/sync-assets.mjs` copies it into `web/public/data/` so the static
site serves it from its own origin:

  fed, ecb  Federal Reserve and ECB press releases RSS
  eia    U.S. EIA Today in Energy + press releases RSS
  bbc, guardian, aljazeera, un, cnbc  world and business news RSS
  gdelt  GDELT DOC 2.0 API (best effort; slow and rate-limited)
  local  Google News top stories per country (local editions where Google
         has one; Google News country search elsewhere), one entry per country
         in data/country_centroids.json
  oil    U.S. EIA daily spot prices, Brent + WTI (legacy .xls, keyless)
  macro  U.S. Treasury daily par yield curve, 10Y + 2Y (CSV, keyless)
  vol    Cboe VIX daily close history (CSV, keyless)

A failed source keeps the last good data from the previous snapshot and is
marked status "error" with its error text; nothing is invented. The script
does not rewrite the market file when the content is unchanged and the previous
file was written less than two hours ago. A separate operational ledger records
each completed check, including failures, without rewriting market observations.
When every source fails, the previous file is kept and the script exits 1.

Usage:

  python scripts/fetch-market-snapshot.py [output-path]

`xlrd` (pip install xlrd==2.0.1) is required only for the EIA .xls files.
"""

from __future__ import annotations

import concurrent.futures
import csv
import hashlib
import io
import json
import math
import re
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

SCHEMA_VERSION = 1

SNAPSHOT_NOTICE = (
    "Scheduled static snapshot refreshed by GitHub Actions from public sources "
    "(Federal Reserve, ECB and U.S. EIA RSS, BBC News, The Guardian, Al Jazeera, "
    "UN News, UN Security Council sanctions updates and CNBC headlines, Google News country headlines, GDELT, U.S. EIA "
    "spot prices, U.S. Treasury yields, Cboe VIX). Informational only — not "
    "investment advice."
)

FED_RSS_URL = "https://www.federalreserve.gov/feeds/press_all.xml"
ECB_RSS_URL = "https://www.ecb.europa.eu/rss/press.html"
WORLD_RSS_FEEDS = (
    ("bbc", "BBC News", "https://feeds.bbci.co.uk/news/world/rss.xml"),
    ("guardian", "The Guardian", "https://www.theguardian.com/world/rss"),
    ("aljazeera", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml"),
    ("un", "UN News", "https://news.un.org/feed/subscribe/en/news/all/rss.xml"),
    ("un_sanctions", "UN Security Council sanctions updates", "https://www.un.org/securitycouncil/feed/1.0/updates_unsc_consolidated_list"),
    ("cnbc", "CNBC", "https://www.cnbc.com/id/20910258/device/rss/rss.html"),
)
EIA_RSS_FEEDS = (
    ("Today in Energy", "https://www.eia.gov/rss/todayinenergy.xml"),
    ("Press releases", "https://www.eia.gov/rss/press_rss.xml"),
)
COUNTRIES_FILE = ROOT / "data" / "country_centroids.json"
GOOGLE_NEWS_RSS_URL = "https://news.google.com/rss"
GOOGLE_NEWS_SEARCH_URL = "https://news.google.com/rss/search"
LOCAL_SOURCE_ID = "local"
LOCAL_SOURCE_NAME = "Google News"
# Google News editions with a local feed: cc -> (hl, ceid language).
# Countries not listed here fall back to an English Google News search for
# the country name, so every country in the country list has an entry.
GOOGLE_NEWS_EDITIONS = {
    "AE": ("ar", "ar"),
    "AR": ("es-419", "es-419"),
    "AT": ("de", "de"),
    "AU": ("en-AU", "en"),
    "BD": ("bn", "bn"),
    "BE": ("fr", "fr"),
    "BG": ("bg", "bg"),
    "BR": ("pt-BR", "pt-419"),
    "BW": ("en-BW", "en"),
    "CA": ("en-CA", "en"),
    "CH": ("de", "de"),
    "CL": ("es-419", "es-419"),
    "CN": ("zh-CN", "zh-Hans"),
    "CO": ("es-419", "es-419"),
    "CU": ("es-419", "es-419"),
    "CZ": ("cs", "cs"),
    "DE": ("de", "de"),
    "EE": ("et", "et"),
    "EG": ("ar", "ar"),
    "ES": ("es", "es"),
    "ET": ("en-ET", "en"),
    "FI": ("fi", "fi"),
    "FR": ("fr", "fr"),
    "GB": ("en-GB", "en"),
    "GH": ("en-GH", "en"),
    "GR": ("el", "el"),
    "HU": ("hu", "hu"),
    "ID": ("id", "id"),
    "IE": ("en-IE", "en"),
    "IL": ("he", "he"),
    "IN": ("en-IN", "en"),
    "IT": ("it", "it"),
    "JP": ("ja", "ja"),
    "KE": ("en-KE", "en"),
    "KR": ("ko", "ko"),
    "LB": ("ar", "ar"),
    "LT": ("lt", "lt"),
    "LV": ("lv", "lv"),
    "MA": ("fr", "fr"),
    "MX": ("es-419", "es-419"),
    "MY": ("en-MY", "en"),
    "NA": ("en-NA", "en"),
    "NG": ("en-NG", "en"),
    "NL": ("nl", "nl"),
    "NO": ("no", "no"),
    "NZ": ("en-NZ", "en"),
    "PE": ("es-419", "es-419"),
    "PH": ("en-PH", "en"),
    "PK": ("en-PK", "en"),
    "PL": ("pl", "pl"),
    "PT": ("pt-150", "pt-150"),
    "RO": ("ro", "ro"),
    "RS": ("sr", "sr"),
    "RU": ("ru", "ru"),
    "SA": ("ar", "ar"),
    "SE": ("sv", "sv"),
    "SI": ("sl", "sl"),
    "SK": ("sk", "sk"),
    "SN": ("fr", "fr"),
    "TH": ("th", "th"),
    "TR": ("tr", "tr"),
    "TW": ("zh-TW", "zh-Hant"),
    "TZ": ("en-TZ", "en"),
    "UA": ("uk", "uk"),
    "UG": ("en-UG", "en"),
    "US": ("en-US", "en"),
    "VE": ("es-419", "es-419"),
    "VN": ("vi", "vi"),
    "ZA": ("en-ZA", "en"),
    "ZW": ("en-ZW", "en"),
}
GDELT_URL = "https://api.gdeltproject.org/api/v2/doc/doc"
GDELT_QUERY = (
    '("oil prices" OR "crude oil" OR OPEC OR tanker OR "central bank" '
    'OR "interest rates" OR inflation OR tariffs OR sanctions '
    'OR "Federal Reserve") sourcelang:english'
)
GDELT_TIMESPAN = "24h"
EIA_SERIES = (
    ("BRENT", "Brent crude spot (Europe)", "https://www.eia.gov/dnav/pet/hist_xls/RBRTEd.xls"),
    ("WTI", "WTI crude spot (Cushing)", "https://www.eia.gov/dnav/pet/hist_xls/RWTCd.xls"),
)
TREASURY_CSV = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/"
    "daily-treasury-rates.csv/{year}/all?type=daily_treasury_yield_curve"
    "&field_tdr_date_value={year}&page&_format=csv"
)
VIX_CSV_URL = "https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv"

NEWS_SOURCE_IDS = (
    "fed",
    "ecb",
    "eia",
    "bbc",
    "guardian",
    "aljazeera",
    "un",
    "un_sanctions",
    "cnbc",
    "gdelt",
    "local",
)
QUOTE_SOURCE_IDS = ("oil", "macro", "vol")
QUOTE_ORDER = ("BRENT", "WTI", "US10Y", "US2Y", "VIX")
QUOTE_SOURCE_BY_SYMBOL = {
    "BRENT": "oil",
    "WTI": "oil",
    "US10Y": "macro",
    "US2Y": "macro",
    "VIX": "vol",
}
MAX_NEWS_ITEMS = 110
MAX_NEWS_PER_SOURCE = 10
MAX_GDELT_ITEMS = 15
MAX_LOCAL_NEWS_PER_COUNTRY = 3
MAX_LOCAL_NEWS_ITEMS = 522
LOCAL_FETCH_WORKERS = 3
MAX_ERROR_CHARS = 240
# Rewrite the file at least this often so checked_at/fetched_at stay current
# even when the source content did not change.
MAX_SNAPSHOT_REFRESH_MS = 2 * 60 * 60 * 1000

# Daily history layer: one real record per UTC day (last 30 days), written next
# to the snapshot and served as web/data/history.json for 7/30-day trend lines.
HISTORY_SCHEMA_VERSION = 1
HISTORY_MAX_DAYS = 30
HISTORY_NOTICE = (
    "One record per UTC day written by the scheduled snapshot job from the real "
    "snapshot counts and dated quotes. Counts are raw; no values are estimated."
)

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
COUNTRY_CODE_RE = re.compile(r"^[A-Z]{2}$")


def now_ms() -> int:
    return int(time.time() * 1000)


def http_get(url: str, timeout: int = 30) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    # Google News fans out across countries; GDELT has its own rate-limit
    # handling. Do not multiply their request volume with generic retries.
    host = urllib.parse.urlparse(url).hostname
    attempts = 1 if host in {"news.google.com", "api.gdeltproject.org"} else 2
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read()
        except urllib.error.HTTPError as exc:
            if attempt + 1 == attempts or exc.code not in {429, 500, 502, 503, 504}:
                raise
            retry_after = exc.headers.get("Retry-After") if exc.headers else None
            # Do not ignore a long server-requested cooldown. Date-form
            # headers are conservatively left to the next scheduled run.
            if retry_after and (not retry_after.isdigit() or int(retry_after) > 5):
                raise
            time.sleep(max(1, int(retry_after or 1)))
        except (urllib.error.URLError, TimeoutError):
            if attempt + 1 == attempts:
                raise
            time.sleep(1)
    raise RuntimeError("request attempts exhausted")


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


def is_positive_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def is_http_url(value: object) -> bool:
    return isinstance(value, str) and value.startswith(("http://", "https://"))


def finite_float(value: object) -> float | None:
    try:
        number = float(str(value or "").strip())
    except ValueError:
        return None
    return number if math.isfinite(number) else None


# --------------------------------------------------------------------------
# News sources
# --------------------------------------------------------------------------


def parse_rss_xml(
    raw: bytes,
    source_id: str,
    source_name: str,
    limit: int = MAX_NEWS_PER_SOURCE,
) -> list[dict]:
    root = ET.fromstring(raw)
    items: list[dict] = []
    for elem in root.iter():
        kind = local_name(elem.tag)
        if kind not in ("item", "entry"):
            continue
        title = " ".join(child_text(elem, "title").split())
        link = child_text(elem, "link")
        if kind == "entry":
            link = next((child.get("href", "") for child in elem
                         if local_name(child.tag) == "link" and child.get("rel", "alternate") == "alternate"), link)
        if not title or not link.startswith(("http://", "https://")):
            continue
        published = rfc2822_to_ms(child_text(elem, "pubdate"))
        if published is None:
            timestamp = child_text(elem, "published") or child_text(elem, "updated") or child_text(elem, "date")
            try:
                dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                published = int(dt.timestamp() * 1000)
            except (ValueError, OverflowError):
                pass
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
    items.sort(key=lambda i: i.get("published_at") or 0, reverse=True)
    return items[:limit]


def fetch_rss(source_id: str, source_name: str, url: str) -> list[dict]:
    raw = http_get(url, timeout=30)
    return parse_rss_xml(raw, source_id, source_name)


def load_countries() -> list[dict]:
    """Load the ISO country list used for the local news feeds."""
    with COUNTRIES_FILE.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    entries = data.get("countries") if isinstance(data, dict) else None
    countries: list[dict] = []
    for entry in entries if isinstance(entries, list) else []:
        if not isinstance(entry, dict):
            continue
        cc = str(entry.get("cc") or "").upper().strip()
        name = " ".join(str(entry.get("name") or "").split())
        if COUNTRY_CODE_RE.match(cc) and name:
            countries.append({"cc": cc, "name": name})
    if not countries:
        raise RuntimeError("country list is empty")
    return countries


def local_feed_url(country: dict) -> str:
    """Local Google News edition when one exists, else a country search feed."""
    cc = country["cc"]
    edition = GOOGLE_NEWS_EDITIONS.get(cc)
    if edition:
        hl, language = edition
        query = urllib.parse.urlencode(
            {"hl": hl, "gl": cc, "ceid": f"{cc}:{language}"}
        )
        return f"{GOOGLE_NEWS_RSS_URL}?{query}"
    query = urllib.parse.urlencode(
        {
            "q": f'"{country["name"]}" news',
            "hl": "en-US",
            "gl": "US",
            "ceid": "US:en",
        }
    )
    return f"{GOOGLE_NEWS_SEARCH_URL}?{query}"


def local_publisher_domain(elem: ET.Element, link: str) -> str | None:
    """Google News links are redirects; use the <source> publisher host."""
    for child in elem:
        if local_name(child.tag) == "source":
            host = urllib.parse.urlparse(child.attrib.get("url", "")).netloc.lower()
            if host:
                return host
    return urllib.parse.urlparse(link).netloc.lower() or None


def parse_local_news_rss(raw: bytes, country: dict, language: str) -> list[dict]:
    root = ET.fromstring(raw)
    code = country["cc"]
    name = country["name"]
    items: list[dict] = []
    for elem in root.iter():
        if local_name(elem.tag) != "item":
            continue
        title = " ".join(child_text(elem, "title").split())
        link = child_text(elem, "link")
        if not title or not link.startswith(("http://", "https://")):
            continue
        items.append(
            {
                "id": item_id(LOCAL_SOURCE_ID, f"{code}:{link}"),
                "source_id": LOCAL_SOURCE_ID,
                "source": LOCAL_SOURCE_NAME,
                "title": title,
                "url": link,
                "domain": local_publisher_domain(elem, link),
                "published_at": rfc2822_to_ms(child_text(elem, "pubdate")),
                "country": name,
                "country_code": code,
                "language": language,
            }
        )
    items.sort(key=lambda i: i.get("published_at") or 0, reverse=True)
    return items[:MAX_LOCAL_NEWS_PER_COUNTRY]


def fetch_local_country(country: dict) -> list[dict]:
    url = local_feed_url(country)
    edition = GOOGLE_NEWS_EDITIONS.get(country["cc"])
    language = edition[1] if edition else "en"
    last_error = ""
    # Google rate-limits bursts; retry 429 and server errors with backoff.
    for wait in (0, 4, 12):
        if wait:
            time.sleep(wait)
        try:
            items = parse_local_news_rss(http_get(url, timeout=25), country, language)
            if not items:
                raise RuntimeError("feed returned no items")
            return items
        except urllib.error.HTTPError as exc:
            last_error = f"HTTP {exc.code}"
            if exc.code != 429 and exc.code < 500:
                break
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
    raise RuntimeError(last_error or "fetch failed")


def fetch_local_news(countries: list[dict]) -> tuple[dict[str, list[dict]], list[str]]:
    """Fetch every country feed; return items by country code and errors."""
    results: dict[str, list[dict]] = {}
    errors: list[str] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=LOCAL_FETCH_WORKERS) as pool:
        futures = {pool.submit(fetch_local_country, country): country for country in countries}
        for future in concurrent.futures.as_completed(futures):
            country = futures[future]
            try:
                items = future.result()
            except Exception as exc:
                errors.append(f"{country['cc']}: {str(exc)[:80]}")
                continue
            if items:
                results[country["cc"]] = items
    return results, errors


def fetch_eia_news() -> list[dict]:
    items: list[dict] = []
    errors: list[str] = []
    for feed_name, url in EIA_RSS_FEEDS:
        try:
            items.extend(fetch_rss("eia", "U.S. EIA", url))
        except Exception as exc:  # one EIA feed failing must not hide the other
            errors.append(f"{feed_name}: {type(exc).__name__}: {exc}")
    if not items:
        raise RuntimeError("; ".join(errors) or "EIA RSS returned no items")
    deduped: list[dict] = []
    seen: set[str] = set()
    for item in sorted(items, key=lambda i: i.get("published_at") or 0, reverse=True):
        url = str(item.get("url") or "")
        if url in seen:
            continue
        seen.add(url)
        deduped.append(item)
        if len(deduped) >= MAX_NEWS_PER_SOURCE:
            break
    return deduped


def parse_gdelt_payload(payload: dict) -> list[dict]:
    articles = payload.get("articles")
    if not isinstance(articles, list):
        raise RuntimeError("GDELT response has no articles list")
    items: list[dict] = []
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
    items.sort(key=lambda i: i.get("published_at") or 0, reverse=True)
    return items[:MAX_GDELT_ITEMS]


def fetch_gdelt() -> list[dict]:
    params = urllib.parse.urlencode(
        {
            "query": GDELT_QUERY,
            "mode": "artlist",
            "maxrecords": str(MAX_GDELT_ITEMS),
            "timespan": GDELT_TIMESPAN,
            "format": "json",
            "sort": "datedesc",
        }
    )
    url = f"{GDELT_URL}?{params}"
    last_error = ""
    # GDELT is slow (10-20 s) and rate-limits aggressively. Retry only on 429,
    # 5xx, network errors and bad JSON; other HTTP errors fail at once.
    for attempt, wait in enumerate((0, 25, 45)):
        if wait:
            time.sleep(wait)
        try:
            raw = http_get(url, timeout=60)
            parsed = json.loads(raw.decode("utf-8", errors="replace"))
            if not isinstance(parsed, dict):
                raise ValueError("GDELT response is not a JSON object")
            return parse_gdelt_payload(parsed)
        except urllib.error.HTTPError as exc:
            if exc.code != 429 and exc.code < 500:
                raise RuntimeError(f"GDELT HTTP {exc.code}") from exc
            last_error = f"HTTP {exc.code}"
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            last_error = str(exc)[:160]
        if attempt == 2:
            raise RuntimeError(f"GDELT {last_error}")


# --------------------------------------------------------------------------
# Oil (U.S. EIA legacy .xls), macro (U.S. Treasury CSV, Cboe VIX CSV)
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


def parse_treasury_quotes(raw: str) -> list[dict]:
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
        # Skip rows without any yield value (for example a header-only date
        # row before the first published print).
        if finite_float(row.get(ten_key)) is None and finite_float(row.get(two_key)) is None:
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
        value = finite_float(row.get(column))
        if value is None:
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


def fetch_treasury_macro() -> list[dict]:
    year = datetime.now(timezone.utc).year
    errors: list[str] = []
    # Around 1 January the current-year file can still be empty; fall back to
    # the previous year's file instead of failing the source.
    for candidate in (year, year - 1):
        url = TREASURY_CSV.format(year=candidate)
        try:
            raw = http_get(url, timeout=45).decode("utf-8-sig", errors="replace")
            return parse_treasury_quotes(raw)
        except Exception as exc:
            errors.append(f"{candidate}: {type(exc).__name__}: {exc}")
    raise RuntimeError("Treasury CSV unavailable: " + "; ".join(errors)[:180])


def parse_vix_csv(raw: str) -> tuple[str, float]:
    reader = csv.DictReader(io.StringIO(raw))
    if not reader.fieldnames:
        raise RuntimeError("VIX CSV has no header")
    fields = {name.strip().upper(): name for name in reader.fieldnames if name}
    date_key = fields.get("DATE")
    close_key = fields.get("CLOSE")
    if not date_key or not close_key:
        raise RuntimeError("VIX CSV header changed")

    latest: tuple[datetime, float] | None = None
    for row in reader:
        date_text = str(row.get(date_key) or "").strip()
        try:
            dt = datetime.strptime(date_text, "%m/%d/%Y")
        except ValueError:
            continue
        value = finite_float(row.get(close_key))
        if value is None:
            continue
        if latest is None or dt > latest[0]:
            latest = (dt, value)
    if latest is None:
        raise RuntimeError("VIX CSV has no valid rows")
    dt, value = latest
    return dt.strftime("%Y-%m-%d"), value


def fetch_cboe_vix() -> list[dict]:
    raw = http_get(VIX_CSV_URL, timeout=45).decode("utf-8-sig", errors="replace")
    date_str, close = parse_vix_csv(raw)
    return [
        {
            "symbol": "VIX",
            "source_id": "vol",
            "label": "Cboe volatility index (VIX)",
            "value": round(close, 3),
            "unit": "points",
            "date": date_str,
            "observed_at": date_str_to_ms(date_str),
            "source": "Cboe",
        }
    ]


# --------------------------------------------------------------------------
# Snapshot validation, retention and change detection
# --------------------------------------------------------------------------


def is_valid_news_item(item: object) -> bool:
    if not isinstance(item, dict):
        return False
    if item.get("source_id") not in NEWS_SOURCE_IDS:
        return False
    for key in ("id", "source", "title"):
        if not isinstance(item.get(key), str) or not item[key].strip():
            return False
    if not is_http_url(item.get("url")):
        return False
    published = item.get("published_at")
    if published is not None and not is_positive_int(published):
        return False
    for key in ("domain", "country", "language"):
        if item.get(key) is not None and not isinstance(item.get(key), str):
            return False
    return True


def is_valid_local_news_item(item: object) -> bool:
    if not is_valid_news_item(item):
        return False
    if item.get("source_id") != LOCAL_SOURCE_ID:
        return False
    code = item.get("country_code")
    if not isinstance(code, str) or not COUNTRY_CODE_RE.match(code):
        return False
    country = item.get("country")
    return isinstance(country, str) and bool(country.strip())


def is_valid_quote_item(item: object) -> bool:
    if not isinstance(item, dict):
        return False
    symbol = item.get("symbol")
    if symbol not in QUOTE_ORDER:
        return False
    if item.get("source_id") != QUOTE_SOURCE_BY_SYMBOL[str(symbol)]:
        return False
    for key in ("label", "unit", "source", "date"):
        if not isinstance(item.get(key), str) or not item[key].strip():
            return False
    if not DATE_RE.match(str(item.get("date"))):
        return False
    value = item.get("value")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return False
    return is_positive_int(item.get("observed_at"))


def valid_source_entry(source_id: str, entry: object) -> bool:
    if not isinstance(entry, dict):
        return False
    if entry.get("status") not in ("ok", "error"):
        return False
    fetched = entry.get("fetched_at")
    if fetched is not None and not is_positive_int(fetched):
        return False
    observed = entry.get("observed_at")
    if observed is not None and not is_positive_int(observed):
        return False
    error = entry.get("error")
    if error is not None and (not isinstance(error, str) or len(error) > MAX_ERROR_CHARS):
        return False
    if entry["status"] == "ok" and fetched is None:
        return False
    return source_id in NEWS_SOURCE_IDS or source_id in QUOTE_SOURCE_IDS


def validate_snapshot(snapshot: object) -> None:
    """Raise ValueError when the snapshot breaks the published contract."""
    if not isinstance(snapshot, dict):
        raise ValueError("snapshot must be a JSON object")
    if snapshot.get("schema_version") != SCHEMA_VERSION:
        raise ValueError(f"schema_version must be {SCHEMA_VERSION}")
    for key in ("fetched_at", "checked_at"):
        if not is_positive_int(snapshot.get(key)):
            raise ValueError(f"{key} must be a positive epoch ms integer")
    if not isinstance(snapshot.get("notice"), str) or not snapshot["notice"].strip():
        raise ValueError("notice must be a non-empty string")

    sources = snapshot.get("sources")
    if not isinstance(sources, dict):
        raise ValueError("sources must be an object")
    expected_sources = set(NEWS_SOURCE_IDS) | set(QUOTE_SOURCE_IDS)
    # Existing schema-v1 snapshots predate the sanctions feed. Preserve their valid rows.
    required_sources = expected_sources - {"un_sanctions"}
    if not required_sources <= set(sources) <= expected_sources:
        raise ValueError("sources must include the original sources and only known source IDs")
    for source_id, entry in sources.items():
        if not valid_source_entry(source_id, entry):
            raise ValueError(f"sources.{source_id} is invalid")

    news = snapshot.get("news")
    if not isinstance(news, list):
        raise ValueError("news must be a list")
    if len(news) > MAX_NEWS_ITEMS:
        raise ValueError(f"news has more than {MAX_NEWS_ITEMS} items")
    seen_urls: set[str] = set()
    for index, item in enumerate(news):
        if not is_valid_news_item(item) or item.get("source_id") == LOCAL_SOURCE_ID or item.get("source_id") not in sources:
            raise ValueError(f"news[{index}] is invalid")
        url = str(item["url"]).strip().lower()
        if url in seen_urls:
            raise ValueError(f"news[{index}] duplicates a URL")
        seen_urls.add(url)

    local_news = snapshot.get("local_news")
    if not isinstance(local_news, list):
        raise ValueError("local_news must be a list")
    if len(local_news) > MAX_LOCAL_NEWS_ITEMS:
        raise ValueError(
            f"local_news has more than {MAX_LOCAL_NEWS_ITEMS} items"
        )
    for index, item in enumerate(local_news):
        if not is_valid_local_news_item(item):
            raise ValueError(f"local_news[{index}] is invalid")

    quotes = snapshot.get("quotes")
    if not isinstance(quotes, list):
        raise ValueError("quotes must be a list")
    if len(quotes) > len(QUOTE_ORDER):
        raise ValueError("quotes has more items than supported symbols")
    order = {symbol: index for index, symbol in enumerate(QUOTE_ORDER)}
    previous_rank = -1
    seen_symbols: set[str] = set()
    for index, item in enumerate(quotes):
        if not is_valid_quote_item(item):
            raise ValueError(f"quotes[{index}] is invalid")
        symbol = str(item["symbol"])
        if symbol in seen_symbols:
            raise ValueError(f"quotes[{index}] duplicates {symbol}")
        seen_symbols.add(symbol)
        rank = order[symbol]
        if rank < previous_rank:
            raise ValueError("quotes are not in QUOTE_ORDER")
        previous_rank = rank

    # Raises ValueError for NaN or Infinity, which are not valid JSON.
    json.dumps(snapshot, allow_nan=False)


def content_signature(snapshot: object) -> dict | None:
    """Fields that describe real content; volatile fetch/check times excluded."""
    if not isinstance(snapshot, dict):
        return None
    sources = snapshot.get("sources")
    if not isinstance(sources, dict):
        return None
    source_sig: dict[str, dict] = {}
    for source_id, entry in sources.items():
        if not isinstance(entry, dict):
            return None
        source_sig[str(source_id)] = {
            "status": entry.get("status"),
            "observed_at": entry.get("observed_at"),
            "error": entry.get("error"),
        }
    return {
        "schema_version": snapshot.get("schema_version"),
        "notice": snapshot.get("notice"),
        "sources": source_sig,
        "news": snapshot.get("news"),
        "local_news": snapshot.get("local_news"),
        "quotes": snapshot.get("quotes"),
    }


def should_write_snapshot(previous: object, candidate: object, now: int) -> tuple[bool, str]:
    """Decide whether to rewrite the snapshot file.

    Skips the write when the real content is unchanged and the previous file
    was written less than MAX_SNAPSHOT_REFRESH_MS ago. A full rewrite after
    that window keeps checked_at/fetched_at truthful for the deployed site.
    """
    if not isinstance(previous, dict):
        return True, "no previous snapshot"
    try:
        validate_snapshot(previous)
    except ValueError:
        return True, "previous snapshot invalid"
    if content_signature(previous) != content_signature(candidate):
        return True, "content changed"
    if now - int(previous["checked_at"]) >= MAX_SNAPSHOT_REFRESH_MS:
        return True, "refresh window elapsed"
    return False, "content unchanged"


def load_previous(path: Path) -> dict:
    try:
        with path.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def previous_rows(
    previous: dict,
) -> tuple[dict, dict[str, list[dict]], dict[str, list[dict]], dict[str, list[dict]]]:
    """Keep only valid rows from the previous file so bad data cannot persist."""
    raw_sources = previous.get("sources") if isinstance(previous.get("sources"), dict) else {}
    prev_sources = {
        source_id: entry
        for source_id, entry in raw_sources.items()
        if valid_source_entry(source_id, entry)
    }

    news_by_source: dict[str, list[dict]] = {source_id: [] for source_id in NEWS_SOURCE_IDS}
    raw_news = previous.get("news") if isinstance(previous.get("news"), list) else []
    for item in raw_news:
        if is_valid_news_item(item) and item.get("source_id") != LOCAL_SOURCE_ID:
            news_by_source[item["source_id"]].append(item)

    local_by_country: dict[str, list[dict]] = {}
    raw_local = previous.get("local_news") if isinstance(previous.get("local_news"), list) else []
    for item in raw_local:
        if is_valid_local_news_item(item):
            local_by_country.setdefault(item["country_code"], []).append(item)

    quotes_by_source: dict[str, list[dict]] = {source_id: [] for source_id in QUOTE_SOURCE_IDS}
    raw_quotes = previous.get("quotes") if isinstance(previous.get("quotes"), list) else []
    for quote in raw_quotes:
        if is_valid_quote_item(quote):
            quotes_by_source[quote["source_id"]].append(quote)
    return prev_sources, news_by_source, local_by_country, quotes_by_source


# --------------------------------------------------------------------------
# Daily history layer
# --------------------------------------------------------------------------


def history_date(ms: int) -> str:
    """UTC date (`YYYY-MM-DD`) for an epoch-ms timestamp."""
    return time.strftime("%Y-%m-%d", time.gmtime(ms / 1000))


def build_history_day(snapshot: dict, now: int) -> dict:
    """One raw-count history record for the UTC day of `now`."""
    quotes: dict[str, float] = {}
    for quote in snapshot.get("quotes") or []:
        if not isinstance(quote, dict):
            continue
        symbol = quote.get("symbol")
        value = quote.get("value")
        if (
            isinstance(symbol, str)
            and symbol
            and isinstance(value, (int, float))
            and not isinstance(value, bool)
            and math.isfinite(value)
        ):
            quotes[symbol] = float(value)
    news = snapshot.get("news") if isinstance(snapshot.get("news"), list) else []
    local_news = snapshot.get("local_news") if isinstance(snapshot.get("local_news"), list) else []
    sources = snapshot.get("sources") if isinstance(snapshot.get("sources"), dict) else {}
    fetched_at = snapshot.get("fetched_at")
    return {
        "date": history_date(now),
        "fetched_at": fetched_at if is_positive_int(fetched_at) else None,
        "news_count": len(news),
        "local_news_count": len(local_news),
        "local_countries": len(
            {
                item.get("country_code")
                for item in local_news
                if isinstance(item, dict) and isinstance(item.get("country_code"), str)
            }
        ),
        "sources_ok": sum(
            1 for entry in sources.values() if isinstance(entry, dict) and entry.get("status") == "ok"
        ),
        "sources_total": len(sources),
        "quotes": quotes,
    }


def load_history(path: Path) -> list[dict]:
    """Read previous valid day records; an invalid file is treated as empty."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    if not isinstance(raw, dict) or raw.get("schema_version") != HISTORY_SCHEMA_VERSION:
        return []
    days = raw.get("days")
    if not isinstance(days, list):
        return []
    out: list[dict] = []
    for entry in days:
        if not isinstance(entry, dict):
            continue
        date = entry.get("date")
        if isinstance(date, str) and DATE_RE.match(date):
            out.append(entry)
    return out


def update_history(path: Path, snapshot: dict, now: int) -> dict:
    """Set today's (UTC) record, keep the last 30 sorted days, write the file."""
    day = build_history_day(snapshot, now)
    by_date = {entry["date"]: entry for entry in load_history(path)}
    by_date[day["date"]] = day
    days = [by_date[d] for d in sorted(by_date)][-HISTORY_MAX_DAYS:]
    history = {
        "schema_version": HISTORY_SCHEMA_VERSION,
        "updated_at": now,
        "notice": HISTORY_NOTICE,
        "days": days,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(history, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
        encoding="utf-8",
    )
    return history



# Country intelligence archive. These are sampled observations, not event totals.
COUNTRY_ARCHIVE_SCHEMA = 1
COUNTRY_ARCHIVE_DAYS = 30
COUNTRY_ARCHIVE_WORLD = ("bbc", "guardian", "aljazeera", "un", "cnbc", "gdelt")
COUNTRY_ARCHIVE_ALIASES = {
    "CN": ("China",), "US": ("United States",), "GB": ("United Kingdom",),
    "CZ": ("Czechia",), "RU": ("Russian Federation",), "TR": ("Türkiye",),
    "GE": ("Republic of Georgia",), "CD": ("DR Congo",), "KR": ("Republic of Korea",),
}
# These exact names often refer to people, US states, foods, or other entities.
# Avoid them unless a less ambiguous alias above is available.
COUNTRY_ARCHIVE_AMBIGUOUS = {"georgia", "jordan", "chad", "turkey", "congo", "guinea"}
COUNTRY_ARCHIVE_NOTICE = (
    "One latest successful capture per UTC day; local feed editions are not event "
    "locations, and world rows are literal English country-name matches. Counts are "
    "sampled headlines, not incident totals, risk scores or independent corroboration."
)


def archive_day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, timezone.utc).date().isoformat()


def country_matchers(countries: list[dict]) -> list[tuple[str, re.Pattern]]:
    candidates = []
    for country in countries:
        cc = country.get("cc")
        if not isinstance(cc, str) or not COUNTRY_CODE_RE.fullmatch(cc):
            continue
        for alias in (country.get("name", ""), *COUNTRY_ARCHIVE_ALIASES.get(cc, ())):
            if (not isinstance(alias, str) or len(alias) < 4
                    or alias.casefold() in COUNTRY_ARCHIVE_AMBIGUOUS):
                continue
            candidates.append((cc, alias))
    # Longer names claim overlapping text first (e.g. Democratic Republic of Congo).
    return [(cc, re.compile(r"(?<!\w)" + re.escape(alias) + r"(?!\w)", re.I))
            for cc, alias in sorted(set(candidates), key=lambda pair: (-len(pair[1]), pair))]


def archive_country_mentions(title: str, matchers: list[tuple[str, re.Pattern]]) -> list[str]:
    occupied: list[tuple[int, int]] = []
    codes = set()
    for cc, pattern in matchers:
        for match in pattern.finditer(title):
            start, end = match.span()
            if any(start < right and end > left for left, right in occupied):
                continue
            occupied.append((start, end))
            codes.add(cc)
    return sorted(codes)


def archive_headline(item: dict) -> dict:
    return {key: item.get(key) for key in ("title", "url", "published_at", "source", "source_id")}


def update_country_archive(path: Path, now: int, countries: list[dict],
                           fresh_local: dict[str, list[dict]], world_news: dict[str, list[dict]],
                           source_status: dict) -> dict:
    """Keep fresh per-country captures, never relabel cached previous-run rows as new."""
    today = archive_day(now)
    cutoff = archive_day(now - (COUNTRY_ARCHIVE_DAYS - 1) * 86_400_000)
    try:
        previous = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        previous = {}
    old_days = previous.get("days", []) if isinstance(previous, dict) and previous.get("schema_version") == COUNTRY_ARCHIVE_SCHEMA else []
    days = {d["date"]: d for d in old_days if isinstance(d, dict)
            and isinstance(d.get("date"), str) and DATE_RE.fullmatch(d["date"])
            and cutoff <= d["date"] <= today}
    current = days.get(today, {"date": today, "local": {}, "world": None})
    local = current.get("local") if isinstance(current.get("local"), dict) else {}
    known = {country["cc"] for country in countries}
    for code, items in sorted(fresh_local.items()):
        if code not in known:
            continue
        valid = [i for i in items if is_valid_local_news_item(i) and i["country_code"] == code]
        seen = set()
        rows = []
        for item in sorted(valid, key=lambda i: i.get("published_at") or 0, reverse=True):
            key = item["url"]
            if key in seen:
                continue
            seen.add(key)
            rows.append(archive_headline(item))
            if len(rows) == MAX_LOCAL_NEWS_PER_COUNTRY:
                break
        if rows:
            local[code] = {"captured_at": now, "items": rows}
    current["local"] = local
    sources = sorted(s for s in COUNTRY_ARCHIVE_WORLD
                     if source_status.get(s, {}).get("status") == "ok")
    if sources:
        matchers = country_matchers(countries)
        rows = []
        for source_id in sources:
            seen = set()
            limit = MAX_GDELT_ITEMS if source_id == "gdelt" else MAX_NEWS_PER_SOURCE
            valid = [i for i in world_news.get(source_id, []) if is_valid_news_item(i)
                     and i["source_id"] == source_id]
            for item in sorted(valid, key=lambda i: i.get("published_at") or 0, reverse=True)[:limit]:
                codes = archive_country_mentions(item["title"], matchers)
                if not codes or item["url"] in seen:
                    continue
                seen.add(item["url"])
                rows.append({**archive_headline(item), "countries": codes})
        current["world"] = {"captured_at": now, "sources": sources, "items": rows}
    if current["local"] or current.get("world") is not None:
        days[today] = current
    result = {"schema_version": COUNTRY_ARCHIVE_SCHEMA, "updated_at": now,
              "notice": COUNTRY_ARCHIVE_NOTICE, "days": [days[d] for d in sorted(days)]}
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
                         encoding="utf-8")
    temporary.replace(path)
    return result


# --------------------------------------------------------------------------
# Snapshot assembly
# --------------------------------------------------------------------------


# The ledger is deliberately independent of the market snapshot: an all-source
# failure must not make older successful source statuses look like a new check.
OPERATIONS_RETENTION_MS = 14 * 24 * 60 * 60 * 1000
OPERATIONS_MAX_CHECKS = 672


def atomic_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def update_operations(path: Path, check: dict) -> dict:
    """Append actual checks only; no synthetic successes for missed schedules."""
    now = check["checked_at"]
    try:
        previous = json.loads(path.read_text(encoding="utf-8"))
        rows = previous.get("checks", []) if isinstance(previous, dict) and previous.get("schema_version") == 1 else []
    except (OSError, ValueError):
        rows = []
    if not isinstance(rows, list):
        rows = []
    retained = {
        row["checked_at"]: row for row in rows
        if isinstance(row, dict) and is_positive_int(row.get("checked_at"))
        and now - OPERATIONS_RETENTION_MS <= row["checked_at"] <= now
    }
    retained[now] = check
    ledger = {"schema_version": 1, "checks": sorted(retained.values(), key=lambda row: row["checked_at"])[-OPERATIONS_MAX_CHECKS:]}
    atomic_json(path, ledger)
    return ledger


def main() -> int:
    out_path = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else DEFAULT_OUT
    previous = load_previous(out_path)
    prev_sources, news_by_source, local_by_country, quotes_by_source = previous_rows(previous)

    now = now_ms()
    sources_out: dict[str, dict] = {}

    def record(source_id: str, ok: bool, observed_at: int | None, error: str | None) -> None:
        old = prev_sources.get(source_id, {})
        if ok:
            sources_out[source_id] = {
                "status": "ok",
                "fetched_at": now,
                "observed_at": observed_at,
                "error": None,
            }
            print(f"[market-snapshot] {source_id}: ok")
        else:
            snippet = (error or "source failed")[:MAX_ERROR_CHARS]
            sources_out[source_id] = {
                "status": "error",
                "fetched_at": old.get("fetched_at"),
                "observed_at": old.get("observed_at"),
                "error": snippet,
            }
            print(f"[market-snapshot] {source_id}: ERROR {error}")
            print(f"::warning::[market-snapshot] {source_id} failed: {snippet[:160]}")

    def run_source(source_id: str, fetch, target: dict, is_valid, time_key: str) -> None:
        try:
            items = fetch()
            if not items:
                raise RuntimeError("source returned no items")
            items.sort(key=lambda item: item.get(time_key) or 0, reverse=True)
            valid = [item for item in items if is_valid(item)]
            if not valid:
                raise RuntimeError("source returned no valid items")
            target[source_id] = valid
            observed = max((item.get(time_key) or 0 for item in valid)) or now
            record(source_id, True, observed, None)
        except Exception as exc:  # keep the previous items for this source
            record(source_id, False, None, f"{type(exc).__name__}: {exc}")

    run_source(
        "fed",
        lambda: fetch_rss("fed", "Federal Reserve", FED_RSS_URL),
        news_by_source,
        is_valid_news_item,
        "published_at",
    )
    run_source(
        "ecb",
        lambda: fetch_rss("ecb", "ECB", ECB_RSS_URL),
        news_by_source,
        is_valid_news_item,
        "published_at",
    )
    run_source("eia", fetch_eia_news, news_by_source, is_valid_news_item, "published_at")
    for source_id, source_name, url in WORLD_RSS_FEEDS:
        run_source(
            source_id,
            lambda sid=source_id, sname=source_name, feed_url=url: fetch_rss(sid, sname, feed_url),
            news_by_source,
            is_valid_news_item,
            "published_at",
        )
    run_source("gdelt", fetch_gdelt, news_by_source, is_valid_news_item, "published_at")
    countries: list[dict] = []
    fetched_local: dict[str, list[dict]] = {}
    try:
        countries = load_countries()
        fetched_local, local_errors = fetch_local_news(countries)
        if not fetched_local:
            raise RuntimeError(local_errors[0] if local_errors else "no country feed returned items")
        local_by_country.update(fetched_local)
        observed_local = max(
            (item.get("published_at") or 0 for items in fetched_local.values() for item in items),
            default=0,
        ) or now
        record("local", True, observed_local, None)
        if local_errors:
            print(
                f"[market-snapshot] local: {len(local_errors)} of {len(countries)} countries failed "
                f"(previous items kept): " + "; ".join(local_errors[:5])
            )
            print(
                f"::warning::[market-snapshot] local news: {len(local_errors)} of "
                f"{len(countries)} country feeds failed"
            )
    except Exception as exc:  # keep the previous local items
        record("local", False, None, f"{type(exc).__name__}: {exc}")
    run_source("oil", fetch_eia_oil, quotes_by_source, is_valid_quote_item, "observed_at")
    run_source("macro", fetch_treasury_macro, quotes_by_source, is_valid_quote_item, "observed_at")
    run_source("vol", fetch_cboe_vix, quotes_by_source, is_valid_quote_item, "observed_at")

    def audit(outcome: str, published: dict, archive: str = "not-updated", history: str = "not-updated") -> None:
        # Keep only structured operational metadata, not errors/URLs or
        # headlines. This bounds asset size and avoids leaking exception text.
        states = {
            sid: {"status": entry["status"], "last_success_at": entry["fetched_at"],
                  "observed_at": entry["observed_at"]}
            for sid, entry in sources_out.items()
        }
        coverage = len({row.get("country_code") for row in published.get("local_news", [])
                        if isinstance(row, dict) and row.get("country_code")})
        update_operations(out_path.parent / "operations-history.json", {
            "checked_at": now, "outcome": outcome, "sources": states,
            "local_configured": len(countries), "local_successful": len(fetched_local),
            "published_country_coverage": coverage,
            "published_news": len(published.get("news", [])),
            "published_quotes": len(published.get("quotes", [])),
            "country_archive": archive, "daily_history": history,
        })

    if not any(entry.get("status") == "ok" for entry in sources_out.values()):
        audit("all-sources-failed", previous)
        print("::error::[market-snapshot] every source failed; keeping the previous snapshot")
        return 1

    merged_news: list[dict] = []
    for source_id in NEWS_SOURCE_IDS:
        merged_news.extend(news_by_source.get(source_id, []))
    seen: set[str] = set()
    news: list[dict] = []
    # Reserve official notices even when they are older than the news cycle.
    for item in sorted(merged_news, key=lambda i: (i.get("source_id") == "un_sanctions", i.get("published_at") or 0), reverse=True):
        key = str(item.get("url") or item.get("title") or "").strip().lower()
        if not key or key in seen:
            continue
        seen.add(key)
        news.append(item)
    news = sorted(news[:MAX_NEWS_ITEMS], key=lambda i: i.get("published_at") or 0, reverse=True)

    local_news: list[dict] = []
    seen_local: set[tuple[str, str]] = set()
    for code in sorted(local_by_country):
        valid = [item for item in local_by_country[code] if is_valid_local_news_item(item)]
        valid.sort(key=lambda i: i.get("published_at") or 0, reverse=True)
        for item in valid[:MAX_LOCAL_NEWS_PER_COUNTRY]:
            key = (str(item["country_code"]), str(item["url"]).strip().lower())
            if key in seen_local:
                continue
            seen_local.add(key)
            local_news.append(item)
            if len(local_news) >= MAX_LOCAL_NEWS_ITEMS:
                break
        if len(local_news) >= MAX_LOCAL_NEWS_ITEMS:
            break

    merged_quotes: list[dict] = []
    for source_id in QUOTE_SOURCE_IDS:
        merged_quotes.extend(quotes_by_source.get(source_id, []))
    order = {symbol: index for index, symbol in enumerate(QUOTE_ORDER)}
    quotes = sorted(merged_quotes, key=lambda q: order.get(str(q.get("symbol")), 99))

    fetch_times = [
        entry.get("fetched_at")
        for entry in sources_out.values()
        if is_positive_int(entry.get("fetched_at"))
    ]
    overall_fetched = int(max(fetch_times)) if fetch_times else now

    snapshot = {
        "schema_version": SCHEMA_VERSION,
        "fetched_at": overall_fetched,
        "checked_at": now,
        "notice": SNAPSHOT_NOTICE,
        "sources": sources_out,
        "news": news,
        "local_news": local_news,
        "quotes": quotes,
    }
    try:
        validate_snapshot(snapshot)
    except ValueError as exc:
        audit("invalid-snapshot", previous)
        print(f"::error::[market-snapshot] invalid snapshot, nothing written: {exc}")
        return 1

    write, reason = should_write_snapshot(previous, snapshot, now)
    if not write:
        audit("unchanged", previous)
        print(f"[market-snapshot] unchanged ({reason}); file not rewritten")
        return 0

    atomic_json(out_path, snapshot)

    # Record today's history row only when the snapshot is written (content
    # change or the 2-hour liveness refresh). An unchanged 30-minute run must
    # not bump `updated_at`; the operational ledger is updated separately.
    archive_status = history_status = "not-updated"
    history_path = out_path.parent / "history.json"
    try:
        history = update_history(history_path, snapshot, now)
        history_status = "written"
        print(f"[market-snapshot] history updated: {history_path.name} ({len(history['days'])} days)")
    except Exception as exc:  # never block the snapshot on the history layer
        history_status = "error"
        print(f"::warning::[market-snapshot] history update failed: {type(exc).__name__}: {exc}")
    try:
        if countries:
            archive = update_country_archive(out_path.parent / "country-history.json", now, countries,
                                             fetched_local, news_by_source, sources_out)
            archive_status = "written"
            print(f"[market-snapshot] country archive: {len(archive['days'])} days")
    except Exception as exc:
        archive_status = "error"
        print(f"::warning::[market-snapshot] country archive failed: {type(exc).__name__}: {exc}")
    audit("written", snapshot, archive_status, history_status)
    print(
        f"[market-snapshot] wrote {out_path} ({out_path.stat().st_size} bytes, "
        f"{len(news)} news items, {len(local_news)} local news items, "
        f"{len(quotes)} quotes; {reason})"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

