#!/usr/bin/env python3
"""
BagBridge — Motore Rinomina Batch stile Capture One.
Supporta:
  - Metodo "Testo e Token" (es. [Nome lavoro]_[Data scatto]_[Contatore])
  - Metodo "Trova e Sostituisci" (testo semplice o Regex, case-sensitive opzionale)
  - Controlli contatore (inizio, incremento, cifre zero-padding 1..6)
  - Trasformazione maiuscole/minuscole, spazi ed estensione
  - Anteprima live Prima -> Dopo con rilevamento collisioni
  - Applicazione atomica a 2 fasi (sicura anche per scambi incrociati 001<->002)
  - Sincronizzazione automatica sidecar .xmp
  - Annullamento completo (Undo 1 clic) dell'ultima rinomina batch
"""

from __future__ import annotations

import datetime as dt
import os
import re
import uuid
from pathlib import Path
from typing import Any

from metadata_engine import (
    LABEL_DEFS,
    invalidate_metadata_cache,
    read_exif_summary,
    read_item_metadata_cached,
)

INVALID_FS_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
LABEL_IT_MAP = {d["id"]: d["name"] for d in LABEL_DEFS}

DEFAULT_RENAME_PRESETS: list[dict[str, Any]] = [
    {
        "id": "c1_job_counter",
        "name": "Nome lavoro + Contatore (0001)",
        "builtin": True,
        "method": "tokens",
        "format": "{job_name}_{counter}",
        "counterStart": 1,
        "counterStep": 1,
        "counterDigits": 4,
        "caseMode": "keep",
        "spaceMode": "keep",
        "extCase": "keep",
    },
    {
        "id": "c1_date_job_counter",
        "name": "Data scatto + Nome lavoro + Contatore",
        "builtin": True,
        "method": "tokens",
        "format": "{exif_date}_{job_name}_{counter}",
        "counterStart": 1,
        "counterStep": 1,
        "counterDigits": 4,
        "caseMode": "keep",
        "spaceMode": "keep",
        "extCase": "lower",
    },
    {
        "id": "c1_date_name",
        "name": "Data scatto + Nome originale",
        "builtin": True,
        "method": "tokens",
        "format": "{exif_date}_{name}",
        "counterStart": 1,
        "counterStep": 1,
        "counterDigits": 3,
        "caseMode": "keep",
        "spaceMode": "keep",
        "extCase": "keep",
    },
    {
        "id": "c1_folder_counter",
        "name": "Nome cartella + Contatore (001)",
        "builtin": True,
        "method": "tokens",
        "format": "{folder}_{counter}",
        "counterStart": 1,
        "counterStep": 1,
        "counterDigits": 3,
        "caseMode": "keep",
        "spaceMode": "underscore",
        "extCase": "lower",
    },
    {
        "id": "c1_name_counter",
        "name": "Nome originale + Contatore",
        "builtin": True,
        "method": "tokens",
        "format": "{name}_{counter}",
        "counterStart": 1,
        "counterStep": 1,
        "counterDigits": 3,
        "caseMode": "keep",
        "spaceMode": "keep",
        "extCase": "keep",
    },
    {
        "id": "c1_find_replace",
        "name": "Trova e Sostituisci nel nome",
        "builtin": True,
        "method": "replace",
        "format": "{name}",
        "findText": "",
        "replaceText": "",
        "caseSensitive": False,
        "useRegex": False,
        "caseMode": "keep",
        "spaceMode": "keep",
        "extCase": "keep",
    },
]


def _sanitize_segment(text: str) -> str:
    cleaned = INVALID_FS_CHARS_RE.sub("_", str(text or ""))
    return cleaned.strip(" .")


def _parse_exif_datetime(exif: dict[str, Any], fallback_mtime: float) -> dt.datetime:
    raw = str(exif.get("dateTaken") or "").strip()
    if raw:
        # Formato EXIF standard: "2026:12:13 18:30:45" oppure ISO "2026-12-13T18:30:45"
        m = re.match(r"(\d{4})[:\-](\d{2})[:\-](\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?", raw)
        if m:
            try:
                return dt.datetime(
                    int(m.group(1)),
                    int(m.group(2)),
                    int(m.group(3)),
                    int(m.group(4) or 0),
                    int(m.group(5) or 0),
                    int(m.group(6) or 0),
                )
            except ValueError:
                pass
    return dt.datetime.fromtimestamp(fallback_mtime)


