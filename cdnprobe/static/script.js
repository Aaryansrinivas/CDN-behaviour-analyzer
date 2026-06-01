/* ════════════════════════════════════════════════════════════════
   CDNProbe+ — Browser-Driven CDN Intelligence Platform
   script.js  v3.1

   PRIMARY RULE: Browser Navigation Timing is the ONLY source of
   latency data (dns, tcp, tls, ttfb, download, total).
   Backend is used only for CDN internals (headers, cache, ASN…).
   ════════════════════════════════════════════════════════════════ */

"use strict";

// ── DOM refs ──────────────────────────────────────────────────────────────
const urlInput       = document.getElementById("urlInput");
const analyzeBtn     = document.getElementById("analyzeBtn");
const resetBtn       = document.getElementById("resetBtn");
const scanPanel      = document.getElementById("scanPanel");
const scanLog        = document.getElementById("scanLog");
const scanPct        = document.getElementById("scanPct");
const progressBar    = document.getElementById("progressBar");
const resultsEl      = document.getElementById("results");
const idleState      = document.getElementById("idleState");
const errorState     = document.getElementById("errorState");
const errorMsg       = document.getElementById("errorMsg");
const lastAnalyzed   = document.getElementById("lastAnalyzed");
const featureButtons = document.getElementById("featureButtons");

// ── State ─────────────────────────────────────────────────────────────────
let currentData = null;
let leafletMap  = null;
let mapMarkers  = [];

// ── Helpers ───────────────────────────────────────────────────────────────
const sleep   = ms => new Promise(r => setTimeout(r, ms));
const roundMs = v  => (v == null ? "N/A" : String(Math.round(v * 10) / 10));

function logLine(msg, type = "") {
  const now = new Date();
  const ts  = `${String(now.getMinutes()).padStart(2,"0")}:${String(now.getSeconds()).padStart(2,"0")}.${String(now.getMilliseconds()).padStart(3,"0")}`;
  const div = document.createElement("div");
  div.className = "log-line";
  div.innerHTML = `<span class="log-time">${ts}</span><span class="${type}">${msg}</span>`;
  scanLog.appendChild(div);
  scanLog.scrollTop = scanLog.scrollHeight;
}

function setProgress(pct) {
  progressBar.style.width = pct + "%";
  scanPct.textContent     = pct + "%";
}

// ── Browser Navigation Timing ─────────────────────────────────────────────
// PRIMARY and ONLY latency source. Backend timings are NEVER used.
function collectNavTiming() {
  try {
    const nav = performance.getEntriesByType("navigation")[0];
    if (!nav) return null;
    const dns  = Math.max(0, nav.domainLookupEnd  - nav.domainLookupStart);
    const tcp  = Math.max(0, nav.connectEnd        - nav.connectStart);
    const tls  = nav.secureConnectionStart > 0
                 ? Math.max(0, nav.connectEnd - nav.secureConnectionStart) : 0;
    const ttfb     = Math.max(0, nav.responseStart - nav.requestStart);
    const download = Math.max(0, nav.responseEnd   - nav.responseStart);
    const total    = Math.max(0, nav.responseEnd   - nav.startTime);
    const r        = v => Math.round(v * 100) / 100;
    return { dns: r(dns), tcp: r(tcp), tls: r(tls), ttfb: r(ttfb), download: r(download), total: r(total) };
  } catch (_) { return null; }
}

// ── Measure target URL via Resource Timing ────────────────────────────────
async function measureUrl(url) {
  return new Promise(resolve => {
    const tid = setTimeout(() => resolve(collectNavTiming()), 7000);
    const t0  = performance.now();

    fetch(url, { method: "HEAD", mode: "no-cors", cache: "no-store", credentials: "omit" })
      .then(() => {
        clearTimeout(tid);
        const total = Math.round((performance.now() - t0) * 100) / 100;

        // Try Resource Timing entry for granular breakdown
        const entries = performance.getEntriesByName(url, "resource");
        if (entries.length > 0) {
          const e    = entries[entries.length - 1];
          const r    = v => Math.round(Math.max(0, v) * 100) / 100;
          const dns  = r(e.domainLookupEnd   - e.domainLookupStart);
          const tcp  = r(e.connectEnd         - e.connectStart);
          const tls  = e.secureConnectionStart > 0 ? r(e.connectEnd - e.secureConnectionStart) : 0;
          const ttfb = r(e.responseStart - e.requestStart);
          const dl   = r(e.responseEnd   - e.responseStart);
          const tot  = r(e.responseEnd   - e.startTime);
          resolve({ dns, tcp, tls, ttfb, download: dl, total: tot });
        } else {
          // Cross-origin opaque: only total RTT; rest null (not guessed)
          resolve({ dns: null, tcp: null, tls: null, ttfb: null, download: null, total });
        }
      })
      .catch(() => { clearTimeout(tid); resolve(collectNavTiming()); });
  });
}

