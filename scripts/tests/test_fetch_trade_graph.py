"""Offline unit tests for the bounded UN Comtrade preview ingestion."""
import importlib.util
import json
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest import mock

spec=importlib.util.spec_from_file_location("fetch_trade_graph",Path(__file__).resolve().parents[1]/"fetch-trade-graph.py")
mod=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=mod
spec.loader.exec_module(mod)

def row(partner=0,value=200,flow="M",reporter=156,**kwargs):
    result={"typeCode":"C","freqCode":"A","period":str(mod.YEAR),"reporterCode":reporter,
            "flowCode":flow,"cmdCode":"TOTAL","partner2Code":0,"customsCode":"C00","motCode":0,
            "partnerCode":partner,"primaryValue":value}
    result.update(kwargs)
    return result

class TradeGraphTests(unittest.TestCase):
    def test_reference_maps_current_non_groups(self):
        raw={"results":[{"reporterCode":156,"reporterCodeIsoAlpha2":"CN","isGroup":False},
                        {"reporterCode":1,"reporterCodeIsoAlpha2":"US","isGroup":True},
                        {"reporterCode":2,"reporterCodeIsoAlpha2":"GB","isGroup":False,"entryExpiredDate":"2000-01-01"}]}
        self.assertEqual(mod.reference_codes(raw,"reporter"),{"CN":156})

    def test_exact_aggregates_excluding_wrong_period_flow_and_dimensions(self):
        data={"data":[row(),row(842,50),row(842,50),row(826,99,period="2023"),
                      row(826,99,flow="X"),row(826,99,motCode=1000),row(826,99,partner2Code=1),
                      row(826,-1),row(826,99,customsCode="C01"),row(826,99,cmdCode="01")]}
        world,partners=mod.parse_trade(data,156,{842:"US",826:"GB"},"M")
        self.assertEqual(world,200)
        self.assertEqual(partners,[{"cc":"US","usd":50,"share_pct":25.0}])

    def test_missing_denominator_is_not_subset_sum_and_zero_is_observed(self):
        world,partners=mod.parse_trade({"data":[row(842,0)]},156,{842:"US"},"M")
        self.assertIsNone(world)
        self.assertEqual(partners,[{"cc":"US","usd":0,"share_pct":None}])

    def test_conflicting_or_truncated_rows_rejected(self):
        for payload in ({"data":[row(842,10),row(842,20)]},{"data":[row()]*500},{"count":3,"data":[row()]},{"data":[]}):
            with self.subTest(payload=payload.get("count")):
                with self.assertRaises(ValueError): mod.parse_trade(payload,156,{842:"US"},"M")

    def test_partner_greater_than_world_has_no_share(self):
        total,partners=mod.parse_trade({"data":[row(value=100),row(842,120)]},156,{842:"US"},"M")
        self.assertEqual(total,100)
        self.assertIsNone(partners[0]["share_pct"])

    def test_refresh_retains_failed_report_and_stops_after_rate_limit(self):
        calls=[]
        fail=False
        def fake(url):
            if url.endswith("Reporters.json"):
                return {"results":[{"reporterCode":156,"reporterCodeIsoAlpha2":"CN","isGroup":False},{"reporterCode":842,"reporterCodeIsoAlpha2":"US","isGroup":False}]}
            if url.endswith("partnerAreas.json"):
                return {"results":[{"PartnerCode":156,"PartnerCodeIsoAlpha2":"CN","isGroup":False},{"PartnerCode":842,"PartnerCodeIsoAlpha2":"US","isGroup":False}]}
            calls.append(url)
            q=urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
            reporter=int(q["reporterCode"][0]);flow=q["flowCode"][0]
            self.assertIn("0",q["partnerCode"][0].split(","))
            self.assertEqual(q["period"],[str(mod.YEAR)])
            if fail: raise urllib.error.HTTPError(url,429,"rate limit",None,None)
            return {"data":[row(reporter=reporter,flow=flow),row(842 if reporter==156 else 156,50,flow,reporter)]}
        with tempfile.TemporaryDirectory() as tmp,mock.patch.object(mod,"COUNTRIES",("CN","US")):
            path=Path(tmp)/"trade.json"
            initial=mod.refresh(path,1000,fetch=fake,pause=lambda _:None)
            self.assertEqual(len(calls),4)
            self.assertTrue(all(r["status"]=="ok" for r in initial["reports"]))
            fail=True;calls.clear()
            retained=mod.refresh(path,2000,fetch=fake,pause=lambda _:None)
            self.assertEqual(len(calls),1)
            self.assertTrue(all(r["status"]=="error" and r["fetched_at"]==1000 and r["partners"] for r in retained["reports"]))
            self.assertEqual(json.loads(path.read_text()),retained)
