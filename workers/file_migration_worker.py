#!/usr/bin/env python3
"""
File migration intake worker.

This worker handles the safe first mile:
1. wait until an upload folder is stable
2. copy the untouched upload into original/
3. copy original/ into working/
4. create a Boardroom-compatible worklist with file IDs/types
5. optionally dispatch one-file jobs to File Processor 1

Agents should edit files under working/. The original/ backup stays untouched.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import shutil
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4


OFFICE_EXTENSIONS = {".docx", ".xlsx", ".pptx"}
PLAIN_EDITABLE_EXTENSIONS = {".csv", ".html", ".json", ".md", ".rtf", ".txt", ".xml"}
SUPPORTED_EDITABLE_EXTENSIONS = OFFICE_EXTENSIONS | PLAIN_EDITABLE_EXTENSIONS
TEMP_SUFFIXES = {
    ".crdownload",
    ".download",
    ".part",
    ".partial",
    ".tmp",
}

TYPE_BY_EXTENSION = {
    ".csv": ("table", "text/csv"),
    ".doc": ("word_document_legacy", "application/msword"),
    ".docx": ("word_document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ".gif": ("image", "image/gif"),
    ".html": ("web_document", "text/html"),
    ".jpeg": ("image", "image/jpeg"),
    ".jpg": ("image", "image/jpeg"),
    ".json": ("structured_data", "application/json"),
    ".md": ("markdown", "text/markdown"),
    ".pdf": ("pdf", "application/pdf"),
    ".png": ("image", "image/png"),
    ".ppt": ("presentation_legacy", "application/vnd.ms-powerpoint"),
    ".pptx": ("presentation", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    ".rtf": ("rich_text", "application/rtf"),
    ".tsv": ("table", "text/tab-separated-values"),
    ".txt": ("text", "text/plain"),
    ".xls": ("spreadsheet_legacy", "application/vnd.ms-excel"),
    ".xlsx": ("spreadsheet", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ".xml": ("structured_data", "application/xml"),
    ".zip": ("archive", "application/zip"),
}


@dataclass(frozen=True)
class BatchPaths:
    batch_root: Path
    original: Path
    working: Path
    outputs: Path
    metadata: Path
    manifest_path: Path
    receipt_path: Path
    dispatch_queue_path: Path
    boardroom_worklist_path: Path


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def safe_part(value: str, fallback: str = "item") -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in ("-", "_", ".") else "-" for ch in str(value or "").strip())
    cleaned = "-".join(part for part in cleaned.split("-") if part)
    return cleaned[:90] or fallback


def scan_folder(path: Path) -> dict[str, Any]:
    file_count = 0
    total_bytes = 0
    newest_mtime = 0.0
    temp_files: list[str] = []

    for item in path.rglob("*"):
      try:
          info = item.stat()
      except OSError:
          continue
      newest_mtime = max(newest_mtime, info.st_mtime)
      if not item.is_file():
          continue
      file_count += 1
      total_bytes += info.st_size
      lower_name = item.name.lower()
      if item.suffix.lower() in TEMP_SUFFIXES or any(lower_name.endswith(suffix) for suffix in TEMP_SUFFIXES):
          temp_files.append(str(item))

    return {
        "fileCount": file_count,
        "totalBytes": total_bytes,
        "newestMtime": newest_mtime,
        "tempFiles": temp_files,
    }


def wait_for_upload_finish(path: Path, stable_seconds: int, timeout_seconds: int, poll_seconds: int) -> dict[str, Any]:
    if not path.exists():
        raise FileNotFoundError(f"Upload path does not exist: {path}")

    start = time.time()
    stable_since: float | None = None
    previous: tuple[int, int, float, int] | None = None

    while True:
        current_scan = scan_folder(path)
        current = (
            current_scan["fileCount"],
            current_scan["totalBytes"],
            current_scan["newestMtime"],
            len(current_scan["tempFiles"]),
        )
        has_temp_files = bool(current_scan["tempFiles"])

        if current == previous and not has_temp_files and current_scan["fileCount"] > 0:
            stable_since = stable_since or time.time()
            if time.time() - stable_since >= stable_seconds:
                return current_scan
        else:
            stable_since = None
            previous = current

        if time.time() - start > timeout_seconds:
            raise TimeoutError(f"Upload did not become stable within {timeout_seconds} seconds: {path}")

        time.sleep(poll_seconds)


def copy_folder(source: Path, destination: Path) -> None:
    if destination.exists():
        raise FileExistsError(f"Refusing to overwrite existing folder: {destination}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, destination)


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


def file_id_for(root: Path, relative_path: str, sha256: str | None) -> str:
    digest = hashlib.sha256()
    digest.update(str(root.resolve()).encode("utf-8"))
    digest.update(b"\n")
    digest.update(relative_path.replace("\\", "/").encode("utf-8"))
    if sha256:
        digest.update(b"\n")
        digest.update(sha256.encode("utf-8"))
    return "file_" + digest.hexdigest()[:16]


def preview_text(path: Path, max_bytes: int) -> tuple[str | None, bool]:
    if max_bytes <= 0:
        return None, False
    if path.suffix.lower() not in {".csv", ".html", ".json", ".log", ".md", ".rtf", ".txt", ".xml", ".yaml", ".yml"}:
        return None, False
    try:
        data = path.read_bytes()
    except OSError:
        return None, False
    truncated = len(data) > max_bytes
    sample = data[:max_bytes]
    return sample.decode("utf-8", errors="replace"), truncated


def session_worklist_path(log_root: Path, session_id: str, worklist_id: str) -> Path:
    day = datetime.now().strftime("%Y-%m-%d")
    return log_root / "sessions" / day / f"session_{session_id[:8]}" / "outputs" / "worklists" / safe_part(worklist_id, "worklist") / "worklist.json"


def make_paths(storage_root: Path, log_root: Path, user_id: str, batch_id: str, worklist_id: str) -> BatchPaths:
    batch_root = storage_root / safe_part(user_id, "user") / safe_part(batch_id, "batch")
    metadata = batch_root / "metadata"
    return BatchPaths(
        batch_root=batch_root,
        original=batch_root / "original",
        working=batch_root / "working",
        outputs=batch_root / "outputs",
        metadata=metadata,
        manifest_path=metadata / "manifest.json",
        receipt_path=metadata / "backup_receipt.json",
        dispatch_queue_path=metadata / "dispatch_queue.json",
        boardroom_worklist_path=session_worklist_path(log_root, batch_id, worklist_id),
    )


def build_manifest(
    paths: BatchPaths,
    user_id: str,
    batch_id: str,
    worklist_id: str,
    source_upload_path: Path,
    upload_scan: dict[str, Any],
    storage_uri_prefix: str | None,
    max_preview_bytes: int,
) -> dict[str, Any]:
    files: list[dict[str, Any]] = []
    folders: list[dict[str, Any]] = []
    total_bytes = 0
    files_by_type: dict[str, int] = {}

    for folder in sorted([p for p in paths.working.rglob("*") if p.is_dir()]):
        relative_path = folder.relative_to(paths.working).as_posix()
        info = folder.stat()
        folders.append({
            "kind": "folder",
            "name": folder.name,
            "path": str(folder),
            "relativePath": relative_path,
            "depth": len(Path(relative_path).parts),
            "modifiedAt": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat(),
            "isNew": True,
        })

    for file_path in sorted([p for p in paths.working.rglob("*") if p.is_file()]):
        relative_path = file_path.relative_to(paths.working).as_posix()
        info = file_path.stat()
        extension = file_path.suffix.lower()
        file_type, mime_type = file_type_for(extension)
        digest = sha256_file(file_path)
        preview, preview_truncated = preview_text(file_path, max_preview_bytes)
        file_id = file_id_for(paths.working, relative_path, digest)
        total_bytes += info.st_size
        files_by_type[file_type] = files_by_type.get(file_type, 0) + 1
        storage_uri = None
        if storage_uri_prefix:
            storage_uri = storage_uri_prefix.rstrip("/") + "/" + relative_path
        files.append({
            "kind": "file",
            "name": file_path.name,
            "path": str(file_path),
            "relativePath": relative_path,
            "depth": len(Path(relative_path).parts),
            "modifiedAt": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat(),
            "isNew": True,
            "extension": extension,
            "fileType": file_type,
            "mimeType": mime_type,
            "sizeBytes": info.st_size,
            "sha256": digest,
            "preview": preview,
            "previewTruncated": preview_truncated,
            "fileId": file_id,
            "processingStatus": "UNPROCESSED",
            "claimCount": 0,
            "claimedAt": None,
            "claimedBy": None,
            "processedAt": None,
            "failedAt": None,
            "outputPath": None,
            "outputSummary": None,
            "error": None,
            "storageUri": storage_uri,
            "backupPath": str(paths.original / relative_path),
            "workingPath": str(file_path),
        })

    summary = {
        "folderCount": len(folders),
        "fileCount": len(files),
        "totalBytes": total_bytes,
        "filesByType": files_by_type,
        "newFolderCount": len(folders),
        "newFileCount": len(files),
        "totalWorklistFiles": len(files),
        "unprocessedCount": len(files),
        "claimedCount": 0,
        "processedCount": 0,
        "failedCount": 0,
        "byProcessingStatus": {"UNPROCESSED": len(files)},
        "allProcessed": False,
        "uploadObservedFileCount": upload_scan["fileCount"],
        "uploadObservedBytes": upload_scan["totalBytes"],
    }

    return {
        "status": "FOLDER_WORKLIST_READY",
        "generatedAt": now_iso(),
        "updatedAt": now_iso(),
        "userId": user_id,
        "batchId": batch_id,
        "worklistId": worklist_id,
        "worklistPath": str(paths.boardroom_worklist_path),
        "sourceUploadPath": str(source_upload_path),
        "batchRoot": str(paths.batch_root),
        "originalRoot": str(paths.original),
        "workingRoot": str(paths.working),
        "outputsRoot": str(paths.outputs),
        "roots": [str(paths.working)],
        "limits": {"maxPreviewBytes": max_preview_bytes, "hashMode": "all"},
        "filters": {"newSince": None, "includeHidden": False, "includeExtensions": [], "excludeExtensions": [], "excludeNames": []},
        "summary": summary,
        "treeText": "\n".join(file["relativePath"] for file in files[:500]),
        "folders": folders,
        "files": files,
        "llmDelegationHints": {
            "recommendedFirstPass": "Process one fileId at a time. Use path/workingPath for the editable file.",
            "loop": "Send fileId and worklistId to File Processor 1; it edits workingPath and marks the file processed.",
            "highValueFields": ["fileId", "path", "workingPath", "backupPath", "relativePath", "fileType", "mimeType", "sha256", "preview"],
        },
    }


def write_json(path: Path, payload: dict[str, Any] | list[Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def build_dispatch_queue(manifest: dict[str, Any], agent_name: str) -> list[dict[str, Any]]:
    queue = []
    for item in manifest["files"]:
        if item["extension"].lower() not in SUPPORTED_EDITABLE_EXTENSIONS:
            continue
        queue.append({
            "sessionId": manifest["batchId"],
            "worklistId": manifest["worklistId"],
            "fileId": item["fileId"],
            "agent": agent_name,
            "mode": "direct",
            "message": {
                "worklistId": manifest["worklistId"],
                "fileId": item["fileId"],
                "relativePath": item["relativePath"],
                "fileType": item["fileType"],
                "instruction": "Tidy this file for migration-audit presentation quality. Make minor safe cleanup only. Edit the working file directly.",
            },
        })
    return queue


def post_json(url: str, payload: dict[str, Any], timeout: int = 30) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"POST {url} failed: HTTP {error.code} {body}") from error


def get_json(url: str, timeout: int = 30) -> dict[str, Any]:
    with urllib.request.urlopen(url, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def dispatch_queue(queue: list[dict[str, Any]], server_url: str, poll_seconds: int) -> None:
    base = server_url.rstrip("/")
    for job in queue:
        session_id = job["sessionId"]
        message = json.dumps(job["message"], indent=2)
        payload = {"message": message, "mode": job["mode"], "agent": job["agent"]}
        post_json(f"{base}/api/sessions/{session_id}/message", payload)
        while True:
            status = get_json(f"{base}/api/sessions/{session_id}/status")
            if not status.get("running"):
                break
            time.sleep(poll_seconds)


def process_upload(args: argparse.Namespace) -> dict[str, Any]:
    upload_path = Path(args.upload_path).resolve()
    storage_root = Path(args.storage_root).resolve()
    log_root = Path(args.log_root).resolve()
    user_id = args.user_id
    batch_id = args.batch_id or f"batch_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid4().hex[:8]}"
    worklist_id = args.worklist_id or f"{safe_part(user_id, 'user')}_{safe_part(batch_id, 'batch')}"
    paths = make_paths(storage_root, log_root, user_id, batch_id, worklist_id)

    upload_scan = wait_for_upload_finish(
        upload_path,
        stable_seconds=args.stable_seconds,
        timeout_seconds=args.timeout_seconds,
        poll_seconds=args.poll_seconds,
    )

    copy_folder(upload_path, paths.original)
    copy_folder(paths.original, paths.working)
    paths.outputs.mkdir(parents=True, exist_ok=True)

    receipt = {
        "status": "ORIGINAL_BACKED_UP",
        "userId": user_id,
        "batchId": batch_id,
        "createdAt": now_iso(),
        "sourceUploadPath": str(upload_path),
        "originalRoot": str(paths.original),
        "workingRoot": str(paths.working),
        "uploadScan": upload_scan,
    }
    write_json(paths.receipt_path, receipt)

    manifest = build_manifest(
        paths=paths,
        user_id=user_id,
        batch_id=batch_id,
        worklist_id=worklist_id,
        source_upload_path=upload_path,
        upload_scan=upload_scan,
        storage_uri_prefix=args.storage_uri_prefix,
        max_preview_bytes=args.max_preview_bytes,
    )
    write_json(paths.manifest_path, manifest)
    write_json(paths.boardroom_worklist_path, manifest)

    queue = build_dispatch_queue(manifest, args.agent)
    write_json(paths.dispatch_queue_path, queue)

    if args.dispatch:
        dispatch_queue(queue, args.server_url, args.poll_seconds)

    return {
        "status": "BATCH_READY",
        "userId": user_id,
        "batchId": batch_id,
        "worklistId": worklist_id,
        "batchRoot": str(paths.batch_root),
        "originalRoot": str(paths.original),
        "workingRoot": str(paths.working),
        "manifestPath": str(paths.manifest_path),
        "boardroomWorklistPath": str(paths.boardroom_worklist_path),
        "dispatchQueuePath": str(paths.dispatch_queue_path),
        "officeJobCount": len(queue),
        "dispatched": bool(args.dispatch),
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Prepare uploaded folders for Boardroom file cleanup.")
    parser.add_argument("--upload-path", required=True, help="Local/mounted path where the completed user upload appears.")
    parser.add_argument("--user-id", required=True, help="Stable user/customer id.")
    parser.add_argument("--storage-root", default=os.environ.get("BOARDROOM_FILE_STORAGE_ROOT", "boardroom-data/file-migration-batches"))
    parser.add_argument("--log-root", default=os.environ.get("BOARDROOM_LOG_DIR", r"C:\CashGrabData\logs"))
    parser.add_argument("--batch-id", default="")
    parser.add_argument("--worklist-id", default="")
    parser.add_argument("--storage-uri-prefix", default="", help="Optional online URI prefix, e.g. s3://bucket/uploads/user/batch/working")
    parser.add_argument("--agent", default="File Processor 1")
    parser.add_argument("--stable-seconds", type=int, default=10)
    parser.add_argument("--timeout-seconds", type=int, default=1800)
    parser.add_argument("--poll-seconds", type=int, default=3)
    parser.add_argument("--max-preview-bytes", type=int, default=12000)
    parser.add_argument("--server-url", default=os.environ.get("BOARDROOM_SERVER_URL", "http://localhost:3002"))
    parser.add_argument("--dispatch", action="store_true", help="Sequentially send Office file jobs to Boardroom.")
    return parser.parse_args()


if __name__ == "__main__":
    result = process_upload(parse_args())
    print(json.dumps(result, indent=2))
