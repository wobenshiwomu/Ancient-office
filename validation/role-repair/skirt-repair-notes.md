# Role-skirt / lower-body tear repair — final notes

Workspace: `/data/data/com.termux/files/home/work-skirt-fix/` (this task only; the
original `~/Ancient-office/` checkout and all source VRMs were never edited —
`sha256sum -c .tmp-skirt/original-sha256.txt` reports OK for all 10 VRMs).

## Delivered

| File | Purpose |
| --- | --- |
| `src/role-skirt-repair.ts` | `repairRoleSkirt(roleId, avatarOrRoot) -> RoleSkirtRepairReport`. Pure `skinIndex`/`skinWeight` writes on the main skinned mesh; supports an `openVRM` avatar (`.root`/`.scene`), a raw three-vrm object (`.scene`), or a raw `Object3D`; out-of-scope roles return a no-op report and never throw. |
| `tests/role-skirt-repair.test.mjs` | Acceptance suite on the real role VRMs (`node --test`). Independent skinning evaluator (does not reuse module internals). Also writes evidence. |
| `NOTES.md` | This file. |
| `/data/data/com.termux/files/home/ancient-office-evidence/skirt-fix/skirt-repair-metrics.json` | Full before/after metrics, scope guarantees, idempotency, per-role evidence. |
| `/data/data/com.termux/files/home/ancient-office-evidence/skirt-fix/skirt-repair-chart.svg` | Before/after chart for >2.5x skirt-scope edges + desk/sit numbers. |

Scratch diagnostics/prototypes remain in `.tmp-skirt/` (not deliverables):
reused `proto1` (bind frame), `proto4` (twin adjacency), `proto5/6/7/8`
(candidate fields), `leg_flood/comps/geom_analyze` (root-cause data), plus new
`tune.mjs`, `diag6..10.mjs`, `compstat.mjs`, `analyze2.mjs` used to pick the final
field and to verify residuals.

## Exact test command + result

```
cd /data/data/com.termux/files/home/work-skirt-fix
node --test tests/role-skirt-repair.test.mjs
```

Result: **7 tests, 7 pass, 0 fail** (~51 s; `tests 7 / pass 7 / fail 0`).
Tests: skip-roles no-op (1), five in-scope roles (5), evidence write (1).
`node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` exits 0 for
the whole workspace, and the module uses erasable-only TS syntax (Node 24
native `.ts` import).

## Root cause (re-verified, not assumed)

Audited with the independent evaluator (min bind edge 8 mm, ratio > 2.5x):

* The baseline "skirt" counts in the brief are **all-edge** counts for the
  current `type`/`sit` pose (kimi 4,305, minimax 1,622, gpt 1,577, glm 296,
  gemini 1,232); the lower-body skirt-scope predicate (both endpoints
  lower-body >= 0.5, arm < 0.2) gives kimi 4,301, minimax 1,598, gpt 1,536,
  glm 162, gemini 1,231.
* The tears are **not only cloth**. Texture sampling at torn edges
  (`diag8.mjs`): minimax 87% skin-textured, gemini 34%, kimi/gpt/glm <= 4%.
  Minimax/gemini tear at the **knee and mid-thigh**: `Hips` weight leaks down
  the thigh (e.g. minimax knee vertices `Hips 0.38 + UpLeg 0.48 + LowerLeg 0.14`;
  gemini mid-thigh `Hips 0.5 + UpLeg 0.49`), so the thigh skin shears in half
  when the leg lifts. Kimi/gpt/glm tears are long skirt cloth with hard
  `Hips` vs `LowerLeg` boundaries at shin/hem level and around the hip.
* Long skirt panels are separate connected components from legs. The working
  fix therefore rebuilds the **whole lower body below the hips** (cloth + leg
  surface) with one smooth anatomical field; arms/cuffs/spine/neck/feet are not
  touched.

## What the repair does

1. **Domain** (lower-body only): vertices with `y` between `ankle-0.18` and
   `hips+0.012`, lower-body weight sum >= 0.65, arm < 0.08, neck < 0.03,
   spine < 0.34, and <= 3 non-lower influences. Everything else is skipped
   byte-for-byte.
2. **Topology**: short-edge graph over the domain (index edges <= 4.5 cm plus
   1.5 mm welded UV/material seams), connected components, fragments < 4
   vertices dropped, 4 rounds of short-edge target smoothing.
3. **Component classification**: leg-hugging pieces (mean distance to leg bone
   axis < 6.5 cm, or Hips-poor + near legs, or containing foot weights, or
   sitting below the knee) follow the leg chain fully; far, Hips-dominated
   skirt panels stay draped from the pelvis with 38% leg follow.
4. **Field**: `Hips -> UpLeg` over the hip joint (where both transforms agree),
   `UpLeg -> LowerLeg` over the knee, smooth left/right blend at the mid-line,
   all multiplied by the vertex's original lower-body mass.
5. **Preserved channels**: foot, arm, spine, neck and auxiliary bone weights
   are copied verbatim; only the lower-body mass is redistributed over
   `{Hips, UpLeg, LowerLeg}`. Rows stay normalised (sum 1, <= 4 influences).
6. **Deterministic/idempotent**: target depends only on bind geometry + the
   preserved channels; the component classification is a fixed point on these
   models. A second call (same or different pose) rewrites **0 rows**.
