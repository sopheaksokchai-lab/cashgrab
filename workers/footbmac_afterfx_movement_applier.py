#!/usr/bin/env python3
from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


DEFAULT_WORKING_DIR = Path(r"C:\Users\raych\OneDrive\Documents\FootbMac Working Dir")
DEFAULT_PROJECT_NAME = "footbmac_afterfx_import.aep"
DEFAULT_JSX_NAME = "footbmac_afterfx_movement_apply_generated.jsx"
DEFAULT_RESULT_NAME = "footbmac_afterfx_movement_apply_result.json"


def read_json_arg(value: str) -> dict[str, Any]:
    if not value:
        return {}
    try:
        parsed = json.loads(value)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def first_value(*values: Any) -> Any:
    for value in values:
        if value is not None and value != "":
            return value
    return None


def sanitize_file_name(value: Any, fallback: str = "footbmac_agent_movement.json") -> str:
    raw = str(value or fallback).strip() or fallback
    if not raw.lower().endswith(".json"):
        raw += ".json"
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", raw)
    cleaned = re.sub(r"\s+", "_", cleaned).strip("._")
    return (cleaned or fallback)[:120]


def bool_value(value: Any, default: bool = False) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "y", "on"}


def ae_path(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/")


def jsx_string(value: Any) -> str:
    return json.dumps("" if value is None else str(value), ensure_ascii=False)


def find_after_effects_exe(explicit: str = "") -> Path:
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    env_path = os.environ.get("AFTERFX_EXE") or os.environ.get("AFTER_EFFECTS_EXE")
    if env_path:
        candidates.append(Path(env_path))

    adobe_root = Path(r"C:\Program Files\Adobe")
    if adobe_root.exists():
        candidates.extend(sorted(adobe_root.glob(r"Adobe After Effects *\Support Files\AfterFX.exe"), reverse=True))

    for year in range(2028, 2018, -1):
        candidates.append(Path(rf"C:\Program Files\Adobe\Adobe After Effects {year}\Support Files\AfterFX.exe"))

    for candidate in candidates:
        if candidate and candidate.exists():
            return candidate.resolve()
    raise FileNotFoundError(
        "AfterFX.exe was not found. Pass afterEffectsExe, set AFTERFX_EXE, or install After Effects under C:\\Program Files\\Adobe."
    )


def afterfx_is_running() -> bool:
    if os.name != "nt":
        return True
    try:
        result = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq AfterFX.exe", "/FO", "CSV", "/NH"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        return "AfterFX.exe" in (result.stdout or "")
    except Exception:
        return True


def read_json_file(path: Path) -> dict[str, Any]:
    try:
        parsed = json.loads(path.read_text(encoding="utf-8-sig"))
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def remove_stale_output(path: Path) -> None:
    try:
        if path.exists():
            path.unlink()
    except Exception:
        pass


def click_afterfx_compatibility_dialog(timeout_seconds: int = 20) -> dict[str, Any]:
    if os.name != "nt":
        return {"status": "skipped", "reason": "windows_only"}
    ps_command = r'''
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$deadline = (Get-Date).AddSeconds(__TIMEOUT__)
$result = [ordered]@{ status = "not_found"; clicked = $false; attempts = 0; windowName = $null; buttonName = $null; error = $null }
while ((Get-Date) -lt $deadline) {
  $result.attempts++
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $buttonCondition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $buttons = $root.FindAll([System.Windows.Automation.TreeScope]::Subtree, $buttonCondition)
  foreach ($button in $buttons) {
    $name = $button.Current.Name
    if ($name -match '^Continue with known issues$') {
      $window = $button
      while ($window -ne $null -and $window.Current.ControlType.ProgrammaticName -ne 'ControlType.Window') {
        $window = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($window)
      }
      $result.windowName = if ($window -ne $null) { $window.Current.Name } else { $null }
      $result.buttonName = $name
      $pattern = $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      $pattern.Invoke()
      $result.status = "clicked"
      $result.clicked = $true
      $result | ConvertTo-Json -Compress
      exit 0
    }
  }
  Start-Sleep -Milliseconds 500
}
$result | ConvertTo-Json -Compress
'''.replace("__TIMEOUT__", str(max(1, int(timeout_seconds))))
    try:
        result = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_command],
            capture_output=True,
            text=True,
            timeout=max(5, timeout_seconds + 5),
        )
        text = (result.stdout or "").strip()
        parsed = json.loads(text) if text else {}
        if result.returncode != 0:
            parsed["status"] = "failed"
            parsed["error"] = (result.stderr or "").strip() or f"PowerShell exited with {result.returncode}."
        if parsed.get("status") == "clicked":
            return parsed
        fallback = click_afterfx_compatibility_dialog_by_window(max(1, timeout_seconds - 1))
        fallback["uiaResult"] = parsed
        return fallback
    except Exception as err:
        fallback = click_afterfx_compatibility_dialog_by_window(timeout_seconds)
        fallback["uiaResult"] = {"status": "failed", "clicked": False, "error": str(err)}
        return fallback