// ── Main analyze flow ─────────────────────────────────────────────────────
async function runAnalysis() {
  const rawUrl = urlInput.value.trim();
  if (!rawUrl) { urlInput.focus(); return; }
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : "https://" + rawUrl;

  // Reset UI
  [resultsEl, errorState, featureButtons].forEach(el => el.classList.add("hidden"));
  idleState.classList.add("hidden");
  scanPanel.classList.remove("hidden");
  scanLog.innerHTML   = "";
  analyzeBtn.disabled = true;
  resetBtn.classList.add("hidden");
  setProgress(0);

  logLine("Initialising browser-driven CDN probe...");
  setProgress(5);

  // ── Step 1: Collect browser timing FIRST ─────────────────────────
  logLine("Measuring target via browser Resource Timing API...");
  setProgress(12);
  const browserMetrics = await measureUrl(url);

  if (browserMetrics) {
    const ttfb = browserMetrics.ttfb;
    const tot  = browserMetrics.total;
    if (ttfb != null || tot != null) {
      logLine(`Browser timing OK — TTFB: ${ttfb ?? "N/A"} ms  Total: ${tot ?? "N/A"} ms`, "log-ok");
    } else {
      logLine("Cross-origin opaque response — granular timing unavailable.", "log-warn");
    }
  } else {
    logLine("Browser timing unavailable — latency fields will show N/A.", "log-warn");
  }
  setProgress(22);

  // ── Step 2: Progress animation while backend runs ─────────────────
  const steps = [
    [30, "Backend socket probe: fetching CDN headers..."],
    [38, "Fingerprinting CDN provider from response headers..."],
    [46, "Parsing cache headers (CF-Cache-Status / X-Cache / Age)..."],
    [54, "Extracting edge POP (cf-ray / x-amz-cf-pop / x-served-by)..."],
    [62, "Routing consistency test: 8 probes dispatched..."],
    [70, "ASN/IP lookup via ip-api.com..."],
    [78, "Querying regional probe nodes (IN / SG / UK / US)..."],
    [86, "Cold/warm cache TTFB delta analysis..."],
    [93, "Computing performance score from browser metrics..."],
    [97, "Assembling intelligence report..."],
  ];
  let si = 0;
  const stepTimer = setInterval(() => {
    if (si < steps.length) {
      const [pct, msg] = steps[si++];
      setProgress(pct);
      logLine(msg);
    }
  }, 900);

  // ── Step 3: Call backend ──────────────────────────────────────────
  try {
    const res = await fetch("/api/analyze", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ url, browser_metrics: browserMetrics || {} }),
    });

    clearInterval(stepTimer);

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "HTTP " + res.status }));
      throw new Error(err.error || "Server error");
    }

    const data = await res.json();
    if (data.error && !data.cdn) throw new Error(data.error);

    setProgress(100);
    logLine("Probe complete.", "log-ok");
    await sleep(280);

    currentData = data;
    renderAll(data);
    scanPanel.classList.add("hidden");
    resultsEl.classList.remove("hidden");
    featureButtons.classList.remove("hidden");
    resetBtn.classList.remove("hidden");
    lastAnalyzed.textContent = "Last: " + new Date().toLocaleTimeString();

  } catch (err) {
    clearInterval(stepTimer);
    logLine("Probe failed: " + err.message, "log-err");
    setProgress(100);
    await sleep(280);
    scanPanel.classList.add("hidden");
    errorState.classList.remove("hidden");
    errorMsg.textContent = err.message;
    resetBtn.classList.remove("hidden");
  }

  analyzeBtn.disabled = false;
}

