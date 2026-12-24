"""Unit tests for scripts/fetch-market-snapshot.py (no network access)."""

from __future__ import annotations

import copy
import importlib.util
import json
import sys
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stdout
from datetime import datetime, timezone
from io import StringIO
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "fetch-market-snapshot.py"
FIXTURES = Path(__file__).resolve().parent / "fixtures"

spec = importlib.util.spec_from_file_location("fetch_market_snapshot", SCRIPT)
mod = importlib.util.module_from_spec(spec)
assert spec.loader is not None
sys.modules[spec.name] = mod
spec.loader.exec_module(mod)

NOW = 1_797_700_000_000
HOUR = 3_600_000
DAY = 86_400_000
DATE = "2026-12-15"
DATE_MS = mod.date_str_to_ms(DATE)
assert DATE_MS is not None


def http_error(url: str, code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(url, code, "error", {}, None)


def rss_bytes(items: list[tuple[str, str, str]], namespaced: bool = False) -> bytes:
    ns = ' xmlns="http://backend.userland.com/rss2"' if namespaced else ""
    parts = []
    for title, link, pub_date in items:
        bits = []
        if title is not None:
            bits.append(f"<title>{title}</title>")
        if link is not None:
            bits.append(f"<link>{link}</link>")
        if pub_date:
            bits.append(f"<pubDate>{pub_date}</pubDate>")
        parts.append("<item>" + "".join(bits) + "</item>")
    return f'<?xml version="1.0"?><rss version="2.0"{ns}><channel>{"".join(parts)}</channel></rss>'.encode()


def news_item(source_id: str, index: int = 1, **overrides) -> dict:
    source = {
        "fed": "Federal Reserve",
        "ecb": "ECB",
        "eia": "U.S. EIA",
        "bbc": "BBC News",
        "guardian": "The Guardian",
        "aljazeera": "Al Jazeera",
        "un": "UN News",
        "un_sanctions": "UN Security Council sanctions updates",
        "cnbc": "CNBC",
        "gdelt": "GDELT",
    }[source_id]
    item = {
        "id": f"{source_id}:{index}",
        "source_id": source_id,
        "source": source,
        "title": f"{source} headline {index}",
        "url": f"https://example.com/{source_id}/{index}",
        "domain": "example.com",
        "published_at": NOW - index * 1000,
        "country": None,
        "language": "English",
    }
    item.update(overrides)
    return item


def local_news_item(cc: str = "US", index: int = 1, **overrides) -> dict:
    item = {
        "id": f"local:{cc}:{index}",
        "source_id": "local",
        "source": "Google News",
        "title": f"Local headline {cc} {index}",
        "url": f"https://example.com/local/{cc}/{index}",
        "domain": "example.org",
        "published_at": NOW - index * 1000,
        "country": "United States" if cc == "US" else f"Country {cc}",
        "country_code": cc,
        "language": "en",
    }
    item.update(overrides)
    return item


def quote_item(symbol: str, value: float, **overrides) -> dict:
    mapping = {
        "BRENT": ("oil", "Brent crude spot (Europe)", "USD/bbl", "U.S. EIA", 2),
        "WTI": ("oil", "WTI crude spot (Cushing)", "USD/bbl", "U.S. EIA", 2),
        "US10Y": ("macro", "US 10Y Treasury yield", "%", "U.S. Treasury", 1),
        "US2Y": ("macro", "US 2Y Treasury yield", "%", "U.S. Treasury", 1),
        "VIX": ("vol", "Cboe volatility index (VIX)", "points", "Cboe", 2),
    }
    source_id, label, unit, source, day = mapping[symbol]
    quote = {
        "symbol": symbol,
        "source_id": source_id,
        "label": label,
        "value": value,
        "unit": unit,
        "date": DATE,
        "observed_at": DATE_MS - (day - 2) * DAY,
        "source": source,
    }
    quote.update(overrides)
    return quote


def sample_snapshot(checked_at: int = NOW) -> dict:
    sources = {}
    for source_id in mod.NEWS_SOURCE_IDS + mod.QUOTE_SOURCE_IDS:
        sources[source_id] = {
            "status": "ok",
            "fetched_at": checked_at,
            "observed_at": NOW - HOUR,
            "error": None,
        }
    return {
        "schema_version": 1,
        "fetched_at": checked_at,
        "checked_at": checked_at,
        "notice": mod.SNAPSHOT_NOTICE,
        "sources": sources,
        "news": [news_item("fed", 1), news_item("gdelt", 1)],
        "local_news": [local_news_item("US", 1), local_news_item("DE", 1)],
        "quotes": [
            quote_item("BRENT", 83.33),
            quote_item("WTI", 77.73),
            quote_item("US10Y", 4.98),
            quote_item("US2Y", 4.81),
            quote_item("VIX", 17.39),
        ],
    }


class RssTests(unittest.TestCase):
    def test_atom_and_iso_dates(self):
        raw = b'''<feed xmlns="http://www.w3.org/2005/Atom"><entry>
            <title>List update</title><link rel="self" href="https://example.com/feed"/>
            <link rel="alternate" href="https://example.com/notice"/>
            <published>2026-12-15T10:00:00Z</published>
        </entry></feed>'''
        item = mod.parse_rss_xml(raw, "un_sanctions", "UN Security Council")[0]
        self.assertEqual(item["url"], "https://example.com/notice")
        self.assertEqual(item["published_at"], 1797328800000)
        self.assertIsNone(item["country"])

    def test_legacy_snapshot_migration(self):
        snapshot = sample_snapshot()
        snapshot["sources"].pop("un_sanctions")
        mod.validate_snapshot(snapshot)
        snapshot["news"].append(news_item("un_sanctions"))
        with self.assertRaises(ValueError):
            mod.validate_snapshot(snapshot)

    def test_parse_rss_maps_items_limits_and_sorts_newest_first(self):
        items = [
            (f"Headline {i}", f"https://example.com/{i}", f"Mon, {i:02d} Dec 2026 10:00:00 GMT")
            for i in range(1, 13)
        ]
        items.append(("No link", None, "Mon, 02 Dec 2026 10:00:00 GMT"))
        items.append(("Bad link", "javascript:alert(1)", "Mon, 02 Dec 2026 10:00:00 GMT"))
        items.append(("You are here", "", "Mon, 02 Dec 2026 10:00:00 GMT"))
        parsed = mod.parse_rss_xml(rss_bytes(items), "fed", "Federal Reserve")
        self.assertEqual(len(parsed), mod.MAX_NEWS_PER_SOURCE)
        self.assertEqual(parsed[0]["title"], "Headline 12")
        self.assertEqual(parsed[0]["source_id"], "fed")
        self.assertEqual(parsed[0]["source"], "Federal Reserve")
        self.assertEqual(parsed[0]["domain"], "example.com")
        self.assertEqual(parsed[0]["id"], mod.item_id("fed", "https://example.com/12"))
        published = [item["published_at"] for item in parsed]
        self.assertEqual(published, sorted(published, reverse=True))

    def test_parse_rss_handles_namespaced_feed_and_bad_dates(self):
        raw = rss_bytes(
            [("Namespaced item", "https://example.com/ns", "not a date")],
            namespaced=True,
        )
        parsed = mod.parse_rss_xml(raw, "ecb", "ECB")
        self.assertEqual(len(parsed), 1)
        self.assertIsNone(parsed[0]["published_at"])
        self.assertEqual(parsed[0]["url"], "https://example.com/ns")

    def test_parse_rss_rejects_broken_xml(self):
        with self.assertRaises(Exception):
            mod.parse_rss_xml(b"<rss><channel><item>", "fed", "Federal Reserve")

    def test_world_rss_feeds_are_declared_news_sources(self):
        ids = [feed[0] for feed in mod.WORLD_RSS_FEEDS]
        self.assertEqual(ids, ["bbc", "guardian", "aljazeera", "un", "un_sanctions", "cnbc"])
        for source_id, source_name, url in mod.WORLD_RSS_FEEDS:
            self.assertIn(source_id, mod.NEWS_SOURCE_IDS)
            self.assertTrue(source_name)
            self.assertTrue(url.startswith("https://"))

    def test_fetch_eia_news_merges_feeds_and_keeps_the_other_on_failure(self):
        calls: list[str] = []

        def fake_rss(source_id, source_name, url):
            calls.append(url)
            if url == mod.EIA_RSS_FEEDS[0][1]:
                raise RuntimeError("feed down")
            return mod.parse_rss_xml(
                rss_bytes([("EIA press item", "https://www.eia.gov/press/1", "Mon, 15 Dec 2026 10:00:00 GMT")]),
                source_id,
                source_name,
            )

        with mock.patch.object(mod, "fetch_rss", side_effect=fake_rss):
            items = mod.fetch_eia_news()
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["source_id"], "eia")
        self.assertEqual(items[0]["source"], "U.S. EIA")

    def test_fetch_eia_news_raises_when_every_feed_fails(self):
        with mock.patch.object(mod, "fetch_rss", side_effect=RuntimeError("down")):
            with self.assertRaises(RuntimeError):
                mod.fetch_eia_news()


