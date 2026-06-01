"""
probe/scorer.py
Performance scoring (0-100) and misconfiguration detection.
"""


def compute_score(timings: dict, cache: dict, headers: dict) -> dict:
    """
    Score a CDN/URL response out of 100.
    Returns {"score": int, "grade": str, "breakdown": {...}}
    """
    score = 100
    breakdown = {}

    dns = timings.get("dns", 0)
    tcp = timings.get("tcp", 0)
    ttfb = timings.get("ttfb", 0)
    cache_status = cache.get("cache_status", "UNKNOWN")
    compression = cache.get("compression", "none")
    protocol = headers.get("protocol", "HTTP/1.1")

    if dns > 120:
        score -= 10
        breakdown["dns_penalty"] = -10
    if tcp > 200:
        score -= 10
        breakdown["tcp_penalty"] = -10
    if ttfb > 500:
        score -= 20
        breakdown["ttfb_penalty"] = -20
    elif ttfb > 300:
        score -= 10
        breakdown["ttfb_penalty"] = -10

    if "MISS" in cache_status or "BYPASS" in cache_status or "UNKNOWN" in cache_status:
        score -= 15
        breakdown["cache_miss_penalty"] = -15

    if compression == "none":
        score -= 10
        breakdown["no_compression_penalty"] = -10

    if "HTTP/1.1" in str(protocol):
        score -= 10
        breakdown["protocol_penalty"] = -10

    score = max(0, score)

    grade = (
        "A+" if score >= 95 else
        "A"  if score >= 90 else
        "B"  if score >= 75 else
        "C"  if score >= 60 else
        "D"  if score >= 45 else
        "F"
    )

    return {"score": score, "grade": grade, "breakdown": breakdown}


def detect_misconfigurations(timings: dict, cache: dict, headers_dict: dict, protocol: str) -> list:
    """Return a list of suggestion strings."""
    suggestions = []

    ttfb = timings.get("ttfb", 0)
    dns = timings.get("dns", 0)
    cache_status = cache.get("cache_status", "")
    compression = cache.get("compression", "none")

    if "MISS" in cache_status or "BYPASS" in cache_status:
        suggestions.append("Cache MISS detected — enable CDN caching for static/dynamic assets to reduce origin load.")

    if ttfb > 500:
        suggestions.append(f"High TTFB ({ttfb:.0f}ms) — optimize origin server response time; consider edge-side rendering or caching.")

    if ttfb > 300:
        suggestions.append(f"TTFB ({ttfb:.0f}ms) is above 300ms — review origin processing time and database query performance.")

    if dns > 200:
        suggestions.append(f"Slow DNS ({dns:.0f}ms) — consider using a faster DNS provider or DNS prefetching.")

    if compression == "none":
        suggestions.append("No compression detected — enable Brotli or gzip compression to reduce transfer size by 60–80%.")

    if "HTTP/1.1" in str(protocol):
        suggestions.append("Protocol is HTTP/1.1 — upgrade to HTTP/2 or HTTP/3 for multiplexing and reduced connection overhead.")

    h = {k.lower(): v for k, v in headers_dict.items()}
    if not h.get("cache-control"):
        suggestions.append("Missing Cache-Control header — define explicit caching policies for CDN and browser caching.")

    if not h.get("vary"):
        suggestions.append("Missing Vary header — add Vary: Accept-Encoding to ensure correct compressed variants are cached.")

    if not suggestions:
        suggestions.append("No critical misconfigurations detected. Configuration looks healthy.")

    return suggestions
