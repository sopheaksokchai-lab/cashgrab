#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import mimetypes
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


DEFAULT_SOURCE_FOLDER = Path(r"C:\Users\raych\OneDrive\Documents\filedump")
DEFAULT_WORKING_DIRECTORY = Path(r"C:\Users\raych\OneDrive\Documents\filedumpworkingdirectory")
TEMP_SUFFIXES = {".crdownload", ".download", ".part", ".partial", ".tmp"}
OFFICE_EXTENSIONS = {".docx", ".xlsx", ".pptx"}
PLAIN_EDITABLE_EXTENSIONS = {".csv", ".html", ".json", ".md", ".rtf", ".txt", ".xml"}
SUPPORTED_EDITABLE_EXTENSIONS = OFFICE_EXTENSIONS | PLAIN_EDITABLE_EXTENSIONS

TYPE_BY_EXTENSION = {
    ".csv": ("table", "text/csv"),
    ".doc": ("word_document_legacy", "application/msword"),
    ".docx": ("word_document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ".html": ("web_document", "text/html"),
    ".json": ("structured_data", "application/json"),
    ".md": ("markdown", "text/markdown"),
    ".pdf": ("pdf", "application/pdf"),
    ".ppt": ("presentation_legacy", "application/vnd.ms-powerpoint"),
    ".pptx": ("presentation", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    ".rtf": ("rich_text", "application/rtf"),
    ".txt": ("text", "text/plain"),
    ".xls": ("spreadsheet_legacy", "application/vnd.ms-excel"),
    ".xlsx": ("spreadsheet", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ".xml": ("structured_data", "application/xml"),
    ".zip": ("archive", "application/zip"),
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def safe_part(value: str, fallback: str = "item") -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in ("-", "_", ".") else "-" for ch in str(value or "").strip())
    cleaned = "-".join(part for part in cleaned.split("-") if part)
    return cleaned[:90] or fallback


def read_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return fallback


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def file_type_for(extension: str) -> tuple[str, str]:
    extension = extension.lower()
    if extension in TYPE_BY_EXTENSION:
        return TYPE_BY_EXTENSION[extension]
    guessed, _ = mimetypes.guess_type("file" + extension)
    return (f"other_{extension[1:]}" if extension else "unknown", guessed or "application/octet-stream")


def scan_signature(root: Path) -> dict[str, Any]:
    files: list[dict[str, Any]] = []
    folder_count = 0
    total_bytes = 0
    newest_mtime = 0.0
    temp_files: list[str] = []

    if not root.exists():
        return {
            "exists": False,
            "signature": "",
            "fileCount": 0,
            "folderCount": 0,
            "totalBytes": 0,
            "newestMtime": 0,
            "tempFiles": [],
            "previewFiles": [],
        }

    for item in sorted(root.rglob("*")):
        try:
            info = item.stat()
        except OSError:
            continue
        newest_mtime = max(newest_mtime, info.st_mtime)
        if item.is_dir():
            folder_count += 1
            continue
        if not item.is_file():
            continue
        relative_path = item.relative_to(root).as_posix()
        total_bytes += info.st_size
        lower_name = item.name.lower()
        if item.suffix.lower() in TEMP_SUFFIXES or any(lower_name.endswith(suffix) for suffix in TEMP_SUFFIXES):
            temp_files.append(relative_path)
        files.append({"path": relative_path, "size": info.st_size, "mtime": info.st_mtime})

    digest = hashlib.sha256(json.dumps(files, sort_keys=True).encode("utf-8")).hexdigest()
    return {
        "exists": True,
        "signature": digest,
        "fileCount": len(files),
        "folderCount": folder_count,
        "totalBytes": total_bytes,
        "newestMtime": newest_mtime,
        "tempFiles": temp_files,
        "previewFiles": [file["path"] for file in files[:50]],
        "files": files,
    }


def wait_for_new_stable_signature(
    source_folder: Path,
    previous_signature: str | None,
    stable_seconds: float,
    timeout_seconds: float,
    poll_seconds: float,
    force: bool = False,
) -> dict[str, Any]:
    deadline = time.time() + timeout_seconds
    last_signature = None
    stable_since = None

    while True:
        scan = scan_signature(source_folder)
        if not scan["exists"]:
            raise FileNotFoundError(f"Source folder does not exist: {source_folder}")

        has_files = scan["fileCount"] > 0
        has_temp = bool(scan["tempFiles"])
        is_new = force or scan["signature"] != previous_signature
        unchanged = scan["signature"] == last_signature

        if has_files and not has_temp and is_new and unchanged:
            stable_since = stable_since or time.time()
            if time.time() - stable_since >= stable_seconds:
                return scan
        else:
            stable_since = None
            last_signature = scan["signature"]

        if time.time() >= deadline:
            raise TimeoutError("No new stable files were detected before timeout.")
        time.sleep(poll_seconds)


def copy_tree(source: Path, destination: Path) -> None:
    if destination.exists():
        raise FileExistsError(f"Refusing to overwrite existing destination: {destination}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, destination)


def copy_relative_files(source_root: Path, destination_root: Path, relative_paths: list[str]) -> None:
    if destination_root.exists():
        raise FileExistsError(f"Refusing to overwrite existing destination: {destination_root}")
    destination_root.mkdir(parents=True, exist_ok=True)
    for relative_path in relative_paths:
        source_file = source_root / relative_path
        destination_file = destination_root / relative_path
        destination_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source_file, destination_file)


def file_id_for(root: Path, relative_path: str, digest: str | None) -> str:
    hash_value = hashlib.sha256()
    hash_value.update(str(root.resolve()).encode("utf-8"))
    hash_value.update(b"\n")
    hash_value.update(relative_path.replace("\\", "/").encode("utf-8"))
    if digest:
        hash_value.update(b"\n")
        hash_value.update(digest.encode("utf-8"))
    return "file_" + hash_value.hexdigest()[:16]
