import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

export function furniture(scene: T.Scene) {
  const seat = new T.Group(),
    desk = new T.Group()
  scene.add(seat, desk)
  const wood = new T.MeshStandardMaterial({ color: '#be9569' }),
    cloth = new T.MeshStandardMaterial({ color: '#507e74' }),
    leg = new T.MeshStandardMaterial({ color: '#324641' })
  function box(
    parent: T.Group,
    material: T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    r = 0.009,
  ) {
    const mesh = new T.Mesh(new RoundedBoxGeometry(w, h, d, 1, r), material)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
  }
  box(seat, cloth, 0, 0.419, 0, 0.446, 0.082, 0.405, 0.035)
  for (const side of [-1, 1])
    for (const end of [-1, 1]) box(seat, leg, side * 0.172, 0.195, end * 0.14, 0.03, 0.39, 0.03)
  box(desk, wood, 0, 0.708, 0.465, 0.86, 0.044, 0.36, 0.019)
  for (const side of [-1, 1]) box(desk, leg, side * 0.365, 0.344, 0.47, 0.036, 0.688, 0.3)
  box(desk, leg, 0, 0.742, 0.408, 0.392, 0.023, 0.144)
  const keymat = new T.MeshStandardMaterial({ color: '#e4eee4' })
  const keys = new T.InstancedMesh(new T.BoxGeometry(0.026, 0.006, 0.024), keymat, 52)
  for (let i = 0; i < 52; i++)
    keys.setMatrixAt(
      i,
      new T.Matrix4().makeTranslation(((i % 13) - 6) * 0.029, 0.756, 0.363 + Math.floor(i / 13) * 0.03),
    )
  desk.add(keys)
  return (action: string) => {
    seat.visible = action === 'type' || action === 'sit'
    desk.visible = action === 'type'
  }
}

// Small diagnostic cape. Integrate gravity and wind at fixed steps, then
// project stretch/shear constraints and a conservative torso boundary.
export function makeCape(scene: T.Scene) {
  const nx = 18,
    ny = 23,
    stride = nx + 1
  const geo = new T.PlaneGeometry(1, 1, nx, ny)
  const attr = geo.getAttribute('position')
  const cloth = new T.Mesh(
    geo,
    new T.MeshStandardMaterial({ color: 0xe48a45, side: T.DoubleSide, roughness: 0.83, vertexColors: true }),
  )
  cloth.frustumCulled = false
  cloth.castShadow = true
  cloth.visible = false
  const colors: number[] = []
  const points: T.Vector3[] = [],
    previous: T.Vector3[] = []
  const constraints: [number, number, number][] = []
  for (let y = 0; y <= ny; y++)
    for (let x = 0; x <= nx; x++) {
      const p = new T.Vector3(
        (x / nx - 0.5) * (0.4 + (0.35 * y) / ny),
        (-0.61 * y) / ny,
        -0.13 - (0.12 * y) / ny,
      )
      const i = points.push(p) - 1
      previous.push(p.clone())
      colors.push(...(y === ny - 1 || x === 1 || x === nx - 1 ? [0.48, 0.3, 0.15] : [1, 1, 1]))
      const link = (j: number) => constraints.push([i, j, p.distanceTo(points[j])])
      if (x) link(i - 1)
      if (y) link(i - stride)
      if (y && x) link(i - stride - 1)
      if (y && x < nx) link(i - stride + 1)
    }
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  scene.add(cloth)
  const vec = new T.Vector3()
  let acc = 0
  function step(t: number, wind: number) {
    for (let i = stride; i < points.length; i++) {
      const p = points[i]
      vec.copy(p).sub(previous[i]).multiplyScalar(0.978)
      previous[i].copy(p)
      vec.y -= 9.81 / 3600
      vec.z -= ((10 + 5 * Math.cos(t * 4 + p.x * 4) + 3 * Math.sin(t * 8 + p.y * 8)) * wind) / 3600
      vec.x += (wind * (5 + 5 * Math.sin(t * 3 + p.y * 6))) / 3600
      p.add(vec)
    }
    for (let iter = 0; iter < 6; iter++) {
      for (const [a, b, dist] of constraints) {
        vec.copy(points[a]).sub(points[b])
        vec.multiplyScalar(1 - dist / Math.max(0.00001, vec.length()))
        if (a < stride) continue
        points[a].addScaledVector(vec, b < stride ? -1 : -0.5)
        if (b >= stride) points[b].addScaledVector(vec, 0.5)
      }
      for (let i = stride; i < points.length; i++) {
        const p = points[i]
        if (Math.abs(p.x) < 0.24) p.z = Math.min(p.z, -0.13 + 0.2 * p.y)
      }
    }
  }
  return (on: boolean, dt: number, t: number, wind: number, height: number) => {
    cloth.visible = on
    if (!on) return
    cloth.position.y = height
    acc += Math.min(dt, 0.1)
    while (acc >= 1 / 60) {
      step(t, wind)
      acc -= 1 / 60
    }
    points.forEach((p, i) => attr.setXYZ(i, p.x, p.y, p.z))
    attr.needsUpdate = true
    geo.computeVertexNormals()
  }
}
