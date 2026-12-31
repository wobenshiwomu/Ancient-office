# 小克 0 号工位坐姿/侧视修复交付与云端复测说明

> **历史记录（已被后续方案取代）**：本文档记录的是早期"后蒙皮 PBD 裙摆修正 + 几何抬升 + 肩骨位移 + 50° 折颈"方案。该方案因下巴尖锥、发丝翼片/白针与裙摆副作用已被撤除；当前实现为**原始 VRM 纯蒙皮权重修复 + 干净归一化骨骼坐姿**（`src/claude-rig-weights.ts`、`src/claude-fix.ts`、`src/claude-pose.ts`，无 PBD、无几何抬升、无骨骼枢轴移动）。当前行为以 `README.md`、`NOTICE-CLAUDE.txt` 与 `tests/claude_mesh_regression.mjs` 为准，本文档仅保留作排查历史参考。

## 1. 工作副本与完整性边界

## 1. 工作副本与完整性边界

- 原目录：`~/codex-workspace/office-97bb3a4`（保留原版，未在其中开发）。
- 独立工作副本：`~/codex-workspace/office-97bb3a4-sitfix`。
- 用户上传的原 VRM：`~/codex-workspace/ai-avatars/02_Claude_V3.vrm`，22,693,548 B，SHA-256 `68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c`。运行前后哈希一致，原文件字节未改。
- 未替换/停止 `claude-live` 服务、未新开隧道、未外传项目。A 的构建与测试不联网；安装锁定 npm 依赖只下载公开 npm 包。B 只在其独立目录下载用户指定的两个公开仓库与公开依赖。
- 源码修改包不含 `node_modules`、`dist`、`.analysis`、`assets-local`、任何 `.vrm` 或模型二进制、`.env`/密钥或日志。包内的 `CLAUDE-SITFIX-REPORT.md` 与测试脚本只含代码和数值/路径说明。
- 模型资产许可仍为 **CC BY-NC-SA 4.0（非商业）**；运行时坐姿与权重修改已在 `README.md` 和 `NOTICE-CLAUDE.txt` 注明。

## 2. 问题定位（数据均来自主 `SkinnedMesh`，共 51,924 顶点、22 骨骼）

### 2.1 用户给出的边是“两端点号”，不是边编号

用本机 Node 直接解析原 VRM 并按 Three.js 顶点顺序软件蒙皮复现：

| 边（两端点） | 绑定长度 | 原权重打字 | 旧 `claude-fix` 打字 | 用户云端读数 | 本次本机原权重/同类型坐姿复现 |
|---|---:|---:|---:|---:|---:|
| `21301–21303` | 3.22 cm | 约 4.68 cm | 约 26.41 cm | 3.22 / 4.68 / 26.41 | 本机旧 profile 原权重 4.72 cm，旧空间修 26.59 cm |
| `21310–21317` | 3.17 cm | 约 6.02 cm | 约 19.90 cm | 3.17 / 6.02 / 19.90 | 本机旧 profile 原权重 6.05 cm，旧空间修 19.96 cm |
| `4661–4706` | 9.55 cm | 54.76 cm | 54.76 cm | 9.55 / 54.76 / 54.76 | 54.758 cm（精确对应） |
| `27778–27839` | 8.27 cm | 51.93 cm | 51.93 cm | 8.27 / 51.93 / 51.93 | 51.925 cm（精确对应） |

小差异（约 0.03–0.05 cm）来自打字时刻 `time` 的指尖微振和锚点取整，签名完全对应。

### 2.2 旧 `claude-fix` 的三处根因

1. **空间发区包络没有发色判定**：`hairE` 完全按头/肩几何距离计算，白衣/肩袖/橙花纹衣物可进入包络；本次新增颜色拒绝统计实测有 **1,209 个**空间候选因贴图颜色非发色被明确拒绝。
2. **跨层权重平均 + 只平滑非零邻域 + 截断前四权重**：重合位置不同 UV 层先平均权重，再对选中邻域做整权重向量 Laplacian，最后按每个顶点各自 top4 截断归一。相邻点因此会进入完全不同的骨骼权重。后续修复还验证到“平滑后再乘未平滑的逐像素颜色 gate”同样会制造相邻权重断崖。
3. **空间面部包络误伤领结/领口**：旧面部 `faceBase` 区域覆盖头下约 20–25 cm、z 前伸很大的位置，误把领结/领口装饰顶点从 `Spine1/Spine2` 改为 `Head=1`，邻点仍留胸骨权重，产生 1 cm → 18 cm 新长边。
   - 本模型 13 个 facial morph（blink/happy/aa/ih/ou/ee/oh 等）有非零位移的支持顶点共 **1,501 个**。其中前下巴有 **76 个**顶点混入 neck/spine 权重，最低 head 权重约 **0.69**。静态绑定姿势看不出问题，打字前倾时这些点会被躯干拖动，形成尖下巴。

