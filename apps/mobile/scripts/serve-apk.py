#!/usr/bin/env python3
"""Serve the Android debug APK so a phone can download it over the network.

Usage: serve-apk.py [--port 8090] [--apk PATH] [--host 0.0.0.0] [--qr-url URL]

Open the printed URL in the phone browser, or scan the QR code, to download
app-debug.apk.
"""

import argparse
import os
import socket
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP_DIR = Path(__file__).resolve().parent.parent
DEFAULT_APK = APP_DIR / "android/app/build/outputs/apk/debug/app-debug.apk"


def lan_ip():
    """Return the local network IPv4 address, or None."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            # No packet is sent; this only asks the OS for the route address.
            s.connect(("192.0.2.1", 80))
            return s.getsockname()[0]
        finally:
            s.close()
    except OSError:
        return None


def tailscale_ip():
    """Return the Tailscale IPv4 address, or None."""
    try:
        out = subprocess.run(
            ["tailscale", "ip", "-4"], capture_output=True, text=True, timeout=3
        )
    except (OSError, subprocess.SubprocessError):
        return None
    lines = [line.strip() for line in out.stdout.splitlines() if line.strip()]
    return lines[0] if lines else None


def print_qr(url):
    """Print a QR code for the URL in the terminal."""
    try:
        import qrcode
    except ImportError:
        print("QR code skipped: install the Python 'qrcode' package (pip install qrcode).")
        return
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=2)
    qr.add_data(url)
    qr.make(fit=True)
    dark = "\033[40m  "
    light = "\033[47m  "
    reset = "\033[0m"
    print()
    for row in qr.get_matrix():
        print("".join(dark if cell else light for cell in row) + reset)
    print(f"Scan to download: {url}", flush=True)


def make_handler(apk_path):
    apk_name = apk_path.name

    class Handler(BaseHTTPRequestHandler):
        def do_HEAD(self):
            self.send_file(head_only=True)

        def do_GET(self):
            self.send_file(head_only=False)

        def send_file(self, head_only):
            path = urlparse(self.path).path
            if path in ("/", "/index.html"):
                body = (
                    "<!doctype html><meta charset='utf-8'>"
                    "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                    "<title>Pita APK</title>"
                    "<h1>Pita Android development build</h1>"
                    f"<p><a href='/{apk_name}'>{apk_name}</a>"
                    f" ({apk_path.stat().st_size // (1024 * 1024)} MB)</p>"
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if not head_only:
                    self.wfile.write(body)
                return
            if path != f"/{apk_name}":
                self.send_error(404, "Not found")
                return
            try:
                size = apk_path.stat().st_size
                f = apk_path.open("rb")
            except OSError:
                self.send_error(404, "APK not found")
                return
            with f:
                self.send_response(200)
                self.send_header("Content-Type", "application/vnd.android.package-archive")
                self.send_header("Content-Disposition", f'attachment; filename="{apk_name}"')
                self.send_header("Content-Length", str(size))
                self.end_headers()
                if head_only:
                    return
                try:
                    while True:
                        chunk = f.read(1024 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    pass

    return Handler


def main():
    parser = argparse.ArgumentParser(description="Serve app-debug.apk to your phone.")
    parser.add_argument("--port", type=int, default=8090, help="Port to listen on (default: 8090).")
    parser.add_argument("--host", default="0.0.0.0", help="Address to listen on (default: 0.0.0.0).")
    parser.add_argument("--apk", type=Path, default=DEFAULT_APK, help="APK file to serve.")
    parser.add_argument("--qr-url", help="URL to put in the QR code (default: local network URL, else Tailscale).")
    args = parser.parse_args()

    apk_path = args.apk.resolve()
    if not apk_path.is_file():
        print(f"APK not found: {apk_path}", file=sys.stderr)
        print("Build it first: pnpm development:android", file=sys.stderr)
        sys.exit(1)

    server = ThreadingHTTPServer((args.host, args.port), make_handler(apk_path))
    print(f"Serving {apk_path} ({apk_path.stat().st_size / (1024 * 1024):.1f} MB)", flush=True)
    urls = []
    if args.host in ("0.0.0.0", "::"):
        ip = lan_ip()
        if ip:
            print(f"Local network: http://{ip}:{args.port}/{apk_path.name}")
            urls.append(f"http://{ip}:{args.port}/{apk_path.name}")
        ip = tailscale_ip()
        if ip:
            print(f"Tailscale:     http://{ip}:{args.port}/{apk_path.name}")
            urls.append(f"http://{ip}:{args.port}/{apk_path.name}")
        local = f"http://localhost:{args.port}/{apk_path.name}"
        print(f"USB (adb reverse): {local}")
        urls.append(local)
    else:
        url = f"http://{args.host}:{args.port}/{apk_path.name}"
        print(f"URL: {url}")
        urls.append(url)
    qr_url = args.qr_url or urls[0]
    print("Open the link in the phone browser, or scan the QR code. Press Ctrl+C to stop.", flush=True)
    print_qr(qr_url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