def click_afterfx_compatibility_dialog_by_window(timeout_seconds: int = 8) -> dict[str, Any]:
    if os.name != "nt":
        return {"status": "skipped", "reason": "windows_only"}

    user32 = ctypes.windll.user32

    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_long),
            ("top", ctypes.c_long),
            ("right", ctypes.c_long),
            ("bottom", ctypes.c_long),
        ]

    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

    def visible_report_windows() -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []

        def enum_proc(hwnd: int, _lparam: int) -> bool:
            if not user32.IsWindowVisible(hwnd):
                return True
            title_buf = ctypes.create_unicode_buffer(512)
            class_buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, title_buf, 512)
            user32.GetClassNameW(hwnd, class_buf, 256)
            title = title_buf.value or ""
            class_name = class_buf.value or ""
            if title == "System Compatibility Report" and class_name == "#32770":
                rect = RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(rect))
                found.append({
                    "hwnd": int(hwnd),
                    "title": title,
                    "className": class_name,
                    "rect": [rect.left, rect.top, rect.right, rect.bottom],
                })
            return True

        callback = EnumWindowsProc(enum_proc)
        user32.EnumWindows(callback, 0)
        return found

    deadline = time.time() + max(1, timeout_seconds)
    last_windows: list[dict[str, Any]] = []
    while time.time() < deadline:
        windows = visible_report_windows()
        last_windows = windows
        if windows:
            window = windows[0]
            left, top, right, bottom = window["rect"]
            click_x = right - 128
            click_y = bottom - 52
            user32.SetForegroundWindow(window["hwnd"])
            time.sleep(0.2)
            user32.SetCursorPos(int(click_x), int(click_y))
            user32.mouse_event(0x0002, 0, 0, 0, 0)
            time.sleep(0.05)
            user32.mouse_event(0x0004, 0, 0, 0, 0)
            return {
                "status": "clicked",
                "clicked": True,
                "method": "window_coordinate_fallback",
                "window": window,
                "clickPoint": [int(click_x), int(click_y)],
            }
        time.sleep(0.25)
    return {
        "status": "not_found",
        "clicked": False,
        "method": "window_coordinate_fallback",
        "windows": last_windows,
    }


def launch_afterfx_script(after_effects_exe: Path, jsx_path: Path) -> dict[str, Any]:
    started_at = time.time()
    attempt: dict[str, Any] = {
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "method": "direct",
        "processId": None,
        "returnCode": None,
        "error": "",
    }
    try:
        if os.name == "nt":
            ps_command = (
                "$p = Start-Process -FilePath "
                + json.dumps(str(after_effects_exe))
                + " -ArgumentList @('-r', "
                + json.dumps(str(jsx_path))
                + ") -WorkingDirectory "
                + json.dumps(str(after_effects_exe.parent))
                + " -PassThru; $p.Id"
            )
            process = subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_command],
                capture_output=True,
                text=True,
                timeout=20,
            )
            attempt["method"] = "powershell_start_process"
            attempt["returnCode"] = process.returncode
            stdout = (process.stdout or "").strip()
            stderr = (process.stderr or "").strip()
            if stdout:
                try:
                    attempt["processId"] = int(stdout.splitlines()[-1].strip())
                except Exception:
                    attempt["processId"] = stdout
            if stderr:
                attempt["stderr"] = stderr
            if process.returncode != 0:
                attempt["error"] = stderr or f"PowerShell Start-Process exited with {process.returncode}."
        else:
            process = subprocess.Popen([str(after_effects_exe), "-r", str(jsx_path)], cwd=str(after_effects_exe.parent))
            attempt["processId"] = process.pid
    except Exception as err:
        attempt["error"] = str(err)
    attempt["elapsedSeconds"] = round(time.time() - started_at, 2)
    return attempt