class LocalNewsTests(unittest.TestCase):
    def test_local_feed_url_uses_edition_or_country_search(self):
        de = mod.local_feed_url({"cc": "DE", "name": "Germany"})
        self.assertIn(mod.GOOGLE_NEWS_RSS_URL, de)
        self.assertIn("hl=de", de)
        self.assertIn("gl=DE", de)
        self.assertIn("ceid=DE%3Ade", de)

        bs = mod.local_feed_url({"cc": "BS", "name": "The Bahamas"})
        self.assertIn(mod.GOOGLE_NEWS_SEARCH_URL, bs)
        self.assertIn("q=%22The+Bahamas%22+news", bs)
        self.assertIn("ceid=US%3Aen", bs)

    def test_google_news_editions_use_two_letter_country_codes(self):
        countries = mod.load_countries()
        codes = {country["cc"] for country in countries}
        for code, (hl, language) in mod.GOOGLE_NEWS_EDITIONS.items():
            self.assertRegex(code, mod.COUNTRY_CODE_RE)
            self.assertIn(code, codes)
            self.assertTrue(hl and language)

    def test_parse_local_news_rss_sets_country_and_publisher_domain(self):
        raw = (
            '<rss version="2.0"><channel>'
            "<item><title>Local story</title>"
            "<link>https://news.google.com/rss/articles/abc</link>"
            '<source url="https://www.example.org">Example</source>'
            "<pubDate>Mon, 15 Dec 2026 10:00:00 GMT</pubDate></item>"
            "<item><title></title><link>https://news.google.com/rss/articles/empty</link></item>"
            "</channel></rss>"
        ).encode()
        items = mod.parse_local_news_rss(raw, {"cc": "KE", "name": "Kenya"}, "en")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["source_id"], "local")
        self.assertEqual(items[0]["source"], "Google News")
        self.assertEqual(items[0]["country"], "Kenya")
        self.assertEqual(items[0]["country_code"], "KE")
        self.assertEqual(items[0]["domain"], "www.example.org")
        self.assertEqual(items[0]["language"], "en")
        self.assertTrue(mod.is_valid_local_news_item(items[0]))
        self.assertFalse(mod.is_valid_local_news_item(news_item("fed", 1)))

    def test_fetch_local_news_keeps_other_countries_when_one_fails(self):
        countries = [
            {"cc": "US", "name": "United States"},
            {"cc": "KE", "name": "Kenya"},
        ]

        def fake_country(country):
            if country["cc"] == "KE":
                raise RuntimeError("HTTP 429")
            return [local_news_item("US", 1)]

        with mock.patch.object(mod, "fetch_local_country", side_effect=fake_country):
            results, errors = mod.fetch_local_news(countries)
        self.assertEqual(list(results), ["US"])
        self.assertEqual(errors, ["KE: HTTP 429"])

    def test_local_news_falls_back_to_search_for_countries_without_edition(self):
        # The countries file has more countries than Google News editions.
        countries = mod.load_countries()
        missing = [c["cc"] for c in countries if c["cc"] not in mod.GOOGLE_NEWS_EDITIONS]
        self.assertTrue(missing)
        for cc in missing:
            country = next(c for c in countries if c["cc"] == cc)
            self.assertIn(mod.GOOGLE_NEWS_SEARCH_URL, mod.local_feed_url(country))


