"""BagBridge 3 — batch rename (Capture One style): tokens, find/replace, counters, two-phase apply, undo.
(Qwen; companions, dates, aliases and validation fixed in review, see _dev/REVIEW_LOG.md.)"""
from __future__ import annotations

import datetime as dt
import json
import logging
import os
import re
import uuid
from pathlib import Path
from typing import Any

from bbc.engines import exif as exifmod, xmp, fileops
from bbc.engines.filetypes import natural_key

logger = logging.getLogger("bbc.rename")

BUILTIN_PRESETS: list[dict[str, Any]] = [
    {"id": "b_job_counter", "builtin": True, "method": "tokens", "format": "{job}_{counter}", "counterStart": 1, "counterStep": 1, "counterDigits": 4, "caseMode": "keep", "spaceMode": "keep", "extCase": "keep"},
    {"id": "b_date_job_counter", "builtin": True, "method": "tokens", "format": "{date}_{job}_{counter}", "counterStart": 1, "counterStep": 1, "counterDigits": 4, "caseMode": "keep", "spaceMode": "keep", "extCase": "lower"},
    {"id": "b_date_name", "builtin": True, "method": "tokens", "format": "{date}_{name}", "counterStart": 1, "counterStep": 1, "counterDigits": 3, "caseMode": "keep", "spaceMode": "keep", "extCase": "keep"},
    {"id": "b_folder_counter", "builtin": True, "method": "tokens", "format": "{folder}_{counter}", "counterStart": 1, "counterStep": 1, "counterDigits": 3, "caseMode": "keep", "spaceMode": "underscore", "extCase": "lower"},
    {"id": "b_name_counter", "builtin": True, "method": "tokens", "format": "{name}_{counter}", "counterStart": 1, "counterStep": 1, "counterDigits": 3, "caseMode": "keep", "spaceMode": "keep", "extCase": "keep"},
    {"id": "b_find_replace", "builtin": True, "method": "replace", "format": "{name}", "findText": "", "replaceText": "", "caseSensitive": False, "caseMode": "keep", "spaceMode": "keep", "extCase": "keep"},
]

_ALIASES = {"job_name": "job", "exif_date": "date"}
TOKENS = ["name","job","counter","folder","date","year","month","day","time","today","rating","label",
          "camera","lens","iso","focal","aperture","ext"]

def normalize_options(options: dict) -> dict:
    opts = dict(options or {})
    fmt = str(opts.get("format") or "{name}")
    for old, new in _ALIASES.items():                       # 2.x token names
        fmt = re.sub(r"\{" + old + r"\}", "{" + new + "}", fmt, flags=re.I)
    opts["format"] = fmt
    
    opts.setdefault("method", "tokens")
    opts.setdefault("format", "{name}")
    opts.setdefault("jobName", "")
    opts.setdefault("counterStart", 1)
    opts.setdefault("counterStep", 1)
    opts.setdefault("counterDigits", 4)
    opts.setdefault("findText", "")
    opts.setdefault("replaceText", "")
    opts.setdefault("caseSensitive", False)
    opts.setdefault("useRegex", False)
    opts.setdefault("applyReplaceAfter", False)
    opts.setdefault("caseMode", "keep")
    opts.setdefault("spaceMode", "keep")
    opts.setdefault("extCase", "keep")
    opts.setdefault("sortOrder", "current")
    opts.setdefault("labelNames", {})
    
    def _int(k, d):
        try:
            return int(opts.get(k, d))
        except (TypeError, ValueError):
            return d
    opts["counterStart"] = max(0, _int("counterStart", 1))
    opts["counterStep"] = max(1, min(1000, _int("counterStep", 1)))
    opts["counterDigits"] = max(1, min(6, _int("counterDigits", 4)))
    for k in ("caseSensitive", "useRegex", "applyReplaceAfter"):
        opts[k] = bool(opts.get(k))
    for k in ("jobName", "findText", "replaceText"):
        opts[k] = str(opts.get(k) or "")
    if opts.get("method") not in ("tokens", "replace"):
        opts["method"] = "tokens"
    if not isinstance(opts.get("labelNames"), dict):
        opts["labelNames"] = {}
    return opts

def _needs_exif(opts: dict) -> bool:
    fmt = opts.get("format", "{name}")
    sort = opts.get("sortOrder", "current")
    if sort == "captured": return True
    for t in ("camera","lens","iso","focal","aperture","date","year","month","day","time"):
        if "{" + t + "}" in fmt: return True
    return False

