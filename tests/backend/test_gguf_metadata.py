"""Tests for GGUF sampling metadata extraction and POST /api/models/sampling."""

import struct
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from backend.http import Request, Response
from backend.routes import models as models_routes
from backend.services import gguf_metadata


TYPE_UINT32 = 4
TYPE_INT32 = 5
TYPE_FLOAT32 = 6
TYPE_STRING = 8
TYPE_ARRAY = 9
TYPE_FLOAT64 = 12


def _pack_string(text: str, endian: str = "<") -> bytes:
    raw = text.encode("utf-8")
    return struct.pack(f"{endian}Q", len(raw)) + raw


def _pack_kv(key: str, value_type: int, value, endian: str = "<") -> bytes:
    out = _pack_string(key, endian) + struct.pack(f"{endian}I", value_type)
    if value_type == TYPE_UINT32:
        return out + struct.pack(f"{endian}I", value)
    if value_type == TYPE_INT32:
        return out + struct.pack(f"{endian}i", value)
    if value_type == TYPE_FLOAT32:
        return out + struct.pack(f"{endian}f", value)
    if value_type == TYPE_FLOAT64:
        return out + struct.pack(f"{endian}d", value)
    if value_type == TYPE_STRING:
        return out + _pack_string(value, endian)
    if value_type == TYPE_ARRAY:
        elem_type, items = value
        out += struct.pack(f"{endian}IQ", elem_type, len(items))
        if elem_type == TYPE_INT32:
            for item in items:
                out += struct.pack(f"{endian}i", item)
        elif elem_type == TYPE_STRING:
            for item in items:
                out += _pack_string(item, endian)
        else:
            raise ValueError(f"Unsupported test array element type: {elem_type}")
        return out
    raise ValueError(f"Unsupported test value type: {value_type}")


def _write_gguf(path: Path, kv_entries, version: int = 3, endian: str = "<") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    header = (
        b"GGUF"
        + struct.pack(f"{endian}IQQ", version, 0, len(kv_entries))
        + b"".join(_pack_kv(k, vt, v, endian) for k, vt, v in kv_entries)
    )
    path.write_bytes(header)
    return path


class _FakeResponse(Response):
    def __init__(self):
        self.status = None
        self.payload = None

    def json(self, data, status=200):
        self.status = status
        self.payload = data

    def error(self, message, status=400):
        self.status = status
        self.payload = {"error": message}


def _make_ctx(models_dir: Path):
    return SimpleNamespace(
        paths=SimpleNamespace(models=models_dir),
        services=SimpleNamespace(load_config=lambda: {}),
    )