### 2.3 髋腿/裙摆与手肘根因

- `(4661,4666,4706)` 这类四边形把腿权重顶点（约 0.71 上腿 + 0.29 小腿）与 `Hips=1` 的下摆/衣料点直接连成三角形。坐姿腿向前而裙点留在骨盆，边从 9.55 cm 拉到 54.76 cm；左半模型 `(27778,27839)` 对称。原裙摆大量 `Hips=1` 导致裙摆保持垂直钟形，腿/衣料从前面穿出。
- 小克源骨架左右静态 `upperArm` 的 `z` 坐标相差约 7.3 cm；躯干前倾后左右肩起点高度/前后不一致，旧手臂 IK 的向后极向又把手肘往腰/裙方向拉。旧代码只旋转 normalized 骨再 `human.update()`，且 `twoBoneIK` 返回的是到“截断后可达目标”的误差，手腕不可达时会假性报 `ikErrorMax≈0`。
- 角色裙摆/过渡面与固定椅扶手存在盒体/三角形交叉风险，单看手腕点落键盘不能发现。

## 3. 本次修改（仅内置小克，通用导入不变）

### `src/claude-fix.ts`

- 保留材质自发光上限 `0.62`。
- **增加前下巴定向权重审计与局部修复**：`faceCoreCount=0` 继续保持。先从 Morph-backed 面部顶点沿原始网格拓扑生长局部组件，再只处理其中确认受颈部/脊柱影响的 22 个非 Morph 下颌点，清除这些点的非 Head 影响并归一到 Head。另对同一确认集合做 0.008 的连续几何抬升，避免跨表面拉点。领结和领口不进入修复包络。
- 发丝转移必须同时满足：橙红发色 RGB 概率、头部发区空间包络、原手臂权重；并加肩部权重保护（`shoulderFactor`）和袖核心保护。
- 只在原始三角形拓扑及“位置重合且原权重相容”的顶点之间做邻接；`hairBase`、`remField`、`hairGate` 三个标量场都**包含 0 值邻居**做拓扑平滑，最终权重不跨层平均。这样相邻点不会一端去 head、一端留手臂。
- 无贴图采样器时返回 `ok:false` 且不修改权重，绝不退化为盲猜几何包络。测试在 Node 中显式传真实贴图采样器，生产在浏览器 canvas 采样。

### `src/workpose.ts` 与 `src/office.ts`

- 新增 `DeskPoseOptions.profile`（默认 `'default'`）与 `ArmrestBox`；默认/通用 custom profile 的髋移、前倾候选、手臂极向、腿部目标、IK 误差语义保持原行为。
- 新增 `createClaudePoseRig`（只在 `charId === 'claude'` 时使用）：躯干/头在 normalized 骨计算，`beforeLimbs` 先 `human.update()` 同步到 raw，对左右 raw `upperArm` 根位置做对称补偿，然后四肢 IK **直接驱动 raw 蒙皮骨**；本帧结束不再调用 `human.update()` 覆盖四肢，因此测试统计的骨骼就是实际蒙皮骨骼。
- 小克 profile：骨盆略靠近座垫中心，前倾由 spine/chest 分担，调整踝部前伸让大腿落在腿面而非过度伸直；期望肘点投影到两段骨长约束圆上（补偿源骨架不对称），极向对称向下略外展。
- 鞋底统计改为绑定姿态完整三维 `soleOffsetLocal`（raw Mixamo 脚骨局部 -Y 不是世界竖直）。小克 profile 的 `ikErrorMax` 改为到真实请求目标的距离；默认 profile 保持原返回方式。
- `office.ts` 为每个工位输出固定扶手的中心、半尺寸和四元数（盒参数与实际 `chair()` 几何完全一致：中心 `(±0.258,0.626,0.025)`、半尺寸 `(0.026,0.0175,0.104)`）。