def _needs_meta(opts: dict) -> bool:
    fmt = opts.get("format", "{name}")
    for t in ("rating","label"):
        if "{" + t + "}" in fmt: return True
    return False

def _sanitize(text: str) -> str:
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', str(text or "")).strip(" .")

def _clean_sep(text: str) -> str:
    # empty tokens leave "__", "_-", "- _"...: keep the first separator of each run
    return re.sub(r"[_\-]+(?:\s*[_\-]+)*", lambda m: m.group()[0], text).strip("_- ")

def _compute_new_name(path: Path, opts: dict, exif_cache: dict, meta_cache: dict) -> tuple[str, str | None]:
    stem = path.stem if not path.is_dir() else path.name
    ext = path.suffix if not path.is_dir() else ""
    parent = path.parent.name
    
    exif = exif_cache.get(str(path)) if _needs_exif(opts) else {}
    meta = meta_cache.get(str(path)) if _needs_meta(opts) else {}
    
    dt_obj = None
    if exif and exif.get("captured"):
        try:
            dt_obj = dt.datetime.strptime(exif["captured"], "%Y-%m-%dT%H:%M:%S")
        except ValueError:
            dt_obj = None
    if dt_obj is None:
        try:
            dt_obj = dt.datetime.fromtimestamp(path.stat().st_mtime)
        except OSError:
            dt_obj = dt.datetime.now()
    exif = exif or {}
    meta = meta or {}
    
    rating = int(meta.get("rating", 0) or 0)
    rating_str = "R" if rating < 0 else str(max(0, rating))
    lbl_id = str(meta.get("label") or "")
    lbl_str = opts.get("labelNames", {}).get(lbl_id, lbl_id)
    
    iso_val = exif.get("iso")
    focal_val = exif.get("focal")
    aperture_val = exif.get("fnumber")
    
    tok = {
        "name": stem, "job": str(opts.get("jobName") or ""), "counter": str(opts["counterStart"] + opts["counterStep"] * opts.get("_idx", 0)).zfill(opts["counterDigits"]),
        "folder": parent, "date": dt_obj.strftime("%Y-%m-%d"), "year": dt_obj.strftime("%Y"), "month": dt_obj.strftime("%m"), "day": dt_obj.strftime("%d"),
        "time": dt_obj.strftime("%H-%M-%S"), "today": dt.datetime.now().strftime("%Y-%m-%d"),
        "rating": rating_str, "label": lbl_str,
        "camera": _sanitize(exif.get("camera") or ""), "lens": _sanitize(exif.get("lens") or ""),
        "iso": f"ISO{iso_val}" if iso_val else "", "focal": f"{int(focal_val)}mm" if focal_val and focal_val == int(focal_val) else f"{focal_val}mm" if focal_val else "",
        "aperture": f"f{aperture_val}" if aperture_val else "", "ext": ext.lstrip(".")
    }
    
    fmt = opts["format"]
    def _repl(m: re.Match) -> str:
        k = m.group(1).strip().lower()
        return tok.get(k, m.group(0))
    
    if opts["method"] == "replace":
        new_stem = stem
    else:
        new_stem = _clean_sep(re.sub(r"\{([a-zA-Z0-9_]+)\}", _repl, fmt))

    if opts["method"] == "replace" or opts["applyReplaceAfter"]:
        find_t = opts.get("findText", "")
        rep_t = opts.get("replaceText", "")
        if find_t:
            flags = 0 if opts["caseSensitive"] else re.IGNORECASE
            if opts["useRegex"]:
                try: new_stem = re.sub(find_t, rep_t, new_stem, flags=flags)
                except (re.error, IndexError): pass
            else:
                new_stem = new_stem.replace(find_t, rep_t) if opts["caseSensitive"] else re.sub(re.escape(find_t), lambda _m: rep_t, new_stem, flags=flags)
                
    if opts["caseMode"] == "lower": new_stem = new_stem.lower()
    elif opts["caseMode"] == "upper": new_stem = new_stem.upper()
    elif opts["caseMode"] == "title": new_stem = new_stem.title()
    
    if opts["spaceMode"] == "underscore": new_stem = re.sub(r"\s+", "_", new_stem)
    elif opts["spaceMode"] == "dash": new_stem = re.sub(r"\s+", "-", new_stem)
    elif opts["spaceMode"] == "remove": new_stem = re.sub(r"\s+", "", new_stem)
    
    new_stem = _sanitize(new_stem)
    if not new_stem:
        return "", "Empty name"

    if path.is_dir() or not ext:
        return new_stem, None
    if opts["extCase"] == "lower":
        ext = ext.lower()
    elif opts["extCase"] == "upper":
        ext = ext.upper()
    # {ext} written explicitly at the end of the format: do not add it twice
    if opts["method"] == "tokens" and "{ext}" in fmt and new_stem.lower().endswith("." + ext.lstrip(".").lower()):
        new_stem = new_stem[: -len(ext)]
    return new_stem + ext, None

