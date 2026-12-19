"""Model file API routes."""

import sys

from backend.http import sanitize_error
from backend.services import gguf_metadata, hf_download, model_dir


# Keep the legacy projector folder hidden for existing installations.
MMPROJ_DIR_NAME = "mmproj"


def _iter_gguf_files(models_dir):
    """Yield .gguf files under ``models_dir``, recursively.

    Symlinks are followed, since linking a large model or a whole folder of them
    into ``models/`` is a normal way to avoid copying gigabytes. Each directory is
    visited at most once by resolved path, so a link cycle cannot hang the route.

    Files are yielded unresolved on purpose: the caller names them by their path
    relative to ``models/``, which is what the user sees in the folder and what
    ``-m models/<name>`` needs. Naming them by their resolved target would put a
    symlinked model outside ``models/`` and drop it from the list entirely.
    """
    seen_dirs = set()
    stack = [(models_dir, True)]
    while stack:
        current, is_root = stack.pop()
        try:
            resolved = current.resolve()
            if resolved in seen_dirs:
                continue
            seen_dirs.add(resolved)
            entries = list(current.iterdir())
        except OSError:
            continue

        for entry in entries:
            try:
                if entry.is_dir():
                    if is_root and entry.name.lower() == MMPROJ_DIR_NAME:
                        continue
                    stack.append((entry, False))
                elif (
                    entry.is_file()
                    and entry.suffix.lower() == ".gguf"
                    and not hf_download.is_mmproj_filename(entry.name)
                ):
                    yield entry
            except OSError:
                # A broken or unreadable link is simply not a model.
                continue


def list_models(request, response, ctx):
    try:
        models_dir = model_dir.get_models_dir(ctx)
    except ValueError as exc:
        response.error(str(exc), 409)
        return

    found = []
    for path in _iter_gguf_files(models_dir):
        try:
            size_mb = path.stat().st_size / (1024 * 1024)
        except OSError:
            continue
        found.append(
            {
                "name": path.relative_to(models_dir).as_posix(),
                "size_mb": round(size_mb, 2),
            }
        )

    response.json(sorted(found, key=lambda item: item["name"].lower()))


def detect_model_sampling(request, response, ctx):
    body = request.body
    if not isinstance(body, dict):
        response.error("Request body must be a JSON object.", 400)
        return

    model_name = body.get("model")
    if not isinstance(model_name, str) or not model_name.strip():
        response.error("Select a local GGUF model first.", 400)
        return

    try:
        models_dir = model_dir.get_models_dir(ctx)
    except ValueError as exc:
        response.error(str(exc), 409)
        return

    try:
        result = gguf_metadata.detect_model_sampling(models_dir, model_name)
    except gguf_metadata.GgufMetadataError as exc:
        response.error(str(exc), 422)
        return
    except FileNotFoundError as exc:
        response.error(str(exc), 404)
        return
    except ValueError as exc:
        response.error(str(exc), 400)
        return
    except Exception as exc:
        print(f"Error inspecting GGUF sampling metadata for {model_name!r}: {exc}", file=sys.stderr)
        response.error(sanitize_error(exc, 500), 500)
        return

    response.json(result)
