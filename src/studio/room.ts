import * as T from 'three';

export function createRoom(scene: T.Scene) {
  const floor = new T.Mesh(
    new T.PlaneGeometry(160, 160),
    new T.MeshStandardMaterial({ color: 0xdde8df, roughness: 0.94 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.106;
  floor.receiveShadow = true;
  scene.add(floor);

  const display = new T.Mesh(
    new T.LatheGeometry([
      new T.Vector2(0, -0.106), new T.Vector2(0.72, -0.106),
      new T.Vector2(0.754, -0.099), new T.Vector2(0.765, -0.088),
      new T.Vector2(0.765, -0.035), new T.Vector2(0.757, -0.018),
      new T.Vector2(0.739, -0.006), new T.Vector2(0.716, 0),
      new T.Vector2(0, 0),
    ], 96),
    new T.MeshStandardMaterial({ color: 0xe1e7d8, roughness: 0.57, metalness: 0.03 }),
  );
  display.receiveShadow = true;
  display.castShadow = true;
  scene.add(display);

  function ring(inner: number, outer: number, y: number, color: number, opacity: number) {
    const mesh = new T.Mesh(new T.RingGeometry(inner, outer, 96), new T.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, side: T.DoubleSide,
    }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    scene.add(mesh);
  }
  ring(0.662, 0.665, 0.0004, 0x577d70, 0.41);
  ring(0.643, 0.644, 0.0005, 0x577d70, 0.24);
  ring(0.899, 0.901, -0.104, 0x739a8a, 0.38);
  ring(1.05, 1.052, -0.104, 0x739a8a, 0.2);

  const ticks = new T.Group();
  const tickMaterial = new T.MeshBasicMaterial({ color: 0x749a8b, transparent: true, opacity: 0.43, depthWrite: false });
  for (let i = 0; i < 72; i++) {
    const angle = i * Math.PI / 36;
    const tick = new T.Mesh(new T.PlaneGeometry(i % 6 === 0 ? 0.007 : 0.003, i % 6 === 0 ? 0.027 : 0.011), tickMaterial);
    tick.rotation.x = -Math.PI / 2;
    tick.rotateZ(-angle);
    tick.position.set(Math.sin(angle) * 0.93, -0.104, Math.cos(angle) * 0.93);
    ticks.add(tick);
  }
  scene.add(ticks);

  const key = new T.DirectionalLight(0xfff5e9, 2.35);
  key.position.set(-2.4, 5.8, 2.9);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 0.5, far: 11 });
  key.shadow.normalBias = 0.018;
  key.shadow.bias = -0.00015;
  key.shadow.radius = 4.5;
  key.shadow.intensity = 0.74;
  key.target.position.set(0, 0.6, 0);
  const sky = new T.HemisphereLight(0xe9fffb, 0xd0a99a, 1.7);
  const edge = new T.DirectionalLight(0xe3fff3, 2.05);
  edge.position.set(2.5, 2.8, -3);
  const fill = new T.DirectionalLight(0xe5f4ff, 0.48);
  fill.position.set(2.5, 1.8, 3);
  scene.add(key, key.target, sky, edge, fill);

  const presets = {
    day: { sky: 0xe2eee6, floor: 0xd6e5db, key: 0xfff4e9, rim: 0xd3fff0, ground: 0xcead9d },
    warm: { sky: 0xf3e6d4, floor: 0xeadeca, key: 0xffd6a6, rim: 0xffecd6, ground: 0xd1a385 },
    cool: { sky: 0xdde9f2, floor: 0xd6e6ec, key: 0xe4fcff, rim: 0xcaeeff, ground: 0xa4b6ca },
  };
  const fog = new T.FogExp2(0xe2eee6, 0.085);
  scene.fog = fog;
  scene.background = new T.Color();
  const setLight = (mode: keyof typeof presets, intensity: number) => {
    const colors = presets[mode];
    const strength = Math.max(0.5, Math.min(1.5, intensity));
    (scene.background as T.Color).setHex(colors.sky);
    fog.color.setHex(colors.sky);
    floor.material.color.setHex(colors.floor);
    key.color.setHex(colors.key);
    edge.color.setHex(colors.rim);
    sky.groundColor.setHex(colors.ground);
    key.intensity = 1.9 * strength;
    edge.intensity = 1.22 * strength;
    sky.intensity = 1.31 * Math.sqrt(strength);
    fill.intensity = 0.48 * strength;
  };
  setLight('day', 1);
  return { setLight };
}
