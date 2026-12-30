import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { cabinetWood, canvasTexture, contactTexture, floorWood, labelTexture, screenTexture, seededRandom, stations, textile } from './materials'
import type { ArmrestBox } from './workpose'

export type Collider = { minX: number; maxX: number; minZ: number; maxZ: number }
export type Workstation = {
  id: number
  group: T.Group
  position: T.Vector3
  seat: T.Vector3
  seatAnchor: T.Vector3
  seatTopY: number
  seatDepth: number
  keyboard: T.Vector3
  screen: T.Vector3
  forward: T.Vector3
  lateral: T.Vector3
  monitorMeshes: T.Mesh[]
  armrests: ArmrestBox[]
}

const standard = (color: string, roughness = .82) => new T.MeshStandardMaterial({ color, roughness })
const mapped = (map: T.Texture, color = '#ffffff') => new T.MeshStandardMaterial({ color, map, roughness: .84 })
const ink = standard('#303b33')
const warmWhite = standard('#eee6d4')
const plaster = standard('#ebdfcb')
const concrete = standard('#b5abaa')
const greatGreen = standard('#53665a')
const workSage = standard('#708575')
const softSage = mapped(textile('#9ca485', 39))
const orange = standard('#bb644b')
const cream = standard('#e1cbb0')
const cork = standard('#af8361')
const metal = new T.MeshStandardMaterial({ color: '#4c544b', metalness: .35, roughness: .52 })
const deskWood = mapped(cabinetWood, '#f1d2a7')
const ceiling = standard('#eeeae0')
const panel = standard('#dfd6c0')
const rubber = standard('#242a26')
const monitorShell = standard('#29332e')
const clothOrange = mapped(textile('#b67256', 547))
const clothGreen = mapped(textile('#72816c', 543))
const clothPale = mapped(textile('#dfd2b9', 554))
const floorMat = mapped(floorWood, '#f9eddb')
const glowing = new T.MeshBasicMaterial({ color: '#fff2ce' })
const contactMat = new T.MeshBasicMaterial({ map: contactTexture, transparent: true, depthWrite: false, toneMapped: false })
const geometries = new Map<string, T.BufferGeometry>()
const planeGeometry = new T.PlaneGeometry(1, 1)
const simpleBox = new T.BoxGeometry(1, 1, 1)
const columns = new Map<string, T.CylinderGeometry>()

function box(parent: T.Object3D, mat: T.Material, x: number, y: number, z: number, w: number, h: number, d: number, radius = 0) {
  let geometry: T.BufferGeometry = simpleBox
  if (radius >= .005) {
    const key = [w, h, d, radius].join('/')
    geometry = geometries.get(key) ?? new RoundedBoxGeometry(w, h, d, radius > .045 ? 2 : 1, radius)
    geometries.set(key, geometry)
  }
  const mesh = new T.Mesh(geometry, mat)
  mesh.position.set(x, y, z)
  if (geometry === simpleBox) mesh.scale.set(w, h, d)
  mesh.receiveShadow = true
  mesh.castShadow = true
  parent.add(mesh)
  return mesh
}

function cylinder(parent: T.Object3D, mat: T.Material, x: number, y: number, z: number, top: number, bottom: number, height: number, segments = 16) {
  const key = [top, bottom, height, segments].join('/')
  const geo = columns.get(key) ?? new T.CylinderGeometry(top, bottom, height, segments)
  columns.set(key, geo)
  const mesh = new T.Mesh(geo, mat)
  mesh.position.set(x, y, z)
  mesh.castShadow = true
  mesh.receiveShadow = true
  parent.add(mesh)
  return mesh
}

function plane(parent: T.Object3D, mat: T.Material, x: number, y: number, z: number, w: number, h: number) {
  const mesh = new T.Mesh(planeGeometry, mat)
  mesh.position.set(x, y, z)
  mesh.scale.set(w, h, 1)
  parent.add(mesh)
  return mesh
}

function sign(parent: T.Object3D, texture: T.Texture, x: number, y: number, z: number, w: number, h: number) {
  return plane(parent, new T.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false, depthWrite: false }), x, y, z, w, h)
}

function group(parent: T.Object3D, x: number, y: number, z: number, rotation = 0) {
  const cluster = new T.Group()
  cluster.position.set(x, y, z)
  cluster.rotation.y = rotation
  parent.add(cluster)
  return cluster
}

function contact(parent: T.Object3D, x: number, z: number, w: number, d: number, level = .009) {
  const shadow = plane(parent, contactMat, x, level, z, w, d)
  shadow.rotation.x = -Math.PI / 2
  shadow.renderOrder = 1
}

