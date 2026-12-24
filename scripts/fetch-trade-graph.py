#!/usr/bin/env python3
"""Keyless UN Comtrade preview sample for the static intelligence graph.

Source: https://comtrade.un.org/en/api-docs (public preview, 500-row cap).
One annual goods TOTAL query per reporter and flow; exact selected partners.
The intentionally bounded country sample is NOT a ranking of trade partners.
"""
from __future__ import annotations
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web/data/trade-graph.json"
YEAR = 2024
COUNTRIES = ("AU", "BR", "CA", "CN", "DE", "FR", "GB", "IN", "JP", "KR", "PK", "SA", "TR", "AE", "US", "ZA")
FLOWS = ("M", "X")
REFERENCE = "https://comtradeapi.un.org/files/v1/app/reference/"
PREVIEW = "https://comtradeapi.un.org/public/v1/preview/C/A/HS"
DOCS = "https://comtrade.un.org/en/api-docs"
SCHEMA = 1
NOTICE = "Selected reporters and partners only; annual goods trade reported by each reporter, not mirror estimates or comprehensive rankings. Missing does not mean zero."

def fetch_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"Accept":"application/json","User-Agent":"NexusRadar/1.0 (public research dashboard)"})
    with urllib.request.urlopen(request, timeout=20) as response:
        raw = response.read(5_000_001)
        if len(raw) > 5_000_000:
            raise ValueError("response too large")
        result = json.loads(raw)
    if not isinstance(result, dict):
        raise ValueError("invalid response")
    return result

def reference_codes(raw: dict, kind: str) -> dict[str, int]:
    """Use the official ISO alpha2/code correspondence, never guess area codes."""
    code_key, iso_key = ("reporterCode","reporterCodeIsoAlpha2") if kind == "reporter" else ("PartnerCode","PartnerCodeIsoAlpha2")
    out: dict[str,int] = {}
    for row in raw.get("results", []):
        if not isinstance(row,dict) or row.get("isGroup") is not False or row.get("entryExpiredDate"):
            continue
        iso, code = row.get(iso_key), row.get(code_key)
        if iso in COUNTRIES and type(code) is int and code > 0:
            if iso in out and out[iso] != code:
                raise ValueError("conflicting reference codes for "+iso)
            out[iso] = code
    return out

def request_url(reporter: int, partners: list[int], flow: str) -> str:
    return PREVIEW + "?" + urllib.parse.urlencode({
        "reporterCode": reporter, "period": YEAR, "partnerCode": ",".join(map(str, sorted(set([0]+partners)))),
        "cmdCode": "TOTAL", "flowCode": flow, "partner2Code": "0", "customsCode": "C00", "motCode": "0",
        "maxRecords": 500, "includeDesc": "false",
    })

def valid_value(value: object) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value >= 0

def parse_trade(raw: dict, reporter_code: int, partner_codes: dict[int,str], flow: str) -> tuple[float|None,list[dict]]:
    rows = raw.get("data")
    if not isinstance(rows,list) or not rows or len(rows)>=500 or (type(raw.get("count")) is int and raw["count"]>len(rows)):
        raise ValueError("no data or preview truncated")
    values: dict[int,float] = {}
    for row in rows:
        if not isinstance(row,dict) or row.get("typeCode")!="C" or row.get("freqCode")!="A":
            continue
        if str(row.get("period"))!=str(YEAR) or row.get("reporterCode")!=reporter_code or row.get("flowCode")!=flow:
            continue
        if row.get("cmdCode")!="TOTAL" or row.get("partner2Code")!=0 or row.get("customsCode")!="C00" or row.get("motCode")!=0:
            continue
        partner,value = row.get("partnerCode"),row.get("primaryValue")
        if type(partner) is not int or (partner != 0 and partner not in partner_codes) or not valid_value(value):
            continue
        if partner in values and values[partner]!=value:
            raise ValueError("conflicting aggregate rows")
        values[partner]=value
    if not values:
        raise ValueError("no matching aggregate observations")
    total=values.get(0)
    # Never sum a subset to manufacture the world denominator.
    partners=[{"cc":partner_codes[code],"usd":value,
               "share_pct":100*value/total if total is not None and total>0 and value<=total else None}
              for code,value in values.items() if code!=0]
    partners.sort(key=lambda r:(-r["usd"],r["cc"]))
    return total,partners