class GdeltTests(unittest.TestCase):
    def payload(self) -> bytes:
        return json.dumps(
            {
                "articles": [
                    {
                        "title": "Older oil story",
                        "url": "https://example.com/older",
                        "domain": "Example.com",
                        "seendate": "20261218T100000Z",
                        "sourcecountry": "United Kingdom",
                        "language": "English",
                    },
                    {
                        "title": "  Newer   oil story ",
                        "url": "https://example.com/newer",
                        "seendate": "20261219T100000Z",
                    },
                    {"title": "Bad link", "url": "javascript:alert(1)", "seendate": "20261219T100000Z"},
                    {"title": "", "url": "https://example.com/empty", "seendate": "20261219T100000Z"},
                ]
            }
        ).encode()

    def test_parse_gdelt_payload_maps_and_sorts(self):
        items = mod.parse_gdelt_payload(json.loads(self.payload()))
        self.assertEqual([i["title"] for i in items], ["Newer oil story", "Older oil story"])
        self.assertEqual(items[0]["source_id"], "gdelt")
        self.assertEqual(items[0]["source"], "GDELT")
        self.assertEqual(items[0]["url"], "https://example.com/newer")
        self.assertEqual(items[1]["domain"], "example.com")
        self.assertEqual(items[1]["country"], "United Kingdom")
        self.assertEqual(items[0]["published_at"], datetime(2026, 12, 19, 10, 0, tzinfo=timezone.utc).timestamp() * 1000)
        with self.assertRaises(RuntimeError):
            mod.parse_gdelt_payload({})

    def test_fetch_gdelt_uses_recent_window_and_retries_429(self):
        captured: list[str] = []

        def fake_get(url, timeout=30):
            captured.append(url)
            if len(captured) == 1:
                raise http_error(url, 429)
            return self.payload()

        with mock.patch.object(mod, "http_get", side_effect=fake_get), mock.patch.object(
            mod.time, "sleep"
        ) as sleep:
            items = mod.fetch_gdelt()
        self.assertEqual(len(items), 2)
        self.assertEqual(len(captured), 2)
        self.assertIn("timespan=24h", captured[0])
        self.assertIn("format=json", captured[0])
        sleep.assert_called_once_with(25)

    def test_fetch_gdelt_retries_bad_json_and_gives_up_after_three_attempts(self):
        with mock.patch.object(mod, "http_get", return_value=b"<html>limit</html>") as get, mock.patch.object(
            mod.time, "sleep"
        ) as sleep:
            with self.assertRaises(RuntimeError):
                mod.fetch_gdelt()
        self.assertEqual(get.call_count, 3)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [25, 45])

    def test_fetch_gdelt_fails_fast_on_non_retryable_http_error(self):
        with mock.patch.object(
            mod, "http_get", side_effect=lambda url, timeout=30: (_ for _ in ()).throw(http_error(url, 403))
        ) as get, mock.patch.object(mod.time, "sleep") as sleep:
            with self.assertRaises(RuntimeError) as ctx:
                mod.fetch_gdelt()
        self.assertIn("HTTP 403", str(ctx.exception))
        self.assertEqual(get.call_count, 1)
        sleep.assert_not_called()


