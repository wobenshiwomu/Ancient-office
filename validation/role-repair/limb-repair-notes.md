# Limb repair (role VRMs) — delivery notes

Date: 2026-12-31 (Asia/Shanghai). Workspace: `/data/data/com.termux/files/home/work-limb-fix/`.
Original VRMs in `Ancient-office/` / `AI-Avatars/` were never modified; all repairs are runtime-only
`skinIndex`/`skinWeight` writes.

## Files delivered

- `src/role-limb-repair.ts` — exports `repairRoleLimb(roleId, avatarOrRoot, options?) -> RoleLimbRepairReport`
  (also default export). Accepts the `openVRM` wrapper (`{root, ...}`), a VRM 1.0 object (`{scene, humanoid, meta}`),
  or a raw three `Object3D` root (name-based raw-bone fallback, never the `Normalized_*` nodes). No non-erasable TS
  syntax; passes `node node_modules/typescript/bin/tsc --noEmit` and `npm run build` under Node 24 native TS execution.
- `tests/role-limb-repair.test.mjs` — acceptance tests on the real role VRMs (finds them in `AI-Avatars/VRM/`,
  falls back to `assets-local/`).
- `scripts/limb-fix-evidence.mjs` — regenerates evidence JSON/before-after maps from the real VRMs.
- `scripts/render-limb-evidence.py` — renders the evidence PNGs (PIL).
- Evidence in `/data/data/com.termux/files/home/ancient-office-evidence/limb-fix/`:
  - `limb-fix-metrics.json` (reports, independent checks, qwen leg metrics, skip roles, raw-root fallback)
  - `render-cuff-stray.json` (raw point/weight dump for the stray-weight map)
  - `cuff-hips-stray-before-after.png` (cuff-band vertices, colored by Hips weight, before vs after)
  - `arm-edge-stretch-before-after.png` (arm-region edges >2.5x bind length, before vs after, 4 poses)

## Test command + result

```
cd /data/data/com.termux/files/home/work-limb-fix
node --test tests/role-limb-repair.test.mjs
```

Result: **12 tests / 12 pass / 0 fail** (~106 s; 7 in-scope role tests + gemini/grok residual test +
2 healthy-role skip tests + raw-root fallback + unknown/invalid input). Also verified:
`node node_modules/typescript/bin/tsc --noEmit` → clean. `npm run build` reaches Vite only after the tsc step passes, then fails on `[UNRESOLVED_ENTRY] Cannot resolve entry module index.html` because this isolated workspace does not contain the Vite HTML entries (`index.html`/`studio.html`); that is a workspace-copy limitation, unrelated to this module, which is not imported by any app entry yet.

Each in-scope test asserts: cuff stray metrics improve, `POSITION` bytes are identical, bind-pose mesh delta
< 1e-4 m, normalised top-4 weight rows, no new >2.5x stretched edges in posed type/sit/desk/arm-raise within the
bound, modified vertices stay inside the arm/cuff envelope (`<= 0.22 m` bind distance; no below-hips/skirt and no
head/hair-weighted vertex changed), second call is a byte-level no-op, and Qwen's leg residual is reported honestly.
Skip roles (`doubao`, `deepseek`) are asserted byte-identical for both weights and POSITION, including via raw root.

## What is applied: cuff repair (all 7 in-scope roles)

Cuff-band vertices (forearm/hand tube, arm-chain gated) lose stray `Hips` and `Spine/Spine1/Spine2` weight;
the removed weight is redistributed onto the vertex's own arm chain (`LowerArm`/`UpperArm`/`Hand`) in its original
proportions. Candidate field = radial/tangential smooth field around the forearm axis, arm-membership gated,
diffused 10 iterations on mesh topology, then masked by a widened geometric envelope so connected skirt/cloth/hair
cannot be touched. Only `skinIndex`/`skinWeight` are written, normalised to top-4 (sum = 1).

Key metrics (real role VRMs; bind pose; `before -> after`):