// ── Render pipeline ───────────────────────────────────────────────────────
function renderAll(d) {
  renderBanner(d);
  renderOverview(d);
  renderTiming(d);
  renderCache(d);
  renderRouting(d);
  renderHeaders(d);
  renderGlobal(d);
  renderScore(d);
  switchTab("overview");
}

// ── Banner ────────────────────────────────────────────────────────────────
function renderBanner(d) {
  const cdn = d.cdn || {};
  document.getElementById("cdnIcon").textContent = cdn.icon || "◈";
  document.getElementById("cdnName").textContent = cdn.provider || "Unknown";
  document.getElementById("cdnSub").textContent  =
    `${d.protocol || "—"} · ${d.status_code || "—"} · Confidence: ${cdn.confidence || "N/A"}`;

  const cs    = (d.cache_analysis?.cache_status || "").toUpperCase();
  const badge = document.getElementById("cacheStatusBadge");
  badge.textContent = cs || "CACHE";
  badge.className   = "status-badge " + cacheBadgeClass(cs);

  const flags = document.getElementById("cdnFlags");
  flags.innerHTML = "";
  const t = d.timings || {};
  if (t.total != null)             flags.appendChild(mkFlag(roundMs(t.total) + " ms"));
  if (d.asn_info?.country)         flags.appendChild(mkFlag(d.asn_info.country));
  if (d.cache_analysis?.compression && d.cache_analysis.compression !== "none")
    flags.appendChild(mkFlag(d.cache_analysis.compression.toUpperCase()));

  const score = d.performance_score ?? 0;
  const grade = d.performance_grade || "F";
  document.getElementById("scoreVal").textContent   = score;
  document.getElementById("scoreGrade").textContent = grade;
  document.getElementById("scoreRing").className    = "score-ring grade-" + grade[0].toLowerCase();
}

function cacheBadgeClass(s) {
  if (s.includes("HIT"))    return "badge-hit";
  if (s.includes("MISS"))   return "badge-miss";
  if (s.includes("BYPASS")) return "badge-bypass";
  return "badge-info";
}

function mkFlag(text) {
  const s = document.createElement("span");
  s.className   = "flag-tag";
  s.textContent = text;
  return s;
}

// ── Overview ──────────────────────────────────────────────────────────────
function renderOverview(d) {
  const grid = document.getElementById("overviewGrid");
  grid.innerHTML = "";

  const t   = d.timings           || {};
  const cdn = d.cdn               || {};
  const ei  = d.edge_information  || {};
  const asn = d.asn_info          || {};
  const ca  = d.cache_analysis    || {};
  const src = t.source === "browser_real" ? "browser" : (t.source || "browser");

  const cards = [
    { label:"TOTAL TIME",   value: roundMs(t.total),    unit:"ms", color: tColor(t.total,  [200,500,1500]), src },
    { label:"TTFB",         value: roundMs(t.ttfb),     unit:"ms", color: tColor(t.ttfb,   [100,300,800]),  src },
    { label:"DNS",          value: roundMs(t.dns),      unit:"ms", color: tColor(t.dns,    [50,150,400]),   src },
    { label:"TCP",          value: roundMs(t.tcp),      unit:"ms", color: tColor(t.tcp,    [80,200,600]),   src },
    { label:"TLS",          value: roundMs(t.tls),      unit:"ms", color: tColor(t.tls,    [80,200,500]),   src },
    { label:"DOWNLOAD",     value: roundMs(t.download), unit:"ms", color:"",                                src },
    { label:"CDN PROVIDER", value: cdn.provider  || "Unknown",     unit:"", color:"accent" },
    { label:"EDGE POP",     value: ei.edge_pop   || "N/A",         unit:"", color:"accent" },
    { label:"EDGE CITY",    value: ei.edge_city  || "Unknown",     unit:"", color:"" },
    { label:"DISTANCE",     value: ei.distance_km != null ? ei.distance_km + " km" : "N/A", unit:"", color:"", note:"geo estimate" },
    { label:"IP ADDRESS",   value: asn.ip        || "Unknown",     unit:"", color:"" },
    { label:"NETWORK",      value: asn.network_owner || "Unknown", unit:"", color:"" },
    { label:"ASN",          value: asn.asn        || "N/A",        unit:"", color:"" },
    { label:"CACHE STATUS", value: ca.cache_status || "N/A",       unit:"", color: cacheColor(ca.cache_status) },
    { label:"PERF SCORE",   value: d.performance_score ?? "N/A",   unit:"/ 100", color: gradeColor(d.performance_grade), hi:true },
    { label:"GRADE",        value: d.performance_grade || "N/A",   unit:"", color: gradeColor(d.performance_grade) },
  ];

  for (const c of cards) grid.appendChild(mkMetricCard(c));
}

