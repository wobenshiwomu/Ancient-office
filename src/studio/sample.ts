import * as T from 'three';

const TAU = Math.PI * 2;
const vec = (x: number, y: number, z: number) => new T.Vector3(x, y, z);

export function createSample() {
  const root = new T.Group();
  root.name = '小折 · Studio teammate';
  const mat = (color: number, roughness = 0.73, metalness = 0) => new T.MeshStandardMaterial({ color, roughness, metalness });
  const skin = mat(0xffc5ac);
  const skinSoft = mat(0xf1a798);
  const hair = mat(0x273e3b, 0.52);
  const hairLight = mat(0x355851, 0.52);
  const hairShade = mat(0x20332f, 0.64);
  const hairAccent = mat(0x487067, 0.48);
  const coat = mat(0x71bba3);
  const binding = mat(0x3d806d);
  const seam = mat(0x8acbb1);
  const dark = mat(0x264f46);
  const skirtMat = mat(0x386359);
  const skirtLight = mat(0x427166);
  const ivory = mat(0xfff1d3);
  const sockShadow = mat(0xe3e4cd);
  const outsole = mat(0x203b35);
  const amber = mat(0xf7ac52, 0.43, 0.1);
  const gold = mat(0xffda84, 0.38, 0.32);
  const pupil = new T.MeshBasicMaterial({ color: 0x142b2c });
  const line = new T.MeshBasicMaterial({ color: 0x3d292d });
  const iris = new T.MeshBasicMaterial({ color: 0x426c63 });
  const irisGlow = new T.MeshBasicMaterial({ color: 0x76ad9c });
  const eyeWhite = new T.MeshBasicMaterial({ color: 0xfff6e9 });
  const shine = new T.MeshBasicMaterial({ color: 0xffffff });
  const lip = new T.MeshBasicMaterial({ color: 0x9e554e });
  const lipLight = new T.MeshBasicMaterial({ color: 0xf3988d });
  const sphere = new T.SphereGeometry(1, 28, 18);
  const smallSphere = new T.SphereGeometry(1, 16, 12);

  function group(parent: T.Object3D, x = 0, y = 0, z = 0) {
    const node = new T.Group();
    node.position.set(x, y, z);
    parent.add(node);
    return node;
  }
  function mesh(parent: T.Object3D, geo: T.BufferGeometry, material: T.Material, x = 0, y = 0, z = 0, shadow = true) {
    const node = new T.Mesh(geo, material);
    node.position.set(x, y, z);
    node.castShadow = shadow;
    parent.add(node);
    return node;
  }
  function egg(parent: T.Object3D, material: T.Material, x: number, y: number, z: number, rx: number, ry: number, rz: number, shadow = true) {
    const node = mesh(parent, shadow && Math.max(rx, ry, rz) >= 0.035 ? sphere : smallSphere, material, x, y, z, shadow);
    node.scale.set(rx, ry, rz);
    return node;
  }
  function profile(parent: T.Object3D, material: T.Material, points: number[][], depth: number, x = 0, y = 0, z = 0) {
    const node = mesh(parent, new T.LatheGeometry(points.map(([r, height]) => new T.Vector2(r, height))), material, x, y, z);
    node.scale.z = depth;
    return node;
  }
  function path(parent: T.Object3D, material: T.Material, points: number[][], width: number, shadow = false) {
    const spline = new T.CatmullRomCurve3(points.map(([x, y, z]) => vec(x, y, z)));
    return mesh(parent, new T.TubeGeometry(spline, 18, width, 7, false), material, 0, 0, 0, shadow);
  }
  function profilePanel(parent: T.Object3D, material: T.Material, points: number[][], x = 0, y = 0, z = 0) {
    const shape = new T.Shape();
    points.forEach(([px, py], i) => i === 0 ? shape.moveTo(px, py) : shape.lineTo(px, py));
    shape.closePath();
    return mesh(parent, new T.ShapeGeometry(shape), material, x, y, z, false);
  }
  function trimBox(parent: T.Object3D, material: T.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
    const node = mesh(parent, new T.BoxGeometry(w, h, d), material, x, y, z);
    return node;
  }
  function lock(parent: T.Object3D, material: T.Material, points: number[][]) {
    const spine = new T.CatmullRomCurve3(points.map(([x, y, z]) => vec(x, y, z)));
    const vertices: number[] = [];
    const indices: number[] = [];
    const rings = 18;
    const around = 12;
    for (let i = 0; i <= rings; i++) {
      const t = i / rings;
      const p = spine.getPoint(t);
      const down = spine.getTangent(t);
      const side = vec(down.y, -down.x, 0).normalize();
      const normal = new T.Vector3().crossVectors(side, down).normalize();
      const band = T.MathUtils.lerp(points[0][3], points[1][3], Math.min(1, t * 2.5));
      const width = T.MathUtils.lerp(band, points[points.length - 1][3], Math.pow(t, 2.65));
      for (let j = 0; j <= around; j++) {
        const a = j * TAU / around;
        const v = p.clone().addScaledVector(side, Math.cos(a) * width).addScaledVector(normal, Math.sin(a) * width * 0.46);
        vertices.push(v.x, v.y, v.z);
        if (i && j) {
          const k = i * (around + 1) + j;
          indices.push(k, k - around - 2, k - 1, k, k - around - 1, k - around - 2);
        }
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return mesh(parent, geo, material);
  }

  const hips = group(root, 0, 0.838);
  const top = group(hips);
  profile(top, coat, [[0, 0.049], [0.115, 0.049], [0.116, 0.068], [0.113, 0.115], [0.14, 0.217], [0.152, 0.267], [0.133, 0.299], [0.081, 0.334], [0, 0.335]], 0.65);
  profile(top, binding, [[0.114, 0.049], [0.117, 0.052], [0.117, 0.066], [0.115, 0.07]], 0.667);
  egg(top, skin, 0, 0.333, 0, 0.046, 0.091, 0.043);
  profile(top, ivory, [[0.077, 0.31], [0.069, 0.328], [0.049, 0.349], [0.047, 0.358], [0.040, 0.359]], 0.93);

  const front = group(top, 0, 0.052, 0.08);
  profilePanel(front, ivory, [[-0.015, 0], [0.018, 0], [0.031, 0.229], [0.042, 0.26], [-0.039, 0.266], [-0.026, 0.218]], 0, 0, 0.014);
  for (const sign of [-1, 1]) {
    profilePanel(front, dark, [[sign * 0.023, 0.18], [sign * 0.065, 0.231], [sign * 0.056, 0.257], [sign * 0.044, 0.266], [sign * 0.017, 0.208]], 0, 0, 0.02);
    path(front, seam, [[sign * 0.026, 0.025, 0], [sign * 0.044, 0.04, 0.006], [sign * 0.059, 0.053, 0.008]], 0.0025);
    path(top, seam, [[sign * 0.087, 0.07, -0.052], [sign * 0.086, 0.16, -0.061], [sign * 0.105, 0.269, -0.061]], 0.002);
  }
  path(front, binding, [[0, 0, 0.016], [0, 0.087, 0.019], [0, 0.175, 0.031]], 0.002);
  egg(front, amber, 0, 0.175, 0.035, 0.005, 0.01, 0.003, false);
  trimBox(top, dark, 0, 0.234, -0.091, 0.051, 0.023, 0.005);
  trimBox(top, amber, 0, 0.234, -0.095, 0.018, 0.004, 0.003);

  const patch = group(top, -0.095, 0.196, 0.079);
  patch.rotation.y = -0.43;
  trimBox(patch, dark, 0, 0, 0, 0.038, 0.028, 0.004);
  trimBox(patch, ivory, 0.001, 0, 0.003, 0.032, 0.022, 0.002);
  egg(patch, amber, -0.009, 0, 0.005, 0.0055, 0.0055, 0.0015, false);
  trimBox(patch, binding, 0.005, 0.003, 0.005, 0.012, 0.003, 0.002);
  trimBox(patch, binding, 0.004, -0.004, 0.005, 0.009, 0.002, 0.002);

  const skirt = group(hips);
  const skirtGeo = new T.BufferGeometry();
  const skirtVertices: number[] = [];
  const skirtIndices: [number[], number[]] = [[], []];
  const skirtRings = [[0.16, -0.181], [0.154, -0.171], [0.128, -0.053], [0.106, 0.045]];
  const panels = 72;
  for (const [j, [r, y]] of skirtRings.entries()) {
    for (let i = 0; i <= panels; i++) {
      const a = i * TAU / panels;
      const pleat = (i % 6 === 2 ? 0.01 : i % 6 === 3 ? 0.014 : 0) * (1 - j / skirtRings.length);
      skirtVertices.push(Math.sin(a) * (r + pleat), y + (j < 2 ? Math.cos(a * 2) * 0.006 : 0), Math.cos(a) * (r + pleat) * 0.69);
      if (j && i) {
        const k = j * (panels + 1) + i;
        skirtIndices[i % 6 === 4 ? 1 : 0].push(k, k - 1, k - panels - 2, k, k - panels - 2, k - panels - 1);
      }
    }
  }
  skirtGeo.setAttribute('position', new T.Float32BufferAttribute(skirtVertices, 3));
  skirtGeo.setIndex(skirtIndices.flat());
  skirtGeo.addGroup(0, skirtIndices[0].length, 0);
  skirtGeo.addGroup(skirtIndices[0].length, skirtIndices[1].length, 1);
  let skirtSeated = false;
  function setSkirtPose(seated: boolean) {
    if (seated === skirtSeated) return;
    skirtSeated = seated;
    const position = skirtGeo.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      const ring = Math.floor(i / (panels + 1));
      const a = (i % (panels + 1)) * TAU / panels;
      const [x, y, z] = skirtVertices.slice(i * 3, i * 3 + 3);
      if (!seated) {
        position.setXYZ(i, x, y, z);
        continue;
      }
      if (ring === 3) continue;
      const across = Math.pow(Math.abs(Math.sin(a)), 0.56) * Math.sign(Math.sin(a));
      const forward = Math.pow(Math.abs(Math.cos(a)), 0.56) * Math.sign(Math.cos(a));
      const back = Math.max(0, -forward);
      const seatX = across * [.173, .175, .152][ring];
      const seatZ = [.082, .083, .045][ring] + forward * [.181, .182, .118][ring];
      const seatY = [.004 - .10 * back, .019 - .102 * back, .032 - .028 * back][ring];
      position.setXYZ(i, seatX, seatY, seatZ);
    }
    position.needsUpdate = true;
    skirtGeo.computeVertexNormals();
    skirtGeo.computeBoundingSphere();
  }
  skirtGeo.computeVertexNormals();
  const skirtShell = new T.Mesh(skirtGeo, [skirtMat, skirtLight]);
  skirtShell.castShadow = true;
  skirt.add(skirtShell);
  profile(skirt, dark, [[0.11, 0.015], [0.111, 0.035], [0.107, 0.051]], 0.705);
  trimBox(skirt, gold, 0.02, 0.024, 0.079, 0.028, 0.017, 0.005);
  trimBox(skirt, dark, 0.02, 0.024, 0.083, 0.018, 0.009, 0.004);

  const legs = [-1, 1].map((sign) => {
    const thigh = group(hips, sign * 0.071, -0.03);
    profile(thigh, skin, [[0.037, -0.351], [0.041, -0.327], [0.043, -0.277], [0.05, -0.206], [0.055, -0.136], [0.056, -0.074], [0.052, -0.022], [0.024, 0.025], [0, 0.032]], 1.07);
    const knee = group(thigh, 0, -0.349);
    egg(knee, skin, 0, 0, 0, 0.038, 0.042, 0.04);
    profile(knee, skin, [[0.038, -0.18], [0.044, -0.149], [0.049, -0.099], [0.047, -0.056], [0.042, -0.016], [0.04, 0.015], [0, 0.03]], 1.01);
    profile(knee, ivory, [[0.031, -0.386], [0.038, -0.349], [0.036, -0.308], [0.045, -0.205], [0.046, -0.191], [0.046, -0.174]], 0.95);
    profile(knee, sockShadow, [[0.0455, -0.182], [0.046, -0.175], [0.046, -0.169]], 0.96);
    const foot = group(knee, 0, -0.374, 0.034);
    egg(foot, outsole, 0, -0.060, 0.012, 0.056, 0.024, 0.094);
    egg(foot, ivory, 0, -0.044, 0.017, 0.054, 0.027, 0.091);
    egg(foot, dark, 0, -0.026, 0.022, 0.051, 0.039, 0.082);
    egg(foot, binding, 0, -0.024, 0.063, 0.044, 0.027, 0.038);
    for (let i = 0; i < 3; i++) {
      const z = 0.039 + i * 0.013;
      path(foot, ivory, [[-0.023, 0.01 - i * 0.002, z], [0, 0.016 - i * 0.002, z + 0.005], [0.023, 0.01 - i * 0.002, z]], 0.0026);
    }
    egg(foot, amber, 0, -0.016, -0.055, 0.012, 0.016, 0.004);
    return { thigh, knee, foot };
  });

  const arms = [-1, 1].map((sign) => {
    const shoulder = group(top, sign * 0.138, 0.265);
    profile(shoulder, coat, [[0.034, -0.232], [0.042, -0.207], [0.053, -0.055], [0.051, -0.024], [0.043, 0.007], [0.025, 0.024], [0, 0.031]], 0.99);
    path(shoulder, seam, [[sign * 0.043, -0.026, 0.013], [sign * 0.05, -0.092, 0.01], [sign * 0.042, -0.172, 0.009]], 0.0025);
    const elbow = group(shoulder, 0, -0.213);
    profile(elbow, coat, [[0.03, -0.178], [0.035, -0.154], [0.039, -0.07], [0.041, -0.023], [0.037, 0.017], [0, 0.026]], 0.95);
    profile(elbow, ivory, [[0.029, -0.181], [0.033, -0.177], [0.033, -0.163]], 0.95);
    egg(elbow, amber, sign * 0.03, -0.164, 0.008, 0.006, 0.005, 0.004);
    const wrist = group(elbow, 0, -0.183);
    egg(wrist, skin, 0, -0.024, 0, 0.027, 0.039, 0.016);
    const fingers = Array.from({ length: 4 }, (_, i) => {
      const digit = group(wrist, (i - 1.5) * 0.012, -0.04, 0.002);
      egg(digit, skin, 0, -(0.013 + (i % 3) * 0.002), 0, 0.007, 0.02 + (i % 3) * 0.002, 0.008);
      return digit;
    });
    egg(wrist, skin, sign * -0.024, -0.027, 0.006, 0.01, 0.019, 0.011).rotation.z = -sign * 0.47;
    return { shoulder, elbow, wrist, fingers };
  });

  const head = group(top, 0, 0.563);
  head.name = 'Head';
  const headModel = profile(head, skin, [
    [0, -0.158], [0.038, -0.153], [0.066, -0.139], [0.092, -0.122],
    [0.119, -0.094], [0.135, -0.059], [0.143, -0.016],
    [0.145, 0.03], [0.14, 0.074], [0.125, 0.115],
    [0.091, 0.152], [0.057, 0.166], [0, 0.174],
  ], 0.87);
  headModel.position.z = 0.002;
  const faceMaterial = skin.clone();
  faceMaterial.emissive.copy(skin.color).multiplyScalar(0.16);
  faceMaterial.vertexColors = true;
  headModel.material = faceMaterial;
  const facePosition = headModel.geometry.getAttribute('position');
  const faceColors: number[] = [];
  for (let i = 0; i < facePosition.count; i++) {
    const dx = (Math.abs(facePosition.getX(i)) - .083) / .029;
    const dy = (facePosition.getY(i) + .055) / .022;
    const tint = facePosition.getZ(i) > 0 ? Math.exp(-dx * dx - dy * dy) : 0;
    faceColors.push(1, 1 - .3 * tint, 1 - .19 * tint);
  }
  headModel.geometry.setAttribute('color', new T.Float32BufferAttribute(faceColors, 3));

  const fringe = group(head);
  const hairVertices: number[] = [];
  const hairIndices: number[] = [];
  for (let j = 0; j <= 24; j++) {
    for (let i = 0; i <= 64; i++) {
      const a = i * TAU / 64;
      const frontness = (1 + Math.cos(a)) * 0.5;
      const edge = 2.48 - 1.36 * Math.pow(frontness, 3.6) + 0.06 * Math.sin(7 * a);
      const angle = 0.004 + (edge - 0.004) * j / 24;
      hairVertices.push(0.165 * Math.sin(angle) * Math.sin(a), 0.019 + 0.182 * Math.cos(angle), 0.151 * Math.sin(angle) * Math.cos(a) - 0.006);
      if (i && j) {
        const k = j * 65 + i;
        hairIndices.push(k, k - 66, k - 1, k, k - 65, k - 66);
      }
    }
  }
  const cap = new T.BufferGeometry();
  cap.setAttribute('position', new T.Float32BufferAttribute(hairVertices, 3));
  cap.setIndex(hairIndices);
  cap.computeVertexNormals();
  mesh(head, cap, hair);

  const hairStrands = [
    [[0.073, .168, .072, .025], [.045, .146, .112, .045], [.008, .102, .136, .046], [-.071, .061, .119, .013], [-.106, .048, .091, .001]],
    [[0.041, .177, .047, .023], [-.015, .153, .106, .042], [-.071, .123, .12, .05], [-.107, .065, .112, .023], [-.121, .033, .085, .0008]],
    [[0.007, .181, .03, .026], [-.06, .156, .081, .04], [-.119, .109, .09, .028], [-.142, .052, .068, .018], [-.138, .011, .065, .001]],
    [[0.071, .172, .06, .017], [.098, .134, .093, .042], [.115, .093, .102, .037], [.13, .043, .089, .021], [.126, -.019, .077, .002]],
    [[0.087, .154, .041, .016], [.136, .113, .06, .035], [.15, .065, .055, .026], [.155, -.012, .054, .016], [.137, -.085, .045, .001]],
    [[-.12, .112, .066, .026], [-.147, .063, .063, .033], [-.152, .003, .061, .025], [-.147, -.065, .045, .019], [-.117, -.114, .053, .001]],
  ];
  hairStrands.forEach((points, i) => lock(fringe, [hairLight, hair, hairLight, hair, hairLight, hairShade][i], points));
  for (let i = 0; i < 11; i++) {
    const a = 0.69 + i * (TAU - 1.38) / 10;
    const x = Math.sin(a), z = Math.cos(a);
    lock(fringe, i % 3 === 1 ? hairLight : hairShade, [
      [x * 0.074, 0.164, z * 0.06 - 0.012, 0.021],
      [x * 0.139, 0.100, z * 0.116 - 0.012, 0.038],
      [x * 0.159, 0.021, z * 0.138 - 0.015, 0.038],
      [x * 0.147, -0.075, z * 0.12 - 0.017, 0.025],
      [x * 0.126 - 0.019, -0.127 - Math.sin(i * 2) * 0.015, z * 0.103 - 0.03, 0.001],
    ]);
  }
  path(fringe, hairAccent, [[-.044, .154, .098], [-.07, .133, .122], [-.089, .114, .125]], 0.0018);
  path(fringe, hairAccent, [[.032, .155, .104], [.013, .135, .134], [-.012, .114, .151]], 0.0017);

  for (const sign of [-1, 1]) {
    egg(head, skin, sign * .137, -.039, .006, .03, .043, .022);
    egg(head, skinSoft, sign * .148, -.041, .022, .015, .025, .008, false);
    egg(head, gold, sign * .142, -.071, .031, .009, .009, .006);
  }
  const clip = group(head, -0.118, 0.075, 0.119);
  clip.rotation.z = -0.45;
  clip.rotation.y = -0.54;
  const clipShape = new T.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI * (i / 5 + 0.5);
    const r = i % 2 === 0 ? 0.017 : 0.008;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    if (!i) clipShape.moveTo(x, y);
    else clipShape.lineTo(x, y);
  }
  clipShape.closePath();
  mesh(clip, new T.ExtrudeGeometry(clipShape, { depth: 0.003, bevelThickness: 0.001, bevelSize: 0.001, bevelSegments: 1, steps: 1 }), amber);
  path(clip, ivory, [[-0.025, -.012, .001], [-.015, -.012, .003], [.016, -.012, .003]], .0026);
  path(head, binding, [[.121, .121, -.046], [.16, .062, -.026], [.17, .016, -.012], [.163, -.014, .004]], .008, true);
  const headset = group(head, .163, -.034, .008);
  egg(headset, dark, 0, 0, 0, .019, .041, .038);
  egg(headset, coat, .015, 0, .001, .009, .031, .028);
  egg(headset, amber, .023, 0, .001, .004, .013, .011);
  path(head, dark, [[.171, -.052, .023], [.152, -.082, .068], [.103, -.096, .095]], .005, true);
  egg(head, amber, .103, -.096, .095, .01, .006, .006);

  function eyeShape() {
    const shape = new T.Shape();
    shape.moveTo(-0.036, -0.001);
    shape.bezierCurveTo(-0.023, 0.029, 0.015, 0.035, 0.035, 0.006);
    shape.bezierCurveTo(0.029, -0.017, -0.014, -0.027, -0.036, -0.001);
    return new T.ShapeGeometry(shape, 24);
  }
  const eyeGeo = eyeShape();
  const eyes = [-1, 1].map((sign) => {
    const feature = group(head, sign * 0.061, -0.011, 0.113);
    feature.rotation.y = sign * 0.37;
    feature.rotation.z = sign * 0.04;
    const opening = group(feature, 0, 0, 0.002);
    opening.scale.x = sign;
    const rim = mesh(opening, eyeGeo, line, 0, 0.0018, 0.001, false);
    rim.material.side = T.DoubleSide;
    rim.scale.set(1.08, 1.08, 1);
    eyeWhite.side = T.DoubleSide;
    mesh(opening, eyeGeo, eyeWhite, 0, -0.001, 0.002, false);
    egg(opening, iris, -.004, .001, .0035, .019, .023, .0017, false);
    egg(opening, irisGlow, -.004, -.009, .005, .014, .012, .0013, false);
    egg(opening, pupil, -.004, .004, .006, .009, .015, .0016, false);
    egg(opening, shine, -.010, .011, .008, .006, .006, .0011, false);
    egg(opening, shine, .005, -.0055, .0075, .003, .003, .001, false);
    path(opening, line, [[.026, .014, .003], [.035, .011, .004], [.041, .018, .004]], .0021);
    const lid = path(feature, line, [[-.034, .001, .006], [-.012, -.009, .009], [.014, -.009, .01], [.033, .003, .007]], .0028);
    const smileLid = path(feature, line, [[-.034, -.006, .006], [-.011, .008, .01], [.012, .008, .01], [.033, -.007, .006]], .0028);
    const brow = group(feature, 0, .043, 0.003);
    path(brow, hairShade, [[-.024, -.002, 0], [-.007, .006, .003], [.011, .007, .002], [.024, .002, -.002]], .0032);
    return { feature, opening, lid, smileLid, brow };
  });
  egg(head, skin, 0, -.057, .12, .012, .019, .011);
  egg(head, skin, 0, -.064, .123, .014, .01, .010);
  egg(head, skinSoft, -.007, -.069, .131, .003, .0016, .0013, false);
  egg(head, skinSoft, .007, -.069, .131, .003, .0016, .0013, false);
  const mouths = {
    neutral: path(head, lip, [[-.024, -.097, .096], [-.009, -.104, .104], [.01, -.104, .104], [.024, -.097, .096]], .0028),
    happy: egg(head, lip, 0, -.101, .102, .026, .013, .007, false),
    sad: path(head, lip, [[-.02, -.106, .097], [0, -.098, .113], [.02, -.106, .097]], .003),
    angry: path(head, lip, [[-.023, -.103, .097], [-.011, -.101, .106], [.009, -.1, .11], [.023, -.103, .097]], .003),
    surprised: egg(head, lip, 0, -.103, .105, .017, .019, .006, false),
  };
  egg(mouths.happy, eyeWhite, 0, .39, .82, .75, .24, .23, false);
  egg(mouths.happy, lipLight, 0, -.49, .86, .58, .27, .24, false);
  egg(mouths.surprised, lipLight, 0, -.56, .83, .61, .22, .24, false);

  function update(time: number, action: string, expression: string, physics: boolean) {
    const walk = action === 'walk';
    const seated = action === 'sit' || action === 'type';
    const typing = action === 'type';
    const wave = action === 'wave';
    const phase = time * 6;
    const breath = Math.sin(time * 2.1);
    const step = walk ? Math.sin(phase) : 0;
    hips.position.y = seated ? .495 : .838 + (walk ? Math.abs(step) * .015 : 0);
    hips.position.z = seated ? -.043 : 0;
    top.rotation.x = seated ? .08 : walk ? .065 : -0.015;
    top.rotation.z = wave ? -.045 : (walk ? -0.029 * step : breath * .006);
    top.rotation.y = walk ? step * .055 : wave ? .02 : 0;
    top.scale.set(1 + breath * .004, 1 + breath * .005, 1 + breath * .009);
    setSkirtPose(seated);
    skirt.rotation.x = seated ? 0 : (physics ? .024 * Math.sin(time * 4.2) * (walk ? 2 : 1) : 0);
    skirt.rotation.z = walk ? step * .043 : 0;
    head.rotation.x = typing ? .13 + .025 * breath : wave ? -.026 : .025 + breath * .021;
    head.rotation.z = wave ? -.092 : .025 * Math.sin(time * 1.75);
    head.rotation.y = walk ? -.067 * step : Math.sin(time * .93) * .06;
    fringe.rotation.x = physics ? .016 * Math.sin(time * (walk ? 9.3 : 3.1)) : 0;
    fringe.rotation.z = physics ? .015 * Math.sin(time * (walk ? 8.3 : 2.4)) : 0;

    legs.forEach(({ thigh, knee, foot }, i) => {
      const sign = i ? 1 : -1;
      const stride = step * sign;
      thigh.position.y = seated ? -.046 : -.03;
      thigh.rotation.set(seated ? -1.60 : stride * .57, 0, sign * (seated ? .16 : .025));
      knee.rotation.x = seated ? 1.55 : Math.max(0, -stride) * .73;
      foot.rotation.x = seated ? .13 : -Math.max(0, -stride) * .26;
    });
    arms.forEach(({ shoulder, elbow, wrist, fingers }, i) => {
      const sign = i ? 1 : -1;
      const readyToWave = wave && i === 1;
      const bounce = typing ? Math.sin(time * 14 + i * 2) * .005 : 0;
      shoulder.rotation.set(seated ? -.54 : walk ? sign * step * -.35 : .01 * breath, 0, readyToWave ? 1.08 : sign * (seated ? -.04 : .135));
      elbow.rotation.set(seated ? -.83 : walk ? -.14 : -.06, 0, readyToWave ? 1.55 + .19 * Math.sin(time * 7.7) : 0);
      wrist.rotation.set(seated ? .16 : 0, readyToWave ? -.25 : 0, readyToWave ? .28 * Math.sin(time * 7.7 + 0.6) : 0);
      if (typing) {
        const target = top.worldToLocal(vec(sign * .12, .775 + bounce, .339));
        const dy = target.y - shoulder.position.y;
        const dz = target.z - shoulder.position.z;
        const upper = .213, fore = .183;
        const bend = -Math.acos(T.MathUtils.clamp((dy * dy + dz * dz - upper * upper - fore * fore) / (2 * upper * fore), -1, 1));
        const reach = Math.atan2(-dz, -dy) - Math.atan2(fore * Math.sin(bend), upper + fore * Math.cos(bend));
        shoulder.rotation.set(reach, 0, 0);
        elbow.rotation.set(bend, 0, 0);
        wrist.rotation.x = -Math.PI / 2 - top.rotation.x - reach - bend + .18;
      }
      fingers.forEach((digit, k) => {
        digit.rotation.x = typing ? .28 + .21 * Math.sin(time * 15 + k * 1.7 + i) : readyToWave ? .03 : -.17 - k * .04;
        digit.rotation.z = readyToWave ? (k - 1.5) * .12 : 0;
      });
    });

    const blinkPhase = (time + 0.4) % 4.3;
    const blink = blinkPhase > 4.08 ? Math.sin((blinkPhase - 4.08) / .22 * Math.PI) : 0;
    const closed = blink > .8;
    const happy = expression === 'happy', sad = expression === 'sad';
    const angry = expression === 'angry', surprise = expression === 'surprised';
    eyes.forEach(({ opening, lid, smileLid, brow }, i) => {
      const sign = i ? 1 : -1;
      opening.visible = !closed;
      opening.scale.y = (surprise ? 1.21 : happy ? .79 : angry ? .78 : 1) * (1 - blink * .89);
      opening.rotation.z = angry ? sign * .11 : sad ? -sign * .1 : 0;
      lid.visible = closed && !happy;
      smileLid.visible = closed && happy;
      brow.rotation.z = sign * (angry ? .37 : sad ? -.34 : happy ? .08 : 0);
      brow.position.y = surprise ? .055 : angry ? .035 : .043;
    });
    const current = Object.hasOwn(mouths, expression) ? expression : 'neutral';
    Object.entries(mouths).forEach(([name, mouth]) => { mouth.visible = name === current; });
  }
  update(0, 'idle', 'neutral', true);
  // Expose standard humanoid roles for hosts (such as office desk seating) that
  // compose an extra pose after update(). Index 1 is at local +X, index 0 at -X.
  const bones: Record<string, T.Object3D> = {
    hips,
    spine: top,
    head,
    leftUpperArm: arms[1].shoulder,
    leftLowerArm: arms[1].elbow,
    leftHand: arms[1].wrist,
    rightUpperArm: arms[0].shoulder,
    rightLowerArm: arms[0].elbow,
    rightHand: arms[0].wrist,
    leftUpperLeg: legs[1].thigh,
    leftLowerLeg: legs[1].knee,
    leftFoot: legs[1].foot,
    rightUpperLeg: legs[0].thigh,
    rightLowerLeg: legs[0].knee,
    rightFoot: legs[0].foot,
  };
  return { root, update, bones, fingers: { left: arms[1].fingers, right: arms[0].fingers } };
}
