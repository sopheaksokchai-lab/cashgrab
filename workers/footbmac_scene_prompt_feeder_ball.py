#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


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


def read_json_file(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json_file(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def first_string(*values: Any) -> str:
    for value in values:
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def to_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def to_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def stringify(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, indent=2)


def find_string_key_recursive(value: Any, keys: set[str], depth: int = 0) -> str:
    if depth > 8:
        return ""
    if isinstance(value, dict):
        for key in keys:
            found = value.get(key)
            if isinstance(found, str) and found.strip():
                return found.strip()
        for item in value.values():
            found = find_string_key_recursive(item, keys, depth + 1)
            if found:
                return found
    elif isinstance(value, list):
        for item in value:
            found = find_string_key_recursive(item, keys, depth + 1)
            if found:
                return found
    return ""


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


def payload_candidates(payload: dict[str, Any]) -> list[Any]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    parsed = payload.get("parsed") if isinstance(payload.get("parsed"), dict) else {}
    content = payload.get("content") if isinstance(payload.get("content"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    input_parsed = input_payload.get("parsed") if isinstance(input_payload.get("parsed"), dict) else {}
    input_content = input_payload.get("content") if isinstance(input_payload.get("content"), dict) else {}
    return [
        payload,
        data,
        parsed,
        content,
        input_payload,
        input_data,
        input_parsed,
        input_content,
        parse_json_object_from_text(payload.get("raw")),
        parse_json_object_from_text(payload.get("message")),
        parse_json_object_from_text(payload.get("content")),
        parse_json_object_from_text(payload.get("finalMessage")),
        parse_json_object_from_text(input_payload.get("raw")),
        parse_json_object_from_text(input_payload.get("message")),
        parse_json_object_from_text(input_payload.get("content")),
        parse_json_object_from_text(input_payload.get("finalMessage")),
    ]


def working_directory_from_payload(payload: dict[str, Any], explicit: str = "") -> Path:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    value = first_string(
        explicit,
        payload.get("workingDirectory"),
        payload.get("working_directory"),
        payload.get("outputFolder"),
        data.get("workingDirectory"),
        data.get("working_directory"),
        data.get("outputFolder"),
        input_payload.get("workingDirectory"),
        input_payload.get("working_directory"),
        input_payload.get("outputFolder"),
        input_data.get("workingDirectory"),
        input_data.get("working_directory"),
        input_data.get("outputFolder"),
        find_string_key_recursive(payload, {"workingDirectory", "working_directory", "outputFolder", "output_folder"}),
    )
    if not value:
        raise SystemExit("footbmac_scene_prompt_feeder_ball needs workingDirectory.")
    return Path(value).resolve()


def scene_pair_from_payload(payload: dict[str, Any]) -> dict[str, Any]:
    for candidate in payload_candidates(payload):
        if not isinstance(candidate, dict):
            continue
        pairs = candidate.get("pairs")
        if isinstance(pairs, list) and pairs and isinstance(pairs[0], dict):
            return pairs[0]
        if candidate.get("layoutJsonPath") or candidate.get("layout"):
            return candidate
    return {}


def source_item_from_payload(payload: dict[str, Any]) -> dict[str, Any]:
    for candidate in payload_candidates(payload):
        if isinstance(candidate, dict) and isinstance(candidate.get("sourceItem"), dict):
            return candidate["sourceItem"]
    return {}


def scene_index_from_payload(payload: dict[str, Any], pair: dict[str, Any]) -> int:
    source_item = source_item_from_payload(payload)
    for candidate in payload_candidates(payload):
        if isinstance(candidate, dict):
            value = to_int(candidate.get("sceneIndex"), 0)
            if value:
                return value
    return to_int(pair.get("sceneIndex") or source_item.get("sceneIndex"), 0)


def infer_movement_path(working_dir: Path, layout_path: Path, scene_index: int) -> Path:
    name = layout_path.name
    suffix = re.sub(r"^layout_", "movement_", name)
    candidate = working_dir / "scene_pairs" / "movements" / suffix
    if candidate.name == name:
        slug = re.sub(r"^layout_scene_\d+_", "", name)
        candidate = working_dir / "scene_pairs" / "movements" / f"movement_scene_{scene_index:02d}_{slug}"
    return candidate


def scene_index_from_path(path: Path) -> int:
    match = re.search(r"scene_(\d+)", path.name, re.IGNORECASE)
    return to_int(match.group(1), 0) if match else 0


def scene_pairs_from_files(working_dir: Path) -> list[dict[str, Any]]:
    layouts_dir = working_dir / "scene_pairs" / "layouts"
    movements_dir = working_dir / "scene_pairs" / "movements"
    pairs: list[dict[str, Any]] = []
    for layout_path in sorted(layouts_dir.glob("layout_scene_*.json")):
        scene_index = scene_index_from_path(layout_path)
        if not scene_index:
            continue
        movement_name = re.sub(r"^layout_", "movement_", layout_path.name)
        movement_path = movements_dir / movement_name
        layout = read_json_file(layout_path) if layout_path.exists() else {}
        pairs.append({
            "status": "SCENE_PAIR_READY",
            "sceneIndex": scene_index,
            "sceneCount": 0,
            "sceneLabel": first_string(layout.get("scene_label"), f"Scene {scene_index}"),
            "workingDirectory": str(working_dir),
            "layout": str(layout_path),
            "layoutJsonPath": str(layout_path),
            "movementJsonPath": str(movement_path) if movement_path.exists() else None,
            "hasMovement": movement_path.exists(),
            "isFinalScene": False,
        })
    scene_count = len(pairs)
    for pair in pairs:
        pair["sceneCount"] = scene_count
        pair["isFinalScene"] = pair["sceneIndex"] == scene_count
    return pairs


def expected_scene_count_from_manifest(working_dir: Path) -> int:
    manifest = load_manifest(working_dir)
    count = to_int(manifest.get("sceneCount"), 0)
    if count:
        return count
    prompts = as_list(manifest.get("prompts"))
    return len(prompts)


def wait_for_scene_pairs(working_dir: Path, timeout_seconds: int = 900, stable_seconds: float = 2.0) -> list[dict[str, Any]]:
    deadline = time.time() + timeout_seconds
    expected_count = expected_scene_count_from_manifest(working_dir)
    last_signature = ""
    stable_since = 0.0
    pairs: list[dict[str, Any]] = []
    while time.time() < deadline:
        pairs = scene_pairs_from_files(working_dir)
        files = [Path(pair["layoutJsonPath"]) for pair in pairs]
        for pair in pairs:
            movement_path = pair.get("movementJsonPath")
            if movement_path:
                files.append(Path(movement_path))
        signature = "|".join(f"{path.name}:{path.stat().st_mtime_ns}" for path in sorted(files) if path.exists())
        enough = len(pairs) >= expected_count if expected_count else bool(pairs)
        if enough and signature and signature == last_signature:
            if stable_since and time.time() - stable_since >= stable_seconds:
                return pairs
        else:
            stable_since = time.time()
            last_signature = signature
        time.sleep(0.5)
    if pairs:
        return pairs
    raise SystemExit("No scene layout JSON files were found for ball planning.")


def load_manifest(working_dir: Path) -> dict[str, Any]:
    path = working_dir / "scene_prompt_feeder_manifest.json"
    return read_json_file(path) if path.exists() else {}


def prompt_context_for_scene(manifest: dict[str, Any], scene_index: int) -> dict[str, Any]:
    for item in as_list(manifest.get("prompts")):
        if isinstance(item, dict) and to_int(item.get("sceneIndex"), 0) == scene_index:
            return item
    return {}


def compact_scene_context(scene_context: dict[str, Any]) -> dict[str, Any]:
    return {
        "sceneIndex": scene_context.get("sceneIndex"),
        "sceneCount": scene_context.get("sceneCount"),
        "title": scene_context.get("title"),
        "basePosition": scene_context.get("basePosition"),
        "movement": scene_context.get("movement"),
        "hasMovement": scene_context.get("hasMovement"),
    }


def player_slot_map_from_working_dir(working_dir: Path) -> str:
    rows: list[tuple[int, str]] = []
    for path in working_dir.glob("player_*.png"):
        match = re.match(r"player_(\d+)_([\s\S]+)\.png$", path.name, re.IGNORECASE)
        if not match:
            continue
        slot = to_int(match.group(1), 0)
        name = match.group(2).replace("_", " ").strip()
        if slot and name:
            rows.append((slot, name))
    rows.sort(key=lambda row: row[0])
    return "\n".join(f"slot {slot}: {name}" for slot, name in rows)


def extract_scene_block(text: str, scene_index: int) -> str:
    if not text.strip() or not scene_index:
        return text.strip()
    pattern = re.compile(r"(?im)^\s*Scene\s+(\d+)\s*(?:[-:–—]|\b)")
    matches = list(pattern.finditer(text))
    if not matches:
        return text.strip()
    for index, match in enumerate(matches):
        if to_int(match.group(1), 0) != scene_index:
            continue
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        return text[match.start() : end].strip()
    return text.strip()


def ball_planner_output_from_payload(payload: dict[str, Any], scene_index: int) -> str:
    keys = (
        "ballPlannerOutput",
        "ball_planner_output",
        "ballPlan",
        "ball_plan",
        "ballPlanText",
        "ball_plan_text",
    )
    for candidate in payload_candidates(payload):
        if not isinstance(candidate, dict):
            continue
        for key in keys:
            value = candidate.get(key)
            if isinstance(value, str) and value.strip():
                return extract_scene_block(value, scene_index)
        for key in ("raw", "content", "message", "finalMessage"):
            value = candidate.get(key)
            if isinstance(value, str) and "base position:" in value.lower() and "movement:" in value.lower():
                return extract_scene_block(value, scene_index)
        prompts = candidate.get("prompts")
        if isinstance(prompts, list):
            for item in prompts:
                if isinstance(item, dict) and to_int(item.get("sceneIndex"), 0) == scene_index:
                    value = first_string(
                        item.get("ballPlannerOutput"),
                        item.get("ballPlan"),
                        item.get("content"),
                    )
                    if value:
                        return extract_scene_block(value, scene_index)
    return ""


def collect_context_texts(value: Any, texts: list[str], depth: int = 0) -> None:
    if depth > 8 or len(texts) >= 24:
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {"raw", "content", "message", "finalMessage", "userMessage"} and isinstance(item, str) and len(item.strip()) > 60:
                text = item.strip()
                if text not in texts:
                    texts.append(text)
            elif isinstance(item, (dict, list)):
                collect_context_texts(item, texts, depth + 1)
    elif isinstance(value, list):
        for item in value:
            collect_context_texts(item, texts, depth + 1)


def scene_file_context(working_dir: Path, pairs: list[dict[str, Any]]) -> str:
    blocks: list[str] = []
    for pair in pairs:
        scene_index = to_int(pair.get("sceneIndex"), 0)
        layout_path = Path(first_string(pair.get("layoutJsonPath"))).resolve()
        movement_value = first_string(pair.get("movementJsonPath"))
        movement_path = Path(movement_value).resolve() if movement_value else infer_movement_path(working_dir, layout_path, scene_index)
        layout = read_json_file(layout_path) if layout_path.exists() else {}
        movement = read_json_file(movement_path) if movement_path.exists() else {
            "schemaVersion": "footbmac.movement.v1",
            "sceneIndex": scene_index,
            "sceneLabel": pair.get("sceneLabel"),
            "duration": 2.5,
            "movements": [],
            "passes": [],
        }
        blocks.append(
            f"""SCENE {scene_index}: {first_string(pair.get("sceneLabel"), layout.get("scene_label"), f"Scene {scene_index}")}\nlayout.json:\n{stringify(layout)}\nmovement.json:\n{stringify(movement)}"""
        )
    return "\n\n".join(blocks)


def make_ball_planner_prompt(payload: dict[str, Any], working_dir: Path) -> dict[str, Any]:
    pairs = wait_for_scene_pairs(working_dir)
    manifest = load_manifest(working_dir)
    context_texts: list[str] = []
    collect_context_texts(payload, context_texts)
    source_context = "\n\n---\n\n".join(context_texts[:8])
    content = f"""You receive script text, scene-planner text, and the full list of layout.json and movement.json files for an animation video.
The layout/movement JSON is the main animation. The script is what will be read behind it.

Your job is to provide ball starting position and ball movement for every scene.

Output exactly one section per scene, in scene order:
Scene 1 - scene label
base position:
movement:

Do not output JSON here. Do not skip scenes. If a scene has no obvious ball action, keep the ball owned by the most logical player and write a short hold/circulation movement.

PLAYER SLOT MAP:
{player_slot_map_from_working_dir(working_dir)}

ORIGINAL SCENE PLAN MANIFEST:
{stringify(manifest)}

SCRIPT AND WORKFLOW CONTEXT:
{source_context}

LAYOUT AND MOVEMENT JSON FOR ALL SCENES:
{scene_file_context(working_dir, pairs)}
"""
    prompt_dir = working_dir / "scene_ball_prompts"
    prompt_dir.mkdir(parents=True, exist_ok=True)
    prompt_path = prompt_dir / "00_ball_planner_prompt.txt"
    prompt_path.write_text(content, encoding="utf-8")
    return {
        "status": "READY_BALL_PLANNER_PROMPT",
        "message": "All scene layout/movement JSON was assembled for the ball planner.",
        "workingDirectory": str(working_dir),
        "sceneCount": len(pairs),
        "prompt": {
            "content": content,
            "promptPath": str(prompt_path),
            "sceneCount": len(pairs),
        },
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }


def prompt_for_ball(input_data: dict[str, Any]) -> str:
    return f"""BALL PLANNER OUTPUT FOR THIS SCENE:
This is the main prompt. Animate the ball according to this section. The rest is context for player names, slots, coordinates, and timing only.
{input_data["ballPlannerOutput"]}

Generate ONLY ball animation JSON for Scene {input_data["sceneIndex"]} of {input_data["sceneCount"]}: {input_data["sceneLabel"]}.

PLAYER SLOT MAP:
{input_data["playerSlotMap"]}

SOURCE SCENE TEXT:
base position: {input_data["sourceBasePosition"]}
movement: {input_data["sourceMovement"]}

layout.json:
{input_data["layoutJson"]}

movement.json:
{input_data["movementJson"]}
"""


def make_prompt(payload: dict[str, Any], working_dir: Path) -> dict[str, Any]:
    pair = scene_pair_from_payload(payload)
    scene_index = scene_index_from_payload(payload, pair)
    if not pair or not scene_index:
        raise SystemExit("Ball prompt maker needs a scene pair from scene_pair_splitter.")

    layout_path = Path(first_string(pair.get("layoutJsonPath"), pair.get("layout"))).resolve()
    movement_path_value = first_string(pair.get("movementJsonPath"))
    movement_path = Path(movement_path_value).resolve() if movement_path_value else infer_movement_path(working_dir, layout_path, scene_index)
    layout = read_json_file(layout_path) if layout_path.exists() else {}
    movement = read_json_file(movement_path) if movement_path.exists() else {
        "schemaVersion": "footbmac.movement.v1",
        "sceneIndex": scene_index,
        "sceneLabel": pair.get("sceneLabel"),
        "duration": 2.5,
        "movements": [],
        "passes": [],
    }

    manifest = load_manifest(working_dir)
    scene_context = prompt_context_for_scene(manifest, scene_index)
    compact_context = compact_scene_context(scene_context)
    prompt_data = {
        "sceneIndex": scene_index,
        "sceneCount": to_int(pair.get("sceneCount") or scene_context.get("sceneCount") or manifest.get("sceneCount"), scene_index),
        "sceneLabel": first_string(pair.get("sceneLabel"), layout.get("scene_label"), scene_context.get("title"), f"Scene {scene_index}"),
        "workingDirectory": str(working_dir),
        "layoutJsonPath": str(layout_path),
        "movementJsonPath": str(movement_path),
        "sceneContext": stringify(compact_context),
        "sourceBasePosition": first_string(scene_context.get("basePosition"), layout.get("scene_description")),
        "sourceMovement": first_string(scene_context.get("movement")),
        "playerSlotMap": player_slot_map_from_working_dir(working_dir),
        "ballPlannerOutput": ball_planner_output_from_payload(payload, scene_index),
        "layoutJson": stringify(layout),
        "movementJson": stringify(movement),
        "isFinalScene": bool(pair.get("isFinalScene") is True),
    }
    content = prompt_for_ball(prompt_data)
    prompt_dir = working_dir / "scene_ball_prompts"
    prompt_dir.mkdir(parents=True, exist_ok=True)
    prompt_path = prompt_dir / f"{scene_index:02d}_ball_prompt.txt"
    prompt_path.write_text(content, encoding="utf-8")
    prompt = {
        **prompt_data,
        "promptPath": str(prompt_path),
        "content": content,
    }
    return {
        "status": "READY_BALL_JSON_PROMPT",
        "message": "Ball-only prompt was created for this scene.",
        "workingDirectory": str(working_dir),
        "sceneIndex": scene_index,
        "sceneCount": prompt_data["sceneCount"],
        "isFinalScene": prompt_data["isFinalScene"],
        "promptCount": 1,
        "prompts": [prompt],
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }


def make_all_prompts(payload: dict[str, Any], working_dir: Path) -> dict[str, Any]:
    pairs = wait_for_scene_pairs(working_dir)
    prompts: list[dict[str, Any]] = []
    for pair in pairs:
        scene_payload = {
            **payload,
            "pairs": [pair],
            "ballPlannerOutput": ball_planner_output_from_payload(payload, to_int(pair.get("sceneIndex"), 0)),
        }
        result = make_prompt(scene_payload, working_dir)
        prompts.extend(as_list(result.get("prompts")))
    return {
        "status": "READY_BALL_JSON_PROMPTS",
        "message": "Ball-only JSON-maker prompts were created for every scene.",
        "workingDirectory": str(working_dir),
        "sceneCount": len(pairs),
        "promptCount": len(prompts),
        "prompts": prompts,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }


def find_ball_plan(payload: dict[str, Any]) -> dict[str, Any]:
    for candidate in payload_candidates(payload):
        if isinstance(candidate, dict) and (isinstance(candidate.get("ball"), dict) or isinstance(candidate.get("ball_movements"), list) or isinstance(candidate.get("ballMovements"), list)):
            return candidate
    return {}


def normalize_ball_plan(plan: dict[str, Any]) -> dict[str, Any]:
    ball = plan.get("ball") if isinstance(plan.get("ball"), dict) else {}
    rows = as_list(ball.get("movements")) or as_list(plan.get("ball_movements")) or as_list(plan.get("ballMovements"))
    movements: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        movements.append({
            "x": round(to_float(row.get("x")), 3),
            "y": round(to_float(row.get("y")), 3),
            "t0": round(to_float(row.get("t0") if row.get("t0") is not None else row.get("start"), 0.0), 3),
            "t1": round(to_float(row.get("t1") if row.get("t1") is not None else row.get("end"), 0.5), 3),
            "label": first_string(row.get("label"), row.get("description"), "ball movement"),
        })
    start = ball.get("start") if isinstance(ball.get("start"), dict) else {}
    if not start and movements:
        start = {"x": movements[0]["x"], "y": movements[0]["y"]}
    return {
        "visible": bool(ball.get("visible", plan.get("visible", True))),
        "size": to_int(ball.get("size") or plan.get("size"), 34),
        "start": {
            "x": round(to_float(start.get("x"), 540), 3),
            "y": round(to_float(start.get("y"), 960), 3),
        },
        "movements": movements,
    }


def apply_ball(payload: dict[str, Any], working_dir: Path) -> dict[str, Any]:
    source_item = source_item_from_payload(payload)
    scene_index = to_int(source_item.get("sceneIndex"), 0)
    scene_count = to_int(source_item.get("sceneCount"), scene_index)
    layout_path = Path(first_string(source_item.get("layoutJsonPath"))).resolve()
    movement_path_value = first_string(source_item.get("movementJsonPath"))
    movement_path = Path(movement_path_value).resolve() if movement_path_value else infer_movement_path(working_dir, layout_path, scene_index)
    scene_label = first_string(source_item.get("sceneLabel"), source_item.get("title"), f"Scene {scene_index}")
    if not scene_index or not layout_path:
        raise SystemExit("Ball apply needs sourceItem metadata from the ball prompt maker.")

    plan = find_ball_plan(payload)
    if not plan:
        raise SystemExit("No ball JSON was found in Ball JSON Maker output.")
    ball = normalize_ball_plan(plan)
    if movement_path.exists():
        movement_json = read_json_file(movement_path)
    else:
        movement_json = {
            "schemaVersion": "footbmac.movement.v1",
            "id": f"scene_{scene_index:02d}_movement",
            "name": f"Scene {scene_index:02d} movement - {scene_label}",
            "duration": 2.5,
            "source": "FootBMac Scene Prompt Feeder Ball",
            "sceneIndex": scene_index,
            "sceneLabel": scene_label,
            "movements": [],
            "passes": [],
        }
    for row in ball["movements"]:
        movement_json["duration"] = max(to_float(movement_json.get("duration"), 2.5), to_float(row.get("t1"), 0.0))
    movement_json["ball"] = {
        **ball,
        "schemaVersion": "footbmac.ball.v1",
        "source": "FootBMac Scene Prompt Feeder Ball",
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    write_json_file(movement_path, movement_json)
    if layout_path.exists():
        layout_json = read_json_file(layout_path)
        layout_json["ball"] = {
            "visible": ball["visible"],
            "size": ball["size"],
            "x": ball["start"]["x"],
            "y": ball["start"]["y"],
        }
        write_json_file(layout_path, layout_json)

    all_pairs = scene_pairs_from_files(working_dir)
    applied_count = 0
    for pair in all_pairs:
        pair_scene_index = to_int(pair.get("sceneIndex"), 0)
        pair_layout_path = Path(first_string(pair.get("layoutJsonPath"))).resolve()
        pair_movement_value = first_string(pair.get("movementJsonPath"))
        pair_movement_path = Path(pair_movement_value).resolve() if pair_movement_value else infer_movement_path(working_dir, pair_layout_path, pair_scene_index)
        if not pair_movement_path.exists():
            continue
        try:
            pair_movement_json = read_json_file(pair_movement_path)
        except (OSError, json.JSONDecodeError):
            continue
        if isinstance(pair_movement_json.get("ball"), dict):
            applied_count += 1
    expected_count = len(all_pairs) or scene_count
    all_ball_applied = bool(expected_count and applied_count >= expected_count)
    return {
        "status": "BALL_MOVEMENT_APPLIED",
        "message": "Ball movement was merged into this scene movement JSON.",
        "workingDirectory": str(working_dir),
        "sceneIndex": scene_index,
        "sceneCount": scene_count,
        "sceneLabel": scene_label,
        "isFinalScene": all_ball_applied,
        "allBallApplied": all_ball_applied,
        "ballAppliedCount": applied_count,
        "expectedSceneCount": expected_count,
        "layoutJsonPath": str(layout_path),
        "movementJsonPath": str(movement_path),
        "ballVisible": ball["visible"],
        "ballMovementCount": len(ball["movements"]),
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Create or apply FootBMac ball-only scene prompts.")
    parser.add_argument("--working-directory", default="")
    parser.add_argument("--input-json", default="")
    parser.add_argument("--input-json-file", default="")
    parser.add_argument("--mode", choices=["plan", "prompt", "prompt_all", "apply"], default="prompt")
    args = parser.parse_args()

    payload = read_json_input(args.input_json, args.input_json_file)
    working_dir = working_directory_from_payload(payload, args.working_directory)
    working_dir.mkdir(parents=True, exist_ok=True)
    if args.mode == "plan":
        result = make_ball_planner_prompt(payload, working_dir)
    elif args.mode == "prompt_all":
        result = make_all_prompts(payload, working_dir)
    elif args.mode == "prompt":
        result = make_prompt(payload, working_dir)
    else:
        result = apply_ball(payload, working_dir)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