### `src/claude-skirt.ts`

- **局部权重专项**：只对“浅肤色且原 Hips 权重 >0.65、位于内腿解剖区”的顶点做小幅腿部骨权重混合（实测修改 **284 个**顶点）；不把裙摆整片强行绑腿。
- **后蒙皮 PBD 边长/碰撞修正**：
  - 裙/衣料可动点 mobility≈1，腿/脚等固定点 mobility=0；对 **6,354 条真实唯一三角形边**做绑定长度距离约束，直接抑制尖片拉伸。
  - 初值只给一个有限幅度的“向大腿面上提 + 前移”软吸引，不做整块刚体大旋转。
  - 循环内叠加柔和的大腿净空、扶手盒投影；再做扶手三角形 SAT 碰撞松弛。所有约束之间保持固定腿脚位置。
  - 用 Three.js 自定义属性 `aClaudePoseDelta` 在 `skinning_vertex` **之后**加到局部坐标，同时挂 `customDepthMaterial` 使阴影也使用相同形变；不修改原 `position` 属性，不隐藏部件。只对本内置网格材质设置 `onBeforeCompile` 并恢复于 `dispose()`。
- **性能与内存**：
  - 碰撞使用预分配向量/推力缓冲、世界 AABB broad-phase、SAT 和数值线段投影，快速蒙皮只算活动顶点。
  - 小克坐姿下腿/髋骨位置对同 `mode` 是常量，裙摆修正按 **mode + 髋/腿/脚骨骼矩阵签名** 缓存。普通打字帧不重算 PBD，只由 GPU 继续蒙皮并加已缓存 delta；模式切换或腿骨姿态真正变化时才重算。
  - 长生命周期闭包不引用 `options`，因此 4096×4096 RGBA 采样数组在加载结束后可被 GC 回收（正常 GPU 贴图仍保留）。

### `src/main.ts`、构建与测试脚本

- `ActiveWorker.skirtFix` 只在 `loadBuiltInClaude` 创建；`importVRMFile` 的 custom worker 不创建它，通用 profile 不变。切角色缓存复用逻辑和释放生命周期保留，页面卸载时先 `skirtFix.dispose()`。
- 新增只读/诊断测试接口：`getState().skirtFix`、`skirtFixActive`、`poseDeltaAttributePresent`、`claudeMeshAudit()`、`diagnosticView('left'|'right')`。`diagnosticView` 只移动相机、关闭遮挡面板的 UI 卡片，不隐藏或替换任何模型/服装/头发。
- `scripts/zip-utils.mjs` 增加排除 `.analysis`；`package.json` 的 `build` 改为 `node node_modules/typescript/bin/tsc && node scripts/build.mjs`（在 Termux 缺 `/usr/bin/env` 时也可直接 `npm run build`），新增 `test:claude:mesh`。
- `tests/offline_acceptance.py`：套件 5、6 增加前下巴定向权重审计与最小修复断言；只选纯静态套件（如套件 0）时不 import playwright、不启动浏览器即可运行。

## 4. 本机实际执行的测试与数据

### 4.1 已通过：自包含真实网格 Node 回归

命令：

```sh
CLAUDE_VRM_PATH=$HOME/codex-workspace/ai-avatars/02_Claude_V3.vrm npm run test:claude:mesh
```

该测试自动用 Python Pillow 把 VRM 内嵌 JPEG 解码到系统临时目录，测试结束删除临时贴图；不需要仓库内存在模型或贴图缓存。最终外部 JSON 记录：完整文件位于交付证据目录 `office-kimi-evidence/claude-mesh-regression.json`。

**结果：全部 PASS。** 测试前后原 VRM SHA-256 都是 `68d45e31…2f0c`。`type` 和 `sit` 均在 `time=0, 0.37, 0.83` 检验并做一次来回模式切换。

**发丝与面部权重报告（两 mode 相同）**

