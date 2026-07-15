#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def read_json_arg(value: str) -> dict[str, Any]:
    if not value:
        return {}
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def read_json_input(value: str = "", file_path: str = "") -> dict[str, Any]:
    if file_path:
        try:
            return read_json_arg(Path(file_path).read_text(encoding="utf-8-sig"))
        except OSError:
            return {}
    return read_json_arg(value)


def parse_json_object_from_text(value: Any) -> dict[str, Any]:
    if not isinstance(value, str) or not value.strip():
        return {}
    text = value.strip()
    candidates = [text]
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fence:
        candidates.append(fence.group(1).strip())
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        candidates.append(text[start : end + 1])
    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue
    return {}


def parse_complete_scene_objects_from_text(value: Any) -> dict[str, Any]:
    if not isinstance(value, str) or not value.strip():
        return {}

    text = value.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fence:
        text = fence.group(1).strip()

    scenes_match = re.search(r'"scenes"\s*:\s*\[', text)
    if not scenes_match:
        return {}

    scenes: list[dict[str, Any]] = []
    index = scenes_match.end()
    depth = 0
    object_start = -1
    in_string = False
    escape = False

    while index < len(text):
        char = text[index]
        if in_string:
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == '"':
                in_string = False
            index += 1
            continue

        if char == '"':
            in_string = True
        elif char == "{":
            if depth == 0:
                object_start = index
            depth += 1
        elif char == "}":
            if depth > 0:
                depth -= 1
                if depth == 0 and object_start >= 0:
                    candidate = text[object_start : index + 1]
                    try:
                        parsed = json.loads(candidate)
                    except json.JSONDecodeError:
                        parsed = None
                    if isinstance(parsed, dict):
                        scenes.append(parsed)
                    object_start = -1
        elif char == "]" and depth == 0:
            break
        index += 1

    return {"scenes": scenes} if scenes else {}


def first_string(*values: Any) -> str:
    for value in values:
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def stringify(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False, indent=2)
    except TypeError:
        return str(value)