function lights(scene: T.Scene) {
  const ambient = new T.HemisphereLight('#e1edff', '#ded1bd', 1.85)
  scene.add(ambient)
  const sun = new T.DirectionalLight('#fff0cc', 2.65)
  sun.position.set(-12, 9, 6)
  sun.target.position.set(1.5, 0, -1)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.camera.left = -12
  sun.shadow.camera.right = 12
  sun.shadow.camera.top = 11
  sun.shadow.camera.bottom = -10
  sun.shadow.camera.near = .5
  sun.shadow.camera.far = 35
  sun.shadow.normalBias = .032
  sun.shadow.bias = -.00012
  scene.add(sun, sun.target)
  const fill = new T.DirectionalLight('#f2fff7', .62)
  fill.position.set(4, 6, 3)
  scene.add(fill)
  const reflectedLight = new T.DirectionalLight('#f3e7cf', .26)
  reflectedLight.position.set(-2, -3, 4)
  scene.add(reflectedLight)
}

const leafGeo = new T.SphereGeometry(1, 9, 6)
const leafMats = ['#526847', '#788451', '#96a16a', '#687952', '#4e6850'].map(color => standard(color))
const soil = standard('#64513f')

function plant(parent: T.Object3D, x: number, z: number, size: number, seed: number, ground = 0, vessel = cream) {
  const random = seededRandom(seed)
  const pivot = group(parent, x, ground, z)
  const potSize = size * .23
  cylinder(pivot, vessel, 0, size * .19, 0, potSize, potSize * .77, size * .38)
  cylinder(pivot, vessel, 0, size * .365, 0, potSize * 1.05, potSize * 1.05, size * .045)
  cylinder(pivot, soil, 0, size * .389, 0, potSize * .91, potSize * .91, size * .011)
  for (let i = 0; i < 12; i++) {
    const angle = i * 2.4 + random() * .6
    const height = size * (.48 + random() * .57)
    const reach = size * (.12 + random() * .28)
    const lx = Math.cos(angle) * reach
    const lz = Math.sin(angle) * reach
    const stem = cylinder(pivot, leafMats[0], lx * .47, (height + size * .36) / 2, lz * .47, size * .009, size * .012, Math.hypot(height - size * .36, reach), 6)
    stem.quaternion.setFromUnitVectors(T.Object3D.DEFAULT_UP, new T.Vector3(lx, height - size * .36, lz).normalize())
    const leaf = new T.Mesh(leafGeo, leafMats[i % leafMats.length])
    leaf.position.set(lx, height, lz)
    leaf.scale.set(size * (.065 + random() * .035), size * (.14 + random() * .13), size * .027)
    leaf.quaternion.setFromUnitVectors(T.Object3D.DEFAULT_UP, new T.Vector3(Math.cos(angle) * .8, .55 + random() * .5, Math.sin(angle) * .8).normalize())
    leaf.castShadow = size > .7
    pivot.add(leaf)
  }
  if (ground === 0) contact(parent, x, z, size * .95, size * .95)
}

function outdoor(scene: T.Scene) {
  const sky = canvasTexture(512, 256, ctx => {
    const gradient = ctx.createLinearGradient(0, 0, 0, 256)
    gradient.addColorStop(0, '#a8c8cc')
    gradient.addColorStop(.66, '#d8e3d8')
    gradient.addColorStop(1, '#f2e3c8')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 512, 256)
  })
  const wall = new T.MeshBasicMaterial({ map: sky, toneMapped: false })
  const skyLeft = plane(scene, wall, -70, 9, -4, 130, 55)
  skyLeft.rotation.y = Math.PI / 2
  plane(scene, wall, 0, 9, -73, 145, 55)
  const podium = box(scene, standard('#aeb5a2'), -22, -1.25, -2, 27, 2.1, 50)
  podium.castShadow = false
  const random = seededRandom(3387)
  const facades = ['#889ea1', '#a0aeaa', '#a5b3a9', '#b2b7a4', '#bac4bc', '#8da4a5'].map((color, index) => {
    const texture = canvasTexture(128, 256, ctx => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 128, 256)
      for (let y = 10; y < 250; y += 18) {
        ctx.fillStyle = '#d1dad049'
        ctx.fillRect(0, y - 4, 128, 1)
        for (let x = 10; x < 124; x += 18) {
          ctx.fillStyle = random() > .28 ? '#536d722f' : '#eaf1da61'
          ctx.fillRect(x, y, 10, 8)
        }
      }
    })
    return new T.MeshBasicMaterial({ map: texture, color: index % 2 ? '#ecece1' : '#ffffff', toneMapped: false })
  })
  for (let i = 0; i < 25; i++) {
    const x = -22 - random() * 28
    const z = 24 - i * 2.4
    const h = 3.2 + random() * 9.5
    const structure = box(scene, facades[i % facades.length], x, h / 2 - 4, z, 2.1 + random() * 4.6, h, 1.8 + random() * 4.5)
    structure.castShadow = false
  }
  const terrace = box(scene, standard('#a7a99b'), -11.1, -.16, -.6, 3.3, .3, 17.5)
  terrace.castShadow = false
  const parapet = box(scene, standard('#bec3b4'), -12.7, .27, -.6, .22, .64, 17.5)
  parapet.castShadow = false
  for (let i = 0; i < 6; i++) plant(scene, -11.85, 6.1 - i * 2.55, 1.4 + random() * .8, 72 + i, .02, concrete)
}