def wait_for_apply_result(result_output: Path, timeout_seconds: int, poll_seconds: float) -> dict[str, Any]:
    deadline = time.time() + max(1, timeout_seconds)
    last_state: dict[str, Any] = {}
    while time.time() < deadline:
        result_exists = result_output.exists()
        ae_result = read_json_file(result_output) if result_exists else {}
        last_state = {
            "resultExists": result_exists,
            "aeResult": ae_result,
            "afterEffectsRunning": afterfx_is_running(),
        }
        if result_exists and ae_result.get("status") == "failed":
            return {
                **last_state,
                "status": "failed",
                "error": ae_result.get("error") or "After Effects reported movement apply failure.",
            }
        if result_exists and ae_result.get("status") == "completed":
            applied_count = int(ae_result.get("appliedCount") or 0)
            movement_count = int(ae_result.get("movementCount") or 0)
            if movement_count > 0 and applied_count <= 0:
                return {
                    **last_state,
                    "status": "failed",
                    "error": "After Effects ran the movement script but applied 0 movements.",
                }
            return {**last_state, "status": "completed", "error": ""}
        if not last_state["afterEffectsRunning"] and not result_exists:
            return {
                **last_state,
                "status": "failed",
                "error": "After Effects exited before writing movement apply result JSON.",
            }
        time.sleep(max(0.25, poll_seconds))
    return {
        **last_state,
        "status": "failed",
        "error": f"Timed out after {timeout_seconds}s waiting for movement apply result JSON.",
    }


