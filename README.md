# 折线工作室

可在浏览器中离线漫游的 Three.js 办公室与员工试衣间。办公室首个工位（`id=0`，界面编号 **01 / ENVIRONMENT · 场景设计**）默认由 **小克（Claude 拟人形象）** 入座打字办公；内置模型已压缩内嵌在离线 `office.html` 中，双击即可完全离线使用。

项目提供两类内置角色供 01 工位切换：**小克**（默认）与原创示范角色 **小折**，并支持随时导入其他本地 `.vrm` 文件临时替换，可随时切回小克或小折。试衣间独立运行，默认展示原创小折（试衣间不内嵌小克模型数据）。

## 第二阶段行为演示

办公室行为状态机、动作导演和寻路模块位于 `src/behavior.ts`、`src/behavior-director.ts` 与 `src/navigation.ts`。`src/gemini-cat-demo.ts` 提供一个不依赖 Three.js 的确定性演示，使用 `AI-Avatars/VRM/04_Gemini_V2.vrm` 作为 **Gemini 猫猫** 的角色身份，覆盖空闲、思考、工作、搜索资料、完成、休息与协作寻路。

运行演示测试：

```sh
node --experimental-strip-types --test tests/gemini-cat-demo.test.mjs
```

## 办公室活力动作（离线寻路与动作模板，默认关闭自动离座）

首屏默认仍是小克稳定坐在 01 工位打字。用户可通过工位面板里的快捷小按钮（「思考」「举手」「溜达」「自动」）或「动作调试」下拉中的活力选项触发：

- **思考 / 举手 / 举手欢呼**：座位上播放上半身动作叠加（骨盆、双腿和落座位置仍由坐姿解算保持，手从键盘抬起举手或做观察思考，再平滑回到打字）；「动作调试」里也有 `greet`（举手挥手）与 `cheer`（举手欢呼）。
- **溜达一圈（自动 A* 寻路）**：角色起身退到椅后过道，用 `src/navigation.ts` 的网格 A* 绕开工位桌椅障碍走到休息区、窗边或大厅南侧，播放伸展放松、举手打气、观察思考等动作，再沿 A* 路径走回椅后过道并坐回工位打字。若目的地不可达会安全拒绝，不会撞墙或留在路上。
- **自动（自动生活循环）**：开启后在「在岗打字、座位思考、座位举手、起身寻路去休息再回来」之间按确定性随机间隔自主切换；关闭后角色会走回工位恢复打字。所有活力动作仅在用户显式触发或开启自动后运行。
- 所有内置 VRM 角色（小克、9 个 AI 角色与本地导入 VRM）均支持活力动作（仅作用于运行时归一化骨骼旋转，不修改任何模型原始几何与 `.vrm` 字节）。

动作模板来自明确允许再分发的 `.vrma` 素材（Overte / High Fidelity 派生的 Apache-2.0 动作，以及 founden-bot 的 CC0 动作 `joy` 与 `optimism`，共 9 个内嵌动作，逐文件清单以 `NOTICE-MOTIONS.txt` 为准）。通过 `scripts/prepare-motion-clips.mjs` 预烘焙为按 humanoid 骨骼角色名索引的紧凑四元数关键帧（`src/vitality/clip-data.ts`），离线包运行时直接采样内嵌数据，**不加载任何外部 `.vrma` 文件、不发起任何网络请求**。完整来源、修改说明与 Apache-2.0 全文见根目录 `NOTICE-MOTIONS.txt`（同时并入发行包 `许可证.txt` / `LICENSES.txt` 与离线 HTML 内联许可注释）。

## 其他内置 AI 角色：纯权重绑定修复（运行时，不改原文件）

加载内置 AI 角色（DeepSeek / GPT / Gemini / GLM / Grok / Qwen / Kimi / MiniMax / 豆包，从 `AI-Avatars/VRM/` 读取）时，`loadOfficeRole` 会在完成坐姿求解后调用两个纯 `skinIndex`/`skinWeight` 修复模块（不改 `POSITION`/`NORMAL`/`UV`/morph/`boneInverses`/骨骼，不改 `.vrm` 文件；二次调用幂等）：

