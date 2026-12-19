"""Minimal stdlib GGUF header reader for extracting embedded sampling metadata."""

from __future__ import annotations

import math
import os
import re
import struct
from pathlib import Path, PureWindowsPath
from typing import Any


GGUF_MAGIC = b"GGUF"
SUPPORTED_GGUF_VERSIONS = (2, 3)

# Guard rails against malformed or hostile files while comfortably accommodating
# large real-world vocabularies and metadata tables.
MAX_KV_COUNT = 65_536
MAX_KEY_BYTES = 4_096
MAX_STRING_VALUE_BYTES = 16_384
MAX_ARRAY_ELEMENTS = 10_000_000
MAX_ARRAY_DEPTH = 4

# GGUF value type tags (gguf.h: gguf_type).
_TYPE_UINT8 = 0
_TYPE_INT8 = 1
_TYPE_UINT16 = 2
_TYPE_INT16 = 3
_TYPE_UINT32 = 4
_TYPE_INT32 = 5
_TYPE_FLOAT32 = 6
_TYPE_BOOL = 7
_TYPE_STRING = 8
_TYPE_ARRAY = 9
_TYPE_UINT64 = 10
_TYPE_INT64 = 11
_TYPE_FLOAT64 = 12

_SCALAR_FORMATS = {
    _TYPE_UINT8: ("B", 1),
    _TYPE_INT8: ("b", 1),
    _TYPE_UINT16: ("H", 2),
    _TYPE_INT16: ("h", 2),
    _TYPE_UINT32: ("I", 4),
    _TYPE_INT32: ("i", 4),
    _TYPE_FLOAT32: ("f", 4),
    _TYPE_BOOL: ("?", 1),
    _TYPE_UINT64: ("Q", 8),
    _TYPE_INT64: ("q", 8),
    _TYPE_FLOAT64: ("d", 8),
}

# Upstream llama.cpp general.sampling.* keys -> LLama-GUI flag IDs and expected kind.
GGUF_SAMPLING_KEY_MAP = {
    "general.sampling.temp": ("temperature", "float"),
    "general.sampling.top_k": ("top_k", "int"),
    "general.sampling.top_p": ("top_p", "float"),
    "general.sampling.min_p": ("min_p", "float"),
    "general.sampling.xtc_probability": ("xtc_probability", "float"),
    "general.sampling.xtc_threshold": ("xtc_threshold", "float"),
    "general.sampling.typical_p": ("typical_p", "float"),
    "general.sampling.penalty_last_n": ("repeat_last_n", "int"),
    "general.sampling.penalty_repeat": ("repeat_penalty", "float"),
    "general.sampling.penalty_present": ("presence_penalty", "float"),
    "general.sampling.penalty_freq": ("frequency_penalty", "float"),
    "general.sampling.mirostat": ("mirostat", "mirostat"),
    "general.sampling.mirostat_tau": ("mirostat_ent", "float"),
    "general.sampling.mirostat_eta": ("mirostat_lr", "float"),
    "general.sampling.sequence": ("samplers", "str"),
}

_SPLIT_FILENAME_RE = re.compile(r"^(.*-)(\d{5})(-of-\d{5}\.gguf)$", re.IGNORECASE)


class GgufMetadataError(ValueError):
    """Raised when a file is not a readable GGUF v2/v3 file."""


def _read_exact(fh, size: int) -> bytes:
    data = fh.read(size)
    if len(data) != size:
        raise GgufMetadataError("Unexpected end of GGUF file while reading metadata.")
    return data


def _skip_bytes(fh, count: int, file_size: int) -> None:
    if count < 0:
        raise GgufMetadataError("Invalid negative length in GGUF metadata.")
    target = fh.tell() + count
    if target > file_size:
        raise GgufMetadataError("GGUF metadata entry exceeds file size.")
    fh.seek(target, os.SEEK_SET)


def _read_string(fh, endian: str, file_size: int, max_bytes: int, decode: bool = True) -> str | None:
    length = struct.unpack(f"{endian}Q", _read_exact(fh, 8))[0]
    if not decode or length > max_bytes:
        _skip_bytes(fh, length, file_size)
        return None
    raw = _read_exact(fh, length)
    return raw.decode("utf-8", errors="replace")