class MarketDataParsingTests(unittest.TestCase):
    def test_parse_eia_xls_reads_latest_numeric_row(self):
        try:
            import xlrd  # noqa: F401
        except ImportError:
            self.skipTest("xlrd is not installed")
        raw = (FIXTURES / "eia_brent_sample.xls").read_bytes()
        date_str, value = mod.parse_eia_xls(raw)
        self.assertEqual(date_str, "2026-12-15")
        self.assertAlmostEqual(value, 83.33)

    def test_parse_treasury_quotes_picks_latest_date(self):
        csv_text = (
            'Date,"2 Yr","10 Yr"\n'
            "12/17/2026,4.90,4.95\n"
            "12/18/2026,4.81,4.98\n"
            '12/19/2026,,\n'
        )
        quotes = mod.parse_treasury_quotes(csv_text)
        self.assertEqual([q["symbol"] for q in quotes], ["US10Y", "US2Y"])
        self.assertEqual(quotes[0]["value"], 4.98)
        self.assertEqual(quotes[1]["value"], 4.81)
        self.assertEqual(quotes[0]["date"], "2026-12-18")
        self.assertEqual(quotes[0]["source"], "U.S. Treasury")
        self.assertEqual(quotes[0]["unit"], "%")
        with self.assertRaises(RuntimeError):
            mod.parse_treasury_quotes("foo,bar\n1,2\n")
        with self.assertRaises(RuntimeError):
            mod.parse_treasury_quotes('Date,"2 Yr","10 Yr"\n')

    def test_fetch_treasury_falls_back_to_previous_year(self):
        year = datetime.now(timezone.utc).year
        prev_year = year - 1
        prev_csv = f'Date,"2 Yr","10 Yr"\n01/02/{prev_year},4.50,4.70\n'.encode()
        urls: list[str] = []

        def fake_get(url, timeout=30):
            urls.append(url)
            if f"/{year}/" in url:
                raise http_error(url, 404)
            return prev_csv

        with mock.patch.object(mod, "http_get", side_effect=fake_get):
            quotes = mod.fetch_treasury_macro()
        self.assertEqual(len(urls), 2)
        self.assertIn(f"/{prev_year}/", urls[1])
        self.assertEqual(quotes[0]["date"], f"{prev_year}-01-02")
        self.assertEqual(quotes[0]["value"], 4.7)

    def test_parse_vix_csv_reads_latest_close(self):
        raw = (
            "DATE,OPEN,HIGH,LOW,CLOSE\n"
            "12/17/2026,22.76,22.76,20.05,20.38\n"
            "12/18/2026,21.19,21.19,17.15,17.39\n"
            "12/19/2026,1,1,1,\n"
        )
        self.assertEqual(mod.parse_vix_csv(raw), ("2026-12-18", 17.39))
        with self.assertRaises(RuntimeError):
            mod.parse_vix_csv("DATE,CLOSE\n")
        with self.assertRaises(RuntimeError):
            mod.parse_vix_csv("DATE,OPEN,HIGH,LOW,CLOSE\n")