| 指标 | 实测 | 断言 |
|---|---:|---:|
| 发丝修改顶点数 | 751 | >100 且 <2000（不再大面积误伤） |
| 移除手臂权重总量 | 172.93 | >50 |
| 保护袖核心改动 | 0 | =0 |
| 空间候选被发色拒绝 | 1,209 | >100 |
| `faceCoreCount`（空间面部改写） | 0 | =0 |
| morph 面支持顶点数 | 1,501 | >1000 |
| morph 面平均 head 权重 before → after | 0.9961633 → 0.9961633 | 原始表情权重保持不变 |
| 下巴修复顶点数 | **22** | >20 |
| 下巴 head 权重 before → after | 0.6846450 → 1.0000000 | after >0.999 |
| 下巴单顶点最大权重变化 | **0.4765625** | >0.2 |
| 下颌几何轮廓修复顶点数 | **22** | >20，仅抬升确认下颌点，最大 0.008 |
| 自发光强度 | 0.62 | ≤0.62 |

**四条指定边（cm）随时间范围**

| 边 | 原权重旧 profile 打字基线 | 本次 `type`（t=0 / 0.37 / 0.83） | 本次 `sit`（t=0 / 0.37 / 0.83） | 回归上限 |
|---|---:|---|---|---:|
| `21301–21303` | 4.72（云端 4.68；旧修 26.4） | 3.56 / 3.38 / 3.29 | 4.15 / 4.02 / 3.94 | <7.5 |
| `21310–21317` | 6.05（云端 6.02；旧修 19.9） | 6.40 / 6.46 / 6.48 | 6.05 / 6.12 / 6.14 | <9.0 |
| `4661–4706` | 54.76 | 10.57 / 10.57 / 10.57 | 10.56 / 10.56 / 10.56 | <14.0 |
| `27778–27839` | 51.93 | 10.40 / 10.40 / 10.40 | 10.40 / 10.40 / 10.40 | <14.5 |

**实际网格边伸长回归（顶点顺序与三角形索引均来自 Three.js geometry）**

- 裙/过渡受约束边共 **6,354 条**：`p50` 长度比约 1.04，`p95` **1.1391（type）/ 1.1365（sit）**，`p99` **1.4489 / 1.4485**；当前边长 p95 约 **13.3 cm**，最大 **24.88 cm**（阈值 p95<1.22、p99<1.65、最大<28 cm）。
- 全模型 **60,506 条**底长 >0.4 cm 的唯一边，比较“本次修复”与“同坐姿原权重”的长度增量：
  - `type` 三时间点：p95 = `0.126/0.125/0.124 cm`，p99 = `0.773/0.772/0.771 cm`，p99.9 = `2.53/2.50/2.53 cm`，最大 = `8.74/8.94/9.01 cm`。
  - `sit` 三时间点：p95 = `0.124/0.124/0.123 cm`，p99 = `0.763/0.760/0.760 cm`，p99.9 = `2.45/2.44/2.47 cm`，最大 = `8.04/8.15/8.22 cm`。
  - 断言阈值：p95<0.3、p99<1.5、p99.9<4.0、最大<12 cm。
- 两端均为发丝修改顶点的 **941 条内部边**：相对原权重同姿势长度变化 p95 约 `1.98–2.21 cm`、p99 `4.40–5.15 cm`、最大 `8.04–9.01 cm`（阈值 p95<3.5、p99<7、最大<11 cm）。
- 扶手碰撞：裙区顶点进入扶手盒数 **0**，裙区三角形与扶手盒 SAT 相交数 **0**。
- 裙摆前伸覆盖进度（骨盆→膝盖前向比例）：左右分别约 **0.604 / 0.596**，左右差约 0.008（阈值 >0.4、<1.05、左右差<0.12），不再是垂直裙摆。
- 裙摆修正报告：可动裙点 3,712、内腿局部权重修正 284、受约束边 6,354。单次实际重算耗时（本机 Termux CPU、JIT 热身后）约 **40–50 ms**，只在首次加载或 mode/腿骨签名变化发生；同 mode 连续 `type/sit` 测试期间 `solveCount` 不增加。普通缓存命中帧的完整 `avatar.update + pose.apply + 姿态哈希检查 + 缓存 apply` 中位耗时：`type` **4.68 ms**、`sit` **3.67 ms**（本机 Node 数值，不等于手机浏览器 GPU 帧率）。

### 4.2 已通过：离线构建与纯静态套件 0

本机执行（不复制模型，使用环境变量指向原文件）：

```sh
CLAUDE_VRM_PATH=$HOME/codex-workspace/ai-avatars/02_Claude_V3.vrm npm run build:offline
python3 tests/offline_acceptance.py 0
```

