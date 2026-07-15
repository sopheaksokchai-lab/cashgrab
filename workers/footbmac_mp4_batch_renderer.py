#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont


DEFAULT_RENDER_SETTINGS = {
    "width": 1080,
    "height": 1920,
    "fps": 30,
    "sceneDurationSeconds": 4.0,
    "holdLastFrameSeconds": 0.5,
    "movementDurationSeconds": 2.5,
    "crf": 18,
    "preset": "medium",
    "supersampling": 2,
    "easing": "easeInOutCubic",
    "backgroundScaleMode": "cover",
    "iconResampling": "lanczos",
}


def read_json_arg(value: str) -> dict[str, Any]:
    if not value:
        return {}
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def read_json_file(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def first_value(*values: Any) -> Any:
    for value in values:
        if value is not None and value != "":
            return value
    return None


def first_string(*values: Any) -> str:
    for value in values:
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def to_int(value: Any, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def to_float(value: Any, default: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def bool_value(value: Any, default: bool = False) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "y", "on"}


def sanitize_file_part(value: Any, fallback: str) -> str:
    raw = str(value or fallback).strip() or fallback
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", raw)
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned).strip("._")
    return (cleaned or fallback)[:80]


def ffmpeg_path(explicit: str = "") -> str:
    if explicit:
        candidate = Path(explicit)
        if candidate.exists():
            return str(candidate)
    found = shutil.which("ffmpeg")
    if found:
        return found
    candidate = Path(r"C:\ffmpeg\bin\ffmpeg.exe")
    if candidate.exists():
        return str(candidate)
    raise FileNotFoundError("ffmpeg was not found. Pass ffmpegPath or add ffmpeg to PATH.")


def scene_index_from_path(path: Path) -> int | None:
    match = re.search(r"layout_scene_(\d+)_", path.name, re.IGNORECASE)
    return int(match.group(1)) if match else None


def slug_from_layout_path(path: Path) -> str:
    match = re.search(r"layout_scene_\d+_(.+)\.json$", path.name, re.IGNORECASE)
    return match.group(1) if match else sanitize_file_part(path.stem, "scene").lower()


def load_expected_scene_count(working_dir: Path, explicit: int = 0) -> int:
    if explicit > 0:
        return explicit
    feeder_manifest = working_dir / "scene_prompt_feeder_manifest.json"
    if feeder_manifest.exists():
        data = read_json_file(feeder_manifest)
        count = to_int(data.get("promptCount") or data.get("sceneCount"), 0)
        if count > 0:
            return count
    layouts = sorted((working_dir / "scene_pairs" / "layouts").glob("layout_scene_*.json"))
    indexes = [idx for idx in (scene_index_from_path(path) for path in layouts) if idx is not None]
    return max(indexes) if indexes else 0


def scene_has_expected_movement(working_dir: Path, scene_index: int) -> bool | None:
    manifest = working_dir / "scene_prompt_feeder_manifest.json"
    if not manifest.exists():
        return None
    data = read_json_file(manifest)
    for prompt in data.get("prompts") or []:
        if isinstance(prompt, dict) and to_int(prompt.get("sceneIndex"), -1) == scene_index:
            if prompt.get("hasMovement") is not None:
                return bool(prompt.get("hasMovement"))
    return None


def wait_for_scene_pairs(working_dir: Path, expected_count: int, timeout_seconds: int, poll_seconds: float, stable_seconds: float) -> dict[str, Any]:
    layouts_dir = working_dir / "scene_pairs" / "layouts"
    movements_dir = working_dir / "scene_pairs" / "movements"
    deadline = time.time() + max(1, timeout_seconds)
    last_change = time.time()
    last_signature = ""
    while time.time() < deadline:
        layout_paths = sorted(layouts_dir.glob("layout_scene_*.json"))
        movement_paths = sorted(movements_dir.glob("movement_scene_*.json"))
        indexes = sorted(idx for idx in (scene_index_from_path(path) for path in layout_paths) if idx is not None)
        mtimes = [path.stat().st_mtime for path in layout_paths + movement_paths if path.exists()]
        signature = "|".join([",".join(str(idx) for idx in indexes), str(len(movement_paths)), str(max(mtimes) if mtimes else 0)])
        if signature != last_signature:
            last_signature = signature
            last_change = time.time()
        have_all = expected_count <= 0 or set(range(1, expected_count + 1)).issubset(indexes)
        stable = time.time() - last_change >= stable_seconds
        if have_all and stable:
            return {
                "status": "ready",
                "layoutCount": len(layout_paths),
                "movementCount": len(movement_paths),
                "expectedSceneCount": expected_count,
                "indexes": indexes,
            }
        time.sleep(max(0.2, poll_seconds))
    raise TimeoutError(f"Timed out waiting for {expected_count or 'available'} scene layout files in {layouts_dir}")


def resize_cover(image: Image.Image, width: int, height: int) -> Image.Image:
    src_w, src_h = image.size
    scale = max(width / src_w, height / src_h)
    new_size = (max(1, int(src_w * scale)), max(1, int(src_h * scale)))
    resized = image.resize(new_size, Image.Resampling.LANCZOS)
    left = (resized.size[0] - width) // 2
    top = (resized.size[1] - height) // 2
    return resized.crop((left, top, left + width, top + height))


def resampling_filter(name: str) -> Image.Resampling:
    return Image.Resampling.NEAREST if str(name).lower() == "nearest" else Image.Resampling.LANCZOS


def load_icon_map(working_dir: Path) -> dict[int, Path]:
    icons: dict[int, Path] = {}
    for path in sorted(working_dir.glob("player_*.png")):
        match = re.match(r"player_(\d+)_", path.name, re.IGNORECASE)
        if match:
            slot = int(match.group(1))
            icons.setdefault(slot, path)
    return icons


def make_placeholder_icon(slot: int, size: int) -> Image.Image:
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    color = (35, 116, 216, 235) if slot <= 11 else (224, 54, 54, 235)
    draw.ellipse((2, 2, size - 3, size - 3), fill=color, outline=(255, 255, 255, 245), width=max(2, size // 18))
    label = str(slot)
    try:
        font = ImageFont.truetype("arial.ttf", max(14, size // 3))
    except OSError:
        font = ImageFont.load_default()
    bbox = draw.textbbox((0, 0), label, font=font)
    draw.text(((size - (bbox[2] - bbox[0])) / 2, (size - (bbox[3] - bbox[1])) / 2), label, fill=(255, 255, 255, 255), font=font)
    return image


def prepare_icon_cache(working_dir: Path, icon_size: int, supersampling: int, resample_name: str) -> dict[int, Image.Image]:
    icon_paths = load_icon_map(working_dir)
    cache: dict[int, Image.Image] = {}
    size = max(1, icon_size * supersampling)
    resample = resampling_filter(resample_name)
    for slot in range(1, 23):
        path = icon_paths.get(slot)
        if path and path.exists():
            icon = Image.open(path).convert("RGBA").resize((size, size), resample)
        else:
            icon = make_placeholder_icon(slot, size)
        cache[slot] = icon
    return cache


def find_ball_asset(working_dir: Path) -> Path | None:
    candidates = [
        working_dir / "football.png",
        working_dir / "ball.png",
        Path(r"C:\Users\raych\OneDrive\Documents\1x\football.png"),
        Path(r"C:\Users\raych\OneDrive\Documents\1x\ball.png"),
    ]
    for path in candidates:
        if path.exists():
            return path
    return None


def load_ball_asset(working_dir: Path, size: int, supersampling: int, resample_name: str) -> Image.Image | None:
    path = find_ball_asset(working_dir)
    if path is None:
        return None
    try:
        target_size = max(8, int(size * supersampling))
        return Image.open(path).convert("RGBA").resize((target_size, target_size), resampling_filter(resample_name))
    except OSError:
        return None


def normalize_slot(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    try:
        slot = int(value)
        return slot if 1 <= slot <= 22 else None
    except (TypeError, ValueError):
        return None


def load_layout_positions(layout: dict[str, Any]) -> dict[int, dict[str, float]]:
    positions: dict[int, dict[str, float]] = {}
    for item in layout.get("players") or []:
        if not isinstance(item, dict):
            continue
        slot = normalize_slot(item.get("slot"))
        if slot is None:
            continue
        positions[slot] = {
            "x": to_float(item.get("x"), 0.0),
            "y": to_float(item.get("y"), 0.0),
            "scale": to_float(item.get("scale"), 1.0),
        }
    return positions


def load_layout_targets(layout: dict[str, Any]) -> dict[str, dict[str, float]]:
    targets: dict[str, dict[str, float]] = {}
    for item in layout.get("ball_targets") or layout.get("ballTargets") or []:
        if not isinstance(item, dict):
            continue
        target_id = first_string(item.get("id"), item.get("name"), item.get("layer"))
        if not target_id:
            continue
        targets[target_id] = {
            "x": to_float(item.get("x"), 0.0),
            "y": to_float(item.get("y"), 0.0),
        }
    return targets


def load_movements(path: Path | None, default_duration: float) -> tuple[list[dict[str, Any]], float]:
    if not path or not path.exists():
        return [], default_duration
    data = read_json_file(path)
    rows = []
    for row in (data.get("movements") or []) + (data.get("passes") or []):
        if isinstance(row, dict):
            rows.append(row)
    duration = to_float(data.get("duration"), default_duration)
    for row in rows:
        duration = max(duration, to_float(row.get("t1") or row.get("end"), duration))
        for point in as_list(row.get("path")):
            if isinstance(point, dict):
                duration = max(duration, to_float(point.get("t"), duration))
    return rows, duration


def load_movement_json(path: Path | None) -> dict[str, Any]:
    if not path or not path.exists():
        return {}
    return read_json_file(path)


def load_ball_track(layout: dict[str, Any], movement_data: dict[str, Any], default_duration: float) -> tuple[dict[str, float] | None, list[dict[str, Any]], float, bool, int]:
    ball = movement_data.get("ball") if isinstance(movement_data.get("ball"), dict) else {}
    layout_ball = layout.get("ball") if isinstance(layout.get("ball"), dict) else {}
    marker_rows = as_list(movement_data.get("ballMarkers")) or as_list(movement_data.get("ball_markers"))
    if marker_rows:
        markers: list[dict[str, Any]] = []
        duration = default_duration
        pass_duration = to_float(movement_data.get("ballPassDuration") or movement_data.get("ball_pass_duration"), 0.25)
        for row in marker_rows:
            if not isinstance(row, dict):
                continue
            comment = first_string(row.get("comment"), row.get("target"), row.get("layer"))
            if not comment:
                continue
            marker_time = to_float(row.get("time") if row.get("time") is not None else row.get("t"), 0.0)
            markers.append({
                "marker": True,
                "time": marker_time,
                "comment": comment,
                "label": row.get("label"),
                "passDuration": pass_duration,
            })
            duration = max(duration, marker_time)
        markers.sort(key=lambda item: item["time"])
        return None, markers, duration, bool(ball.get("visible", True)), to_int(ball.get("size") or layout_ball.get("size"), 54)
    visible = bool(ball.get("visible", layout_ball.get("visible", False)))
    if not visible and not ball:
        return None, [], default_duration, False, to_int(layout_ball.get("size"), 34)

    start = ball.get("start") if isinstance(ball.get("start"), dict) else {}
    if not start:
        start = layout_ball
    start_pos = {
        "x": to_float(start.get("x"), 540.0),
        "y": to_float(start.get("y"), 960.0),
    }
    rows: list[dict[str, Any]] = []
    duration = default_duration
    for row in as_list(ball.get("movements")) + as_list(movement_data.get("ball_movements")) + as_list(movement_data.get("ballMovements")):
        if not isinstance(row, dict):
            continue
        t0 = to_float(first_value(row.get("t0"), row.get("start")), 0.0)
        t1 = to_float(first_value(row.get("t1"), row.get("end")), t0 + 0.01)
        rows.append({
            "x": to_float(row.get("x"), start_pos["x"]),
            "y": to_float(row.get("y"), start_pos["y"]),
            "t0": t0,
            "t1": max(t1, t0 + 0.01),
            "label": row.get("label"),
        })
        duration = max(duration, max(t1, t0 + 0.01))
    return start_pos, rows, duration, visible, to_int(ball.get("size") or layout_ball.get("size"), 34)


def ease(value: float, mode: str) -> float:
    x = min(1.0, max(0.0, value))
    if mode == "linear":
        return x
    if mode == "easeOutCubic":
        return 1 - pow(1 - x, 3)
    if mode == "easeInCubic":
        return x * x * x
    return 4 * x * x * x if x < 0.5 else 1 - pow(-2 * x + 2, 3) / 2


def positions_at_time(base: dict[int, dict[str, float]], movements: list[dict[str, Any]], seconds: float, easing: str) -> dict[int, dict[str, float]]:
    positions = {slot: dict(pos) for slot, pos in base.items()}
    for movement in movements:
        slot = normalize_slot(movement.get("slot"))
        if slot is None or slot not in positions:
            continue
        path = [point for point in as_list(movement.get("path")) if isinstance(point, dict)]
        if path:
            points = sorted(
                [
                    {
                        "x": to_float(point.get("x"), base[slot]["x"]),
                        "y": to_float(point.get("y"), base[slot]["y"]),
                        "t": to_float(point.get("t"), 0.0),
                    }
                    for point in path
                ],
                key=lambda item: item["t"],
            )
            if not points:
                continue
            if seconds <= points[0]["t"]:
                positions[slot]["x"] = points[0]["x"]
                positions[slot]["y"] = points[0]["y"]
                continue
            if seconds >= points[-1]["t"]:
                positions[slot]["x"] = points[-1]["x"]
                positions[slot]["y"] = points[-1]["y"]
                continue
            for index in range(len(points) - 1):
                start = points[index]
                end = points[index + 1]
                if start["t"] <= seconds <= end["t"]:
                    progress = ease((seconds - start["t"]) / max(0.01, end["t"] - start["t"]), easing)
                    positions[slot]["x"] = start["x"] + (end["x"] - start["x"]) * progress
                    positions[slot]["y"] = start["y"] + (end["y"] - start["y"]) * progress
                    break
            continue
        t0 = to_float(first_value(movement.get("t0"), movement.get("start")), 0.0)
        t1 = to_float(first_value(movement.get("t1"), movement.get("end")), t0 + 0.01)
        if seconds <= t0:
            progress = 0.0
        elif seconds >= t1:
            progress = 1.0
        else:
            progress = ease((seconds - t0) / max(0.01, t1 - t0), easing)
        base_pos = base[slot]
        if movement.get("dx") is not None or movement.get("dy") is not None:
            target_x = base_pos["x"] + to_float(movement.get("dx"), 0.0)
            target_y = base_pos["y"] + to_float(movement.get("dy"), 0.0)
        else:
            target_x = to_float(movement.get("x"), base_pos["x"])
            target_y = to_float(movement.get("y"), base_pos["y"])
        positions[slot]["x"] = base_pos["x"] + (target_x - base_pos["x"]) * progress
        positions[slot]["y"] = base_pos["y"] + (target_y - base_pos["y"]) * progress
    return positions


def ball_target_position(comment: str, positions: dict[int, dict[str, float]], targets: dict[str, dict[str, float]]) -> dict[str, float] | None:
    slot_match = re.search(r"\bslot[_\s-]*(\d{1,2})\b", str(comment), re.IGNORECASE)
    if slot_match:
        slot = normalize_slot(slot_match.group(1))
        if slot is not None and slot in positions:
            return {"x": positions[slot]["x"], "y": positions[slot]["y"]}
    if comment in targets:
        return dict(targets[comment])
    return None


def marker_ball_at_time(markers: list[dict[str, Any]], seconds: float, positions: dict[int, dict[str, float]], targets: dict[str, dict[str, float]]) -> dict[str, float] | None:
    if not markers:
        return None
    idx = 0
    for marker_index, marker in enumerate(markers):
        if seconds >= to_float(marker.get("time"), 0.0):
            idx = marker_index
    if idx >= len(markers) - 1:
        return ball_target_position(first_string(markers[-1].get("comment")), positions, targets)

    current_marker = markers[max(idx, 0)]
    next_marker = markers[idx + 1]
    arrive_time = to_float(next_marker.get("time"), 0.0)
    pass_duration = max(0.01, to_float(next_marker.get("passDuration"), 0.25))
    leave_time = arrive_time - pass_duration
    from_pos = ball_target_position(first_string(current_marker.get("comment")), positions, targets)
    to_pos = ball_target_position(first_string(next_marker.get("comment")), positions, targets)
    if from_pos is None:
        return to_pos
    if to_pos is None:
        return from_pos
    if seconds < leave_time:
        return from_pos
    progress = ease((seconds - leave_time) / max(0.01, arrive_time - leave_time), "easeInOutCubic")
    return {
        "x": from_pos["x"] + (to_pos["x"] - from_pos["x"]) * progress,
        "y": from_pos["y"] + (to_pos["y"] - from_pos["y"]) * progress,
    }


def ball_at_time(start: dict[str, float] | None, movements: list[dict[str, Any]], seconds: float, easing: str, positions: dict[int, dict[str, float]] | None = None, targets: dict[str, dict[str, float]] | None = None) -> dict[str, float] | None:
    if movements and movements[0].get("marker"):
        return marker_ball_at_time(movements, seconds, positions or {}, targets or {})
    if start is None:
        return None
    current = dict(start)
    origin = dict(start)
    for movement in movements:
        t0 = to_float(first_value(movement.get("t0"), movement.get("start")), 0.0)
        t1 = to_float(first_value(movement.get("t1"), movement.get("end")), t0 + 0.01)
        target = {
            "x": to_float(movement.get("x"), origin["x"]),
            "y": to_float(movement.get("y"), origin["y"]),
        }
        if seconds <= t0:
            continue
        if seconds >= t1:
            current = dict(target)
            origin = dict(target)
            continue
        progress = ease((seconds - t0) / max(0.01, t1 - t0), easing)
        current = {
            "x": origin["x"] + (target["x"] - origin["x"]) * progress,
            "y": origin["y"] + (target["y"] - origin["y"]) * progress,
        }
        break
    return current


def draw_ball(canvas: Image.Image, ball_pos: dict[str, float] | None, supersampling: int, size: int, ball_asset: Image.Image | None = None) -> None:
    if ball_pos is None:
        return
    cx = int(ball_pos["x"] * supersampling)
    cy = int(ball_pos["y"] * supersampling)
    if ball_asset is not None:
        shadow = Image.new("RGBA", ball_asset.size, (0, 0, 0, 0))
        shadow_draw = ImageDraw.Draw(shadow)
        shadow_draw.ellipse((0, 0, ball_asset.size[0] - 1, ball_asset.size[1] - 1), fill=(0, 0, 0, 90))
        offset = max(2, supersampling * 2)
        canvas.alpha_composite(shadow, (int(cx - ball_asset.size[0] / 2 + offset), int(cy - ball_asset.size[1] / 2 + offset)))
        canvas.alpha_composite(ball_asset, (int(cx - ball_asset.size[0] / 2), int(cy - ball_asset.size[1] / 2)))
        return
    radius = max(8, int(size * supersampling / 2))
    draw = ImageDraw.Draw(canvas)
    shadow_offset = max(2, supersampling * 2)
    draw.ellipse(
        (cx - radius + shadow_offset, cy - radius + shadow_offset, cx + radius + shadow_offset, cy + radius + shadow_offset),
        fill=(0, 0, 0, 80),
    )
    draw.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), fill=(245, 245, 238, 255), outline=(18, 18, 18, 255), width=max(2, supersampling * 2))
    seam = max(2, radius // 5)
    draw.arc((cx - seam, cy - radius + 3, cx + seam, cy + radius - 3), 90, 270, fill=(30, 30, 30, 210), width=max(1, supersampling))
    draw.arc((cx - radius + 3, cy - seam, cx + radius - 3, cy + seam), 0, 180, fill=(30, 30, 30, 210), width=max(1, supersampling))


def render_frame(background: Image.Image, icons: dict[int, Image.Image], positions: dict[int, dict[str, float]], ball_pos: dict[str, float] | None, ball_size: int, supersampling: int, width: int, height: int, icon_resampling: str, ball_asset: Image.Image | None = None) -> Image.Image:
    canvas = background.copy()
    resample = resampling_filter(icon_resampling)
    for slot in sorted(positions):
        pos = positions[slot]
        icon = icons[slot]
        scale = max(0.05, to_float(pos.get("scale"), 1.0))
        if abs(scale - 1.0) > 0.001:
            scaled_size = max(1, int(icon.size[0] * scale))
            icon_to_paste = icon.resize((scaled_size, scaled_size), resample)
        else:
            icon_to_paste = icon
        x = int(pos["x"] * supersampling - icon_to_paste.size[0] / 2)
        y = int(pos["y"] * supersampling - icon_to_paste.size[1] / 2)
        canvas.alpha_composite(icon_to_paste, (x, y))
    draw_ball(canvas, ball_pos, supersampling, ball_size, ball_asset)
    if supersampling > 1:
        canvas = canvas.resize((width, height), Image.Resampling.LANCZOS)
    return canvas.convert("RGB")


def render_scene(
    layout_path: Path,
    movement_path: Path | None,
    working_dir: Path,
    output_dir: Path,
    settings: dict[str, Any],
    ffmpeg: str,
) -> dict[str, Any]:
    layout = read_json_file(layout_path)
    scene_index = scene_index_from_path(layout_path) or to_int(layout.get("sceneIndex"), 0)
    slug = slug_from_layout_path(layout_path)
    width = to_int(settings.get("width"), DEFAULT_RENDER_SETTINGS["width"])
    height = to_int(settings.get("height"), DEFAULT_RENDER_SETTINGS["height"])
    fps = to_int(settings.get("fps"), DEFAULT_RENDER_SETTINGS["fps"])
    supersampling = max(1, to_int(settings.get("supersampling"), DEFAULT_RENDER_SETTINGS["supersampling"]))
    hold_seconds = to_float(settings.get("holdLastFrameSeconds"), DEFAULT_RENDER_SETTINGS["holdLastFrameSeconds"])
    default_scene_duration = to_float(settings.get("sceneDurationSeconds"), DEFAULT_RENDER_SETTINGS["sceneDurationSeconds"])
    default_movement_duration = to_float(settings.get("movementDurationSeconds"), DEFAULT_RENDER_SETTINGS["movementDurationSeconds"])
    crf = to_int(settings.get("crf"), DEFAULT_RENDER_SETTINGS["crf"])
    preset = first_string(settings.get("preset"), DEFAULT_RENDER_SETTINGS["preset"])
    easing = first_string(settings.get("easing"), DEFAULT_RENDER_SETTINGS["easing"])
    icon_resampling = first_string(settings.get("iconResampling"), DEFAULT_RENDER_SETTINGS["iconResampling"])

    background_path = working_dir / "background.png"
    if not background_path.exists():
        raise FileNotFoundError(f"Missing background.png in {working_dir}")
    background = resize_cover(Image.open(background_path).convert("RGBA"), width * supersampling, height * supersampling)
    icon_size = to_int(layout.get("icon_size"), 135)
    icons = prepare_icon_cache(working_dir, icon_size, supersampling, icon_resampling)
    base = load_layout_positions(layout)
    if not base:
        raise ValueError(f"No player positions found in {layout_path}")
    layout_targets = load_layout_targets(layout)
    movement_data = load_movement_json(movement_path)
    movements, movement_duration = load_movements(movement_path, default_movement_duration)
    ball_start, ball_movements, ball_duration, ball_visible, ball_size = load_ball_track(layout, movement_data, default_movement_duration)
    ball_asset = load_ball_asset(working_dir, ball_size, supersampling, icon_resampling) if ball_visible else None
    animated = bool(movements or ball_movements)
    duration = (max(movement_duration, ball_duration) if animated else default_scene_duration) + hold_seconds
    frame_count = max(1, int(math.ceil(duration * fps)))
    output_path = output_dir / f"scene_{scene_index:02d}_{slug}.mp4"
    output_dir.mkdir(parents=True, exist_ok=True)

    command = [
        ffmpeg,
        "-y",
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{width}x{height}",
        "-r", str(fps),
        "-i", "pipe:0",
        "-an",
        "-c:v", "libx264",
        "-preset", preset,
        "-crf", str(crf),
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(output_path),
    ]
    process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert process.stdin is not None
    try:
        for frame in range(frame_count):
            seconds = frame / fps
            positions = positions_at_time(base, movements, seconds, easing) if animated else base
            ball_pos = ball_at_time(ball_start, ball_movements, seconds, easing, positions, layout_targets) if ball_visible else None
            process.stdin.write(render_frame(background, icons, positions, ball_pos, ball_size, supersampling, width, height, icon_resampling, ball_asset).tobytes())
        process.stdin.close()
        stderr = process.stderr.read().decode("utf-8", errors="replace") if process.stderr else ""
        stdout = process.stdout.read().decode("utf-8", errors="replace") if process.stdout else ""
        return_code = process.wait()
    finally:
        if process.stdin and not process.stdin.closed:
            process.stdin.close()
    if return_code != 0:
        raise RuntimeError(f"ffmpeg failed for {layout_path.name}: {stderr[-2000:]}")

    return {
        "status": "rendered",
        "sceneIndex": scene_index,
        "sceneLabel": layout.get("scene_label") or layout.get("half") or slug,
        "layoutJsonPath": str(layout_path),
        "movementJsonPath": str(movement_path) if movement_path and movement_path.exists() else None,
        "outputMp4Path": str(output_path),
        "animated": animated,
        "movementCount": len(movements),
        "ballVisible": ball_visible,
        "ballMovementCount": len(ball_movements),
        "ballAssetPath": str(find_ball_asset(working_dir)) if ball_visible and find_ball_asset(working_dir) else "",
        "durationSeconds": round(duration, 3),
        "frameCount": frame_count,
        "width": width,
        "height": height,
        "fps": fps,
        "bytes": output_path.stat().st_size if output_path.exists() else 0,
        "ffmpegStdout": stdout[-1000:],
        "ffmpegStderrTail": stderr[-2000:],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Batch render FootBMac layout/movement scene pairs directly to MP4.")
    parser.add_argument("--working-directory", required=True)
    parser.add_argument("--output-directory", default="")
    parser.add_argument("--input-json", default="")
    parser.add_argument("--expected-scene-count", type=int, default=0)
    parser.add_argument("--wait-timeout-seconds", type=int, default=1800)
    parser.add_argument("--poll-seconds", type=float, default=1.0)
    parser.add_argument("--stable-seconds", type=float, default=2.0)
    parser.add_argument("--width", type=int, default=0)
    parser.add_argument("--height", type=int, default=0)
    parser.add_argument("--fps", type=int, default=0)
    parser.add_argument("--crf", type=int, default=-1)
    parser.add_argument("--preset", default="")
    parser.add_argument("--scene-duration-seconds", type=float, default=0)
    parser.add_argument("--hold-last-frame-seconds", type=float, default=-1)
    parser.add_argument("--movement-duration-seconds", type=float, default=0)
    parser.add_argument("--supersampling", type=int, default=0)
    parser.add_argument("--easing", default="")
    parser.add_argument("--ffmpeg-path", default="")
    args = parser.parse_args()

    payload = read_json_arg(args.input_json)
    working_dir = Path(args.working_directory).resolve()
    if not working_dir.exists():
        raise FileNotFoundError(f"Working directory does not exist: {working_dir}")

    output_dir = Path(first_value(args.output_directory, payload.get("outputDirectory"), working_dir / "scene_pairs" / "renders")).resolve()
    settings = dict(DEFAULT_RENDER_SETTINGS)
    overrides = {
        "width": args.width or payload.get("width"),
        "height": args.height or payload.get("height"),
        "fps": args.fps or payload.get("fps"),
        "crf": args.crf if args.crf >= 0 else payload.get("crf"),
        "preset": args.preset or payload.get("preset"),
        "sceneDurationSeconds": args.scene_duration_seconds or payload.get("sceneDurationSeconds"),
        "holdLastFrameSeconds": args.hold_last_frame_seconds if args.hold_last_frame_seconds >= 0 else payload.get("holdLastFrameSeconds"),
        "movementDurationSeconds": args.movement_duration_seconds or payload.get("movementDurationSeconds"),
        "supersampling": args.supersampling or payload.get("supersampling"),
        "easing": args.easing or payload.get("easing"),
    }
    for key, value in overrides.items():
        if value not in (None, ""):
            settings[key] = value

    expected_count = load_expected_scene_count(working_dir, args.expected_scene_count or to_int(payload.get("expectedSceneCount"), 0))
    wait_result = wait_for_scene_pairs(working_dir, expected_count, args.wait_timeout_seconds, args.poll_seconds, args.stable_seconds)
    layouts_dir = working_dir / "scene_pairs" / "layouts"
    movements_dir = working_dir / "scene_pairs" / "movements"
    layout_paths = sorted(layouts_dir.glob("layout_scene_*.json"), key=lambda path: scene_index_from_path(path) or 9999)
    ffmpeg = ffmpeg_path(first_string(args.ffmpeg_path, payload.get("ffmpegPath")))

    renders: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for layout_path in layout_paths:
        idx = scene_index_from_path(layout_path)
        expected_has_movement = scene_has_expected_movement(working_dir, idx or 0)
        slug = slug_from_layout_path(layout_path)
        movement_path = movements_dir / f"movement_scene_{idx:02d}_{slug}.json" if idx else None
        if expected_has_movement is False:
            if not movement_path or not movement_path.exists() or not load_movement_json(movement_path).get("ball"):
                movement_path = None
        try:
            renders.append(render_scene(layout_path, movement_path if movement_path and movement_path.exists() else None, working_dir, output_dir, settings, ffmpeg))
        except Exception as exc:
            errors.append({"layoutJsonPath": str(layout_path), "error": str(exc)})

    manifest = {
        "status": "FOOTBMAC_MP4_BATCH_RENDERED" if not errors else "FOOTBMAC_MP4_BATCH_RENDER_PARTIAL",
        "message": "FootBMac scene layout/movement pairs were rendered directly to MP4.",
        "workingDirectory": str(working_dir),
        "outputDirectory": str(output_dir),
        "expectedSceneCount": expected_count,
        "renderCount": len(renders),
        "errorCount": len(errors),
        "staticRenderCount": len([item for item in renders if not item.get("animated")]),
        "animatedRenderCount": len([item for item in renders if item.get("animated")]),
        "settings": settings,
        "wait": wait_result,
        "renders": renders,
        "errors": errors,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    manifest_path = output_dir / "mp4_render_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    manifest["manifestPath"] = str(manifest_path)
    print(json.dumps(manifest, ensure_ascii=False))
    return 0 if not errors else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}, indent=2, ensure_ascii=False), file=sys.stdout)
        raise SystemExit(1)