- **袖口/大臂修复**（`src/role-limb-repair.ts`）：清除 7 个角色（GPT、Gemini、GLM、Grok、Qwen、Kimi、MiniMax）袖口混入的 `Hips`/`Spine` 错配权重并归回前臂手臂链。实测袖口核心区平均 `Hips` 权重下降约 55%–90%（如 Gemini 左 `0.0186→0.0024`、右 `0.0168→0.0019`，MiniMax 左 `0.0131→0.0019`、右 `0.0160→0.0017`，Gemini 核心最大 `Hips` `0.271→0.091`）；测试确认无新增爆炸长边（新增边界 >2.5x 且 >4cm 拉伸边最多 3 条/姿态，阈值 4；总爆炸边数不增加）、几何/绑定矩阵不变、修改顶点全部位于手臂/袖口包络内（不碰头/发/裙）。证据图见 `validation/role-repair/cuff-hips-stray-before-after.png` 与 `arm-edge-stretch-before-after.png`。
- **大臂现状（如实说明）**：Gemini / Grok 大臂区域混入的 `Spine`/`Neck` 权重经排查，纯 `Spine`/`Neck` 顶点是与手臂重叠的长发片，仅靠权重转移会在袖口边界产生新的 >2.5x 拉伸长边，故大臂转移**默认不启用**（`upperArmApplied=false`，报告保留修复前后实测残差）；角色原有绑定保持不变。
- **裙摆/下体修复**（`src/role-skirt-repair.ts`）：重建 5 个角色（Kimi、MiniMax、GPT、GLM、Gemini）髋部以下（裙摆与腿部表面）的平滑 `Hips→UpLeg→LowerLeg` 权重场；保留脚、手臂、脊柱、颈部通道，上体/袖口权重逐字节不变。实测裙摆域 >2.5x 拉伸边：Kimi `4,301→38`（−99.1%）、GPT `1,536→35`（−97.7%）、GLM `162→10`（−93.8%）、Gemini `1,231→116`（−90.6%）、MiniMax `1,598→201`（−87.4%）；桌面/坐姿同样下降 83%–99%；无新增域外爆炸边、二次调用 0 改动。
- **已知限制**：MiniMax / Gemini 最大单边拉伸比仍偏高（`10.67→14.96x`、`7.47→15.74x`，集中在髋侧与手相邻的少数边），但超阈值边数分别下降 87%/91%；Qwen 右腿静止骨骼枢轴 Z 与左腿相差约 26.4cm（大腿 47.79 vs 59.11cm），在不改 `boneInverses`/绑定矩阵/`POSITION` 的前提下无法用纯权重干净修复，如实跳过并记录（`qwenLegFixed=false`）；DeepSeek / 豆包 健康，未修改。
- 实测数据与图表见 `validation/role-repair/`；验收命令：`node --test tests/role-limb-repair.test.mjs`（12/12）与 `node --test tests/role-skirt-repair.test.mjs`（7/7），需要 `AI-Avatars/VRM/`（可用 `ROLE_VRM_DIR` 指定）。
- 其他角色模型同样来自 VA-models、CC BY-NC-SA 4.0（署名与逐文件哈希见 `AI-Avatars/ATTRIBUTION.md`、`AI-Avatars/LICENSE.md`、`AI-Avatars/SOURCES.md`）；以上运行时权重修改属于改动说明。

## 角色资产署名与许可（重要）

小克三维模型采用 **CC BY-NC-SA 4.0（知识共享 署名—非商业性使用—相同方式共享 4.0 国际许可）**，仅限非商业用途：