实际结果：
- `tsc` 与两入口 Vite 构建通过（Vite 仅有 `inlineDynamicImports` 弃用提示和 chunk >500 kB 提示，均非错误）。
- `office.html` 构建大小约 **5.88 MB**，内嵌 gzip 数据约 **3.72 MB**（gzip+base64 约 4.96 MB）；`index.html`（试衣间）约 **0.89 MB** 且不内嵌小克。
- 套件 0 在本机**无浏览器**运行全部 PASS：
  - 两个 HTML 均无外部 `<script src>`、stylesheet、modulepreload 标签；
  - `office.html` 内嵌 base64 解压还原 22,693,548 B，SHA-256 精确等于原 VRM；
  - 页面链接互指正确（`office.html` ↔ `index.html`）；
  - 测试自动生成的源码 ZIP 和发行 ZIP CRC 全过、白名单与许可关键词全过，不含 VRM 独立文件、`node_modules`、`.analysis` 或模型输入目录。
- 注：本机 `dist/portable/office.html` 只是为本地静态核验生成在 `dist/`（已被源码包排除）；交付给你的修改源码包**不含模型**，需在云端用原 VRM 构建你自己的离线发行包。

### 4.3 软光栅侧视预览（辅助视觉证据，不是浏览器截图）

在源码目录外的 `~/codex-workspace/office-kimi-evidence/` 保存了用最终 Three.js 蒙皮位置（含 `aClaudePoseDelta`）、三角形索引和内嵌贴图颜色生成的 Python/PIL 软光栅预览：

- `final-software-side-type-clean.jpg`、`final-software-side-sit-clean.jpg`：上排旧修、下排本次最终代码，每行左右两个侧视。
- `final-software-side-*-annotated.jpg`：叠加诊断骨点线版本。
- `software-render-metrics.json`：对应导出状态数值。

软光栅使用三角形质心颜色与 painter 排序，不是 WebGL 材质/光照/深度缓冲结果，**不能替代浏览器截图验收**。其直观检查显示：旧修裙摆垂直、裙摆向前伸腿明显；新代码裙摆向大腿倾斜覆盖，膝下小腿和鞋自然露出，未再出现领结拉长片。

## 5. 本机没有运行的测试（浏览器边界，绝不伪称通过）

**本机未执行任何 Chromium/WebGL 页面测试。** 因此离线验收脚本中套件 **1–6 均未在本机运行**，特别是新增的套件 6（真实浏览器手机侧视截图）必须在云端或带浏览器环境验收。

本机环境已实测：
- Termux / Android（Linux 内核 5.10，Android 用户态 bionic，aarch64），Node `v24.22.3`、npm `12.2.3`；Python 无 `playwright` 模块。
- 系统无 `chromium` / `chromium-browser` / `google-chrome` / Firefox 二进制，无 Playwright 浏览器缓存；`apt-cache policy chromium` 为 `Candidate: (none)`。
- 同一手机环境在独立 B 目录进一步实测：`playwright-core` CLI 报 `Unsupported platform: android`；下载的官方 `linux-arm64` headless shell 虽能下载和解压，但 ELF `PT_INTERP` 是 `/lib/ld-linux-aarch64.so.1`（bionic 上不存在），补齐执行权限后直接运行报 `ENOENT`。所以不是“忘记装浏览器”，而是官方 glibc 浏览器二进制不能直接在本 Termux 运行。未为此安装或修改任何系统包/源。

## 6. 云端复测步骤（源码包不含模型，请先提供原 VRM）

### 6.1 安装、离线构建与 Node 网格回归

将修改源码包**完整解压到空目录**（包内顶层即源码文件，无外层目录）：

```sh
npm ci --no-audit --no-fund

export CLAUDE_VRM_PATH=/path/to/用户上传的/02_Claude_V3.vrm
# 可选把 VRM 放到固定路径，脚本默认 SHA 核验相同：
# mkdir -p assets-local && cp "$CLAUDE_VRM_PATH" assets-local/claude.vrm

npm run build:offline
npm run test:claude:mesh
python3 tests/offline_acceptance.py 0
```

如果云端 Node 测试环境没有 Pillow，只安装测试解码依赖（或跳过 Node 测试直接跑浏览器套件）：

```sh
python3 -m pip install --user pillow
```

### 6.2 必跑的浏览器验收

