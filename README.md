# CDNProbe+ — Browser-Driven CDN Intelligence Platform

Real-user browser latency + deep CDN diagnostics in one tool.  
Flask backend · React frontend · runs locally or on any server.

---

## Architecture

```
Browser (Navigation Timing API)
        │
        ▼ browser metrics (dns, ttfb, total…)
┌───────────────────┐
│   React Frontend  │  ← npm run build → frontend/build/
│   (Port 3000 dev) │
└────────┬──────────┘
         │ POST /api/analyze
         ▼
┌───────────────────┐
│   Flask Backend   │  ← gunicorn in production
│   app.py          │
└────────┬──────────┘
         │ socket probe (headers only)
         ▼
    CDN / Origin
```

**Primary rule:** Browser Navigation Timing is the only source of latency
(dns, tcp, tls, ttfb, download, total). Backend is used only for CDN
headers, cache analysis, ASN, edge POP, and routing consistency.  
curl fallback kicks in automatically when browser metrics are unavailable.

---

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | Serves React SPA (or Jinja fallback) |
| GET | `/health` | Health check — returns `{"status":"ok"}` |
| POST | `/api/analyze` | Full hybrid CDN probe |
| POST | `/browser-metrics` | RUM collector (Navigation Timing data) |

### POST `/api/analyze`
```json
{
  "url": "https://example.com",
  "browser_metrics": {
    "dns": 8.2,
    "tcp": 22.4,
    "tls": 38.1,
    "ttfb": 112.3,
    "download": 18.6,
    "total": 199.6
  }
}
```

### POST `/browser-metrics`
```json
{
  "dns": 8.2,
  "ttfb": 112.3,
  "dom_load": 450.0,
  "total": 199.6
}
```

---

## Local Development

### 1 — Install dependencies

```bash
# Python
pip install -r requirements.txt

# React
cd frontend && npm install && cd ..
```

### 2 — Run backend

```bash
python app.py
# or
make dev-backend
```

### 3 — Run React dev server (separate terminal)

```bash
cd frontend && npm start
# Proxies API calls to localhost:3000
# or
make dev-frontend
```

### 4 — Production build (React → static bundle served by Flask)

```bash
make build
# Then start server:
gunicorn app:app --bind 0.0.0.0:3000
```

When `frontend/build/` exists, Flask automatically serves the React
bundle. Otherwise it falls back to the Jinja template in `templates/`.

---

## Browser RUM Snippet

Add this to any HTML page to automatically send Navigation Timing metrics
to `/browser-metrics`:

```javascript
window.addEventListener("load", function () {
  setTimeout(function () {
    const nav = performance.getEntriesByType("navigation")[0];
    if (!nav) return;
    fetch("/browser-metrics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dns:      Math.round(nav.domainLookupEnd - nav.domainLookupStart),
        ttfb:     Math.round(nav.responseStart   - nav.requestStart),
        dom_load: Math.round(nav.domContentLoadedEventEnd - nav.startTime),
        total:    Math.round(nav.loadEventEnd    - nav.startTime),
      }),
    }).catch(() => {});
  }, 0);
});
```

---

## Global Latency (Regional Probe Nodes)

By default, regional latency is **simulated** — derived from a single
local probe plus realistic per-region network offsets:

| Region | Offset |
|--------|--------|
| India | +0 ms (local) |
| Singapore | +50 ms |
| UK | +120 ms |
| USA | +180 ms |

To enable **real** measurements, deploy a minimal HTTP responder at each
URL and fill in `PROBE_NODES` in `probe/diagnostics.py`:

```python
PROBE_NODES = {
    "india":     "https://your-india-server.com/ping",
    "singapore": "https://your-singapore-server.com/ping",
    "uk":        "https://your-uk-server.com/ping",
    "usa":       "https://your-usa-server.com/ping",
}
```

Nodes can optionally return `{"ttfb": <ms>}` JSON for precise measurement.

---

## Project Structure

```
cdnprobe/
├── app.py                   # Flask entry point
├── requirements.txt         # Python deps
├── Procfile                 # gunicorn command
├── Dockerfile               # Multi-stage: React build → Python
├── Makefile                 # Dev/build shortcuts
│
├── probe/                   # Backend CDN intelligence modules
│   ├── hybrid_engine.py     # Orchestrator
│   ├── backend_probe.py     # Socket-based HTTP probe
│   ├── cdn_detect.py        # CDN fingerprinting
│   ├── edge_cache.py        # Edge POP + cache analysis
│   ├── diagnostics.py       # ASN, routing, regional probes
│   └── scorer.py            # Performance scoring
│
├── frontend/                # React frontend
│   ├── package.json
│   ├── public/index.html
│   └── src/
│       ├── index.js
│       ├── App.js           # Full UI — all tabs, feature buttons
│       └── App.module.css   # Scoped CSS — mirrors existing dark theme
│
├── templates/               # Jinja fallback (used when no React build)
│   └── index.html
└── static/                  # Vanilla JS/CSS (Jinja mode)
    ├── script.js
    └── style.css
```

## ⚠️ Limitations
- Latency simulation is approximate unless real probe nodes are deployed.  
- Security hardening required before public deployment (authentication recommended).  
- Documentation for scoring methodology is evolving.  
- No packaged release yet — requires manual setup.

## 📌 Roadmap
- Add real probe nodes across multiple regions for accurate latency testing.  
- Build visual dashboards for latency & cache hit/miss ratios.  
- Provide sample CDN analysis reports (Cloudflare, Akamai, Fastly).  
- Integrate alerting & scoring thresholds for monitoring.  

