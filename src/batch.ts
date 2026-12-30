import * as T from 'three'

// Preserve individual screens and transparent surfaces. Batch repeated static
// shapes (keycaps, wood slats, chair parts) in world space for the GPU.
export function batchFurniture(scene: T.Scene) {
  scene.updateMatrixWorld(true)
  const groups = new Map<string, T.Mesh[]>()
  scene.traverse(node => {
    if (!(node instanceof T.Mesh) || node instanceof T.InstancedMesh || node instanceof T.SkinnedMesh ||
        Array.isArray(node.material) || node.material.transparent || !node.visible) return
    for (let p: T.Object3D | null = node; p; p = p.parent) {
      if (p.userData.noBatch) return
    }
    const key = [node.geometry.id, node.material.id, node.castShadow, node.receiveShadow].join('/')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(node)
  })
  for (const meshes of groups.values()) {
    if (meshes.length < 3) continue
    const first = meshes[0]
    const batch = new T.InstancedMesh(first.geometry, first.material, meshes.length)
    batch.castShadow = first.castShadow
    batch.receiveShadow = first.receiveShadow
    meshes.forEach((mesh, i) => {
      batch.setMatrixAt(i, mesh.matrixWorld)
      mesh.removeFromParent()
    })
    scene.add(batch)
  }
}
