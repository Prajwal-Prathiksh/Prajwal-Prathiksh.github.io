// Browser side of tools/pieces.mjs: studio pictures of every token in every player colour, for
// the page's 2D chips. Styled like a product shot of a die-cast figurine: three-quarter front view
// from slightly above, a chrome-rimmed stand whose glossy enamel top (in the player's colour)
// reflects the vehicle, warm key light and cool rim light, on a transparent background.
//
// Sets `window.shots` to { 'auto-green': <PNG data URL>, ... } and `window.done` when finished.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { PLAYER_COLOURS, TOKENS } from '../colours';

/** Each vehicle's length on its base (the base is 0.57 across), so the six read at a similar size. */
const TOKEN_LENGTH: Record<(typeof TOKENS)[number], number> = { auto: 0.5, bike: 0.52, convertible: 0.56, mpv: 0.54, sedan: 0.56, bus: 0.6 };

/** Render size in pixels; tools/pieces.mjs trims and scales the result down. */
const S = 900;
/** Height of the stand's top face, where the vehicle's wheels rest. */
const TOP = 0.05;
const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, stencil: true });
r.setSize(S, S); r.setPixelRatio(1); r.setClearColor(0, 0);
r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 1.0;
r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(r.domElement);
const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.02).texture;
scene.environmentIntensity = 0.9;
scene.add(new THREE.HemisphereLight(0xfff6ea, 0x2a2018, 0.55));
const key = new THREE.DirectionalLight(0xfff0dc, 2.6); key.position.set(-2.5, 4, 3); key.castShadow = true;
key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 4; key.shadow.bias = -0.0003;
Object.assign(key.shadow.camera, { left: -0.6, right: 0.6, top: 0.6, bottom: -0.6, near: 1, far: 10 });
scene.add(key);
const rim = new THREE.DirectionalLight(0xcfe0ff, 1.6); rim.position.set(2, 2, -3); scene.add(rim);
const fill = new THREE.DirectionalLight(0xffffff, 0.5); fill.position.set(3, 1.5, 2); scene.add(fill);

const lathe = (pts: number[][], segs = 96) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), segs);
const chrome = new THREE.MeshStandardMaterial({ color: 0xe6e8ea, metalness: 1, roughness: 0.12 });
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const cam = new THREE.PerspectiveCamera(22, 1, 0.05, 20);
const shots: Record<string, string> = {};

/** A soft contact shadow under the stand. */
function contactShadow(): THREE.Mesh {
  const sc = document.createElement('canvas'); sc.width = sc.height = 128;
  const g = sc.getContext('2d')!, grad = g.createRadialGradient(64, 64, 30, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,.5)'); grad.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.75).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false }));
  shadow.position.y = -0.002; shadow.renderOrder = -1;
  return shadow;
}

for (const id of TOKENS) {
  const group = new THREE.Group();
  // The rim is an open ring: a solid top would hide the reflection drawn below the enamel.
  const rimMesh = new THREE.Mesh(lathe([[0.255, 0], [0.272, 0], [0.285, 0.01], [0.285, 0.036], [0.276, 0.046], [0.262, 0.05], [0.256, 0.049], [0.255, 0]]), chrome);
  rimMesh.castShadow = rimMesh.receiveShadow = true;
  group.add(rimMesh);
  // The enamel's opaque, deep layer; it also marks (in the stencil) where the reflection may show.
  const discMat = new THREE.MeshStandardMaterial({
    roughness: 0.3, metalness: 0.1, depthWrite: false, stencilWrite: true, stencilRef: 1, stencilZPass: THREE.ReplaceStencilOp,
  });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.258, 96).rotateX(-Math.PI / 2), discMat);
  disc.position.y = TOP + 0.0006; disc.renderOrder = 1;
  group.add(disc);
  const gltf = await loader.loadAsync(`/games/silk-board/tokens/${id}.glb`);
  const model = gltf.scene;
  model.scale.setScalar(TOKEN_LENGTH[id as (typeof TOKENS)[number]]);
  model.position.y = TOP;
  model.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = m.receiveShadow = true; });
  group.add(model);
  // The vehicle mirrored below the stand's top, drawn only inside the enamel.
  const mirror = model.clone(true);
  mirror.scale.y *= -1;
  mirror.position.y = TOP;
  mirror.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = false;
    m.renderOrder = 2;
    const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((mat) => {
      const c = mat.clone();
      Object.assign(c, { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc, side: THREE.DoubleSide, transparent: true, opacity: 0.3 });
      (c as THREE.MeshStandardMaterial).color?.multiplyScalar(0.7);
      return c;
    });
    m.material = mats.length === 1 ? mats[0] : mats;
  });
  group.add(mirror);
  // Glossy enamel over the reflection: tinted and partly see-through, so the vehicle shows in it.
  const enamelMat = new THREE.MeshPhysicalMaterial({
    roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.02, transparent: true, opacity: 0.4, depthWrite: false, envMapIntensity: 0.6,
  });
  const enamel = new THREE.Mesh(new THREE.CircleGeometry(0.258, 96).rotateX(-Math.PI / 2), enamelMat);
  enamel.position.y = TOP + 0.001; enamel.renderOrder = 3; enamel.receiveShadow = true;
  group.add(enamel);
  group.add(contactShadow());
  // Front (+X) towards the viewer's lower left, as in a product shot.
  group.rotation.y = -2.2;
  scene.add(group);
  const c = new THREE.Vector3(0, 0.15, 0);
  const d = 2.15, e = 0.5;
  cam.position.set(0, c.y + d * Math.sin(e), d * Math.cos(e));
  cam.lookAt(c);
  for (const colour of PLAYER_COLOURS) {
    discMat.color.set(colour.enamel).multiplyScalar(0.8);
    enamelMat.color.set(colour.enamel);
    r.render(scene, cam);
    shots[`${id}-${colour.id}`] = r.domElement.toDataURL('image/png');
  }
  scene.remove(group);
}
Object.assign(window, { shots, done: true });
