#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


DEFAULT_FILE_NAME = "scene_pairs_manifest.json"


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


def first_string(*values: Any) -> str:
    for value in values:
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def sanitize_file_part(value: Any, fallback: str) -> str:
    raw = str(value or fallback).strip() or fallback
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", raw)
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned).strip("._")
    return (cleaned or fallback)[:80]


def as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def to_number(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def normalize_slot(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if 1 <= value <= 22 else None
    if isinstance(value, str):
        match = re.search(r"\d+", value)
        if match:
            slot = int(match.group(0))
            return slot if 1 <= slot <= 22 else None
    return None


def to_int(value: Any, default: int | None = None) -> int | None:
    if isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def first_int(*values: Any) -> int | None:
    for value in values:
        parsed = to_int(value)
        if parsed is not None:
            return parsed
    return None


def scene_index_from_branch_key(branch_key: Any) -> int | None:
    if not isinstance(branch_key, str):
        return None
    matches = re.findall(r"(?:^|:)(\d{4})_item_\d+(?::|$)", branch_key)
    if not matches:
        return None
    return int(matches[0])


def extract_payload_candidates(payload: dict[str, Any]) -> list[Any]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    parsed = payload.get("parsed") if isinstance(payload.get("parsed"), dict) else {}
    content = payload.get("content") if isinstance(payload.get("content"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    input_parsed = input_payload.get("parsed") if isinstance(input_payload.get("parsed"), dict) else {}
    input_content = input_payload.get("content") if isinstance(input_payload.get("content"), dict) else {}
    previous_payload = input_payload.get("previousPayload") if isinstance(input_payload.get("previousPayload"), dict) else {}
    return [
        payload,
        data,
        parsed,
        content,
        input_payload,
        input_data,
        input_parsed,
        input_content,
        previous_payload,
        parse_json_object_from_text(payload.get("raw")),
        parse_json_object_from_text(payload.get("message")),
        parse_json_object_from_text(payload.get("content")),
        parse_json_object_from_text(payload.get("finalMessage")),
        parse_json_object_from_text(input_payload.get("raw")),
        parse_json_object_from_text(input_payload.get("message")),
        parse_json_object_from_text(input_payload.get("content")),
        parse_json_object_from_text(input_payload.get("finalMessage")),
        parse_json_object_from_text(previous_payload.get("raw")),
        parse_json_object_from_text(previous_payload.get("content")),
        parse_json_object_from_text(previous_payload.get("finalMessage")),
    ]


def looks_like_scene_plan(value: Any) -> bool:
    return isinstance(value, dict) and (
        isinstance(value.get("scenes"), list)
        or isinstance(value.get("base_positions"), list)
        or isinstance(value.get("basePositions"), list)
    )


def find_scene_plan(payload: dict[str, Any]) -> dict[str, Any]:
    for candidate in extract_payload_candidates(payload):
        if looks_like_scene_plan(candidate):
            return dict(candidate)
    return {}


def normalize_coordinates(value: Any) -> list[dict[str, Any]]:
    coords: list[dict[str, Any]] = []
    for item in as_list(value):
        if not isinstance(item, dict):
            continue
        slot = normalize_slot(item.get("slot") or item.get("slot_id") or item.get("slotId"))
        if slot is None:
            continue
        coords.append({
            "slot": slot,
            "team": item.get("team") or ("home" if slot <= 11 else "away"),
            "x": round(to_number(item.get("x")), 3),
            "y": round(to_number(item.get("y")), 3),
            "scale": to_number(item.get("scale"), 1.0),
        })
    by_slot = {item["slot"]: item for item in coords}
    return [by_slot[slot] for slot in range(1, 23) if slot in by_slot]


def normalize_scenes(plan: dict[str, Any]) -> list[dict[str, Any]]:
    raw_scenes = as_list(plan.get("scenes"))
    if not raw_scenes:
        raw_scenes = as_list(plan.get("base_positions") or plan.get("basePositions"))

    scenes: list[dict[str, Any]] = []
    for index, raw in enumerate(raw_scenes, start=1):
        if not isinstance(raw, dict):
            continue
        coords = normalize_coordinates(
            raw.get("coordinates")
            or raw.get("base_positions")
            or raw.get("basePositions")
            or raw.get("positions")
            or raw.get("players")
        )
        scenes.append({
            "index": int(raw.get("scene_number") or raw.get("sceneNumber") or raw.get("index") or index),
            "label": first_string(raw.get("label"), raw.get("name"), raw.get("title"), f"Scene {index}"),
            "description": first_string(raw.get("description"), raw.get("notes")),
            "coordinates": coords,
            "rawMovements": as_list(
                raw.get("movements_to_next_scene")
                or raw.get("movementsToNextScene")
                or raw.get("movements")
                or raw.get("movement")
            ),
        })
    return scenes


def feeder_source_item(payload: dict[str, Any]) -> dict[str, Any]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    candidates = [
        payload.get("sourceItem"),
        input_payload.get("sourceItem"),
        payload.get("promptSourceItem"),
        input_payload.get("promptSourceItem"),
    ]
    for candidate in candidates:
        if isinstance(candidate, dict):
            return candidate
    return {}


def scene_sequence_context(payload: dict[str, Any], scene_count: int) -> dict[str, int | None]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    source_item = feeder_source_item(payload)
    branch_key = first_string(payload.get("workflowBranchKey"), input_payload.get("workflowBranchKey"))
    index = first_int(
        payload.get("sceneIndex"),
        input_payload.get("sceneIndex"),
        source_item.get("sceneIndex"),
        payload.get("fanOutIndex") + 1 if isinstance(payload.get("fanOutIndex"), int) else None,
        input_payload.get("fanOutIndex") + 1 if isinstance(input_payload.get("fanOutIndex"), int) else None,
        scene_index_from_branch_key(branch_key),
    )
    count = first_int(
        payload.get("sceneCount"),
        input_payload.get("sceneCount"),
        source_item.get("sceneCount"),
        payload.get("fanOutCount"),
        input_payload.get("fanOutCount"),
        scene_count,
    )
    return {"sceneIndex": index, "sceneCount": count}


def validate_scenes(scenes: list[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    if not scenes:
        errors.append("No base positions/scenes were found.")
    for index, scene in enumerate(scenes, start=1):
        slots = [item["slot"] for item in scene["coordinates"]]
        missing = [slot for slot in range(1, 23) if slot not in slots]
        duplicates = sorted({slot for slot in slots if slots.count(slot) > 1})
        if missing:
            errors.append(f"scene {index} missing slots: {missing}")
        if duplicates:
            errors.append(f"scene {index} duplicate slots: {duplicates}")
    return errors


def scene_key(scene: dict[str, Any]) -> str:
    return str(scene.get("label") or "").strip().lower()


def movement_matches_scene(movement: dict[str, Any], scene: dict[str, Any], index: int) -> bool:
    start = first_string(
        movement.get("start_base"),
        movement.get("startBase"),
        movement.get("from_base"),
        movement.get("fromBase"),
        movement.get("scene"),
        movement.get("scene_label"),
        movement.get("sceneLabel"),
    ).lower()
    if start and start == scene_key(scene):
        return True
    start_index = movement.get("start_scene") or movement.get("startScene") or movement.get("scene_number") or movement.get("sceneNumber")
    try:
        return int(start_index) == index
    except (TypeError, ValueError):
        return False


def movement_rows_for_scene(plan: dict[str, Any], scene: dict[str, Any], scene_index: int) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    raw_movements = list(scene.get("rawMovements") or [])
    for movement in as_list(plan.get("movements")) + as_list(plan.get("movement")):
        if isinstance(movement, dict) and movement_matches_scene(movement, scene, scene_index):
            raw_movements.append(movement)

    base_by_slot = {item["slot"]: item for item in scene["coordinates"]}
    for movement_index, movement in enumerate(raw_movements, start=1):
        if not isinstance(movement, dict):
            continue
        t0 = to_number(movement.get("t0", movement.get("start", 0)), 0)
        t1 = to_number(movement.get("t1", movement.get("end", 2.5)), 2.5)
        coords = as_list(
            movement.get("coordinates")
            or movement.get("targets")
            or movement.get("slots")
            or movement.get("players")
        )
        if not coords and normalize_slot(movement.get("slot")) is not None:
            coords = [movement]
        for coord in coords:
            if not isinstance(coord, dict):
                continue
            slot = normalize_slot(coord.get("slot") or coord.get("slot_id") or coord.get("slotId"))
            if slot is None or slot not in base_by_slot:
                continue
            if coord.get("dx") is not None or coord.get("dy") is not None:
                dx = to_number(coord.get("dx"), 0)
                dy = to_number(coord.get("dy"), 0)
            else:
                dx = to_number(coord.get("x"), base_by_slot[slot]["x"]) - base_by_slot[slot]["x"]
                dy = to_number(coord.get("y"), base_by_slot[slot]["y"]) - base_by_slot[slot]["y"]
            if dx == 0 and dy == 0:
                continue
            rows.append({
                "slot": slot,
                "dx": round(dx, 3),
                "dy": round(dy, 3),
                "t0": round(t0, 3),
                "t1": round(max(t1, t0 + 0.01), 3),
                "label": first_string(coord.get("label"), movement.get("label"), f"movement_{movement_index}"),
                "fromScene": scene.get("label"),
            })
    return rows


def movement_is_null(scene: dict[str, Any], movement_rows: list[dict[str, Any]]) -> bool:
    raw = scene.get("rawMovements")
    if raw in (None, "", False):
        return True
    if isinstance(raw, list) and not raw:
        return True
    if isinstance(raw, str) and raw.strip().lower() in {"", "null", "none", "no movement", "no movements", "[]"}:
        return True
    return not movement_rows


def default_ball_targets(board_width: int, board_height: int) -> list[dict[str, Any]]:
    cx = board_width / 2
    corner_margin_x = max(45, board_width * 0.055)
    corner_margin_y = max(45, board_height * 0.035)
    return [
        {"id": "away_goal_back", "type": "goal_back", "x": round(cx, 3), "y": round(corner_margin_y, 3)},
        {"id": "home_goal_back", "type": "goal_back", "x": round(cx, 3), "y": round(board_height - corner_margin_y, 3)},
        {"id": "away_penalty_spot", "type": "penalty_spot", "x": round(cx, 3), "y": round(board_height * 0.1875, 3)},
        {"id": "home_penalty_spot", "type": "penalty_spot", "x": round(cx, 3), "y": round(board_height * 0.8125, 3)},
        {"id": "kickoff_spot", "type": "kickoff_spot", "x": round(cx, 3), "y": round(board_height / 2, 3)},
        {"id": "top_left_corner", "type": "corner_flag", "x": round(corner_margin_x, 3), "y": round(corner_margin_y, 3)},
        {"id": "top_right_corner", "type": "corner_flag", "x": round(board_width - corner_margin_x, 3), "y": round(corner_margin_y, 3)},
        {"id": "bottom_left_corner", "type": "corner_flag", "x": round(corner_margin_x, 3), "y": round(board_height - corner_margin_y, 3)},
        {"id": "bottom_right_corner", "type": "corner_flag", "x": round(board_width - corner_margin_x, 3), "y": round(board_height - corner_margin_y, 3)},
    ]


def layout_for_scene(plan: dict[str, Any], scene: dict[str, Any], scene_index: int) -> dict[str, Any]:
    formation = plan.get("formation_context") if isinstance(plan.get("formation_context"), dict) else {}
    board = plan.get("board") if isinstance(plan.get("board"), dict) else {}
    board_width = int(to_number(board.get("width"), 1080))
    board_height = int(to_number(board.get("height"), 1920))
    return {
        "board_width": board_width,
        "board_height": board_height,
        "icon_size": int(to_number(board.get("icon_size") or board.get("iconSize"), 135)),
        "home_formation": formation.get("home_formation") or formation.get("homeFormation") or plan.get("home_formation") or None,
        "away_formation": formation.get("away_formation") or formation.get("awayFormation") or plan.get("away_formation") or None,
        "half": f"Scene {scene_index:02d} - {scene['label']}",
        "scene_id": f"scene_{scene_index:02d}_{sanitize_file_part(scene['label'], 'scene').lower()}",
        "scene_label": scene["label"],
        "scene_description": scene.get("description", ""),
        "ball_targets": default_ball_targets(board_width, board_height),
        "players": scene["coordinates"],
    }


def source_scene_object(payload: dict[str, Any]) -> dict[str, Any]:
    source_item = feeder_source_item(payload)
    content = source_item.get("content") if isinstance(source_item.get("content"), dict) else {}
    if isinstance(content.get("starting_position"), dict) and isinstance(content.get("ending_position"), dict):
        return content
    if isinstance(source_item.get("starting_position"), dict) and isinstance(source_item.get("ending_position"), dict):
        return source_item
    for candidate in extract_payload_candidates(payload):
        if isinstance(candidate, dict) and isinstance(candidate.get("starting_position"), dict) and isinstance(candidate.get("ending_position"), dict):
            return candidate
    return {}


def normalize_layout_players(position: dict[str, Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for item in as_list(position.get("players")):
        if not isinstance(item, dict):
            continue
        slot = normalize_slot(item.get("slot"))
        if slot is None:
            continue
        row = dict(item)
        row["slot"] = slot
        row["team"] = row.get("team") or ("home" if slot <= 11 else "away")
        row["x"] = round(to_number(row.get("x")), 3)
        row["y"] = round(to_number(row.get("y")), 3)
        row["scale"] = to_number(row.get("scale"), 1.0)
        rows.append(row)
    by_slot = {item["slot"]: item for item in rows}
    return [by_slot[slot] for slot in range(1, 23) if slot in by_slot]


def find_middle_motion_plan(payload: dict[str, Any]) -> dict[str, Any]:
    for candidate in extract_payload_candidates(payload):
        if isinstance(candidate, dict) and (isinstance(candidate.get("movements"), list) or isinstance(candidate.get("ball"), dict)):
            return candidate
    return {}


def path_points(value: Any) -> list[dict[str, float]]:
    points: list[dict[str, float]] = []
    for item in as_list(value):
        if not isinstance(item, dict):
            continue
        points.append({
            "x": round(to_number(item.get("x")), 3),
            "y": round(to_number(item.get("y")), 3),
            "t": round(to_number(item.get("t"), 0.0), 3),
        })
    return sorted(points, key=lambda item: item["t"])


def movement_rows_from_middle_motion(plan: dict[str, Any], scene_object: dict[str, Any]) -> tuple[list[dict[str, Any]], float]:
    starting = scene_object.get("starting_position") if isinstance(scene_object.get("starting_position"), dict) else {}
    ending = scene_object.get("ending_position") if isinstance(scene_object.get("ending_position"), dict) else {}
    start_by_slot = {item["slot"]: item for item in normalize_layout_players(starting)}
    end_by_slot = {item["slot"]: item for item in normalize_layout_players(ending)}
    rows: list[dict[str, Any]] = []
    duration = to_number(plan.get("duration"), 2.5)

    for index, movement in enumerate(as_list(plan.get("movements")), start=1):
        if not isinstance(movement, dict):
            continue
        slot = normalize_slot(movement.get("slot"))
        if slot is None or slot not in start_by_slot:
            continue
        points = path_points(movement.get("path"))
        if not points:
            target = end_by_slot.get(slot, {})
            points = [{
                "x": round(to_number(movement.get("x"), to_number(target.get("x"), start_by_slot[slot]["x"])), 3),
                "y": round(to_number(movement.get("y"), to_number(target.get("y"), start_by_slot[slot]["y"])), 3),
                "t": round(to_number(movement.get("t1"), duration), 3),
            }]
        for point in points:
            duration = max(duration, point["t"])
        rows.append({
            "slot": slot,
            "team": movement.get("team") or start_by_slot[slot].get("team") or ("home" if slot <= 11 else "away"),
            "label": first_string(movement.get("label"), f"slot {slot} middle motion {index}"),
            "path": points,
            "x": points[-1]["x"],
            "y": points[-1]["y"],
            "t0": points[0]["t"] if points else 0.0,
            "t1": max(points[-1]["t"] if points else duration, 0.01),
        })

    if not rows:
        for slot, start in start_by_slot.items():
            end = end_by_slot.get(slot)
            if not end:
                continue
            if to_number(end.get("x"), start["x"]) == start["x"] and to_number(end.get("y"), start["y"]) == start["y"]:
                continue
            rows.append({
                "slot": slot,
                "team": start.get("team") or ("home" if slot <= 11 else "away"),
                "label": f"slot {slot} moves from start to end",
                "path": [
                    {"x": start["x"], "y": start["y"], "t": 0.0},
                    {"x": round(to_number(end.get("x"), start["x"]), 3), "y": round(to_number(end.get("y"), start["y"]), 3), "t": duration},
                ],
                "x": round(to_number(end.get("x"), start["x"]), 3),
                "y": round(to_number(end.get("y"), start["y"]), 3),
                "t0": 0.0,
                "t1": duration,
            })
    return rows, max(duration, 0.01)


def ball_target_comment(row: dict[str, Any]) -> str:
    target = first_string(row.get("comment"), row.get("target"), row.get("layer"), row.get("node"))
    if target:
        slot = normalize_slot(target)
        if slot is not None and re.search(r"\bslot[_\s-]*\d{1,2}\b", target, re.IGNORECASE):
            return f"slot_{slot}"
        return target
    owner_slot = normalize_slot(row.get("owner_slot") or row.get("ownerSlot") or row.get("slot"))
    return f"slot_{owner_slot}" if owner_slot is not None else ""


def ball_markers_from_middle_motion(ball: dict[str, Any]) -> list[dict[str, Any]]:
    markers: list[dict[str, Any]] = []
    for index, row in enumerate(as_list(ball.get("path")), start=1):
        if not isinstance(row, dict):
            continue
        comment = ball_target_comment(row)
        if not comment:
            continue
        markers.append({
            "time": round(to_number(row.get("time") if row.get("time") is not None else row.get("t"), 0.0), 3),
            "comment": comment,
            "label": first_string(row.get("label"), row.get("description"), f"ball marker {index}"),
        })
    markers.sort(key=lambda item: item["time"])
    return markers


def split_start_end_scene(payload: dict[str, Any], working_dir: Path, movement_duration: float) -> dict[str, Any]:
    scene_object = source_scene_object(payload)
    if not scene_object:
        raise SystemExit("No source scene object with starting_position and ending_position was found.")
    sequence = scene_sequence_context(payload, 1)
    scene_index = int(sequence["sceneIndex"] or 1)
    scene_count = int(sequence["sceneCount"] or scene_index)
    scene_title = first_string(scene_object.get("scene_title"), scene_object.get("title"), f"Scene {scene_index}")
    slug = sanitize_file_part(scene_title, f"scene_{scene_index:02d}").lower()
    package_dir = (working_dir / "scene_pairs").resolve()
    layouts_dir = package_dir / "layouts"
    movements_dir = package_dir / "movements"
    layouts_dir.mkdir(parents=True, exist_ok=True)
    movements_dir.mkdir(parents=True, exist_ok=True)

    starting = scene_object.get("starting_position") if isinstance(scene_object.get("starting_position"), dict) else {}
    middle_motion = find_middle_motion_plan(payload)
    movement_rows, duration = movement_rows_from_middle_motion(middle_motion, scene_object)
    layout_path = layouts_dir / f"layout_scene_{scene_index:02d}_{slug}.json"
    movement_path = movements_dir / f"movement_scene_{scene_index:02d}_{slug}.json"

    layout = {
        "board_width": int(to_number(scene_object.get("board_width"), 1080)),
        "board_height": int(to_number(scene_object.get("board_height"), 1920)),
        "icon_size": int(to_number(scene_object.get("icon_size"), 135)),
        "home_formation": scene_object.get("home_formation"),
        "away_formation": scene_object.get("away_formation"),
        "half": f"Scene {scene_index:02d} - {scene_title}",
        "scene_id": f"scene_{scene_index:02d}_{slug}",
        "scene_label": scene_title,
        "scene_description": first_string(scene_object.get("description"), starting.get("description")),
        "players": normalize_layout_players(starting),
        "substitutions": as_list(starting.get("substitutions")),
    }
    movement = {
        "schemaVersion": "footbmac.movement.v1",
        "id": f"scene_{scene_index:02d}_{slug}_movement",
        "name": f"Scene {scene_index:02d} movement - {scene_title}",
        "duration": duration or movement_duration,
        "source": "FootBMac Start/End Scene Pair Splitter",
        "sceneIndex": scene_index,
        "sceneLabel": scene_title,
        "movements": movement_rows,
        "passes": [],
    }
    if isinstance(middle_motion.get("ball"), dict):
        ball = dict(middle_motion["ball"])
        movement["ball"] = {
            **ball,
            "visible": ball.get("visible", True),
            "size": to_int(ball.get("size"), 54),
        }
        ball_markers = ball_markers_from_middle_motion(ball)
        if ball_markers:
            movement["ballMarkers"] = ball_markers
            movement["ballPassDuration"] = to_number(ball.get("passDuration") or ball.get("pass_duration"), 0.25)

    layout_path.write_text(json.dumps(layout, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    movement_path.write_text(json.dumps(movement, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    pair = {
        "status": "SCENE_PAIR_READY",
        "sceneIndex": scene_index,
        "sceneCount": scene_count,
        "sceneLabel": scene_title,
        "workingDirectory": str(working_dir),
        "layout": str(layout_path),
        "layoutJsonPath": str(layout_path),
        "movementJsonPath": str(movement_path),
        "hasMovement": bool(movement_rows),
        "movementCount": len(movement_rows),
        "isFinalScene": scene_index == scene_count,
    }
    result = {
        "status": "READY_SCENE_PAIRS",
        "message": "Start/end scene object and middle-motion JSON were written as one layout+movement pair.",
        "workingDirectory": str(working_dir),
        "packageDirectory": str(package_dir),
        "sceneCount": scene_count,
        "pairCount": 1,
        "sceneIndex": scene_index,
        "totalSceneCount": scene_count,
        "isFinalScene": pair["isFinalScene"],
        "pairs": [pair],
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    manifest_path = package_dir / DEFAULT_FILE_NAME
    manifest_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    result["manifestPath"] = str(manifest_path)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Split FootBMac scene/base-position JSON into layout/movement pairs.")
    parser.add_argument("--input-json", default="")
    parser.add_argument("--input-json-file", default="")
    parser.add_argument("--working-directory", default="")
    parser.add_argument("--output-folder", default="")
    parser.add_argument("--movement-duration", type=float, default=2.5)
    parser.add_argument("--mode", default="")
    args = parser.parse_args()

    payload = read_json_input(args.input_json, args.input_json_file)
    working_directory = first_string(
        args.working_directory,
        args.output_folder,
        payload.get("workingDirectory"),
        payload.get("working_directory"),
        payload.get("outputFolder"),
        payload.get("output_folder"),
        (payload.get("inputPayload") or {}).get("workingDirectory") if isinstance(payload.get("inputPayload"), dict) else "",
        (payload.get("inputPayload") or {}).get("outputFolder") if isinstance(payload.get("inputPayload"), dict) else "",
    )
    if not working_directory:
        raise SystemExit("footbmac_scene_pair_splitter needs workingDirectory.")

    working_dir = Path(working_directory).resolve()
    if args.mode in {"start_end", "start_end_motion", "scene_objects"}:
        result = split_start_end_scene(payload, working_dir, args.movement_duration)
        print(json.dumps(result, ensure_ascii=False))
        return 0

    plan = find_scene_plan(payload)
    if not plan:
        raise SystemExit("No scene/base-position JSON found. Add a normalizer agent before this worker.")

    scenes = normalize_scenes(plan)
    errors = validate_scenes(scenes)
    if errors:
        raise SystemExit("Invalid scene plan: " + "; ".join(errors[:10]))
    sequence = scene_sequence_context(payload, len(scenes))

    package_dir = (working_dir / "scene_pairs").resolve()
    layouts_dir = package_dir / "layouts"
    movements_dir = package_dir / "movements"
    layouts_dir.mkdir(parents=True, exist_ok=True)
    movements_dir.mkdir(parents=True, exist_ok=True)

    pairs: list[dict[str, Any]] = []
    for local_index, scene in enumerate(scenes, start=1):
        index = int(sequence["sceneIndex"] or local_index) if len(scenes) == 1 else local_index
        scene_count = int(sequence["sceneCount"] or len(scenes))
        slug = sanitize_file_part(scene["label"], f"scene_{index:02d}").lower()
        layout_path = layouts_dir / f"layout_scene_{index:02d}_{slug}.json"
        movement_path = movements_dir / f"movement_scene_{index:02d}_{slug}.json"
        project_path = package_dir / f"scene_{index:02d}_{slug}.aep"
        import_jsx_path = package_dir / f"import_scene_{index:02d}_{slug}.jsx"
        import_result_path = package_dir / f"import_scene_{index:02d}_{slug}_result.json"
        apply_jsx_path = package_dir / f"apply_scene_{index:02d}_{slug}.jsx"
        apply_result_path = package_dir / f"apply_scene_{index:02d}_{slug}_result.json"
        movement_rows = movement_rows_for_scene(plan, scene, index)
        has_movement = not movement_is_null(scene, movement_rows)
        layout = layout_for_scene(plan, scene, index)
        movement = {
            "schemaVersion": "footbmac.movement.v1",
            "id": f"scene_{index:02d}_{slug}_movement",
            "name": f"Scene {index:02d} movement - {scene['label']}",
            "duration": args.movement_duration,
            "source": "FootBMac Scene Pair Splitter",
            "sceneIndex": index,
            "sceneLabel": scene["label"],
            "movements": movement_rows,
            "passes": [],
        }
        layout_path.write_text(json.dumps(layout, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        if has_movement:
            movement_path.write_text(json.dumps(movement, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        elif movement_path.exists():
            movement_path.unlink()
        pairs.append({
            "status": "SCENE_PAIR_READY",
            "sceneIndex": index,
            "sceneCount": scene_count,
            "sceneLabel": scene["label"],
            "workingDirectory": str(working_dir),
            "layout": str(layout_path),
            "layoutJsonPath": str(layout_path),
            "movementJsonPath": str(movement_path) if has_movement else None,
            "projectOutput": str(project_path),
            "projectPath": str(project_path),
            "importJsxOutput": str(import_jsx_path),
            "importResultOutput": str(import_result_path),
            "applyJsxOutput": str(apply_jsx_path) if has_movement else None,
            "applyResultOutput": str(apply_result_path) if has_movement else None,
            "hasMovement": has_movement,
            "movementCount": len(movement_rows) if has_movement else 0,
            "skipMovementApply": not has_movement,
            "isFinalScene": index == scene_count,
        })

    result = {
        "status": "READY_SCENE_PAIRS",
        "message": "Scene/base-position JSON was split into one layout+movement file per base position.",
        "workingDirectory": str(working_dir),
        "packageDirectory": str(package_dir),
        "sceneCount": len(scenes),
        "pairCount": len(pairs),
        "sceneIndex": pairs[-1]["sceneIndex"] if pairs else None,
        "totalSceneCount": pairs[-1]["sceneCount"] if pairs else len(scenes),
        "isFinalScene": bool(pairs and pairs[-1].get("isFinalScene") is True),
        "pairs": pairs,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    manifest_path = package_dir / DEFAULT_FILE_NAME
    manifest_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    result["manifestPath"] = str(manifest_path)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
