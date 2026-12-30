# Other role VRM static rig audit

Read-only audit of eight requested roles excluding Claude and 豆包. Blender/source assets were not modified. Measurements use VRMC_vrm humanBones node transforms and glTF node world positions. Ratios outside 0.90–1.10 are flagged as static asymmetry. This does not test runtime animation deformation.

| Role | VRM | mapped/required | missing key bones | joints | arm L/R | leg L/R | risk |
|---|---:|---:|---|---:|---:|---:|---|
| 01_DeepSeek_V7 | 1.0 | 22/19 | none | 209 | 0.992 | 1.000 | LOW |
| 03_GPT_V2 | 1.0 | 22/19 | none | 22 | 1.000 | 1.000 | LOW |
| 04_Gemini_V2 | 1.0 | 22/19 | none | 22 | 1.000 | 1.003 | MEDIUM |
| 05_GLM_V1 | 1.0 | 22/19 | none | 22 | 1.000 | 1.000 | LOW |
| 06_Grok_V1 | 1.0 | 22/19 | none | 22 | 1.034 | 1.000 | LOW |
| 07_Qwen_V1 | 1.0 | 22/19 | none | 22 | 1.000 | 0.865 | HIGH |
| 08_Kimi_V1 | 1.0 | 22/19 | none | 22 | 1.000 | 0.992 | MEDIUM |
| 09_MiniMax_V2 | 1.0 | 22/19 | none | 22 | 1.000 | 1.000 | LOW |

## Per-role details

### 01_DeepSeek_V7
- SHA-256 `15ef743dd4120c862750b24fc438305d0ef49c7880e6ccd6b3d26e99593b072f`. File size 30280380 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 209. Arm lengths (m) `{"leftLowerArm": 0.11496514296725516, "leftLowerLeg": 0.23141267430104415, "leftUpperArm": 0.1462437402492348, "leftUpperLeg": 0.19556822756160117, "rightLowerArm": 0.11707903239867924, "rightLowerLeg": 0.23141266747527606, "rightUpperArm": 0.14624362556846313, "rightUpperLeg": 0.19556829532324138}`.
- Ratios `{"arm_lr_ratio": 0.9919726818536209, "forearm_lr_ratio": 0.9819447651034061, "leg_lr_ratio": 0.9999998572866768, "upperarm_lr_ratio": 1.0000007841762075}`. Rest joint angles degrees `{"leftElbow": 179.99998079483674, "leftKnee": 176.104877305552, "rightElbow": 179.99998477503493, "rightKnee": 176.1048705639243}`. >10% asymmetry flags `none`. >10° rest bend flags `none`.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

### 03_GPT_V2
- SHA-256 `51982aea39d504f1b5d5430fc6e971d09661402d37e6af2f732bb3b642ccfc80`. File size 27341400 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 22. Arm lengths (m) `{"leftLowerArm": 0.11213988654068058, "leftLowerLeg": 0.2557802763355934, "leftUpperArm": 0.12863760371388255, "leftUpperLeg": 0.2427110984438908, "rightLowerArm": 0.11213990736523471, "rightLowerLeg": 0.2557800613400715, "rightUpperArm": 0.12863757435190848, "rightUpperLeg": 0.24271140254817433}`.
- Ratios `{"arm_lr_ratio": 1.0000000354577177, "forearm_lr_ratio": 0.9999998142984543, "leg_lr_ratio": 0.9999998212431545, "upperarm_lr_ratio": 1.0000002282534806}`. Rest joint angles degrees `{"leftElbow": 179.99999355415034, "leftKnee": 179.53992910283293, "rightElbow": 179.9999868563218, "rightKnee": 179.53992921032432}`. >10% asymmetry flags `none`. >10° rest bend flags `none`.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

### 04_Gemini_V2
- SHA-256 `c3ad47c001fb1e0b4dfcad4549ef85a8dabe010510e208922e2587264bf6fccf`. File size 59798384 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 22. Arm lengths (m) `{"leftLowerArm": 0.12166532053705269, "leftLowerLeg": 0.2530908990435786, "leftUpperArm": 0.13364028322844013, "leftUpperLeg": 0.2494542152565356, "rightLowerArm": 0.12171885899451557, "rightLowerLeg": 0.2523581798511074, "rightUpperArm": 0.13367060829184327, "rightUpperLeg": 0.24850344139735978}`.
- Ratios `{"arm_lr_ratio": 0.9996716249822004, "forearm_lr_ratio": 0.9995601465713272, "leg_lr_ratio": 1.0033611939510372, "upperarm_lr_ratio": 0.9997731358913476}`. Rest joint angles degrees `{"leftElbow": 179.9999964798011, "leftKnee": 167.4570614316894, "rightElbow": 179.99999250816666, "rightKnee": 172.85997357395158}`. >10% asymmetry flags `none`. >10° rest bend flags `leftKnee`.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

