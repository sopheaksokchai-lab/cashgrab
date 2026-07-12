#!/usr/bin/env python3
from __future__ import annotations

import argparse
import ctypes
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


DEFAULT_WORKING_DIR = Path(r"C:\Users\raych\OneDrive\Documents\FootbMac Working Dir")
DEFAULT_PROJECT_NAME = "footbmac_afterfx_import.aep"
DEFAULT_JSX_NAME = "footbmac_afterfx_import_generated.jsx"
DEFAULT_RESULT_NAME = "footbmac_afterfx_import_result.json"


def now_status() -> str:
    return "completed"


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


def command_line_launcher(after_effects_exe: Path) -> Path:
    return after_effects_exe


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


def wait_for_afterfx_process(timeout_seconds: int) -> bool:
    deadline = time.time() + max(1, timeout_seconds)
    while time.time() < deadline:
        if afterfx_is_running():
            return True
        time.sleep(1)
    return afterfx_is_running()


def launch_afterfx_script(after_effects_exe: Path, jsx_output: Path) -> dict[str, Any]:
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
                + json.dumps(str(jsx_output))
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
            process = subprocess.Popen([str(after_effects_exe), "-r", str(jsx_output)], cwd=str(after_effects_exe.parent))
            attempt["processId"] = process.pid
    except Exception as err:
        attempt["error"] = str(err)
    attempt["elapsedSeconds"] = round(time.time() - started_at, 2)
    return attempt