def _apply_case_and_spaces(text: str, case_mode: str, space_mode: str) -> str:
    out = text
    if space_mode == "underscore":
        out = re.sub(r"\s+", "_", out)
    elif space_mode == "dash":
        out = re.sub(r"\s+", "-", out)
    elif space_mode == "remove":
        out = re.sub(r"\s+", "", out)

    if case_mode == "lower":
        out = out.lower()
    elif case_mode == "upper":
        out = out.upper()
    elif case_mode == "title":
        out = out.title()
    return out


def _clean_empty_separators(text: str) -> str:
    # Evita prefissi/suffissi "__" o doppi separatori quando un token (es. job_name o camera) è vuoto
    out = re.sub(r"_{2,}", "_", text)
    out = re.sub(r"-{2,}", "-", out)
    out = re.sub(r"\s{2,}", " ", out)
    return out.strip("_- ")


def _needs_exif(fmt: str, sort_order: str) -> bool:
    if sort_order == "date":
        return True
    for tok in ("{exif_date}", "{year}", "{month}", "{day}", "{time}", "{camera}", "{iso}", "{focal}", "{aperture}"):
        if tok in fmt:
            return True
    return False


def _needs_meta(fmt: str) -> bool:
    return ("{rating}" in fmt) or ("{label}" in fmt)


def _find_sidecars_for(file_path: Path) -> list[tuple[Path, str]]:
    """
    Restituisce i sidecar XMP associati al file insieme alla loro forma:
      - "stem": foto.xmp (standard Adobe Bridge)
      - "full": foto.CR2.xmp
    """
    out: list[tuple[Path, str]] = []
    if not file_path.is_file():
        return out
    p_stem = file_path.with_suffix(".xmp")
    if p_stem.is_file() and p_stem != file_path:
        # Se ci sono RAW + JPG omonimi nella cartella non spostiamo il sidecar del RAW se rinominiamo solo il JPG?
        # Se esiste solo questo file o stiamo rinominando comunque il file, lo gestiamo in modo sicuro.
        out.append((p_stem, "stem"))
    p_full = Path(str(file_path) + ".xmp")
    if p_full.is_file() and p_full != p_stem:
        out.append((p_full, "full"))
    return out