function architecture(scene: T.Scene) {
  const floor = plane(scene, floorMat, 0, 0, -.15, 18.8, 17.6)
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  const ceilingSlab = box(scene, ceiling, 0, 3.92, -.15, 19, .2, 17.6)
  ceilingSlab.castShadow = false
  box(scene, warmWhite, 9.46, 1.9, -.15, .21, 3.82, 17.6).castShadow = false
  box(scene, warmWhite, 0, 1.9, -8.94, 19, 3.82, .18).castShadow = false
  box(scene, warmWhite, 0, 1.9, 8.64, 19, 3.82, .18).castShadow = false
  const windowFrame = standard('#455850')
  const windowGlass = new T.MeshBasicMaterial({ color: '#c6d8cc', opacity: .075, transparent: true, depthWrite: false, side: T.DoubleSide })
  const window = plane(scene, windowGlass, -9.48, 1.94, -.15, 17.6, 3.76)
  window.rotation.y = Math.PI / 2
  box(scene, plaster, -9.36, .18, -.15, .25, .36, 17.6)
  box(scene, deskWood, -9.30, .4, -.15, .38, .077, 17.6, .01)
  box(scene, plaster, -9.36, 3.69, -.15, .29, .32, 17.6)
  box(scene, windowFrame, -9.43, 2.91, -.15, .09, .048, 17.6)
  for (let i = 0; i <= 8; i++) {
    const z = -8.8 + i * 2.16
    box(scene, windowFrame, -9.38, 1.96, z, .13, 3.2, .069)
    if (i % 2 === 0) box(scene, plaster, -9.32, 1.93, z, .42, 3.74, .27)
  }
  box(scene, plaster, 9.29, .075, -.15, .11, .15, 17.6)
  box(scene, plaster, 0, .075, -8.78, 18.7, .15, .11)
  for (const z of [-5.62, 4.63]) {
    box(scene, panel, 0, 3.758, z, 18.73, .135, .23).castShadow = false
    box(scene, plaster, 0, 3.686, z, 18.72, .014, .197).castShadow = false
  }
  for (const x of [-6.95, 3.43, 8.75]) {
    const runner = box(scene, ink, x, 3.745, -.12, .042, .056, 16.7)
    runner.castShadow = false
    for (const z of [-7.1, -4.45, -1.65, 1.2, 4, 6.7]) {
      const spot = cylinder(scene, ink, x, 3.66, z, .06, .067, .15)
      spot.rotation.z = x < 0 ? -.22 : .15
      const bulb = cylinder(scene, glowing, x, 3.58, z, .05, .051, .017)
      bulb.castShadow = false
    }
  }
  for (const x of [-4.45, 1.03, 6.72]) {
    for (const z of [-2.75, 2.05]) {
      box(scene, panel, x, 3.64, z, 3.12, .105, 1.18, .04).castShadow = false
      for (const rail of [-.4, -.2, 0, .2, .4]) {
        box(scene, deskWood, x, 3.56, z + rail, 3.09, .045, .046, .012).castShadow = false
      }
      box(scene, ink, x, 3.39, z, 2.48, .052, .105, .025).castShadow = false
      box(scene, glowing, x, 3.358, z, 2.39, .011, .074, .004).castShadow = false
      for (const support of [-1.01, 1.01]) box(scene, metal, x + support, 3.49, z, .014, .22, .014).castShadow = false
    }
  }
}

const chairShell = standard('#404b41')
const chairCloth = mapped(textile('#6e8073', 40))
const chairBack = mapped(textile('#49594f', 30))
const mousepad = standard('#6c766a')
const papers = standard('#ebe7d4')

function chair(parent: T.Object3D, x: number, z: number, rotation: number, upholstery = chairCloth) {
  const root = group(parent, x, 0, z, rotation)
  cylinder(root, metal, 0, .23, 0, .039, .044, .39, 12)
  for (let i = 0; i < 5; i++) {
    const leg = group(root, 0, 0, 0, i * Math.PI * .4)
    box(leg, chairShell, 0, .087, .136, .041, .035, .29, .013)
    const caster = cylinder(leg, rubber, 0, .037, .267, .037, .037, .052, 10)
    caster.rotation.z = Math.PI / 2
  }
  box(root, chairShell, 0, .448, -.014, .495, .075, .483, .033)
  box(root, upholstery, 0, .49, -.022, .484, .088, .465, .041)
  const back = group(root, 0, .66, .19)
  back.rotation.x = -.12
  box(back, chairShell, 0, .07, .027, .486, .51, .076, .034)
  box(back, chairBack, 0, .085, -.019, .43, .445, .046, .018)
  box(back, chairShell, 0, -.005, .057, .4, .04, .033, .009)
  for (const side of [-1, 1]) {
    box(root, metal, .259 * side, .543, .055, .029, .15, .036, .008)
    box(root, chairShell, .258 * side, .626, .025, .052, .035, .208, .013)
  }
  contact(parent, x, z, .85, .82, .021)
  return root
}