function mkMetricCard({ label, value, unit, color, src, hi, note }) {
  const el = document.createElement("div");
  el.className = "metric-card" + (hi ? " highlight" : "");
  el.innerHTML = `
    <div class="mc-label">${label}</div>
    <div class="mc-value ${color || ""}">${value}</div>
    ${unit ? `<div class="mc-unit">${unit}</div>` : ""}
    ${src  ? `<div class="mc-source"><span class="src-browser">◆ ${src}</span></div>` : ""}
    ${note ? `<div class="mc-source" style="color:var(--text-muted);font-size:8px">${note}</div>` : ""}`;
  return el;
}

function tColor(v, [good, warn, bad]) {
  if (v == null) return "";
  if (v <= good) return "green";
  if (v <= warn) return "accent";
  if (v <= bad)  return "yellow";
  return "red";
}
function cacheColor(s) {
  if (!s) return "";
  if (s.includes("HIT"))    return "green";
  if (s.includes("MISS"))   return "red";
  if (s.includes("BYPASS")) return "yellow";
  return "accent";
}
function gradeColor(g) {
  if (!g) return "";
  if (g.startsWith("A")) return "green";
  if (g.startsWith("B")) return "accent";
  if (g.startsWith("C")) return "yellow";
  return "red";
}

// ── Timing Waterfall ─────────────────────────────────────────────────────
function renderTiming(d) {
  const wf     = document.getElementById("waterfall");
  const totEl  = document.getElementById("waterfallTotal");
  const legEl  = document.getElementById("timingLegend");
  wf.innerHTML = "";

  const t      = d.timings || {};
  const maxVal = Math.max(t.total || 0, 1);

  const phases = [
    { key:"dns",      label:"DNS Lookup",    cls:"wf-dns"      },
    { key:"tcp",      label:"TCP Connect",   cls:"wf-tcp"      },
    { key:"tls",      label:"TLS Handshake", cls:"wf-tls"      },
    { key:"ttfb",     label:"TTFB",          cls:"wf-ttfb"     },
    { key:"download", label:"Download",      cls:"wf-download" },
  ];

  for (const p of phases) {
    const val = t[p.key];
    const pct = val != null ? Math.min(100, (val / maxVal) * 100) : 0;
    const row = document.createElement("div");
    row.className = "waterfall-row";
    row.innerHTML = `
      <div class="wf-label">
        <span>${p.label}</span>
        <span>${val != null ? roundMs(val) + " ms" : "N/A"}</span>
      </div>
      <div class="wf-track">
        <div class="wf-bar ${p.cls}" style="width:${pct}%">
          ${pct > 15 && val != null ? roundMs(val) + "ms" : ""}
        </div>
      </div>`;
    wf.appendChild(row);
  }

  totEl.innerHTML = `
    Total: <strong>${t.total != null ? roundMs(t.total) + " ms" : "N/A"}</strong>
    &nbsp;·&nbsp; Protocol: <strong>${d.protocol || "N/A"}</strong>
    &nbsp;·&nbsp; Status: <strong>${d.status_code || "N/A"}</strong>`;

  legEl.innerHTML = `
    <div class="legend-item"><span class="legend-dot browser"></span> Source: Browser Navigation / Resource Timing API</div>
    <div class="legend-item" style="font-size:9px;color:var(--text-muted)">Cross-origin sites may restrict granular breakdown to total RTT only.</div>`;
}

