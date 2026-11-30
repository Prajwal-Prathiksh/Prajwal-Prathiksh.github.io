// Silk Board's six player tokens: realistic vehicle models (see credits.ts) standing on a
// polished brass base with an enamel ring in the player's colour. Used by the 3D table
// (scene.ts), which calls `loadTokens` once while the table is built and `buildToken` per player.
//
// The models live in public/games/silk-board/tokens/<id>.glb: meshopt-compressed, about 20 to
// 40 thousand triangles and 1024 px textures each, normalised to length 1 with the front towards
// +X and the wheels at y = 0. Every token of a design shares its geometry and materials; only
// the ring's material differs per player.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

/** The six token designs, by the vehicle they show. */
export type TokenId = 'auto' | 'bike' | 'convertible' | 'mpv' | 'sedan' | 'bus';
export const TOKEN_IDS: readonly TokenId[] = ['auto', 'bike', 'convertible', 'mpv', 'sedan', 'bus'];

/** Height of the base's top face: vehicles stand on it. */
const BASE_TOP = 0.05;
/** Each vehicle's length on its base (the base is 0.57 across), so they read at a similar size. */
export const TOKEN_LENGTH: Record<TokenId, number> = { auto: 0.5, bike: 0.52, convertible: 0.56, mpv: 0.54, sedan: 0.56, bus: 0.6 };

const models = new Map<TokenId, THREE.Object3D>();
let loading: Promise<void> | null = null;
let baseGeometry: THREE.BufferGeometry | null = null;
let ringGeometry: THREE.BufferGeometry | null = null;
let brass: THREE.MeshStandardMaterial | null = null;
const ringMaterials = new Map<string, THREE.MeshPhysicalMaterial>();

const lathe = (pts: [number, number][], segs = 40) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-4), y)), segs);

/**
 * Loads the six models, once; later calls return the same promise. A model that fails to load
 * leaves its token as a bare base, so a missing file never stops the game.
 */
export function loadTokens(): Promise<void> {
  loading ??= (async () => {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    await Promise.all(TOKEN_IDS.map(async (id) => {
      try {
        const gltf = await loader.loadAsync(`/games/silk-board/tokens/${id}.glb`);
        const model = gltf.scene;
        model.scale.setScalar(TOKEN_LENGTH[id]);
        model.position.y = BASE_TOP;
        model.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; }
        });
        models.set(id, model);
      } catch (e) {
        console.warn(`Silk Board: token ${id} did not load`, e);
      }
    }));
  })();
  return loading;
}

function base(): { geo: THREE.BufferGeometry; ring: THREE.BufferGeometry; brass: THREE.MeshStandardMaterial } {
  baseGeometry ??= lathe([
    [0, 0], [0.272, 0], [0.285, 0.008], [0.285, 0.029], [0.277, 0.038],
    [0.272, 0.047], [0.267, 0.0505], [0.261, 0.05], [0.257, 0.046], [0.13, 0.046], [0.126, 0.05], [0, 0.05],
  ]);
  ringGeometry ??= lathe([[0.257, 0.0465], [0.2555, 0.0492], [0.24, 0.05], [0.14, 0.05], [0.1305, 0.0492], [0.129, 0.0465]]);
  brass ??= new THREE.MeshStandardMaterial({ color: 0xd8a94e, metalness: 1, roughness: 0.24, envMapIntensity: 1.15 });
  return { geo: baseGeometry, ring: ringGeometry, brass };
}

/** The enamel ring material for one player colour, cached by colour. */
function ringMaterial(colour: string): THREE.MeshPhysicalMaterial {
  let m = ringMaterials.get(colour);
  if (!m) {
    m = new THREE.MeshPhysicalMaterial({ color: colour, roughness: 0.32, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 0.45 });
    ringMaterials.set(colour, m);
  }
  return m;
}

/**
 * A new token for a player: the vehicle on its brass base, front towards +X, standing on y = 0
 * and centred on the origin (0.57 across). `ring` is the player's colour (CSS). Call after
 * `loadTokens` has settled; before that, or if the model failed, the base stands alone.
 */
export function buildToken(id: TokenId, ring: string): THREE.Group {
  const b = base(), group = new THREE.Group();
  group.name = `token-${id}`;
  for (const [geo, mat] of [[b.geo, b.brass], [b.ring, ringMaterial(ring)]] as const) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  const model = models.get(id);
  // clone() shares geometries and materials with the loaded model.
  if (model) group.add(model.clone());
  return group;
}