function deskScreen(parent: T.Object3D, id: number) {
  box(parent, monitorShell, 0, .821, -.1, .26, .025, .196, .01)
  box(parent, metal, 0, .971, -.145, .043, .28, .044, .015)
  const shell = box(parent, monitorShell, 0, 1.158, -.124, .756, .445, .056, .023)
  const screen = plane(parent, new T.MeshBasicMaterial({ map: screenTexture(id), toneMapped: false }), 0, 1.17, -.094, .717, .403)
  // Monitor housing (front or back shell) and screen open this workstation when
  // clicked. Keep them unbatched so raycast hit meshes retain exact identity.
  for (const part of [shell, screen]) {
    part.userData.monitorPart = true
    part.userData.stationId = id
    part.userData.noBatch = true
  }
  box(parent, workSage, .306, .951, -.093, .014, .005, .004, .002)
  box(parent, mousepad, .255, .812, .324, .76, .008, .35, .004)
  box(parent, monitorShell, -.013, .829, .3, .36, .026, .121, .009)
  const regularKeys = new T.InstancedMesh(simpleBox, ink, 30)
  const accentKeys = new T.InstancedMesh(simpleBox, workSage, 10)
  const keyMatrix = new T.Matrix4()
  for (let row = 0; row < 4; row++) {
    const keys = row === 3 ? accentKeys : regularKeys
    for (let col = 0; col < 10; col++) {
      keyMatrix.makeScale(.026, .006, .018)
      keyMatrix.setPosition(-.168 + col * .035, .845, .258 + row * .027)
      keys.setMatrixAt((row % 3) * 10 + col, keyMatrix)
    }
  }
  parent.add(regularKeys, accentKeys)
  box(parent, monitorShell, .325, .836, .327, .073, .036, .105, .015)
  box(parent, metal, .321, .854, .299, .008, .004, .021, .002)
  return [shell, screen]
}

function lamp(parent: T.Object3D, x: number, z: number) {
  const stem = cylinder(parent, metal, x, .986, z, .012, .014, .33, 12)
  stem.rotation.z = -.2
  cylinder(parent, metal, x - .03, .814, z, .087, .087, .018)
  const head = cylinder(parent, ink, x + .096, 1.155, z, .047, .095, .081, 20)
  head.rotation.z = .54
  head.rotation.x = -.12
  const bulb = cylinder(parent, glowing, x + .112, 1.12, z, .081, .081, .015)
  bulb.rotation.copy(head.rotation)
}

function deskAccessories(parent: T.Object3D, id: number) {
  const station = stations[id]
  const tag = canvasTexture(220, 64, ctx => {
    ctx.fillStyle = '#3c4b41'
    ctx.fillRect(0, 0, 220, 64)
    ctx.fillStyle = station.color
    ctx.font = '700 32px monospace'
    ctx.fillText(String(id + 1).padStart(2, '0'), 10, 43)
    ctx.font = '500 22px sans-serif'
    ctx.fillText(station.name, 61, 41)
  })
  const number = group(parent, -.48, .843, .318)
  number.rotation.x = -.24
  box(number, ink, 0, 0, .0, .297, .089, .022, .008)
  plane(number, new T.MeshBasicMaterial({ map: tag }), 0, 0, .012, .28, .077)
  const notebook = group(parent, -.52, .816, .098, -.11)
  box(notebook, id % 2 ? orange : workSage, 0, 0, 0, .165, .023, .218, .006)
  box(notebook, papers, 0, .002, .007, .156, .014, .208, .002)
  box(notebook, ink, .05, .017, .008, .01, .008, .132, .002)
  const cup = id % 3 === 0 ? orange : id % 3 === 1 ? cream : softSage
  cylinder(parent, cup, .545, .869, .287, .055, .045, .109, 14)
  cylinder(parent, cork, .545, .917, .287, .046, .046, .013, 14)
  const handle = new T.Mesh(new T.TorusGeometry(.027, .008, 6, 12), cup)
  handle.position.set(.604, .864, .287)
  parent.add(handle)
  if (id % 2 === 0) lamp(parent, .6, -.37)
  else plant(parent, -.58, -.33, .34, 28 + id, .806, warmWhite)
}