def previous(path:Path) -> dict[tuple[str,str],dict]:
    try:
        raw=json.loads(path.read_text(encoding="utf-8"))
    except (OSError,ValueError):
        return {}
    if not isinstance(raw,dict) or raw.get("schema_version")!=SCHEMA or raw.get("year")!=YEAR:
        return {}
    out={}
    for row in raw.get("reports",[]):
        if not isinstance(row,dict) or row.get("reporter") not in COUNTRIES or row.get("flow") not in FLOWS:
            continue
        partners=row.get("partners")
        if not isinstance(partners,list) or not all(isinstance(p,dict) and p.get("cc") in COUNTRIES and p["cc"]!=row["reporter"] and valid_value(p.get("usd")) for p in partners):
            continue
        if row.get("world_usd") is not None and not valid_value(row["world_usd"]):
            continue
        if type(row.get("fetched_at")) is not int or row["fetched_at"]<=0:
            continue
        out[(row["reporter"],row["flow"])]=row
    return out

def refresh(path:Path, now:int, fetch=fetch_json, pause=time.sleep) -> dict:
    reporters=reference_codes(fetch(REFERENCE+"Reporters.json"),"reporter")
    partners=reference_codes(fetch(REFERENCE+"partnerAreas.json"),"partner")
    if not reporters or not partners:
        raise ValueError("country reference mapping unavailable")
    old=previous(path)
    reports=[]
    throttled=False
    for reporter in COUNTRIES:
        for flow in FLOWS:
            key=(reporter,flow); url=None; error=None
            try:
                if throttled:
                    raise RuntimeError("remaining requests skipped after HTTP 429")
                if reporter not in reporters:
                    raise ValueError("reporter not in UN reference")
                reverse={code:cc for cc,code in partners.items() if cc!=reporter}
                url=request_url(reporters[reporter],list(reverse),flow)
                try:
                    raw=fetch(url)
                finally:
                    pause(0.75)
                total,rows=parse_trade(raw,reporters[reporter],reverse,flow)
                reports.append({"reporter":reporter,"flow":flow,"status":"ok","checked_at":now,"fetched_at":now,
                                "world_usd":total,"partners":rows,"error":None,"source_url":url})
                continue
            except Exception as exc:
                if isinstance(exc,urllib.error.HTTPError) and exc.code==429:
                    throttled=True
                error=(type(exc).__name__+": "+str(exc))[:240]
            retained=old.get(key,{})
            reports.append({"reporter":reporter,"flow":flow,"status":"error","checked_at":now,
                            "fetched_at":retained.get("fetched_at"),"world_usd":retained.get("world_usd"),
                            "partners":retained.get("partners",[]),"error":error,
                            "source_url":retained.get("source_url") or url or DOCS})
    if not any(row["fetched_at"] is not None for row in reports):
        raise ValueError("no successful observations; leaving prior file untouched")
    output={"schema_version":SCHEMA,"year":YEAR,"updated_at":now,"notice":NOTICE,"countries":list(COUNTRIES),"reports":reports}
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(output,separators=(",",":"),allow_nan=False)+"\n",encoding="utf-8")
    tmp.replace(path)
    return output

def main() -> int:
    try:
        data=refresh(Path(sys.argv[1]) if len(sys.argv)>1 else OUT,int(time.time()*1000))
        print("Trade graph:",sum(r["status"]=="ok" for r in data["reports"]),"successful reporter/flow queries")
        return 0
    except Exception as exc:
        print("::error::trade graph refresh failed:",exc)
        return 1

if __name__=="__main__":
    sys.exit(main())
