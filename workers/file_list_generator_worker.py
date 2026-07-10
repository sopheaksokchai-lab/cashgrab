#!/usr/bin/env python3
from __future__ import annotations

import argparse
from pathlib import Path

from file_worker_common import (
    DEFAULT_WORKING_DIRECTORY,
    SUPPORTED_EDITABLE_EXTENSIONS,
    file_id_for,
    file_type_for,
    now_iso,
    read_json,
    sha256_file,
    write_json,
)


def latest_batch_root(working_directory: Path) -> Path:
    state = read_json(working_directory / "_state" / "backup_worker_state.json", {})
    if state.get("lastBatchRoot"):
        return Path(state["lastBatchRoot"])
    batches = sorted((working_directory / "batches").glob("*"), key=lambda path: path.stat().st_mtime, reverse=True)
    if not batches:
        raise FileNotFoundError("No backup batch found.")
    return batches[0]


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate a file processing list from a backed-up working copy.")
    parser.add_argument("--working-directory", default=str(DEFAULT_WORKING_DIRECTORY))
    parser.add_argument("--batch-root", default="")
    parser.add_argument("--max-files", type=int, default=20000)
    args = parser.parse_args()

    working_directory = Path(args.working_directory)
    batch_root = Path(args.batch_root) if args.batch_root else latest_batch_root(working_directory)
    editable_root = batch_root / "working"
    original_root = batch_root / "original"
    metadata_root = batch_root / "metadata"
    list_path = metadata_root / "file_list.json"

    if not editable_root.exists():
        raise FileNotFoundError(f"Editable working folder does not exist: {editable_root}")

    folders = []
    files = []
    files_by_type: dict[str, int] = {}
    total_bytes = 0

    for folder in sorted(path for path in editable_root.rglob("*") if path.is_dir()):
        info = folder.stat()
        folders.append({
            "kind": "folder",
            "name": folder.name,
            "relativePath": folder.relative_to(editable_root).as_posix(),
            "workingPath": str(folder),
            "modifiedAt": info.st_mtime,
        })

    for file_path in sorted(path for path in editable_root.rglob("*") if path.is_file())[: args.max_files]:
        info = file_path.stat()
        relative_path = file_path.relative_to(editable_root).as_posix()
        extension = file_path.suffix.lower()
        file_type, mime_type = file_type_for(extension)
        digest = sha256_file(file_path)
        backup_path = original_root / relative_path
        total_bytes += info.st_size
        files_by_type[file_type] = files_by_type.get(file_type, 0) + 1
        files.append({
            "kind": "file",
            "fileId": file_id_for(editable_root, relative_path, digest),
            "name": file_path.name,
            "relativePath": relative_path,
            "workingPath": str(file_path),
            "backupPath": str(backup_path),
            "extension": extension,
            "fileType": file_type,
            "mimeType": mime_type,
            "sizeBytes": info.st_size,
            "sha256": digest,
            "processable": extension in SUPPORTED_EDITABLE_EXTENSIONS,
            "processingStatus": "UNPROCESSED",
            "claimedAt": None,
            "processedAt": None,
            "outputPath": None,
            "outputSummary": None,
            "error": None,
        })

    state = {
        "status": "LIST_READY",
        "batchId": batch_root.name,
        "batchRoot": str(batch_root),
        "editableRoot": str(editable_root),
        "originalRoot": str(original_root),
        "metadataRoot": str(metadata_root),
        "listPath": str(list_path),
        "createdAt": now_iso(),
        "summary": {
            "folderCount": len(folders),
            "fileCount": len(files),
            "processableCount": sum(1 for file in files if file["processable"]),
            "totalBytes": total_bytes,
            "filesByType": files_by_type,
            "unprocessedCount": len(files),
            "processedCount": 0,
            "failedCount": 0,
        },
        "folders": folders,
        "files": files,
    }
    write_json(list_path, state)
    print(__import__("json").dumps(state, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