// ── Cache Tab ─────────────────────────────────────────────────────────────
function renderCache(d) {
  const ca     = d.cache_analysis || {};
  const cs     = ca.cache_status  || "UNKNOWN";
  const csClass = cs.includes("HIT") ? "hit" : cs.includes("MISS") ? "miss"
                : cs.includes("BYPASS") ? "bypass" : "other";

  document.getElementById("cacheTopCard").innerHTML = `
    <div class="cache-status-big ${csClass}">${cs}</div>
    <div class="cache-meta-block">
      <div class="panel-label" style="margin-bottom:8px">CACHE ANALYSIS</div>
      <div class="cache-meta-row">
        <div class="cache-meta-item"><div class="cmi-label">CACHE AGE</div><div class="cmi-value">${ca.cache_age ?? "N/A"}<span style="font-size:11px;color:var(--text-muted)"> s</span></div></div>
        <div class="cache-meta-item"><div class="cmi-label">MAX AGE</div><div class="cmi-value">${ca.max_age ?? "N/A"}<span style="font-size:11px;color:var(--text-muted)"> s</span></div></div>
        <div class="cache-meta-item"><div class="cmi-label">EFFICIENCY</div><div class="cmi-value" style="color:${ca.cache_efficiency === "GOOD" ? "var(--green)" : "var(--red)"}">${ca.cache_efficiency || "N/A"}</div></div>
        <div class="cache-meta-item"><div class="cmi-label">COMPRESSION</div><div class="cmi-value">${ca.compression || "none"}</div></div>
      </div>
    </div>`;

  const grid = document.getElementById("cacheGrid");
  grid.innerHTML = "";
  [
    ["CACHE-CONTROL", ca.cache_control_raw || "Not set"],
    ["PROTOCOL",      d.protocol          || "N/A"],
    ["STATUS CODE",   d.status_code       || "N/A"],
    ["IP ADDRESS",    d.asn_info?.ip      || "N/A"],
    ["NETWORK",       d.asn_info?.network_owner || "N/A"],
    ["COUNTRY",       d.asn_info?.country || "N/A"],
  ].forEach(([k, v]) => {
    const c = document.createElement("div");
    c.className = "kv-card";
    c.innerHTML = `<div class="kv-k">${k}</div><div class="kv-v">${v}</div>`;
    grid.appendChild(c);
  });

  document.getElementById("coldWarmCard").innerHTML = `
    <div class="panel-label">COLD vs WARM CACHE TEST (backend-measured)</div>
    <div class="cold-warm-grid">
      <div class="cwg-item"><div class="cwg-label">COLD TTFB</div><div class="cwg-val cold">${ca.cold_cache_ttfb ?? "N/A"}</div><div class="cwg-unit">ms</div></div>
      <div class="cwg-item"><div class="cwg-label">WARM TTFB</div><div class="cwg-val warm">${ca.warm_cache_ttfb ?? "N/A"}</div><div class="cwg-unit">ms</div></div>
      <div class="cwg-item"><div class="cwg-label">CACHE GAIN</div><div class="cwg-val gain">${ca.cache_gain_ms ?? "0"}</div><div class="cwg-unit">ms saved</div></div>
    </div>
    <div style="margin-top:10px;font-size:10px;color:var(--text-muted)">${ca.interpretation || ""}</div>`;
}

