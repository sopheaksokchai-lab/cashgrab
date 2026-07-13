#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


DEFAULT_FILE_NAME = "footbmac_movement.json"
MOVEMENT_KEYS = {"id", "name", "duration", "movements", "passes"}


def read_json_arg(value: str) -> dict[str, Any]:
    if not value:
        return {}
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def first_string(*values: Any) -> str:
    for value in values:
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def sanitize_file_name(value: Any, fallback: str = DEFAULT_FILE_NAME) -> str:
    raw = str(value or fallback).strip() or fallback
    if not raw.lower().endswith(".json"):
        raw += ".json"
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", raw)
    cleaned = re.sub(r"\s+", "_", cleaned).strip("._")
    return (cleaned or fallback)[:120]


def parse_json_object_from_text(value: Any) -> dict[str, Any]:
    if not isinstance(value, str) or not value.strip():
        return {}
    text = value.strip()
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        pass

    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end < start:
        return {}
    try:
        parsed = json.loads(text[start : end + 1])
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def movement_like(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    if isinstance(value.get("movements"), list):
        return True
    return len(MOVEMENT_KEYS.intersection(value.keys())) >= 3


def find_movement_json(payload: dict[str, Any]) -> dict[str, Any]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    parsed = payload.get("parsed") if isinstance(payload.get("parsed"), dict) else {}
    content = payload.get("content") if isinstance(payload.get("content"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    input_parsed = input_payload.get("parsed") if isinstance(input_payload.get("parsed"), dict) else {}
    previous_payload = input_payload.get("previousPayload") if isinstance(input_payload.get("previousPayload"), dict) else {}

    candidates: list[Any] = [
        payload,
        data,
        parsed,
        content,
        input_payload,
        input_data,
        input_parsed,
        previous_payload,
        payload.get("movement"),
        data.get("movement"),
        parsed.get("movement"),
        input_payload.get("movement"),
        input_data.get("movement"),
        parse_json_object_from_text(payload.get("raw")),
        parse_json_object_from_text(payload.get("content")),
        parse_json_object_from_text(payload.get("finalMessage")),
        parse_json_object_from_text(input_payload.get("raw")),
        parse_json_object_from_text(input_payload.get("content")),
        parse_json_object_from_text(input_payload.get("finalMessage")),
        parse_json_object_from_text(previous_payload.get("raw")),
        parse_json_object_from_text(previous_payload.get("content")),
        parse_json_object_from_text(previous_payload.get("finalMessage")),
    ]

    for candidate in candidates:
        if movement_like(candidate):
            movement = dict(candidate)
            movement.pop("raw", None)
            movement.pop("parsed", None)
            movement.pop("outputFile", None)
            movement.pop("inputPayload", None)
            movement.pop("data", None)
            movement.pop("workingDirectory", None)
            movement.pop("working_directory", None)
            movement.pop("outputFolder", None)
            movement.pop("output_folder", None)
            movement.pop("pythonCommand", None)
            movement.pop("python_command", None)
            return movement
    return {}


def validate_movement(movement: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if not isinstance(movement.get("id"), str) or not movement.get("id", "").strip():
        errors.append("id must be a non-empty string")
    if not isinstance(movement.get("name"), str) or not movement.get("name", "").strip():
        errors.append("name must be a non-empty string")
    if not isinstance(movement.get("duration"), (int, float)) or movement.get("duration") <= 0:
        errors.append("duration must be a positive number")
    if not isinstance(movement.get("movements"), list):
        errors.append("movements must be an array")
    else:
        for index, item in enumerate(movement["movements"]):
            if not isinstance(item, dict):
                errors.append(f"movements[{index}] must be an object")
                continue
            for key in ("slot", "t0", "t1"):
                if key not in item:
                    errors.append(f"movements[{index}].{key} is required")
    if "passes" not in movement:
        movement["passes"] = []
    if not isinstance(movement.get("passes"), list):
        errors.append("passes must be an array")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Write Animation JSON Maker output into a FootBMac working folder.")
    parser.add_argument("--working-directory", default="")
    parser.add_argument("--file-name", default=DEFAULT_FILE_NAME)
    parser.add_argument("--input-json", default="")
    args = parser.parse_args()

    payload = read_json_arg(args.input_json)
    working_directory = first_string(
        args.working_directory,
        payload.get("workingDirectory"),
        payload.get("working_directory"),
        payload.get("outputFolder"),
        payload.get("output_folder"),
        (payload.get("inputPayload") or {}).get("workingDirectory") if isinstance(payload.get("inputPayload"), dict) else "",
        (payload.get("inputPayload") or {}).get("outputFolder") if isinstance(payload.get("inputPayload"), dict) else "",
    )
    if not working_directory:
        raise SystemExit("footbmac_animation_json_writer needs workingDirectory.")

    movement = find_movement_json(payload)
    if not movement:
        raise SystemExit("No valid movement JSON object found in Animation JSON Maker output.")

    errors = validate_movement(movement)
    if errors:
        raise SystemExit("Invalid movement JSON: " + "; ".join(errors[:10]))

    movement.setdefault("schemaVersion", "footbmac.movement.v1")
    movement.setdefault("createdAt", datetime.now(timezone.utc).isoformat())
    movement.setdefault("source", "Animation JSON Maker")

    working_dir = Path(working_directory).resolve()
    working_dir.mkdir(parents=True, exist_ok=True)
    output_path = (working_dir / sanitize_file_name(args.file_name)).resolve()
    output_path.write_text(json.dumps(movement, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    result = {
        "status": "MOVEMENT_JSON_WRITTEN",
        "message": "Animation movement JSON was written to the FootBMac working directory.",
        "workingDirectory": str(working_dir),
        "movementJsonPath": str(output_path),
        "fileName": output_path.name,
        "bytes": output_path.stat().st_size,
        "movement": movement,
    }
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
