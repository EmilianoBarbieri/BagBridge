from __future__ import annotations

import copy
import datetime
import json
import logging
import os
import platform
import sys
import threading
from logging.handlers import RotatingFileHandler
from pathlib import Path
from bbc import APP_NAME

PREF_DEFAULTS: dict = {
    "language": "it",
    "theme": "dark",
    "favorites": [],
    "recentPaths": [],
    "lastPath": "",
    "showHidden": False,
    "syncOsLabels": True,
    # phase 4
    "embedXmp": True,          # write XMP inside JPG/PNG/WebP losslessly (2.x behaviour)
    "thumbCacheMB": 2048,
    "renamePresets": [],
    # phase 6
    "devStyles": [],
    "openWithApps": [],
    "rawBaseProfile": "camera",      # untouched RAWs: "camera" (match the camera JPEG) or "standard"
}

def data_dirs() -> tuple[Path, Path]:
    env_dir = os.environ.get("BBC_DATA_DIR")
    if env_dir:
        data_dir = Path(env_dir).resolve()
        cache_dir = (data_dir / "cache").resolve()
    else:
        system = platform.system()
        if system == "Darwin":
            data_dir = Path.home() / "Library" / "Application Support" / APP_NAME
            cache_dir = Path.home() / "Library" / "Caches" / APP_NAME
        elif system == "Windows":
            local_app_data = os.environ.get("LOCALAPPDATA")
            if local_app_data:
                data_dir = Path(local_app_data) / APP_NAME
            else:
                data_dir = Path.home() / APP_NAME
            cache_dir = data_dir / "cache"
        else:
            data_dir = Path.home() / ".config" / APP_NAME
            cache_dir = Path.home() / ".cache" / APP_NAME

    data_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)
    return data_dir.resolve(), cache_dir.resolve()

class JsonStore:
    def __init__(self, path: Path, defaults: dict | None = None, max_bytes: int = 2 * 1024 * 1024):
        self._path = path.resolve()
        self._defaults = copy.deepcopy(defaults) if defaults else {}
        self._max_bytes = max_bytes
        self._lock = threading.RLock()
        self._data: dict = {}
        self._load()

    def _load(self) -> None:
        with self._lock:
            if self._path.exists():
                try:
                    with open(self._path, "r", encoding="utf-8") as f:
                        loaded = json.load(f)
                    if not isinstance(loaded, dict):
                        raise ValueError("not a dict")
                    merged = copy.deepcopy(self._defaults)
                    merged.update(loaded)
                    self._data = merged
                    return
                except (json.JSONDecodeError, ValueError, OSError):
                    ts = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
                    corrupt_name = f"{self._path.stem}.corrupt-{ts}{self._path.suffix}"
                    try:
                        os.replace(self._path, self._path.with_name(corrupt_name))
                    except OSError:
                        pass
                    logging.getLogger("bbc.config").warning("Corrupt store %s, resetting to defaults.", self._path)
                    self._data = copy.deepcopy(self._defaults)
            else:
                self._data = copy.deepcopy(self._defaults)

    def get(self, key: str, default=None):
        with self._lock:
            return copy.deepcopy(self._data.get(key, default))

    def all(self) -> dict:
        with self._lock:
            return copy.deepcopy(self._data)

    def set(self, key: str, value) -> None:
        with self._lock:
            try:
                json.dumps(value, ensure_ascii=False)
            except (TypeError, ValueError) as e:
                raise ValueError(f"non-serializable value for {key}") from e
            new = dict(self._data)
            new[key] = copy.deepcopy(value)
            self._commit(new)

    def update(self, patch: dict) -> dict:
        with self._lock:
            for k, v in patch.items():
                try:
                    json.dumps(v, ensure_ascii=False)
                except (TypeError, ValueError) as e:
                    raise ValueError(f"non-serializable value for {k}") from e
            new = dict(self._data)
            new.update(copy.deepcopy(patch))
            self._commit(new)
            return copy.deepcopy(self._data)

    def replace(self, data: dict) -> dict:
        with self._lock:
            for k, v in data.items():
                try:
                    json.dumps(v, ensure_ascii=False)
                except (TypeError, ValueError) as e:
                    raise ValueError(f"non-serializable value for {k}") from e
            merged = copy.deepcopy(self._defaults)
            merged.update(copy.deepcopy(data))
            self._commit(merged)
            return copy.deepcopy(self._data)

    def register_defaults(self, defaults: dict) -> None:
        with self._lock:
            self._defaults.update(defaults)
            for k, v in defaults.items():
                if k not in self._data:
                    self._data[k] = copy.deepcopy(v)

    def _commit(self, new_data: dict) -> None:
        """Write new_data to disk first; only on success it becomes the in-memory state."""
        self._save(new_data)
        self._data = new_data

    def _save(self, data: dict | None = None) -> None:
        content = json.dumps(self._data if data is None else data, ensure_ascii=False, indent=2)
        if len(content.encode("utf-8")) > self._max_bytes:
            raise ValueError("settings too large")
        tmp_path = Path(str(self._path) + ".tmp")
        with open(tmp_path, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, self._path)