def build_plan(paths: list[str], options: dict) -> dict:
    opts = normalize_options(options)
    seen: set[str] = set()
    entries: list[dict] = []
    for p in paths:
        k = str(Path(p).as_posix()).lower()
        if k in seen or not Path(p).exists(): continue
        seen.add(k)
        try: st = Path(p).stat()
        except OSError: continue
        entries.append({"path": Path(p), "isDir": Path(p).is_dir(), "mtime": st.st_mtime})
        
    if opts["sortOrder"] == "name":
        entries.sort(key=lambda e: natural_key(e["path"].name.lower()))
    elif opts["sortOrder"] == "captured":
        exif_cache = {}
        for e in entries:
            if not e["isDir"]:
                try: exif_cache[str(e["path"])] = exifmod.read_exif(e["path"])
                except Exception: pass
        entries.sort(key=lambda e: (exif_cache.get(str(e["path"]), {}).get("captured", "") or str(e["mtime"]), e["path"].name.lower()))
        
    exif_cache = {}
    meta_cache = {}
    if _needs_exif(opts):
        for e in entries:
            if not e["isDir"]:
                try: exif_cache[str(e["path"])] = exifmod.read_exif(e["path"])
                except Exception: pass
    if _needs_meta(opts):
        for e in entries:
            try: meta_cache[str(e["path"])] = xmp.read_item_metadata_cached(e["path"])
            except Exception: pass
            
    regex_err = ""
    if (opts["method"] == "replace" or opts["applyReplaceAfter"]) and opts.get("findText") and opts.get("useRegex"):
        try: re.compile(opts["findText"], 0 if opts["caseSensitive"] else re.IGNORECASE)
        except re.error as exc: regex_err = f"Invalid regular expression: {exc}"
        
    existing_by_parent: dict[str, set[str]] = {}
    for par in {str(e["path"].parent).lower() for e in entries}:
        try: existing_by_parent[par] = {x.name.lower() for x in os.scandir(next(str(e["path"].parent) for e in entries if str(e["path"].parent).lower() == par))}
        except Exception: existing_by_parent[par] = set()
        
    plan_items: list[dict] = []
    for idx, e in enumerate(entries):
        opts["_idx"] = idx
        new_name, err = _compute_new_name(e["path"], opts, exif_cache, meta_cache)
        if err:
            plan_items.append({"path": str(e["path"]), "oldName": e["path"].name, "newName": e["path"].name,
                               "status": "invalid", "message": err})
            continue
        status = "same" if new_name == e["path"].name else "ok"
        plan_items.append({"path": str(e["path"]), "oldName": e["path"].name, "newName": new_name,
                           "status": status, "message": ""})
    # names that will be free after the batch: old names of items really renamed away
    leaving: dict[str, set[str]] = {}
    targets: dict[str, int] = {}
    for it in plan_items:
        par = str(Path(it["path"]).parent).lower()
        if it["status"] == "ok" and it["newName"].lower() != it["oldName"].lower():
            leaving.setdefault(par, set()).add(it["oldName"].lower())
        if it["status"] != "invalid":
            key = par + "\0" + it["newName"].lower()
            targets[key] = targets.get(key, 0) + 1
    for it in plan_items:
        if it["status"] != "ok":
            continue
        par = str(Path(it["path"]).parent).lower()
        new_low = it["newName"].lower()
        if targets.get(par + "\0" + new_low, 0) > 1:
            it["status"], it["message"] = "conflict", "Duplicate name in batch"
        elif new_low != it["oldName"].lower() and new_low in existing_by_parent.get(par, set()) \
                and new_low not in leaving.get(par, set()):
            it["status"], it["message"] = "conflict", "A file with this name already exists"

    conflicts = sum(1 for i in plan_items if i["status"] == "conflict")
    changes = sum(1 for i in plan_items if i["status"] == "ok")
    
    return {"items": plan_items, "error": regex_err, "conflicts": conflicts, "changes": changes}