| role | modified verts | max cuff Hips (worst side) | avg core Hips (L/R mean) | cuff-band stray>0.12 (L+R) | avg band Hips (L/R mean) | max new >2.5x edges (any pose) | bind delta (m) | 2nd call changes |
|---|---|---|---|---|---|---|---|---|
| gpt | 357 | 0.153 -> 0.087 | 0.0061 -> 0.0010 | 25 -> 10 | 0.0058 -> 0.0018 | 1 | 5.1e-8 | 0 |
| gemini | 4370 | 0.271 -> 0.091 | 0.0177 -> 0.0022 | 700 -> 85 | 0.0179 -> 0.0035 | 1 | 5.5e-8 | 0 |
| glm | 1470 | 0.215 -> 0.080 | 0.0213 -> 0.0044 | 243 -> 74 | 0.0131 -> 0.0032 | 2 | 5.1e-8 | 0 |
| grok | 877 | 0.373 -> 0.231 | 0.0256 -> 0.0075 | 390 -> 260 | 0.0163 -> 0.0057 | 3 | 4.5e-8 | 0 |
| qwen | 339 | 0.126 -> 0.079 | 0.0089 -> 0.0040 | 73 -> 54 | 0.0026 -> 0.0014 | 0 | 4.6e-8 | 0 |
| kimi | 762 | 0.165 -> 0.065 | 0.0094 -> 0.0035 | 107 -> 82 | 0.0048 -> 0.0022 | 0 | 5.2e-8 | 0 |
| minimax | 2688 | 0.177 -> 0.066 | 0.0145 -> 0.0018 | 414 -> 109 | 0.0154 -> 0.0026 | 1 | 5.2e-8 | 0 |

Edge context (arm-region edges within 14 cm of arm bones, `lc > 2.5*lb` & `lc > 4 cm`): baseline already has many
stretched edges in poses (e.g. glm type 98, desk 103; gpt type 46, desk 44; grok type 15, desk 8). Cuff cleanup
reduces the total in every role/pose (e.g. glm 98->45, 103->64; gpt 46->4, 44->22; grok 15->10, 8->4); only a few
new boundary edges appear (max 3, grok type; desk max 2), all short (bound ~4-6 cm), well under the lead's
`>10 new` disable bound. `grok` and `qwen` retain the largest `cuff-band stray>0.12` residuals (260 / 54): those
vertices sit at the 10 cm band edge/isolated shell pieces outside the smoothed repair envelope; core/cuff strays
are still strongly reduced (grok core avg 0.0256->0.0075, max 0.373->0.231; qwen core avg 0.0089->0.0040).

Locality / safety: for every role, all modified vertices are within 0.186 m (bind) of the arm bones (max 0.22 test
bound), 0 have Head weight > 0.3, 0 lie below the hips line (`y < hips.y - 0.02`); no POSITION/NORMAL/UV/morph/
boneInverses/bind-matrix writes; all bone rest positions are identical before/after.

## What is NOT applied: upper-arm repair (`upperArmApplied: false`)

Verified problem: gemini/grok upper-arm band carries Spine/Neck weight (band avg `UA 0.54/Spine+Neck 0.32-0.39`).
Investigation showed the band mixes two things:
1. arm-claimed sleeve vertices with stray Spine/Neck (gemini arm-claimed avg SpN 0.104/0.116, 214/252 vertices >0.12;
   grok 0.139/0.146, 89/89), and
