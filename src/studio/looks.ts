import * as T from 'three'

// Local wardrobe for the same original fitting dummy. Do not recolor imported VRMs.
export function wardrobe(root: T.Group) {
  const head = root.getObjectByName('Head')!
  const glasses = new T.Group()
  const rim = new T.MeshStandardMaterial({ color: 0x4d3930, metalness: 0.3, roughness: 0.52 })
  for (const sign of [-1, 1]) {
    const ring = new T.Mesh(new T.TorusGeometry(0.049, 0.0034, 8, 36), rim)
    ring.position.set(sign * 0.06, -0.012, 0.136)
    ring.rotation.y = sign * 0.22
    ring.scale.y = 0.89
    glasses.add(ring)
    const temple = new T.Mesh(new T.BoxGeometry(0.005, 0.005, 0.091), rim)
    temple.position.set(sign * 0.129, -0.003, 0.084)
    temple.rotation.y = sign * -0.51
    glasses.add(temple)
  }
  const bridge = new T.Mesh(new T.BoxGeometry(0.027, 0.005, 0.005), rim)
  bridge.position.set(0, 0, 0.146)
  glasses.add(bridge)
  head.add(glasses)
  const bow = new T.Group()
  const velvet = new T.MeshStandardMaterial({ color: 0xef7958, roughness: 0.7 })
  for (const sign of [-1, 1]) {
    const loop = new T.Mesh(new T.SphereGeometry(1, 16, 12), velvet)
    loop.position.x = sign * 0.031
    loop.scale.set(0.037, 0.024, 0.015)
    loop.rotation.z = sign * 0.25
    bow.add(loop)
  }
  const knot = new T.Mesh(new T.SphereGeometry(0.017, 16, 8), new T.MeshStandardMaterial({ color: 0xfed476 }))
  knot.position.z = 0.009
  bow.add(knot)
  bow.position.set(0.12, 0.132, 0.084)
  bow.rotation.set(-0.25, 0.39, -0.6)
  head.add(bow)
  const coat = [0x71bba3, 0x3d806d, 0x8acbb1, 0x264f46, 0x386359, 0x427166, 0x203b35]
  const hair = [0x273e3b, 0x355851, 0x20332f, 0x487067, 0x426c63, 0x76ad9c]
  const dyes = new Map<T.Color, number>()
  root.traverse((mesh) => {
    if (mesh instanceof T.Mesh && mesh.material.color) {
      const color = mesh.material.color as T.Color
      if (coat.includes(color.getHex()) || hair.includes(color.getHex())) dyes.set(color, color.getHex())
    }
  })
  const hues = [
    [0, 0],
    [165, 210],
    [18, 21],
    [258, 262],
    [215, 211],
    [200, 239],
    [280, 320],
    [183, 13],
    [230, 271],
    [355, 7],
    [36, 28],
  ]
  return (id: number) => {
    const [fabric, hairHue] = hues[id]
    dyes.forEach((hex, color) => {
      color.setHex(hex)
      if (!id) return
      const { s, l } = color.getHSL({ h: 0, s: 0, l: 0 })
      const chroma = id === 5 ? 0.025 : Math.min(0.8, s * 1.35)
      if (coat.includes(hex)) color.setHSL(fabric / 360, chroma, l)
      else
        color.setHSL(
          hairHue / 360,
          chroma,
          l * (1 + [0, 0.25, 1.3, 0.8, 0.2, 0, 0.5, 0.2, 0.4, 1.15, 0.6][id]),
        )
    })
    glasses.visible = [1, 4, 5, 7, 9].includes(id)
    bow.visible = [2, 3, 6, 9, 10].includes(id)
  }
}