class ValidationTests(unittest.TestCase):
    def test_valid_sample_passes(self):
        mod.validate_snapshot(sample_snapshot())
        mod.validate_snapshot({**sample_snapshot(), "news": [], "quotes": []})

    def test_rejects_contract_breaks(self):
        cases: list[tuple[str, dict]] = []

        def add(name, mutate):
            doc = sample_snapshot()
            mutate(doc)
            cases.append((name, doc))

        add("schema", lambda d: d.__setitem__("schema_version", 2))
        add("fetched_at", lambda d: d.__setitem__("fetched_at", 0))
        add("checked_at", lambda d: d.__setitem__("checked_at", "now"))
        add("notice", lambda d: d.__setitem__("notice", ""))
        add("missing source", lambda d: d["sources"].pop("eia"))
        add("unknown source", lambda d: d["sources"].__setitem__("extra", {"status": "ok", "fetched_at": 1, "observed_at": 1, "error": None}))
        add("bad status", lambda d: d["sources"]["fed"].__setitem__("status", "stale"))
        add("long error", lambda d: d["sources"]["fed"].update({"status": "error", "error": "x" * 241}))
        add("ok without fetched_at", lambda d: d["sources"]["fed"].__setitem__("fetched_at", None))
        add("bad news url", lambda d: d["news"][0].__setitem__("url", "javascript:alert(1)"))
        add("unknown news source", lambda d: d["news"][0].__setitem__("source_id", "mystery"))
        add("empty title", lambda d: d["news"][0].__setitem__("title", ""))
        add("duplicate url", lambda d: d["news"][1].__setitem__("url", d["news"][0]["url"]))
        add(
            "too much news",
            lambda d: d.__setitem__(
                "news", [news_item("fed", i) for i in range(1, mod.MAX_NEWS_ITEMS + 2)]
            ),
        )
        add("missing local_news", lambda d: d.pop("local_news"))
        add("local item in news", lambda d: d["news"].append(local_news_item("US", 7)))
        add("bad local country code", lambda d: d["local_news"][0].__setitem__("country_code", "usa"))
        add("local source mismatch", lambda d: d["local_news"][0].__setitem__("source_id", "fed"))
        add(
            "too much local news",
            lambda d: d.__setitem__(
                "local_news",
                [
                    local_news_item("US", i)
                    for i in range(1, mod.MAX_LOCAL_NEWS_ITEMS + 2)
                ],
            ),
        )
        add("quote order", lambda d: d["quotes"].reverse())
        add("quote symbol", lambda d: d["quotes"][0].__setitem__("symbol", "GOLD"))
        add("quote source mismatch", lambda d: d["quotes"][0].__setitem__("source_id", "macro"))
        add("quote NaN", lambda d: d["quotes"][0].__setitem__("value", float("nan")))
        add("quote date", lambda d: d["quotes"][0].__setitem__("date", "Dec 15"))
        add("duplicate symbol", lambda d: d["quotes"].append(copy.deepcopy(d["quotes"][0])))

        for name, doc in cases:
            with self.subTest(case=name):
                with self.assertRaises(ValueError):
                    mod.validate_snapshot(doc)

    def test_previous_rows_drop_invalid_entries(self):
        previous = sample_snapshot()
        previous["news"].append(news_item("fed", 9, url="javascript:alert(1)"))
        previous["news"].append(news_item("fed", 10, title=""))
        previous["quotes"].append(quote_item("BRENT", float("nan")))
        previous["quotes"].append({"symbol": "GOLD", "source_id": "oil", "value": 1})
        previous["sources"]["fed"]["status"] = "weird"
        previous["sources"]["old"] = {"status": "ok", "fetched_at": 1, "observed_at": 1, "error": None}
        previous["local_news"].append(local_news_item("US", 9, country_code="us"))
        previous["local_news"].append(local_news_item("US", 10, url="javascript:alert(1)"))

        prev_sources, news_by_source, local_by_country, quotes_by_source = mod.previous_rows(previous)
        self.assertNotIn("old", prev_sources)
        self.assertNotIn("fed", prev_sources)
        self.assertEqual(len(news_by_source["fed"]), 1)
        self.assertEqual(len(news_by_source["gdelt"]), 1)
        self.assertEqual([i["id"] for i in local_by_country["US"]], ["local:US:1"])
        self.assertEqual([i["id"] for i in local_by_country["DE"]], ["local:DE:1"])
        self.assertEqual([q["symbol"] for q in quotes_by_source["oil"]], ["BRENT", "WTI"])
        self.assertEqual(len(quotes_by_source["macro"]), 2)
        self.assertEqual(len(quotes_by_source["vol"]), 1)


class ChangeDetectionTests(unittest.TestCase):
    def test_ignores_new_timestamps_until_refresh_window(self):
        previous = sample_snapshot(checked_at=NOW)
        candidate = sample_snapshot(checked_at=NOW + 10 * 60_000)
        self.assertFalse(mod.should_write_snapshot(previous, candidate, NOW + 10 * 60_000)[0])

        write, reason = mod.should_write_snapshot(
            previous, candidate, NOW + mod.MAX_SNAPSHOT_REFRESH_MS
        )
        self.assertTrue(write)
        self.assertEqual(reason, "refresh window elapsed")

    def test_writes_when_content_changes(self):
        previous = sample_snapshot(checked_at=NOW)
        changed_news = sample_snapshot(checked_at=NOW + 60_000)
        changed_news["news"].append(news_item("ecb", 1))
        self.assertEqual(
            mod.should_write_snapshot(previous, changed_news, NOW + 60_000),
            (True, "content changed"),
        )

        degraded = sample_snapshot(checked_at=NOW + 60_000)
        degraded["sources"]["gdelt"].update({"status": "error", "error": "RuntimeError: HTTP 429"})
        self.assertEqual(
            mod.should_write_snapshot(previous, degraded, NOW + 60_000),
            (True, "content changed"),
        )

    def test_missing_or_invalid_previous_always_writes(self):
        candidate = sample_snapshot(checked_at=NOW)
        self.assertTrue(mod.should_write_snapshot({}, candidate, NOW)[0])
        broken = copy.deepcopy(candidate)
        broken["schema_version"] = 99
        self.assertTrue(mod.should_write_snapshot(broken, candidate, NOW)[0])


