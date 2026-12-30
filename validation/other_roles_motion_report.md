# Other role motion refinement

This pass covers the eight bundled role models outside Claude and 豆包. The
VRM assets remain byte-for-byte unchanged. Motion changes live in
`src/studio/avatars.ts` and affect only body pose, root height, timing and
action-specific arm movement. Face expressions and blink handling keep their
existing path.

| Model | Profile | Motion emphasis |
|---|---|---|
| `01_DeepSeek_V7.vrm` | `deepseek` | calmer breathing, measured typing, restrained error motion |
| `03_GPT_V2.vrm` | `gpt` | quicker typing and slightly brighter completion wave |
| `04_Gemini_V2.vrm` | `gemini` | wider screen scan and expressive completion wave |
| `05_GLM_V1.vrm` | `glm` | steady breathing and compact gestures |
| `06_Grok_V1.vrm` | `grok` | livelier typing, search scan and error reaction |
| `07_Qwen_V1.vrm` | `qwen` | focused seated lean and restrained waiting motion |
| `08_Kimi_V1.vrm` | `kimi` | balanced typing and screen scanning |
| `09_MiniMax_V2.vrm` | `minimax` | slower breathing and deliberate workstation actions |

The motion adapter supports `idle`, `sit`, `type`, `walk`, `wave`, `search`,
`wait`, `error` and `completed`, plus the longer aliases used by the behavior
director. A browser batch test loaded all eight local VRMs and ran every action
with finite head and hand transforms for each model.

## Static rig findings

All eight models are VRM 1.0 assets with complete required humanoid mappings.
Qwen has a high static risk because its rest-pose leg-length ratio is `0.865`
and its right knee is already bent. Gemini and Kimi have mild rest-pose knee
bends marked medium in the rig audit. No model was auto-rebound or exported.

## Verification

- `npx tsc --noEmit`
- 14 behavior, director, Gemini and navigation tests
- `node tests/other_roles_rig_audit.mjs`
- Browser batch load of all eight models across nine actions
- `npm run test:claude:mesh`