- **角色设计**：**ZipZipPipe**（《大 AI 与小 AI 们》，来源 https://www.bilibili.com/video/BV1tE9XBbErS/ ，空间 https://space.bilibili.com/4168597 ，插画合集 https://www.pixiv.net/artworks/148186519 ）
- **三维模型**：**ApprenTice**「AI 娘全家桶」（来源 https://www.aplaybox.com/details/model/3uR3BbUTlkUW ，空间 https://space.bilibili.com/634972797 ）
- **VRM 转制**：**VA 项目贡献者**（转换为 VRM 1.0、调整站姿朝向、加入基础表情与五种口型、新增人形骨骼蒙皮；来源仓库 https://github.com/yincongcyincong/VA-models ，模型目录 `assets/models/ai-girls/02_Claude_V3/model.vrm`）
- **修改与打包说明**：原始 VRM 文件（`02_Claude_V3.vrm`，22,693,548 字节，SHA-256 `68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c`）字节本身未改动；离线打包时经 gzip 无损压缩与 Base64 编码内嵌于 `office.html`（仅作分发形式转换，运行时在本地内存解压还原）。运行时把主材质自发光强度调至 0.62 防止过曝；并仅改写主 SkinnedMesh 的 `skinIndex`/`skinWeight` 蒙皮权重：把下巴/下唇前下方 85 个顶点中混入的 neck/spine2 权重收敛到 head（Head 平均约 0.74 → 1.0）、把表情 morph 面部顶点中的非 head 权重归一到 head、把内肩发区中同时满足橙红发色贴图证据与发区包络的发丝手臂权重收敛（外展的 T-pose 侧发锁保留原手臂绑定，避免被头骨带成横向翼片）、清除上臂/前臂袖口混入的躯干（spine/neck/hips）错配权重；不改写 POSITION/NORMAL/UV/morph 几何属性、不移动骨骼枢轴或绑定矩阵、不新增顶点位移属性或 PBD 后处理，原始静态外观保持不变。运行时仅对内置小克使用干净归一化骨骼坐姿（骨盆落点、双腿与双臂两段 IK、轻微分段前倾 0.15/0.08 rad、颈部 0.08/0.04 rad、指尖闭环落键、鞋底贴地；对 `human.update()` 幂等，无 50° 折颈、无 raw 肩骨位移、无裙摆 PBD/几何抬升/扶手碰撞后处理）。通过文件选择器导入的其他本地 VRM 走通用导入与通用坐姿逻辑，不启用上述小克专用权重修正与坐姿。
- **许可分离（不混用）**：模型资产许可为 CC BY-NC-SA 4.0，与项目软件代码、VA 代码（Apache-2.0）以及 three / lucide / @pixiv/three-vrm（MIT）等代码许可证**分开适用、互不混用**。代码许可证不授予模型权利，模型 CC BY-NC-SA 4.0 也不改变代码许可。

完整中文条款说明与提取原始 VRM 方法见根目录 **`NOTICE-CLAUDE.txt`**（会一并打包进发行包 `许可证.txt` 与 `source/`）。模型为非官方同人拟人创作，与品牌官方无隶属关系。原创小折与软件代码随项目提供。

## 直接使用离线发行包

把发行 ZIP **完整解压到同一目录**（顶层无外层目录）：

- `office.html`：双击进入办公室（内嵌小克，默认在工位 01 打字）。
- `index.html`：双击进入员工试衣间（原创小折）。
- `使用说明.txt`：中文操作说明。
- `许可证.txt`（另附同内容 `LICENSES.txt`）：小克 CC BY-NC-SA 4.0 完整中文说明、来源链接、修改声明与第三方开源代码 MIT 全文。
- `source/`：完整可重建源码（不含任何 `.vrm` 或压缩模型二进制文件）。

页面运行无需安装 Node.js，也无需连接网络。请用支持 WebGL 2 的现代浏览器并开启硬件加速。

## 办公室工位 01 在岗与角色切换

