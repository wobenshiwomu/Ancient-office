#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""折线工作室 · 工位 01 离线验收测试（云端 Python Playwright）。

用法（在项目根目录先执行 npm run build:offline）：
    python3 tests/offline_acceptance.py

特性与约定：
- 仅用 Python 标准库与 playwright.sync_api，不访问任何外网。
- 所有浏览器上下文拦截并记录 http/https/ws/wss 请求，并记录 script/stylesheet 资源请求；
  结束时断言外网请求与外部 JS/CSS chunk 请求均为 0。
- 覆盖 dist/portable/office.html 与 dist/portable/index.html 的 set_content 加载。
- 优先尝试真实 file:// 双击与跨页面跳转；若云端 Chromium 策略（例如
  net::ERR_BLOCKED_BY_ADMINISTRATOR）禁止 file:// 导航，自动执行【明确标注的替代测试】
  （set_content 离线单文件加载 + 链接相对 href 与目标文件存在性/自包含核验），并在终端
  横幅与 dist/offline-acceptance-report.json 的 notes 字段中明确记录。
- 通用 .vrm 导入/错误保留/切回示范/资源释放/竞态安全测试全部使用本脚本在内存中
  即时生成的合成 VRM 1.0 夹具，不读取任何外部角色模型；动作测试仅用原创小折。
