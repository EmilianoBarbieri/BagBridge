from __future__ import annotations

import email.message
import hmac
import http.cookies
import json
import logging
import mimetypes
import platform
import re
import typing
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

if typing.TYPE_CHECKING:
    from bbc.config import AppContext


class Request:
    def __init__(self, method: str, path: str, query: dict[str, str], headers: email.message.Message, body: bytes, ctx: AppContext):
        self.method = method
        self.path = path
        self.query = query
        self.headers = headers
        self.body = body
        self.ctx = ctx

    def json(self) -> dict:
        try:
            data = json.loads(self.body.decode("utf-8")) if self.body else {}
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise HttpError(400, "Invalid JSON")
        if not isinstance(data, dict):
            raise HttpError(400, "Invalid JSON")
        return data

    def cookie(self, name: str) -> str | None:
        cookie_header = self.headers.get("Cookie")
        if not cookie_header:
            return None
        c = http.cookies.SimpleCookie()
        try:
            c.load(cookie_header)
        except http.cookies.CookieError:
            return None
        morsel = c.get(name)
        return morsel.value if morsel else None


class Response:
    def __init__(self, status: int = 200, body: bytes = b"", content_type: str = "application/octet-stream",
                 headers: dict[str, str] | None = None, stream=None):
        self.status = status
        self.body = body
        self.content_type = content_type
        self.headers = headers or {}
        self.stream = stream


class HttpError(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        self.message = message
        super().__init__(f"{status} {message}")


def json_response(obj, status: int = 200) -> Response:
    return Response(status=status, body=json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                    content_type="application/json; charset=utf-8",
                    headers={"Cache-Control": "no-store"})


def ok(**fields) -> Response:
    return json_response({"ok": True, **fields})


def error(status: int, message: str) -> Response:
    return json_response({"ok": False, "error": message}, status)


def bytes_response(data: bytes, content_type: str, max_age: int = 0, immutable: bool = False) -> Response:
    cc = "no-store" if max_age == 0 else "private, max-age=" + str(max_age)
    if immutable:
        cc += ", immutable"
    return Response(status=200, body=data, content_type=content_type, headers={"Cache-Control": cc})


_TYPE_OVERRIDES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
    ".webm": "video/webm", ".mkv": "video/x-matroska", ".mp3": "audio/mpeg",
    ".wav": "audio/wav", ".flac": "audio/flac", ".m4a": "audio/mp4",
    ".ogg": "audio/ogg", ".pdf": "application/pdf", ".svg": "image/svg+xml",
    ".webp": "image/webp", ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8", ".json": "application/json; charset=utf-8",
}


def guess_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in _TYPE_OVERRIDES:
        return _TYPE_OVERRIDES[ext]
    return mimetypes.guess_type(path.name)[0] or "application/octet-stream"


def _parse_range(header: str, size: int) -> tuple[int, int] | None:
    """Single byte range -> (start, end) inclusive; None if unsatisfiable/invalid."""
    m = re.fullmatch(r"\s*bytes=(\d*)-(\d*)\s*", header)
    if not m or (not m.group(1) and not m.group(2)) or size <= 0:
        return None
    if not m.group(1):  # suffix range: last n bytes
        n = int(m.group(2))
        if n <= 0:
            return None
        return max(0, size - n), size - 1
    start = int(m.group(1))
    end = int(m.group(2)) if m.group(2) else size - 1
    end = min(end, size - 1)
    if start > end or start >= size:
        return None
    return start, end