- **首屏可见与近景看脸**：初始视角位于窗侧过道无遮挡机位，首屏直接看到 01 工位上的小克打字、键盘与工位环境。「返回入口」恢复这一初始视角。首屏为约 37° 三分之二侧面视角；聚焦后点 **「正面近景」** 可看到贴近正面的高分辨率面部近景（脸宽约数百像素，测试断言脸宽、面部无遮挡、非过曝并截图）。
- **聚焦入口**：点顶部 **「聚焦工位 01」**（窄屏显示「工位 01」），或点击工位 01 的显示器屏幕/外壳后在详情底部点 **「聚焦工位 · 动作与模型」**。
- **点击规则**：点击显示器屏幕**或显示器外壳/背板**打开对应工位详情（按三维首个不透明表面命中判定，跳过透明贴图/玻璃）；点击键盘、水杯、桌面、笔记本、号牌等其他桌面物件或人物**不会误触**打开。`E` / `Esc` 开关详情保持可用。
- **动作切换**：面板「动作」中切换 **「入座待机」** 与 **「打字」**，两者均按椅面高度与键盘位置解算骨盆落点、腿脚 IK 贴地避桌、手臂手腕朝向与视线。
- **角色切换**：
  - 点「角色模型」中的 **「小克」** 或 **「小折」** 在两者间即时切换。内置小克首次加载后在本机缓存单个实例，反复切换不会重复解析模型，也不会产生重复模型实例。
  - 点 **「导入其他本地 VRM」**（或直接拖入 `.vrm` 文件）加载自己的模型：仅在本机浏览器内存读取，不联网、不请求外部贴图。导入自定义模型后再点「小克」或「小折」即可切回，切换时自动释放被替换的自定义 VRM 几何、材质与贴图。
  - **错误不丢当前角色**：损坏文件、非 `.vrm` 扩展名或骨骼无法适配时只提示错误，保留当前在岗角色（小克、小折或当前自定义模型）不变。并发导入或加载途中切换会自动释放迟到模型。刷新页面后自定义导入需重新选择，内置小克会自动恢复。

## 员工试衣间（index.html）

- 默认展示原创角色「小折」与十套配色配饰；点击加号、「导入 VRM」或拖入 `.vrm` 可导入本地模型（最多十个槽位），刷新后需重新导入。
- 拖动旋转、滚轮/双指缩放、右键平移；工具栏可暂停、全身/面部、自动旋转、重置视角与保存 PNG；右侧可切换动作、表情、灯光、卡通着色与布料测试披肩。
- 试衣间与办公室完全独立运行；试衣间页面不包含小克模型数据，保持轻量。

- **手机紧凑面板**：聚焦查看工位时，控制面板变为底部紧凑卡片，并暂时隐藏移动方向键、底部提示与页脚，让上半屏角色面部完全不被遮挡；「入座待机 / 打字」「小克 / 小折 / 导入其他本地 VRM」「近看工位 / 正面近景 / 恢复漫游」全部首屏直接可见、无需滚动；退出聚焦（恢复漫游或 WASD）后方向键与页脚自动恢复。

## 办公室原交互

- `WASD` / 方向键移动、`Shift` 加速、原碰撞边界与相机移动逻辑；拖拽环视（聚焦模式下为环绕工位旋转）。
- 点击显示器外壳或屏幕、或按 `E` 查看工位，`E`/`Esc` 关闭；手机左下方向键、滑动环视；顶部「试衣间」链接与「返回入口」均保留。

## 源码构建方式（小克模型由使用者在构建前提供）

源码归档和发行包的 `source/` 目录**均不包含小克 `.vrm` 或压缩模型文件**（`.vrm` 二进制按扩展名排除）。原始模型仍由使用者按原流程提供；修复版模型 `assets-claude/claude-office.vrm` 随完整仓库提供（详见 `assets-claude/README.md` 与 `NOTICE-CLAUDE.txt` 第六节）。构建前请把用户提供的原始文件放到固定路径（也可用环境变量 `CLAUDE_VRM_PATH` 指定其他路径）：

```sh
mkdir -p assets-local
cp /path/to/用户提供的/02_Claude_V3.vrm assets-local/claude.vrm
# 可选校验：sha256sum assets-local/claude.vrm 应等于
# 68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c
```

然后安装依赖并执行离线构建：

```sh
npm ci   # 若已有匹配的 node_modules 可跳过
npm run build:offline
# 也可不复制模型、直接指定外部原始文件路径（离线内嵌字节仍做 SHA-256 核验）：
# CLAUDE_VRM_PATH=/path/to/02_Claude_V3.vrm npm run build:offline
```

构建流程说明：

