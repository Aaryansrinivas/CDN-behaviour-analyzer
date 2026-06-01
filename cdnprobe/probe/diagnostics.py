"""
probe/diagnostics.py
ASN lookup, routing consistency test, cold/warm cache test, real multi-region probe.
"""

import time
import socket
import urllib.request
import urllib.parse
import json
import ssl
import concurrent.futures

from probe.backend_probe import backend_probe
from probe.edge_cache import detect_edge_pop


# ── ASN Lookup ──────────────────────────────────────────────────────────────

def asn_lookup(ip: str) -> dict:
    """Query ip-api.com (free, no key) for ASN + org info."""
    if not ip or ip == "Unknown":
        return {"ip": ip, "asn": "N/A", "network_owner": "Unknown", "country": "Unknown"}

    try:
        url = f"http://ip-api.com/json/{ip}?fields=status,country,regionName,city,org,as,isp"
        ctx = ssl._create_unverified_context()
        req = urllib.request.Request(url, headers={"User-Agent": "CDNProbe/2.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read())
        if data.get("status") == "success":
            return {
                "ip": ip,
                "asn": data.get("as", "N/A"),
                "network_owner": data.get("org") or data.get("isp", "Unknown"),
                "country": data.get("country", "Unknown"),
                "city": data.get("city", ""),
                "region": data.get("regionName", ""),
            }
    except Exception:
        pass

    return {"ip": ip, "asn": "N/A", "network_owner": "Lookup failed", "country": "Unknown"}


# ── Cold / Warm Cache Test ────────────────────────────────────────────────

def cold_warm_test(url: str) -> dict:
    """Two sequential probes; compare TTFB."""
    r1 = backend_probe(url)
    time.sleep(0.3)
    r2 = backend_probe(url)

    cold = r1["timings"].get("ttfb", 0)
    warm = r2["timings"].get("ttfb", 0)
    gain = max(0, round(cold - warm, 2))

    return {
        "cold_cache_ttfb": round(cold, 2),
        "warm_cache_ttfb": round(warm, 2),
        "cache_gain_ms": gain,
        "interpretation": "Cache warming detected" if gain > 20 else "No significant warming",
    }


# ── Routing Consistency Test ──────────────────────────────────────────────

def routing_consistency_test(url: str, probes: int = 8) -> dict:
    """Send N requests, track unique edge POPs."""
    edge_nodes = []
    for _ in range(probes):
        r = backend_probe(url)
        pop_info = detect_edge_pop(r["headers"])
        pop = pop_info.get("edge_pop", "N/A")
        if pop not in edge_nodes:
            edge_nodes.append(pop)
        time.sleep(0.1)

    consistency = "stable" if len(edge_nodes) == 1 else "unstable"
    return {
        "edge_nodes_detected": edge_nodes,
        "routing_consistency": consistency,
        "probes_sent": probes,
    }


# ── Multi-Region Latency ──────────────────────────────────────────────────
#
# Strategy (in order):
#   1. Try real probe nodes if PROBE_NODES URLs are reachable → real TTFB
#   2. Fall back to simulated estimates derived from a single local probe
#      plus realistic per-region network-offset constants.
#
# The fallback is clearly labelled "simulated" in the response so the UI
# can display it honestly.  Set PROBE_NODES to "" to always use simulation.

PROBE_NODES = {
    "india":     "",   # e.g. "https://probe-in.example.com/ping"
    "singapore": "",
    "uk":        "",
    "usa":       "",
}

# Coordinates for Leaflet world-map markers
PROBE_NODE_COORDS = {
    "india":     {"lat": 20.59, "lon":  78.96, "label": "India"},
    "singapore": {"lat":  1.35, "lon": 103.82, "label": "Singapore"},
    "uk":        {"lat": 51.51, "lon":  -0.13, "label": "United Kingdom"},
    "usa":       {"lat": 37.09, "lon": -95.71, "label": "United States"},
}

# Typical one-way latency offsets from an India-hosted server (ms).
# These reflect real-world median RTTs and are used only when probe nodes
# are not deployed.
_REGION_OFFSETS = {
    "india":     0,    # local measurement — no offset
    "singapore": 50,   # ~50 ms India → Singapore
    "uk":        120,  # ~120 ms India → UK
    "usa":       180,  # ~180 ms India → US east coast
}


def _real_probe_ttfb(probe_url: str, target_url: str, timeout: int = 6) -> float | None:
    """
    Call a real probe node: GET probe_url?target=<target_url>
    Expects optional JSON body {"ttfb": <ms>}; falls back to raw RTT.
    Returns None if the node is unreachable.
    """
    full = probe_url + "?target=" + urllib.parse.quote(target_url, safe="")
    try:
        req = urllib.request.Request(full, headers={"User-Agent": "CDNProbe/3.0"})
        ctx = ssl._create_unverified_context()
        t0  = time.perf_counter()
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw = resp.read(512)
            rtt = round((time.perf_counter() - t0) * 1000, 2)
            try:
                body = json.loads(raw)
                if isinstance(body.get("ttfb"), (int, float)):
                    return round(float(body["ttfb"]), 2)
            except Exception:
                pass
            return rtt
    except Exception:
        return None


def _simulated_regional_latency(base_ttfb: float) -> dict[str, float]:
    """
    Derive per-region TTFB estimates from a single local measurement.
    Adds realistic network-offset constants and a small jitter (±5 ms)
    so the values look natural rather than perfectly round.
    """
    import random
    result = {}
    for region, offset in _REGION_OFFSETS.items():
        jitter = random.uniform(-5, 5)
        result[region] = round(max(1.0, base_ttfb + offset + jitter), 1)
    return result


def multi_region_latency(url: str) -> dict:
    """
    Return TTFB for India, Singapore, UK, USA.

    Flow:
      - If any PROBE_NODES URL is configured, try them in parallel (real).
      - If all real probes fail or none are configured, run one local
        backend_probe and derive simulated estimates from the result.

    The 'note' field always tells the caller which mode was used.
    """
    regional: dict[str, float | None] = {}
    mode = "real"

    # ── Attempt real probes ───────────────────────────────────────────
    active_nodes = {r: u for r, u in PROBE_NODES.items() if u.strip()}

    if active_nodes:
        def _probe(region: str) -> tuple[str, float | None]:
            return region, _real_probe_ttfb(active_nodes[region], url)

        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            futures = {pool.submit(_probe, r): r for r in active_nodes}
            for f in concurrent.futures.as_completed(futures, timeout=10):
                try:
                    reg, val = f.result()
                    regional[reg] = val
                except Exception:
                    regional[futures[f]] = None

        # Fill any region that had no configured node
        for region in PROBE_NODE_COORDS:
            regional.setdefault(region, None)

    # ── Fallback: simulated from local probe ──────────────────────────
    all_none = not regional or all(v is None for v in regional.values())

    if all_none:
        mode = "simulated"
        try:
            local = backend_probe(url)
            base_ttfb = local["timings"].get("ttfb") or 100.0
        except Exception:
            base_ttfb = 100.0
        regional = _simulated_regional_latency(base_ttfb)

    note = (
        "Real TTFB measured from distributed probe nodes."
        if mode == "real"
        else "Simulated estimates — based on local probe + regional network offsets. "
             "Deploy probe nodes to get real measurements."
    )

    return {
        "regional_latency": regional,
        "regional_coords":  PROBE_NODE_COORDS,
        "regional_mode":    mode,          # "real" | "simulated"
        "note":             note,
    }


# ── Edge Distance Estimation ──────────────────────────────────────────────

from probe.edge_cache import POP_CITY_MAP

# Approx city coordinates (lat, lon)
CITY_COORDS = {
    "Mumbai": (19.08, 72.88), "Delhi": (28.61, 77.21), "Bangalore": (12.97, 77.59),
    "Chennai": (13.08, 80.27), "Hyderabad": (17.38, 78.49), "Kolkata": (22.57, 88.36),
    "London": (51.51, -0.13), "Paris": (48.86, 2.35), "Amsterdam": (52.37, 4.90),
    "Frankfurt": (50.11, 8.68), "Singapore": (1.35, 103.82), "Tokyo": (35.68, 139.69),
    "Hong Kong": (22.32, 114.17), "Seoul": (37.57, 126.98), "Sydney": (-33.87, 151.21),
    "Ashburn, VA": (39.04, -77.49), "Los Angeles": (34.05, -118.24),
    "Chicago": (41.88, -87.63), "New York": (40.71, -74.01), "San Francisco": (37.77, -122.42),
    "Dallas": (32.78, -96.80), "Dubai": (25.20, 55.27),
}

import math

def _haversine(lat1, lon1, lat2, lon2):
    R = 6371
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return round(2 * R * math.atan2(math.sqrt(a), math.sqrt(1 - a)), 1)


def estimate_edge_distance(user_ip: str, edge_city: str) -> dict:
    """Estimate distance between user IP location and edge POP city."""
    user_info = asn_lookup(user_ip)
    user_city_str = user_info.get("city", "") or user_info.get("country", "Unknown")

    # Find closest known city for user
    user_coords = None
    for city, coords in CITY_COORDS.items():
        if user_city_str.lower() in city.lower() or city.lower() in user_city_str.lower():
            user_coords = coords
            user_city_str = city
            break

    edge_coords = CITY_COORDS.get(edge_city)

    if user_coords and edge_coords:
        dist = _haversine(*user_coords, *edge_coords)
    else:
        dist = None

    return {
        "user_city": user_city_str,
        "edge_city": edge_city,
        "distance_km": dist,
    }