def extract_text_candidates(payload: dict[str, Any]) -> list[str]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    content_obj = payload.get("content") if isinstance(payload.get("content"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    input_content_obj = input_payload.get("content") if isinstance(input_payload.get("content"), dict) else {}
    previous = input_payload.get("previousPayload") if isinstance(input_payload.get("previousPayload"), dict) else {}

    values = [
        payload.get("raw"),
        payload.get("content"),
        payload.get("message"),
        payload.get("finalMessage"),
        data.get("raw"),
        data.get("content"),
        data.get("message"),
        content_obj.get("raw"),
        content_obj.get("content"),
        content_obj.get("message"),
        input_payload.get("raw"),
        input_payload.get("content"),
        input_payload.get("message"),
        input_payload.get("finalMessage"),
        input_data.get("raw"),
        input_data.get("content"),
        input_content_obj.get("raw"),
        input_content_obj.get("content"),
        previous.get("raw"),
        previous.get("content"),
        previous.get("message"),
    ]
    return [text for text in (stringify(value).strip() for value in values) if text]


def best_scene_text(payload: dict[str, Any]) -> str:
    candidates = extract_text_candidates(payload)
    if not candidates:
        return stringify(payload)
    scored = sorted(
        candidates,
        key=lambda text: (
            len(re.findall(r"(?im)^\s*scene\s+\d+", text)),
            len(re.findall(r"(?i)\bbase\s+position\b", text)),
            len(text),
        ),
        reverse=True,
    )
    return scored[0]


def scene_position_payload(payload: dict[str, Any]) -> dict[str, Any]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    content_obj = payload.get("content") if isinstance(payload.get("content"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    input_content_obj = input_payload.get("content") if isinstance(input_payload.get("content"), dict) else {}
    previous = input_payload.get("previousPayload") if isinstance(input_payload.get("previousPayload"), dict) else {}
    candidates = [
        payload,
        data,
        content_obj,
        input_payload,
        input_data,
        input_content_obj,
        previous,
        parse_json_object_from_text(payload.get("raw")),
        parse_json_object_from_text(payload.get("content")),
        parse_json_object_from_text(payload.get("message")),
        parse_json_object_from_text(payload.get("finalMessage")),
        parse_json_object_from_text(input_payload.get("raw")),
        parse_json_object_from_text(input_payload.get("content")),
        parse_json_object_from_text(input_payload.get("message")),
        parse_json_object_from_text(input_payload.get("finalMessage")),
        parse_complete_scene_objects_from_text(payload.get("raw")),
        parse_complete_scene_objects_from_text(payload.get("content")),
        parse_complete_scene_objects_from_text(payload.get("message")),
        parse_complete_scene_objects_from_text(payload.get("finalMessage")),
        parse_complete_scene_objects_from_text(input_payload.get("raw")),
        parse_complete_scene_objects_from_text(input_payload.get("content")),
        parse_complete_scene_objects_from_text(input_payload.get("message")),
        parse_complete_scene_objects_from_text(input_payload.get("finalMessage")),
    ]
    for candidate in candidates:
        if isinstance(candidate, dict) and isinstance(candidate.get("scenes"), list):
            return candidate
    return {}


def compact_scene_object(scene: dict[str, Any], fallback_index: int) -> dict[str, Any]:
    scene_number = scene.get("scene_number", scene.get("sceneIndex", scene.get("scene_index", fallback_index)))
    scene_title = first_string(scene.get("scene_title"), scene.get("title"), scene.get("label"), f"Scene {scene_number}")
    return {
        "scene_title": scene_title,
        "description": first_string(scene.get("description"), scene.get("scene_description")),
        "starting_position": scene.get("starting_position") if isinstance(scene.get("starting_position"), dict) else {},
        "ending_position": scene.get("ending_position") if isinstance(scene.get("ending_position"), dict) else {},
    }


def emit_scene_objects(payload: dict[str, Any], working_directory: Path, prompt_file_name: str) -> int:
    source = scene_position_payload(payload)
    scenes = source.get("scenes") if isinstance(source.get("scenes"), list) else []
    scene_objects: list[dict[str, Any]] = []
    for index, scene in enumerate(scenes, start=1):
        if not isinstance(scene, dict):
            continue
        item = compact_scene_object(scene, index)
        if not item["starting_position"] or not item["ending_position"]:
            continue
        scene_objects.append(item)
    if not scene_objects:
        raise SystemExit(json.dumps({
            "status": "ERROR",
            "message": "No scenes with starting_position and ending_position were found in Anthropic Test output.",
            "workingDirectory": str(working_directory),
        }, ensure_ascii=False))

    object_dir = working_directory / "scene_objects"
    object_dir.mkdir(parents=True, exist_ok=True)
    prompts: list[dict[str, Any]] = []
    for index, item in enumerate(scene_objects, start=1):
        object_path = object_dir / f"{index:02d}_{sanitize_file_part(item['scene_title'], f'scene_{index:02d}')}.json"
        object_path.write_text(json.dumps(item, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        prompts.append({
            "id": f"scene_{index:02d}",
            "sceneIndex": index,
            "sceneCount": len(scene_objects),
            "title": item["scene_title"],
            "objectPath": str(object_path),
            "content": item,
        })

    manifest = {
        "status": "READY_SCENE_OBJECTS",
        "message": "Scene planner output was split into per-scene JSON objects for the next agent.",
        "workingDirectory": str(working_directory),
        "sceneCount": len(scene_objects),
        "promptCount": len(prompts),
        "prompts": prompts,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    manifest_path = working_directory / prompt_file_name
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    manifest["manifestPath"] = str(manifest_path)
    print(json.dumps(manifest, ensure_ascii=False))
    return 0


def clean_label(value: str, fallback: str) -> str:
    value = re.sub(r"^\s*scene\s+\d+\s*[-—:]*\s*", "", value, flags=re.IGNORECASE).strip()
    return value or fallback


def normalize_block_text(value: str) -> str:
    return re.sub(r"\n{3,}", "\n\n", value.strip())


def movement_is_empty(movement: str) -> bool:
    sample = movement.strip().lower()
    if not sample:
        return True
    return bool(re.match(
        r"^(?:none|none yet|no movement|no movements|nothing moves|nothing yet|static|static hold|hold|camera holds)\b",
        sample,
    ))


def parse_scene_blocks(text: str) -> list[dict[str, Any]]:
    scene_header = re.compile(r"(?im)^\s*(?:#{1,6}\s*)?scene\s+(\d+)\s*(?:[-—:]\s*(.*?))?\s*$")
    matches = list(scene_header.finditer(text))
    blocks: list[dict[str, Any]] = []

    if matches:
        for idx, match in enumerate(matches):
            start = match.end()
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
            scene_number = int(match.group(1))
            title = clean_label(match.group(2) or "", f"Scene {scene_number}")
            body = normalize_block_text(text[start:end])
            blocks.append(parse_scene_body(scene_number, title, body))
        return blocks

    # Fallback for text that has Base position / Movement pairs but no Scene header.
    base_re = re.compile(r"(?im)^\s*base\s+positions?\s*:\s*")
    base_matches = list(base_re.finditer(text))
    for idx, match in enumerate(base_matches):
        start = match.start()
        end = base_matches[idx + 1].start() if idx + 1 < len(base_matches) else len(text)
        blocks.append(parse_scene_body(idx + 1, f"Scene {idx + 1}", normalize_block_text(text[start:end])))
    return blocks


def parse_scene_body(scene_number: int, title: str, body: str) -> dict[str, Any]:
    base_match = re.search(
        r"(?is)\bbase\s+positions?\s*:\s*(.*?)(?=\n\s*(?:movements?|movement)\s*:|\Z)",
        body,
    )
    movement_match = re.search(r"(?is)\bmovements?\s*:\s*(.*)\Z", body)
    base_position = normalize_block_text(base_match.group(1) if base_match else body)
    movement = normalize_block_text(movement_match.group(1) if movement_match else "")
    has_movement = bool(movement and not movement_is_empty(movement))
    return {
        "sceneIndex": scene_number,
        "sceneId": f"scene_{scene_number:02d}",
        "title": title,
        "basePosition": base_position,
        "movement": movement or "none",
        "hasMovement": has_movement,
        "sourceText": body,
    }


def prompt_for_scene(scene: dict[str, Any], scene_count: int, coordinate_context: str) -> str:
    movement_instruction = (
        "There is no movement for this scene. Output movements_to_next_scene as an empty array []."
        if not scene["hasMovement"]
        else "Convert only the described movement for this scene into movements_to_next_scene. Use absolute target x/y coordinates, not dx/dy."
    )
    return f"""MAIN SCENE REFERENCE - USE THIS ABOVE EVERYTHING ELSE
Scene {scene["sceneIndex"]} base position:
{scene["basePosition"]}

Scene {scene["sceneIndex"]} movement:
{scene["movement"]}

You are the FootBMac Animation JSON Maker.

Generate JSON for exactly ONE scene only: Scene {scene["sceneIndex"]} of {scene_count}, "{scene["title"]}".

Do not generate any other scene. Do not include commentary. Do not include markdown fences. Return valid JSON only.

Required JSON shape:
{{
  "scenes": [
    {{
      "scene_number": {scene["sceneIndex"]},
      "scene_id": "{scene["sceneId"]}",
      "title": "{scene["title"]}",
      "base_positions": [
        {{ "slot": 1, "team": "home", "x": 0, "y": 0, "label": "player name or role" }}
      ],
      "movements_to_next_scene": []
    }}
  ]
}}

Hard rules:
- Output exactly 22 base_positions, one for every slot 1 through 22.
- Slots 1-11 are the home team. Slots 12-22 are the away team.
- Do not skip any slot.
- If the scene description does not mention a slot directly, infer a tactically sensible coordinate from the formation.
- {movement_instruction}
- For movements, include only the mentioned moving slots.
- Coordinates must be board coordinates that can be imported into After Effects.
- Keep this scene independent; do not depend on previous or later scenes.

Coordinate / slot context:
{coordinate_context}
"""


def sanitize_file_part(value: Any, fallback: str) -> str:
    raw = str(value or fallback).strip() or fallback
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", raw)
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned).strip("._")
    return (cleaned or fallback)[:80]


def main() -> int:
    parser = argparse.ArgumentParser(description="Split loose FootBMac scene planner output into one JSON-maker prompt per scene.")
    parser.add_argument("--working-directory", required=True)
    parser.add_argument("--input-json", default="")
    parser.add_argument("--input-json-file", default="")
    parser.add_argument("--coordinate-context", default="")
    parser.add_argument("--mode", default="prompt")
    parser.add_argument("--prompt-file-name", default="scene_prompt_feeder_manifest.json")
    args = parser.parse_args()

    payload = read_json_input(args.input_json, args.input_json_file)
    working_directory = Path(args.working_directory)
    working_directory.mkdir(parents=True, exist_ok=True)

    if args.mode in {"scene_objects", "objects", "json_objects"}:
        return emit_scene_objects(payload, working_directory, args.prompt_file_name)

    source_text = best_scene_text(payload)
    scenes = parse_scene_blocks(source_text)
    if not scenes:
        raise SystemExit(json.dumps({
            "status": "ERROR",
            "message": "No scene/base-position blocks were found in Anthropic Test output.",
            "workingDirectory": str(working_directory),
        }))

    coordinate_context = first_string(
        args.coordinate_context,
        payload.get("coordinateContext"),
        payload.get("slotMapping"),
        "Use the existing FootBMac tactical-board coordinate space. Slot identity is fixed for every scene: home slots 1-11 and away slots 12-22. Do not switch sides or invert board orientation.",
    )
    prompt_dir = working_directory / "scene_prompts"
    prompt_dir.mkdir(parents=True, exist_ok=True)

    prompts: list[dict[str, Any]] = []
    for index, scene in enumerate(scenes, start=1):
        content = prompt_for_scene(scene, len(scenes), coordinate_context)
        prompt_path = prompt_dir / f"{index:02d}_{sanitize_file_part(scene['title'], scene['sceneId'])}_prompt.txt"
        prompt_path.write_text(content, encoding="utf-8")
        prompts.append({
            "id": scene["sceneId"],
            "sceneIndex": scene["sceneIndex"],
            "sceneCount": len(scenes),
            "title": scene["title"],
            "basePosition": scene["basePosition"],
            "movement": scene["movement"],
            "hasMovement": scene["hasMovement"],
            "promptPath": str(prompt_path),
            "content": content,
        })

    manifest = {
        "status": "READY_SCENE_JSON_PROMPTS",
        "message": "Scene planner output was split into one prompt per base-position/movement pair.",
        "workingDirectory": str(working_directory),
        "sceneCount": len(scenes),
        "promptCount": len(prompts),
        "prompts": prompts,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    manifest_path = working_directory / args.prompt_file_name
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    manifest["manifestPath"] = str(manifest_path)
    print(json.dumps(manifest, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