def _skip_array(fh, endian: str, file_size: int, depth: int = 0) -> None:
    if depth >= MAX_ARRAY_DEPTH:
        raise GgufMetadataError("GGUF metadata array nesting depth exceeded.")
    elem_type, count = struct.unpack(f"{endian}IQ", _read_exact(fh, 12))
    if count > MAX_ARRAY_ELEMENTS:
        raise GgufMetadataError("GGUF metadata array element count exceeded.")
    if elem_type in _SCALAR_FORMATS:
        _, elem_size = _SCALAR_FORMATS[elem_type]
        _skip_bytes(fh, elem_size * count, file_size)
        return
    if elem_type == _TYPE_STRING:
        for _ in range(count):
            length = struct.unpack(f"{endian}Q", _read_exact(fh, 8))[0]
            _skip_bytes(fh, length, file_size)
        return
    if elem_type == _TYPE_ARRAY:
        for _ in range(count):
            _skip_array(fh, endian, file_size, depth + 1)
        return
    raise GgufMetadataError(f"Unsupported GGUF array element type: {elem_type}")


def _read_kv_value(fh, endian: str, value_type: int, file_size: int, capture: bool) -> Any:
    if value_type in _SCALAR_FORMATS:
        fmt, size = _SCALAR_FORMATS[value_type]
        if not capture:
            _skip_bytes(fh, size, file_size)
            return None
        return struct.unpack(f"{endian}{fmt}", _read_exact(fh, size))[0]
    if value_type == _TYPE_STRING:
        return _read_string(fh, endian, file_size, MAX_STRING_VALUE_BYTES, decode=capture)
    if value_type == _TYPE_ARRAY:
        _skip_array(fh, endian, file_size)
        return None
    raise GgufMetadataError(f"Unsupported GGUF metadata value type: {value_type}")


def _normalize_float(value: Any, is_float32: bool) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    num = float(value)
    if not math.isfinite(num):
        return None
    # GGUF stores sampling floats as IEEE-754 float32, where e.g. 0.005 unpacks
    # as 0.004999999888241291 and 0.95 as 0.949999988079071. Formatting at 6
    # significant digits recovers exact human decimal intent without losing
    # meaningful float32 precision.
    cleaned = float(f"{num:.6g}") if is_float32 else float(f"{num:.12g}")
    return 0.0 if cleaned == 0 else cleaned


def _normalize_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return int(value)
    return None


def _map_sampling_value(value: Any, value_type: int, kind: str) -> Any:
    if kind == "float":
        return _normalize_float(value, is_float32=(value_type == _TYPE_FLOAT32))
    if kind == "int":
        return _normalize_int(value)
    if kind == "mirostat":
        num = _normalize_int(value)
        if num in (0, 1, 2):
            return str(num)
        return None
    if kind == "str":
        if isinstance(value, str):
            text = value.strip()
            return text if text else None
        return None
    return None


def read_gguf_sampling_metadata(path: Path) -> dict[str, Any]:
    """Read `general.sampling.*` metadata from a single GGUF file header."""
    try:
        file_size = path.stat().st_size
    except OSError as exc:
        raise FileNotFoundError(f"Model file not found: {path.name}") from exc

    if file_size < 24:
        raise GgufMetadataError("File is too small to be a valid GGUF model.")

    with path.open("rb") as fh:
        magic = _read_exact(fh, 4)
        if magic != GGUF_MAGIC:
            raise GgufMetadataError("File does not have a valid GGUF header.")

        ver_bytes = _read_exact(fh, 4)
        endian = "<"
        version = struct.unpack("<I", ver_bytes)[0]
        if version not in SUPPORTED_GGUF_VERSIONS:
            swapped = struct.unpack(">I", ver_bytes)[0]
            if swapped in SUPPORTED_GGUF_VERSIONS:
                endian = ">"
                version = swapped
            else:
                raise GgufMetadataError(f"Unsupported GGUF version: {version}")

        _tensor_count, kv_count = struct.unpack(f"{endian}QQ", _read_exact(fh, 16))
        if kv_count > MAX_KV_COUNT:
            raise GgufMetadataError("GGUF metadata entry count exceeds supported limit.")

        values: dict[str, Any] = {}
        unmapped_keys: list[str] = []
        split_no: int | None = None

        for _ in range(kv_count):
            key = _read_string(fh, endian, file_size, MAX_KEY_BYTES, decode=True)
            value_type = struct.unpack(f"{endian}I", _read_exact(fh, 4))[0]
            want_sampling = bool(key and key.startswith("general.sampling."))
            want_split = key == "split.no"
            raw_value = _read_kv_value(
                fh, endian, value_type, file_size, capture=(want_sampling or want_split)
            )
            if want_split:
                split_no = _normalize_int(raw_value)
                continue
            if not want_sampling:
                continue

            mapping = GGUF_SAMPLING_KEY_MAP.get(key)
            if not mapping:
                unmapped_keys.append(key)
                continue
            flag_id, kind = mapping
            mapped = _map_sampling_value(raw_value, value_type, kind)
            if mapped is not None:
                values[flag_id] = mapped

    return {
        "values": values,
        "unmapped_keys": unmapped_keys,
        "split_no": split_no,
    }


