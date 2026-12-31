# assets-claude — 内置小克绑定修复版模型

本目录随完整仓库追踪办公室内置小克的绑定修复版模型：

- `claude-office.vrm` — 基于原始 `02_Claude_V3.vrm`（SHA-256 `68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c`，22,693,548 字节）制作的绑定修复版；
  修改版 SHA-256：`8231d0f287edad71bf74d8d67939153b248c5aa6d1c5316a8895c180d11f4469`。

## 修改内容（仅骨骼与蒙皮权重，不改网格/贴图/表情）

1. 新增 30 根手指人形骨骼（Index/Middle/Ring/Little/Thumb × Proximal/Intermediate/Distal/Metacarpal），人形骨骼映射扩展为 52 根；
2. 新增 2 根非人形裙摆辅助骨 `SkirtLap` / `SkirtHem`（挂在 raw `Hips` 下），用于坐姿托裙；
3. 仅重绑裙摆/下体域（19,477 顶点：`{Hips, SkirtLap, SkirtHem}` 平滑场 + 靴子向 Leg/Foot 过渡）与纯手部指骨域（915 顶点）；
   其余 31,532 顶点保留原始逐顶点权重（发丝/下巴/袖口/上臂等继续由运行时 `fixBuiltinClaude` 修复）；
4. 原 22 根骨骼的层级/静止位置/逆绑定矩阵、T-pose 顶点位置、morph 目标、贴图与材质均与原始文件一致。

## 许可与署名

- 许可：**CC BY-NC-SA 4.0**（与原始模型一致，修改版按相同许可共享；仅限非商业使用，须保留署名、来源与许可证信息，公开分享衍生模型须沿用同一许可）。
- 原始署名链：角色设计 ZipZipPipe；三维模型 ApprenTice「AI 娘全家桶」；VRM 转制与适配 VA 项目贡献者（详见根目录 `NOTICE-CLAUDE.txt`）。
- 绑定修复版修改：由 Ancient-office 项目维护者制作（2026-12-31）。

## 使用方式

- 完整仓库构建离线页：`npm run build:offline` 会自动把 `claude-office.vrm` 作为 `claude-rig-b64` 块与原始 `claude-vrm-b64` 块一并内嵌到 `dist/portable/office.html`；
- 源码/发行 ZIP 按 `.vrm` 扩展名排除模型二进制（见 `scripts/zip-utils.mjs`），不包含本文件；
- 详见根目录 `NOTICE-CLAUDE.txt` 第六节与 `README.md`。