class Prefs(JsonStore):
    def __init__(self, path: Path):
        super().__init__(path, defaults=copy.deepcopy(PREF_DEFAULTS))

    def update_known(self, patch: dict) -> dict:
        with self._lock:
            if not isinstance(patch, dict):
                raise ValueError("invalid preferences")
            known_keys = set(self._defaults.keys())
            for k in patch:
                if k not in known_keys:
                    raise ValueError(f"invalid preference: {k}")
            filtered = dict(patch)

            for k, v in filtered.items():
                default_val = self._defaults[k]
                if isinstance(default_val, bool):
                    if not isinstance(v, bool):
                        raise ValueError(f"invalid preference: {k}")
                elif isinstance(default_val, int):
                    if isinstance(v, bool) or not isinstance(v, int):
                        raise ValueError(f"invalid preference: {k}")
                elif isinstance(default_val, str):
                    if not isinstance(v, str):
                        raise ValueError(f"invalid preference: {k}")
                elif isinstance(default_val, list):
                    if not isinstance(v, list):
                        raise ValueError(f"invalid preference: {k}")
                else:
                    try:
                        json.dumps(v, ensure_ascii=False)
                    except (TypeError, ValueError) as e:
                        raise ValueError(f"invalid preference: {k}") from e

            lang = filtered.get("language")
            if lang is not None and lang not in ("it", "en"):
                raise ValueError("invalid preference: language")
            theme = filtered.get("theme")
            if theme is not None and theme not in ("dark", "light"):
                raise ValueError("invalid preference: theme")

            new = dict(self._data)
            new.update(copy.deepcopy(filtered))
            self._commit(new)
            return copy.deepcopy(self._data)

    def add_recent(self, path_str: str) -> None:
        with self._lock:
            recent = list(self._data.get("recentPaths", []))
            if platform.system() == "Windows":
                recent = [p for p in recent if p.lower() != path_str.lower()]
            else:
                recent = [p for p in recent if p != path_str]
            recent.insert(0, path_str)
            if len(recent) > 12:
                recent = recent[:12]
            new = dict(self._data)
            new["recentPaths"] = recent
            new["lastPath"] = path_str
            self._commit(new)

def setup_logging(data_dir: Path, level: int = logging.INFO) -> None:
    logger = logging.getLogger("bbc")
    if logger.handlers:
        return
    logger.setLevel(level)
    logger.propagate = False
    
    logs_dir = data_dir / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_file = logs_dir / "bbc.log"
    
    file_handler = RotatingFileHandler(
        log_file, maxBytes=1_048_576, backupCount=3, encoding="utf-8"
    )
    file_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger.addHandler(file_handler)
    
    stream_handler = logging.StreamHandler(sys.stderr)
    stream_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger.addHandler(stream_handler)

class AppContext:
    def __init__(self, data_dir: Path, cache_dir: Path):
        self.data_dir = data_dir
        self.cache_dir = cache_dir
        self.prefs = Prefs(data_dir / "prefs.json")
        self.ui_state = JsonStore(data_dir / "ui_state.json", defaults={})
        self.port: int = 0
        self.token: str = ""
        self.lifetime: object | None = None