// ── Routing Tab ───────────────────────────────────────────────────────────
function renderRouting(d) {
  const ra  = d.routing_analysis  || {};
  const ei  = d.edge_information  || {};
  const asn = d.asn_info          || {};
  const nodes = ra.edge_nodes_detected || [];

  document.getElementById("routingCard").innerHTML = `
    <div class="panel-label" style="margin-bottom:12px">ROUTING CONSISTENCY</div>
    <div class="routing-status-row">
      <div class="routing-badge ${ra.routing_consistency || "unknown"}">${(ra.routing_consistency || "UNKNOWN").toUpperCase()}</div>
      <div style="font-size:11px;color:var(--text-muted)">${ra.probes_sent || 8} probes sent</div>
    </div>
    <div class="panel-label" style="margin-top:12px;margin-bottom:8px">EDGE NODES DETECTED</div>
    <div class="pop-list">${nodes.map(p => `<span class="pop-tag">${p}</span>`).join("") || '<span style="color:var(--text-muted);font-size:11px">No POP data</span>'}</div>`;

  document.getElementById("edgeCard").innerHTML = `
    <div class="panel-label" style="margin-bottom:12px">EDGE INFORMATION</div>
    <div class="edge-grid">
      <div class="edge-item"><div class="ei-label">POP CODE</div><div class="ei-val accent">${ei.edge_pop || "N/A"}</div></div>
      <div class="edge-item"><div class="ei-label">EDGE CITY</div><div class="ei-val">${ei.edge_city || "Unknown"}</div></div>
      <div class="edge-item"><div class="ei-label">TARGET LOCATION</div><div class="ei-val">${ei.user_city || "Unknown"}</div></div>
      <div class="edge-item"><div class="ei-label">DISTANCE <span style="font-size:8px;color:var(--text-muted)">(geo est.)</span></div><div class="ei-val">${ei.distance_km != null ? ei.distance_km + " km" : "N/A"}</div></div>
      <div class="edge-item"><div class="ei-label">SOURCE HEADER</div><div class="ei-val">${ei.source || "N/A"}</div></div>
    </div>`;

  document.getElementById("asnCard").innerHTML = `
    <div class="panel-label" style="margin-bottom:12px">NETWORK / ASN INFORMATION</div>
    <div class="edge-grid">
      <div class="edge-item"><div class="ei-label">IP ADDRESS</div><div class="ei-val">${asn.ip || "N/A"}</div></div>
      <div class="edge-item"><div class="ei-label">ASN</div><div class="ei-val accent">${asn.asn || "N/A"}</div></div>
      <div class="edge-item"><div class="ei-label">NETWORK OWNER</div><div class="ei-val">${asn.network_owner || "Unknown"}</div></div>
      <div class="edge-item"><div class="ei-label">COUNTRY</div><div class="ei-val">${asn.country || "Unknown"}</div></div>
      <div class="edge-item"><div class="ei-label">REGION</div><div class="ei-val">${asn.region || "—"}</div></div>
    </div>`;
}

// ── Headers Tab ───────────────────────────────────────────────────────────
function renderHeaders(d) {
  const list    = document.getElementById("headersList");
  const headers = d.headers || {};
  const imp     = new Set(["cf-ray","server","cache-control","content-encoding",
                           "content-type","x-cache","cf-cache-status","age",
                           "vary","via","x-amz-cf-pop","x-vercel-id","x-served-by"]);
  if (!Object.keys(headers).length) {
    list.innerHTML = '<div style="color:var(--text-muted);font-size:11px">No headers captured.</div>';
    return;
  }
  list.innerHTML = Object.entries(headers).map(([k, v]) =>
    `<div class="header-row"><span class="hk">${k}</span><span class="hv ${imp.has(k.toLowerCase()) ? "important" : ""}">${v}</span></div>`
  ).join("");
}