def _rename_with_companions(src: Path, dst: Path) -> None:
    """Rename src → dst and its companions (sidecars, BagBridge/ service files) with the fileops rules."""
    comps = fileops.companions(src)
    os.rename(src, dst)
    for comp, kind in comps:
        target = fileops._companion_target(comp, kind, src, dst)
        if target.exists():
            logger.warning("companion %s not renamed: %s exists", comp, target)
            continue
        try:
            os.rename(comp, target)
        except OSError as e:
            logger.warning("companion %s not renamed: %s", comp, e)

def apply_plan(paths: list[str], options: dict, undo_file: Path) -> dict:
    plan = build_plan(paths, options)
    if plan["error"] or plan["conflicts"]:
        return {"renamed": [], "errors": [{"path": "", "error": "Plan has conflicts"}]}
        
    pairs = [(Path(i["path"]), Path(i["path"]).parent / i["newName"]) for i in plan["items"] if i["status"] == "ok" and i["oldName"] != i["newName"]]
    if not pairs: return {"renamed": [], "errors": []}
    
    batch_tag = uuid.uuid4().hex[:8]
    staged: list[dict] = []
    errors: list[dict] = []
    
    for idx, (src, dst) in enumerate(pairs):
        tmp = src.parent / f".bbc-tmp-{batch_tag}-{idx:04d}-{src.name}"
        try:
            _rename_with_companions(src, tmp)
            staged.append({"src": src, "tmp": tmp, "dst": dst})
        except OSError as exc:
            errors.append({"path": str(src), "error": str(exc)})
            
    applied: list[dict] = []
    for rec in staged:
        try:
            _rename_with_companions(rec["tmp"], rec["dst"])
            applied.append({"src": str(rec["src"]), "dst": str(rec["dst"])})
        except OSError as exc:
            try: _rename_with_companions(rec["tmp"], rec["src"])
            except OSError: logger.error("could not restore %s from %s", rec["src"], rec["tmp"])
            errors.append({"path": str(rec["src"]), "error": str(exc)})
            
    if applied:
        undo_data = [{"src": a["dst"], "dst": a["src"]} for a in applied]
        tmp_undo = undo_file.with_suffix(".tmp")
        tmp_undo.write_text(json.dumps(undo_data, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp_undo, undo_file)
    xmp.invalidate()
    return {"renamed": applied, "errors": errors}

def undo_last(undo_file: Path) -> dict:
    if not undo_file.exists(): raise FileNotFoundError("No undo record")
    undo_data = json.loads(undo_file.read_text(encoding="utf-8"))
    if not undo_data: return {"renamed": [], "errors": []}
    
    pairs = [(Path(r["src"]), Path(r["dst"])) for r in undo_data]
    batch_tag = uuid.uuid4().hex[:8]
    staged: list[dict] = []
    errors: list[dict] = []
    
    for idx, (src, dst) in enumerate(pairs):
        tmp = src.parent / f".bbc-undo-{batch_tag}-{idx:04d}-{src.name}"
        try:
            _rename_with_companions(src, tmp)
            staged.append({"src": src, "tmp": tmp, "dst": dst})
        except OSError as exc:
            errors.append({"path": str(src), "error": str(exc)})
            
    applied: list[dict] = []
    for rec in staged:
        try:
            _rename_with_companions(rec["tmp"], rec["dst"])
            applied.append({"src": str(rec["src"]), "dst": str(rec["dst"])})
        except OSError as exc:
            try: _rename_with_companions(rec["tmp"], rec["src"])
            except OSError: logger.error("could not restore %s from %s", rec["src"], rec["tmp"])
            errors.append({"path": str(rec["src"]), "error": str(exc)})
            
    try: undo_file.unlink(missing_ok=True)
    except OSError: pass
    xmp.invalidate()
    return {"renamed": applied, "errors": errors}

def validate_preset(preset: dict) -> dict:
    pid = str(preset.get("id", ""))
    name = str(preset.get("name", ""))
    if not re.match(r"^[A-Za-z0-9_-]+$", pid) or len(pid) > 64 or pid.startswith("b_"):
        raise ValueError("invalid preset")
    if not name or len(name) > 80:
        raise ValueError("invalid preset")
        
    valid_keys = {"id", "name", "method", "format", "jobName", "counterStart", "counterStep", "counterDigits",
                  "findText", "replaceText", "caseSensitive", "useRegex", "applyReplaceAfter", "caseMode", "spaceMode", "extCase"}
    out = {"id": pid, "name": name, "builtin": False}
    for k, v in preset.items():
        if k in valid_keys: out[k] = v
    return out