function workbenches(scene: T.Scene, obstacles: Collider[]) {
  const result: Workstation[] = []
  const rugMaterial = mapped(textile('#a9a994', 68), '#e1e3cf')
  for (const [x, z] of [[-4.45, 2.05], [1.03, 2.05], [-4.45, -2.75], [1.03, -2.75]]) {
    const bench = group(scene, x, 0, z)
    box(bench, rugMaterial, 0, .007, 0, 4.26, .015, 3.57, .006).castShadow = false
    contact(bench, 0, 0, 3.87, 2.4, .022)
    box(bench, deskWood, 0, .765, 0, 3.15, .074, 1.51, .036)
    box(bench, metal, 0, .694, 0, 2.84, .085, 1.17, .017)
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) box(bench, ink, 1.39 * side, .373, .579 * end, .061, .725, .061, .014)
      box(bench, metal, 1.39 * side, .16, 0, .047, .045, 1.175, .008)
    }
    box(bench, workSage, 0, .887, 0, 2.86, .175, .042, .019)
    for (const side of [-1, 1]) box(bench, metal, side * 1.1, .845, 0, .058, .101, .075, .012)
    const planter = box(bench, deskWood, 1.525, .84, 0, .13, .09, 1.055, .015)
    planter.castShadow = false
    for (const side of [-1, 1]) {
      const id = result.length
      const sideX = side * .57
      const station = group(bench, sideX, 0, side * .28, side < 0 ? Math.PI : 0)
      station.userData.stationId = id
      const monitorMeshes = deskScreen(station, id)
      deskAccessories(station, id)
      const chairRoot = chair(station, 0, 1.04, side * .085, id === 1 || id === 7 ? clothOrange : chairCloth)
      chairRoot.updateWorldMatrix(true, false)
      station.updateWorldMatrix(true, false)
      const seatAnchor = chairRoot.localToWorld(new T.Vector3(0, .534, -.022))
      const seatFront = chairRoot.localToWorld(new T.Vector3(0, .534, -.022 - .465 / 2))
      const seatBack = chairRoot.localToWorld(new T.Vector3(0, .534, -.022 + .465 / 2))
      const keyboard = station.localToWorld(new T.Vector3(-.0105, .848, .312))
      const screen = station.localToWorld(new T.Vector3(0, 1.17, -.094))
      const forward = keyboard.clone().sub(seatAnchor).setY(0).normalize()
      const lateral = new T.Vector3(1, 0, 0).applyQuaternion(station.getWorldQuaternion(new T.Quaternion())).setY(0).normalize()
      const chairQuat = chairRoot.getWorldQuaternion(new T.Quaternion())
      const armrests: ArmrestBox[] = [-1, 1].map(armSide => ({
        center: chairRoot.localToWorld(new T.Vector3(.258 * armSide, .626, .025)),
        halfExtents: new T.Vector3(.026, .0175, .104),
        quaternion: chairQuat.clone(),
      }))
      const seat = new T.Vector3(x + sideX, .68, z + side * 1.32)
      result.push({
        id,
        group: station,
        position: new T.Vector3(x + sideX, 1.17, z + side * .17),
        seat,
        seatAnchor,
        seatTopY: seatAnchor.y,
        seatDepth: seatFront.distanceTo(seatBack),
        keyboard,
        screen,
        forward,
        lateral,
        monitorMeshes,
        armrests,
      })
      obstacles.push(bounds(seat.x, seat.z, .54, .52))
    }
    obstacles.push(bounds(x, z, 3.16, 1.52))
  }
  return result
}

function bounds(x: number, z: number, width: number, depth: number): Collider {
  return { minX: x - width / 2, maxX: x + width / 2, minZ: z - depth / 2, maxZ: z + depth / 2 }
}

function brandTexture() {
  return canvasTexture(1024, 512, ctx => {
    ctx.fillStyle = '#dce4b4'
    ctx.strokeStyle = '#dce4b4'
    ctx.lineWidth = 17
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(33, 158)
    ctx.lineTo(90, 55)
    ctx.lineTo(137, 137)
    ctx.lineTo(163, 100)
    ctx.lineTo(196, 158)
    ctx.stroke()
    ctx.font = '650 126px sans-serif'
    ctx.fillText('FOLDLINE', 29, 300)
    ctx.font = '500 42px monospace'
    ctx.fillText('G A M E   S T U D I O', 37, 379)
    ctx.fillRect(38, 416, 500, 2)
  })
}

