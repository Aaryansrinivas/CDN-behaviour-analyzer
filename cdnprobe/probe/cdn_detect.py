"""
probe/cdn_detect.py
Detects CDN provider from response headers.
"""

CDN_SIGNATURES = {
    "Cloudflare": [
        ("server", "cloudflare"),
        ("cf-ray", None),
        ("cf-cache-status", None),
    ],
    "Akamai": [
        ("x-check-cacheable", None),
        ("x-akamai-request-id", None),
        ("server", "akamaighost"),
        ("x-akamai-transformed", None),
    ],
    "Fastly": [
        ("x-served-by", "cache-"),
        ("x-fastly-request-id", None),
        ("fastly-restarts", None),
    ],
    "Amazon CloudFront": [
        ("x-amz-cf-id", None),
        ("x-amz-cf-pop", None),
        ("via", "cloudfront"),
    ],
    "Vercel": [
        ("x-vercel-id", None),
        ("x-vercel-cache", None),
        ("server", "vercel"),
    ],
    "Netlify": [
        ("x-nf-request-id", None),
        ("server", "netlify"),
        ("x-netlify-cache", None),
    ],
    "Google CDN": [
        ("via", "google"),
        ("server", "gws"),
        ("x-goog-generation", None),
        ("x-google-cache", None),
    ],
    "Azure CDN": [
        ("x-msedge-ref", None),
        ("x-azure-ref", None),
        ("x-ec-custom-error", None),
    ],
    "BunnyCDN": [
        ("server", "bunnycdn"),
        ("bunny-cache-cookie", None),
        ("x-bunnycdn-cache", None),
    ],
}

CDN_ICONS = {
    "Cloudflare": "☁",
    "Akamai": "🔷",
    "Fastly": "⚡",
    "Amazon CloudFront": "☁",
    "Vercel": "▲",
    "Netlify": "◆",
    "Google CDN": "◉",
    "Azure CDN": "⬡",
    "BunnyCDN": "🐰",
}


def detect_cdn(headers: dict) -> dict:
    """
    Returns {"provider": str, "icon": str, "confidence": str}
    """
    h = {k.lower(): v.lower() for k, v in headers.items()}

    for provider, sigs in CDN_SIGNATURES.items():
        matches = 0
        for header_key, header_val in sigs:
            if header_key in h:
                if header_val is None or header_val in h[header_key]:
                    matches += 1
        if matches >= 1:
            confidence = "HIGH" if matches >= 2 else "MEDIUM"
            return {
                "provider": provider,
                "icon": CDN_ICONS.get(provider, "◈"),
                "confidence": confidence,
            }

    # via header fallback
    via = h.get("via", "")
    if via:
        return {"provider": f"Unknown CDN (via: {via})", "icon": "◈", "confidence": "LOW"}

    server = h.get("server", "")
    if server:
        return {"provider": f"Direct / {server}", "icon": "◈", "confidence": "LOW"}

    return {"provider": "Unknown / No CDN Detected", "icon": "◈", "confidence": "LOW"}
