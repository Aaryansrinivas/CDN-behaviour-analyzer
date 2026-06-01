"""
probe/backend_probe.py
Socket-based backend probe: fetches URL, captures timing, returns headers + metrics.
"""

import socket
import ssl
import time
import urllib.parse


def backend_probe(url: str) -> dict:
    """
    Perform a raw HTTP/HTTPS probe and return timing + headers.
    Falls back gracefully on any error.
    """
    parsed = urllib.parse.urlparse(url)
    scheme = parsed.scheme
    host = parsed.hostname
    port = parsed.port or (443 if scheme == "https" else 80)
    path = parsed.path or "/"
    if parsed.query:
        path += "?" + parsed.query

    result = {
        "timings": {},
        "headers": {},
        "status_code": None,
        "protocol": "HTTP/1.1",
        "ip": None,
        "error": None,
    }

    try:
        # ── DNS ──────────────────────────────────────────────────────
        t0 = time.perf_counter()
        addr_info = socket.getaddrinfo(host, port, socket.AF_UNSPEC, socket.SOCK_STREAM)
        dns_ms = (time.perf_counter() - t0) * 1000
        result["timings"]["dns"] = round(dns_ms, 2)

        family, socktype, proto, canonname, sockaddr = addr_info[0]
        result["ip"] = sockaddr[0]

        # ── TCP ──────────────────────────────────────────────────────
        t1 = time.perf_counter()
        raw_sock = socket.socket(family, socktype)
        raw_sock.settimeout(10)
        raw_sock.connect(sockaddr)
        tcp_ms = (time.perf_counter() - t1) * 1000
        result["timings"]["tcp"] = round(tcp_ms, 2)

        # ── TLS ──────────────────────────────────────────────────────
        tls_ms = 0.0
        if scheme == "https":
            ctx = ssl.create_default_context()
            t2 = time.perf_counter()
            sock = ctx.wrap_socket(raw_sock, server_hostname=host)
            tls_ms = (time.perf_counter() - t2) * 1000
            result["timings"]["tls"] = round(tls_ms, 2)
        else:
            sock = raw_sock
            result["timings"]["tls"] = 0

        # ── Request + TTFB ───────────────────────────────────────────
        request_line = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}\r\n"
            f"User-Agent: CDNProbe/2.0\r\n"
            f"Accept-Encoding: gzip, br\r\n"
            f"Connection: close\r\n\r\n"
        )
        t3 = time.perf_counter()
        sock.sendall(request_line.encode())

        # Read until we have the full header block
        raw = b""
        while b"\r\n\r\n" not in raw:
            chunk = sock.recv(4096)
            if not chunk:
                break
            raw += chunk

        ttfb_ms = (time.perf_counter() - t3) * 1000
        result["timings"]["ttfb"] = round(ttfb_ms, 2)

        # ── Download body ────────────────────────────────────────────
        t4 = time.perf_counter()
        body_chunks = [raw]
        while True:
            try:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                body_chunks.append(chunk)
            except Exception:
                break
        download_ms = (time.perf_counter() - t4) * 1000
        result["timings"]["download"] = round(download_ms, 2)

        total = dns_ms + tcp_ms + tls_ms + ttfb_ms + download_ms
        result["timings"]["total"] = round(total, 2)

        sock.close()

        # ── Parse headers ────────────────────────────────────────────
        full = b"".join(body_chunks)
        header_block, _, _ = full.partition(b"\r\n\r\n")
        lines = header_block.decode("utf-8", errors="replace").split("\r\n")

        # Status line
        if lines:
            status_line = lines[0]
            parts = status_line.split(" ", 2)
            if len(parts) >= 2:
                try:
                    result["status_code"] = int(parts[1])
                except ValueError:
                    pass
            if "HTTP/2" in status_line:
                result["protocol"] = "HTTP/2"
            elif "HTTP/3" in status_line:
                result["protocol"] = "HTTP/3"

        for line in lines[1:]:
            if ": " in line:
                k, _, v = line.partition(": ")
                result["headers"][k.lower()] = v.strip()

    except Exception as exc:
        result["error"] = str(exc)

    return result