function printTexture(index: number) {
  return canvasTexture(384, 512, ctx => {
    ctx.fillStyle = index === 0 ? '#e8dbb4' : '#e9d6a5'
    ctx.fillRect(0, 0, 384, 512)
    ctx.strokeStyle = '#3c5447'
    ctx.fillStyle = index === 0 ? '#617257' : '#bb7053'
    ctx.lineWidth = 13
    for (let ring = 0; ring < 6; ring++) {
      ctx.beginPath()
      ctx.arc(192, 250, 48 + ring * 18, ring * .27, Math.PI * 1.36 + ring * .28)
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(index === 0 ? 247 : 137, 186, 57, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#334d40'
    ctx.font = '700 23px monospace'
    ctx.fillText(index === 0 ? 'FIELD STUDY' : 'COLOR STUDY', 27, 52)
    ctx.font = '16px monospace'
    ctx.fillText(index === 0 ? 'FOLDLINE / 01' : 'FOLDLINE / 02', 27, 465)
  })
}

function cabinet(parent: T.Object3D, x: number, z: number, length: number, orientation = 0) {
  const credenza = group(parent, x, 0, z, orientation)
  box(credenza, deskWood, 0, .381, 0, length, .65, .515, .017)
  box(credenza, deskWood, 0, .74, .0, length + .048, .068, .555, .014)
  box(credenza, ink, 0, .061, -.015, length - .22, .116, .37, .006)
  const count = Math.round(length / .61)
  const doorWidth = length / count
  for (let i = 0; i < count; i++) {
    const axis = (i - (count - 1) / 2) * doorWidth
    box(credenza, i % 3 === 2 ? workSage : deskWood, axis, .393, .266, doorWidth - .023, .594, .041, .012)
    box(credenza, ink, axis + doorWidth * .29, .559, .293, .08, .017, .019, .008)
  }
  contact(credenza, 0, 0, length + .61, 1.0)
  return credenza
}

function rearWall(scene: T.Scene, obstacles: Collider[]) {
  box(scene, greatGreen, -2.27, 1.935, -8.807, 8.87, 3.855, .099).castShadow = false
  const label = brandTexture()
  sign(scene, label, -.99, 2.286, -8.747, 5.38, 2.69)
  for (let i = 0; i < 23; i++) {
    const x = -6.62 + i * .06
    box(scene, deskWood, x, 1.92, -8.73, .028, 3.79, .065)
  }
  const books = cabinet(scene, -2.26, -8.46, 5.84)
  obstacles.push(bounds(-2.26, -8.46, 5.9, .57))
  const spines = [orange, cream, workSage, cork, warmWhite]
  const chance = seededRandom(77)
  for (let i = 0; i < 14; i++) {
    const tall = .12 + chance() * .19
    box(books, spines[i % 5], -2.46 + i * .062, .774 + tall / 2, .02, .053, tall, .184, .004)
  }
  for (let i = 0; i < 5; i++) {
    box(books, spines[(i + 1) % 5], 2.02, .786 + i * .047, .03, .32 - i * .023, .043, .206 + i * .009, .008).rotation.y = .2 + chance() * .2
  }
  plant(books, 2.66, -.015, .57, 1, .774, cream)
  plant(scene, -7.36, -7.63, 1.83, 129, 0, orange)
  plant(scene, 2.88, -7.88, 1.54, 66, 0, cream)
  obstacles.push(bounds(-7.36, -7.63, .82, .82), bounds(2.88, -7.88, .72, .72))
  const panelBack = box(scene, orange, -7.85, 2.5, -8.801, 1.19, 1.68, .08, .025)
  panelBack.castShadow = false
  sign(scene, printTexture(0), -7.85, 2.5, -8.751, 1.101, 1.555)
}

function couch(parent: T.Object3D, x: number, z: number, rotation: number) {
  const sofa = group(parent, x, 0, z, rotation)
  for (const sx of [-1.18, 1.18]) {
    for (const sz of [-.32, .32]) box(sofa, deskWood, sx, .113, sz, .085, .19, .078, .011)
  }
  box(sofa, clothGreen, 0, .312, 0, 2.69, .315, .91, .09)
  box(sofa, clothGreen, 0, .64, -.374, 2.69, .64, .2, .067)
  for (const side of [-1, 1]) {
    box(sofa, clothGreen, side * 1.28, .488, .011, .23, .379, .945, .079)
  }
  for (let i = -1; i <= 1; i++) {
    box(sofa, softSage, i * .778, .458, .072, .765, .17, .722, .068)
    const cushion = box(sofa, softSage, i * .778, .695, -.251, .763, .428, .17, .063)
    cushion.rotation.x = .16
  }
  for (const [px, material, angle] of [[-.97, clothOrange, -.19], [.9, clothPale, .29]] as const) {
    const pillow = box(sofa, material, px, .677, -.097, .35, .36, .139, .064)
    pillow.rotation.set(.2, 0, angle)
  }
  contact(sofa, 0, 0, 3.3, 1.45, .022)
}

function lounge(scene: T.Scene, obstacles: Collider[]) {
  const rug = mapped(textile('#bd8b6e', 9))
  box(scene, rug, 6.58, .008, 2.91, 4.2, .017, 4.06, .007).castShadow = false
  for (const offset of [-1.97, -1.87, 1.87, 1.97]) {
    box(scene, clothPale, 6.58, .018, 2.91 + offset, 4.12, .006, .026).castShadow = false
  }
  couch(scene, 8.46, 2.75, -Math.PI / 2)
  obstacles.push(bounds(8.46, 2.75, .94, 2.72))
  const loungeChair = group(scene, 5.59, 1e-3, 4.14, .42)
  box(loungeChair, clothOrange, 0, .405, .0, .78, .21, .69, .072)
  const loungeBack = box(loungeChair, clothOrange, 0, .688, .302, .8, .51, .167, .054)
  loungeBack.rotation.x = -.19
  for (const x of [-.36, .36]) {
    box(loungeChair, deskWood, x, .298, .011, .051, .518, .59, .014)
    box(loungeChair, deskWood, x, .547, .03, .095, .057, .625, .018)
  }
  contact(loungeChair, 0, .05, 1.25, 1.17, .022)
  obstacles.push(bounds(5.59, 4.14, .88, .82))
  const coffeeTable = group(scene, 6.72, 0, 2.71)
  contact(coffeeTable, 0, 0, 1.97, 1.57, .023)
  cylinder(coffeeTable, deskWood, 0, .415, 0, .68, .68, .088, 32)
  cylinder(coffeeTable, cork, 0, .214, 0, .301, .354, .357, 24)
  const book = box(coffeeTable, cream, .25, .47, -.056, .26, .025, .34, .004)
  book.rotation.y = -.24
  box(coffeeTable, orange, .25, .488, -.056, .257, .012, .335, .004).rotation.y = -.24
  plant(coffeeTable, -.2, .08, .38, 35, .459, warmWhite)
  obstacles.push(bounds(6.72, 2.71, 1.34, 1.34))
  plant(scene, 8.5, 4.78, 1.5, 40, 0, orange)
  obstacles.push(bounds(8.5, 4.78, .75, .75))
  plant(scene, 8.48, .44, 1.64, 39, 0, cream)
  obstacles.push(bounds(8.48, .44, .8, .8))
  const rightWall = group(scene, 9.28, 0, 3.47, -Math.PI / 2)
  box(rightWall, greatGreen, 0, 1.9, -.035, 5.46, 3.79, .12).castShadow = false
  for (const index of [0, 1]) {
    const x = -.64 + index * 1.24
    box(rightWall, deskWood, x, 2.09, .049, 1.06, 1.18, .082, .015)
    sign(rightWall, printTexture(index), x, 2.09, .094, .96, 1.065)
  }
  sign(rightWall, labelTexture('休息区', 'STUDIO LOUNGE'), .37, 3.148, .043, 2.92, .73)
  const lampBase = group(scene, 8.25, 0, 1.02)
  cylinder(lampBase, metal, 0, .044, 0, .217, .217, .085, 24)
  cylinder(lampBase, metal, 0, .9, 0, .022, .026, 1.73, 14)
  cylinder(lampBase, clothPale, 0, 1.688, 0, .157, .289, .286, 30)
  cylinder(lampBase, glowing, 0, 1.547, 0, .271, .271, .009, 30)
  obstacles.push(bounds(8.25, 1.02, .44, .44))
}

function glassPanel(parent: T.Object3D, x: number, width: number) {
  const glass = new T.MeshBasicMaterial({ color: '#c3ddd4', side: T.DoubleSide, opacity: .13, transparent: true, depthWrite: false })
  plane(parent, glass, x, 1.817, 0, width, 3.47)
  const frost = new T.MeshBasicMaterial({ color: '#d3e4d5', side: T.DoubleSide, opacity: .27, transparent: true, depthWrite: false })
  plane(parent, frost, x, 1.49, .005, width, .054)
  plane(parent, frost, x, 1.38, .005, width, .035)
  box(parent, ink, x, 2.568, 0, width, .041, .072)
  box(parent, ink, x, .12, 0, width, .06, .078)
  box(parent, ink, x, 3.549, 0, width, .06, .078)
}

function meetingRoom(scene: T.Scene, obstacles: Collider[]) {
  const xStart = 4.17
  const xEnd = 9.35
  const zFront = -1.73
  const zBack = -8.78
  const front = group(scene, xStart, 0, zFront)
  const width = xEnd - xStart
  // The opening between the first two posts is the room entrance.
  const posts = [0, .79, 2.08, 3.61, width]
  for (const x of posts) box(front, ink, x, 1.8, 0, .056, 3.6, .074)
  for (const [left, right] of [[0, .79], [2.08, 3.61], [3.61, width]]) {
    const span = right - left
    glassPanel(front, left + span / 2, span)
    obstacles.push(bounds(xStart + left + span / 2, zFront, span, .085))
  }
  box(front, ink, width / 2, 3.748, 0, width, .18, .145)
  box(front, deskWood, 1.435, .009, -.01, 1.24, .013, .19, .005)
  box(front, greatGreen, 3.52, 2.598, .006, 1.4, .346, .06, .021)
  sign(front, labelTexture('会议室', 'MEETING ROOM'), 3.695, 2.588, .043, 1.46, .365)
  const side = group(scene, xStart, 0, zFront, Math.PI / 2)
  const depth = zFront - zBack
  const wallPanels = 4
  for (let i = 0; i <= wallPanels; i++) {
    const left = i * depth / wallPanels
    box(side, ink, left, 1.81, 0, .055, 3.62, .075)
    if (i < wallPanels) {
      const span = depth / wallPanels
      glassPanel(side, left + span * .5, span)
    }
  }
  box(side, ink, depth / 2, 3.747, 0, depth, .18, .145)
  obstacles.push(bounds(xStart, (zFront + zBack) / 2, .085, depth))
  box(scene, mapped(textile('#b0aa99', 47)), 6.78, .008, -5.3, 4.93, .015, 6.75, .006).castShadow = false
  const table = group(scene, 6.8, 0, -5)
  contact(table, 0, 0, 2.73, 4.67, .024)
  box(table, deskWood, 0, .75, 0, 1.63, .08, 3.19, .04)
  for (const z of [-.94, .94]) {
    box(table, metal, 0, .34, z, .86, .676, .084, .016)
    box(table, metal, 0, .034, z, 1.23, .052, .141, .016)
  }
  box(table, ink, 0, .796, .18, .107, .019, .345, .008)
  plant(table, 0, .84, .445, 57, .794, cream)
  for (const s of [-1, 1]) {
    for (const z of [-1.07, 0, 1.07]) {
      chair(table, s * 1.275, z, s * Math.PI / 2, clothPale)
      obstacles.push(bounds(6.8 + s * 1.275, -5 + z, .53, .53))
    }
  }
  obstacles.push(bounds(6.8, -5, 1.65, 3.22))
  for (const s of [-1, 1]) {
    box(table, metal, 0, 3.46, s * 1.04, .021, .7, .02).castShadow = false
  }
  box(table, ink, 0, 3.093, 0, .16, .083, 2.77, .03).castShadow = false
  box(table, glowing, 0, 3.05, 0, .09, .012, 2.65, .004).castShadow = false
  box(scene, workSage, 6.78, 1.91, -8.798, 5.13, 3.79, .09).castShadow = false
  box(scene, plaster, 6.79, 1.99, -8.726, 2.61, 1.52, .089, .03)
  box(scene, monitorShell, 6.79, 2.02, -8.66, 2.39, 1.33, .06, .027)
  plane(scene, new T.MeshBasicMaterial({ map: screenTexture(7), toneMapped: false }), 6.79, 2.023, -8.628, 2.28, 1.268)
  cabinet(scene, 6.76, -8.451, 3.75)
  obstacles.push(bounds(6.76, -8.451, 3.8, .57))
  plant(scene, 8.83, -7.94, 1.33, 132, 0, orange)
  obstacles.push(bounds(8.83, -7.94, .6, .6))
}

function windowNook(scene: T.Scene, obstacles: Collider[]) {
  const long = cabinet(scene, -8.87, -.19, 4.87, Math.PI / 2)
  const volumes = [orange, plaster, workSage, cork]
  for (let i = 0; i < 12; i++) {
    box(long, volumes[i % volumes.length], -1.71 + i * .072, .902, .042, .06, .256, .181, .007)
  }
  for (const x of [1.94, .42]) plant(long, x, .06, x > 1 ? .73 : .48, 87 + x, .774, x > 1 ? warmWhite : orange)
  obstacles.push(bounds(-8.87, -.19, .56, 4.96))
  for (const [z, seed] of [[5.6, 6], [-4.49, 9]]) {
    plant(scene, -8.41, z, 1.7, seed, 0, z < 0 ? cream : greatGreen)
    obstacles.push(bounds(-8.41, z, .8, .8))
  }
  const console = cabinet(scene, 8.81, 6.46, 1.34, -Math.PI / 2)
  plant(console, .35, .012, .49, 184, .774, warmWhite)
  obstacles.push(bounds(8.81, 6.46, .56, 1.41))
}

export function createOffice() {
  const scene = new T.Scene()
  scene.background = new T.Color('#d9e2d4')
  scene.fog = new T.Fog('#d9e2d4', 27, 74)
  const obstacles: Collider[] = []
  lights(scene)
  outdoor(scene)
  architecture(scene)
  const workstations = workbenches(scene, obstacles)
  rearWall(scene, obstacles)
  lounge(scene, obstacles)
  meetingRoom(scene, obstacles)
  windowNook(scene, obstacles)
  return { scene, obstacles, workstations }
}