- `npm run build` 运行 `tsc` 与 `scripts/build.mjs`（关闭 modulePreload、合并动态导入）。
- `scripts/offline.mjs` 读取 `assets-local/claude.vrm`（或 `CLAUDE_VRM_PATH`），先核验 SHA-256 与 GLB 头，再用 `gzipSync(level=9)` 压缩并转 Base64，以 `<script type="application/octet-stream" id="claude-vrm-b64">` 纯文本数据块写入 `dist/portable/office.html`（**仅写入 `office.html`**，写入使用 `indexOf` 线性切片，不做大字符串重型正则匹配）。实测原始 22.69 MB 模型压缩后约 3.54 MiB、gzip+base64 约 4.73 MiB；试衣间 `dist/portable/index.html` 不内嵌模型，保持原体积。
- 当仓库内存在 `assets-claude/claude-office.vrm`（绑定修复版小克：新增 30 根手指骨与 SkirtLap/SkirtHem 裙摆辅助骨，仅重绑裙/指域，其余权重保持原始，详见 `NOTICE-CLAUDE.txt` 第六节）时，`offline.mjs` 还会将其核验 SHA-256 后以内嵌块 `<script id="claude-rig-b64">` 写入同一份 `office.html`；运行时优先加载该块，缺失时回退 `claude-vrm-b64` 旧路径。可用 `CLAUDE_RIG_VRM_PATH` / `CLAUDE_RIG_VRM_SHA256` 覆盖路径与哈希；从源码 ZIP 构建且只提供原始模型时仍可正常生成仅含原版块的离线页。
- 运行时 `src/main.ts` 读取数据块（优先 `claude-rig-b64`，回退 `claude-vrm-b64`），用浏览器原生 `DecompressionStream('gzip')` 在本机内存解压并通过 `openVRM` 解析（GLB 字节长度与魔数双重校验），全程无任何 `fetch` 或网络请求，兼容 `file://` 与 `set_content` 离线测试。加载 `claude-rig-b64` 后仍会运行 `fixBuiltinClaude`（发丝/下巴/袖口权重修复，625 个顶点）并自动切换为烘焙坐姿（`src/claude-pose.ts` 的 `createBakedClaudePose` + `src/claude-pose-baked.ts`）；原始 22 骨模型继续使用旧归一化骨骼坐姿求解器，因此 `tests/claude_mesh_regression.mjs` / `claude_weights_only.test.mjs` 对原始模型的回归保持不变。
- 若原始文件缺失或 SHA-256 不符，`offline.mjs` 会直接报错退出并打印实际哈希，确保产出的 `office.html` 一定包含正确的小克。

## NeDO 裙摆碰撞增强（当前版本未启用）

仓库保留 `src/nedo-cloth.ts` 与 `nedo-web-sim` 依赖作为历史实验模块，但当前办公室入口不再为内置小克启动 NeDO 布料 sidecar，也不再执行 CPU/PBD 裙摆修正：小克改为纯蒙皮权重修复 + 干净归一化骨骼坐姿（修复版模型通过 `SkirtLap` / `SkirtHem` 辅助骨的局部矩阵把长裙托到大腿，仍为原生蒙皮），无后蒙皮顶点位移或 PBD 后处理。`src/main.ts` 仅保留对 `NedoClothDriver` 的类型引用（运行时不会加载该模块），发行构建也不包含 NeDO 权重文件。

`nedo-web-sim` 代码按 Apache-2.0 使用，其预训练权重受上游研究用途限制；本发行包不包含这些权重，也不在运行时启用该路径。

## 离线验收测试（Python Playwright）

云端具备 Python `playwright` 与 Chromium（自动查找 `/usr/bin/chromium`，也可用 `CHROMIUM_PATH` 指定）时：

