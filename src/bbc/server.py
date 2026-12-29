from __future__ import annotations

import http.client
import logging
import os
import platform
import secrets
import socket
import threading
import time
from pathlib import Path

from bbc import APP_NAME, DEFAULT_PORT, VERSION
from bbc.config import AppContext, data_dirs, setup_logging
from bbc.http_core import BBCHTTPServer, Router, make_handler_class
from bbc.lifetime import Lifetime

logger = logging.getLogger("bbc.server")

UI_DIR: Path = Path(__file__).resolve().parent.parent / "ui"

def build_router() -> Router:
    from bbc.api_develop import router as develop_router
    from bbc.api_lens import router as lens_router
    from bbc.api_masks import router as masks_router
    from bbc.api_ai import router as ai_router
    from bbc.api_tether import router as tether_router
    from bbc.api_merge import router as merge_router
    from bbc.api_styles import router as styles_router
    from bbc.api_openwith import router as openwith_router
    from bbc.api_library import router as library_router
    from bbc.api_system import router as system_router
    from bbc.api_clipboard import router as clipboard_router
    r = Router()
    r.include(system_router)
    r.include(library_router)
    r.include(develop_router)
    r.include(lens_router)
    r.include(masks_router)
    r.include(ai_router)
    r.include(tether_router)
    r.include(merge_router)
    r.include(styles_router)
    r.include(openwith_router)
    r.include(clipboard_router)
    return r

def find_port(preferred: int) -> int:
    for p in [preferred] + list(range(preferred + 1, preferred + 10)) + [0]:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                # SO_REUSEADDR on Windows would let us "bind" a port that is in use
                if platform.system() != "Windows":
                    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                s.bind(("127.0.0.1", p))
                return s.getsockname()[1]
        except OSError:
            continue
    raise RuntimeError("Could not find an available port")

def _shutdown(server: BBCHTTPServer) -> None:
    server.shutdown()
    server.server_close()
    logging.shutdown()
    os._exit(0)

def start_server(port: int = DEFAULT_PORT, mode: str = "serve") -> tuple[BBCHTTPServer, AppContext]:
    data_dir, cache_dir = data_dirs()
    setup_logging(data_dir)
    ctx = AppContext(data_dir, cache_dir)
    ctx.token = secrets.token_hex(16)

    server_port = find_port(port)
    try:
        server = BBCHTTPServer(("127.0.0.1", server_port), make_handler_class(build_router(), ctx, UI_DIR))
    except OSError:
        server = BBCHTTPServer(("127.0.0.1", 0), make_handler_class(build_router(), ctx, UI_DIR))
    
    ctx.port = server.server_address[1]

    server_thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True)
    server_thread.start()

    # Readiness check
    ready = False
    start_wait = time.monotonic()
    while time.monotonic() - start_wait < 5.0:
        conn = http.client.HTTPConnection("127.0.0.1", ctx.port, timeout=1.0)
        try:
            conn.request("GET", "/api/health", headers={"Host": f"127.0.0.1:{ctx.port}"})
            resp = conn.getresponse()
            resp.read()
            if resp.status == 200:
                ready = True
                break
        except (OSError, http.client.HTTPException):
            pass
        finally:
            conn.close()
        time.sleep(0.1)
    
    if not ready:
        raise RuntimeError("Server failed to become ready within 5 seconds")

    def on_exit() -> None:
        tether = getattr(ctx, "tether", None)
        if tether is not None:                        # close the camera session cleanly (remote mode off etc.)
            threading.Thread(target=tether.disconnect, daemon=True).start()
        shutdown_thread = threading.Thread(target=_shutdown, args=(server,), daemon=True)
        shutdown_thread.start()
        timer = threading.Timer(1.5, os._exit, args=(0,))
        timer.daemon = True
        timer.start()

    ctx.lifetime = Lifetime(mode, on_exit)
    ctx.lifetime.start()

    arch = platform.machine()
    ver = platform.python_version()
    logger.info(APP_NAME + " %s on 127.0.0.1:%d (%s %s, Python %s)", VERSION, ctx.port, platform.system(), arch, ver)

    return server, ctx