class HistoryTests(unittest.TestCase):
    def test_build_history_day_records_raw_counts_and_quotes(self):
        snapshot = sample_snapshot()
        day = mod.build_history_day(snapshot, NOW)
        self.assertEqual(day["date"], mod.history_date(NOW))
        self.assertEqual(day["fetched_at"], NOW)
        self.assertEqual(day["news_count"], 2)
        self.assertEqual(day["local_news_count"], 2)
        self.assertEqual(day["local_countries"], 2)
        self.assertEqual(day["sources_ok"], len(mod.NEWS_SOURCE_IDS) + len(mod.QUOTE_SOURCE_IDS))
        self.assertEqual(day["sources_total"], len(mod.NEWS_SOURCE_IDS) + len(mod.QUOTE_SOURCE_IDS))
        self.assertEqual(day["quotes"]["BRENT"], 83.33)
        self.assertEqual(day["quotes"]["VIX"], 17.39)

    def test_build_history_day_drops_invalid_quotes_and_counts_failed_sources(self):
        snapshot = sample_snapshot()
        snapshot["quotes"] = [
            quote_item("BRENT", 80.0),
            quote_item("WTI", float("nan")),
            {"symbol": "BAD", "value": True},
        ]
        snapshot["sources"]["gdelt"]["status"] = "error"
        day = mod.build_history_day(snapshot, NOW)
        self.assertEqual(sorted(day["quotes"]), ["BRENT"])
        self.assertEqual(day["sources_ok"], day["sources_total"] - 1)

    def test_update_history_replaces_same_day_keeps_30_sorted_days(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.json"
            for index in range(35):
                mod.update_history(path, sample_snapshot(NOW - index * DAY), NOW - index * DAY)
            first = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(first["schema_version"], mod.HISTORY_SCHEMA_VERSION)
            self.assertEqual(len(first["days"]), 30)
            dates = [d["date"] for d in first["days"]]
            self.assertEqual(dates, sorted(dates))
            self.assertNotIn(mod.history_date(NOW - 34 * DAY), dates)

            changed = sample_snapshot(NOW)
            changed["news"] = [news_item("fed", 1)]
            mod.update_history(path, changed, NOW + HOUR)
            second = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(len(second["days"]), 30)
            self.assertEqual([d["date"] for d in second["days"]].count(mod.history_date(NOW)), 1)
            self.assertEqual(second["days"][-1]["news_count"], 1)
            self.assertEqual(second["updated_at"], NOW + HOUR)

    def test_update_history_ignores_a_corrupt_previous_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "history.json"
            path.write_text("not-json", encoding="utf-8")
            history = mod.update_history(path, sample_snapshot(), NOW)
            self.assertEqual(len(history["days"]), 1)
            self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["days"][0]["date"], mod.history_date(NOW))