```sh
# 小克真实网格 Node 回归（不经浏览器；用真实 SkinnedMesh 顶点顺序与三角形边）
# 需要 python3 + Pillow 仅在系统临时目录解码内嵌贴图，测试结束自动删除。
CLAUDE_VRM_PATH=/path/to/02_Claude_V3.vrm npm run test:claude:mesh

# 其他内置角色纯权重修复验收（真实角色 VRM；AI-Avatars/VRM/ 或 ROLE_VRM_DIR）
node --test tests/role-limb-repair.test.mjs
node --test tests/role-skirt-repair.test.mjs
node --test tests/role-repair-integration.test.mjs   # 与 loadOfficeRole 相同的组合顺序（大臂在绑定姿态修，裙摆在坐姿后修）

# 小克纯权重模块单测与活力动作单测
node --test tests/claude_weights_only.test.mjs
npm run test:vitality

# 纯静态离线套件 0（单独选 0 时无需安装 playwright 或浏览器）
python3 tests/offline_acceptance.py 0

# 全量验收（套件 0–6，需要 Chromium + Python playwright）
python3 tests/offline_acceptance.py

# 小克快速专项与手机左右侧视网格专项
python3 tests/offline_acceptance.py 5,6

# 离线双击 file:// 原生优先 + 小克侧视 + 静态包核验
python3 tests/offline_acceptance.py 0,4,5,6
```

指定套件编号运行时，测试报告单独写到 `dist/offline-acceptance-suite-<编号>.json`，不覆盖全量报告 `dist/offline-acceptance-report.json`。

### 各套件内容与已有验收保留情况

- **套件 0**：单文件外部依赖检查（线性扫描剥离内联脚本正文，无重型正则）；验证 `office.html` 内嵌数据解压还原后 SHA-256 与原始 VRM 完全一致、试衣间不含内嵌数据；源码 ZIP 与发行 ZIP 的内容白名单、许可署名文案、无模型二进制源码检查、无 `.analysis` 缓存。单独运行套件 0 时脚本直接以纯静态方式执行，不 import playwright 也不启动浏览器。测试 0 会自动生成发行 ZIP 到 `dist/release/Foldline-Office-Offline.zip`。
- **套件 1**：默认小克首屏可见与坐姿/朝向/落键/贴地断言；显示器背壳真实点击打开 01 详情、键盘/水杯/笔记本等防误触真实点击；`×`/`E`/`Esc`、聚焦、入座/打字切换、小克↔小折切换（保留小折全套坐姿断言）、近景/拖拽环视、恢复漫游 WASD 碰撞、`返回入口` 等原有全部交互检查。
- **套件 2**：内存合成 VRM 通用导入、损坏/非 `.vrm` 文件保留当前角色、二次导入释放旧模型、切回小折释放资源、竞态迟到模型释放。
- **套件 3**：手机竖屏（390×844、360×740）首屏可见、默认小克在岗、顶部按钮与面板不重叠、触屏方向键保留。
- **套件 4**：原生 `file://` 双击与跨页跳转优先尝试；若浏览器策略禁止 `file://`（如 `ERR_BLOCKED_BY_ADMINISTRATOR`），执行**明确标注的 `set_content` 替代测试**并写入报告 `notes` 与终端横幅；验证试衣间离线运行。
- **套件 5（小克快速专项）**：验证小克默认加载完成并在 01 打字、首屏与近景位置/手部/朝向/腿脚贴地、面部朝向适合近看；验证小克纯权重修复报告（发色门控、移除手臂权重、下巴/下唇顶点 Head 权重归一、零几何抬升、零 PBD 位移属性）；「入座待机 / 打字」切换；小克→小折→小克缓存复用切换（断言内置小克只创建一次）；导入其他合成 VRM 后切回小克并释放自定义资源；小克在岗时导入损坏文件/非 VRM 保留小克不丢失；外网与外部脚本请求为 0。
  - 专项截图输出到 `dist/screenshots/`：
    - **`claude-01-first-screen.png`**（小克默认首屏截图，未点击任何按钮）
    - **`claude-01-front-closeup.png`**（小克正面近景截图，能看清脸）
- **套件 6（小克手机侧视真实网格专项）**：390×844 手机上下文，先导入合成 VRM 验证不挂载小克修正，再切回内置小克；`type` 与 `sit` 两种模式各拍左右侧视（共 4 张），断言所有关键骨点/指尖/鞋底投影在画面内、`assert_claude_seated` 成立、纯权重修复审计（下巴零几何抬升、表情 morph Head 权重不降低、无 PBD 位移属性、鞋底贴地与指尖落键、IK 闭环误差受控）、零外网请求与零外部脚本。截图输出 `dist/screenshots/claude-mobile-side-{left|right}-{type|sit}.png`。