def build_batch_rename_plan(paths: list[str], options: dict[str, Any]) -> dict[str, Any]:
    """Calcola l'anteprima completa Prima -> Dopo con controllo collisioni e validazione."""
    method = str(options.get("method") or "tokens").lower()
    fmt = str(options.get("format") or "{name}")
    job_name = str(options.get("jobName") or "").strip()
    find_text = str(options.get("findText") or "")
    replace_text = str(options.get("replaceText") or "")
    case_sensitive = bool(options.get("caseSensitive", False))
    use_regex = bool(options.get("useRegex", False))
    counter_start = int(options.get("counterStart", 1) or 0)
    counter_step = max(1, int(options.get("counterStep", 1) or 1))
    counter_digits = max(1, min(6, int(options.get("counterDigits", 4) or 4)))
    case_mode = str(options.get("caseMode") or "keep")
    space_mode = str(options.get("spaceMode") or "keep")
    ext_case = str(options.get("extCase") or "keep")
    sort_order = str(options.get("sortOrder") or "current")
    apply_replace_after = bool(options.get("applyReplaceAfter", False))

    need_exif = (method == "tokens" and _needs_exif(fmt, sort_order)) or (sort_order == "date")
    need_meta = method == "tokens" and _needs_meta(fmt)

    # Deduplica preservando l'ordine originale
    seen_p: set[str] = set()
    entries: list[dict[str, Any]] = []
    for raw in paths:
        p = Path(str(raw).strip().strip('"'))
        k = str(p).lower()
        if k in seen_p or not p.exists():
            continue
        seen_p.add(k)
        try:
            st = p.stat()
        except OSError:
            continue
        is_dir = p.is_dir()
        exif = read_exif_summary(p) if (need_exif and not is_dir) else {}
        dt_val = _parse_exif_datetime(exif, st.st_mtime)
        meta = read_item_metadata_cached(p) if need_meta else {}
        entries.append({
            "path": p,
            "isDir": is_dir,
            "mtime": st.st_mtime,
            "exif": exif,
            "dt": dt_val,
            "meta": meta,
        })

    if sort_order == "name":
        entries.sort(key=lambda e: e["path"].name.lower())
    elif sort_order == "date":
        entries.sort(key=lambda e: (e["dt"].timestamp(), e["path"].name.lower()))

    today_str = dt.datetime.now().strftime("%Y-%m-%d")
    regex_err = ""
    compiled_re = None
    if (method == "replace" or apply_replace_after) and find_text and use_regex:
        try:
            compiled_re = re.compile(find_text, 0 if case_sensitive else re.IGNORECASE)
        except re.error as exc:
            regex_err = f"Espressione regolare non valida: {exc}"

    selected_lower_by_parent: dict[str, set[str]] = {}
    for e in entries:
        par_key = str(e["path"].parent).lower()
        selected_lower_by_parent.setdefault(par_key, set()).add(e["path"].name.lower())

    existing_by_parent: dict[str, set[str]] = {}
    for par_key in selected_lower_by_parent:
        try:
            existing_by_parent[par_key] = {x.name.lower() for x in os.scandir(par_key)}
        except OSError:
            existing_by_parent[par_key] = set()

    plan_items: list[dict[str, Any]] = []
    new_target_counts: dict[str, int] = {}

    for idx, e in enumerate(entries):
        p: Path = e["path"]
        is_dir: bool = e["isDir"]
        old_name = p.name
        stem = old_name if is_dir else p.stem
        ext_with_dot = "" if is_dir else p.suffix
        ext_plain = ext_with_dot.lstrip(".")

        counter_val = counter_start + idx * counter_step
        counter_str = str(counter_val).zfill(counter_digits)
        dt_obj: dt.datetime = e["dt"]
        exif = e["exif"]
        meta = e["meta"]

        if method == "replace":
            new_stem = stem
            if find_text and not regex_err:
                if use_regex and compiled_re is not None:
                    new_stem = compiled_re.sub(replace_text, new_stem)
                elif case_sensitive:
                    new_stem = new_stem.replace(find_text, replace_text)
                else:
                    new_stem = re.sub(re.escape(find_text), lambda _m: replace_text, new_stem, flags=re.IGNORECASE)
        else:
            rating_num = int(meta.get("rating", 0) or 0)
            rating_str = "Rifiutato" if rating_num < 0 else (f"{rating_num}stelle" if rating_num > 0 else "0stelle")
            lbl_id = str(meta.get("label") or "")
            lbl_str = LABEL_IT_MAP.get(lbl_id, lbl_id)

            tok_values = {
                "name": stem,
                "job_name": job_name,
                "counter": counter_str,
                "folder": p.parent.name,
                "exif_date": dt_obj.strftime("%Y-%m-%d"),
                "date": dt_obj.strftime("%Y-%m-%d"),
                "year": dt_obj.strftime("%Y"),
                "month": dt_obj.strftime("%m"),
                "day": dt_obj.strftime("%d"),
                "time": dt_obj.strftime("%H-%M-%S"),
                "today": today_str,
                "rating": rating_str,
                "label": lbl_str,
                "camera": _sanitize_segment(str(exif.get("camera") or "")),
                "iso": f"ISO{exif['iso']}" if exif.get("iso") else "",
                "focal": _sanitize_segment(str(exif.get("focalLength") or "")),
                "aperture": _sanitize_segment(str(exif.get("aperture") or "")),
                "ext": ext_plain,
            }

            def _repl_tok(match: re.Match[str]) -> str:
                key = match.group(1).strip().lower()
                return tok_values.get(key, match.group(0))

            rendered = re.sub(r"\{([a-zA-Z0-9_]+)\}", _repl_tok, fmt)
            new_stem = _clean_empty_separators(rendered)

            if apply_replace_after and find_text and not regex_err:
                if use_regex and compiled_re is not None:
                    new_stem = compiled_re.sub(replace_text, new_stem)
                elif case_sensitive:
                    new_stem = new_stem.replace(find_text, replace_text)
                else:
                    new_stem = re.sub(re.escape(find_text), lambda _m: replace_text, new_stem, flags=re.IGNORECASE)

        new_stem = _apply_case_and_spaces(new_stem, case_mode, space_mode)
        new_stem = _sanitize_segment(new_stem)

        final_ext = ext_with_dot
        if final_ext:
            if ext_case == "lower":
                final_ext = final_ext.lower()
            elif ext_case == "upper":
                final_ext = final_ext.upper()

        # Se l'utente ha messo esplicitamente {ext} alla fine del formato, non duplicare l'estensione
        if not is_dir and "{ext}" in fmt and method == "tokens" and final_ext:
            if new_stem.lower().endswith("." + ext_plain.lower()):
                new_name = new_stem
            else:
                new_name = new_stem + final_ext
        else:
            new_name = new_stem + final_ext

        err = regex_err
        if not new_stem:
            err = "Nome risultante vuoto"

        new_path = p.parent / new_name
        dst_key = str(new_path).lower()
        new_target_counts[dst_key] = new_target_counts.get(dst_key, 0) + 1

        plan_items.append({
            "index": idx + 1,
            "oldPath": str(p),
            "oldName": old_name,
            "newPath": str(new_path),
            "newName": new_name,
            "isDir": is_dir,
            "unchanged": old_name == new_name,
            "conflict": False,
            "error": err,
        })

    # Controllo collisioni (duplicati dentro il batch o conflitto con file non selezionati nella cartella)
    conflict_count = 0
    changed_count = 0
    for item in plan_items:
        dst_key = item["newPath"].lower()
        p_old = Path(item["oldPath"])
        par_key = str(p_old.parent).lower()
        new_low = item["newName"].lower()

        if item["error"]:
            item["conflict"] = True
            conflict_count += 1
            continue

        if new_target_counts.get(dst_key, 0) > 1:
            item["conflict"] = True
            item["error"] = "Nome duplicato nel batch (aggiungi [Contatore])"
            conflict_count += 1
            continue

        if (not item["unchanged"]) and (new_low in existing_by_parent.get(par_key, set())):
            # Se il nome esiste già nella cartella MA non fa parte dei file che stiamo rinominando -> conflitto reale!
            if new_low not in selected_lower_by_parent.get(par_key, set()):
                item["conflict"] = True
                item["error"] = "Esiste già un file con questo nome nella cartella"
                conflict_count += 1
                continue

        if not item["unchanged"]:
            changed_count += 1

    return {
        "ok": True,
        "items": plan_items,
        "total": len(plan_items),
        "changed": changed_count,
        "conflicts": conflict_count,
        "canApply": (conflict_count == 0 and changed_count > 0),
        "regexError": regex_err,
    }