7. **Report** (plain JSON): `ok`, `roleId`, `skipped`, `reason`, `threshold`,
   `minEdgeLength`, `modifiedVertices`, `supportingVertices`,
   `unchangedVertices`, `repairedComponents`, `before/after` for `skirt` and
   `all` (`edgesOverThreshold`, `maxStretch`, `edgesEvaluated`),
   `skirtReduction`, `allReduction`, `poseSource`. Skip roles return
   `{ok:true, skipped:true, reason:'out-of-scope-role', modifiedVertices:0}`
   with zero metrics and no exception.

## Results (type pose, measured independently)

Lower-body skirt-scope, edges >2.5x (min bind 8 mm):

| role | before | after | reduction | max before -> after | desk/sit before -> after | desk reduction |
| --- | ---: | ---: | ---: | --- | --- | ---: |
| kimi | 4,301 | 38 | **99.1%** | 14.76x -> 4.92x | 4,419 -> 48 | 98.9% |
| minimax | 1,598 | 201 | **87.4%** | 10.67x -> 14.96x | 1,635 -> 190 | 88.4% |
| gpt | 1,536 | 35 | **97.7%** | 13.65x -> 8.35x | 1,570 -> 43 | 97.3% |
| glm | 162 | 10 | **93.8%** | 13.12x -> 3.28x | 181 -> 31 | 82.9% |
| gemini | 1,231 | 116 | **90.6%** | 7.47x -> 15.74x | 1,224 -> 173 | 85.9% |

All-edge counts (includes out-of-scope arms): kimi 4,305 -> 42; minimax
1,622 -> 227; gpt 1,577 -> 76; glm 296 -> 144 (51.4%: 134 remaining are
pure-arm edges — out of scope, untouched); gemini 1,232 -> 117.

Acceptance checks in the test:
* kimi reduction >= 85% (actual 99.1%) and baseline anchored at 4,301;
  others >= 60% (actual 87.4-97.7%). Counts come from an independent
  evaluator and are cross-checked against `report.before/after`.
* `POSITION`, `NORMAL`, `UV` bytes identical before/after; second call also
  leaves `skinIndex`/`skinWeight`/`POSITION` bytes identical.
* Arm/cuff/upper-body: every vertex with arm >= 0.08, spine >= 0.34,
  neck >= 0.03, outside the height band, lower sum < 0.65 or > 3 non-lower
  influences is **byte-identical**; all pure-arm edges (both endpoints
  arm >= 0.2; 8k-25k per role) keep identical stretch (0 changed). No new
  >2.5x edge outside the lower-body skirt scope (0).
* Skip roles: all 7 names are no-ops; real DeepSeek VRM weights/POSITION
  byte-identical after calling `repairRoleSkirt('deepseek', av)`.
* Idempotency: second call `modifiedVertices === 0`, `reason ===
  'already-repaired'`, independent metrics unchanged; also 0 changes when
  re-invoked at the desk/sit pose.
* Desk/sit pose improvement uses the saved original weights vs repaired
  weights; all roles drop by 82.9-98.9% (test requires > 50%).

## Honest limitations / follow-ups

1. **minimax and gemini max stretch rises** (10.67x -> 14.96x, 7.47x -> 15.74x)
   even though the >2.5x count drops 87%/91%. The residual is concentrated at
   hip-level vertices next to the hands (x ~ +/-0.20, y ~ -0.05, originals
   `Hips 0.90 + ForeArm 0.10`): those vertices belong to the giant "near"
   component and receive UpLeg follow while their hand-adjacent neighbours
   (arm >= 0.08) are correctly excluded from the domain and keep Hips. They are
   lower-body (`Hips`-dominant) vertices, so they sit inside the skirt scope,
   not in cuff/upper-arm rows — 203 new in-scope edges on minimax, 116 on
   gemini (most 2.5-8x, a few up to 15x); 2 minimax edges touch an arm-heavy
   vertex. Follow-up: exclude hand islands / delay the hip ramp for far-lateral
   geometry; both variants I tried traded fewer new edges for more new tears
   elsewhere (minimax 3,100 vs 201), so I kept the current field.
2. **minimax's baseline tears are mostly leg skin** (knee/thigh `Hips` leakage),
   not skirt cloth. Fixing them necessarily rewrites thigh/knee leg-follow
   weights in the lower-body domain. If the limb agent owns thighs/knees, those
   rows overlap — the repair is deterministic and can be re-applied after any
   other weight pass (it reads the current rows). Arms/cuffs/upper body do not
   overlap.
3. **Visual drape**: far skirt panels use 38% leg follow (plus Hips) rather
   than the prior attempt's per-height front/back alpha field; long skirts
   follow the legs moderately and stay Hips-anchored at the hip. I did not
   render/screenshot frames (no browser in this subtask); verification is
   metric-based. If a visual pass wants more drape, `FAR_FOLLOW` is the single
   knob (lower = more Hips drape, higher = more leg follow).
4. **Raw root fallback** is supported (traverses the given root, writes the
   main skinned mesh, reports metrics at the root's current pose). Without an
   avatar object there is no `av.update`; metrics reflect whatever pose the
   caller has applied (bind pose => 0 stretch before/after).
5. Only the largest skinned mesh per model is repaired (all five role VRMs put
   body+skirt on that mesh). Other skinned meshes (if a future model splits
   cloth out) are untouched.
6. Metrics use the same audit convention as the lead's numbers (world-space
   bind edge length from `matrixWorld` max scale, min 8 mm, threshold 2.5x,
   current pose). The desk/sit baseline is measured before repair on the same
   loaded avatar, so it is not affected by the earlier type-pose repair.