- 兼容软件光栅化（可低至 1 FPS）：等待条件基于渲染帧计数与状态，而非固定短 sleep。
- 截图统一写入 dist/screenshots/，测试报告与发行 ZIP 写入 dist/。
"""
from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import json
import math
import os
import pathlib
import re
import struct
import subprocess
import sys
import traceback
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORTABLE = ROOT / "dist" / "portable"
REPORT_PATH = ROOT / "dist" / "offline-acceptance-report.json"
SHOT_DIR = ROOT / "dist" / "screenshots"
RELEASE_ZIP = ROOT / "dist" / "release" / "Foldline-Office-Offline.zip"

SCREENSHOTS: list[str] = []
NOTES: list[str] = []


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


# ---------------------------------------------------------------------------
# Self-generated minimal VRM 1.0 GLB fixture (pure stdlib, no external assets).
# ---------------------------------------------------------------------------
def make_test_vrm(label: str = "SelfTestRig", tint=(0.44, 0.73, 0.64, 1.0)) -> bytes:
    nodes: list[dict] = []
    parent_of: dict[int, int] = {}

    def add_node(name: str, t, parent=None) -> int:
        idx = len(nodes)
        nodes.append({"name": name, "translation": [round(float(v), 6) for v in t]})
        if parent is not None:
            nodes[parent].setdefault("children", []).append(idx)
            parent_of[idx] = parent
        return idx

    rig_root = add_node(label + "Root", [0, 0, 0])
    hips = add_node("Hips", [0, 0.90, 0], rig_root)
    spine = add_node("Spine", [0, 0.12, 0], hips)
    chest = add_node("Chest", [0, 0.16, 0], spine)
    neck = add_node("Neck", [0, 0.16, 0], chest)
    head = add_node("Head", [0, 0.08, 0], neck)

    l_sh = add_node("LeftShoulder", [0.04, 0.13, 0], chest)
    l_ua = add_node("LeftUpperArm", [0.05, 0, 0], l_sh)
    l_la = add_node("LeftLowerArm", [0.26, 0, 0], l_ua)
    l_ha = add_node("LeftHand", [0.24, 0, 0], l_la)
    r_sh = add_node("RightShoulder", [-0.04, 0.13, 0], chest)
    r_ua = add_node("RightUpperArm", [-0.05, 0, 0], r_sh)
    r_la = add_node("RightLowerArm", [-0.26, 0, 0], r_ua)
    r_ha = add_node("RightHand", [-0.24, 0, 0], r_la)

    l_ul = add_node("LeftUpperLeg", [0.10, -0.04, 0], hips)
    l_ll = add_node("LeftLowerLeg", [0, -0.42, 0], l_ul)
    l_ft = add_node("LeftFoot", [0, -0.41, 0], l_ll)
    r_ul = add_node("RightUpperLeg", [-0.10, -0.04, 0], hips)
    r_ll = add_node("RightLowerLeg", [0, -0.42, 0], r_ul)
    r_ft = add_node("RightFoot", [0, -0.41, 0], r_ll)

    mesh_node = add_node(label + "MeshNode", [0, 0, 0])
    nodes[mesh_node]["mesh"] = 0
    nodes[mesh_node]["skin"] = 0

    human_bones = {
        "hips": hips, "spine": spine, "chest": chest, "neck": neck, "head": head,
        "leftShoulder": l_sh, "leftUpperArm": l_ua, "leftLowerArm": l_la, "leftHand": l_ha,
        "rightShoulder": r_sh, "rightUpperArm": r_ua, "rightLowerArm": r_la, "rightHand": r_ha,
        "leftUpperLeg": l_ul, "leftLowerLeg": l_ll, "leftFoot": l_ft,
        "rightUpperLeg": r_ul, "rightLowerLeg": r_ll, "rightFoot": r_ft,
    }
    joint_nodes = [
        hips, spine, chest, neck, head,
        l_sh, l_ua, l_la, l_ha, r_sh, r_ua, r_la, r_ha,
        l_ul, l_ll, l_ft, r_ul, r_ll, r_ft,
    ]
    slot_of = {node_idx: i for i, node_idx in enumerate(joint_nodes)}

    def world_t(ni: int):
        acc = [0.0, 0.0, 0.0]
        cur = ni
        while cur is not None:
            tr = nodes[cur]["translation"]
            acc = [acc[k] + tr[k] for k in range(3)]
            cur = parent_of.get(cur)
        return acc

    ibms = []
    for jn in joint_nodes:
        wx, wy, wz = world_t(jn)
        ibms.extend([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -wx, -wy, -wz, 1])

    parts = [
        ((0, 0.88, 0), (0.30, 0.16, 0.20), hips),
        ((0, 1.12, 0), (0.32, 0.34, 0.20), chest),
        ((0, 1.50, 0.02), (0.24, 0.20, 0.22), head),
        ((0.22, 1.31, 0), (0.26, 0.09, 0.09), l_ua),
        ((0.46, 1.31, 0), (0.22, 0.08, 0.08), l_la),
        ((0.62, 1.31, 0.01), (0.10, 0.08, 0.04), l_ha),
        ((-0.22, 1.31, 0), (0.26, 0.09, 0.09), r_ua),
        ((-0.46, 1.31, 0), (0.22, 0.08, 0.08), r_la),
        ((-0.62, 1.31, 0.01), (0.10, 0.08, 0.04), r_ha),
        ((0.10, 0.65, 0), (0.13, 0.42, 0.14), l_ul),
        ((0.10, 0.23, 0), (0.11, 0.40, 0.12), l_ll),
        ((0.10, 0.025, 0.04), (0.11, 0.05, 0.22), l_ft),
        ((-0.10, 0.65, 0), (0.13, 0.42, 0.14), r_ul),
        ((-0.10, 0.23, 0), (0.11, 0.40, 0.12), r_ll),
        ((-0.10, 0.025, 0.04), (0.11, 0.05, 0.22), r_ft),
    ]
    faces = [
        ((1, 0, 0), [(0.5, -0.5, -0.5), (0.5, 0.5, -0.5), (0.5, 0.5, 0.5), (0.5, -0.5, 0.5)]),
        ((-1, 0, 0), [(-0.5, -0.5, 0.5), (-0.5, 0.5, 0.5), (-0.5, 0.5, -0.5), (-0.5, -0.5, -0.5)]),
        ((0, 1, 0), [(-0.5, 0.5, -0.5), (-0.5, 0.5, 0.5), (0.5, 0.5, 0.5), (0.5, 0.5, -0.5)]),
        ((0, -1, 0), [(-0.5, -0.5, 0.5), (-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (0.5, -0.5, 0.5)]),
        ((0, 0, 1), [(-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (0.5, 0.5, 0.5), (-0.5, -0.5, 0.5)]),
        ((0, 0, -1), [(0.5, -0.5, -0.5), (-0.5, -0.5, -0.5), (-0.5, 0.5, -0.5), (0.5, 0.5, -0.5)]),
    ]
    positions, normals, joints_attr, weights, indices = [], [], [], [], []
    for (cx, cy, cz), (sx, sy, sz), bn in parts:
        base_v = len(positions) // 3
        slot = slot_of[bn]
        for (nx, ny, nz), corners in faces:
            for (ux, uy, uz) in corners:
                positions.extend([cx + ux * sx, cy + uy * sy, cz + uz * sz])
                normals.extend([nx, ny, nz])
                joints_attr.extend([slot, 0, 0, 0])
                weights.extend([1.0, 0.0, 0.0, 0.0])
            indices.extend([base_v, base_v + 1, base_v + 2, base_v, base_v + 2, base_v + 3])
            base_v += 4

    bin_blob = bytearray()
    buffer_views = []
    accessors = []

    def push_view(raw: bytes, target=None) -> int:
        while len(bin_blob) % 4:
            bin_blob.append(0)
        offset = len(bin_blob)
        bin_blob.extend(raw)
        bv = {"buffer": 0, "byteOffset": offset, "byteLength": len(raw)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        return len(buffer_views) - 1

    def add_acc(flat, comps: int, ctype: str, comp_type: int, target=None, minmax=False) -> int:
        fmt = "H" if comp_type == 5123 else "f"
        raw = struct.pack("<" + fmt * len(flat), *flat)
        bv = push_view(raw, target)
        acc = {"bufferView": bv, "componentType": comp_type, "count": len(flat) // comps, "type": ctype}
        if minmax:
            rows = [flat[i:i + comps] for i in range(0, len(flat), comps)]
            cols = list(zip(*rows))
            acc["min"] = [min(c) for c in cols]
            acc["max"] = [max(c) for c in cols]
        accessors.append(acc)
        return len(accessors) - 1

    pos_acc = add_acc(positions, 3, "VEC3", 5126, 34962, minmax=True)
    norm_acc = add_acc(normals, 3, "VEC3", 5126, 34962)
    j_acc = add_acc(joints_attr, 4, "VEC4", 5123, 34962)
    w_acc = add_acc(weights, 4, "VEC4", 5126, 34962)
    i_acc = add_acc(indices, 1, "SCALAR", 5123, 34963)
    ibm_acc = add_acc(ibms, 16, "MAT4", 5126)

    while len(bin_blob) % 4:
        bin_blob.append(0)
    bin_padded = bytes(bin_blob)

    gltf = {
        "asset": {"version": "2.0", "generator": "FoldlineOfflineSelfTest"},
        "scene": 0,
        "scenes": [{"nodes": [rig_root, mesh_node]}],
        "nodes": nodes,
        "meshes": [{
            "name": label + "Mesh",
            "primitives": [{
                "attributes": {"POSITION": pos_acc, "NORMAL": norm_acc, "JOINTS_0": j_acc, "WEIGHTS_0": w_acc},
                "indices": i_acc,
                "material": 0,
            }],
        }],
        "skins": [{"joints": joint_nodes, "inverseBindMatrices": ibm_acc, "skeleton": hips}],
        "materials": [{
            "name": label + "Mat",
            "pbrMetallicRoughness": {"baseColorFactor": list(tint), "metallicFactor": 0.0, "roughnessFactor": 0.8},
            "doubleSided": True,
        }],
        "buffers": [{"byteLength": len(bin_padded)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
        "extensionsUsed": ["VRMC_vrm"],
        "extensions": {
            "VRMC_vrm": {
                "specVersion": "1.0",
                "meta": {
                    "name": label,
                    "version": "1.0.0",
                    "authors": ["Offline SelfTest"],
                    "copyrightInformation": "Self-generated test fixture",
                    "contactInformation": "",
                    "references": [],
                    "thirdPartyLicense": "",
                    "licenseUrl": "https://vrm.dev/licenses/1.0/",
                    "avatarPermission": "allowAll",
                    "allowExcessivelyViolentUsage": False,
                    "allowExcessivelySexualUsage": False,
                    "commercialUsage": "personalNonProfit",
                    "allowPoliticalOrReligiousUsage": False,
                    "allowAntisocialOrHateUsage": False,
                    "creditNotation": "unnecessary",
                    "allowRedistribution": True,
                    "modification": "allowModificationRedistribution",
                },
                "humanoid": {"humanBones": {k: {"node": v} for k, v in human_bones.items()}},
                "expressions": {
                    "preset": {
                        "blink": {"morphTargetBinds": []},
                        "happy": {"morphTargetBinds": []},
                    }
                },
            }
        },
    }
    jbytes = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    while len(jbytes) % 4:
        jbytes += b" "
    total = 12 + 8 + len(jbytes) + 8 + len(bin_padded)
    glb = bytearray()
    glb.extend(struct.pack("<III", 0x46546C67, 2, total))
    glb.extend(struct.pack("<II", len(jbytes), 0x4E4F534A))
    glb.extend(jbytes)
    glb.extend(struct.pack("<II", len(bin_padded), 0x004E4942))
    glb.extend(bin_padded)
    assert len(glb) == total
    return bytes(glb)


# ---------------------------------------------------------------------------
# Generic helpers for assertions and browser setup.
# ---------------------------------------------------------------------------
def assert_true(cond: bool, msg: str):
    if not cond:
        raise AssertionError(msg)
    print("  PASS:", msg, flush=True)


def approx_le(a: float, b: float, label: str):
    assert_true(a <= b, f"{label} ({a:.4f} <= {b:.4f})")


def approx_ge(a: float, b: float, label: str):
    assert_true(a >= b, f"{label} ({a:.4f} >= {b:.4f})")


def dist2d(a, b) -> float:
    return math.hypot(a[0] - b[0], a[2] - b[2])


def dist3(a, b) -> float:
    return math.sqrt(sum((a[i] - b[i]) ** 2 for i in range(3)))


def rects_overlap(a, b, tol=2.0) -> bool:
    ox = min(a["right"], b["right"]) - max(a["left"], b["left"])
    oy = min(a["bottom"], b["bottom"]) - max(a["top"], b["top"])
    return ox > tol and oy > tol


def box_of(page, selector: str):
    return page.evaluate(
        """sel => {
            const el = document.querySelector(sel);
            if (!el || el.hidden || getComputedStyle(el).display === 'none') return null;
            const r = el.getBoundingClientRect();
            return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height};
        }""",
        selector,
    )


def strip_inline_bodies(html: str) -> str:
    out = []
    pos = 0
    n = len(html)
    while pos < n:
        si = html.find("<script", pos)
        ti = html.find("<style", pos)
        nxt = si if ti < 0 else (ti if si < 0 else min(si, ti))
        if nxt < 0:
            out.append(html[pos:])
            break
        tag = "script" if nxt == si else "style"
        out.append(html[pos:nxt])
        open_end = html.find(">", nxt)
        if open_end < 0:
            break
        close = html.find("</" + tag + ">", open_end)
        if close < 0:
            break
        pos = close + len(tag) + 3
    return "".join(out)


def extract_embedded_claude_b64(html: str) -> str:
    idx = html.find('id="claude-vrm-b64"')
    assert idx >= 0, "未找到 id=claude-vrm-b64 数据块"
    gt = html.find(">", idx)
    end = html.find("</script>", gt)
    assert gt > 0 and end > gt, "claude-vrm-b64 标签闭合异常"
    return html[gt + 1:end]


def make_guard(context) -> dict:
    guard = {"external": [], "scriptCss": []}

    def handler(route):
        url = route.request.url
        if url.startswith(("http://", "https://", "ws://", "wss://")):
            guard["external"].append(url)
            route.abort()
        else:
            route.continue_()

    def on_request(req):
        if req.resource_type in ("script", "stylesheet"):
            if not req.url.startswith(("data:", "blob:", "about:")):
                guard["scriptCss"].append(req.url)

    context.route("**/*", handler)
    context.on("request", on_request)
    return guard


def assert_no_external(guard: dict, errors: list[str], label: str):
    assert_true(guard["external"] == [], f"{label}：http/https/ws 外网请求为 0（实际 {guard['external']}）")
    assert_true(guard["scriptCss"] == [], f"{label}：外部 script/stylesheet chunk 请求为 0（实际 {guard['scriptCss']}）")
    assert_true(errors == [], f"{label}：无未捕获 JS 异常（实际 {errors}）")


def assert_dom_no_external_tags(page, label: str):
    n = page.evaluate(
        """() => document.querySelectorAll('script[src], link[rel="stylesheet"], link[rel="modulepreload"]').length"""
    )
    assert_true(n == 0, f"{label}：浏览器实时 DOM 无外部 script/src、stylesheet 或 modulepreload 标签")


def open_office_content(browser, office_html: str, label="set_content", **ctx_kwargs):
    ctx_kwargs.setdefault("viewport", {"width": 1280, "height": 800})
    context = browser.new_context(**ctx_kwargs)
    guard = make_guard(context)
    errors: list[str] = []
    page = context.new_page()
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.set_content(office_html, wait_until="load")
    page.wait_for_function("window.__officeWorker && window.__officeWorker.getState().ready === true", timeout=90000)
    page.wait_for_function("window.__officeWorker.getState().renderCount >= 2", timeout=90000)
    page.wait_for_function("window.__officeWorker.getState().defaultReady === true", timeout=150000)
    assert_true(page.locator("#render-error").is_hidden(), f"{label}：三维视图启动成功，#render-error 未显示")
    assert_dom_no_external_tags(page, label)
    return context, page, guard, errors


def state(page):
    return page.evaluate("window.__officeWorker.getState()")


def vis(page):
    return page.evaluate("window.__officeWorker.visibility()")


def wait_frames(page, count: int = 2, timeout: int = 60000):
    r0 = state(page)["renderCount"]
    page.wait_for_function(
        f"window.__officeWorker && window.__officeWorker.getState().renderCount >= {r0 + count}",
        timeout=timeout,
    )


def wait_camera_stable(page):
    for _ in range(6):
        a = state(page)["cameraPos"]
        wait_frames(page, 2, timeout=90000)
        b = state(page)["cameraPos"]
        if dist3(a, b) < 1e-5:
            return
    print("  [WARN] 相机在连续帧间仍有微小变化，最后补一帧后截图", flush=True)


def save_shot(page, name: str):
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    try:
        wait_frames(page, 2, timeout=90000)
        wait_camera_stable(page)
    except Exception as exc:
        print(f"  [WARN] 截图前等待渲染帧超时，直接截取当前画面: {exc}", flush=True)
    path = SHOT_DIR / name
    page.screenshot(path=str(path), full_page=False, timeout=90000)
    size = path.stat().st_size if path.is_file() else 0
    assert_true(size > 8000, f"截图已保存 dist/screenshots/{name}（{size} 字节）")
    SCREENSHOTS.append(f"dist/screenshots/{name}")


def assert_facing_keyboard(s):
    cf = s["charForward"]
    af = s["anchorForward"]
    cf_len = math.hypot(cf[0], cf[2]) or 1e-6
    af_len = math.hypot(af[0], af[2]) or 1e-6
    dot = (cf[0] * af[0] + cf[2] * af[2]) / (cf_len * af_len)
    assert_true(dot > 0.97, f"角色身体朝向键盘（水平方向余弦 {dot:.4f} > 0.97）")


def assert_sample_seated(s, mode: str):
    assert_true(s["characterKind"] == "sample" and s["characterName"] == "小折", "当前在岗角色为原创小折")
    assert_true(s["action"] == mode, f"动作状态为 {mode}")
    assert_true(s["workstationId"] == 0, "角色位于工位 id=0（界面 01）")
    assert_true(s["inScene"], "角色根节点在场景内")
    st = s["seatTopY"]
    fl = s["floorY"]
    kb = s["keyboard"]
    seat = s["seatAnchor"]
    approx_ge(s["hipMid"][1], st + 0.01, "髋部关节高度高于椅面（未陷进坐垫）")
    approx_le(s["hipMid"][1], st + 0.11, "髋部关节高度贴近椅面")
    approx_le(dist2d(s["hipMid"], seat), 0.23, "髋部水平位置在椅面坐垫范围内")
    for side in ("Left", "Right"):
        sole_y = s[f"sole{side}"][1]
        approx_ge(sole_y, fl - 0.035, f"{side} 鞋底未明显低于地面")
        approx_le(sole_y, fl + 0.035, f"{side} 鞋底贴地不悬空")
        knee_y = s[f"knee{side}"][1]
        approx_le(knee_y, kb[1] - 0.15, f"{side} 膝盖低于桌面（不顶桌底）")
        tip = s[f"tip{side}"]
        approx_ge(tip[1], kb[1] - 0.025, f"{side} 指尖不低于键帽底（不穿入键盘）")
        approx_le(tip[1], kb[1] + 0.055, f"{side} 指尖贴合键帽上方")
        approx_le(dist2d(tip, kb), 0.17, f"{side} 指尖位于 01 键盘区域内")
    hand_sep = dist2d(s["tipLeft"], s["tipRight"])
    approx_ge(hand_sep, 0.08, f"双手左右分开不重叠（间距 {hand_sep:.3f} m）")
    approx_le(s["ikErrorMax"], 0.02, f"手臂 IK 残差很小（{s['ikErrorMax']:.4f} m）")
    assert_facing_keyboard(s)


def assert_claude_seated(s, mode: str):
    assert_true(s["characterId"] == "claude" and s["characterName"] == "小克", "当前在岗为内置小克")
    assert_true(s["action"] == mode, f"小克动作状态为 {mode}")
    assert_true(s["workstationId"] == 0 and s["inScene"], "小克位于工位 id=0 且在场景内")
    st = s["seatTopY"]
    fl = s["floorY"]
    kb = s["keyboard"]
    seat = s["seatAnchor"]
    approx_ge(s["hipMid"][1], st + 0.005, "小克髋部不低于椅面（未陷进坐垫）")
    approx_le(s["hipMid"][1], st + 0.13, "小克髋部贴近椅面高度")
    approx_le(dist2d(s["hipMid"], seat), 0.25, "小克髋部水平落在椅面范围")
    for side in ("Left", "Right"):
        sy = s[f"sole{side}"][1]
        approx_ge(sy, fl - 0.06, f"小克{side}鞋底不明显穿地")
        approx_le(sy, fl + 0.06, f"小克{side}鞋底贴近地面不悬空")
        approx_le(s[f"knee{side}"][1], kb[1] - 0.10, f"小克{side}膝盖低于桌面不顶桌")
        tip = s[f"tip{side}"]
        approx_ge(tip[1], kb[1] - 0.05, f"小克{side}手部不低于键盘下方")
        approx_le(tip[1], kb[1] + 0.08, f"小克{side}手部贴合键盘高度")
        approx_le(dist2d(tip, kb), 0.22, f"小克{side}手部落在键盘附近")
        w = s[f"wrist{side}"]
        approx_le(dist2d(w, kb), 0.30, f"小克{side}手腕靠近键盘")
        approx_ge(w[1], kb[1] - 0.07, f"小克{side}手腕不低于键面太多")
        approx_le(w[1], kb[1] + 0.14, f"小克{side}手腕高度合理")
    approx_ge(dist2d(s["wristLeft"], s["wristRight"]), 0.06, "小克双手左右分开不重叠")
    approx_le(s["ikErrorMax"], 0.06, f"小克手臂 IK 残差可控（{s['ikErrorMax']:.4f} m）")
    assert_facing_keyboard(s)
    ff = s.get("faceForward", [])
    assert_true(len(ff) == 3 and all(math.isfinite(v) for v in ff), "小克面部朝向向量有效")
    approx_ge(ff[1], -0.40, f"小克面部俯仰角下限（faceForward.y={ff[1]:.3f}）")
    approx_le(ff[1], 0.02, f"小克头部微仰不过高（faceForward.y={ff[1]:.3f} <= 0.02，视线平视略下看显示器）")


def assert_vis_clear(v, min_span_px: float, label: str):
    assert_true(v.get("ok"), f"{label}：可见性检查接口正常")
    assert_true(v["headClear"], f"{label}：头部视线无遮挡")
    assert_true(v["handsClear"], f"{label}：手部/键盘视线无遮挡")
    approx_le(abs(v["headNdc"]["x"]), 0.85, f"{label}：头部水平位于画面内")
    approx_le(abs(v["headNdc"]["y"]), 0.85, f"{label}：头部垂直位于画面内")
    approx_ge(v["pixelSpanPx"], min_span_px, f"{label}：角色像素高度足够（{v['pixelSpanPx']:.0f}px）")
    approx_ge(v["headPixelColors"], 12, f"{label}：头部区域真实渲染出丰富像素（{v['headPixelColors']} 色）")


def run_studio_checks(page, label: str):
    page.wait_for_function("document.querySelectorAll('#roster .slot').length === 11", timeout=60000)
    assert_true(page.locator("#title").inner_text() == "小折", f"{label}：试衣间默认展示小折")
    assert_true(page.locator("#tag").inner_text() == "DEMO", f"{label}：试衣间 DEMO 标签正常")
    page.click('#actions button[data-key="type"]')
    page.wait_for_timeout(100)
    assert_true("selected" in (page.get_attribute('#actions button[data-key="type"]', "class") or ""), f"{label}：试衣间动作按钮（打字）可切换")
    href = page.locator("header a.btn").get_attribute("href")
    assert_true(href == "./office.html", f"{label}：试衣间右上角办公室链接指向 ./office.html")


# ---------------------------------------------------------------------------
# Test suites.
# ---------------------------------------------------------------------------
def suite_0_static_and_packages():
    office_path = PORTABLE / "office.html"
    studio_path = PORTABLE / "index.html"
    assert_true(office_path.is_file() and studio_path.is_file(), "离线文件 office.html 与 index.html 均已生成")
    office_html = office_path.read_text(encoding="utf-8")
    studio_html = studio_path.read_text(encoding="utf-8")
    for name, html in (("office.html", office_html), ("index.html", studio_html)):
        markup = strip_inline_bodies(html)
        assert_true(not re.search(r"<script\b[^>]*\bsrc\s*=", markup, flags=re.I), f"{name} 真实 HTML 标签无外部 <script src>")
        assert_true(not re.search(r"<link\b[^>]*\brel\s*=\s*['\"]stylesheet['\"]", markup, flags=re.I), f"{name} 真实 HTML 标签无外部 stylesheet link")
        assert_true(not re.search(r"<link\b[^>]*\brel\s*=\s*['\"]modulepreload['\"]", markup, flags=re.I), f"{name} 真实 HTML 标签无外部 modulepreload link")
    print(f"  [INFO] 体积：office.html={len(office_html.encode('utf-8'))} B（内嵌小克），index.html={len(studio_html.encode('utf-8'))} B（不内嵌小克）", flush=True)
    assert_true('id="claude-vrm-b64"' in office_html, "office.html 内嵌小克压缩模型数据块")
    assert_true('id="claude-vrm-b64"' not in studio_html, "试衣间 index.html 不内嵌小克模型数据（减小体积）")
    assert_true('href="./index.html"' in office_html, "离线 office.html 的试衣间入口指向 index.html")
    assert_true('href="./office.html"' in studio_html, "离线试衣间 index.html 的办公室链接指向 office.html")

    b64_text = extract_embedded_claude_b64(office_html)
    raw_vrm = gzip.decompress(base64.b64decode(b64_text))
    sha = hashlib.sha256(raw_vrm).hexdigest()
    assert_true(len(raw_vrm) == 22693548 and sha == "68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c", f"内嵌模型解压还原原始 VRM 且 SHA-256 完全一致（{sha}）")

    src_zip = ROOT / "dist" / "test-source-package.zip"
    subprocess.run(["node", str(ROOT / "scripts/package-src.mjs"), "--out", str(src_zip)], check=True, cwd=str(ROOT))
    with zipfile.ZipFile(src_zip) as zf:
        assert_true(zf.testzip() is None, "源码 ZIP CRC 校验全部通过")
        names = zf.namelist()
        for req in ("package.json", "package-lock.json", "README.md", "NOTICE-CLAUDE.txt", "index.html", "studio.html", "src/workpose.ts", "src/main.ts", "src/claude-fix.ts", "src/claude-skirt.ts", "tests/offline_acceptance.py", "tests/claude_mesh_regression.mjs", "scripts/package-release.mjs", "scripts/offline.mjs"):
            assert_true(req in names, f"源码 ZIP 包含 {req}")
        assert_true(all(not n.startswith(("/", "./", "node_modules/", ".git/", "dist/", "assets-local/")) for n in names), "源码 ZIP 无外层目录且不含 node_modules/.git/dist/assets-local")
        assert_true(all(not n.lower().endswith((".vrm", ".vrm.gz", ".glb", ".log")) for n in names), "源码 ZIP 不含任何 VRM 或压缩模型文件")
        assert_true(all(not n.startswith(".analysis/") and "/.analysis/" not in n for n in names), "源码 ZIP 不含临时 .analysis 贴图/网格分析缓存")

    subprocess.run(["node", str(ROOT / "scripts/package-release.mjs")], check=True, cwd=str(ROOT))
    assert_true(RELEASE_ZIP.is_file(), f"发行 ZIP 已生成到 {RELEASE_ZIP.relative_to(ROOT)}")
    with zipfile.ZipFile(RELEASE_ZIP) as zf:
        assert_true(zf.testzip() is None, "发行 ZIP CRC 校验全部通过")
        names = zf.namelist()
        top_non_source = {n for n in names if not n.startswith("source/")}
        allowed_top = {"office.html", "index.html", "使用说明.txt", "许可证.txt", "LICENSES.txt"}
        assert_true(top_non_source == allowed_top, f"发行 ZIP 顶层非 source 文件恰为预期集合（实际 {sorted(top_non_source)}）")
        assert_true(zf.read("office.html") == office_path.read_bytes() and zf.read("index.html") == studio_path.read_bytes(), "发行 ZIP 内 HTML 与离线构建产物字节一致（office.html 含内置小克）")
        for req in ("source/package.json", "source/package-lock.json", "source/NOTICE-CLAUDE.txt", "source/README.md", "source/src/main.ts", "source/src/workpose.ts", "source/scripts/offline.mjs", "source/scripts/package-release.mjs", "source/scripts/zip-utils.mjs", "source/tests/offline_acceptance.py"):
            assert_true(req in names, f"发行 ZIP 源码齐全：含 {req}")
        assert_true(all(not n.startswith(("/", "./", "source/node_modules/", "source/dist/", "source/.git/", "source/assets-local/")) for n in names), "发行 ZIP 的 source/ 无 node_modules/dist/.git/模型输入目录")
        assert_true(all(not n.lower().endswith((".vrm", ".vrm.gz", ".glb")) for n in names), "发行 ZIP 内不以独立文件形式存放模型二进制（仅内嵌于 office.html）")
        usage = zf.read("使用说明.txt").decode("utf-8-sig")
        lic = zf.read("许可证.txt").decode("utf-8-sig")
        assert_true("小克" in usage and "小折" in usage and "office.html" in usage, "使用说明.txt 说明小克默认与角色切换")
        for kw in ("CC BY-NC-SA 4.0", "ZipZipPipe", "ApprenTice", "VA 项目贡献者", "不混用", "68d45e31", "MIT"):
            assert_true(kw in lic, f"许可证.txt 含关键授权/署名/许可分离内容：{kw}")




def suite_1_office_desktop(browser):
    office_html = (PORTABLE / "office.html").read_text(encoding="utf-8")
    context, page, guard, errors = open_office_content(browser, office_html)
    try:
        s = state(page)
        init_cam_pos = s["cameraPos"]
        assert_true(s["characterId"] == "claude" and s["characterName"] == "小克", "office.html 默认在岗为内置小克")
        assert_true(s["action"] == "type" and not s["focused"], "首屏默认处于打字办公状态，非强制聚焦")
        assert_vis_clear(vis(page), 90, "首屏小克")
        assert_claude_seated(s, "type")
        save_shot(page, "office-01-first-screen-desktop.png")

        # Worker actively animates while typing (wait by renderCount so 1 FPS works).
        r0 = s["renderCount"]
        t0 = s["tipLeft"]
        page.wait_for_function(f"window.__officeWorker.getState().renderCount >= {r0 + 3}", timeout=90000)
        s_after = state(page)
        assert_true(s_after["renderCount"] >= r0 + 3, "动画帧持续推进渲染（按帧计数等待）")
        assert_true(dist3(t0, s_after["tipLeft"]) > 0.0002, f"小克打字手部在动态运动（位移 {dist3(t0, s_after['tipLeft']):.4f} m）")

        # Collision math & clearAt consistency.
        obs = page.evaluate("window.__officeWorker.obstacles()")
        mismatch = page.evaluate(
            """obs => {
                for (let x = -8.8; x <= 8.8; x += 0.8) {
                    for (let z = -8.2; z <= 8.2; z += 0.8) {
                        const expected = x >= -8.96 && x <= 9.05 && z >= -8.5 && z <= 8.24 && !obs.some(o => {
                            const dx = x - Math.min(Math.max(x, o.minX), o.maxX);
                            const dz = z - Math.min(Math.max(z, o.minZ), o.maxZ);
                            return dx*dx + dz*dz < 0.23*0.23;
                        });
                        if (window.__officeWorker.clearAt(x, z) !== expected) return [x, z];
                    }
                }
                return null;
            }""",
            obs,
        )
        assert_true(mismatch is None, "行走碰撞判定 clearAt 与原障碍物规则完全一致")

        # Real mouse click on workstation 01 monitor -> original desk detail panel opens.
        s_cur = state(page)
        pt = page.evaluate("p => window.__officeWorker.project(p[0], p[1], p[2])", s_cur["deskPosition"])
        hit_info = page.evaluate(
            """p => {
                const el = document.elementFromPoint(p.x, p.y);
                return { tag: el && el.tagName, id: el && el.id, cls: String(el && el.className || '') };
            }""",
            pt,
        )
        pre_probe = page.evaluate("p => window.__officeWorker.probe(p.x, p.y)", pt)
        print(f"  [INFO] 显示器背板点击投影坐标 pt=({pt['x']:.1f}, {pt['y']:.1f})，elementFromPoint={hit_info}，probe={pre_probe}", flush=True)
        ro = pre_probe.get("rayOrigin", [])
        rd = pre_probe.get("rayDir", [])
        assert_true(len(ro) == 3 and len(rd) == 3 and all(math.isfinite(v) for v in ro + rd), f"射线自身坐标全部有限有效（origin={ro}, dir={rd}）")
        rnorm = math.sqrt(sum(v * v for v in rd)) if len(rd) == 3 else 0.0
        assert_true(abs(rnorm - 1.0) < 1e-4, f"射线方向为单位向量（长度 {rnorm:.6f}）")
        assert_true(pre_probe["kind"] == "monitor" and pre_probe["stationId"] == 0, f"点击坐标首个不透明命中确为 01 显示器背壳（probe={pre_probe}）")
        page.mouse.click(pt["x"], pt["y"])
        page.wait_for_timeout(120)
        assert_true(errors == [], f"点击显示器过程无未捕获 JS 异常（{errors}）")
        s_click = state(page)
        print(f"  [DIAG] 点击后 inputDiag={s_click.get('inputDiag')}, deskPanelOpen={s_click['deskPanelOpen']}", flush=True)
        assert_true(s_click["deskPanelOpen"], f"点击工位 01 显示器背板/外壳打开工位详情面板（inputDiag={s_click.get('inputDiag')}）")
        assert_true(page.locator("#desk-code").inner_text().startswith("01"), "详情面板工位编号为 01")
        assert_true(page.locator("#desk-title").inner_text() == "场景设计", "详情面板岗位名称保留（场景设计）")
        assert_true(page.locator("#desk-worker-entry").is_visible(), "01 详情面板显示聚焦工位入口")

        # Close via panel X button, then verify other desktop objects never mis-trigger.
        page.click("#close-panel")
        page.wait_for_function("!window.__officeWorker.getState().deskPanelOpen", timeout=10000)
        assert_true(not state(page)["deskPanelOpen"], "详情面板 × 按钮正常关闭")

        desktop_targets = [
            ("键盘底座", (-0.013, 0.829, 0.30)),
            ("水杯", (0.545, 0.869, 0.287)),
            ("笔记本", (-0.52, 0.816, 0.098)),
            ("桌面号牌底座", (-0.48, 0.843, 0.318)),
        ]
        tested_non_monitor = 0
        tested_names = []
        for item_name, local_pt in desktop_targets:
            world_pt = page.evaluate("p => window.__officeWorker.stationLocalToWorld(p[0], p[1], p[2])", list(local_pt))
            found_px = page.evaluate(
                """p => {
                    for (let rad = 0; rad <= 56; rad += 8) {
                        const offs = rad === 0 ? [[0,0]] : [[rad,0],[-rad,0],[0,rad],[0,-rad],[rad*0.7,rad*0.7],[-rad*0.7,rad*0.7],[rad*0.7,-rad*0.7],[-rad*0.7,-rad*0.7]];
                        for (const [dx, dy] of offs) {
                            const x = p.x + dx, y = p.y + dy;
                            if (x < 10 || y < 90 || x > innerWidth - 10 || y > innerHeight - 200) continue;
                            if (!window.__officeWorker.isCanvasAt(x, y)) continue;
                            const pr = window.__officeWorker.probe(x, y);
                            if (pr.kind === 'other') return {x, y, desc: pr.desc};
                        }
                    }
                    return null;
                }""",
                page.evaluate("w => window.__officeWorker.project(w[0], w[1], w[2])", world_pt),
            )
            if not found_px:
                print(f"  [INFO] 桌面物件「{item_name}」在首个不透明命中下被前方物体遮挡，换下一物件测试", flush=True)
                continue
            page.mouse.click(found_px["x"], found_px["y"])
            page.wait_for_timeout(60)
            sc_non = state(page)
            assert_true(sc_non["inputDiag"]["lastClickKind"] == "other", f"点击{item_name}实际命中非显示器物体（{found_px['desc']}，hit={sc_non['inputDiag']['lastClickHitDesc']}）")
            assert_true(not sc_non["deskPanelOpen"], f"点击{item_name}等桌面物件不误触打开工位详情面板")
            tested_non_monitor += 1
            tested_names.append(item_name)
        approx_ge(tested_non_monitor, 2, f"防误触测试至少实点验证了 2 个无遮挡桌面物件（实际 {tested_non_monitor} 个：{tested_names}）")
        assert_true("键盘底座" in tested_names, "防误触测试覆盖键盘底座点击不误触")

        # Verify E/Esc on detail panel after monitor housing click.
        page.mouse.click(pt["x"], pt["y"])
        page.wait_for_function("window.__officeWorker.getState().deskPanelOpen", timeout=10000)

        # Original E closes open detail panel, then click monitor housing again and Esc closes it.
        page.evaluate("document.getElementById('view').focus()")
        page.keyboard.press("KeyE")
        page.wait_for_function("!window.__officeWorker.getState().deskPanelOpen", timeout=10000)
        assert_true(not state(page)["deskPanelOpen"], "原 E 键在详情打开时关闭详情面板")

        pt2 = page.evaluate("p => window.__officeWorker.project(p[0], p[1], p[2])", state(page)["deskPosition"])
        page.mouse.click(pt2["x"], pt2["y"])
        page.wait_for_function("window.__officeWorker.getState().deskPanelOpen", timeout=10000)
        page.keyboard.press("Escape")
        page.wait_for_function("!window.__officeWorker.getState().deskPanelOpen", timeout=10000)
        assert_true(not state(page)["deskPanelOpen"], "详情打开时按 Esc 关闭详情面板")

        # Header focus button -> focus view + worker panel.
        page.click("#focus-01", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().focused && window.__officeWorker.getState().panelOpen", timeout=15000)
        sf = state(page)
        assert_true(sf["focused"] and sf["panelOpen"] and not sf["deskPanelOpen"], "点击「聚焦工位 01」后进入聚焦并打开动作面板（详情面板关闭）")
        assert_vis_clear(vis(page), 120, "聚焦近看")
        assert_true(page.evaluate("window.__officeWorker.clearAt(window.__officeWorker.getState().cameraPos[0], window.__officeWorker.getState().cameraPos[2])"), "聚焦机位处于合法可行走碰撞位置")
        save_shot(page, "office-01-focus-type-desktop.png")

        # Action buttons switch 入座待机 / 打字 and back.
        page.click("#action-sit", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().action === 'sit'", timeout=15000)
        s_sit = state(page)
        assert_true(page.get_attribute("#action-sit", "aria-pressed") == "true" and page.get_attribute("#action-type", "aria-pressed") == "false", "入座待机按钮 aria-pressed 状态正确")
        assert_claude_seated(s_sit, "sit")
        assert_vis_clear(vis(page), 120, "入座待机近看")
        save_shot(page, "office-01-focus-sit-desktop.png")

        page.click("#action-type", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().action === 'type'", timeout=15000)
        assert_claude_seated(state(page), "type")
        assert_true(page.get_attribute("#action-type", "aria-pressed") == "true", "切回打字按钮状态正确")

        # Switch Xiao Ke -> Xiao Zhe -> Xiao Ke inside desktop flow (keeps sample IK checks).
        page.click("#worker-demo")
        page.wait_for_function("window.__officeWorker.getState().characterId === 'sample'", timeout=15000)
        assert_sample_seated(state(page), "type")
        page.click("#worker-claude")
        page.wait_for_function("window.__officeWorker.getState().characterId === 'claude'", timeout=15000)
        assert_claude_seated(state(page), "type")

        # View presets, drag orbit in focus mode.
        cam0 = state(page)["cameraPos"]
        page.click("#view-front", timeout=30000)
        page.wait_for_function(f"Math.hypot(window.__officeWorker.getState().cameraPos[0] - {cam0[0]}, window.__officeWorker.getState().cameraPos[2] - {cam0[2]}) > 0.05", timeout=15000)
        cam_front = state(page)["cameraPos"]
        assert_true(dist3(cam0, cam_front) > 0.1, "「正面近景」切换视角位置")
        vf_vis = vis(page)
        assert_vis_clear(vf_vis, 120, "正面近景")
        approx_le(abs(vf_vis["headNdc"]["x"]), 0.35, "正面近景头部水平接近画面中心（真实近正面）")
        approx_ge(vf_vis["faceWidthPx"], 160, f"正面近景脸宽像素足够（{vf_vis['faceWidthPx']:.1f}px >= 160）")
        page.click("#view-close", timeout=30000)

        cam_pre_drag = state(page)["cameraPos"]
        page.mouse.move(500, 400)
        page.mouse.down()
        for i in range(1, 6):
            page.mouse.move(500 + i * 12, 400 + i * 2)
        page.mouse.up()
        cam_post_drag = state(page)["cameraPos"]
        assert_true(dist3(cam_pre_drag, cam_post_drag) > 0.02, f"聚焦模式下拖拽画面可环视工位（位移 {dist3(cam_pre_drag, cam_post_drag):.3f} m）")
        assert_true(state(page)["focused"], "拖拽环视后仍保持聚焦")

        # Restore roaming -> restores pre-focus view; WASD works (wait by condition for 1 FPS).
        page.click("#roam-restore", timeout=30000)
        page.wait_for_function("!window.__officeWorker.getState().focused && !window.__officeWorker.getState().panelOpen", timeout=15000)
        sr = state(page)
        assert_true(not sr["focused"] and not sr["panelOpen"], "点击「恢复漫游」退出聚焦并收起面板")
        page.evaluate("document.getElementById('view').focus()")
        pos0 = sr["cameraPos"]
        page.keyboard.down("KeyW")
        try:
            page.wait_for_function(
                f"Math.hypot(window.__officeWorker.getState().cameraPos[0] - {pos0[0]}, window.__officeWorker.getState().cameraPos[2] - {pos0[2]}) > 0.05",
                timeout=30000,
            )
        finally:
            page.keyboard.up("KeyW")
        pos1 = state(page)["cameraPos"]
        assert_true(dist2d(pos0, pos1) > 0.05, f"恢复漫游后 WASD 移动立即可用（移动 {dist2d(pos0, pos1):.3f} m）")
        assert_true(page.evaluate("p => window.__officeWorker.clearAt(p[0], p[2])", state(page)["cameraPos"]), "WASD 移动后相机仍处于合法碰撞位置")

        # 返回入口 restores initial view and Esc exits focus.
        page.click("#reset", timeout=30000)
        page.wait_for_function(f"Math.hypot(window.__officeWorker.getState().cameraPos[0] - ({init_cam_pos[0]}), window.__officeWorker.getState().cameraPos[2] - ({init_cam_pos[2]})) < 0.05", timeout=15000)
        s_reset = state(page)
        assert_true(dist3(s_reset["cameraPos"], init_cam_pos) < 0.05, "「返回入口」恢复首屏初始视角")
        assert_vis_clear(vis(page), 90, "返回入口后首屏")

        page.evaluate("p => window.__officeWorker.focus(p)", "close")
        page.evaluate("document.getElementById('view').focus()")
        page.keyboard.press("Escape")
        page.wait_for_function("!window.__officeWorker.getState().focused", timeout=10000)
        assert_true(not state(page)["focused"], "聚焦下按 Esc 可退出聚焦恢复漫游")

        assert_no_external(guard, errors, "桌面场景")
    finally:
        context.close()


def suite_2_vrm_import_lifecycle(browser):
    office_html = (PORTABLE / "office.html").read_text(encoding="utf-8")
    context, page, guard, errors = open_office_content(browser, office_html)
    try:
        assert_true(state(page)["characterId"] == "claude", "导入自定义前默认是小克")
        vrm_a = make_test_vrm("SelfTestAlpha", (0.35, 0.68, 0.56, 1.0))
        vrm_b = make_test_vrm("SelfTestBeta", (0.78, 0.46, 0.32, 1.0))

        page.click("#focus-01")
        page.set_input_files("#worker-file", {"name": "my-custom-a.vrm", "mimeType": "model/gltf-binary", "buffer": vrm_a})
        page.wait_for_function("window.__officeWorker.getState().characterKind === 'vrm'", timeout=60000)
        sa = state(page)
        assert_true(sa["characterName"] == "my-custom-a" and sa["characterId"] == "custom" and sa["activeCustom"] == 1 and sa["inScene"], "本地合成 VRM 成功导入并替换小克显示")
        assert_true(sa["vrmCreated"] == 1 and sa["vrmDisposed"] == 0, "首个导入 VRM 计数正确且未提前释放")
        assert_true("VRM 1.0" in sa["version"], "识别 VRM 版本为 VRM 1.0")
        approx_le(abs(sa["hipMid"][1] - sa["seatTopY"]), 0.16, "导入 VRM 髋部落在椅面附近")
        assert_true(sa["head"][1] > sa["hipMid"][1] + 0.2, "导入 VRM 头部高于髋部（姿态正常非倒置）")

        page.set_input_files("#worker-file", {"name": "broken.vrm", "mimeType": "model/gltf-binary", "buffer": b"this is not a valid glb vrm"})
        page.wait_for_function("document.querySelector('#worker-status').classList.contains('error')", timeout=30000)
        sb = state(page)
        assert_true(sb["characterKind"] == "vrm" and sb["characterName"] == "my-custom-a", "损坏 VRM 导入失败后仍保留当前角色")
        assert_true(sb["inScene"] and sb["vrmDisposed"] == 0, "失败后当前模型未销毁、未移除")
        assert_true("已保留当前角色" in page.locator("#worker-status").inner_text(), "状态提示明确说明已保留当前角色")

        page.set_input_files("#worker-file", {"name": "notes.txt", "mimeType": "text/plain", "buffer": b"hello"})
        page.wait_for_function("document.querySelector('#worker-status').classList.contains('error')", timeout=15000)
        assert_true(state(page)["characterName"] == "my-custom-a", "非 .vrm 文件被拒绝且当前角色不变")

        page.set_input_files("#worker-file", {"name": "second-rig.vrm", "mimeType": "model/gltf-binary", "buffer": vrm_b})
        page.wait_for_function("window.__officeWorker.getState().characterName === 'second-rig'", timeout=60000)
        sc = state(page)
        assert_true(sc["characterKind"] == "vrm" and sc["vrmCreated"] == 2 and sc["vrmDisposed"] == 1, "替换导入时自动释放上一份 VRM 资源（created=2, disposed=1）")

        page.click("#worker-demo")
        page.wait_for_timeout(60)
        sd = state(page)
        assert_true(sd["characterKind"] == "sample" and sd["characterName"] == "小折" and sd["activeCustom"] == 0, "「切回小折」恢复原创示范角色")
        assert_true(sd["vrmDisposed"] == sd["vrmCreated"], f"所有已创建 VRM 均已释放（created={sd['vrmCreated']}, disposed={sd['vrmDisposed']}）")
        assert_sample_seated(sd, "type" if sd["action"] == "type" else "sit")

        page.set_input_files("#worker-file", {"name": "bad2.vrm", "mimeType": "model/gltf-binary", "buffer": b"BAD"})
        page.wait_for_function("document.querySelector('#worker-status').classList.contains('error')", timeout=15000)
        se = state(page)
        assert_true(se["characterKind"] == "sample" and se["vrmCreated"] == sd["vrmCreated"], "小折在岗时导入坏文件不触发替换或泄漏")

        prev_created = se["vrmCreated"]
        b64_a = b64(vrm_a)
        page.evaluate(
            """s64 => {
                const bin = atob(s64);
                const arr = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                const f = new File([arr], 'race-file.vrm');
                window.__officeWorker.importFile(f);
                window.__officeWorker.switchToSample();
            }""",
            b64_a,
        )
        page.wait_for_function(
            f"window.__officeWorker.getState().vrmCreated === {prev_created + 1} && window.__officeWorker.getState().vrmCreated === window.__officeWorker.getState().vrmDisposed",
            timeout=30000,
        )
        sr = state(page)
        assert_true(sr["characterKind"] == "sample", "并发竞态（导入后立即切回小折）最终保持小折")
        assert_true(sr["activeCustom"] == 0 and sr["vrmCreated"] == sr["vrmDisposed"], "迟到完成的 VRM 被立即释放，无泄漏")

        assert_no_external(guard, errors, "VRM 生命周期测试")
    finally:
        context.close()


def suite_3_mobile_layout(browser):
    office_html = (PORTABLE / "office.html").read_text(encoding="utf-8")
    context, page, guard, errors = open_office_content(
        browser,
        office_html,
        viewport={"width": 390, "height": 844},
        is_mobile=True,
        has_touch=True,
        device_scale_factor=1,
    )
    try:
        assert_true(state(page)["characterId"] == "claude", "手机端 office.html 默认也是小克在岗")
        save_shot(page, "office-01-mobile-first-screen.png")
        assert_vis_clear(vis(page), 75, "手机竖屏首屏")

        def check_header(tag: str, vw: float):
            boxes = page.evaluate(
                """() => [...document.querySelectorAll('.hud-header > *')]
                    .filter(e => getComputedStyle(e).display !== 'none')
                    .map(e => { const r = e.getBoundingClientRect(); return {name: e.id || e.className, left: r.left, right: r.right, top: r.top, bottom: r.bottom}; })"""
            )
            assert_true(len(boxes) >= 3, f"{tag}：顶部按钮与标识均可见")
            boxes_sorted = sorted(boxes, key=lambda b: b["left"])
            for b in boxes_sorted:
                assert_true(b["left"] >= -0.5 and b["right"] <= vw + 0.5, f"{tag}：{b['name']} 在视口宽度内")
            for a, b in zip(boxes_sorted, boxes_sorted[1:]):
                assert_true(a["right"] <= b["left"] + 1.5, f"{tag}：顶部 {a['name']} 与 {b['name']} 不重叠")

        check_header("390x844", 390)
        assert_true(box_of(page, ".touch-pad") is not None, "手机触屏方向键正常显示")

        page.tap("#focus-01")
        page.wait_for_timeout(80)
        assert_true(state(page)["focused"] and box_of(page, "#worker-panel") is not None, "手机点按顶部「工位 01」打开控制面板并聚焦")

        def check_mobile_panel_clean(label):
            wp = box_of(page, "#worker-panel")
            hd = box_of(page, ".hud-header")
            ft = box_of(page, ".hud-footer")
            tp = box_of(page, ".touch-pad")
            assert_true(tp is None, f"{label}：聚焦时隐藏移动方向键腾出画面")
            assert_true(ft is None or not rects_overlap(wp, ft), f"{label}：面板不与底部栏重叠")
            assert_true(not rects_overlap(wp, hd), f"{label}：面板不与顶部栏重叠")
            assert_true(wp["top"] > 844 * 0.42 and wp["bottom"] <= 844, f"{label}：面板位于下半屏底部（top={wp['top']:.0f}）")
            # Face projected point must be above panel and on unobstructed canvas
            fp = page.evaluate("p => window.__officeWorker.project(p[0], p[1], p[2])", state(page)["facePoint"])
            on_panel = (wp["left"] <= fp["x"] <= wp["right"] and wp["top"] <= fp["y"] <= wp["bottom"])
            assert_true(not on_panel and fp["y"] < wp["top"] - 6, f"{label}：角色脸部像素不被面板遮挡（face y={fp['y']:.0f} < panel top {wp['top']:.0f}）")
            assert_true(page.evaluate("p => window.__officeWorker.isCanvasAt(p.x, p.y)", fp), f"{label}：脸部所在屏幕像素直接命中画布")
            # Core buttons fully inside visible panel rect and viewport (no clipping/scroll hiding)
            no_scroll = page.evaluate("() => { const el = document.getElementById('worker-panel'); return el.scrollHeight <= el.clientHeight + 2; }")
            assert_true(no_scroll, f"{label}：紧凑面板无内部滚动截断")
            for sel in ("#action-sit", "#action-type", "#worker-claude", "#worker-demo", "#worker-import", "#view-close", "#view-front", "#roam-restore"):
                br = box_of(page, sel)
                assert_true(br is not None and br["top"] >= wp["top"] - 1 and br["bottom"] <= min(wp["bottom"], 844) + 1, f"{label}：核心按钮 {sel} 完整可见不被截断（含正面近景/恢复漫游）")

        check_mobile_panel_clean("手机聚焦默认")
        save_shot(page, "office-01-mobile-focus.png")
        page.tap("#view-front")
        page.wait_for_timeout(80)
        check_mobile_panel_clean("手机正面近景")

        page.tap("#action-sit")
        page.wait_for_timeout(60)
        assert_true(state(page)["action"] == "sit", "手机点按切换到入座待机")
        page.tap("#action-type")
        page.wait_for_timeout(60)
        assert_true(state(page)["action"] == "type", "手机点按切换到打字")

        page.tap("#roam-restore")
        page.wait_for_timeout(60)
        assert_true(not state(page)["focused"] and box_of(page, ".touch-pad") is not None, "手机恢复漫游后方向键仍在可用")

        page.set_viewport_size({"width": 360, "height": 740})
        page.wait_for_function("innerWidth === 360 && innerHeight === 740", timeout=15000)
        check_header("360x740", 360)
        assert_vis_clear(vis(page), 75, "360px 窄屏首屏")

        assert_no_external(guard, errors, "手机场景")
    finally:
        context.close()


def suite_4_file_and_studio(browser):
    office_uri = (PORTABLE / "office.html").resolve().as_uri()
    studio_path = (PORTABLE / "index.html").resolve()
    studio_uri = studio_path.as_uri()
    office_html = (PORTABLE / "office.html").read_text(encoding="utf-8")
    studio_html = (PORTABLE / "index.html").read_text(encoding="utf-8")

    # 1) Try native file:// open first.
    ctx_file = browser.new_context(viewport={"width": 1280, "height": 800})
    guard_file = make_guard(ctx_file)
    errors_file: list[str] = []
    page = ctx_file.new_page()
    page.on("pageerror", lambda exc: errors_file.append(str(exc)))
    native_open_ok = False
    native_open_reason = ""
    try:
        page.goto(office_uri, wait_until="load", timeout=45000)
        page.wait_for_function("window.__officeWorker && window.__officeWorker.getState().ready === true", timeout=90000)
        native_open_ok = True
    except Exception as exc:
        native_open_reason = f"{type(exc).__name__}: {str(exc).splitlines()[0][:260]}"

    if native_open_ok:
        try:
            assert_true(page.url.startswith("file://"), "通过 file:// 原生打开离线 office.html")
            assert_true(page.locator("#render-error").is_hidden(), "file:// office.html 三维视图正常")
            assert_vis_clear(vis(page), 90, "file:// office.html 首屏")
            assert_true(state(page)["characterId"] == "claude", "file:// 打开首屏有内置小克在岗")
            assert_dom_no_external_tags(page, "file:// office.html")

            link_href = page.locator(".studio-link").get_attribute("href")
            assert_true(link_href == "./index.html", "office.html 试衣间链接 href 为 ./index.html")

            link_nav_ok = False
            link_reason = ""
            try:
                page.click(".studio-link", no_wait_after=True, timeout=15000)
                page.wait_for_url("**/index.html", timeout=20000)
                page.wait_for_function("document.querySelectorAll('#roster .slot').length === 11", timeout=60000)
                link_nav_ok = True
            except Exception as exc:
                link_reason = f"{type(exc).__name__}: {str(exc).splitlines()[0][:260]}"

            if link_nav_ok:
                assert_true(page.url == studio_uri or page.url.endswith("/index.html"), "点击试衣间入口通过原生 file:// 跳转到 index.html")
                run_studio_checks(page, "file:// 试衣间")
                assert_no_external(guard_file, errors_file, "原生 file:// 与跨页跳转")
                NOTES.append("file:// 原生双击打开与办公室→试衣间跨文件跳转均由浏览器直接执行通过。")
                return
            else:
                msg = f"原生 file:// 打开 office.html 成功，但浏览器限制跨本地 HTML 点击跳转（{link_reason}）；已核验链接 href='./index.html' 且目标文件存在，并用 set_content 替代加载 index.html 完成试衣间验收。"
                print("\n" + "=" * 68 + "\n[明确标注的替代测试 · file:// 跨页跳转受限]\n" + msg + "\n" + "=" * 68 + "\n", flush=True)
                NOTES.append(msg)
                assert_true(studio_path.is_file(), "试衣间目标文件 index.html 与 office.html 同目录存在")
                ctx_st = browser.new_context(viewport={"width": 1280, "height": 800})
                guard_st = make_guard(ctx_st)
                errors_st: list[str] = []
                p_st = ctx_st.new_page()
                p_st.on("pageerror", lambda exc: errors_st.append(str(exc)))
                try:
                    p_st.set_content(studio_html, wait_until="load")
                    run_studio_checks(p_st, "替代 set_content 试衣间")
                    assert_dom_no_external_tags(p_st, "替代 set_content 试衣间")
                    assert_no_external(guard_st, errors_st, "替代 set_content 试衣间")
                finally:
                    ctx_st.close()
                assert_no_external(guard_file, errors_file, "原生 file:// office.html 部分")
                return
        finally:
            ctx_file.close()

    # Native file:// navigation itself blocked by browser policy -> explicit substitute suite.
    msg = (
        f"云端 Chromium 策略禁止 file:// 直接导航（{native_open_reason}）。"
        "替代验证：分别用 page.set_content 离线加载完整 office.html 与 index.html（无任何网络请求），"
        "验证两者的三维渲染、首屏角色/试衣间交互与离线资源完整性，并核对相对链接 href 与同目录目标文件存在。"
    )
    ctx_file.close()
    print("\n" + "=" * 68 + "\n[明确标注的替代测试 · file:// 直接双击受限]\n" + msg + "\n" + "=" * 68 + "\n", flush=True)
    NOTES.append(msg)

    ctx_o, p_o, g_o, e_o = open_office_content(browser, office_html, label="替代 set_content office.html")
    try:
        assert_vis_clear(vis(p_o), 90, "替代 set_content office.html 首屏")
        assert_true(state(p_o)["characterId"] == "claude", "替代 office.html 首屏有内置小克在岗")
        assert_true(p_o.locator(".studio-link").get_attribute("href") == "./index.html", "office.html 试衣间链接相对 href 正确")
        assert_true((PORTABLE / "index.html").is_file() and (PORTABLE / "index.html").stat().st_size > 100000, "同目录目标 index.html 存在且为完整离线文件")
        assert_no_external(g_o, e_o, "替代 set_content office.html")
    finally:
        ctx_o.close()

    ctx_s = browser.new_context(viewport={"width": 1280, "height": 800})
    guard_s = make_guard(ctx_s)
    errors_s: list[str] = []
    try:
        p_s = ctx_s.new_page()
        p_s.on("pageerror", lambda exc: errors_s.append(str(exc)))
        p_s.set_content(studio_html, wait_until="load")
        run_studio_checks(p_s, "替代 set_content 试衣间")
        assert_dom_no_external_tags(p_s, "替代 set_content 试衣间")
        assert_no_external(guard_s, errors_s, "替代 set_content 试衣间")
    finally:
        ctx_s.close()


def suite_5_claude_special(browser):
    """快速小克专项：默认加载、动作、位置朝向、视角、切换、导入错误恢复与指定截图。"""
    office_html = (PORTABLE / "office.html").read_text(encoding="utf-8")
    context, page, guard, errors = open_office_content(browser, office_html, label="小克专项 set_content")
    try:
        s = state(page)
        assert_true(s["characterId"] == "claude" and s["characterKind"] == "vrm" and s["characterName"] == "小克", "office.html 默认加载完成小克并已上岗")
        assert_true(s["action"] == "type" and not s["focused"], "小克默认正在打字且首屏处于漫游视角（非强制聚焦）")
        embedded_len = page.evaluate("() => (document.getElementById('claude-vrm-b64')?.textContent || '').length")
        approx_ge(embedded_len, 4000000, f"页面内嵌压缩模型数据块存在（base64 长度 {embedded_len}）")
        approx_ge(page.evaluate("document.querySelector('#worker-credit').textContent.includes('CC BY-NC-SA 4.0') ? 1 : 0"), 1, "署名说明区包含 CC BY-NC-SA 4.0")
        hf = s.get("claudeHairFix")
        assert_true(hf and hf.get("ok") and hf.get("modifiedVertices", 0) > 100, f"内置小克运行时长发权重修正已生效（修正顶点 {hf.get('modifiedVertices') if hf else 0} 个）")
        assert_true(hf.get("creamSleeveTouched") == 0, "发丝修正未伤及非发色真实衣袖顶点")
        assert_true(hf.get("removedArmWeight", 0) > 50, f"从发丝移除的手臂错误权重总量显著（{hf.get('removedArmWeight', 0):.1f}）")
        assert_true(hf.get("faceCoreCount", 0) == 0, "不再按空间包络改写面部权重（避免领结/领口被误伤拉长）")
        assert_true(hf.get("morphFaceVertices", 0) > 1000 and abs(hf.get("morphFaceHeadWeightBefore", 0) - hf.get("morphFaceHeadWeightAfter", 1)) < 1e-5 and hf.get("morphFaceWeightMaxDelta", 1) < 1e-5, f"原生面部 morph 面顶点骨骼权重保持不变（{hf.get('morphFaceVertices')} 个顶点，head 权重 {hf.get('morphFaceHeadWeightBefore', 0):.4f} -> {hf.get('morphFaceHeadWeightAfter', 0):.4f}）")
        approx_le(s["emissiveIntensity"], 0.63, f"小克自发光强度已下调防过曝（{s['emissiveIntensity']} <= 0.63）")
        save_shot(page, "claude-01-first-screen.png")
        assert_vis_clear(vis(page), 90, "小克首屏")
        assert_claude_seated(s, "type")

        r0 = s["renderCount"]
        w0 = s["wristLeft"]
        page.wait_for_function(f"window.__officeWorker.getState().renderCount >= {r0 + 3}", timeout=90000)
        s_move = state(page)
        assert_true(dist3(w0, s_move["wristLeft"]) > 0.0001, f"小克打字手部动作持续更新（位移 {dist3(w0, s_move['wristLeft']):.5f} m）")

        page.click("#focus-01", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().focused", timeout=15000)
        assert_vis_clear(vis(page), 120, "小克聚焦近看")
        page.click("#view-front", timeout=30000)
        page.wait_for_timeout(80)
        save_shot(page, "claude-01-front-closeup.png")
        assert_true(page.locator(".reticle").is_hidden(), "正面近景/聚焦时白色准星隐藏不挡脸")
        assert_vis_clear(vis(page), 120, "小克正面近景")
        s_front = state(page)
        assert_claude_seated(s_front, "type")
        approx_ge(s_front["faceForward"][1], -0.40, "正面近景小克面部俯仰角下限")
        approx_le(s_front["faceForward"][1], 0.03, "正面近景小克头无微仰过高")
        approx_ge(vis(page)["headPixelColors"], 30, "正面近景面部区域渲染细节丰富")
        approx_ge(vis(page)["faceWidthPx"], 160, f"正面近景脸部足够近（脸宽像素 {vis(page)['faceWidthPx']:.1f} >= 160）")
        approx_le(abs(vis(page)["headNdc"]["x"]), 0.35, "正面近景脸部接近正中（真实正面或接近正面）")
        approx_le(vis(page)["faceWhiteRatio"], 0.12, f"面部过曝纯白像素比例低（{vis(page)['faceWhiteRatio']:.3f} <= 0.12）")

        page.click("#action-sit", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().action === 'sit'", timeout=15000)
        assert_claude_seated(state(page), "sit")
        page.click("#action-type", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().action === 'type'", timeout=15000)
        assert_claude_seated(state(page), "type")

        page.click("#worker-demo", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().characterId === 'sample'", timeout=15000)
        s_zhe = state(page)
        assert_true(s_zhe["characterKind"] == "sample" and s_zhe["characterName"] == "小折", "点击小折按钮成功切回小折")
        assert_sample_seated(s_zhe, "type")
        page.click("#worker-claude", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().characterId === 'claude'", timeout=15000)
        s_ck2 = state(page)
        assert_claude_seated(s_ck2, "type")
        assert_true(s_ck2["builtinClaudeCreated"] == 1 and s_ck2["claudeCached"], "小克来回切换使用本机缓存实例（只加载一次，无重复模型）")

        vrm_custom = make_test_vrm("ClaudeSuiteCustom", (0.36, 0.66, 0.78, 1.0))
        page.set_input_files("#worker-file", {"name": "other-local.vrm", "mimeType": "model/gltf-binary", "buffer": vrm_custom})
        page.wait_for_function("window.__officeWorker.getState().characterId === 'custom'", timeout=60000)
        sc = state(page)
        assert_true(sc["vrmCreated"] == 1 and sc["vrmDisposed"] == 0 and sc["activeCustom"] == 1, "自定义本地 VRM 成功替换小克显示")
        page.click("#worker-claude", timeout=30000)
        page.wait_for_function("window.__officeWorker.getState().characterId === 'claude'", timeout=15000)
        s_back = state(page)
        assert_claude_seated(s_back, "type")
        assert_true(s_back["vrmCreated"] == 1 and s_back["vrmDisposed"] == 1 and s_back["activeCustom"] == 0, "从自定义 VRM 切回小克时释放自定义模型资源且内置小克保留")

        page.set_input_files("#worker-file", {"name": "broken-claude-test.vrm", "mimeType": "model/gltf-binary", "buffer": b"corrupted bytes not a vrm"})
        page.wait_for_function("document.querySelector('#worker-status').classList.contains('error')", timeout=20000)
        s_err = state(page)
        assert_true(s_err["characterId"] == "claude" and s_err["inScene"] and s_err["activeCustom"] == 0, "损坏 VRM 导入失败时保留小克在岗")
        assert_true("已保留当前角色" in page.locator("#worker-status").inner_text(), "错误提示明确说明保留当前角色")
        assert_true(s_err["vrmCreated"] == s_err["vrmDisposed"], "失败导入无模型资源泄漏")

        assert_no_external(guard, errors, "小克专项")
    finally:
        context.close()


def assert_claude_mesh_audit(a, label: str):
    assert_true(isinstance(a, dict) and len(a.get("targetEdgesCm", [])) == 4, f"{label}：网格审计接口返回有效结果")
    t = a["targetEdgesCm"]
    approx_le(t[0], 7.5, f"{label}：21301–21303 边长 {t[0]:.2f}cm 受控（原旧修约26cm）")
    approx_le(t[1], 9.0, f"{label}：21310–21317 边长 {t[1]:.2f}cm 受控（原旧修约19.9cm）")
    approx_le(t[2], 14.0, f"{label}：4661–4706 边长 {t[2]:.2f}cm 受控（原约54.8cm）")
    approx_le(t[3], 14.5, f"{label}：27778–27839 边长 {t[3]:.2f}cm 受控（原约51.9cm）")
    approx_le(a["skirtEdgeRatioP95"], 1.22, f"{label}：裙区实际三角形边长比 p95 {a['skirtEdgeRatioP95']:.3f}")
    approx_le(a["skirtEdgeRatioP99"], 1.65, f"{label}：裙区实际三角形边长比 p99 {a['skirtEdgeRatioP99']:.3f}")
    approx_le(a["skirtEdgeCurrentMaxCm"], 28.0, f"{label}：裙区当前最长受约束边 {a['skirtEdgeCurrentMaxCm']:.2f}cm")
    assert_true(a["skirtArmrestVertexHits"] == 0 and a["armrestTriangleHits"] == 0, f"{label}：裙/衣料顶点与三角形均不穿扶手（实际 {a['skirtArmrestVertexHits']}/{a['armrestTriangleHits']}）")
    for side_name, key in (("左", "skirtSideProgressLeft"), ("右", "skirtSideProgressRight")):
        assert_true(0.4 < a[key] < 1.05, f"{label}：{side_name}侧裙摆前伸覆盖在大腿范围内（{a[key]:.3f}，不再垂直下垂）")
    approx_le(abs(a["skirtSideProgressLeft"] - a["skirtSideProgressRight"]), 0.12, f"{label}：左右裙摆覆盖进度对称")


def suite_6_claude_side_mesh(browser):
    """手机侧视：真实 WebGL 左右侧视截图 + 主 SkinnedMesh 边长/扶手/缓存/通用导入隔离断言。"""
    office_html = (PORTABLE / "office.html").read_text(encoding="utf-8")
    viewport = {"width": 390, "height": 844}
    context, page, guard, errors = open_office_content(
        browser, office_html, label="小克手机侧视网格专项",
        viewport=viewport, device_scale_factor=1, is_mobile=True, has_touch=True,
    )
    try:
        s = state(page)
        assert_true(s["characterId"] == "claude" and s["action"] == "type", "手机侧视专项默认小克打字在岗")
        assert_true(s["skirtFixActive"] and s["skirtFix"] and s["skirtFix"]["ok"], "内置小克专用裙摆/坐姿修正已启用")
        assert_true(s["poseDeltaAttributePresent"], "内置小克主网格挂载后蒙皮形变属性")
        hf = s["claudeHairFix"]
        assert_true(hf and hf.get("morphFaceWeightMaxDelta", 1) < 1e-5 and hf.get("faceCoreCount") == 0, "侧视专项中脸型 morph 权重未被改写")

        custom_vrm = make_test_vrm("GenericNoClaudeFix", (0.35, 0.62, 0.75, 1.0))
        page.set_input_files("#worker-file", {"name": "generic-local.vrm", "mimeType": "model/gltf-binary", "buffer": custom_vrm})
        page.wait_for_function("window.__officeWorker.getState().characterId === 'custom'", timeout=60000)
        sc = state(page)
        assert_true(sc["characterId"] == "custom" and not sc["skirtFixActive"] and sc["skirtFix"] is None and not sc["poseDeltaAttributePresent"], "通用导入 VRM 不挂载小克裙摆修正或自定义形变属性")
        page.evaluate("window.__officeWorker.switchToClaude()")
        page.wait_for_function("window.__officeWorker.getState().characterId === 'claude'", timeout=30000)
        back = state(page)
        assert_true(back["builtinClaudeCreated"] == 1 and back["skirtFixActive"] and back["poseDeltaAttributePresent"], "切回内置小克复用缓存实例且专用修正仍在")

        previous_solve = back["skirtFix"]["solveCount"]
        for mode in ("type", "sit"):
            page.evaluate("m => window.__officeWorker.setAction(m)", mode)
            page.wait_for_function(f"window.__officeWorker.getState().action === '{mode}'", timeout=15000)
            wait_frames(page, 3, timeout=90000)
            for side in ("left", "right"):
                ok_view = page.evaluate("s => window.__officeWorker.diagnosticView(s)", side)
                assert_true(ok_view, f"{mode} {side}：左右侧视诊断相机设置成功（模型与几何不做隐藏）")
                wait_frames(page, 3, timeout=90000)
                sm = state(page)
                assert_claude_seated(sm, mode)
                assert_true(sm["poseDeltaAttributePresent"], f"{mode} {side}：形变属性存在于主渲染网格")
                audit = page.evaluate("window.__officeWorker.claudeMeshAudit()")
                assert_claude_mesh_audit(audit, f"{mode} {side}侧视")
                for key in ("head", "hipMid", "kneeLeft", "kneeRight", "tipLeft", "tipRight", "soleLeft", "soleRight"):
                    pt = sm[key]
                    q = page.evaluate("p => window.__officeWorker.project(p[0], p[1], p[2])", pt)
                    assert_true(4 < q["x"] < viewport["width"] - 4 and 4 < q["y"] < viewport["height"] - 4, f"{mode} {side}侧视：{key} 位于画面内 ({q['x']:.1f},{q['y']:.1f})")
                save_shot(page, f"claude-mobile-side-{side}-{mode}.png")

        solve_after = state(page)["skirtFix"]["solveCount"]
        assert_true(solve_after <= previous_solve + 2, f"裙形按 mode/腿骨签名缓存，不在同 mode 每帧重算（{previous_solve} -> {solve_after}）")
        assert_no_external(guard, errors, "小克手机侧视网格专项")
    finally:
        context.close()


def find_chromium() -> str | None:
    env_path = os.environ.get("CHROMIUM_PATH")
    if env_path and pathlib.Path(env_path).exists():
        return env_path
    for cand in ("/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"):
        if pathlib.Path(cand).exists():
            return cand
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="折线工作室离线验收测试")
    parser.add_argument("suites", nargs="*", help="可选套件编号，如 1 或 0,2（默认运行全部套件）")
    cli_args = parser.parse_args()
    selected = set()
    for item in cli_args.suites:
        for part in item.split(","):
            if part.strip():
                selected.add(int(part.strip()))
    for p in (PORTABLE / "office.html", PORTABLE / "index.html"):
        if not p.is_file():
            print(f"[ERROR] 未找到 {p}，请先运行 npm run build:offline", file=sys.stderr)
            return 2

    suites = [
        ("0-离线真实外部依赖与源码/发行ZIP检查", suite_0_static_and_packages, False),
        ("1-办公室桌面交互/显示器点击与坐姿IK", suite_1_office_desktop, True),
        ("2-通用VRM导入生命周期与错误保留", suite_2_vrm_import_lifecycle, True),
        ("3-手机竖屏布局与可见性", suite_3_mobile_layout, True),
        ("4-断网双击file原生优先与试衣间替代验证", suite_4_file_and_studio, True),
        ("5-小克内置默认专项与动作切换", suite_5_claude_special, True),
        ("6-手机侧视网格边长与裙摆扶手专项", suite_6_claude_side_mesh, True),
    ]
    if selected:
        suites = [s for s in suites if int(s[0].split("-")[0]) in selected]
        print(f"[INFO] 仅运行选定套件: {selected} -> {[s[0] for s in suites]}", flush=True)

    results = []
    def run_one(name, fn, needs_browser, browser=None):
        print(f"\n=== RUN {name} ===", flush=True)
        try:
            if needs_browser:
                fn(browser)
            else:
                fn()
            results.append({"suite": name, "ok": True})
            print(f"=== PASS {name} ===", flush=True)
        except Exception as exc:
            traceback.print_exc()
            results.append({"suite": name, "ok": False, "error": f"{type(exc).__name__}: {exc}"})
            print(f"=== FAIL {name}: {exc} ===", flush=True)

    if any(s[2] for s in suites):
        from playwright.sync_api import sync_playwright
        args = [
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
            "--ignore-gpu-blocklist",
            "--enable-webgl",
            "--disable-gpu-sandbox",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
        ]
        exe = find_chromium()
        print(f"[INFO] Chromium executable: {exe or 'playwright default'}", flush=True)
        with sync_playwright() as p:
            launch_kw = {"headless": True, "args": args}
            if exe:
                launch_kw["executable_path"] = exe
            browser = p.chromium.launch(**launch_kw)
            try:
                for name, fn, needs_browser in suites:
                    run_one(name, fn, needs_browser, browser)
            finally:
                browser.close()
    else:
        print("[INFO] 所选套件均为纯静态检查，本机无需安装 playwright 或启动 Chromium。", flush=True)
        for name, fn, needs_browser in suites:
            run_one(name, fn, needs_browser)

    all_ok = all(r["ok"] for r in results)
    report_path = (ROOT / "dist" / f"offline-acceptance-suite-{''.join(sorted(str(x) for x in selected))}.json") if selected else REPORT_PATH
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report = {
        "allPassed": all_ok,
        "selectedSuites": sorted(selected) if selected else "all",
        "results": results,
        "screenshots": SCREENSHOTS,
        "notes": NOTES,
        "releaseZip": str(RELEASE_ZIP.relative_to(ROOT)) if RELEASE_ZIP.is_file() else None,
    }
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    failed = [r for r in results if not r["ok"]]
    print("\n================ 验收汇总 ================")
    for r in results:
        print(("PASS " if r["ok"] else "FAIL ") + r["suite"] + ("" if r["ok"] else " -> " + r["error"]))
    print("================ 替代测试与说明 ================")
    if NOTES:
        for n in NOTES:
            print("  -", n)
    else:
        print("  - 全部使用原生方式测试，未使用替代测试。")
    print("================ 交付产物（均位于 dist/） ================")
    for s in SCREENSHOTS:
        sp = ROOT / s
        print(f"  截图: {s} ({sp.stat().st_size if sp.is_file() else 0} bytes)")
    if RELEASE_ZIP.is_file():
        print(f"  发行ZIP: {RELEASE_ZIP} ({RELEASE_ZIP.stat().st_size} bytes)")
    print(f"  报告: {report_path}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