// ── Global Tab — Leaflet World Map ────────────────────────────────────────
function renderGlobal(d) {
  const rl     = d.regional_latency;
  const coords = d.regional_coords || {};
  const note   = d.regional_note   || "";

  const globalRegions = document.getElementById("globalRegions");
  const globalStats   = document.getElementById("globalStats");

  const noData = !rl || rl === "not_available";

  if (noData) {
    globalRegions.innerHTML = `
      <div class="panel-label" style="margin-bottom:12px">GLOBAL LATENCY — WORLD MAP</div>
      <div style="background:var(--surface-hi);border:1px dashed var(--border-hi);border-radius:var(--radius);padding:28px;text-align:center;color:var(--text-muted)">
        <div style="font-size:28px;margin-bottom:12px;opacity:0.5">◎</div>
        <div style="font-size:12px;font-weight:700;color:var(--text-dim);margin-bottom:8px">Probe nodes not deployed</div>
        <div style="font-size:11px;line-height:1.8">
          Deploy lightweight responders at the configured URLs<br>
          (India · Singapore · UK · USA) to enable real regional latency.<br>
          <span style="color:var(--accent)">No simulated values are shown.</span>
        </div>
      </div>
      <div style="margin-top:10px;font-size:10px;color:var(--text-muted)">${note}</div>`;
    globalStats.innerHTML = "";
    return;
  }

  // Map container
  globalRegions.innerHTML = `
    <div class="panel-label" style="margin-bottom:12px">GLOBAL LATENCY — WORLD MAP</div>
    <div id="worldMap" style="height:340px;border-radius:var(--radius);overflow:hidden;border:1px solid var(--border)"></div>
    <div style="display:flex;gap:16px;margin-top:10px;flex-wrap:wrap">
      <div style="display:flex;align-items:center;gap:6px;font-size:10px;color:var(--text-muted)"><span style="width:10px;height:10px;border-radius:50%;background:#00ff88;display:inline-block"></span> &lt;80ms (fast)</div>
      <div style="display:flex;align-items:center;gap:6px;font-size:10px;color:var(--text-muted)"><span style="width:10px;height:10px;border-radius:50%;background:#ffc300;display:inline-block"></span> 80–150ms (medium)</div>
      <div style="display:flex;align-items:center;gap:6px;font-size:10px;color:var(--text-muted)"><span style="width:10px;height:10px;border-radius:50%;background:#ff4444;display:inline-block"></span> &gt;150ms (slow)</div>
    </div>
    <div style="margin-top:8px;font-size:10px;color:var(--text-muted)">${note}</div>`;

  setTimeout(() => initLeafletMap(rl, coords), 60);

  // Stats cards + bars
  const entries = Object.entries(rl).filter(([, v]) => v != null);
  const maxVal  = Math.max(...entries.map(([, v]) => v), 1);

  globalStats.innerHTML = `
    <div class="panel-label" style="margin-bottom:12px">REGIONAL METRICS</div>
    <div class="metrics-grid" style="margin-bottom:20px">
      ${entries.map(([r, v]) => `
        <div class="metric-card">
          <div class="mc-label">${r.toUpperCase()}</div>
          <div class="mc-value ${latColor(v)}">${v}</div>
          <div class="mc-unit">ms TTFB</div>
        </div>`).join("")}
    </div>
    <div class="panel-label" style="margin-bottom:10px">LATENCY COMPARISON</div>
    <div class="region-bar-wrap">
      ${entries.map(([r, v]) => `
        <div class="region-bar-row">
          <div class="rb-label">${r.toUpperCase()}</div>
          <div class="rb-track"><div class="rb-fill" style="width:${Math.round(v / maxVal * 100)}%"></div></div>
          <div class="rb-val">${v} ms</div>
        </div>`).join("")}
    </div>`;
}

function latColor(v) {
  if (v == null) return "";
  if (v < 80)    return "green";
  if (v <= 150)  return "yellow";
  return "red";
}

function initLeafletMap(rl, coords) {
  if (typeof L === "undefined") return;
  const mapEl = document.getElementById("worldMap");
  if (!mapEl) return;

  if (leafletMap) { leafletMap.remove(); leafletMap = null; mapMarkers = []; }

  leafletMap = L.map("worldMap", { center: [25, 10], zoom: 2, zoomControl: true });

  L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
    attribution: '&copy; <a href="https://carto.com/">CARTO</a>',
    subdomains: "abcd", maxZoom: 19,
  }).addTo(leafletMap);

  const defaultCoords = {
    india:     { lat: 20.59, lon:  78.96, label: "India"          },
    singapore: { lat:  1.35, lon: 103.82, label: "Singapore"      },
    uk:        { lat: 51.51, lon:  -0.13, label: "United Kingdom" },
    usa:       { lat: 37.09, lon: -95.71, label: "United States"  },
  };

  for (const [region, val] of Object.entries(rl)) {
    const info   = coords[region] || defaultCoords[region];
    if (!info) continue;
    const color  = val < 80 ? "#00ff88" : val <= 150 ? "#ffc300" : "#ff4444";
    const radius = val != null ? Math.max(8, Math.min(22, val / 8)) : 10;

    const m = L.circleMarker([info.lat, info.lon], {
      radius, fillColor: color, color, weight: 2, opacity: 0.9, fillOpacity: 0.45,
    }).addTo(leafletMap);

    m.bindTooltip(
      `<b style="font-family:monospace">${info.label || region}</b><br>${val != null ? val + " ms" : "N/A"}`,
      { permanent: true, direction: "top", className: "cdn-map-tooltip" }
    ).openTooltip();

    mapMarkers.push(m);
  }
}

