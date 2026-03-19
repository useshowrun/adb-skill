"""
mitmproxy addon for android-cdp network interception.
Writes each request/response pair as a JSONL line.

Usage: mitmdump -s mitm-addon.py --set requests_file=/tmp/android-cdp-requests/SERIAL.jsonl
"""

import json
import os
from mitmproxy import ctx, http


class RequestLogger:
    def __init__(self):
        self.requests_file = None

    def load(self, loader):
        loader.add_option("requests_file", str, "", "Path to JSONL output file")
        loader.add_option("app_filter", str, "", "Optional package/host filter")

    def configure(self, updated):
        if "requests_file" in updated:
            self.requests_file = ctx.options.requests_file

    def response(self, flow: http.HTTPFlow):
        if not self.requests_file:
            return

        # Optional host filtering
        app_filter = getattr(ctx.options, "app_filter", "")
        if app_filter and app_filter not in flow.request.pretty_host:
            return

        entry = {
            "method": flow.request.method,
            "url": flow.request.pretty_url,
            "request_headers": dict(flow.request.headers),
            "request_body": flow.request.get_text(strict=False),
            "status": flow.response.status_code if flow.response else None,
            "response_headers": dict(flow.response.headers) if flow.response else {},
            "response_body": self._safe_body(flow.response),
            "response_size": len(flow.response.raw_content) if flow.response and flow.response.raw_content else 0,
            "content_type": flow.response.headers.get("content-type", "") if flow.response else "",
            "timestamp": flow.request.timestamp_start,
        }

        os.makedirs(os.path.dirname(self.requests_file), exist_ok=True)
        with open(self.requests_file, "a") as f:
            f.write(json.dumps(entry, default=str) + "\n")

    def _safe_body(self, response):
        if not response or not response.raw_content:
            return ""
        ct = response.headers.get("content-type", "")
        # Skip binary content
        if any(t in ct for t in ["image/", "video/", "audio/", "octet-stream", "font/"]):
            return f"[binary {len(response.raw_content)} bytes]"
        try:
            text = response.get_text(strict=False)
            # Truncate very large responses
            if len(text) > 50000:
                return text[:50000] + f"\n[truncated, {len(text)} total chars]"
            return text
        except Exception:
            return f"[decode error, {len(response.raw_content)} bytes]"


addons = [RequestLogger()]