### 小克坐姿与权重修复边界说明

内置小克专用权重修复（`fixBuiltinClaude` / `claude-rig-weights.ts`）与干净坐姿求解（`createClaudeCleanPose`）只通过 `charId === 'claude'` 的内部加载路径启用。试衣间（`studio.html` / 离线 `index.html`）和办公室「导入其他本地 VRM」都不调用上述模块，不修改 `src/studio/avatars.ts` 的通用导入逻辑。旧的后蒙皮 PBD 裙摆/几何抬升/肩骨位移方案与 `claude-skirt.ts`、`createClaudePoseRig` 已不再挂载（源码保留以兼容历史归档）。其他内置 AI 角色的纯权重修复按角色 ID 白名单在加载时启用（袖口 7 角色、裙摆 5 角色），自定义 VRM 不适用；未列出的角色（DeepSeek、豆包）保持原权重。详细本机测试数据、浏览器环境限制与云端复测步骤见根目录 `CLAUDE-SITFIX-REPORT.md`（历史记录；当前架构以本 README 与 `tests/claude_mesh_regression.mjs` 为准）。

所有套件均拦截并断言 `http/https/ws/wss` 外网请求为 0，并记录断言外部 `script/stylesheet` 资源请求为 0；所有坐姿与 IK 动画断言只针对小折和小克，合成 VRM 仅用于静态导入兼容与状态测试。所有动画与截图等待均按渲染帧计数/状态条件执行，适配可低至 1 FPS 的软件光栅化。

## 打包脚本与产物路径

- `node scripts/package-src.mjs`（或 `npm run pack:src`）：生成纯源码归档（ZIP，可选 `--targz`），无外层目录，严格排除 `node_modules`、`.git`、`dist`、`.analysis`、`assets-local`、任何模型/压缩模型文件、日志与隐私配置。
- `node scripts/package-release.mjs`（或 `npm run pack:release`）：生成最终用户发行 ZIP，默认输出 `dist/release/Foldline-Office-Offline.zip`（也可 `--out` 指定）。包含运行所需的全部文件（`office.html` 已内嵌小克）与 `source/` 可重建源码和许可说明，脚本打印大小与 SHA-256。

### 批处理可观察性与动作调试

办公室启动时会对静态家具执行 `batchFurniture`。该函数现在返回可序列化的批处理报告，办公室调试入口 `window.__officeWorker.getState().batchFurniture` 会暴露扫描网格数、跳过原因、分组数、实际合批实例数和未合批小组。报告不会改变点击对象、透明面、隐藏面、骨骼网格或显式 `userData.noBatch` 对象的保护规则。

可单独运行批处理单元测试：

```sh
npm run test:batch
```

办公室工位面板现在提供角色下拉选择和动作调试选择。角色下拉包含小克、小折、DeepSeek、GPT、Gemini、GLM、Grok、Qwen、Kimi、MiniMax 和豆包。非内置角色按需读取角色模型：优先从页面同源的 `AI-Avatars/VRM/` 读取（本机 dev 服务器、自托管或隧道预览且同源提供该目录时可用），失败时回退到 Ancient-office 的 raw GitHub 地址；离线单文件双击（`file://`）下非小克角色仍走 raw GitHub（需联网）。

Gemini 猫猫的独立演示页是 `gemini-demo.html`。页面使用真实 Gemini VRM，并配有桌面、显示器、键盘、鼠标和主机，支持空闲、思考、工作、搜索资料、等待、错误、完成、协作和休息状态。启动开发服务器后访问 `/gemini-demo.html` 即可体验。

办公室批量验收可以运行 `npm run test:office:batch`。试衣间批量验收可以运行 `npm run test:studio:batch`。两者都只读模型文件，软件渲染环境下的大模型解析可能较慢，未完成的批量运行会在 `validation/` 中明确记录。