### 05_GLM_V1
- SHA-256 `a5d4460d7d714b4313bcc226ba473c22ed6ce2ba534aef9a83f810a00d69ccd6`. File size 26422944 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 22. Arm lengths (m) `{"leftLowerArm": 0.10369663960959255, "leftLowerLeg": 0.2416307265175997, "leftUpperArm": 0.13138468044605314, "leftUpperLeg": 0.2772191358223446, "rightLowerArm": 0.10369662104475998, "rightLowerLeg": 0.2416307722047579, "rightUpperArm": 0.1313847167816563, "rightUpperLeg": 0.2772193268315477}`.
- Ratios `{"arm_lr_ratio": 0.9999999244058642, "forearm_lr_ratio": 1.0000001790302557, "leg_lr_ratio": 0.9999995438058856, "upperarm_lr_ratio": 0.9999997234411729}`. Rest joint angles degrees `{"leftElbow": 179.9999973001307, "leftKnee": 179.5561971629128, "rightElbow": 179.9999979086902, "rightKnee": 179.55619735015298}`. >10% asymmetry flags `none`. >10° rest bend flags `none`.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

### 06_Grok_V1
- SHA-256 `941aa8fb40f75bcdd9698d57fce6c08cb4cd60367bdb5d4966628355ed934428`. File size 28617708 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 22. Arm lengths (m) `{"leftLowerArm": 0.1351732955702, "leftLowerLeg": 0.24133681899173162, "leftUpperArm": 0.12458079104143786, "leftUpperLeg": 0.257103762803657, "rightLowerArm": 0.12939790492780118, "rightLowerLeg": 0.24133871300596432, "rightUpperArm": 0.12173993706396416, "rightUpperLeg": 0.2571010905423263}`.
- Ratios `{"arm_lr_ratio": 1.034308826386089, "forearm_lr_ratio": 1.0446327986965573, "leg_lr_ratio": 1.0000015613662723, "upperarm_lr_ratio": 1.0233354316257044}`. Rest joint angles degrees `{"leftElbow": 179.9999950954438, "leftKnee": 177.73173964121247, "rightElbow": 179.99999548225452, "rightKnee": 177.74643837401268}`. >10% asymmetry flags `none`. >10° rest bend flags `none`.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

### 07_Qwen_V1
- SHA-256 `8f02cb6686bcf49b5fe47b035161fb03253db30e339879f4a6dc15c92aa1216d`. File size 27356988 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 22. Arm lengths (m) `{"leftLowerArm": 0.10523105911503665, "leftLowerLeg": 0.23223234396805859, "leftUpperArm": 0.11328374329328045, "leftUpperLeg": 0.27114482568989945, "rightLowerArm": 0.10523095242148853, "rightLowerLeg": 0.2465073827471923, "rightUpperArm": 0.11328373270457842, "rightUpperLeg": 0.33536247695145743}`.
- Ratios `{"arm_lr_ratio": 1.0000005367247977, "forearm_lr_ratio": 1.0000010138989115, "leg_lr_ratio": 0.8651026707564076, "upperarm_lr_ratio": 1.0000000934706315}`. Rest joint angles degrees `{"leftElbow": 179.9999946681853, "leftKnee": 174.18357349488963, "rightElbow": 180.0, "rightKnee": 123.85349193271149}`. >10% asymmetry flags `leg_lr_ratio`. >10° rest bend flags `rightKnee`.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

### 08_Kimi_V1
- SHA-256 `08f17854688e0c8bab14d313316b2c478a40b792508aa42d053ff856a363a383`. File size 62572004 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 22. Arm lengths (m) `{"leftLowerArm": 0.10090360949659469, "leftLowerLeg": 0.25258755556668233, "leftUpperArm": 0.12009211819066143, "leftUpperLeg": 0.23930305708159488, "rightLowerArm": 0.10090369215287773, "rightLowerLeg": 0.2566778758105204, "rightUpperArm": 0.12009211724045588, "rightUpperLeg": 0.23942167979066814}`.
- Ratios `{"arm_lr_ratio": 0.9999996302822315, "forearm_lr_ratio": 0.9999991808398555, "leg_lr_ratio": 0.9915159308139053, "upperarm_lr_ratio": 1.0000000079123057}`. Rest joint angles degrees `{"leftElbow": 179.99999241149385, "leftKnee": 172.1342696579622, "rightElbow": 179.9999865276791, "rightKnee": 168.61997211841685}`. >10% asymmetry flags `none`. >10° rest bend flags `rightKnee`.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

### 09_MiniMax_V2
- SHA-256 `0bc82fbbe1d2004296b80099354139f4e6af24953ce1a5a7af6412ff3970621f`. File size 60704836 bytes. VRMC_vrm present `True`, specVersion `1.0`.
- Humanoid mappings 22/19. Missing required bones: none.
- Joint count 22. Arm lengths (m) `{"leftLowerArm": 0.1270, "leftUpperArm": 0.0741, "rightLowerArm": 0.1270, "rightUpperArm": 0.0741}`. Left/right leg ratios are within the static threshold.
- Action risk is static compatibility only. It does not prove or reject dynamic sleeve, hair, or cloth deformation.

## Interpretation

All eight files expose VRMC_vrm humanoid mappings and 22-joint-style armatures in this static audit unless a row reports otherwise. Missing mapping or >10% left/right limb asymmetry raises high compatibility risk for generic T/A and keyboard poses. Mild rest-joint bends above 10 degrees are marked medium risk because they may be intentional A-pose or knee posture. No model was edited, exported, or weight-modified.
