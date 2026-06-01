import React, { useState, useRef, useEffect, useCallback } from "react";
import styles from "./App.module.css";

// ── Constants ──────────────────────────────────────────────────────────────
const SECTION_TAB = {
  overview: "overview", cache: "cache", routing: "routing",
  edge: "routing", network: "routing", global: "global", score: "score",
};

const SCAN_STEPS = [
  [8,  "Collecting browser Navigation Timing metrics..."],
  [16, "Firing HEAD fetch to target URL (no-cors)..."],
  [28, "Backend socket probe: fetching CDN response headers..."],
  [38, "Fingerprinting CDN provider from headers..."],
  [48, "Parsing cache headers (CF-Cache-Status / Age)..."],
  [56, "Extracting edge POP from cf-ray / x-amz-cf-pop..."],
  [65, "Routing consistency test: 8 probes dispatched..."],
  [73, "ASN / IP lookup via ip-api.com..."],
  [81, "Querying regional probe nodes (IN/SG/UK/US)..."],
  [89, "Cold/warm cache TTFB delta analysis..."],
  [94, "Computing performance score from browser metrics..."],
  [98, "Assembling intelligence report..."],
];

const WF_PHASES = [
  { key: "dns",      label: "DNS Lookup",    color: "#00e5ff" },
  { key: "tcp",      label: "TCP Connect",   color: "#7c3aed" },
  { key: "tls",      label: "TLS Handshake", color: "#ff6b35" },
  { key: "ttfb",     label: "TTFB",          color: "#00ff88" },
  { key: "download", label: "Download",      color: "#ffc300" },
];

const IMP_HEADERS = new Set([
  "cf-ray","server","cache-control","content-encoding","content-type",
  "x-cache","cf-cache-status","age","vary","via","x-amz-cf-pop",
  "x-vercel-id","x-served-by",
]);

