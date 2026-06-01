"""
CDNProbe+ — Hybrid CDN Intelligence Platform
Flask backend entry point
"""

import os
from flask import Flask, request, jsonify, render_template, send_from_directory
from flask_cors import CORS
from probe.hybrid_engine import run_hybrid_probe

# If a React build exists, serve it from there; otherwise fall back to
# the Jinja template in /templates.  This means `flask run` works during
# development AND the production Docker image (which runs `npm run build`
# first) serves the optimised React bundle.
REACT_BUILD = os.path.join(os.path.dirname(__file__), "frontend", "build")
_has_react  = os.path.isdir(REACT_BUILD)

app = Flask(
    __name__,
    static_folder=REACT_BUILD if _has_react else "static",
    static_url_path="/" if _has_react else "/static",
)
CORS(app)


# ── Health check ──────────────────────────────────────────────────────────
@app.route("/health")
def health():
    return jsonify({"status": "ok", "service": "CDNProbe+", "ui": "react" if _has_react else "jinja"})


# ── Serve React SPA (or legacy Jinja template) ────────────────────────────
@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def index(path=""):
    # Let API routes through
    if path.startswith(("api/", "browser-metrics", "health")):
        from flask import abort
        abort(404)

    if _has_react:
        target = os.path.join(REACT_BUILD, path)
        if path and os.path.isfile(target):
            return send_from_directory(REACT_BUILD, path)
        return send_from_directory(REACT_BUILD, "index.html")

    return render_template("index.html")


# ── Existing: Hybrid CDN analyze (unchanged) ─────────────────────────────
@app.route("/api/analyze", methods=["POST"])
def analyze():
    data = request.get_json(force=True, silent=True) or {}
    url = (data.get("url") or "").strip()
    browser_metrics = data.get("browser_metrics") or {}

    if not url:
        return jsonify({"error": "URL is required"}), 400

    if not url.startswith(("http://", "https://")):
        url = "https://" + url

    try:
        result = run_hybrid_probe(url, browser_metrics)
        return jsonify(result)
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


# ── New: Browser RUM metrics collector ───────────────────────────────────
@app.route("/browser-metrics", methods=["POST"])
def browser_metrics():
    data = request.json or {}

    metrics = {
        "dns":      data.get("dns"),
        "ttfb":     data.get("ttfb"),
        "dom_load": data.get("dom_load"),
        "total":    data.get("total"),
    }

    print("Browser Metrics:", metrics)

    return jsonify({
        "status":  "success",
        "metrics": metrics,
    })


# ── Dynamic port for Fly.io / local ──────────────────────────────────────
if __name__ == "__main__":
    port = int(os.environ.get("PORT", 3000))
    app.run(host="0.0.0.0", port=port)