def file_response(req: Request, path: Path, content_type: str | None = None, max_age: int = 0) -> Response:
    try:
        if not path.is_file():
            raise HttpError(404, "Not found")
        size = path.stat().st_size
    except OSError:
        raise HttpError(404, "Not found")
    ctype = content_type or guess_type(path)
    cache = "no-store" if max_age == 0 else "private, max-age=" + str(max_age)
    headers = {"Accept-Ranges": "bytes", "Cache-Control": cache}
    start, end, status = 0, size - 1, 200
    range_header = req.headers.get("Range")
    if range_header:
        rng = _parse_range(range_header, size)
        if rng is None:
            return Response(status=416, body=b"", content_type=ctype,
                            headers={"Content-Range": f"bytes */{size}", "Accept-Ranges": "bytes"})
        start, end = rng
        status = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    length = max(0, end - start + 1)
    headers["Content-Length"] = str(length)

    def stream(write) -> None:
        with open(path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                write(chunk)
                remaining -= len(chunk)

    return Response(status=status, body=b"", content_type=ctype, headers=headers, stream=stream)


class Router:
    def __init__(self):
        self.routes: list[tuple[str, str, callable]] = []
        self.prefix_routes: list[tuple[str, callable]] = []

    def get(self, path: str):
        def dec(h):
            self.routes.append(("GET", path, h))
            return h
        return dec

    def post(self, path: str):
        def dec(h):
            self.routes.append(("POST", path, h))
            return h
        return dec

    def prefix_get(self, prefix: str):
        def dec(h):
            self.prefix_routes.append((prefix, h))
            return h
        return dec

    def include(self, other: Router) -> None:
        self.routes.extend(other.routes)
        self.prefix_routes.extend(other.prefix_routes)

    def resolve(self, method: str, path: str):
        for m, p, h in self.routes:
            if m == method and p == path:
                return h
        best = None
        best_len = -1
        for p, h in self.prefix_routes:
            if method == "GET" and path.startswith(p):
                if len(p) > best_len:
                    best = h
                    best_len = len(p)
        return best


class BBCHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = platform.system() != "Windows"
    # default backlog is 5: a grid requesting dozens of thumbnails at once would get connection resets
    request_queue_size = 128


MAX_BODY = 64 * 1024 * 1024
_CLIENT_GONE = (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)


def _same_secret(a: str | None, b: str) -> bool:
    if not a or not b:
        return False
    return hmac.compare_digest(a.encode("utf-8", "surrogateescape"), b.encode("utf-8"))


def make_handler_class(router: Router, ctx: AppContext, ui_dir: Path) -> type[BaseHTTPRequestHandler]:
    logger = logging.getLogger("bbc.http")
    ui_root = ui_dir.resolve()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "BagBridge"
        sys_version = ""

        def log_message(self, format, *args):  # noqa: A002 - stdlib signature
            logger.debug(format, *args)

        def do_GET(self):
            self._dispatch()

        def do_POST(self):
            self._dispatch()

        def do_HEAD(self):
            self._dispatch()

        # --- sending -------------------------------------------------------
        def _send(self, resp: Response) -> None:
            head_only = self.command == "HEAD"
            try:
                self.send_response(resp.status)
                for k, v in resp.headers.items():
                    self.send_header(k, v)
                self.send_header("Content-Type", resp.content_type)
                if resp.stream is not None:
                    if "Content-Length" not in resp.headers:
                        self.send_header("Connection", "close")
                        self.close_connection = True
                    self.end_headers()
                    if not head_only:
                        try:
                            resp.stream(self.wfile.write)
                        except _CLIENT_GONE:
                            self.close_connection = True
                        except Exception:
                            # headers already sent: we can only drop the connection
                            logger.exception("Streaming failed")
                            self.close_connection = True
                else:
                    self.send_header("Content-Length", str(len(resp.body)))
                    if self.close_connection:
                        self.send_header("Connection", "close")
                    self.end_headers()
                    if not head_only and resp.body:
                        self.wfile.write(resp.body)
            except _CLIENT_GONE:
                self.close_connection = True

        def _fail(self, status: int, message: str, close: bool = False) -> None:
            if close:
                self.close_connection = True
            self._send(error(status, message))

        # --- request pipeline ----------------------------------------------
        def _dispatch(self) -> None:
            try:
                self._handle()
            except _CLIENT_GONE:
                self.close_connection = True
            except Exception:
                logger.exception("Request handling failed")
                try:
                    self._fail(500, "Internal error", close=True)
                except Exception:
                    pass

        def _handle(self) -> None:
            port = ctx.port
            # 1. body
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                return self._fail(400, "Bad Content-Length", close=True)
            if length < 0:
                return self._fail(400, "Bad Content-Length", close=True)
            if length > MAX_BODY:
                return self._fail(413, "Payload too large", close=True)
            body = self.rfile.read(length) if length else b""

            parsed = urllib.parse.urlsplit(self.path)
            path = urllib.parse.unquote(parsed.path)
            query: dict[str, str] = {}
            for k, v in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True):
                query.setdefault(k, v)
            req = Request(self.command, path, query, self.headers, body, ctx)

            # 2. security (SPEC 5)
            if self.headers.get("Host", "") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
                return self._fail(403, "Forbidden")
            is_api = path.startswith("/api/")
            if is_api and not (self.command in ("GET", "HEAD") and path == "/api/health"):
                token = req.cookie("bbc_session") or self.headers.get("X-BBC-Token")
                if not _same_secret(token, ctx.token):
                    return self._fail(403, "Forbidden")
            if self.command == "POST":
                origin = self.headers.get("Origin")
                if origin and origin not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
                    return self._fail(403, "Forbidden")
                if not (self.headers.get("Content-Type") or "").lower().startswith("application/json"):
                    return self._fail(415, "Unsupported Media Type")

            # 3. token entry
            if self.command == "GET" and path in ("/", "/index.html") and _same_secret(query.get("t"), ctx.token):
                # keep every other query parameter (e.g. shell=mac), drop only the token
                rest = urllib.parse.urlencode([(k, v) for k, v in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True) if k != "t"])
                self.send_response(302)
                self.send_header("Location", "/" + ("?" + rest if rest else ""))
                self.send_header("Set-Cookie", f"bbc_session={ctx.token}; Path=/; HttpOnly; SameSite=Strict")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return None

            # 4. API routes
            if is_api:
                method = "GET" if self.command == "HEAD" else self.command
                handler = router.resolve(method, path)
                if handler is None:
                    return self._fail(404, "Not found")
                try:
                    resp = handler(req)
                except HttpError as e:
                    resp = error(e.status, e.message)
                except Exception as e:
                    logger.exception("Unhandled exception in %s %s", self.command, path)
                    resp = error(500, f"Internal error: {type(e).__name__}")
                return self._send(resp)

            # 5. static files
            if self.command not in ("GET", "HEAD"):
                return self._fail(405, "Method not allowed")
            rel = "index.html" if path in ("", "/") else path.lstrip("/")
            if "\x00" in rel:
                return self._fail(400, "Bad path")
            try:
                target = (ui_root / rel).resolve()
                target.relative_to(ui_root)
            except (ValueError, OSError):
                return self._fail(403, "Forbidden")
            if not target.is_file():
                return self._fail(404, "Not found")
            try:
                resp = file_response(req, target)
            except HttpError as e:
                return self._fail(e.status, e.message)
            resp.headers["Cache-Control"] = "no-store" if target.suffix.lower() == ".html" else "no-cache"
            return self._send(resp)

    return Handler
