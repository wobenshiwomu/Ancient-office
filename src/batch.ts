import * as T from 'three'

export type BatchSkipReason = 'instanced' | 'skinned' | 'array-material' | 'transparent' | 'invisible' | 'no-batch'

export type BatchGroupReport = {
  geometryId: number
  materialId: number
  castShadow: boolean
  receiveShadow: boolean
  count: number
  batched: boolean
}

export type BatchFurnitureReport = {
  /** Meshes considered during the scene traversal. */
  meshCount: number
  /** Meshes that passed all batching guards and entered a group. */
  eligibleMeshCount: number
  /** Per-mesh exclusion counts. Each excluded mesh has one reason. */
  skipped: Record<BatchSkipReason, number>
  /** Number of geometry/material/shadow groups before the minimum-size filter. */
  groupCount: number
  /** Number of groups converted to InstancedMesh objects. */
  batchedGroupCount: number
  /** Number of source meshes removed and represented by InstancedMesh objects. */
  batchedMeshCount: number
  /** Eligible meshes left as individual objects because their group has fewer than three members. */
  unbatchedMeshCount: number
  groups: BatchGroupReport[]
}

const emptySkipped = (): Record<BatchSkipReason, number> => ({
  instanced: 0,
  skinned: 0,
  'array-material': 0,
  transparent: 0,
  invisible: 0,
  'no-batch': 0,
})

function materialId(node: T.Mesh): number {
  return (node.material as T.Material).id
}

function skipReason(node: T.Mesh): BatchSkipReason | undefined {
  if (node instanceof T.InstancedMesh) return 'instanced'
  if (node instanceof T.SkinnedMesh) return 'skinned'
  if (Array.isArray(node.material)) return 'array-material'
  if (node.material.transparent) return 'transparent'
  if (!node.visible) return 'invisible'
  for (let parent: T.Object3D | null = node; parent; parent = parent.parent) {
    if (parent.userData.noBatch) return 'no-batch'
  }
  return undefined
}

// Preserve individual screens and transparent surfaces. Batch repeated static
// shapes (keycaps, wood slats, chair parts) in world space for the GPU.
export function batchFurniture(scene: T.Scene): BatchFurnitureReport {
  scene.updateMatrixWorld(true)
  const groups = new Map<string, T.Mesh[]>()
  const skipped = emptySkipped()
  let meshCount = 0
  let eligibleMeshCount = 0
  scene.traverse(node => {
    if (!(node instanceof T.Mesh)) return
    meshCount++
    const reason = skipReason(node)
    if (reason) {
      skipped[reason]++
      return
    }
    eligibleMeshCount++
    const key = [node.geometry.id, materialId(node), node.castShadow, node.receiveShadow].join('/')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(node)
  })

  const groupReports: BatchGroupReport[] = []
  let batchedGroupCount = 0
  let batchedMeshCount = 0
  for (const meshes of groups.values()) {
    const first = meshes[0]
    const batched = meshes.length >= 3
    groupReports.push({
      geometryId: first.geometry.id,
      materialId: materialId(first),
      castShadow: first.castShadow,
      receiveShadow: first.receiveShadow,
      count: meshes.length,
      batched,
    })
    if (!batched) continue
    const batch = new T.InstancedMesh(first.geometry, first.material, meshes.length)
    batch.castShadow = first.castShadow
    batch.receiveShadow = first.receiveShadow
    meshes.forEach((mesh, i) => {
      batch.setMatrixAt(i, mesh.matrixWorld)
      mesh.removeFromParent()
    })
    scene.add(batch)
    batchedGroupCount++
    batchedMeshCount += meshes.length
  }

  return {
    meshCount,
    eligibleMeshCount,
    skipped,
    groupCount: groupReports.length,
    batchedGroupCount,
    batchedMeshCount,
    unbatchedMeshCount: eligibleMeshCount - batchedMeshCount,
    groups: groupReports,
  }
}