def resolve_model_path(models_dir: Path, model_name: Any) -> tuple[Path, str]:
    """Validate a model name relative to `models_dir` and return `(path, rel_posix)`."""
    if not isinstance(model_name, str):
        raise ValueError("Select a local GGUF model first.")
    raw = model_name.strip()
    if not raw or "\x00" in raw:
        raise ValueError("Invalid model path.")

    normalized = raw.replace("\\", "/")
    if (
        normalized.startswith("/")
        or PureWindowsPath(raw).is_absolute()
        or ":" in normalized.split("/", 1)[0]
    ):
        raise ValueError("Model path must be relative to the active models folder.")

    parts = [part for part in normalized.split("/") if part not in ("", ".")]
    if not parts or any(part == ".." for part in parts):
        raise ValueError("Model path must stay within the active models folder.")

    rel_posix = "/".join(parts)
    if not rel_posix.lower().endswith(".gguf"):
        raise ValueError("Only .gguf model files can be inspected.")

    candidate = models_dir.joinpath(*parts)
    try:
        # Guard purely lexical containment without resolving symlinks, matching
        # backend/routes/models.py where symlinked models inside models_dir are valid.
        models_norm = os.path.normcase(os.path.normpath(str(models_dir)))
        candidate_norm = os.path.normcase(os.path.normpath(str(candidate)))
        if os.path.commonpath([models_norm, candidate_norm]) != models_norm:
            raise ValueError("Model path must stay within the active models folder.")
    except ValueError as exc:
        raise ValueError("Model path must stay within the active models folder.") from exc

    if not candidate.exists() or not candidate.is_file():
        raise FileNotFoundError(f"Model file not found: {rel_posix}")

    return candidate, rel_posix


def _find_first_split_sibling(path: Path, rel_posix: str) -> tuple[Path, str] | None:
    match = _SPLIT_FILENAME_RE.match(path.name)
    if not match:
        return None
    shard_num = int(match.group(2))
    if shard_num <= 1:
        return None
    first_name = f"{match.group(1)}00001{match.group(3)}"
    first_path = path.with_name(first_name)
    if not first_path.exists() or not first_path.is_file():
        return None
    parent = rel_posix.rsplit("/", 1)[0] if "/" in rel_posix else ""
    first_rel = f"{parent}/{first_name}" if parent else first_name
    return first_path, first_rel


def detect_model_sampling(models_dir: Path, model_name: Any) -> dict[str, Any]:
    """Detect embedded GGUF sampling settings for a local model under `models_dir`."""
    model_path, rel_posix = resolve_model_path(models_dir, model_name)
    parsed = read_gguf_sampling_metadata(model_path)
    resolved_model = rel_posix

    # In split GGUFs, general.sampling.* metadata lives only on shard 1 (split.no == 0).
    if not parsed["values"]:
        split_no = parsed.get("split_no")
        if (split_no is not None and split_no > 0) or _SPLIT_FILENAME_RE.match(model_path.name):
            sibling = _find_first_split_sibling(model_path, rel_posix)
            if sibling is not None:
                first_path, first_rel = sibling
                first_parsed = read_gguf_sampling_metadata(first_path)
                if first_parsed["values"] or first_parsed["unmapped_keys"]:
                    parsed = first_parsed
                    resolved_model = first_rel

    return {
        "model": rel_posix,
        "resolved_model": resolved_model,
        "found": bool(parsed["values"]),
        "values": parsed["values"],
        "unmapped_keys": parsed["unmapped_keys"],
    }