class CountryArchiveTests(unittest.TestCase):
    def setUp(self):
        self.countries = [
            {"cc": "CN", "name": "People's Republic of China"},
            {"cc": "US", "name": "United States of America"},
            {"cc": "GE", "name": "Georgia"},
            {"cc": "CD", "name": "Democratic Republic of the Congo"},
            {"cc": "CG", "name": "Republic of the Congo"},
        ]
        self.bbc = news_item("bbc", title="China and United States meet")
        self.guardian = news_item("guardian", title="China and United States meet")
        self.local = local_news_item("CN", 1, title="Local edition headline")
        self.ok = {"bbc": {"status": "ok"}, "guardian": {"status": "ok"}}

    def test_match_full_names_and_longest_overlap(self):
        matchers = mod.country_matchers(self.countries)
        self.assertEqual(mod.archive_country_mentions("China and United States meet", matchers), ["CN", "US"])
        self.assertEqual(mod.archive_country_mentions("Chinatown in Georgia", matchers), [])
        self.assertEqual(mod.archive_country_mentions("Democratic Republic of the Congo", matchers), ["CD"])

    def test_fresh_capture_provenance_and_same_day_partial_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "country-history.json"
            archive = mod.update_country_archive(path, NOW, self.countries, {"CN": [self.local]},
                                                 {"bbc": [self.bbc], "guardian": [self.guardian]}, self.ok)
            first = archive["days"][0]
            self.assertEqual(first["local"]["CN"]["captured_at"], NOW)
            self.assertEqual(first["world"]["sources"], ["bbc", "guardian"])
            self.assertEqual(len(first["world"]["items"]), 2)
            retained = mod.update_country_archive(path, NOW + HOUR, self.countries, {},
                                                  {"bbc": [self.bbc]}, {"bbc": {"status": "error"}})
            self.assertEqual(retained["days"][0], first)
            self.assertEqual(json.loads(path.read_text()), retained)

    def test_next_day_does_not_relabel_retained_data_and_records_zero_matches(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "country-history.json"
            mod.update_country_archive(path, NOW, self.countries, {"CN": [self.local]},
                                       {"bbc": [self.bbc]}, self.ok)
            next_day = mod.update_country_archive(path, NOW + DAY, self.countries, {},
                {"bbc": [news_item("bbc", title="Unrelated headline")], "guardian": [self.guardian]},
                {"bbc": {"status": "ok"}, "guardian": {"status": "error"}})["days"][-1]
            self.assertEqual(next_day["local"], {})
            self.assertEqual(next_day["world"]["sources"], ["bbc"])
            self.assertEqual(next_day["world"]["items"], [])

    def test_local_dedup_and_retention_calendar(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "country-history.json"
            first = mod.update_country_archive(path, NOW, self.countries,
                {"CN": [self.local, self.local, local_news_item("US", 2)]}, {}, {})
            self.assertEqual(len(first["days"][0]["local"]["CN"]["items"]), 1)
            last = mod.update_country_archive(path, NOW + 30*DAY, self.countries, {"CN": [self.local]}, {}, {})
            self.assertEqual(len(last["days"]), 1)
            self.assertEqual(last["days"][0]["date"], mod.archive_day(NOW + 30*DAY))


class MainTests(unittest.TestCase):
    def make_fetchers(self) -> dict:
        return {
            "fetch_rss": mock.Mock(
                side_effect=lambda source_id, source_name, url: [
                    news_item(source_id, 1),
                    news_item(source_id, 2),
                ]
            ),
            "fetch_eia_news": mock.Mock(return_value=[news_item("eia", 1)]),
            "fetch_gdelt": mock.Mock(return_value=[news_item("gdelt", 1, country="United States")]),
            "fetch_local_news": mock.Mock(
                return_value=(
                    {
                        "US": [local_news_item("US", 1)],
                        "KE": [local_news_item("KE", 1)],
                    },
                    [],
                )
            ),
            "fetch_eia_oil": mock.Mock(return_value=[quote_item("BRENT", 83.33), quote_item("WTI", 77.73)]),
            "fetch_treasury_macro": mock.Mock(
                return_value=[quote_item("US10Y", 4.98), quote_item("US2Y", 4.81)]
            ),
            "fetch_cboe_vix": mock.Mock(return_value=[quote_item("VIX", 17.39)]),
        }

    def run_main(self, out_path: Path, fetchers: dict, now: int) -> tuple[int, str]:
        stdout = StringIO()
        patches = [mock.patch.object(mod, name, value) for name, value in fetchers.items()]
        patches.append(mock.patch.object(mod, "now_ms", return_value=now))
        patches.append(mock.patch.object(sys, "argv", ["fetch-market-snapshot.py", str(out_path)]))
        with redirect_stdout(stdout):
            for p in patches:
                p.start()
            try:
                code = mod.main()
            finally:
                for p in reversed(patches):
                    p.stop()
        return code, stdout.getvalue()

    def test_writes_valid_snapshot_keeps_failures_and_skips_unchanged_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "market-snapshot.json"
            fetchers = self.make_fetchers()

            code, log = self.run_main(out, fetchers, NOW)
            self.assertEqual(code, 0, log)
            written = out.read_text(encoding="utf-8")
            snapshot = json.loads(written)
            mod.validate_snapshot(snapshot)
            self.assertEqual(
                list(snapshot["sources"]),
                [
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
                    "oil",
                    "macro",
                    "vol",
                ],
            )
            self.assertEqual([q["symbol"] for q in snapshot["quotes"]], ["BRENT", "WTI", "US10Y", "US2Y", "VIX"])
            history = json.loads((Path(tmp) / "history.json").read_text(encoding="utf-8"))
            self.assertEqual(len(history["days"]), 1)
            self.assertEqual(history["days"][0]["news_count"], 18)
            self.assertEqual(history["days"][0]["local_countries"], 2)
            recorded = json.loads((Path(tmp) / "country-history.json").read_text(encoding="utf-8"))
            self.assertEqual(set(recorded["days"][0]["local"]), {"US", "KE"})
            self.assertEqual(recorded["days"][0]["world"]["captured_at"], NOW)
            self.assertEqual(history["days"][0]["quotes"]["US10Y"], 4.98)
            self.assertEqual(snapshot["fetched_at"], NOW)
            self.assertEqual(snapshot["checked_at"], NOW)
            self.assertEqual(len(snapshot["news"]), 18)
            self.assertEqual(
                [(i["country_code"], i["id"]) for i in snapshot["local_news"]],
                [("KE", "local:KE:1"), ("US", "local:US:1")],
            )
            self.assertTrue(all(s["status"] == "ok" for s in snapshot["sources"].values()))

            # Same content ten minutes later: no rewrite, and history is untouched
            # (only the independent operations ledger changes).
            history_written = (Path(tmp) / "history.json").read_text(encoding="utf-8")
            later = NOW + 10 * 60_000
            code, log = self.run_main(out, self.make_fetchers(), later)
            self.assertEqual(code, 0, log)
            self.assertIn("unchanged", log)
            self.assertEqual(out.read_text(encoding="utf-8"), written)
            self.assertEqual((Path(tmp) / "history.json").read_text(encoding="utf-8"), history_written)
            checks = json.loads((out.parent / 'operations-history.json').read_text())['checks']
            self.assertEqual([c['outcome'] for c in checks], ['written', 'unchanged'])
            self.assertEqual(checks[-1]['sources']['fed']['last_success_at'], later)
            self.assertEqual(checks[-1]['local_successful'], 2)

            # GDELT fails: previous GDELT items survive, marked error, others refresh.
            failing = self.make_fetchers()
            failing["fetch_gdelt"] = mock.Mock(side_effect=RuntimeError("GDELT HTTP 429"))
            later2 = NOW + 35 * 60_000
            code, log = self.run_main(out, failing, later2)
            self.assertEqual(code, 0, log)
            degraded = json.loads(out.read_text(encoding="utf-8"))
            mod.validate_snapshot(degraded)
            self.assertEqual(degraded["sources"]["gdelt"]["status"], "error")
            self.assertIn("RuntimeError: GDELT HTTP 429", degraded["sources"]["gdelt"]["error"])
            self.assertEqual(degraded["sources"]["gdelt"]["fetched_at"], NOW)
            self.assertEqual(degraded["sources"]["fed"]["fetched_at"], later2)
            self.assertEqual(degraded["fetched_at"], later2)
            gdelt_news = [n for n in degraded["news"] if n["source_id"] == "gdelt"]
            self.assertEqual(len(gdelt_news), 1)
            self.assertEqual(gdelt_news[0]["url"], "https://example.com/gdelt/1")

    def test_refreshes_timestamps_after_two_hours_even_when_content_is_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "market-snapshot.json"
            self.assertEqual(self.run_main(out, self.make_fetchers(), NOW)[0], 0)
            first = json.loads(out.read_text(encoding="utf-8"))
            later = NOW + mod.MAX_SNAPSHOT_REFRESH_MS + 1
            code, log = self.run_main(out, self.make_fetchers(), later)
            self.assertEqual(code, 0, log)
            second = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(second["checked_at"], later)
            self.assertEqual(first["news"], second["news"])
            history = json.loads((Path(tmp) / "history.json").read_text(encoding="utf-8"))
            self.assertEqual(history["updated_at"], later)

    def test_all_sources_failing_keeps_previous_file_and_exits_nonzero(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "market-snapshot.json"
            self.assertEqual(self.run_main(out, self.make_fetchers(), NOW)[0], 0)
            written = out.read_text(encoding="utf-8")

            failing = {
                "fetch_rss": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_eia_news": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_gdelt": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_local_news": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_eia_oil": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_treasury_macro": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_cboe_vix": mock.Mock(side_effect=RuntimeError("down")),
            }
            code, log = self.run_main(out, failing, NOW + 30 * 60_000)
            self.assertEqual(code, 1)
            self.assertIn("::error::", log)
            self.assertEqual(out.read_text(encoding="utf-8"), written)
            latest = json.loads((out.parent / 'operations-history.json').read_text())['checks'][-1]
            self.assertEqual(latest['outcome'], 'all-sources-failed')
            self.assertEqual(latest['sources']['fed']['last_success_at'], NOW)
            self.assertEqual(latest['published_country_coverage'], 2)
            self.assertEqual(latest['local_successful'], 0)

    def test_all_sources_failing_without_previous_writes_only_audit(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "market-snapshot.json"
            failing = {
                "fetch_rss": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_eia_news": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_gdelt": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_local_news": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_eia_oil": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_treasury_macro": mock.Mock(side_effect=RuntimeError("down")),
                "fetch_cboe_vix": mock.Mock(side_effect=RuntimeError("down")),
            }
            code, log = self.run_main(out, failing, NOW)
            self.assertEqual(code, 1)
            self.assertIn("::error::", log)
            self.assertFalse(out.exists())
            check = json.loads((out.parent / 'operations-history.json').read_text())['checks'][-1]
            self.assertEqual(check['outcome'], 'all-sources-failed')
            self.assertEqual(check['published_country_coverage'], 0)
            self.assertTrue(all(s['status'] == 'error' for s in check['sources'].values()))


class OperationsTests(unittest.TestCase):
    def test_retention_deduplicates_and_caps(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "operations-history.json"
            path.write_text(json.dumps({"schema_version": 1, "checks": [
                {"checked_at": NOW - 15 * DAY}, *[
                    {"checked_at": NOW - i * 1000} for i in range(1, 700)
                ], {"checked_at": NOW, "outcome": "old"}, {"checked_at": NOW + DAY}
            ]}))
            result = mod.update_operations(path, {"checked_at": NOW, "outcome": "unchanged"})
            self.assertEqual(len(result["checks"]), mod.OPERATIONS_MAX_CHECKS)
            self.assertEqual(result["checks"][-1]["outcome"], "unchanged")
            self.assertEqual(len({row["checked_at"] for row in result["checks"]}), len(result["checks"]))
            self.assertEqual(json.loads(path.read_text()), result)
            self.assertFalse(path.with_name(path.name + ".tmp").exists())

    def test_retry_server_error_once(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = b"ok"
        url = "https://example.com/rss"
        with mock.patch.object(mod.urllib.request, "urlopen", side_effect=[http_error(url, 503), response]) as opened, mock.patch.object(mod.time, "sleep"):
            self.assertEqual(mod.http_get(url), b"ok")
            self.assertEqual(opened.call_count, 2)

    def test_no_retry_on_rate_limit_cooldown_or_google(self):
        url = "https://example.com/rss"
        err = urllib.error.HTTPError(url, 429, "rate limited", {"Retry-After": "120"}, None)
        with mock.patch.object(mod.urllib.request, "urlopen", side_effect=err) as opened, mock.patch.object(mod.time, "sleep") as sleep:
            with self.assertRaises(urllib.error.HTTPError):
                mod.http_get(url)
            self.assertEqual(opened.call_count, 1)
            sleep.assert_not_called()
        with mock.patch.object(mod.urllib.request, "urlopen", side_effect=http_error(url, 503)) as opened:
            with self.assertRaises(urllib.error.HTTPError):
                mod.http_get("https://news.google.com/rss")
            self.assertEqual(opened.call_count, 1)


if __name__ == "__main__":
    unittest.main()