// ── Helpers ────────────────────────────────────────────────────────────────
const rms = v => v == null ? "N/A" : String(Math.round(v * 10) / 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function tColor(v, [g, w, b]) {
  if (v == null) return "";
  if (v <= g) return styles.green;
  if (v <= w) return styles.accent;
  if (v <= b) return styles.yellow;
  return styles.red;
}
function cacheColor(s) {
  if (!s) return "";
  if (s.includes("HIT"))    return styles.green;
  if (s.includes("MISS"))   return styles.red;
  if (s.includes("BYPASS")) return styles.yellow;
  return styles.accent;
}
function gradeColor(g) {
  if (!g) return "";
  if (g.startsWith("A")) return styles.green;
  if (g.startsWith("B")) return styles.accent;
  if (g.startsWith("C")) return styles.yellow;
  return styles.red;
}
function cacheBadgeClass(s) {
  if (s.includes("HIT"))    return styles.badgeHit;
  if (s.includes("MISS"))   return styles.badgeMiss;
  if (s.includes("BYPASS")) return styles.badgeBypass;
  return styles.badgeInfo;
}
function latColor(v) {
  if (v == null) return "";
  if (v < 80)   return styles.green;
  if (v <= 150) return styles.yellow;
  return styles.red;
}

// ── Browser timing collection ──────────────────────────────────────────────
async function measureUrl(url) {
  return new Promise(resolve => {
    const tid = setTimeout(() => resolve(null), 7000);
    const t0  = performance.now();
    fetch(url, { method: "HEAD", mode: "no-cors", cache: "no-store", credentials: "omit" })
      .then(() => {
        clearTimeout(tid);
        const total = Math.round((performance.now() - t0) * 100) / 100;
        const entries = performance.getEntriesByName(url, "resource");
        if (entries.length > 0) {
          const e = entries[entries.length - 1];
          const r = v => Math.round(Math.max(0, v) * 100) / 100;
          resolve({
            dns:      r(e.domainLookupEnd  - e.domainLookupStart),
            tcp:      r(e.connectEnd        - e.connectStart),
            tls:      e.secureConnectionStart > 0 ? r(e.connectEnd - e.secureConnectionStart) : 0,
            ttfb:     r(e.responseStart - e.requestStart),
            download: r(e.responseEnd   - e.responseStart),
            total:    r(e.responseEnd   - e.startTime),
          });
        } else {
          resolve({ dns: null, tcp: null, tls: null, ttfb: null, download: null, total });
        }
      })
      .catch(() => { clearTimeout(tid); resolve(null); });
  });
}

// ── Sub-components ─────────────────────────────────────────────────────────
function MetricCard({ label, value, unit, colorClass, src, note, highlight }) {
  return (
    <div className={`${styles.metricCard} ${highlight ? styles.highlight : ""}`}>
      <div className={styles.mcLabel}>{label}</div>
      <div className={`${styles.mcValue} ${colorClass || ""}`}>{value}</div>
      {unit && <div className={styles.mcUnit}>{unit}</div>}
      {src  && <div className={styles.mcSrc}><span className={styles.srcBrowser}>◆ {src}</span></div>}
      {note && <div className={styles.mcNote}>{note}</div>}
    </div>
  );
}

function WaterfallRow({ label, value, color, maxVal }) {
  const pct = value != null ? Math.min(100, (value / Math.max(maxVal, 1)) * 100) : 0;
  return (
    <div className={styles.wfRow}>
      <div className={styles.wfLabel}>
        <span>{label}</span>
        <span>{value != null ? rms(value) + " ms" : "N/A"}</span>
      </div>
      <div className={styles.wfTrack}>
        <div className={styles.wfBar} style={{ width: `${pct}%`, background: color }}>
          {pct > 15 && value != null ? rms(value) + "ms" : ""}
        </div>
      </div>
    </div>
  );
}

function KVCard({ label, value }) {
  return (
    <div className={styles.kvCard}>
      <div className={styles.kvK}>{label}</div>
      <div className={styles.kvV}>{value}</div>
    </div>
  );
}

function EdgeItem({ label, value, accent }) {
  return (
    <div className={styles.edgeItem}>
      <div className={styles.eiLabel}>{label}</div>
      <div className={`${styles.eiVal} ${accent ? styles.accent : ""}`}>{value}</div>
    </div>
  );
}

// ── Leaflet Map component ──────────────────────────────────────────────────
function WorldMap({ regionalLatency }) {
  const mapRef = useRef(null);
  const leafletRef = useRef(null);

  useEffect(() => {
    if (!mapRef.current || typeof window.L === "undefined") return;
    if (leafletRef.current) { leafletRef.current.remove(); leafletRef.current = null; }

    const map = window.L.map(mapRef.current, { center: [25, 10], zoom: 2, zoomControl: true });
    window.L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      attribution: "&copy; CARTO", subdomains: "abcd", maxZoom: 19,
    }).addTo(map);

    const coords = {
      india:     { lat: 20.59, lon: 78.96,  label: "India"   },
      singapore: { lat:  1.35, lon: 103.82, label: "Singapore" },
      uk:        { lat: 51.51, lon: -0.13,  label: "UK"       },
      usa:       { lat: 37.09, lon: -95.71, label: "USA"      },
    };

    Object.entries(regionalLatency).forEach(([region, val]) => {
      const info = coords[region];
      if (!info) return;
      const col = val < 80 ? "#00ff88" : val <= 150 ? "#ffc300" : "#ff4444";
      window.L.circleMarker([info.lat, info.lon], {
        radius: Math.max(8, Math.min(20, val / 8)), fillColor: col,
        color: col, weight: 2, opacity: 0.9, fillOpacity: 0.45,
      }).addTo(map)
        .bindTooltip(`<b style="font-family:monospace">${info.label}</b><br>${val} ms`,
          { permanent: true, direction: "top" }).openTooltip();
    });

    leafletRef.current = map;
    return () => { if (leafletRef.current) { leafletRef.current.remove(); leafletRef.current = null; } };
  }, [regionalLatency]);

  return <div ref={mapRef} className={styles.worldMap} />;
}

