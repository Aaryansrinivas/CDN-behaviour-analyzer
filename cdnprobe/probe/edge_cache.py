"""
probe/edge_cache.py
Edge POP detection and Cache analysis.
"""

import re

# POP code → city mapping (common codes)
POP_CITY_MAP = {
    # India
    "BOM": "Mumbai", "DEL": "Delhi", "BLR": "Bangalore", "MAA": "Chennai",
    "HYD": "Hyderabad", "CCU": "Kolkata",
    # USA
    "IAD": "Ashburn, VA", "LAX": "Los Angeles", "ORD": "Chicago",
    "SFO": "San Francisco", "SEA": "Seattle", "DFW": "Dallas",
    "MIA": "Miami", "JFK": "New York", "ATL": "Atlanta", "BOS": "Boston",
    "DEN": "Denver", "PDX": "Portland",
    # Europe
    "LHR": "London", "CDG": "Paris", "AMS": "Amsterdam", "FRA": "Frankfurt",
    "MXP": "Milan", "MAD": "Madrid", "ARN": "Stockholm", "OSL": "Oslo",
    "HEL": "Helsinki", "VIE": "Vienna", "ZRH": "Zurich", "DUB": "Dublin",
    "WAW": "Warsaw", "PRG": "Prague", "BUD": "Budapest",
    # Asia-Pacific
    "SIN": "Singapore", "NRT": "Tokyo", "HKG": "Hong Kong", "ICN": "Seoul",
    "SYD": "Sydney", "MEL": "Melbourne", "KUL": "Kuala Lumpur",
    "TPE": "Taipei", "BKK": "Bangkok", "CGK": "Jakarta",
    # Middle East / Africa
    "DXB": "Dubai", "JNB": "Johannesburg", "NBO": "Nairobi",
    # Latin America
    "GRU": "Sao Paulo", "BOG": "Bogota", "SCL": "Santiago",
    # Canada
    "YYZ": "Toronto", "YVR": "Vancouver",
}


def detect_edge_pop(headers: dict) -> dict:
    """Extract edge POP from known CDN headers."""
    h = {k.lower(): v for k, v in headers.items()}

    # Cloudflare: cf-ray: 8abc123-BOM
    cf_ray = h.get("cf-ray", "")
    if cf_ray:
        m = re.search(r"-([A-Z]{3,4})$", cf_ray)
        if m:
            code = m.group(1)
            return {
                "edge_pop": code,
                "edge_city": POP_CITY_MAP.get(code, code),
                "source": "cf-ray",
            }

    # CloudFront: x-amz-cf-pop
    amz_pop = h.get("x-amz-cf-pop", "")
    if amz_pop:
        code = amz_pop[:3].upper()
        return {
            "edge_pop": amz_pop,
            "edge_city": POP_CITY_MAP.get(code, amz_pop),
            "source": "x-amz-cf-pop",
        }

    # Fastly: x-served-by
    served_by = h.get("x-served-by", "")
    if served_by:
        parts = served_by.split(",")
        pop = parts[-1].strip() if parts else served_by
        return {"edge_pop": pop, "edge_city": "Unknown", "source": "x-served-by"}

    # Vercel
    vercel_id = h.get("x-vercel-id", "")
    if vercel_id:
        m = re.search(r"([a-z]{2,3})\d+-", vercel_id)
        if m:
            code = m.group(1).upper()
            return {
                "edge_pop": code,
                "edge_city": POP_CITY_MAP.get(code, code),
                "source": "x-vercel-id",
            }

    return {"edge_pop": "N/A", "edge_city": "Unknown", "source": "none"}


def analyze_cache(headers: dict) -> dict:
    """Parse cache-related headers and return cache analysis."""
    h = {k.lower(): v for k, v in headers.items()}

    cache_control = h.get("cache-control", "")
    age_header = h.get("age", "")
    cf_cache = h.get("cf-cache-status", "")
    x_cache = h.get("x-cache", "")

    # ── Status ───────────────────────────────────────────────────────
    cache_status = "UNKNOWN"
    if cf_cache:
        cache_status = cf_cache.upper()
    elif x_cache:
        if "hit" in x_cache.lower():
            cache_status = "HIT"
        elif "miss" in x_cache.lower():
            cache_status = "MISS"
        else:
            cache_status = x_cache.upper()

    # If no dedicated header, infer from cache-control
    if cache_status == "UNKNOWN":
        if "no-store" in cache_control or "no-cache" in cache_control:
            cache_status = "BYPASS"
        elif "max-age" in cache_control or "s-maxage" in cache_control:
            cache_status = "CACHEABLE"

    # ── Age ──────────────────────────────────────────────────────────
    try:
        cache_age = int(age_header)
    except (ValueError, TypeError):
        cache_age = 0

    # ── Max-age ──────────────────────────────────────────────────────
    max_age = 0
    m = re.search(r"s-maxage=(\d+)", cache_control)
    if not m:
        m = re.search(r"max-age=(\d+)", cache_control)
    if m:
        max_age = int(m.group(1))

    # ── Compression ──────────────────────────────────────────────────
    content_encoding = h.get("content-encoding", "")
    compression = content_encoding if content_encoding else "none"

    # ── Efficiency ───────────────────────────────────────────────────
    is_hit = "HIT" in cache_status
    efficiency = "GOOD" if is_hit else "POOR"

    return {
        "cache_status": cache_status,
        "cache_age": cache_age,
        "max_age": max_age,
        "compression": compression,
        "cache_control_raw": cache_control,
        "cache_efficiency": efficiency,
    }
