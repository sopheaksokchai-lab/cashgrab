#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from file_worker_common import DEFAULT_WORKING_DIRECTORY, now_iso, read_json, write_json


def latest_list_path(working_directory: Path) -> Path:
    state = read_json(working_directory / "_state" / "feeder_worker_state.json", {})
    if state.get("lastListPath") and Path(state["lastListPath"]).exists():
        return Path(state["lastListPath"])
    backup_state = read_json(working_directory / "_state" / "backup_worker_state.json", {})
    if backup_state.get("lastBatchRoot"):
        candidate = Path(backup_state["lastBatchRoot"]) / "metadata" / "file_list.json"
        if candidate.exists():
            return candidate
    candidates = sorted(working_directory.glob("batches/*/metadata/file_list.json"), key=lambda path: path.stat().st_mtime, reverse=True)
    if not candidates:
        raise FileNotFoundError("No file_list.json found.")
    return candidates[0]


def extract_json(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        if isinstance(value.get("parsed"), dict):
            return value["parsed"]
        if isinstance(value.get("content"), dict):
            return value["content"]
        return value
    text = str(value or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end >= start:
        return json.loads(text[start : end + 1])
    return {}


def read_input_payload(input_json: str = "", input_json_file: str = "") -> dict[str, Any]:
    if input_json_file:
        try:
            return extract_json(Path(input_json_file).read_text(encoding="utf-8-sig"))
        except OSError:
            return {}
    return extract_json(input_json) if input_json else {}


def find_list_path(args: argparse.Namespace, input_payload: dict[str, Any], working_directory: Path) -> Path:
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    direct = args.list_path or input_payload.get("listPath") or input_data.get("listPath")
    if direct:
        return Path(str(direct))
    return latest_list_path(working_directory)


def update_from_agent_result(state: dict[str, Any], agent_result: dict[str, Any]) -> dict[str, Any] | None:
    file_id = agent_result.get("fileId")
    status = str(agent_result.get("status") or "").upper()
    if not file_id or status not in {"PROCESSED", "SKIPPED", "FAILED", "NEEDS_MORE_CONTEXT"}:
        return None

    for file_entry in state.get("files", []):
        if file_entry.get("fileId") != file_id:
            continue
        if status in {"PROCESSED", "SKIPPED"}:
            file_entry["processingStatus"] = status
            file_entry["processedAt"] = now_iso()
            file_entry["outputPath"] = agent_result.get("outputPath") or file_entry.get("workingPath")
            file_entry["outputSummary"] = agent_result.get("notes") or status
            file_entry["error"] = None
        else:
            file_entry["processingStatus"] = "FAILED"
            file_entry["error"] = agent_result.get("notes") or status
        file_entry["agentOutput"] = agent_result
        return file_entry
    return None


def claim_next_file(state: dict[str, Any], include_non_office: bool) -> dict[str, Any] | None:
    for file_entry in state.get("files", []):
        if file_entry.get("processingStatus") in {"PROCESSED", "SKIPPED", "FAILED"}:
            continue
        if not file_entry.get("processable"):
            file_entry["processingStatus"] = "SKIPPED"
            file_entry["outputSummary"] = "Skipped by feeder: unsupported file type."
            continue
        file_entry["processingStatus"] = "CLAIMED"
        file_entry["claimedAt"] = now_iso()
        return file_entry
    return None


def summarize(state: dict[str, Any]) -> dict[str, Any]:
    files = state.get("files", [])
    return {
        "folderCount": len(state.get("folders", [])),
        "fileCount": len(files),
        "processableCount": sum(1 for file in files if file.get("processable")),
        "processedCount": sum(1 for file in files if file.get("processingStatus") == "PROCESSED"),
        "skippedCount": sum(1 for file in files if file.get("processingStatus") == "SKIPPED"),
        "failedCount": sum(1 for file in files if file.get("processingStatus") == "FAILED"),
        "claimedCount": sum(1 for file in files if file.get("processingStatus") == "CLAIMED"),
        "unprocessedCount": sum(1 for file in files if file.get("processingStatus") == "UNPROCESSED"),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Emit next file payload, or update list from an agent result and emit the next file.")
    parser.add_argument("--working-directory", default=str(DEFAULT_WORKING_DIRECTORY))
    parser.add_argument("--list-path", default="")
    parser.add_argument("--input-json", default="")
    parser.add_argument("--input-json-file", default="")
    parser.add_argument("--include-non-office", action="store_true")
    args = parser.parse_args()

    working_directory = Path(args.working_directory)
    input_payload = read_input_payload(args.input_json, args.input_json_file)
    list_path = find_list_path(args, input_payload, working_directory)
    state = read_json(list_path, None)
    if not state:
        raise FileNotFoundError(f"Unable to read list: {list_path}")

    feeder_state_path = working_directory / "_state" / "feeder_worker_state.json"
    feeder_state = read_json(feeder_state_path, {})
    feeder_state["lastListPath"] = str(list_path)
    feeder_state["lastSeenAt"] = now_iso()

    agent_result = extract_json(input_payload.get("raw") or input_payload)
    updated_file = update_from_agent_result(state, agent_result)
    next_file = claim_next_file(state, bool(args.include_non_office))
    state["summary"] = {**state.get("summary", {}), **summarize(state)}
    state["lastFeederRunAt"] = now_iso()
    write_json(list_path, state)
    write_json(feeder_state_path, feeder_state)

    if next_file:
        file_payload = {
            "mode": "file_processing",
            "listPath": str(list_path),
            "fileId": next_file["fileId"],
            "fileType": next_file["fileType"],
            "relativePath": next_file["relativePath"],
            "filePath": next_file["workingPath"],
            "workingPath": next_file["workingPath"],
            "originalBackupPath": next_file["backupPath"],
            "instruction": f'process "{next_file["fileId"]}"',
        }
        output = {
            "status": "FILE_READY",
            "listPath": str(list_path),
            "updatedFile": updated_file,
            "filePayload": file_payload,
            "summary": state["summary"],
        }
    else:
        output = {
            "status": "FEEDER_COMPLETE",
            "listPath": str(list_path),
            "updatedFile": updated_file,
            "summary": state["summary"],
            "files": state.get("files", []),
        }

    print(json.dumps(output, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