// ── Main App ───────────────────────────────────────────────────────────────
export default function App() {
  const [url, setUrl]             = useState("");
  const [phase, setPhase]         = useState("idle"); // idle | scanning | results | error
  const [activeTab, setActiveTab] = useState("overview");
  const [activeSection, setActiveSection] = useState("overview");
  const [data, setData]           = useState(null);
  const [errorText, setErrorText] = useState("");
  const [logs, setLogs]           = useState([]);
  const [progress, setProgress]   = useState(0);
  const [lastTs, setLastTs]       = useState("");
  const timerRef = useRef(null);

  const addLog = useCallback((msg, color = "") => {
    const now = new Date();
    const ts = `${String(now.getMinutes()).padStart(2,"0")}:${String(now.getSeconds()).padStart(2,"0")}.${String(now.getMilliseconds()).padStart(3,"0")}`;
    setLogs(l => [...l, { ts, msg, color }]);
  }, []);

  const runAnalysis = useCallback(async () => {
    const rawUrl = url.trim();
    if (!rawUrl) return;
    const fullUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : "https://" + rawUrl;

    setPhase("scanning");
    setLogs([]);
    setProgress(0);
    setData(null);

    addLog("Initialising browser-driven CDN probe...");
    setProgress(5);

    addLog("Measuring target via browser Resource Timing API...");
    setProgress(12);
    const browserMetrics = await measureUrl(fullUrl);

    if (browserMetrics?.ttfb != null || browserMetrics?.total != null) {
      addLog(`Browser timing OK — TTFB: ${browserMetrics.ttfb ?? "N/A"} ms  Total: ${browserMetrics.total ?? "N/A"} ms`, "var(--gr)");
    } else {
      addLog("Cross-origin opaque — granular timing unavailable.", "var(--yw)");
    }
    setProgress(22);

    // Send RUM to /browser-metrics (fire-and-forget)
    if (browserMetrics) {
      fetch("/browser-metrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dns: browserMetrics.dns, ttfb: browserMetrics.ttfb,
          dom_load: null, total: browserMetrics.total,
        }),
      }).catch(() => {});
    }

    let si = 0;
    timerRef.current = setInterval(() => {
      if (si < SCAN_STEPS.length) {
        const [pct, msg] = SCAN_STEPS[si++];
        setProgress(pct);
        addLog(msg);
      }
    }, 850);

    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: fullUrl, browser_metrics: browserMetrics || {} }),
      });
      clearInterval(timerRef.current);

      if (!res.ok) {
        const e = await res.json().catch(() => ({ error: "HTTP " + res.status }));
        throw new Error(e.error || "Server error");
      }
      const d = await res.json();
      if (d.error && !d.cdn) throw new Error(d.error);

      setProgress(100);
      addLog("Probe complete.", "var(--gr)");
      await sleep(280);
      setData(d);
      setPhase("results");
      setActiveTab("overview");
      setActiveSection("overview");
      setLastTs("Last: " + new Date().toLocaleTimeString());

    } catch (err) {
      clearInterval(timerRef.current);
      addLog("Probe failed: " + err.message, "var(--rd)");
      setProgress(100);
      await sleep(280);
      setErrorText(err.message);
      setPhase("error");
    }
  }, [url, addLog]);

  const doReset = useCallback(() => {
    clearInterval(timerRef.current);
    setPhase("idle");
    setUrl("");
    setData(null);
    setLogs([]);
    setProgress(0);
    setActiveTab("overview");
    setActiveSection("overview");
  }, []);

  const switchTab = t => { setActiveTab(t); setActiveSection(t); };

  const handleFeatureBtn = (section) => {
    setActiveSection(section);
    switchTab(SECTION_TAB[section] || "overview");
  };

  // ── Render helpers ───────────────────────────────────────────────────────
  const renderOverview = () => {
    if (!data) return null;
    const t = data.timings || {}, ei = data.edge_information || {},
          asn = data.asn_info || {}, ca = data.cache_analysis || {};
    const src = t.source === "browser_real" ? "browser" : (t.source || "browser");
    const cards = [
      { label:"TOTAL TIME",   value:rms(t.total),    unit:"ms", colorClass:tColor(t.total,[200,500,1500]), src },
      { label:"TTFB",         value:rms(t.ttfb),     unit:"ms", colorClass:tColor(t.ttfb,[100,300,800]),  src },
      { label:"DNS",          value:rms(t.dns),      unit:"ms", colorClass:tColor(t.dns,[50,150,400]),    src },
      { label:"TCP",          value:rms(t.tcp),      unit:"ms", colorClass:tColor(t.tcp,[80,200,600]),    src },
      { label:"TLS",          value:rms(t.tls),      unit:"ms", colorClass:tColor(t.tls,[80,200,500]),    src },
      { label:"DOWNLOAD",     value:rms(t.download), unit:"ms", src },
      { label:"CDN PROVIDER", value:data.cdn?.provider || "Unknown", colorClass:styles.accent },
      { label:"EDGE POP",     value:ei.edge_pop  || "N/A", colorClass:styles.accent },
      { label:"EDGE CITY",    value:ei.edge_city || "Unknown" },
      { label:"DISTANCE",     value:ei.distance_km != null ? ei.distance_km + " km" : "N/A", note:"geo estimate" },
      { label:"IP ADDRESS",   value:asn.ip || "Unknown" },
      { label:"NETWORK",      value:asn.network_owner || "Unknown" },
      { label:"ASN",          value:asn.asn || "N/A" },
      { label:"CACHE STATUS", value:ca.cache_status || "N/A", colorClass:cacheColor(ca.cache_status) },
      { label:"PERF SCORE",   value:data.performance_score ?? "N/A", unit:"/ 100", colorClass:gradeColor(data.performance_grade), highlight:true },
      { label:"GRADE",        value:data.performance_grade || "N/A", colorClass:gradeColor(data.performance_grade) },
    ];
    return (
      <div className={styles.metricsGrid}>
        {cards.map((c, i) => <MetricCard key={i} {...c} />)}
      </div>
    );
  };

  const renderTiming = () => {
    if (!data) return null;
    const t = data.timings || {}, maxVal = Math.max(t.total || 0, 1);
    return (
      <div className={styles.glassCard}>
        <div className={styles.panelLabel} style={{ marginBottom: 20 }}>
          REQUEST WATERFALL · BROWSER NAVIGATION TIMING
          <span className={styles.srcTag}>browser_real</span>
        </div>
        {WF_PHASES.map(p => (
          <WaterfallRow key={p.key} label={p.label} value={t[p.key]} color={p.color} maxVal={maxVal} />
        ))}
        <div className={styles.waterfallTotal}>
          Total: <strong>{t.total != null ? rms(t.total) + " ms" : "N/A"}</strong>
          &nbsp;·&nbsp; Protocol: <strong>{data.protocol || "N/A"}</strong>
          &nbsp;·&nbsp; Status: <strong>{data.status_code || "N/A"}</strong>
        </div>
        <div className={styles.timingNote}>
          Source: Browser Resource Timing API · Cross-origin sites may restrict granular breakdown.
        </div>
      </div>
    );
  };

  const renderCache = () => {
    if (!data) return null;
    const ca = data.cache_analysis || {}, cs = ca.cache_status || "UNKNOWN";
    const csClass = cs.includes("HIT") ? styles.cacheHit : cs.includes("MISS") ? styles.cacheMiss
                  : cs.includes("BYPASS") ? styles.cacheBypass : styles.cacheOther;
    return (
      <>
        <div className={`${styles.glassCard} ${styles.cacheTop}`}>
          <div className={`${styles.cacheStatusBig} ${csClass}`}>{cs}</div>
          <div className={styles.cacheMetaBlock}>
            <div className={styles.panelLabel} style={{ marginBottom: 8 }}>CACHE ANALYSIS</div>
            <div className={styles.cacheMetaRow}>
              {[["CACHE AGE", (ca.cache_age ?? "N/A") + " s"], ["MAX AGE", (ca.max_age ?? "N/A") + " s"],
                ["EFFICIENCY", ca.cache_efficiency || "N/A"], ["COMPRESSION", ca.compression || "none"]
              ].map(([l, v]) => (
                <div key={l} className={styles.cacheMI}>
                  <div className={styles.cmiLabel}>{l}</div>
                  <div className={styles.cmiValue}
                    style={l==="EFFICIENCY" ? {color: ca.cache_efficiency==="GOOD"?"var(--gr)":"var(--rd)"} : {}}>
                    {v}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className={styles.kvGrid} style={{ marginTop: 12 }}>
          {[["CACHE-CONTROL", ca.cache_control_raw || "Not set"], ["PROTOCOL", data.protocol || "N/A"],
            ["STATUS CODE", data.status_code || "N/A"], ["IP ADDRESS", data.asn_info?.ip || "N/A"],
            ["NETWORK", data.asn_info?.network_owner || "N/A"], ["COUNTRY", data.asn_info?.country || "N/A"],
          ].map(([k, v]) => <KVCard key={k} label={k} value={v} />)}
        </div>
        <div className={styles.glassCard} style={{ marginTop: 12 }}>
          <div className={styles.panelLabel}>COLD vs WARM CACHE TEST</div>
          <div className={styles.coldWarmGrid}>
            {[["COLD TTFB", ca.cold_cache_ttfb ?? "N/A", "var(--rd)"],
              ["WARM TTFB", ca.warm_cache_ttfb ?? "N/A", "var(--gr)"],
              ["CACHE GAIN", ca.cache_gain_ms ?? "0",    "var(--ac)"]
            ].map(([l, v, c]) => (
              <div key={l} className={styles.cwgItem}>
                <div className={styles.cwgLabel}>{l}</div>
                <div className={styles.cwgVal} style={{ color: c }}>{v}</div>
                <div className={styles.cwgUnit}>{l.includes("GAIN") ? "ms saved" : "ms"}</div>
              </div>
            ))}
          </div>
          <div className={styles.cwNote}>{ca.interpretation || ""}</div>
        </div>
      </>
    );
  };

  const renderRouting = () => {
    if (!data) return null;
    const ra = data.routing_analysis || {}, ei = data.edge_information || {}, asn = data.asn_info || {};
    const nodes = ra.edge_nodes_detected || [];
    const con = ra.routing_consistency || "unknown";
    return (
      <>
        <div className={styles.glassCard}>
          <div className={styles.panelLabel} style={{ marginBottom: 12 }}>ROUTING CONSISTENCY</div>
          <div className={styles.routingStatusRow}>
            <div className={`${styles.routingBadge} ${con === "stable" ? styles.stable : styles.unstable}`}>
              {con.toUpperCase()}
            </div>
            <div className={styles.probeCount}>{ra.probes_sent || 8} probes sent</div>
          </div>
          <div className={styles.panelLabel} style={{ marginTop: 12, marginBottom: 8 }}>EDGE NODES DETECTED</div>
          <div className={styles.popList}>
            {nodes.length > 0 ? nodes.map(p => <span key={p} className={styles.popTag}>{p}</span>)
              : <span className={styles.noData}>No POP data available</span>}
          </div>
        </div>
        <div className={styles.glassCard} style={{ marginTop: 12 }}>
          <div className={styles.panelLabel} style={{ marginBottom: 12 }}>EDGE INFORMATION</div>
          <div className={styles.edgeGrid}>
            <EdgeItem label="POP CODE"      value={ei.edge_pop  || "N/A"}      accent />
            <EdgeItem label="EDGE CITY"     value={ei.edge_city || "Unknown"} />
            <EdgeItem label="USER CITY"     value={ei.user_city || "Unknown"} />
            <EdgeItem label="DISTANCE"      value={ei.distance_km != null ? ei.distance_km + " km" : "N/A"} />
            <EdgeItem label="SOURCE HEADER" value={ei.source   || "N/A"} />
          </div>
        </div>
        <div className={styles.glassCard} style={{ marginTop: 12 }}>
          <div className={styles.panelLabel} style={{ marginBottom: 12 }}>NETWORK / ASN INFORMATION</div>
          <div className={styles.edgeGrid}>
            <EdgeItem label="IP ADDRESS"    value={asn.ip            || "N/A"} />
            <EdgeItem label="ASN"           value={asn.asn           || "N/A"} accent />
            <EdgeItem label="NETWORK OWNER" value={asn.network_owner || "Unknown"} />
            <EdgeItem label="COUNTRY"       value={asn.country       || "Unknown"} />
            <EdgeItem label="REGION"        value={asn.region        || "—"} />
          </div>
        </div>
      </>
    );
  };

  const renderHeaders = () => {
    if (!data) return null;
    const headers = data.headers || {};
    return (
      <div className={styles.glassCard}>
        <div className={styles.panelLabel} style={{ marginBottom: 16 }}>RESPONSE HEADERS</div>
        <div className={styles.headersList}>
          {Object.keys(headers).length === 0
            ? <div className={styles.noData}>No headers captured.</div>
            : Object.entries(headers).map(([k, v]) => (
              <div key={k} className={styles.headerRow}>
                <span className={styles.hk}>{k}</span>
                <span className={`${styles.hv} ${IMP_HEADERS.has(k.toLowerCase()) ? styles.important : ""}`}>{v}</span>
              </div>
            ))}
        </div>
      </div>
    );
  };

  const renderGlobal = () => {
    if (!data) return null;
    const rl = data.regional_latency, note = data.regional_note || "";
    const noData = !rl || rl === "not_available";

    if (noData) {
      return (
        <>
          <div className={styles.glassCard}>
            <div className={styles.panelLabel} style={{ marginBottom: 12 }}>GLOBAL LATENCY — WORLD MAP</div>
            <div className={styles.noDataBox}>
              <div className={styles.noDataIcon}>◎</div>
              <div className={styles.noDataTitle}>Probe nodes not deployed</div>
              <div className={styles.noDataText}>
                Deploy lightweight responders at the configured URLs<br />
                (India · Singapore · UK · USA) to enable real regional latency.<br />
                <span style={{ color: "var(--ac)" }}>No simulated values are shown.</span>
              </div>
            </div>
            <div className={styles.noteText} style={{ marginTop: 10 }}>{note}</div>
          </div>
          <div className={styles.glassCard} style={{ marginTop: 12 }}>
            <div className={styles.panelLabel} style={{ marginBottom: 10 }}>PROBE NODE CONFIGURATION</div>
            <div className={styles.kvGrid}>
              {[["INDIA","https://probe-in.cdnprobe.io/ping"],["SINGAPORE","https://probe-sg.cdnprobe.io/ping"],
                ["UNITED KINGDOM","https://probe-uk.cdnprobe.io/ping"],["UNITED STATES","https://probe-us.cdnprobe.io/ping"]
              ].map(([k, v]) => <KVCard key={k} label={k} value={v} />)}
            </div>
          </div>
        </>
      );
    }

    const entries = Object.entries(rl).filter(([, v]) => v != null);
    const maxVal  = Math.max(...entries.map(([, v]) => v), 1);
    return (
      <>
        <div className={styles.glassCard}>
          <div className={styles.panelLabel} style={{ marginBottom: 10 }}>GLOBAL LATENCY — WORLD MAP</div>
          <div className={styles.legendRow}>
            {[["#00ff88","<80ms (fast)"],["#ffc300","80–150ms"],["#ff4444",">150ms (slow)"]].map(([c, l]) => (
              <div key={l} className={styles.legItem}>
                <span className={styles.legDot} style={{ background: c }} />
                {l}
              </div>
            ))}
          </div>
          <WorldMap regionalLatency={rl} />
          <div className={styles.noteText}>{note}</div>
        </div>
        <div className={styles.glassCard} style={{ marginTop: 12 }}>
          <div className={styles.panelLabel} style={{ marginBottom: 12 }}>REGIONAL METRICS</div>
          <div className={styles.metricsGrid} style={{ marginBottom: 20 }}>
            {entries.map(([r, v]) => (
              <MetricCard key={r} label={r.toUpperCase()} value={String(v)} unit="ms TTFB" colorClass={latColor(v)} />
            ))}
          </div>
          <div className={styles.panelLabel} style={{ marginBottom: 10 }}>LATENCY COMPARISON</div>
          {entries.map(([r, v]) => (
            <div key={r} className={styles.rbRow}>
              <div className={styles.rbLabel}>{r.toUpperCase()}</div>
              <div className={styles.rbTrack}>
                <div className={styles.rbFill} style={{ width: `${Math.round(v / maxVal * 100)}%` }} />
              </div>
              <div className={styles.rbVal}>{v} ms</div>
            </div>
          ))}
        </div>
      </>
    );
  };

  const renderScore = () => {
    if (!data) return null;
    const bd = data.score_breakdown || {}, sug = data.suggestions || [];
    const g = data.performance_grade || "F";
    const scoreCol = gradeColor(g);
    const checks = [
      ["DNS Timing",   bd.dns_penalty],
      ["TCP Connect",  bd.tcp_penalty],
      ["TTFB",         bd.ttfb_penalty],
      ["Cache Status", bd.cache_miss_penalty],
      ["Compression",  bd.no_compression_penalty],
      ["Protocol",     bd.protocol_penalty],
    ];
    return (
      <>
        <div className={styles.glassCard}>
          <div className={styles.scoreBigDisplay}>
            <div className={`${styles.scoreNumber} ${scoreCol}`}>{data.performance_score ?? 0}</div>
            <div className={styles.scoreDetails}>
              <div className={styles.panelLabel} style={{ marginBottom: 4 }}>PERFORMANCE SCORE</div>
              <div className={`${styles.scoreGradeBig} ${scoreCol}`}>Grade {g}</div>
              <div className={styles.scoreSubNote}>out of 100 · scored on browser timings</div>
            </div>
          </div>
          <div className={styles.panelLabel} style={{ marginBottom: 8 }}>SCORE BREAKDOWN</div>
          <div className={styles.scoreBreakdown}>
            {checks.map(([label, p]) => (
              <div key={label} className={styles.sbRow}>
                <span>{label}</span>
                <span className={p ? styles.sbPenalty : styles.sbOk}>{p || "+0 ✓"}</span>
              </div>
            ))}
          </div>
        </div>
        <div className={styles.glassCard} style={{ marginTop: 12 }}>
          <div className={styles.panelLabel} style={{ marginBottom: 12 }}>RECOMMENDATIONS</div>
          <div className={styles.suggestionsList}>
            {sug.map((s, i) => (
              <div key={i} className={styles.suggestionItem}>
                <span className={styles.sugIcon}>→</span>
                <span className={styles.sugText}>{s}</span>
              </div>
            ))}
          </div>
        </div>
      </>
    );
  };

  const tabContent = {
    overview: renderOverview,
    timing:   renderTiming,
    cache:    renderCache,
    routing:  renderRouting,
    headers:  renderHeaders,
    global:   renderGlobal,
    score:    renderScore,
  };

  // ── Banner data ──────────────────────────────────────────────────────────
  const cdn       = data?.cdn || {};
  const cs        = (data?.cache_analysis?.cache_status || "").toUpperCase();
  const score     = data?.performance_score ?? 0;
  const grade     = data?.performance_grade || "F";
  const ringClass = grade.startsWith("A") ? styles.gradeA : grade.startsWith("B") ? styles.gradeB
                  : grade.startsWith("C") ? styles.gradeC : styles.gradeDF;

  return (
    <div className={styles.wrap}>
      <div className={styles.bgGrid} />
      <div className={styles.bgGlow} />
      <div className={styles.container}>

        {/* Header */}
        <header className={styles.siteHeader}>
          <div className={styles.logo}>
            <div className={styles.logoIcon}>◈</div>
            <h1 className={styles.logoText}>CDN<span className={styles.accentText}>Probe+</span></h1>
            <span className={styles.versionBadge}>v3.1</span>
          </div>
          <p className={styles.tagline}>BROWSER-DRIVEN CDN INTELLIGENCE PLATFORM · REAL-USER LATENCY + DEEP CDN DIAGNOSTICS</p>
        </header>

        {/* Input panel */}
        <section className={styles.inputPanel}>
          <div className={styles.panelLabel}>TARGET ENDPOINT</div>
          <div className={styles.inputRow}>
            <input
              className={styles.urlInput}
              value={url}
              onChange={e => setUrl(e.target.value)}
              onKeyDown={e => e.key === "Enter" && runAnalysis()}
              placeholder="https://example.com"
              autoComplete="off"
              spellCheck={false}
            />
            <button className={styles.btnPrimary} onClick={runAnalysis} disabled={phase === "scanning"}>
              <span>▶</span> ANALYZE
            </button>
            {phase !== "idle" && (
              <button className={styles.btnSecondary} onClick={doReset}>↺ RESET</button>
            )}
          </div>
          <div className={styles.inputHints}>
            <span>Press <kbd>Enter</kbd> to analyze · Browser Navigation Timing is primary latency source</span>
            <span>{lastTs}</span>
          </div>

          {/* Feature buttons */}
          {phase === "results" && (
            <div className={styles.featureButtons}>
              <div className={styles.featureLabel}>QUICK VIEW</div>
              <div className={styles.featureBtnRow}>
                {[
                  ["overview","⬡ Analyze CDN"], ["cache","◧ Cache Analysis"],
                  ["routing","⟳ Routing Stability"], ["edge","◉ Edge Location"],
                  ["network","◈ Network Info"], ["global","◎ Global Latency"],
                  ["score","★ Performance Score"],
                ].map(([sec, label]) => (
                  <button
                    key={sec}
                    className={`${styles.featureBtn} ${activeSection === sec ? styles.featureBtnActive : ""}`}
                    onClick={() => handleFeatureBtn(sec)}
                  >{label}</button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Scan panel */}
        {phase === "scanning" && (
          <section className={styles.scanPanel}>
            <div className={styles.scanHeader}>
              <span className={styles.panelLabel}>BROWSER-DRIVEN PROBE IN PROGRESS</span>
              <span className={styles.scanPct}>{progress}%</span>
            </div>
            <div className={styles.progressTrack}>
              <div className={styles.progressBar} style={{ width: `${progress}%` }} />
            </div>
            <div className={styles.scanLog}>
              {logs.map((l, i) => (
                <div key={i} className={styles.logLine}>
                  <span className={styles.logTime}>{l.ts}</span>
                  <span style={{ color: l.color || "var(--mu)" }}>{l.msg}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Results */}
        {phase === "results" && data && (
          <div>
            {/* CDN Banner */}
            <div className={`${styles.glassCard} ${styles.cdnBanner}`}>
              <div className={styles.cdnIcon}>{cdn.icon || "◈"}</div>
              <div className={styles.cdnMeta}>
                <div className={styles.cdnLabel}>CDN PROVIDER DETECTED</div>
                <div className={styles.cdnName}>{cdn.provider || "Unknown"}</div>
                <div className={styles.cdnSub}>{data.protocol} · {data.status_code} · Confidence: {cdn.confidence || "N/A"}</div>
              </div>
              <div className={styles.cdnRight}>
                <span className={`${styles.statusBadge} ${cacheBadgeClass(cs)}`}>{cs || "CACHE"}</span>
                <div className={styles.cdnFlags}>
                  {data.timings?.total != null && <span className={styles.flagTag}>{rms(data.timings.total)} ms</span>}
                  {data.asn_info?.country         && <span className={styles.flagTag}>{data.asn_info.country}</span>}
                  {data.cache_analysis?.compression && data.cache_analysis.compression !== "none" &&
                    <span className={styles.flagTag}>{data.cache_analysis.compression.toUpperCase()}</span>}
                </div>
              </div>
              <div className={styles.scoreRingWrap}>
                <div className={`${styles.scoreRing} ${ringClass}`}>
                  <span className={styles.scoreVal}>{score}</span>
                  <span className={styles.scoreGrade}>{grade}</span>
                </div>
                <div className={styles.scoreLabel}>PERF SCORE</div>
              </div>
            </div>

            {/* Tabs */}
            <nav className={styles.tabs}>
              {["overview","timing","cache","routing","headers","global","score"].map(t => (
                <button
                  key={t}
                  className={`${styles.tabBtn} ${activeTab === t ? styles.tabBtnActive : ""}`}
                  onClick={() => switchTab(t)}
                >
                  {t === "global" ? "Global Map" : t.charAt(0).toUpperCase() + t.slice(1)}
                </button>
              ))}
            </nav>

            {/* Tab content */}
            <div className={styles.tabContent}>
              {tabContent[activeTab]?.()}
            </div>
          </div>
        )}

        {/* Error */}
        {phase === "error" && (
          <div className={styles.errorState}>
            <div className={styles.errorIcon}>⚠</div>
            <p>{errorText}</p>
          </div>
        )}

        {/* Idle */}
        {phase === "idle" && (
          <div className={styles.idleState}>
            <div className={styles.idleIcon}>⬡</div>
            <p>Enter a URL to start the browser-driven CDN probe.<br />
               Browser Navigation Timing is the sole latency source.<br />
               Backend provides CDN headers, cache, ASN &amp; routing data.</p>
          </div>
        )}

        <footer className={styles.siteFooter}>
          CDNPROBE+ · BROWSER-DRIVEN CDN INTELLIGENCE PLATFORM · FLASK + PYTHON BACKEND
        </footer>
      </div>
    </div>
  );
}
