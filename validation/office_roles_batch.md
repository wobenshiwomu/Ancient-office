# Office role browser batch report

Status: **script added, full eight-role run pending**.

`tests/office_roles_batch.mjs` is the reproducible Playwright batch test. It
loads each non-Claude/non-豆包 VRM through the office worker import path and
checks `idle`, `sit`, `type`, `walk`, `wave`, `search`, `wait`, `error` and
`completed` with finite pose diagnostics, seat placement and IK error checks.

The office UI itself now exposes all 11 role choices and the same action
debugging selector. The available software-rendered Chromium instance became
GPU-bound during the full batch run before a complete report was produced, so
this file does not claim a full browser pass. Static rig checks and the direct
VRM action batch passed for all eight target roles. No VRM source file was
modified.

Run from `source/` with:

```bash
npm run test:office:batch
```
