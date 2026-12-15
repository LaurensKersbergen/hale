#!/usr/bin/env python3
"""Double-click on macOS, or run with Python 3. Serves only this folder on loopback."""

import errno
from functools import partial
from http.client import HTTPConnection, HTTPException
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
import re
import sys
import webbrowser

ROOT = Path(__file__).resolve().parent
ADDRESS = ("127.0.0.1", 4489)
URL = "http://127.0.0.1:4489/"


class Guide(SimpleHTTPRequestHandler):
    # macOS Python may otherwise download the guide's text links as binary files.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".md": "text/plain; charset=utf-8",
    }

    def send_head(self):
        # A ZIP records every file at midnight. Two releases from the same
        # day can have different contents but identical modification times.
        del self.headers["If-Modified-Since"]
        path = Path(self.translate_path(self.path))
        if path.suffix == ".mp4" and path.is_file():
            # Media players probe bytes 0–1 before requesting the rest of
            # the film. SimpleHTTPRequestHandler ignores Range by default.
            part = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
            if part and any(part.groups()):
                return self.movie_range(path, *part.groups())
        return super().send_head()

    def movie_range(self, path, first, last):
        size = path.stat().st_size
        start = int(first) if first else max(0, size - int(last))
        end = min(int(last), size - 1) if first and last else size - 1
        if start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        length = end - start + 1
        self.send_response(206)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(length))
        self.end_headers()
        if self.command == "HEAD":
            return None
        with path.open("rb") as movie:
            movie.seek(start)
            return BytesIO(movie.read(length))

    def end_headers(self):
        if self.path.split("?", 1)[0].endswith(".mp4"):
            self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def already_running():
    expected = (ROOT / "index.html").read_bytes()
    connection = HTTPConnection(*ADDRESS, timeout=3)
    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        return response.status == 200 and response.read(len(expected) + 1) == expected
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


def main():
    try:
        server = ThreadingHTTPServer(ADDRESS, partial(Guide, directory=str(ROOT)))
    except OSError as error:
        if error.errno != errno.EADDRINUSE:
            raise
        if not already_running():
            sys.exit("Port 4489 is in use by a different page. Close its server and try again.")
        server = None

    print(f"Basie · {URL}", flush=True)
    if "--no-browser" not in sys.argv:
        webbrowser.open(URL)
    if server:
        print("Keep this window open while using the guide. Press Control-C to stop.", flush=True)
        with server:
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
