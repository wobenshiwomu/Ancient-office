# ZIPZIP / ZipZipPipe AI 娘模型来源清单（VA-models 动作版，已校验）

- 仓库：https://github.com/yincongcyincong/VA-models （固定提交 `60f4d72a736375735257a0ef0a228d18000c116b`）
- 状态：十款 `.vrm` 全部下载完成；文件大小、GLB `glTF` 头与长度字段、SHA-256（对照脚本内置值与 `SHA256SUMS.txt`）全部核验通过。
- 版本：全部为 **VRM 1.0**（`VRMC_vrm.specVersion`），文件内 `meta.version` 均为 `AI Girls, VA body and face adaptation`；目录版本号分别为 V7 / V3 / V2 / V2 / V1 / V1 / V1 / V1 / V2 / V2。
- 许可证：**CC BY-NC-SA 4.0**（见 `LICENSE.md`，正文 https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode ）。须署名、非商业使用、衍生作品以相同许可共享并注明改动。
- 署名与来源（见 `ATTRIBUTION.md` 与各文件内嵌 `meta.authors`）：
  - 原角色设计：ZipZipPipe《大 AI 与小 AI 们》 https://www.bilibili.com/video/BV1tE9XBbErS/ （https://space.bilibili.com/4168597 ）；其中 DeepSeek 鲸鱼娘原始形象由上善无形创作、ZipZipPipe 二次设计。
  - 3D 模型：ApprenTice「AI 娘全家桶」 https://www.aplaybox.com/details/model/3uR3BbUTlkUW （https://space.bilibili.com/634972797 ），沿用 CC BY-NC-SA 4.0。
  - 动作版转制：VA 项目贡献者（转 VRM 1.0、调站姿朝向、加基础表情与五种口型；DeepSeek 沿用原骨骼，其余九款新增人形骨骼蒙皮）。
- 十款合计：**397,141,456 字节**（约 378.74 MiB < 1 GB）。

| 角色 | 文件名 | 字节数 | SHA-256 | 官方来源文件页 |
|---|---|---:|---|---|
| DeepSeek | `01_DeepSeek_V7.vrm` | 30,280,380 | `15ef743dd4120c862750b24fc438305d0ef49c7880e6ccd6b3d26e99593b072f` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/01_DeepSeek_V7/model.vrm |
| Claude | `02_Claude_V3.vrm` | 22,693,548 | `68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/02_Claude_V3/model.vrm |
| GPT (ChatGPT) | `03_GPT_V2.vrm` | 27,341,400 | `51982aea39d504f1b5d5430fc6e971d09661402d37e6af2f732bb3b642ccfc80` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/03_GPT_V2/model.vrm |
| Gemini | `04_Gemini_V2.vrm` | 59,798,384 | `c3ad47c001fb1e0b4dfcad4549ef85a8dabe010510e208922e2587264bf6fccf` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/04_Gemini_V2/model.vrm |
| GLM | `05_GLM_V1.vrm` | 26,422,944 | `a5d4460d7d714b4313bcc226ba473c22ed6ce2ba534aef9a83f810a00d69ccd6` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/05_GLM_V1/model.vrm |
| Grok | `06_Grok_V1.vrm` | 28,617,708 | `941aa8fb40f75bcdd9698d57fce6c08cb4cd60367bdb5d4966628355ed934428` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/06_Grok_V1/model.vrm |
| Qwen | `07_Qwen_V1.vrm` | 27,356,988 | `8f02cb6686bcf49b5fe47b035161fb03253db30e339879f4a6dc15c92aa1216d` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/07_Qwen_V1/model.vrm |
| Kimi | `08_Kimi_V1.vrm` | 62,572,004 | `08f17854688e0c8bab14d313316b2c478a40b792508aa42d053ff856a363a383` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/08_Kimi_V1/model.vrm |
| MiniMax | `09_MiniMax_V2.vrm` | 60,704,836 | `0bc82fbbe1d2004296b80099354139f4e6af24953ce1a5a7af6412ff3970621f` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/09_MiniMax_V2/model.vrm |
| 豆包 | `10_豆包_V2.vrm` | 51,353,264 | `af8d2b6361643bc991c997662362f47afcf43beb76a447227028451e8a52837c` | https://github.com/yincongcyincong/VA-models/blob/60f4d72a736375735257a0ef0a228d18000c116b/assets/models/ai-girls/10_%E8%B1%86%E5%8C%85_V2/model.vrm |