def execute_two_phase_rename(pairs: list[tuple[Path, Path]]) -> tuple[list[dict[str, str]], list[str]]:
    """
    Rinomina in sicurezza a 2 fasi (temp univoco -> destinazione finale) gestendo anche:
      - scambi incrociati (A->B e B->A)
      - cambio solo maiuscole/minuscole su NTFS/APFS (foto.jpg -> FOTO.jpg)
      - sidecar .xmp associati
    Restituisce (applied_records, errors).
    """
    active_pairs = [(src, dst) for src, dst in pairs if str(src) != str(dst) and src.exists()]
    if not active_pairs:
        return [], []

    batch_tag = uuid.uuid4().hex[:8]
    staged: list[dict[str, Any]] = []
    errors: list[str] = []

    # FASE 1: sposta ogni sorgente (e i suoi sidecar .xmp) su nome temporaneo univoco nella stessa cartella
    for idx, (src, dst) in enumerate(active_pairs):
        sidecars = _find_sidecars_for(src) if src.is_file() else []
        tmp_path = src.parent / f".bagbridge_ren_{batch_tag}_{idx:04d}_{src.name}"
        try:
            src.rename(tmp_path)
            sc_staged: list[tuple[Path, Path, Path]] = []
            for s_idx, (sc_src, sc_kind) in enumerate(sidecars):
                sc_dst = dst.with_suffix(".xmp") if sc_kind == "stem" else Path(str(dst) + ".xmp")
                sc_tmp = sc_src.parent / f".bagbridge_ren_sc_{batch_tag}_{idx:04d}_{s_idx}.xmp"
                try:
                    sc_src.rename(sc_tmp)
                    sc_staged.append((sc_src, sc_tmp, sc_dst))
                except OSError:
                    pass
            staged.append({"src": src, "tmp": tmp_path, "dst": dst, "sidecars": sc_staged})
        except OSError as exc:
            errors.append(f"{src.name}: {exc}")

    # FASE 2: sposta dai nomi temporanei ai nomi finali
    applied: list[dict[str, str]] = []
    for rec in staged:
        src: Path = rec["src"]
        tmp_path: Path = rec["tmp"]
        dst: Path = rec["dst"]
        try:
            tmp_path.rename(dst)
            for _sc_src, sc_tmp, sc_dst in rec["sidecars"]:
                try:
                    if sc_dst.exists() and sc_dst != sc_tmp:
                        sc_dst.unlink(missing_ok=True)
                    sc_tmp.rename(sc_dst)
                except OSError:
                    pass
            invalidate_metadata_cache(src)
            invalidate_metadata_cache(dst)
            try:
                from develop_engine import rename_develop_sidecar

                rename_develop_sidecar(src, dst)
            except Exception:
                pass
            applied.append({"oldPath": str(src), "newPath": str(dst)})
        except OSError as exc:
            # Rollback immediato del singolo elemento se fase 2 fallisce
            try:
                tmp_path.rename(src)
                for sc_src, sc_tmp, _sc_dst in rec["sidecars"]:
                    try:
                        sc_tmp.rename(sc_src)
                    except OSError:
                        pass
            except OSError:
                pass
            errors.append(f"{src.name} -> {dst.name}: {exc}")

    return applied, errors
