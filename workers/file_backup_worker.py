#!/usr/bin/env python3
from __future__ import annotations

import argparse
from datetime import datetime
from pathlib import Path
from typing import Any

from file_worker_common import (
    DEFAULT_SOURCE_FOLDER,
    DEFAULT_WORKING_DIRECTORY,
    copy_relative_files,
    now_iso,
    read_json,
    safe_part,
    wait_for_new_stable_signature,
    write_json,
)


def iso_to_epoch(value: Any) -> float:
    if not value:
        return 0.0
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def changed_files(scan: dict[str, Any], state: dict[str, Any], force: bool) -> list[str]:
    files = scan.get("files") if isinstance(scan.get("files"), list) else []
    if force:
        return [str(file["path"]) for file in files if file.get("path")]

    previous_manifest = state.get("lastFileManifest")
    if isinstance(previous_manifest, dict) and previous_manifest:
        changed = []
        for file in files:
            path = str(file.get("path") or "")
            if not path:
                continue
            previous = previous_manifest.get(path)
            if not previous or previous.get("size") != file.get("size") or previous.get("mtime") != file.get("mtime"):
                changed.append(path)
        return changed

    previous_root = state.get("lastOriginalRoot") or state.get("lastEditableRoot")
    previous_root_path = Path(str(previous_root)) if previous_root else None
    if previous_root_path and previous_root_path.exists():
        previous_from_backup = manifest_from_root(previous_root_path)
        changed = []
        for file in files:
            path = str(file.get("path") or "")
            if not path:
                continue
            previous = previous_from_backup.get(path)
            if not previous or previous.get("size") != file.get("size"):
                changed.append(path)
        return changed

    last_backup_epoch = iso_to_epoch(state.get("lastBackupAt"))
    if last_backup_epoch:
        return [str(file["path"]) for file in files if file.get("path") and float(file.get("mtime") or 0) > last_backup_epoch]

    return [str(file["path"]) for file in files if file.get("path")]


def manifest_from_scan(scan: dict[str, Any]) -> dict[str, dict[str, Any]]:
    files = scan.get("files") if isinstance(scan.get("files"), list) else []
    return {
        str(file["path"]): {
            "size": file.get("size"),
            "mtime": file.get("mtime"),
        }
        for file in files
        if file.get("path")
    }


def manifest_from_root(root: Path) -> dict[str, dict[str, Any]]:
    manifest: dict[str, dict[str, Any]] = {}
    for file_path in root.rglob("*"):
        if not file_path.is_file():
            continue
        try:
            info = file_path.stat()
        except OSError:
            continue
        manifest[file_path.relative_to(root).as_posix()] = {
            "size": info.st_size,
            "mtime": info.st_mtime,
        }
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Back up new filedump contents into filedumpworkingdirectory.")
    parser.add_argument("--source-folder", default=str(DEFAULT_SOURCE_FOLDER))
    parser.add_argument("--working-directory", default=str(DEFAULT_WORKING_DIRECTORY))
    parser.add_argument("--batch-id", default="")
    parser.add_argument("--stable-seconds", type=float, default=1)
    parser.add_argument("--timeout-seconds", type=float, default=300)
    parser.add_argument("--poll-seconds", type=float, default=1)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    source_folder = Path(args.source_folder)
    working_directory = Path(args.working_directory)
    state_path = working_directory / "_state" / "backup_worker_state.json"
    state = read_json(state_path, {})

    scan = wait_for_new_stable_signature(
        source_folder=source_folder,
        previous_signature=state.get("lastBackupSignature"),
        stable_seconds=args.stable_seconds,
        timeout_seconds=args.timeout_seconds,
        poll_seconds=args.poll_seconds,
        force=bool(args.force),
    )

    fresh_state = read_json(state_path, {})
    if not args.force and fresh_state.get("lastBackupSignature") == scan["signature"]:
        receipt = {
            "status": "NO_NEW_FILES",
            "sourceFolder": str(source_folder),
            "workingDirectory": str(working_directory),
            "sourceSignature": scan["signature"],
            "lastBatchRoot": fresh_state.get("lastBatchRoot"),
            "lastReceiptPath": fresh_state.get("lastReceiptPath"),
            "fileCount": 0,
            "changedFiles": [],
            "createdAt": now_iso(),
            "reason": "This folder signature was already backed up by another run.",
        }
        print(__import__("json").dumps(receipt, indent=2))
        return 0

    batch_id = safe_part(args.batch_id) if args.batch_id else datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + scan["signature"][:8]
    batch_root = working_directory / "batches" / batch_id
    original_root = batch_root / "original"
    editable_root = batch_root / "working"
    metadata_root = batch_root / "metadata"
    receipt_path = metadata_root / "backup_receipt.json"

    changed_relative_paths = changed_files(scan, fresh_state or state, bool(args.force))
    if not changed_relative_paths:
        receipt = {
            "status": "NO_NEW_FILES",
            "sourceFolder": str(source_folder),
            "workingDirectory": str(working_directory),
            "sourceSignature": scan["signature"],
            "fileCount": 0,
            "changedFiles": [],
            "createdAt": now_iso(),
            "reason": "No new or changed files were detected.",
        }
        fresh_state.update({
            "lastBackupSignature": scan["signature"],
            "lastBackupAt": now_iso(),
            "lastFileManifest": manifest_from_scan(scan),
        })
        write_json(state_path, fresh_state)
        print(__import__("json").dumps(receipt, indent=2))
        return 0
    copy_relative_files(source_folder, original_root, changed_relative_paths)
    copy_relative_files(source_folder, editable_root, changed_relative_paths)

    receipt = {
        "status": "BACKUP_READY",
        "batchId": batch_id,
        "sourceFolder": str(source_folder),
        "workingDirectory": str(working_directory),
        "batchRoot": str(batch_root),
        "originalRoot": str(original_root),
        "editableRoot": str(editable_root),
        "metadataRoot": str(metadata_root),
        "receiptPath": str(receipt_path),
        "sourceSignature": scan["signature"],
        "sourceFileCount": scan["fileCount"],
        "fileCount": len(changed_relative_paths),
        "folderCount": len({str(Path(path).parent).replace("\\", "/") for path in changed_relative_paths if str(Path(path).parent) != "."}),
        "totalBytes": sum(int(file.get("size") or 0) for file in scan.get("files", []) if file.get("path") in set(changed_relative_paths)),
        "previewFiles": changed_relative_paths[:50],
        "changedFiles": changed_relative_paths,
        "createdAt": now_iso(),
    }
    write_json(receipt_path, receipt)

    state.update({
        "lastBackupSignature": scan["signature"],
        "lastBatchId": batch_id,
        "lastBatchRoot": str(batch_root),
        "lastOriginalRoot": str(original_root),
        "lastEditableRoot": str(editable_root),
        "lastReceiptPath": str(receipt_path),
        "lastBackupAt": now_iso(),
        "lastFileManifest": manifest_from_scan(scan),
    })
    write_json(state_path, state)
    print(__import__("json").dumps(receipt, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