```sh
# 优先：内嵌/许可静态检查 + 原生 file:// 优先 + 小克旧专项 + 新手机侧视网格专项
python3 tests/offline_acceptance.py 0,4,5,6

# 回归所有既有交互、通用导入、手机布局与全套小克断言
python3 tests/offline_acceptance.py
```

如果 `CHROMIUM_PATH` 不在默认路径：`CHROMIUM_PATH=/path/to/chromium python3 tests/offline_acceptance.py 0,4,5,6`。

套件 6 的预期截图（真实浏览器 WebGL 渲染）：
- `dist/screenshots/claude-mobile-side-left-type.png`
- `dist/screenshots/claude-mobile-side-right-type.png`
- `dist/screenshots/claude-mobile-side-left-sit.png`
- `dist/screenshots/claude-mobile-side-right-sit.png`

请同时查看 `dist/offline-acceptance-suite-0456.json`（若传 `0,4,5,6`，文件名按排序拼接规则生成，准确名称以测试终端最后一行“报告:”为准）及终端断言输出。

### 6.3 用户验收标准：“解压后双击 HTML 离线运行，无需本地服务器”

- 设计上仍沿用单文件 `dist/portable/office.html`：Three.js、应用 JS/CSS、小克 gzip+base64 均内嵌，运行时不 `fetch` 模型或 CDN；试衣间 `index.html` 与 `office.html` 互跳。
- 云端发行 ZIP 中 `office.html` 就是可双击文件。请在**断网状态**用浏览器直接打开本地文件测试：
  - 桌面浏览器：文件管理器双击 `office.html`（地址栏应为 `file:///.../office.html`）。
  - 安卓手机：用允许打开本地 HTML 的浏览器/文件管理器打开（部分系统 WebView 对 `file://` 或 `DecompressionStream` 有限制）。浏览器需支持 WebGL2 与 `DecompressionStream`。
- `tests/offline_acceptance.py` 的套件 4 会在原生 `file://` 被浏览器策略禁止时**明确记录 `notes` 并执行 `set_content` 替代测试**。这可以测应用逻辑，但严格验收用户标准时请注意报告：
  - 若套件 4 的 `notes` 出现替代说明，**原生双击尚未被该环境证明**，请在另一支持 `file://` 的浏览器里补做真实双击检查；不要把替代测试写成原生双击通过。
  - 若原生 `file://` 通过且 `external` / `scriptCss` 请求均为 0，即满足“无需本地服务器、断网运行”的浏览器层验证。

## 7. 未解决问题与风险

1. **浏览器真机验收待云端完成**：本机缺可用 Chromium，真实 WebGL 左右侧视截图、JS 材质编译（含自定义 `onBeforeCompile` 与 depth 材质）、手机帧率、`file://` 原生策略均未在本机运行。虽然离线 Vite 编译和 Node 逐顶点软件蒙皮都通过，但浏览器 GLSL 编译必须由云端套件 5/6 实测确认。
2. **裙摆是局部位置修正，不是完整布料解算**：采用有限时长的距离约束与碰撞投影（每 mode 缓存一次），重点消除拉尖、垂直裙摆、大腿细条穿出和扶手相交。极端连续快速切换动作后，裙摆过渡区仍可能有少量风格化褶皱，需通过套件 6 的 4 张浏览器截图目视确认。
3. **最大受约束裙边仍约 24.9 cm**：这部分来自模型原有几何中较长的裙片边及固定锚点约束，不是旧修的 54 cm 跨层尖片；`p95` 边长比约 1.14。如云端目视仍看到某一条长长三角面，请把套件 6 截图和 `claudeMeshAudit()` JSON 发回，可按具体三角形索引做进一步局部拆分/权重调整（本次未改三角形拓扑）。
4. **软光栅图里的底部蕾丝**：新裙摆下缘蕾丝在正交软光栅预览中接近地面参考线；腿部 IK 的鞋底点与鞋骨位置仍贴地。需在真实侧视截图中确认裙摆蕾丝不穿地或拖地。
5. **模型许可与离线浏览器能力**：小克 CC BY-NC-SA 4.0 仅非商业使用，运行时改编须保留修改说明；修改源码包未内嵌模型，方便遵守源码与模型分离分发。用户端双击运行依赖现代浏览器的 `DecompressionStream('gzip')` 与 WebGL2。