def run_afterfx_script_until_started(
    after_effects_exe: Path,
    jsx_output: Path,
    log_output: Path,
    project_output: Path,
    result_output: Path,
    timeout_seconds: int,
    poll_seconds: float,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    deadline = time.time() + max(1, timeout_seconds)
    attempts: list[dict[str, Any]] = []
    last_verification: dict[str, Any] = {}

    def terminal_before_deadline(verification: dict[str, Any]) -> bool:
        if verification.get("status") == "completed":
            return True
        if verification.get("resultExists") and (verification.get("aeResult") or {}).get("status") == "failed":
            return True
        return "exited" in str(verification.get("error") or "").lower()

    while time.time() < deadline:
        verification = wait_for_afterfx_outputs(project_output, result_output, 1, poll_seconds)
        last_verification = verification
        if terminal_before_deadline(verification):
            return verification, attempts

        if log_output.exists():
            remaining = max(1, int(deadline - time.time()))
            verification = wait_for_afterfx_outputs(project_output, result_output, remaining, poll_seconds)
            return verification, attempts

        attempts.append(launch_afterfx_script(after_effects_exe, jsx_output))
        script_start_deadline = min(deadline, time.time() + 12)
        while time.time() < script_start_deadline:
            verification = wait_for_afterfx_outputs(project_output, result_output, 1, poll_seconds)
            last_verification = verification
            if terminal_before_deadline(verification):
                return verification, attempts
            if log_output.exists():
                remaining = max(1, int(deadline - time.time()))
                verification = wait_for_afterfx_outputs(project_output, result_output, remaining, poll_seconds)
                return verification, attempts
            if not afterfx_is_running():
                return {
                    **last_verification,
                    "status": "failed",
                    "error": "After Effects exited before the JSX import started.",
                }, attempts
            time.sleep(max(0.5, poll_seconds))

    return {
        **last_verification,
        "status": "failed",
        "error": "Timed out waiting for After Effects to start the JSX import.",
    }, attempts


def confirm_afterfx_loaded(working_dir: Path, jsx_output: Path) -> bool:
    message = (
        "After Effects has been launched.\n\n"
        "Wait until After Effects is fully loaded and ready, then click OK to run the FootbMac import JSX.\n\n"
        f"Working folder:\n{working_dir}\n\n"
        f"JSX:\n{jsx_output}"
    )
    if os.name == "nt":
        result = ctypes.windll.user32.MessageBoxW(
            None,
            message,
            "FootbMac AfterFX Import",
            0x00000001 | 0x00000040 | 0x00040000,
        )
        return result == 1
    print(message, file=sys.stderr)
    input("Press Enter when After Effects is fully loaded, or Ctrl+C to cancel...")
    return True


def read_json_file(path: Path) -> dict[str, Any]:
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def remove_stale_output(path: Path) -> None:
    try:
        if path.exists():
            path.unlink()
    except Exception:
        pass


def wait_for_afterfx_outputs(project_output: Path, result_output: Path, timeout_seconds: int, poll_seconds: float) -> dict[str, Any]:
    deadline = time.time() + max(1, timeout_seconds)
    last_state: dict[str, Any] = {}
    while time.time() < deadline:
        project_exists = project_output.exists()
        result_exists = result_output.exists()
        ae_result = read_json_file(result_output) if result_exists else {}
        last_state = {
            "projectExists": project_exists,
            "resultExists": result_exists,
            "aeResult": ae_result,
            "afterEffectsRunning": afterfx_is_running(),
        }
        if result_exists and ae_result.get("status") == "failed":
            return {
                **last_state,
                "status": "failed",
                "error": ae_result.get("error") or "After Effects reported import failure.",
            }
        if project_exists and result_exists and ae_result.get("status") == "completed":
            return {**last_state, "status": "completed", "error": ""}
        if not last_state["afterEffectsRunning"] and not project_exists and not result_exists:
            return {
                **last_state,
                "status": "failed",
                "error": "After Effects exited before creating the AEP or result JSON.",
            }
        time.sleep(max(0.25, poll_seconds))
    return {
        **last_state,
        "status": "failed",
        "error": f"Timed out after {timeout_seconds}s waiting for AEP and AE result JSON.",
    }


def load_layout_summary(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    players = data.get("players") or data.get("layers") or []
    substitutes = data.get("substitutes") or data.get("subs") or []
    return {
        "path": str(path),
        "exists": path.exists(),
        "boardWidth": data.get("board_width"),
        "boardHeight": data.get("board_height"),
        "iconSize": data.get("icon_size"),
        "players": len(players) if isinstance(players, list) else 0,
        "substitutes": len(substitutes) if isinstance(substitutes, list) else 0,
        "homeFormation": data.get("home_formation"),
        "awayFormation": data.get("away_formation"),
    }


def collect_layouts(working_dir: Path, mode: str, layout_path: str = "", second_layout_path: str = "") -> list[Path]:
    first = Path(layout_path) if layout_path else working_dir / "layout.json"
    second = Path(second_layout_path) if second_layout_path else working_dir / "layout_second_half.json"
    if mode == "first":
        layouts = [first]
    elif mode == "second":
        layouts = [second]
    else:
        layouts = [first]
        if second.exists():
            layouts.append(second)
    missing = [str(path) for path in layouts if not path.exists()]
    if missing:
        raise FileNotFoundError("Missing layout file(s): " + ", ".join(missing))
    return [path.resolve() for path in layouts]


def validate_assets(working_dir: Path, layouts: list[Path]) -> dict[str, Any]:
    if not working_dir.exists():
        raise FileNotFoundError(f"Working directory does not exist: {working_dir}")
    background = working_dir / "background.png"
    if not background.exists():
        raise FileNotFoundError(f"Missing background.png in {working_dir}")

    player_icons = sorted(working_dir.glob("player_*.png"))
    sub_icons = sorted(working_dir.glob("sub_*.png"))
    if not player_icons:
        raise FileNotFoundError(f"No player_*.png icons found in {working_dir}")

    return {
        "workingDirectory": str(working_dir),
        "background": str(background),
        "playerIcons": len(player_icons),
        "substitutionIcons": len(sub_icons),
        "layouts": [load_layout_summary(path) for path in layouts],
    }


def build_jsx(layouts: list[Path], working_dir: Path, project_output: Path, result_output: Path, show_alert: bool) -> str:
    layout_array = "[" + ",".join(jsx_string(ae_path(path)) for path in layouts) + "]"
    return f"""/*
Generated by footbmac_afterfx_import_worker.py.
Non-dialog After Effects importer for FootbMac layout.json assets.
Reference source: C:/Users/raych/OneDrive/FootBMac/import.jsx
*/

(function () {{
    app.beginUndoGroup("FootbMac Import Tactical Board");

    var layoutPaths = {layout_array};
    var playerFolder = new Folder({jsx_string(ae_path(working_dir))});
    var projectOutputPath = {jsx_string(ae_path(project_output))};
    var resultOutputPath = {jsx_string(ae_path(result_output))};
    var showAlert = {str(show_alert).lower()};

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

    function pad2(n) {{
        n = parseInt(n, 10);
        return (n < 10 ? "0" : "") + n;
    }}

    function jsonEscape(value) {{
        return String(value === undefined || value === null ? "" : value)
            .replace(/\\\\/g, "\\\\\\\\")
            .replace(/"/g, "\\\\\\"")
            .replace(/\\r/g, "\\\\r")
            .replace(/\\n/g, "\\\\n");
    }}

    function lowerName(fileObj) {{
        return String(fileObj.name).toLowerCase();
    }}

    function endsWithPng(name) {{
        name = String(name).toLowerCase();
        return name.length > 4 && name.substring(name.length - 4) === ".png";
    }}

    function findFileByExactName(folder, wantedName) {{
        var files = folder.getFiles();
        var wanted = String(wantedName).toLowerCase();
        for (var i = 0; i < files.length; i++) {{
            if (files[i] instanceof File && lowerName(files[i]) === wanted) return files[i];
        }}
        return null;
    }}

    function findFileByPrefix(folder, prefix) {{
        var files = folder.getFiles();
        prefix = String(prefix).toLowerCase();
        for (var i = 0; i < files.length; i++) {{
            if (!(files[i] instanceof File)) continue;
            var name = lowerName(files[i]);
            if (name.indexOf(prefix) === 0 && endsWithPng(name)) return files[i];
        }}
        return null;
    }}

    function findPlayerFileBySlot(folder, slot) {{
        var prefix = "player_" + pad2(slot) + "_";
        var found = findFileByPrefix(folder, prefix);
        if (found) return found;
        return findFileByPrefix(folder, "player_" + pad2(slot));
    }}

    function subPrefixFromSlot(slot) {{
        var s = String(slot);
        var m = s.match(/sub[_\\- ]?(\\d+)/i);
        if (m) return "sub_" + pad2(m[1]);
        if (/^\\d+$/.test(s)) return "sub_" + pad2(s);
        return "";
    }}

    function findSubstituteFile(folder, subObj, subIndex) {{
        if (subObj && subObj.file) {{
            var exact = findFileByExactName(folder, subObj.file);
            if (exact) return exact;
            var mFile = String(subObj.file).match(/sub[_\\- ]?(\\d+)/i);
            if (mFile) {{
                var byFilePrefix = findFileByPrefix(folder, "sub_" + pad2(mFile[1]) + "_");
                if (byFilePrefix) return byFilePrefix;
                var byFilePrefixLoose = findFileByPrefix(folder, "sub_" + pad2(mFile[1]));
                if (byFilePrefixLoose) return byFilePrefixLoose;
            }}
        }}
        if (subObj && subObj.slot !== undefined && subObj.slot !== null) {{
            var prefixFromSlot = subPrefixFromSlot(subObj.slot);
            if (prefixFromSlot) {{
                var bySlot = findFileByPrefix(folder, prefixFromSlot + "_");
                if (bySlot) return bySlot;
                var bySlotLoose = findFileByPrefix(folder, prefixFromSlot);
                if (bySlotLoose) return bySlotLoose;
            }}
        }}
        var prefix = "sub_" + pad2(subIndex);
        var byIndex = findFileByPrefix(folder, prefix + "_");
        if (byIndex) return byIndex;
        return findFileByPrefix(folder, prefix);
    }}

    function importFile(fileObj) {{
        var importOptions = new ImportOptions(fileObj);
        return app.project.importFile(importOptions);
    }}

    function importFootballLayer(comp, W, H) {{
        var footballPath = "C:/Users/raych/OneDrive/Documents/1x/football.png";
        var footballFile = new File(footballPath);
        if (!footballFile.exists) return null;
        var footballFootage = importFile(footballFile);
        var footballLayer = comp.layers.add(footballFootage);
        footballLayer.name = "football.png";
        footballLayer.property("Transform").property("Scale").setValue([5, 5]);
        footballLayer.property("Transform").property("Position").setValue([W / 2, H / 2]);
        footballLayer.moveToBeginning();
        return footballLayer;
    }}

    function addLayer(comp, footage, layerName, x, y, size) {{
        var layer = comp.layers.add(footage);
        layer.name = layerName;
        var sourceW = footage.width || size;
        var scalePct = (size / sourceW) * 100;
        layer.property("Transform").property("Scale").setValue([scalePct, scalePct]);
        layer.property("Transform").property("Position").setValue([x, y]);
        return layer;
    }}

    function addMetadataComment(layer, obj) {{
        try {{
            var parts = [];
            if (obj.team) parts.push("team=" + obj.team);
            if (obj.player_in) parts.push("player_in=" + obj.player_in);
            if (obj.player_out) parts.push("player_out=" + obj.player_out);
            if (obj.minute) parts.push("minute=" + obj.minute);
            if (obj.anchor_slot !== undefined && obj.anchor_slot !== null) parts.push("anchor_slot=" + obj.anchor_slot);
            if (parts.length > 0) layer.comment = parts.join("; ");
        }} catch (e) {{}}
    }}

    function isSubstituteObject(obj) {{
        if (!obj) return false;
        if (obj.substitution === true || obj.hidden === true) return true;
        if (obj.file && String(obj.file).match(/sub[_\\- ]?\\d+/i)) return true;
        if (obj.slot !== undefined && obj.slot !== null) {{
            var slotText = String(obj.slot);
            if (slotText.match(/sub[_\\- ]?\\d+/i)) return true;
        }}
        return false;
    }}

    function isNumericSlot(slot) {{
        if (slot === undefined || slot === null) return false;
        return /^\\d+$/.test(String(slot));
    }}

    function writeLog(logFile, message) {{
        try {{
            logFile.open("a");
            logFile.writeln(message);
            logFile.close();
        }} catch (e) {{}}
    }}

    function importLayout(layoutFile, layoutIndex, logFile, globalMissing) {{
        var layout = parseJson(readTextFile(layoutFile));
        var W = layout.board_width || 1080;
        var H = layout.board_height || 1920;
        var ICON = layout.icon_size || 120;
        var rawPlayers = layout.players || layout.layers || [];
        var substitutes = layout.substitutes || layout.subs || [];
        var players = [];
        var movedSubs = [];
        var rp;

        for (rp = 0; rp < rawPlayers.length; rp++) {{
            if (isSubstituteObject(rawPlayers[rp])) movedSubs.push(rawPlayers[rp]);
            else players.push(rawPlayers[rp]);
        }}
        for (var ms = 0; ms < movedSubs.length; ms++) substitutes.push(movedSubs[ms]);

        var halfLabel = layout.half ? (" - " + layout.half) : (layoutIndex === 1 ? " - First Half" : " - Second Half");
        var compName = "Tactical Board" + halfLabel + " - " + (layout.home_formation || "Home") + " vs " + (layout.away_formation || "Away");
        var comp = app.project.items.addComp(compName, W, H, 1, 10, 30);

        var bgFile = findFileByExactName(playerFolder, "background.png");
        if (bgFile) {{
            var bgFootage = importFile(bgFile);
            var bgLayer = comp.layers.add(bgFootage);
            bgLayer.name = "background.png";
            bgLayer.property("Transform").property("Position").setValue([W / 2, H / 2]);
            bgLayer.property("Transform").property("Scale").setValue([(W / bgFootage.width) * 100, (H / bgFootage.height) * 100]);
        }} else {{
            globalMissing.push("background.png");
            writeLog(logFile, "Missing background.png");
        }}

        var importedPlayers = 0;
        var importedSubs = 0;

        for (var i = 0; i < players.length; i++) {{
            var p = players[i];
            var slot = p.slot;
            if (slot === undefined || slot === null) {{
                if (p.file) {{
                    var m = String(p.file).match(/player_(\\d+)/i);
                    if (m) slot = parseInt(m[1], 10);
                }}
            }}
            if (slot === undefined || slot === null) {{
                globalMissing.push(layoutFile.name + " player row " + (i + 1) + " has no slot");
                continue;
            }}
            if (!isNumericSlot(slot)) continue;

            var playerFile = findPlayerFileBySlot(playerFolder, slot);
            if (!playerFile) {{
                globalMissing.push(layoutFile.name + " slot " + pad2(slot) + " expected player_" + pad2(slot) + "_*.png");
                continue;
            }}
            var footage = importFile(playerFile);
            var size = ICON * (p.scale || 1.0);
            var layer = addLayer(comp, footage, "slot_" + pad2(slot) + " - " + playerFile.name, p.x, p.y, size);
            addMetadataComment(layer, p);
            importedPlayers++;
        }}

        for (var s = 0; s < substitutes.length; s++) {{
            var sub = substitutes[s];
            var subFile = findSubstituteFile(playerFolder, sub, s + 1);
            if (!subFile) {{
                var label = sub.file ? sub.file : (sub.slot !== undefined && sub.slot !== null ? String(sub.slot) : "sub_" + pad2(s + 1));
                globalMissing.push(layoutFile.name + " substitute " + label + " expected sub_" + pad2(s + 1) + "_*.png");
                continue;
            }}
            var subFootage = importFile(subFile);
            var subScale = (sub.scale !== undefined && sub.scale !== null) ? sub.scale : 0.01;
            var subSize = ICON * subScale;
            var subSlotName = sub.slot !== undefined && sub.slot !== null ? String(sub.slot) : ("sub_" + pad2(s + 1));
            var subLayerName = subSlotName + " - " + subFile.name;
            if (sub.player_in || sub.player_out) subLayerName = subSlotName + " - " + (sub.player_in || subFile.name) + " ON for " + (sub.player_out || "unknown");
            var subLayer = addLayer(comp, subFootage, subLayerName, sub.x, sub.y, subSize);
            addMetadataComment(subLayer, sub);
            importedSubs++;
        }}

        importFootballLayer(comp, W, H);

        for (var l = 1; l <= comp.layers.length; l++) {{
            if (comp.layer(l).name === "background.png") {{
                comp.layer(l).moveToEnd();
                break;
            }}
        }}

        writeLog(logFile, "Imported " + layoutFile.name + ": players=" + importedPlayers + " substitutes=" + importedSubs);
        return {{
            layout: layoutFile.fsName,
            compName: compName,
            importedPlayers: importedPlayers,
            importedSubstitutes: importedSubs
        }};
    }}

    var logFile = new File(playerFolder.fsName + "/footbmac_afterfx_import_log.txt");
    try {{
        logFile.open("w");
        logFile.writeln("FootbMac AfterFX import log");
        logFile.writeln("Folder: " + playerFolder.fsName);
        logFile.close();
    }} catch (e) {{}}

    var resultItems = [];
    var missing = [];
    var errorMessage = "";

    try {{
        if (!app.project) app.newProject();
        for (var lp = 0; lp < layoutPaths.length; lp++) {{
            var layoutFile = new File(layoutPaths[lp]);
            if (!layoutFile.exists) {{
                missing.push("Missing layout file: " + layoutPaths[lp]);
                continue;
            }}
            resultItems.push(importLayout(layoutFile, lp + 1, logFile, missing));
        }}
        app.project.save(new File(projectOutputPath));
    }} catch (err) {{
        errorMessage = String(err);
        writeLog(logFile, "ERROR: " + errorMessage);
    }}

    var resultFile = new File(resultOutputPath);
    try {{
        resultFile.open("w");
        resultFile.writeln("{{");
        resultFile.writeln("  \\"status\\": " + (errorMessage ? "\\"failed\\"" : "\\"completed\\"") + ",");
        resultFile.writeln("  \\"projectPath\\": \\"" + jsonEscape(projectOutputPath) + "\\",");
        resultFile.writeln("  \\"workingDirectory\\": \\"" + jsonEscape(playerFolder.fsName) + "\\",");
        resultFile.writeln("  \\"error\\": \\"" + jsonEscape(errorMessage) + "\\",");
        resultFile.writeln("  \\"missingCount\\": " + missing.length + ",");
        resultFile.writeln("  \\"imports\\": [");
        for (var ri = 0; ri < resultItems.length; ri++) {{
            var item = resultItems[ri];
            resultFile.writeln("    {{\\"layout\\":\\"" + jsonEscape(item.layout) + "\\",\\"compName\\":\\"" + jsonEscape(item.compName) + "\\",\\"importedPlayers\\":" + item.importedPlayers + ",\\"importedSubstitutes\\":" + item.importedSubstitutes + "}}" + (ri < resultItems.length - 1 ? "," : ""));
        }}
        resultFile.writeln("  ],");
        resultFile.writeln("  \\"missing\\": [");
        for (var mi = 0; mi < missing.length; mi++) {{
            resultFile.writeln("    \\"" + jsonEscape(missing[mi]) + "\\"" + (mi < missing.length - 1 ? "," : ""));
        }}
        resultFile.writeln("  ]");
        resultFile.writeln("}}");
        resultFile.close();
    }} catch (writeErr) {{}}

    app.endUndoGroup();

    if (showAlert) {{
        if (errorMessage) alert("FootbMac AE import failed:\\n" + errorMessage + "\\n\\nResult: " + resultOutputPath);
        else alert("FootbMac AE import completed.\\nProject: " + projectOutputPath + "\\nResult: " + resultOutputPath);
    }}
}})();
"""


def main() -> int:
    parser = argparse.ArgumentParser(description="Launch After Effects and import FootbMac tactical board assets.")
    parser.add_argument("--input-json", default="")
    parser.add_argument("--working-directory", default="")
    parser.add_argument("--after-effects-exe", default="")
    parser.add_argument("--layout-mode", choices=["first", "second", "both"], default="")
    parser.add_argument("--layout", default="")
    parser.add_argument("--second-layout", default="")
    parser.add_argument("--jsx-output", default="")
    parser.add_argument("--project-output", default="")
    parser.add_argument("--result-output", default="")
    parser.add_argument("--show-alert", action="store_true")
    parser.add_argument("--wait", action="store_true")
    parser.add_argument("--no-confirm-loaded", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--timeout-seconds", type=int, default=900)
    parser.add_argument("--startup-timeout-seconds", type=int, default=60)
    parser.add_argument("--poll-seconds", type=float, default=1.0)
    args = parser.parse_args()

    payload = read_json_arg(args.input_json)
    working_dir = Path(first_value(
        args.working_directory,
        payload.get("workingDirectory"),
        payload.get("working_directory"),
        payload.get("outputFolder"),
        payload.get("output_folder"),
        DEFAULT_WORKING_DIR,
    )).resolve()
    layout_mode = str(first_value(args.layout_mode, payload.get("layoutMode"), payload.get("layout_mode"), "both")).lower()
    if layout_mode not in {"first", "second", "both"}:
        layout_mode = "both"
    layouts = collect_layouts(
        working_dir,
        layout_mode,
        str(first_value(args.layout, payload.get("layout"), payload.get("layoutPath"), "") or ""),
        str(first_value(args.second_layout, payload.get("secondLayout"), payload.get("secondLayoutPath"), "") or ""),
    )
    asset_summary = validate_assets(working_dir, layouts)

    jsx_output = Path(first_value(args.jsx_output, payload.get("jsxOutput"), payload.get("jsx_output"), working_dir / DEFAULT_JSX_NAME)).resolve()
    project_output = Path(first_value(args.project_output, payload.get("projectOutput"), payload.get("project_output"), working_dir / DEFAULT_PROJECT_NAME)).resolve()
    result_output = Path(first_value(args.result_output, payload.get("resultOutput"), payload.get("result_output"), working_dir / DEFAULT_RESULT_NAME)).resolve()
    log_output = working_dir / "footbmac_afterfx_import_log.txt"
    show_alert = args.show_alert or bool_value(payload.get("showAlert"), False) or bool_value(payload.get("show_alert"), False)
    confirm_loaded = not (args.no_confirm_loaded or bool_value(payload.get("noConfirmLoaded"), False) or bool_value(payload.get("no_confirm_loaded"), False))
    dry_run = args.dry_run or bool_value(payload.get("dryRun"), False) or bool_value(payload.get("dry_run"), False)

    jsx_output.write_text(build_jsx(layouts, working_dir, project_output, result_output, show_alert), encoding="utf-8")
    if not dry_run:
        remove_stale_output(log_output)
        remove_stale_output(result_output)

    after_effects_exe = None
    launch = {
        "attempted": False,
        "afterEffectsExe": "",
        "processId": None,
        "waited": True,
        "returnCode": None,
        "scriptProcessId": None,
        "scriptLaunchAttempts": [],
        "startupConfirmed": False,
        "userConfirmedLoaded": False,
    }
    verification: dict[str, Any] = {
        "status": "not_started" if not dry_run else "dry_run",
        "projectExists": project_output.exists(),
        "resultExists": result_output.exists(),
        "aeResult": {},
        "error": "",
    }

    if not dry_run:
        after_effects_exe = find_after_effects_exe(str(first_value(args.after_effects_exe, payload.get("afterEffectsExe"), payload.get("after_effects_exe"), "") or ""))
        launcher = command_line_launcher(after_effects_exe)
        launch["attempted"] = True
        launch["afterEffectsExe"] = str(after_effects_exe)
        launch["launcher"] = str(launcher)
        launch["launchDirectory"] = str(after_effects_exe.parent)
        process = subprocess.Popen([str(launcher)], cwd=str(after_effects_exe.parent))
        launch["processId"] = process.pid
        launch["startupConfirmed"] = wait_for_afterfx_process(args.startup_timeout_seconds)
        if not launch["startupConfirmed"]:
            verification = {
                **verification,
                "status": "failed",
                "error": f"After Effects did not stay running within {args.startup_timeout_seconds}s.",
                "afterEffectsRunning": afterfx_is_running(),
            }
        elif confirm_loaded and not confirm_afterfx_loaded(working_dir, jsx_output):
            verification = {
                **verification,
                "status": "failed",
                "error": "User cancelled After Effects loaded confirmation.",
                "afterEffectsRunning": afterfx_is_running(),
            }
        else:
            launch["userConfirmedLoaded"] = True
            verification, script_attempts = run_afterfx_script_until_started(
                launcher,
                jsx_output,
                log_output,
                project_output,
                result_output,
                args.timeout_seconds,
                args.poll_seconds,
            )
            launch["scriptLaunchAttempts"] = script_attempts
            if script_attempts:
                launch["scriptProcessId"] = script_attempts[-1].get("processId")
                launch["returnCode"] = script_attempts[-1].get("returnCode")

    completed = bool(verification.get("status") == "completed")
    output = {
        "status": "completed" if completed else ("dry_run" if dry_run else "failed"),
        "message": (
            "After Effects import completed and AEP was generated."
            if completed
            else ("After Effects import script generated." if dry_run else "After Effects import failed before AEP generation.")
        ),
        "workingDirectory": str(working_dir),
        "jsxScript": str(jsx_output),
        "projectOutput": str(project_output),
        "aeResultPath": str(result_output),
        "dryRun": dry_run,
        "launch": launch,
        "verification": verification,
        "assets": asset_summary,
    }
    print(json.dumps(output, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}, indent=2, ensure_ascii=False))
        raise SystemExit(1)