def run_afterfx_script_until_result(
    after_effects_exe: Path,
    jsx_path: Path,
    result_output: Path,
    timeout_seconds: int,
    poll_seconds: float,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    deadline = time.time() + max(1, timeout_seconds)
    attempts: list[dict[str, Any]] = []
    last_verification: dict[str, Any] = {}
    while time.time() < deadline:
        verification = wait_for_apply_result(result_output, 1, poll_seconds)
        last_verification = verification
        if verification.get("status") == "completed":
            return verification, attempts
        if verification.get("status") == "failed" and verification.get("resultExists"):
            return verification, attempts

        attempts.append(launch_afterfx_script(after_effects_exe, jsx_path))
        attempts[-1]["compatibilityDialog"] = click_afterfx_compatibility_dialog(8)
        attempt_deadline = min(deadline, time.time() + 12)
        while time.time() < attempt_deadline:
            verification = wait_for_apply_result(result_output, 1, poll_seconds)
            last_verification = verification
            if verification.get("status") == "completed":
                return verification, attempts
            if verification.get("status") == "failed" and verification.get("resultExists"):
                return verification, attempts
            if not afterfx_is_running():
                return {
                    **last_verification,
                    "status": "failed",
                    "error": "After Effects exited before writing movement apply result JSON.",
                }, attempts
            time.sleep(max(0.5, poll_seconds))

    return {
        **last_verification,
        "status": "failed",
        "error": "Timed out waiting for After Effects to run the movement JSX.",
    }, attempts


def load_movement(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError("Movement JSON must be an object.")
    movements = data.get("movements")
    groups = data.get("groupMovements") or data.get("group_movements")
    passes = data.get("passes")
    if not isinstance(movements, list) and not isinstance(groups, list) and not isinstance(passes, list):
        raise ValueError("Movement JSON needs movements, groupMovements, or passes.")
    return data


def parse_json_object_from_text(value: Any) -> dict[str, Any]:
    if not isinstance(value, str) or not value.strip():
        return {}
    text = value.strip()
    candidates = [text]
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fenced:
        candidates.append(fenced.group(1).strip())
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        candidates.append(text[start:end + 1])
    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue
    return {}


def movement_like(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    return any(isinstance(value.get(key), list) for key in ("movements", "groupMovements", "group_movements", "passes"))


def snapshot_like(value: Any) -> bool:
    return isinstance(value, dict) and value.get("currentTimeSeconds") is not None


def find_ae_snapshot(payload: dict[str, Any]) -> dict[str, Any]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}
    parsed = payload.get("parsed") if isinstance(payload.get("parsed"), dict) else {}
    input_parsed = input_payload.get("parsed") if isinstance(input_payload.get("parsed"), dict) else {}
    candidates = [
        payload.get("aeSnapshot"),
        data.get("aeSnapshot"),
        parsed.get("aeSnapshot"),
        input_payload.get("aeSnapshot"),
        input_data.get("aeSnapshot"),
        input_parsed.get("aeSnapshot"),
    ]
    for candidate in candidates:
        if snapshot_like(candidate):
            return dict(candidate)
    return {}


def find_inline_movement(payload: dict[str, Any]) -> dict[str, Any]:
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}

    candidates: list[Any] = [
        payload,
        payload.get("movement"),
        payload.get("parsed"),
        data,
        data.get("movement"),
        data.get("parsed"),
        input_payload,
        input_payload.get("movement"),
        input_payload.get("parsed"),
        input_data,
        input_data.get("movement"),
        input_data.get("parsed"),
        parse_json_object_from_text(payload.get("raw")),
        parse_json_object_from_text(input_payload.get("raw")),
        parse_json_object_from_text(input_payload.get("content")),
    ]
    for candidate in candidates:
        if movement_like(candidate):
            return dict(candidate)
    return {}


def ensure_movement_json_file(payload: dict[str, Any], working_dir: Path, explicit_path: Any) -> Path:
    if explicit_path:
        return Path(explicit_path).resolve()

    inline = find_inline_movement(payload)
    if not inline:
        return (working_dir / "footbmac_movement.json").resolve()

    ae_snapshot = find_ae_snapshot(payload)
    if ae_snapshot and "aeSnapshot" not in inline:
        inline["aeSnapshot"] = ae_snapshot
    if "schemaVersion" not in inline:
        inline["schemaVersion"] = "footbmac.movement.v1"
    if "name" not in inline:
        inline["name"] = "FootbMac agent movement"
    if "duration" not in inline:
        inline["duration"] = 10
    inline.setdefault("passes", [])

    file_name = sanitize_file_name(inline.get("fileName") or inline.get("id") or inline.get("name") or "footbmac_agent_movement.json")
    movement_path = (working_dir / file_name).resolve()
    movement_path.write_text(json.dumps(inline, indent=2, ensure_ascii=False), encoding="utf-8")
    return movement_path


def build_jsx(movement_json: Path, working_dir: Path, project_path: Path, result_output: Path) -> str:
    return f"""/*
Generated by footbmac_afterfx_movement_applier.py.
Applies FootbMac movement JSON to the active/imported tactical board comp.
*/

(function () {{
    app.beginUndoGroup("FootbMac Apply Movement JSON");

    var movementJsonPath = {jsx_string(ae_path(movement_json))};
    var projectPath = {jsx_string(ae_path(project_path))};
    var resultOutputPath = {jsx_string(ae_path(result_output))};

    function readTextFile(file) {{
        file.open("r");
        var text = file.read();
        file.close();
        return text;
    }}

    function parseJson(text) {{
        try {{
            return JSON.parse(text);
        }} catch (e) {{
            return eval("(" + text + ")");
        }}
    }}

    function jsonEscape(value) {{
        return String(value === undefined || value === null ? "" : value)
            .replace(/\\\\/g, "\\\\\\\\")
            .replace(/"/g, "\\\\\\"")
            .replace(/\\r/g, "\\\\r")
            .replace(/\\n/g, "\\\\n");
    }}

    function writeResult(payload) {{
        var file = new File(resultOutputPath);
        file.encoding = "UTF-8";
        file.open("w");
        var lines = ["{{"];
        var first = true;
        for (var key in payload) {{
            if (!payload.hasOwnProperty(key)) continue;
            if (!first) lines.push(",");
            first = false;
            var value = payload[key];
            if (typeof value === "number" || typeof value === "boolean") {{
                lines.push("\\n  \\"" + key + "\\": " + value);
            }} else {{
                lines.push("\\n  \\"" + key + "\\": \\"" + jsonEscape(value) + "\\"");
            }}
        }}
        lines.push("\\n}}");
        file.write(lines.join(""));
        file.close();
    }}

    function getComp() {{
        if (app.project && app.project.activeItem instanceof CompItem) return app.project.activeItem;
        for (var i = 1; i <= app.project.numItems; i++) {{
            if (app.project.item(i) instanceof CompItem) return app.project.item(i);
        }}
        return null;
    }}

    function layerName(layer) {{
        return String(layer.name || "");
    }}

    function findLayerForSlot(comp, slot) {{
        var s = parseInt(slot, 10);
        if (isNaN(s)) return null;
        var pad = (s < 10 ? "0" : "") + s;
        var exact = String(s);
        var slotTag = "slot_" + pad;
        for (var i = 1; i <= comp.numLayers; i++) {{
            var name = layerName(comp.layer(i));
            if (name === exact || name === pad) return comp.layer(i);
        }}
        for (var j = 1; j <= comp.numLayers; j++) {{
            var low = layerName(comp.layer(j)).toLowerCase();
            if (low.indexOf(slotTag) === 0 || low.indexOf(slotTag + " ") >= 0 || low.indexOf(slotTag + "_") >= 0 || low.indexOf("player_" + pad) >= 0) {{
                return comp.layer(j);
            }}
        }}
        return null;
    }}

    function numberValue(value, fallback) {{
        var n = parseFloat(value);
        return isNaN(n) ? fallback : n;
    }}

    function addMovement(out, item, sourceType) {{
        if (!item) return;
        if (item.slot !== undefined && item.slot !== null) {{
            out.push({{
                slot: item.slot,
                dx: numberValue(item.dx, 0),
                dy: numberValue(item.dy, 0),
                t0: numberValue(item.t0 !== undefined ? item.t0 : item.start, 0),
                t1: numberValue(item.t1 !== undefined ? item.t1 : item.end, 1),
                sourceType: sourceType
            }});
        }}
    }}

    function expandMovements(data) {{
        var out = [];
        var snapshot = data.aeSnapshot || {{}};
        var hasCapturedTime = snapshot.status === "completed" && snapshot.currentTimeSeconds !== undefined && snapshot.currentTimeSeconds !== null && !isNaN(parseFloat(snapshot.currentTimeSeconds));
        var capturedTime = hasCapturedTime ? parseFloat(snapshot.currentTimeSeconds) : 0;
        var direct = data.movements instanceof Array ? data.movements : [];
        for (var i = 0; i < direct.length; i++) addMovement(out, direct[i], "movement");

        var groups = data.groupMovements instanceof Array ? data.groupMovements : (data.group_movements instanceof Array ? data.group_movements : []);
        for (var g = 0; g < groups.length; g++) {{
            var group = groups[g] || {{}};
            var slots = group.slots instanceof Array ? group.slots : [];
            for (var s = 0; s < slots.length; s++) {{
                addMovement(out, {{
                    slot: slots[s],
                    dx: group.dx,
                    dy: group.dy,
                    t0: group.t0 !== undefined ? group.t0 : group.start,
                    t1: group.t1 !== undefined ? group.t1 : group.end
                }}, "groupMovement");
            }}
        }}

        var passes = data.passes instanceof Array ? data.passes : [];
        for (var p = 0; p < passes.length; p++) {{
            addMovement(out, passes[p], "pass");
        }}
        for (var m = 0; m < out.length; m++) {{
            out[m].capturedTimelineTime = hasCapturedTime ? capturedTime : null;
            out[m].usesCapturedTimeline = hasCapturedTime;
            if (hasCapturedTime) {{
                var relativeStart = out[m].t0;
                var relativeEnd = out[m].t1;
                out[m].t0 = capturedTime + relativeStart;
                out[m].t1 = capturedTime + relativeEnd;
            }}
        }}
        return out;
    }}

    try {{
        var projectFile = new File(projectPath);
        if (projectFile.exists && app.project && app.project.numItems === 0) {{
            app.open(projectFile);
        }}

        var movementFile = new File(movementJsonPath);
        if (!movementFile.exists) throw new Error("Movement JSON not found: " + movementJsonPath);
        var data = parseJson(readTextFile(movementFile));
        var comp = getComp();
        if (!comp) throw new Error("No active or imported comp found.");

        var moves = expandMovements(data);
        var applied = 0;
        var missing = 0;
        for (var i = 0; i < moves.length; i++) {{
            var move = moves[i];
            var layer = findLayerForSlot(comp, move.slot);
            if (!layer) {{
                missing++;
                continue;
            }}
            var pos = layer.property("ADBE Transform Group").property("ADBE Position");
            var start = Math.max(0, move.t0);
            var end = Math.max(start + 0.01, move.t1);
            var base = pos.valueAtTime(start, false);
            var next = [base[0] + move.dx, base[1] + move.dy];
            pos.setValueAtTime(start, base);
            pos.setValueAtTime(end, next);
            applied++;
        }}

        try {{
            app.project.save();
        }} catch (saveError) {{}}

        writeResult({{
            status: "completed",
            movementJsonPath: movementJsonPath,
            compName: comp.name,
            movementCount: moves.length,
            appliedCount: applied,
            missingCount: missing,
            capturedTimelineTime: data.aeSnapshot && data.aeSnapshot.currentTimeSeconds !== undefined ? data.aeSnapshot.currentTimeSeconds : "",
            usedCapturedTimeline: data.aeSnapshot && data.aeSnapshot.status === "completed"
        }});
    }} catch (error) {{
        writeResult({{
            status: "failed",
            movementJsonPath: movementJsonPath,
            error: error.toString()
        }});
    }} finally {{
        app.endUndoGroup();
    }}
}})();
"""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Apply a FootbMac movement JSON file in After Effects.")
    parser.add_argument("--working-directory", default="")
    parser.add_argument("--movement-json", default="")
    parser.add_argument("--project-path", default="")
    parser.add_argument("--after-effects-exe", default="")
    parser.add_argument("--jsx-output", default="")
    parser.add_argument("--result-output", default="")
    parser.add_argument("--timeout-seconds", type=int, default=1800)
    parser.add_argument("--poll-seconds", type=float, default=1.0)
    parser.add_argument("--wait", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--input-json", default="")
    args = parser.parse_args(argv)

    payload = read_json_arg(args.input_json)
    input_payload = payload.get("inputPayload") if isinstance(payload.get("inputPayload"), dict) else {}
    input_data = input_payload.get("data") if isinstance(input_payload.get("data"), dict) else {}

    working_dir = Path(first_value(args.working_directory, payload.get("workingDirectory"), input_data.get("workingDirectory"), DEFAULT_WORKING_DIR)).resolve()
    explicit_movement_json = first_value(
        args.movement_json,
        payload.get("movementJsonPath"),
        payload.get("movement_json_path"),
        input_data.get("movementJsonPath"),
        input_data.get("movement_json_path"),
        input_payload.get("movementJsonPath"),
        input_payload.get("movement_json_path"),
    )
    movement_json = ensure_movement_json_file(payload, working_dir, explicit_movement_json)
    project_path = Path(first_value(args.project_path, payload.get("projectPath"), input_data.get("projectPath"), working_dir / DEFAULT_PROJECT_NAME)).resolve()
    jsx_output = Path(first_value(args.jsx_output, payload.get("jsxOutput"), working_dir / DEFAULT_JSX_NAME)).resolve()
    result_output = Path(first_value(args.result_output, payload.get("resultOutput"), working_dir / DEFAULT_RESULT_NAME)).resolve()
    dry_run = bool_value(payload.get("dryRun"), args.dry_run)

    if not working_dir.exists():
        raise FileNotFoundError(f"Working directory does not exist: {working_dir}")
    if not movement_json.exists():
        raise FileNotFoundError(f"Movement JSON does not exist: {movement_json}")
    movement = load_movement(movement_json)
    after_effects_exe = find_after_effects_exe(first_value(args.after_effects_exe, payload.get("afterEffectsExe"), ""))

    jsx_output.write_text(build_jsx(movement_json, working_dir, project_path, result_output), encoding="utf-8")
    if not dry_run:
        remove_stale_output(result_output)

    result: dict[str, Any] = {
        "status": "dry_run" if dry_run else "pending",
        "workingDirectory": str(working_dir),
        "movementJsonPath": str(movement_json),
        "movementName": movement.get("name"),
        "projectPath": str(project_path),
        "projectExists": project_path.exists(),
        "jsxPath": str(jsx_output),
        "resultPath": str(result_output),
        "dryRun": dry_run,
    }
    if dry_run:
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 0

    verification, attempts = run_afterfx_script_until_result(
        after_effects_exe,
        jsx_output,
        result_output,
        args.timeout_seconds,
        args.poll_seconds,
    )
    completed = verification.get("status") == "completed"
    result.update({
        "status": "completed" if completed else "failed",
        "message": (
            "After Effects movement applied."
            if completed
            else "After Effects movement apply failed before verified completion."
        ),
        "afterEffectsExe": str(after_effects_exe),
        "waited": True,
        "scriptLaunchAttempts": attempts,
        "verification": verification,
    })
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}, indent=2), file=sys.stdout)
        raise SystemExit(1)
