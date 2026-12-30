import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(new URL('.', import.meta.url).pathname, '../AI-Avatars/VRM')
const excluded = new Set(['02_Claude_V3.vrm', '10_豆包_V2.vrm'])
const required = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
]

function glbJson(file) {
  const bytes = fs.readFileSync(file)
  if (bytes.readUInt32LE(0) !== 0x46546c67) throw new Error(`Not a GLB: ${file}`)
  const length = bytes.readUInt32LE(8)
  let offset = 12
  while (offset < length) {
    const chunkLength = bytes.readUInt32LE(offset)
    const chunkType = bytes.readUInt32LE(offset + 4)
    offset += 8
    if (chunkType === 0x4e4f534a) return JSON.parse(bytes.subarray(offset, offset + chunkLength).toString('utf8').trim())
    offset += chunkLength
  }
  throw new Error(`GLB JSON chunk missing: ${file}`)
}

function multiply(a, b) {
  const out = new Array(16).fill(0)
  for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++)
    for (let k = 0; k < 4; k++) out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k]
  return out
}

function nodeMatrix(node) {
  const [x, y, z] = node.translation ?? [0, 0, 0]
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1]
  const [sx, sy, sz] = node.scale ?? [1, 1, 1]
  const xx = qx * qx, yy = qy * qy, zz = qz * qz
  const xy = qx * qy, xz = qx * qz, yz = qy * qz
  const wx = qw * qx, wy = qw * qy, wz = qw * qz
  return [
    (1 - 2 * (yy + zz)) * sx, (2 * (xy + wz)) * sx, (2 * (xz - wy)) * sx, 0,
    (2 * (xy - wz)) * sy, (1 - 2 * (xx + zz)) * sy, (2 * (yz + wx)) * sy, 0,
    (2 * (xz + wy)) * sz, (2 * (yz - wx)) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    x, y, z, 1,
  ]
}

function audit(file) {
  const json = glbJson(file)
  const nodes = json.nodes ?? []
  const parents = new Map()
  nodes.forEach((node, index) => (node.children ?? []).forEach(child => parents.set(child, index)))
  const world = new Array(nodes.length)
  const resolve = index => {
    if (world[index]) return world[index]
    const local = nodeMatrix(nodes[index])
    world[index] = parents.has(index) ? multiply(resolve(parents.get(index)), local) : local
    return world[index]
  }
  const humanBones = json.extensions?.VRMC_vrm?.humanoid?.humanBones ?? {}
  const boneNode = name => humanBones[name]?.node
  const position = name => {
    const matrix = resolve(boneNode(name))
    return [matrix[12], matrix[13], matrix[14]]
  }
  const distance = (a, b) => Math.hypot(...position(a).map((value, i) => value - position(b)[i]))
  const missing = required.filter(name => boneNode(name) === undefined)
  return {
    file: path.basename(file),
    specVersion: json.extensions?.VRMC_vrm?.specVersion ?? 'unknown',
    nodes: nodes.length,
    meshes: (json.meshes ?? []).length,
    humanoidBones: Object.keys(humanBones).length,
    missing,
    fingerBones: Object.keys(humanBones).filter(name => /finger|thumb|index|middle|ring|little/i.test(name)),
    armLengths: {
      leftUpperArm: Number(distance('leftShoulder', 'leftUpperArm').toFixed(4)),
      leftForearm: Number(distance('leftUpperArm', 'leftLowerArm').toFixed(4)),
      rightUpperArm: Number(distance('rightShoulder', 'rightUpperArm').toFixed(4)),
      rightForearm: Number(distance('rightUpperArm', 'rightLowerArm').toFixed(4)),
    },
  }
}

const files = fs.readdirSync(root).filter(name => name.endsWith('.vrm') && !excluded.has(name)).sort()
const results = files.map(name => audit(path.join(root, name)))
console.log(JSON.stringify({ excluded: [...excluded], required, results }, null, 2))
if (results.some(result => result.missing.length)) process.exitCode = 1