class GgufMetadataServiceTests(unittest.TestCase):
    def test_extracts_sampling_metadata_and_normalizes_float32_precision(self):
        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp)
            _write_gguf(
                models_dir / "sub" / "nemochonk.gguf",
                [
                    ("general.architecture", TYPE_STRING, "nemochonk"),
                    # Include large-ish arrays before sampling keys to test skipping.
                    ("tokenizer.ggml.tokens", TYPE_ARRAY, (TYPE_STRING, ["a", "bb", "ccc"])),
                    ("tokenizer.ggml.token_type", TYPE_ARRAY, (TYPE_INT32, [1, 2, 3, 4])),
                    ("general.sampling.temp", TYPE_FLOAT32, 1.0),
                    ("general.sampling.top_p", TYPE_FLOAT32, 0.95),
                    ("general.sampling.min_p", TYPE_FLOAT32, 0.005),
                    ("general.sampling.top_k", TYPE_INT32, 40),
                    ("general.sampling.penalty_repeat", TYPE_FLOAT32, 1.1),
                    ("general.sampling.penalty_last_n", TYPE_INT32, 64),
                    ("general.sampling.penalty_present", TYPE_FLOAT32, -0.0),
                    ("general.sampling.mirostat", TYPE_UINT32, 2),
                    ("general.sampling.mirostat_tau", TYPE_FLOAT32, 5.0),
                    ("general.sampling.mirostat_eta", TYPE_FLOAT32, 0.1),
                    ("general.sampling.sequence", TYPE_STRING, "top_k;top_p;min_p;temperature"),
                    ("general.sampling.future_custom_key", TYPE_FLOAT32, 0.5),
                ],
            )

            result = gguf_metadata.detect_model_sampling(models_dir, "sub/nemochonk.gguf")
            self.assertTrue(result["found"])
            self.assertEqual(result["model"], "sub/nemochonk.gguf")
            self.assertEqual(result["resolved_model"], "sub/nemochonk.gguf")
            self.assertEqual(
                result["values"],
                {
                    "temperature": 1.0,
                    "top_p": 0.95,
                    "min_p": 0.005,
                    "top_k": 40,
                    "repeat_penalty": 1.1,
                    "repeat_last_n": 64,
                    "presence_penalty": 0.0,
                    "mirostat": "2",
                    "mirostat_ent": 5.0,
                    "mirostat_lr": 0.1,
                    "samplers": "top_k;top_p;min_p;temperature",
                },
            )
            self.assertEqual(result["unmapped_keys"], ["general.sampling.future_custom_key"])

    def test_supports_gguf_v2_and_empty_sampling_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp)
            _write_gguf(
                models_dir / "plain.gguf",
                [("general.architecture", TYPE_STRING, "llama")],
                version=2,
            )

            result = gguf_metadata.detect_model_sampling(models_dir, "plain.gguf")
            self.assertFalse(result["found"])
            self.assertEqual(result["values"], {})
            self.assertEqual(result["unmapped_keys"], [])

    def test_split_shard_resolves_first_shard_automatically(self):
        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp)
            _write_gguf(
                models_dir / "pack" / "model-00001-of-00002.gguf",
                [
                    ("split.no", TYPE_UINT32, 0),
                    ("general.sampling.temp", TYPE_FLOAT32, 1.0),
                    ("general.sampling.min_p", TYPE_FLOAT32, 0.005),
                ],
            )
            _write_gguf(
                models_dir / "pack" / "model-00002-of-00002.gguf",
                [("split.no", TYPE_UINT32, 1)],
            )

            result = gguf_metadata.detect_model_sampling(
                models_dir, "pack/model-00002-of-00002.gguf"
            )
            self.assertTrue(result["found"])
            self.assertEqual(result["model"], "pack/model-00002-of-00002.gguf")
            self.assertEqual(result["resolved_model"], "pack/model-00001-of-00002.gguf")
            self.assertEqual(result["values"], {"temperature": 1.0, "min_p": 0.005})

    def test_rejects_invalid_and_traversal_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp)
            for bad in ("", "   ", "../escape.gguf", "/abs/model.gguf", "C:\\abs\\model.gguf", "notes.txt"):
                with self.assertRaises(ValueError, msg=f"expected rejection for {bad!r}"):
                    gguf_metadata.resolve_model_path(models_dir, bad)

            with self.assertRaises(FileNotFoundError):
                gguf_metadata.resolve_model_path(models_dir, "missing.gguf")

    def test_rejects_corrupt_or_non_gguf_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp)
            (models_dir / "bad.gguf").write_bytes(b"NOT_A_GGUF_FILE_HEADER_1234567890")
            with self.assertRaises(gguf_metadata.GgufMetadataError):
                gguf_metadata.detect_model_sampling(models_dir, "bad.gguf")

            # Unsupported GGUF version 99
            (models_dir / "v99.gguf").write_bytes(b"GGUF" + struct.pack("<IQQ", 99, 0, 0))
            with self.assertRaises(gguf_metadata.GgufMetadataError):
                gguf_metadata.detect_model_sampling(models_dir, "v99.gguf")

            # Truncated KV payload
            (models_dir / "trunc.gguf").write_bytes(b"GGUF" + struct.pack("<IQQ", 3, 0, 1) + b"\x10\x00")
            with self.assertRaises(gguf_metadata.GgufMetadataError):
                gguf_metadata.detect_model_sampling(models_dir, "trunc.gguf")


class DetectModelSamplingRouteTests(unittest.TestCase):
    def test_route_returns_200_400_404_422(self):
        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp)
            _write_gguf(
                models_dir / "demo.gguf",
                [("general.sampling.min_p", TYPE_FLOAT32, 0.005)],
            )
            (models_dir / "corrupt.gguf").write_bytes(b"nope" * 10)
            ctx = _make_ctx(models_dir)

            res_ok = _FakeResponse()
            models_routes.detect_model_sampling(
                Request(method="POST", path="/api/models/sampling", query={}, headers={}, body={"model": "demo.gguf"}),
                res_ok,
                ctx,
            )
            self.assertEqual(res_ok.status, 200)
            self.assertEqual(res_ok.payload["found"], True)
            self.assertEqual(res_ok.payload["values"], {"min_p": 0.005})

            res_bad = _FakeResponse()
            models_routes.detect_model_sampling(
                Request(method="POST", path="/api/models/sampling", query={}, headers={}, body={"model": "../nope.gguf"}),
                res_bad,
                ctx,
            )
            self.assertEqual(res_bad.status, 400)

            res_missing = _FakeResponse()
            models_routes.detect_model_sampling(
                Request(method="POST", path="/api/models/sampling", query={}, headers={}, body={"model": "missing.gguf"}),
                res_missing,
                ctx,
            )
            self.assertEqual(res_missing.status, 404)

            res_corrupt = _FakeResponse()
            models_routes.detect_model_sampling(
                Request(method="POST", path="/api/models/sampling", query={}, headers={}, body={"model": "corrupt.gguf"}),
                res_corrupt,
                ctx,
            )
            self.assertEqual(res_corrupt.status, 422)


if __name__ == "__main__":
    unittest.main()