2. **long purple hair cards** overlapping the arm in T-pose, weighted 100% to Spine2/Neck/Spine1/Spine
   (`hairLikeAvgSpineNeck = 1.000`; colors ~[179,138,236], prior audit's `frontPurpleHair*` picks agree).
   The band average (~0.34/0.38) is driven by these hair vertices.

Weight-only transfers of Spine/Neck -> UpperArm were prototyped and rejected because they create new >2.5x
stretched edges at the sleeve boundary:
- plain band cleanup (`proto4`): gemini type-pose `ab` 2 -> 72, max ratio 2.7 -> 27.9; hair cards converted to arms.
- arm-claim gated (`proto5/6/7/8`): with cluster-smoothed gating, new >2.5x arm-region edges still 42 (gemini) /
  57 (grok) for proto6; per-vertex own-weight gating made it worse (236 new, gemini); topology-diffused seeds
  (proto7) bled into neighbours (115 new). Cause: adjacent sleeve vertices alternate between shoulder-bearing and
  non-shoulder weight rows, so any arm-claim gate is discontinuous at the 1-2 cm scale; hair cards must stay
  untouched (out of scope), so they cannot be absorbed into the arm field.

Per lead's convergence rule (`new >2.5x edges > 10` => do not force upper-arm repair), the upper-arm transfer is
**not applied**. The report records measured residuals (`upperArm.before/after` identical):
gemini arm-claimed SpN 0.104/0.116 (L/R) with 214/252 stray vertices >0.12; grok 0.139/0.146 with 89/89;
hair-like SpN stays 1.000. `upperArmReason` states the disable reason. Cuff weights and upper-arm/arm-band weights
are disjoint in the tests: no vertex >0.22 m from the forearm was changed for gemini/grok.

## What is NOT applied: Qwen right leg (`qwenLegFixed: false`)

Measured (raw world, post-openVRM root scale): left thigh 0.4779 m vs right 0.5911 m; hip Z offset -0.2640 m;
knee Z offset +0.1413 m; ankle Z offset ~0.0001 m; shin 0.4093 vs 0.4345 m. Desk-pose asymmetry prior attempt:
knee Z diff -0.1498 m, ankle Z diff -0.144 m.

Attempted clean bone-level fix (mirror right `UpperLeg/LowerLeg/Foot` rest pivots across the shoulder/hip symmetry
plane) **without** touching bind data: bind-pose mesh shifted by **0.264 m** (max world vertex delta) because the
right-leg skin matrices no longer equal identity at rest — far above the 1e-4 m requirement. Moving the raw pivots
also leaves `human.update()`/`syncBones()` idempotent, but the bind mesh is broken.

Preserving the static bind-pose mesh requires either rewriting raw `skeleton.boneInverses`/bind matrices (the prior
`pivot-test2.mjs`/`test-qwen-deskpose.mjs` approach: bind delta ~5e-8 and symmetric desk pose, but it edits
boneInverses and also monkey-patches `update`/`syncBones`, i.e. does not survive direct `humanoid.update()`),
or moving POSITION data — both explicitly forbidden. The normalized humanoid rig copies rotations only (plus hips
position), so normalized-rig edits cannot move the raw leg pivots. Therefore the leg fix is skipped and reported
honestly: `qwenLegFixed: false`, `qwenLeg.symmetric: false`, with the measurements above; tests assert leg bone
positions are identical before/after the repair. `qwenLegReason` explains the constraint.

## Skip roles

- `doubao` (豆包) and `deepseek`: verified healthy, skipped untouched (`skipped: true`, `ok: true`, zero width
  changes; tested byte-identical weights + POSITION, wrapper and raw-root paths).
- Unknown roles / missing avatar: skipped or `ok: false` without throwing; no writes.

## Limitations / notes

- Cuff results are bind-pose-derived; in extreme poses a cuff vertex at the 10 cm band edge may remain partially
  hips-weighted (see grok/qwen `bandStray` residuals). No geometry/position compensation is done.
- New >2.5x edges at the cuff boundary are bounded (<=3) but not strictly zero on glm/grok/gemini/minimax; the
  total stretched-edge count decreases in every pose. Lead bound for rejecting a weight repair was 10.
- Upper-arm stray Spine/Neck in gemini/grok remains (see residuals above); a clean fix likely needs
  hair-vs-sleeve segmentation (e.g. texture/UV evidence) rather than a weight-only transfer.
- Qwen right-leg asymmetry remains; needs either an allowed rebind step (boneInverses) or a model-level fix.
- Idempotency is guaranteed by a per-root/per-role `WeakMap` guard plus naturally-zero second-pass removals;
  loading a fresh avatar applies the repair once. The guard means a second call returns `modifiedVertices: 0` and
  reports current metrics rather than re-running the diffused cleanup.
- Evidence PNGs are software-projected bind-pose point maps (no WebGL in Node); they show weights, not shaded
  renders.
- Prototypes/experiments remain in `.tmp-limb/` (`proto4..proto8`, `eval-v4..v8`, `diag-*`, `probe-*`) for audit.
