"""Local dev server. Serves the site with the clean URLs and headers from vercel.json."""
import http.server
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))

with open(os.path.join(ROOT, "vercel.json"), encoding="utf-8") as f:
    RULES = [(re.compile(rule["source"]), rule["headers"]) for rule in json.load(f)["headers"]]


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        path = self.path.split("?")[0]
        headers = {"Cache-Control": "no-cache"}
        for source, values in RULES:
            if source.fullmatch(path):
                headers.update({h["key"]: h["value"] for h in values})
        for key, value in headers.items():
            self.send_header(key, value)
        super().end_headers()

    def translate_path(self, path):
        file_path = super().translate_path(path)
        if not os.path.exists(file_path) and os.path.exists(file_path + ".html"):
            return file_path + ".html"
        return file_path


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 3000
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler) as httpd:
        print(f"Encryptify is running at http://localhost:{port}/")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
