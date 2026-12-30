# Studio VRM browser batch report

Status: **script added, full ten-model run pending**.

`tests/studio-vrm-batch.mjs` is the reproducible Playwright batch test. It starts Vite, imports all ten files from `AI-Avatars/VRM` through the real `#files` input, activates each roster slot, exercises `idle`, `sit`, `type`, `walk`, and `wave`, checks full and face framing, toggles spring simulation, and enables the cape/wind controls. It writes `validation/studio-vrm-batch.json` and this report on a completed run.

A local Chromium smoke run successfully reached the real Studio page and imported the bundled files. DeepSeek and Claude completed the action, framing, spring, and cape event checks. Parsing each large VRM took roughly two minutes in the available software-rendered Chromium, so the run was stopped before the remaining eight roles to keep this task responsive. No pass result is claimed for the remaining roles. The VRM source files were read-only inputs and were not modified.

Run from `source/` with:

```bash
npm run test:studio:batch
```