// ── Score Tab ─────────────────────────────────────────────────────────────
function renderScore(d) {
  const score     = d.performance_score ?? 0;
  const grade     = d.performance_grade || "F";
  const breakdown = d.score_breakdown   || {};
  const sug       = d.suggestions       || [];
  const gc        = gradeColor(grade);

  const checks = [
    { label:"DNS Timing",   penalty: breakdown.dns_penalty            },
    { label:"TCP Connect",  penalty: breakdown.tcp_penalty            },
    { label:"TTFB",         penalty: breakdown.ttfb_penalty           },
    { label:"Cache Status", penalty: breakdown.cache_miss_penalty     },
    { label:"Compression",  penalty: breakdown.no_compression_penalty },
    { label:"Protocol",     penalty: breakdown.protocol_penalty       },
  ];

  document.getElementById("scoreCard").innerHTML = `
    <div class="score-big-display">
      <div class="score-number ${gc}">${score}</div>
      <div class="score-details">
        <div class="panel-label" style="margin-bottom:4px">PERFORMANCE SCORE</div>
        <div class="score-grade-big ${gc}">Grade ${grade}</div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:4px">out of 100 · scored on browser timings</div>
      </div>
    </div>
    <div class="panel-label" style="margin-bottom:8px">SCORE BREAKDOWN</div>
    <div class="score-breakdown">
      ${checks.map(c => `
        <div class="sb-row">
          <span>${c.label}</span>
          <span class="${c.penalty ? "sb-penalty" : "sb-ok"}">${c.penalty || "+0 ✓"}</span>
        </div>`).join("")}
    </div>`;

  document.getElementById("suggestionsCard").innerHTML = `
    <div class="panel-label" style="margin-bottom:12px">RECOMMENDATIONS</div>
    <div class="suggestions-list">
      ${sug.map(s => `<div class="suggestion-item"><span class="sug-icon">→</span><span class="sug-text">${s}</span></div>`).join("")}
    </div>`;
}

// ── Tab switching ─────────────────────────────────────────────────────────
function switchTab(tabId) {
  document.querySelectorAll(".tab-btn").forEach(b =>
    b.classList.toggle("active", b.dataset.tab === tabId));
  document.querySelectorAll(".tab-pane").forEach(p => {
    const id = p.id.replace("tab-", "");
    p.classList.toggle("hidden", id !== tabId);
    p.classList.toggle("active", id === tabId);
  });
  if (tabId === "global" && leafletMap) setTimeout(() => leafletMap.invalidateSize(), 80);
}

document.getElementById("tabNav").addEventListener("click", e => {
  const b = e.target.closest(".tab-btn");
  if (b) switchTab(b.dataset.tab);
});

// ── Feature buttons ───────────────────────────────────────────────────────
const SECTION_TAB = {
  overview: "overview",
  cache:    "cache",
  routing:  "routing",
  edge:     "routing",
  network:  "routing",
  global:   "global",
  score:    "score",
};

document.addEventListener("click", e => {
  const btn = e.target.closest(".feature-btn");
  if (!btn) return;
  document.querySelectorAll(".feature-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  switchTab(SECTION_TAB[btn.dataset.section] || "overview");
});

// ── Reset ─────────────────────────────────────────────────────────────────
function doReset() {
  urlInput.value = "";
  [resultsEl, errorState, scanPanel, featureButtons, resetBtn].forEach(e => e.classList.add("hidden"));
  idleState.classList.remove("hidden");
  currentData = null;
  if (leafletMap) { leafletMap.remove(); leafletMap = null; mapMarkers = []; }
  urlInput.focus();
}

resetBtn.addEventListener("click",   doReset);
analyzeBtn.addEventListener("click", runAnalysis);
urlInput.addEventListener("keydown", e => { if (e.key === "Enter") runAnalysis(); });

// ── Browser RUM — send Navigation Timing to /browser-metrics ─────────────
// Runs once after page load. Does not affect any existing probe logic.
(function sendRUM() {
  if (!window.performance) return;
  window.addEventListener("load", function () {
    setTimeout(function () {
      try {
        const nav = performance.getEntriesByType("navigation")[0];
        if (!nav) return;

        const metrics = {
          dns:      Math.round(Math.max(0, nav.domainLookupEnd  - nav.domainLookupStart)),
          ttfb:     Math.round(Math.max(0, nav.responseStart    - nav.requestStart)),
          dom_load: Math.round(Math.max(0, nav.domContentLoadedEventEnd - nav.startTime)),
          total:    Math.round(Math.max(0, nav.loadEventEnd     - nav.startTime)),
        };

        fetch("/browser-metrics", {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify(metrics),
        }).catch(function () {});     // silent — never breaks the app
      } catch (_) {}
    }, 0);
  });
}());
