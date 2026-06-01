"""
probe/hybrid_engine.py
Browser-driven CDN Intelligence Platform.

TIMING PRIORITY:
  1. Browser Navigation Timing (real-user, most accurate)
  2. curl backend fallback (when browser metrics are null/unavailable)

CDN INTEL (headers only, never used for latency):
  - CDN detection, edge POP, cache analysis, ASN, routing.
"""

import json
import subprocess
import concurrent.futures

from probe.backend_probe import backend_probe
from probe.cdn_detect import detect_cdn
from probe.edge_cache import detect_edge_pop, analyze_cache
from probe.diagnostics import (
    asn_lookup,
    cold_warm_test,
    routing_consistency_test,
    multi_region_latency,
    estimate_edge_distance,
)
from probe.scorer import compute_score, detect_misconfigurations


# ── curl-based backend timing fallback ───────────────────────────────────

def get_curl_metrics(url: str) -> dict:
    """
    Measure network timing for *url* using curl's built-in -w variables.

    Returns all values in milliseconds.  Falls back to an empty dict on
    any error (missing curl binary, network failure, parse error) so the
    caller can always do a safe `.get(key)` without crashing.

    Source tag: 'backend_curl'
    """
    # curl writes timing floats in seconds; we convert to ms below.
    curl_format = json.dumps({
        "dns":  "%(time_namelookup)s",
        "tcp":  "%(time_connect)s",
        "tls":  "%(time_appconnect)s",
        "ttfb": "%(time_starttransfer)s",
        "total":"%(time_total)s",
    }) % {
        "time_namelookup":   "%{time_namelookup}",
        "time_connect":      "%{time_connect}",
        "time_appconnect":   "%{time_appconnect}",
        "time_starttransfer":"%{time_starttransfer}",
        "time_total":        "%{time_total}",
    }

    try:
        result = subprocess.run(
            ["curl", "-o", "/dev/null", "-s", "-w", curl_format,
             "--max-time", "10", "--connect-timeout", "5", url],
            capture_output=True,
            text=True,
            timeout=15,
        )
        raw = json.loads(result.stdout)

        def _ms(key: str) -> float:
            """Parse a curl seconds string and return rounded milliseconds."""
            return round(float(raw[key]) * 1000, 2)

        ttfb  = _ms("ttfb")
        total = _ms("total")

        return {
            "dns":      _ms("dns"),
            "tcp":      _ms("tcp"),
            "tls":      _ms("tls"),
            "ttfb":     ttfb,
            "download": round(max(0.0, total - ttfb), 2),
            "total":    total,
            "source":   "backend_curl",
        }

    except (FileNotFoundError, subprocess.TimeoutExpired,
            json.JSONDecodeError, KeyError, ValueError):
        return {}


# ── Browser timing validator ──────────────────────────────────────────────

def _build_browser_timings(browser_metrics: dict) -> dict:
    """
    Validate and normalise browser Navigation Timing metrics.
    Returns a clean timings dict tagged source='browser_real'.
    If browser data is missing/zero the field is None.
    """
    keys = ["dns", "tcp", "tls", "ttfb", "download", "total"]
    timings = {"source": "browser_real"}
    for k in keys:
        raw = browser_metrics.get(k)
        try:
            val = float(raw)
            timings[k] = round(val, 2) if val >= 0 else None
        except (TypeError, ValueError):
            timings[k] = None
    return timings


# ── Merge: browser first, curl fallback ──────────────────────────────────

def _merge_timings(browser: dict, curl: dict) -> dict:
    """
    Prefer browser metric when it is a positive number.
    Fall back to curl metric otherwise.
    Source is 'browser_real' when at least TTFB came from the browser,
    'backend_curl' when curl filled it, or 'hybrid' when mixed.
    """
    keys = ["dns", "tcp", "tls", "ttfb", "download", "total"]
    merged: dict = {}
    used_browser = 0
    used_curl    = 0

    for k in keys:
        b_val = browser.get(k)
        c_val = curl.get(k)

        if b_val is not None and b_val > 0:
            merged[k] = b_val
            used_browser += 1
        elif c_val is not None and c_val > 0:
            merged[k] = c_val
            used_curl += 1
        else:
            merged[k] = None

    if used_browser > 0 and used_curl == 0:
        source = "browser_real"
    elif used_curl > 0 and used_browser == 0:
        source = "backend_curl"
    else:
        source = "hybrid"

    merged["source"] = source
    return merged


def run_hybrid_probe(url: str, browser_metrics: dict) -> dict:
    """
    Full CDN intelligence pipeline.

    Latency priority:
      1. Browser Navigation Timing (real-user)
      2. curl backend fallback (when browser metrics are null/N/A)

    CDN intel → backend socket probe (headers only, never latency).
    """

    # ── Step 1: Backend probe for headers / IP / protocol ────────────
    be = backend_probe(url)
    headers     = be.get("headers", {})
    ip          = be.get("ip") or "Unknown"
    protocol    = be.get("protocol", "HTTP/1.1")
    status_code = be.get("status_code")

    # ── Step 2: Browser timings (primary) ────────────────────────────
    browser = _build_browser_timings(browser_metrics)

    # ── Step 3: curl fallback (only runs when browser data is sparse) ─
    browser_has_ttfb = (browser.get("ttfb") or 0) > 0
    curl_metrics = {} if browser_has_ttfb else get_curl_metrics(url)

    # ── Step 4: Merge — browser wins, curl fills gaps ─────────────────
    timings = _merge_timings(browser, curl_metrics)

    # ── Step 5: Parallel CDN intelligence (backend headers only) ─────
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        f_cdn       = pool.submit(detect_cdn, headers)
        f_edge      = pool.submit(detect_edge_pop, headers)
        f_cache     = pool.submit(analyze_cache, headers)
        f_asn       = pool.submit(asn_lookup, ip)
        f_cold_warm = pool.submit(cold_warm_test, url)

    cdn_info   = f_cdn.result()
    edge_info  = f_edge.result()
    cache_info = f_cache.result()
    asn_info   = f_asn.result()
    cold_warm  = f_cold_warm.result()

    # ── Step 6: Routing + regional + distance ────────────────────────
    routing_info  = routing_consistency_test(url, probes=8)
    regional_data = multi_region_latency(url)
    edge_distance = estimate_edge_distance(ip, edge_info.get("edge_city", "Unknown"))

    # ── Step 7: Score against merged timings ─────────────────────────
    score_timings = {k: v or 0 for k, v in timings.items() if k != "source"}
    perf        = compute_score(score_timings, cache_info, {"protocol": protocol})
    suggestions = detect_misconfigurations(score_timings, cache_info, headers, protocol)

    # ── Step 8: Assemble final response ──────────────────────────────
    return {
        "url":         url,
        "status_code": status_code,
        "protocol":    protocol,

        # Browser real-user timings — primary latency source
        "timings": timings,

        "cdn": cdn_info,

        "edge_information": {
            **edge_info,
            **edge_distance,
        },

        "cache_analysis": {
            **cache_info,
            **cold_warm,
        },

        "routing_analysis": routing_info,

        "asn_info": asn_info,

        "regional_latency": regional_data["regional_latency"],
        "regional_coords":  regional_data.get("regional_coords", {}),
        "regional_mode":    regional_data.get("regional_mode", "simulated"),
        "regional_note":    regional_data.get("note", ""),

        "suggestions": suggestions,

        "performance_score": perf["score"],
        "performance_grade": perf["grade"],
        "score_breakdown":   perf["breakdown"],

        "headers": headers,
        "error":   be.get("error"),
    }