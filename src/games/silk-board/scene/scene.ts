// Silk Board's 3D table: the board on its marble plinth, the tokens, buildings, owner plates and
// token pins (markers.ts), dice and card decks, the camera, and picking. The page owns the game; it tells the scene what the
// state looks like (`setBoard`, `place`) and asks it to animate (`hop`, `throwDice`, `drawCard`),
// awaiting each animation before it moves on.
//
// Speed: the scene renders only when something changes (a drag, a tween, a highlight easing);
// an idle board draws nothing. Shadows are redrawn only on frames where something casting one moved.
// Buildings and card stacks are instanced; tokens are merged per material.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { KIND, K, MAX_FLATS, MAX_TOWERS, TOWER } from '../board';
import { DAY, NIGHT, RELIEF, drawBoardFace, valueNoise, drawCardBack, drawDieFace, drawLabels, drawPlaque } from './board-face';
import { BoardLabels, type LabelMode } from './labels';
import { BOARD, CARD_D, CARD_W, FRAMES, PILES, bandSpot, spaceAt, tokenSpot } from './layout';
import { TOKEN_IDS, buildToken, loadTokens, type TokenId } from './tokens';
import { PLAYER_COLOURS } from '../colours';
import { Markers } from './markers';
import { Gestures } from './gestures';

const V3 = THREE.Vector3;
/** Tokens are modelled about 0.5 units long; this sizes them to the spaces (0.82 wide). */
const TOKEN_SCALE = 1.3;
/** A die's edge: about a twelfth of the board's centre, so the pips can be counted on a phone. */
const DIE = 0.8;
/** Where the two dice come to rest, between the plaque and the card piles; each throw lands within `DIE_SPREAD` of it. */
const DIE_REST = [{ x: -0.55, z: 0.3 }, { x: 0.55, z: 0.42 }] as const;
const DIE_SPREAD = 0.12;
/**
 * Upright screens: the home view's angle from overhead (radians) and the half-width it fits
 * across the screen. The board is 10 across and its frame 11; fitting a little inside the plinth
 * (12.3) gives the board the narrow screen's width, and the steeper view spends the spare height
 * on depth instead of empty table.
 */
const POLAR_TALL = 0.24, FIT_TALL = 5.2;
/**
 * Wide screens: the home view's angle from overhead (radians). A steeper slant fits a wider board
 * into a short screen, but squashes the far row until its names are hard to read.
 */
const POLAR_WIDE = 0.56;

/** Easing curves, progress 0–1 in and out. */
export const ease = {
  inOut: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outQuart: (t: number) => 1 - Math.pow(1 - t, 4),
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  linear: (t: number) => t,
};

interface Tween {
  t0: number; dur: number; fn: (k: number, raw: number) => void; e: (t: number) => number; res: () => void;
  /** Whether it moves something that casts a shadow, so the shadow map must be redrawn while it runs. */
  casts: boolean;
}

/** A camera pose around `target`: distance, polar and azimuth angles, and a screen offset (fractions of the canvas). */
interface Pose { target: THREE.Vector3; r: number; polar: number; az: number; sx: number; sy: number }

/** How the picture's resolution is chosen: adapting to the frame rate, always full, or low for speed. */
export type Quality = 'auto' | 'sharp' | 'fast';

/** Screen space the page's overlays cover, in CSS pixels; the home view fits the board between them. */
export interface Insets { top: number; bottom: number; left?: number; right?: number }

/** Per-frame cost, for profiling: the last frame and an exponential average, in milliseconds of CPU time. */
export interface FrameStats {
  frames: number; lastMs: number; avgMs: number; calls: number; triangles: number;
  /** The render resolution in device pixels per CSS pixel, as adaptive quality has set it. */
  pixelRatio: number;
  /** The display's refresh rate as measured from frame timing (60 until measured). */
  hz: number;
}

/** Refresh rates displays commonly run at; a measured frame period snaps to the nearest. */
const RATES = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 240];
/**
 * Most device pixels a GPU that is not known to be fast starts with: about a 1440 × 900 screen
 * at 2×. Fast GPUs start at the screen's full resolution. Either way adaptive quality then
 * follows the frame times.
 */
const START_PIXELS = 5.5e6;

/**
 * GPUs fast enough to draw the table at the screen's full native resolution: every Apple GPU
 * (iPhone, iPad, Mac; Safari reports "Apple GPU"), discrete NVIDIA and AMD, Intel Arc and Xe
 * and the integrated graphics of Intel's 2023+ laptop chips, Qualcomm Adreno 7xx and newer, Arm
 * Immortalis. Matched against WebGL's unmasked renderer string.
 */
const FAST_GPU = /apple|nvidia|geforce|quadro|rtx|radeon|\bamd\b|intel.*\b(arc|xe)\b|iris.*xe|intel.*graphics \((arl|mtl|lnl|ptl)\)|adreno.*\b([7-9]\d\d)\b|immortalis/i;

/** The GPU's name as WebGL reports it, or '' when the browser hides it. */
function gpuName(r: THREE.WebGLRenderer): string {
  const gl = r.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
}
/** Lowest render scale adaptive quality goes to: a softer picture beats a stuttering one. */
const MIN_SCALE = 0.75;

interface Piece { holder: THREE.Group; body: THREE.Group; at: number }

/** Creates the scene on `canvas`. Call `ready` before anything else; it draws the board face. */
export class BoardScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly stats: FrameStats = { frames: 0, lastMs: 0, avgMs: 0, calls: 0, triangles: 0, pixelRatio: 1, hz: 60 };
  /** Milliseconds each part of building the table took, for profiling. */
  readonly timings: Record<string, number> = {};
  /** Called when a space is tapped or clicked (not dragged), with the pointer position. */
  onPick: (i: number, x: number, y: number) => void = () => {};
  /**
   * Called after each frame the scene draws, with the frame's start time and the CPU time the
   * scene spent on it (ms). Null when nobody is watching, so frames cost nothing extra.
   */
  onFrame: ((now: number, cpuMs: number) => void) | null = null;
  /** Called when the camera leaves or returns to its home view. */
  onViewChange: (home: boolean) => void = () => {};

  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.5, 400);
  /** Moving the view by hand (touch, mouse, touchpad); see gestures.ts. */
  private gestures: Gestures;
  /** The point the camera orbits and looks at. */
  private camTarget = new V3();
  private tweens = new Set<Tween>();
  private running = false;
  /** False until `ready` has compiled and uploaded everything: no frame is drawn before. */
  private booted = false;
  private shadowsDirty = true;
  private faceMat: THREE.MeshStandardMaterial;
  private pieces: Piece[] = [];
  private houses!: THREE.InstancedMesh;
  private towers!: THREE.InstancedMesh;
  private markers!: Markers;
  private dice: THREE.Mesh[] = [];
  private hl: THREE.Mesh;
  private hlGoal = { x: 0, z: 0, sx: 1, sz: 1, o: 0 };
  private home!: Pose;
  private saved: Pose | null = null;
  private focused = -1;
  private camGen = 0;
  private camAnimating = false;
  private atHome = true;
  private view = { sx: 0, sy: 0 };
  private width = 1;
  private height = 1;
  private insets: Insets = { top: 64, bottom: 100 };
  /** The home pose changed while the camera was gliding; it moves there when the glide ends. */
  private homeMoved = false;
  /** Set while `reframe` resizes: the camera stays where it is, for the glide to start from. */
  private holdView = false;
  private maxAniso: number;
  private lastFlats = new Uint8Array(40);
  private hoverIndex = -1;
  private pickDown: { x: number; y: number } | null = null;
  private deckCards: THREE.InstancedMesh[] = [];
  private flyCard: THREE.Mesh;
  /** Highest render scale allowed: the screen's native one on a fast GPU (up to 3×), else at most 2×. */
  private dprCap: number;
  /** The GPU's name, and whether it is one known to handle full native resolution. */
  readonly gpu: { name: string; fast: boolean };
  /** Adaptive quality: frame intervals of the current window, the fastest steady period seen, when resolution last changed. */
  private q = { samples: [] as number[], period: 1000 / 60, changedAt: 0, lastAt: 0, prevDrawn: false };

  /** True for the night table (the site's dark theme). */
  private night: boolean;

  /** The names, prices and icons on the spaces, which can turn to face the camera. */
  private labels: BoardLabels;

  /**
   * `night` picks the dark table: black granite and ebony, a slate-blue board, lamplight.
   * `labelMode` says whether the spaces' labels stay as printed or turn to face the camera.
   */
  constructor(private canvas: HTMLCanvasElement, night = false, labelMode: LabelMode = 'face') {
    this.night = night;
    this.labels = new BoardLabels(labelMode, 0);
    let t = performance.now();
    const mark = (name: string) => { const now = performance.now(); this.timings[name] = now - t; t = now; };
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    const name = gpuName(r);
    this.gpu = { name, fast: FAST_GPU.test(name) };
    this.dprCap = Math.min(window.devicePixelRatio || 1, this.gpu.fast ? 3 : 2);
    r.setPixelRatio(this.dprCap);
    r.setClearColor(0x000000, 0);
    r.outputColorSpace = THREE.SRGBColorSpace;
    // Neutral keeps the paper cream and the ink dark; filmic curves grey them and cost text contrast.
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = false;
    this.maxAniso = r.capabilities.getMaxAnisotropy();
    mark('renderer');

    this.gestures = new Gestures(canvas, {
      read: () => this.readCam(),
      apply: (o) => { this.applyCam({ ...o, sx: this.view.sx, sy: this.view.sy }); this.camTarget.copy(o.target); this.camera.updateMatrixWorld(); },
      ground: (x, y) => {
        const r = this.canvas.getBoundingClientRect();
        this.ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
        const hit = new V3();
        return this.ray.ray.intersectPlane(this.plane, hit) ? hit : null;
      },
    });
    // The view leaves home only when a hand actually moves it: a tap keeps it home, so later
    // layout changes still re-frame the board.
    this.gestures.onMove = () => { this.setHome(false); this.invalidate(); };

    this.addLights();
    this.addTable();
    mark('table');
    // Matte paper: a glossy face throws glare across the names, and a clear coat on the whole
    // board would double its shading cost on large screens.
    this.faceMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.66, envMapIntensity: 0.25 });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(BOARD, BOARD).rotateX(-Math.PI / 2), this.faceMat);
    face.receiveShadow = true;
    this.scene.add(face);
    this.scene.add(this.labels.mesh);
    this.addDecks();
    this.addPlaque();
    this.addDice();
    this.addBuildingsAndMarks();
    mark('pieces');
    this.hl = this.addHighlight();
    this.flyCard = new THREE.Mesh(new RoundedBoxGeometry(CARD_W, 0.014, CARD_D, 1, 0.004), this.deckCards[0].material);
    this.flyCard.visible = false;
    this.flyCard.castShadow = true;
    this.scene.add(this.flyCard);

    this.bindPointer();
    canvas.addEventListener('webglcontextrestored', () => void this.reprint());
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    mark('camera');
  }

  /** Counts theme requests: a switch still drawing gives up once a newer request has come. */
  private themeGen = 0;
  /** The theme switch in progress, if any. */
  private themeSwitch: { night: boolean; done: Promise<void> } | null = null;

  /**
   * Switches between the day and night tables: stone, wood, lights, board face, card backs and
   * dice all change, not just their colours. The new artwork is drawn over several tasks, so the
   * page keeps answering, then everything changes together in one frame. The latest request
   * wins: asking for the current table cancels a switch away from it.
   */
  setTheme(night: boolean): Promise<void> {
    if (this.themeSwitch?.night === night) return this.themeSwitch.done;
    const gen = ++this.themeGen;
    this.themeSwitch = null;
    if (night === this.night) return Promise.resolve();
    const done = this.switchTheme(night, () => gen !== this.themeGen);
    this.themeSwitch = { night, done };
    return done;
  }

  private async switchTheme(night: boolean, stale: () => boolean) {
    if (!this.tableTextures.has(night)) {
      this.tableTextures.set(night, this.makeTableTextures(night));
      await nextTask();
      if (stale()) return;
    }
    if (!(await this.drawPrinted(night, nextTask, stale))) return;
    this.themeSwitch = null;
    this.night = night;
    this.applyTableTheme();
    this.shadowsDirty = true;
    this.invalidate();
  }

  /**
   * Draws the printed textures (after the page's fonts load), compiles every shader and uploads
   * every texture, then draws the first frame. No frame is drawn before this resolves.
   */
  async ready(): Promise<void> {
    // Started first so the models download and decode while the board is drawn and compiled.
    const tokens = loadTokens();
    // Each step of building runs in its own task, so the setup screen behind the loading table
    // keeps answering taps.
    await nextTask();
    let t = performance.now();
    this.makeEnvironment();
    this.timings.environment = performance.now() - t;
    t = performance.now();
    this.applyTableTheme();
    this.timings.theme = performance.now() - t;
    await nextTask();
    const t0 = performance.now();
    await this.drawPrinted(this.night, nextTask);
    await nextTask();
    this.emboss();
    this.faceMs = performance.now() - t0;
    this.timings.face = this.faceMs;
    // Everything that can appear during a game is shown for the warm-up: the flying card, one of
    // each building and owner mark, and every token (inside the plinth, where nothing can see
    // them). Compiled lazily instead, the first frame showing them would freeze for whole seconds.
    const hidden = this.showHidden();
    t = performance.now();
    // Parallel compilation (KHR_parallel_shader_compile) runs on the driver's threads while the
    // tokens finish loading; the main thread stays free.
    await this.renderer.compileAsync(this.scene, this.camera);
    this.timings.compile = performance.now() - t;
    // One real frame uploads the board's textures and builds the shadow pass's programs, which
    // compileAsync does not cover; the tokens' shadows then reuse them.
    t = performance.now();
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
    this.timings.boardFrame = performance.now() - t;
    await nextTask();
    t = performance.now();
    await tokens;
    this.timings.tokens = performance.now() - t;
    const all = new THREE.Group();
    TOKEN_IDS.forEach((id, k) => all.add(buildToken(id, PLAYER_COLOURS[k].hex)));
    all.position.y = -0.6;
    all.traverse((o) => { o.frustumCulled = false; });
    this.scene.add(all);
    t = performance.now();
    await this.renderer.compileAsync(this.scene, this.camera);
    this.timings.compileTokens = performance.now() - t;
    // The tokens' textures, one model per task.
    t = performance.now();
    for (const model of all.children) {
      model.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        for (const mat of Array.isArray(m) ? m : m ? [m] : []) for (const v of Object.values(mat)) if (v instanceof THREE.Texture) this.renderer.initTexture(v);
      });
      await nextTask();
    }
    this.timings.tokenTextures = performance.now() - t;
    t = performance.now();
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
    this.timings.firstFrame = performance.now() - t;
    this.scene.remove(all);
    hidden();
    this.booted = true;
    this.shadowsDirty = true;
    this.invalidate();
  }

  /**
   * Makes the normally hidden meshes drawable (one instance each) for a warm-up; returns the
   * function that hides them again.
   */
  private showHidden(): () => void {
    const hidden = [this.flyCard, this.houses, this.towers, ...this.markers.meshes()].filter((o) => !o.visible || (o as THREE.InstancedMesh).count === 0);
    const counts = hidden.map((o) => (o as THREE.InstancedMesh).count);
    for (const o of hidden) { o.visible = true; if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).count = 1; }
    return () => hidden.forEach((o, k) => { if (o === this.flyCard) o.visible = false; if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).count = counts[k]; });
  }

  /**
   * Compiles the shaders of everything that can appear. `ready` has already done so for the
   * table as built; this covers programs that depend on what the page set up since (the
   * players' tokens and colours), and costs nothing when there are none.
   */
  async warm() {
    const restore = this.showHidden();
    await this.renderer.compileAsync(this.scene, this.camera);
    restore();
    this.invalidate();
  }
  /** Milliseconds the board face took to draw, for profiling. */
  faceMs = 0;

  // ---------------------------------------------------------------- building the table

  private lights!: { hemi: THREE.HemisphereLight; sun: THREE.DirectionalLight; rim: THREE.DirectionalLight };

  private addLights() {
    const hemi = new THREE.HemisphereLight();
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    // 2048 keeps token shadows crisp at every screen size; slower GPUs on small screens get a
    // quarter of it. A 4096 map looks no sharper on this soft-shadowed table, but it is redrawn
    // on every frame something moves, and costs integrated GPUs whole frames.
    const big = Math.min(window.innerWidth, window.innerHeight) > 700;
    const size = this.gpu.fast || big ? 2048 : 1024;
    sun.shadow.mapSize.set(size, size);
    Object.assign(sun.shadow.camera, { left: -9.5, right: 9.5, top: 9.5, bottom: -9.5, near: 4, far: 40 });
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.025;
    sun.shadow.radius = 3;
    const rim = new THREE.DirectionalLight();
    this.scene.add(hemi, sun, rim);
    this.lights = { hemi, sun, rim };
  }

  private noiseTexture(size: number, fn: (u: number, v: number) => [number, number, number], repeat: number) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d')!;
    const img = g.createImageData(size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const [r, gg, b] = fn(x / size, y / size);
      const o = (y * size + x) * 4;
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
    t.anisotropy = this.maxAniso;
    return t;
  }

  /** Materials whose look depends on the theme; `applyTableTheme` sets them. */
  private mats!: {
    plinth: THREE.MeshPhysicalMaterial; frame: THREE.MeshPhysicalMaterial; brass: THREE.MeshStandardMaterial;
    ground: THREE.ShadowMaterial; ao: THREE.MeshBasicMaterial; edge: THREE.MeshStandardMaterial;
  };
  /** The stone and wood textures of each table, made when that table is first shown. */
  private tableTextures = new Map<boolean, { plinth: THREE.Texture; frame: THREE.Texture }>();

  /**
   * The procedural stone and wood of one table. Day: polished red-oxide floor stone, as in old
   * Bengaluru houses, framed in honey teak. Night: black granite with silver and gold flecks,
   * framed in ebony.
   */
  private makeTableTextures(night: boolean) {
    const { hash, fbm } = valueNoise();
    const plinth = night
      ? this.noiseTexture(512, (u, v) => {
        const n = fbm(u * 8, v * 8) * 0.5 + fbm(u * 40, v * 40, 2) * 0.5;
        const h = hash(Math.floor(u * 512), Math.floor(v * 512));
        if (h > 0.992) return [180, 145, 80];
        if (h > 0.955) return [92 + n * 60, 92 + n * 60, 98 + n * 60];
        const k = 18 + n * 22;
        return [k, k, k + 3];
      }, 0.16)
      : this.noiseTexture(256, (u, v) => {
        const n = fbm(u * 5, v * 5);
        const cloud = fbm(u * 14 + 3, v * 14, 3);
        const k = 0.8 + n * 0.3 + (cloud - 0.5) * 0.12;
        return [128 * k, 38 * k, 27 * k];
      }, 0.09);
    const frame = this.noiseTexture(256, (u, v) => {
      const n = fbm(u * 4, v * 4, 5);
      const grain = Math.sin((v * 26 + u * 3 + n * 9) * Math.PI) * 0.5 + 0.5;
      const k = grain * 0.18 + n * 0.3;
      return night ? [44 - k * 22, 29 - k * 15, 24 - k * 12] : [138 - k * 52, 88 - k * 36, 50 - k * 22];
    }, 0.12);
    return { plinth, frame };
  }

  private addTable() {
    const roundedRect = (w: number, h: number, r: number) => {
      const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
      s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
      s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
      s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
      return s;
    };
    const slab = (outer: number, r: number, depth: number, bevel: number, hole: number, topY: number) => {
      const shape = roundedRect(outer, outer, r);
      if (hole) { const p = new THREE.Path(), h = hole / 2; p.moveTo(-h, -h); p.lineTo(-h, h); p.lineTo(h, h); p.lineTo(h, -h); p.closePath(); shape.holes.push(p); }
      const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 10 });
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, topY - depth - bevel, 0);
      return geo;
    };
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    const rg = g.createRadialGradient(64, 64, 20, 64, 64, 64);
    rg.addColorStop(0, 'rgba(0,0,0,.55)'); rg.addColorStop(0.6, 'rgba(0,0,0,.22)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(0, 0, 128, 128);
    this.mats = {
      plinth: new THREE.MeshPhysicalMaterial({ clearcoat: 1 }),
      frame: new THREE.MeshPhysicalMaterial({ clearcoat: 1, clearcoatRoughness: 0.08 }),
      brass: new THREE.MeshStandardMaterial({ color: 0xd9a441, metalness: 1, roughness: 0.28 }),
      ground: new THREE.ShadowMaterial(),
      ao: new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false, toneMapped: false }),
      edge: new THREE.MeshStandardMaterial({ roughness: 0.75 }),
    };
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, cast = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = cast;
      m.receiveShadow = true;
      this.scene.add(m);
      return m;
    };
    // The plinth is only a little wider than the frame, so the board gets the screen.
    add(slab(12.3, 0.45, 0.42, 0.13, 0, -0.22), this.mats.plinth);
    add(slab(11.5, 0.28, 0.3, 0.09, 10.24, 0.1), this.mats.frame);
    add(slab(10.26, 0.02, 0.06, 0.02, 10.0, 0.025), this.mats.brass, false);
    const ground = add(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), this.mats.ground, false);
    ground.position.y = -0.92;
    const ao = add(new THREE.PlaneGeometry(18, 18).rotateX(-Math.PI / 2), this.mats.ao, false);
    ao.receiveShadow = false;
    ao.position.y = -0.915;
    ao.renderOrder = -1;
  }

  /** Sets the stone, wood, metal and lights of the current table. */
  private applyTableTheme() {
    const n = this.night, m = this.mats, L = this.lights;
    let tex = this.tableTextures.get(n);
    if (!tex) { tex = this.makeTableTextures(n); this.tableTextures.set(n, tex); }
    Object.assign(m.plinth, n
      ? { map: tex.plinth, roughness: 0.22, clearcoatRoughness: 0.06, envMapIntensity: 0.9 }
      : { map: tex.plinth, roughness: 0.3, clearcoatRoughness: 0.1, envMapIntensity: 0.6 });
    Object.assign(m.frame, n
      ? { map: tex.frame, roughness: 0.32, envMapIntensity: 0.7 }
      : { map: tex.frame, roughness: 0.42, envMapIntensity: 0.55 });
    m.brass.envMapIntensity = n ? 1.4 : 1.1;
    // By day the paper takes almost no reflection: sky glare on cream would wash out the ink.
    this.faceMat.envMapIntensity = n ? 0.3 : 0.08;
    this.faceMat.roughness = n ? 0.5 : 0.66;
    Object.assign(this.labels.material, { roughness: n ? 0.5 : 0.66, envMapIntensity: n ? 0.3 : 0.08 });
    this.renderer.toneMappingExposure = n ? 1.05 : 0.86;
    m.plinth.needsUpdate = m.frame.needsUpdate = true;
    m.ground.opacity = n ? 0.5 : 0.24;
    m.ao.opacity = n ? 0.9 : 0.55;
    m.edge.color.set(n ? 0x2a221c : 0xf3e8d4);
    // White marble by day; polished black granite, gold-lettered, by night.
    this.plaqueSide.color.set(n ? 0x141416 : 0xe9e6df);
    Object.assign(this.plaqueTop, n ? { roughness: 0.18, clearcoat: 1, envMapIntensity: 0.9 } : { roughness: 0.32, clearcoat: 0.5, envMapIntensity: 0.45 });
    Object.assign(this.plaqueSide, n ? { roughness: 0.18, clearcoat: 1, envMapIntensity: 0.9 } : { roughness: 0.32, clearcoat: 0.5, envMapIntensity: 0.45 });
    // Day: a warm, high sun and a bright sky fill. Night: a warm lamp overhead, a cool moonlit
    // rim from behind, and little fill, so the board glows out of the dark.
    L.hemi.color.set(n ? 0x8a9cc4 : 0xfff4e2);
    L.hemi.groundColor.set(n ? 0x1a120c : 0x8a5236);
    L.hemi.intensity = n ? 0.45 : 0.8;
    L.sun.color.set(n ? 0xffd39c : 0xfff1dc);
    L.sun.intensity = n ? 2.3 : 2.2;
    L.sun.position.set(n ? -3 : -7, 16, n ? 5 : 9);
    L.rim.color.set(n ? 0x9db6ff : 0xffd9b0);
    L.rim.intensity = n ? 1.1 : 0.6;
    L.rim.position.set(8, 6, -10);
  }

  /**
   * Embosses the print of the board and of the card backs: a relief drawing (print white, paper
   * black) becomes each one's bump map, so light catches the raised edges of letters, icons,
   * rules and foil. Relief is the same in both themes, so it is drawn once. The board's and the
   * labels' are drawn straight at half the size of their colour maps: relief is soft, and full
   * size would cost another 64 MB of GPU memory and four times the canvas pixels to rasterise.
   */
  private emboss() {
    const maps: [THREE.MeshStandardMaterial, () => HTMLCanvasElement, number][] = [
      [this.faceMat, () => drawBoardFace(RELIEF, undefined, 0.5), 4],
      [this.labels.material, () => drawLabels(RELIEF, undefined, 0.5), 4],
      [this.plaqueTop, () => drawPlaque(false, true), 8],
      ...this.deckTops.map((m, deck): [THREE.MeshStandardMaterial, () => HTMLCanvasElement, number] => [m, () => drawCardBack(deck as 0 | 1, RELIEF), 3]),
    ];
    maps.forEach(([m, draw, scale], k) => {
      this.reliefs[k] = this.print(draw(), false, this.reliefs[k]);
      if (m.bumpMap === this.reliefs[k].texture) return;
      m.bumpMap = this.reliefs[k].texture;
      m.bumpScale = scale;
      m.needsUpdate = true;
    });
  }

  /** Renders the studio lighting every material reflects into `scene.environment`. */
  private makeEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    // 128 px is plenty for the soft studio reflections; 256 doubles the time this takes at start.
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04, 0.1, 100, { size: 128 }).texture;
    pmrem.dispose();
  }

  /** The relief maps `emboss` made, in its order. */
  private reliefs: THREE.WebGLRenderTarget[] = [];

  /**
   * Redraws everything that lives only on the GPU after the browser restores a lost WebGL
   * context (mobile browsers drop the contexts of background tabs): the lighting environment and
   * the printed textures, whose canvases `print` freed. three.js re-uploads the textures it
   * still has images for.
   */
  private async reprint() {
    if (!this.booted) return;
    this.scene.environment?.dispose();
    this.makeEnvironment();
    await this.drawPrinted(this.night, nextTask);
    this.emboss();
    this.shadowsDirty = true;
    this.invalidate();
  }

  /** The GPU copies of the printed things, in `drawPrinted`'s order; redrawn in place on a theme change. */
  private printed: THREE.WebGLRenderTarget[] = [];
  /** Every texture `print` made, for `dispose`. */
  private prints: THREE.WebGLRenderTarget[] = [];
  /** The full-screen pass `print` copies canvases with, made on first use. */
  private copier: { scene: THREE.Scene; camera: THREE.Camera; material: THREE.ShaderMaterial } | null = null;

  /**
   * Copies a drawn canvas into a mipmapped GPU texture (`target`, or a new one of the canvas's
   * size) and frees the canvas. With `srgb`, the texture stores sRGB colour, so it is filtered in
   * linear light like any colour map.
   *
   * Browsers upload a canvas into a plain RGBA8 texture with a GPU-side copy, but into an sRGB
   * texture through a CPU readback: about 380 ms for a 4096 px canvas on an integrated GPU,
   * against 25 ms. So the canvas goes up as plain RGBA8, and one full-screen pass converts it
   * into the sRGB render target (the shader decodes sRGB, the target's hardware encoding stores
   * the same bytes back). The canvas's own memory, 64 MB at 4096 px, is released afterwards.
   */
  private print(canvas: HTMLCanvasElement, srgb: boolean, target?: THREE.WebGLRenderTarget): THREE.WebGLRenderTarget {
    const src = new THREE.CanvasTexture(canvas);
    src.generateMipmaps = false;
    src.minFilter = src.magFilter = THREE.NearestFilter;
    const rt = target ?? new THREE.WebGLRenderTarget(canvas.width, canvas.height, {
      colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace, depthBuffer: false, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: this.maxAniso,
    });
    if (!target) this.prints.push(rt);
    this.copier ??= {
      scene: new THREE.Scene(),
      camera: new THREE.Camera(),
      material: new THREE.ShaderMaterial({
        uniforms: { src: { value: null }, decode: { value: 0 } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `uniform sampler2D src; uniform float decode; varying vec2 vUv;
          void main() {
            vec4 c = texture2D(src, vUv);
            vec3 lin = mix(c.rgb / 12.92, pow((c.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, c.rgb));
            gl_FragColor = vec4(mix(c.rgb, lin, decode), c.a);
          }`,
        blending: THREE.NoBlending, depthTest: false, depthWrite: false, toneMapped: false,
      }),
    };
    if (!this.copier.scene.children.length) {
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copier.material);
      quad.frustumCulled = false;
      this.copier.scene.add(quad);
    }
    const c = this.copier, r = this.renderer;
    c.material.uniforms.src.value = src;
    c.material.uniforms.decode.value = srgb ? 1 : 0;
    const prev = r.getRenderTarget();
    r.setRenderTarget(rt);
    r.render(c.scene, c.camera);
    r.setRenderTarget(prev);
    c.material.uniforms.src.value = null;
    src.dispose();
    canvas.width = canvas.height = 0;
    return rt;
  }

  /**
   * Draws the board face, both card backs, the six die faces, the plaque and the labels for the
   * day or `night` table and puts them on their materials, all in the same task once every
   * drawing is done. Awaits `pause` after each large drawing; returns false, changing nothing,
   * when `stale` says the drawings are no longer wanted.
   */
  private async drawPrinted(night: boolean, pause: () => Promise<void>, stale: () => boolean = () => false): Promise<boolean> {
    const pal = night ? NIGHT : DAY;
    const draws: (() => HTMLCanvasElement)[] = [
      () => drawBoardFace(pal),
      () => drawCardBack(0, pal),
      () => drawCardBack(1, pal),
      ...BoardScene.DIE_ORDER.map((v) => () => drawDieFace(v, pal)),
      () => drawPlaque(night, false),
      () => drawLabels(pal),
    ];
    const canvases: HTMLCanvasElement[] = [];
    for (const draw of draws) {
      const canvas = draw();
      canvases.push(canvas);
      if (canvas.width * canvas.height > 1e6) {
        await pause();
        if (stale()) { for (const c of canvases) c.width = c.height = 0; return false; }
      }
    }
    const targets: THREE.MeshStandardMaterial[] = [this.faceMat, ...this.deckTops, ...this.dieMats, this.plaqueTop, this.labels.material];
    canvases.forEach((canvas, k) => {
      const had = this.printed[k];
      this.printed[k] = this.print(canvas, true, had);
      if (had) return;
      targets[k].map = this.printed[k].texture;
      targets[k].needsUpdate = true;
    });
    return true;
  }

  /** The printed tops of the two decks, and the six die faces; their maps are drawn by `drawPrinted`. */
  private deckTops: THREE.MeshPhysicalMaterial[] = [];
  private dieMats: THREE.MeshPhysicalMaterial[] = [];

  /** The title plaque's carved top and its stone sides; `drawPrinted` and `emboss` give the top its maps. */
  private plaqueTop = new THREE.MeshPhysicalMaterial({ clearcoat: 0.6, clearcoatRoughness: 0.15 });
  private plaqueSide = new THREE.MeshPhysicalMaterial({ clearcoat: 0.6, clearcoatRoughness: 0.15 });

  /** A stone slab standing on the centre of the board, between its edge and the decks, carrying the title. */
  private addPlaque() {
    const geo = new RoundedBoxGeometry(5.4, 0.1, 2.0, 2, 0.035);
    const s = this.plaqueSide, t = this.plaqueTop;
    const mesh = new THREE.Mesh(geo, [s, s, t, s, s, s]);
    mesh.position.set(0, 0.05, -1.45);
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
  }

  private addDecks() {
    const edge = this.mats.edge;
    const n = 16, th = 0.0135;
    const geo = new RoundedBoxGeometry(CARD_W, th, CARD_D, 1, 0.004);
    PILES.forEach((pile, deck) => {
      const top = new THREE.MeshPhysicalMaterial({ roughness: 0.35, clearcoat: 0.5, clearcoatRoughness: 0.2, envMapIntensity: 0.5 });
      this.deckTops.push(top);
      const mesh = new THREE.InstancedMesh(geo, [edge, edge, top, edge, edge, edge], n);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      for (let k = 0; k < n; k++) {
        const j = Math.sin(k * 12.9898 + deck * 78.233) * 0.5;
        const yaw = pile.yaw + j * 0.05 * (k === n - 1 ? 0.6 : 1);
        m4.compose(new V3(pile.x + j * 0.02, th / 2 + k * th * 1.02, pile.z + Math.cos(k * 4.1 + deck) * 0.01), q.setFromAxisAngle(new V3(0, 1, 0), yaw), new V3(1, 1, 1));
        mesh.setMatrixAt(k, m4);
      }
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
      this.deckCards.push(mesh);
    });
  }

  /** Face values in BoxGeometry material order (+x, −x, +y, −y, +z, −z); opposite faces add up to 7. */
  private static DIE_ORDER = [3, 4, 1, 6, 2, 5];
  private static DIE_NORMAL: Record<number, THREE.Vector3> = { 3: new V3(1, 0, 0), 4: new V3(-1, 0, 0), 1: new V3(0, 1, 0), 6: new V3(0, -1, 0), 2: new V3(0, 0, 1), 5: new V3(0, 0, -1) };
  private static dieRest(v: number, yaw: number) {
    const align = new THREE.Quaternion().setFromUnitVectors(BoardScene.DIE_NORMAL[v], new V3(0, 1, 0));
    return new THREE.Quaternion().setFromAxisAngle(new V3(0, 1, 0), yaw).multiply(align);
  }

  private addDice() {
    const mats = this.dieMats = BoardScene.DIE_ORDER.map(() => new THREE.MeshPhysicalMaterial({ roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 0.8 }));
    const geo = new RoundedBoxGeometry(DIE, DIE, DIE, 4, DIE * 0.18);
    for (let k = 0; k < 2; k++) {
      const m = new THREE.Mesh(geo, mats);
      m.castShadow = m.receiveShadow = true;
      m.position.set(DIE_REST[k].x, DIE / 2, DIE_REST[k].z);
      m.quaternion.copy(BoardScene.dieRest(k ? 5 : 3, k ? -0.5 : 0.35));
      this.scene.add(m);
      this.dice.push(m);
    }
  }

  private addBuildingsAndMarks() {
    const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.clearGroups(); return n; };
    const box = new THREE.BoxGeometry(0.15, 0.11, 0.15).translate(0, 0.055, 0);
    const rr0 = 0.098;
    const roof = new THREE.CylinderGeometry(rr0, rr0, 0.16, 3).rotateX(-Math.PI / 2).rotateY(Math.PI / 2).scale(1, 0.8, 1).translate(0, 0.11 + rr0 * 0.4, 0);
    const houseGeo = mergeGeometries([flat(box), flat(roof)]);
    houseGeo.computeVertexNormals();
    const tBox = new THREE.BoxGeometry(0.22, 0.36, 0.22).translate(0, 0.18, 0);
    const tRoof = new THREE.CylinderGeometry(0.14, 0.14, 0.23, 3).rotateX(-Math.PI / 2).rotateY(Math.PI / 2).scale(1, 0.75, 1).translate(0, 0.36 + 0.14 * 0.38, 0);
    const towerGeo = mergeGeometries([flat(tBox), flat(tRoof)]);
    towerGeo.computeVertexNormals();
    // Sized to the board: four flats or a tower on every locality, whatever the bank holds.
    this.houses = new THREE.InstancedMesh(houseGeo, new THREE.MeshPhysicalMaterial({ color: 0x23843f, roughness: 0.35, clearcoat: 0.6, envMapIntensity: 0.4 }), MAX_FLATS);
    this.towers = new THREE.InstancedMesh(towerGeo, new THREE.MeshPhysicalMaterial({ color: 0xc0322a, roughness: 0.35, clearcoat: 0.6, envMapIntensity: 0.4 }), MAX_TOWERS);
    // Their instances spread over the whole board while their bounds are measured once, so a
    // close-up would cull them all; two small meshes cost nothing to draw unculled.
    for (const m of [this.houses, this.towers]) { m.count = 0; m.castShadow = m.receiveShadow = true; m.frustumCulled = false; this.scene.add(m); }
    this.markers = new Markers(this.scene, this.maxAniso, () => this.invalidate());
    this.markers.arrange(this.labels);
  }

  private addHighlight() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const g = cv.getContext('2d')!;
    g.fillStyle = 'rgba(255,196,80,.18)'; g.beginPath(); g.roundRect(10, 10, 236, 236, 26); g.fill();
    g.shadowColor = 'rgba(255,170,40,1)'; g.shadowBlur = 16;
    g.strokeStyle = 'rgba(255,176,40,1)'; g.lineWidth = 9; g.beginPath(); g.roundRect(14, 14, 228, 228, 24); g.stroke();
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    const hl = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    hl.position.y = 0.004;
    hl.renderOrder = 2;
    hl.visible = false;
    this.scene.add(hl);
    return hl;
  }

  // ---------------------------------------------------------------- state from the page

  /**
   * Puts one token per player on the board, in the players' colours (CSS), each with a pin
   * showing `portraits[k]` (an image URL) that floats over it.
   */
  setPlayers(tokens: string[], colours: string[], portraits: string[]) {
    for (const p of this.pieces) this.scene.remove(p.holder);
    const box = new THREE.Box3();
    const heights: number[] = [];
    this.pieces = tokens.map((t, k) => {
      const token = buildToken(t as TokenId, colours[k]);
      token.scale.setScalar(TOKEN_SCALE);
      heights.push(box.setFromObject(token).max.y);
      const body = new THREE.Group();
      body.add(token);
      const holder = new THREE.Group();
      holder.add(body);
      this.scene.add(holder);
      return { holder, body, at: 0 };
    });
    this.markers.setPlayers(this.pieces.map((p) => p.holder), portraits, colours, heights);
    this.shadowsDirty = true;
    this.invalidate();
  }

  /** Marks player `p` (-1 for nobody) as the one to move: a marigold pin and a ring round their token. */
  setActive(p: number) { this.markers.setActive(p); }

  /** Shades every space but `lit` and frames the `chosen` ones (a trade's picks); `lit` null clears it. */
  setLens(lit: readonly number[] | null, chosen: readonly number[]) { this.markers.setLens(lit, chosen); }

  /** Whether the pins over the tokens show. */
  setPins(on: boolean) { this.markers.pinsOn = on; this.invalidate(); }

  /** Snaps every token to its space (players out of the game are hidden). */
  place(pos: ArrayLike<number>, out: ArrayLike<number>) {
    const groups = new Map<number, number[]>();
    this.pieces.forEach((p, k) => {
      p.at = pos[k];
      p.holder.visible = !out[k];
      if (out[k]) return;
      const list = groups.get(p.at) ?? [];
      list.push(k);
      groups.set(p.at, list);
    });
    for (const [i, list] of groups) list.forEach((k, slot) => {
      const [x, z, sc] = tokenSpot(i, slot, list.length);
      const h = this.pieces[k].holder;
      h.position.set(x, 0, z);
      h.scale.setScalar(sc);
      h.rotation.y = FRAMES[i].yaw;
    });
    this.shadowsDirty = true;
    this.invalidate();
  }

  /**
   * Shows who owns what and what is built: owner plates (greyed and hatched when mortgaged),
   * flats and towers. Newly built flats and towers drop onto their band.
   * @param rents - per space, the rent a visit costs as short text, printed on its plate.
   */
  setBoard(owner: Int8Array, flats: Uint8Array, mortgaged: Uint8Array, rents: readonly string[]) {
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new V3(0, 1, 0);
    this.markers.setPlates(owner, mortgaged, rents);

    /** Where building slot `k` of `n` stands on space `i`'s band. */
    const slot = (i: number, k: number, n: number, out: THREE.Matrix4) => {
      const b = bandSpot(i), off = n === 0 ? 0 : (k - (n - 1) / 2) * 0.19;
      return out.compose(new V3(b.x + b.tx * off, 0.002, b.z + b.tz * off), q.setFromAxisAngle(up, b.yaw), new V3(1, 1, 1));
    };
    // What changed since the last call: built (rises in), sold (sinks away), or a tower that
    // replaced four flats (the flats gather in and the tower grows) or broke back into them.
    type Fresh = { mesh: THREE.InstancedMesh; k: number; m: THREE.Matrix4; delay: number; tower: boolean };
    const fresh: Fresh[] = [];
    const gone: { tower: boolean; m: THREE.Matrix4; gather: THREE.Vector3 | null }[] = [];
    for (let i = 0; i < 40; i++) {
      const was = this.lastFlats[i], now = flats[i];
      if (was === now || KIND[i] !== K.locality) continue;
      const centre = new V3().setFromMatrixPosition(slot(i, 0, 1, new THREE.Matrix4()));
      if (was === TOWER) gone.push({ tower: true, m: slot(i, 0, 1, new THREE.Matrix4()), gather: null });
      else for (let k = now === TOWER ? 0 : now; k < was; k++) gone.push({ tower: false, m: slot(i, k, was, new THREE.Matrix4()), gather: now === TOWER ? centre : null });
    }
    let h = 0, t = 0;
    for (let i = 0; i < 40; i++) {
      const f = flats[i];
      if (!f || KIND[i] !== K.locality) continue;
      const was = this.lastFlats[i];
      if (f === TOWER) {
        slot(i, 0, 1, m4);
        this.towers.setMatrixAt(t, m4);
        if (was !== TOWER) fresh.push({ mesh: this.towers, k: t, m: m4.clone(), delay: was ? 0.35 : 0, tower: true });
        t++;
      } else for (let k = 0; k < f; k++) {
        slot(i, k, f, m4);
        this.houses.setMatrixAt(h, m4);
        // New flats, or all four when a tower is broken up (after the tower has gone).
        if (was === TOWER || k >= was) fresh.push({ mesh: this.houses, k: h, m: m4.clone(), delay: was === TOWER ? 0.3 + k * 0.06 : 0, tower: false });
        h++;
      }
    }
    this.houses.count = h;
    this.towers.count = t;
    this.houses.instanceMatrix.needsUpdate = this.towers.instanceMatrix.needsUpdate = true;
    this.lastFlats.set(flats);
    if (fresh.length || gone.length) this.animateBuildings(fresh, gone);
    this.shadowsDirty = true;
    this.invalidate();
  }

  // ---------------------------------------------------------------- animations

  /** Temporary meshes for buildings being sold, made once and reused. */
  private ghosts: { flat: THREE.InstancedMesh; tower: THREE.InstancedMesh; ring: THREE.InstancedMesh } | null = null;

  /**
   * Building animations. A new flat drops onto its band and lands with a squash; a new tower
   * grows up out of the band with an overshoot while the four flats it replaces slide together
   * and shrink into it. Sold buildings sink and shrink away; a tower broken up sinks while its
   * four flats pop back one after another. Each new building sends a ring of light out across
   * the space.
   */
  private animateBuildings(
    fresh: { mesh: THREE.InstancedMesh; k: number; m: THREE.Matrix4; delay: number; tower: boolean }[],
    gone: { tower: boolean; m: THREE.Matrix4; gather: THREE.Vector3 | null }[],
  ) {
    if (!this.ghosts) {
      const ghost = (src: THREE.InstancedMesh, n: number) => {
        const m = new THREE.InstancedMesh(src.geometry, src.material, n);
        m.count = 0; m.frustumCulled = false; m.castShadow = true;
        this.scene.add(m);
        return m;
      };
      const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
      const ring = new THREE.InstancedMesh(new THREE.RingGeometry(0.16, 0.2, 40).rotateX(-Math.PI / 2), ringMat, 24);
      ring.count = 0; ring.frustumCulled = false; ring.renderOrder = 3;
      this.scene.add(ring);
      this.ghosts = { flat: ghost(this.houses, 8), tower: ghost(this.towers, 4), ring };
    }
    const G = this.ghosts;
    const pos = new V3(), rot = new THREE.Quaternion(), scl = new V3(), tmp = new THREE.Matrix4();
    const oldF = gone.filter((g) => !g.tower).slice(0, 8), oldT = gone.filter((g) => g.tower).slice(0, 4);
    const rings = fresh.filter((f) => f.tower || f.delay === 0).slice(0, 24);
    // New buildings start hidden (scale 0) until their delay has passed.
    for (const f of fresh) { f.m.decompose(pos, rot, scl); f.mesh.setMatrixAt(f.k, tmp.compose(pos, rot, scl.setScalar(0))); }
    const ringOpacity = (G.ring.material as THREE.MeshBasicMaterial);
    const dur = 820;
    this.tween(dur, (_, raw) => {
      const ms = raw * dur;
      for (const f of fresh) {
        const p = Math.max(0, Math.min(1, (ms / 1000 - f.delay) / (f.tower ? 0.6 : 0.45)));
        f.m.decompose(pos, rot, scl);
        if (f.tower) {
          // Grows from the band: height overshoots, then settles.
          const y = p === 0 ? 0 : 1 + Math.sin(p * Math.PI) * 0.18 * (1 - p) - Math.pow(1 - p, 3);
          tmp.compose(pos, rot, scl.set(0.6 + 0.4 * Math.min(1, p * 1.6), Math.max(0.001, y), 0.6 + 0.4 * Math.min(1, p * 1.6)));
        } else {
          // Drops from above and lands with a squash.
          const drop = p < 0.55 ? 0.7 * (1 - (p / 0.55) ** 2) : 0;
          const squash = p < 0.55 ? 0 : Math.sin(((p - 0.55) / 0.45) * Math.PI) * 0.22 * (1 - p);
          const s0 = p === 0 ? 0 : Math.min(1, 0.5 + p * 1.2);
          tmp.compose(pos.clone().setY(pos.y + drop), rot, scl.set(s0 * (1 + squash * 0.6), s0 * (1 - squash), s0 * (1 + squash * 0.6)));
        }
        f.mesh.setMatrixAt(f.k, tmp);
        f.mesh.instanceMatrix.needsUpdate = true;
      }
      // Sold or merged buildings.
      const sink = Math.min(1, ms / 380);
      const e = sink * sink;
      G.flat.count = sink < 1 ? oldF.length : 0;
      G.tower.count = sink < 1 ? oldT.length : 0;
      oldF.forEach((g, k) => {
        g.m.decompose(pos, rot, scl);
        if (g.gather) pos.lerp(g.gather, e);
        G.flat.setMatrixAt(k, tmp.compose(pos.setY(pos.y - (g.gather ? 0 : e * 0.08)), rot, scl.setScalar(Math.max(0.001, 1 - e))));
      });
      oldT.forEach((g, k) => {
        g.m.decompose(pos, rot, scl);
        G.tower.setMatrixAt(k, tmp.compose(pos.setY(pos.y - e * 0.12), rot, scl.set(1 - e * 0.5, Math.max(0.001, 1 - e), 1 - e * 0.5)));
      });
      G.flat.instanceMatrix.needsUpdate = G.tower.instanceMatrix.needsUpdate = true;
      // A ring of light spreads from each new building as it lands.
      const rp = Math.max(0, Math.min(1, (ms - 260) / 520));
      G.ring.count = rp > 0 && rp < 1 ? rings.length : 0;
      rings.forEach((f, k) => {
        f.m.decompose(pos, rot, scl);
        G.ring.setMatrixAt(k, tmp.compose(pos.setY(0.006), rot, scl.setScalar(0.4 + rp * 2.2)));
      });
      ringOpacity.opacity = 0.85 * (1 - rp);
      G.ring.instanceMatrix.needsUpdate = true;
    }, ease.linear).then(() => {
      for (const f of fresh) { f.mesh.setMatrixAt(f.k, f.m); f.mesh.instanceMatrix.needsUpdate = true; }
      G.flat.count = G.tower.count = G.ring.count = 0;
      this.shadowsDirty = true;
      this.invalidate();
    });
  }

  /**
   * Game speed: every game animation (dice, hops, cards, buildings) lasts `pace` times its
   * normal length; 1 is normal, 0.1 ten times faster. The camera ignores it, since it answers
   * the player's own hand.
   */
  pace = 1;

  /**
   * Runs `fn(easedProgress, rawProgress)` every frame for `dur` ms (scaled by `pace` unless
   * `real`). `casts: false` says it moves nothing that casts a shadow (the camera), so frames
   * it alone drives skip redrawing the shadow map.
   */
  tween(dur: number, fn: (k: number, raw: number) => void, e: (t: number) => number = ease.inOut, real = false, casts = true): Promise<void> {
    const ms = Math.max(16, real ? dur : dur * this.pace);
    return new Promise((res) => { this.tweens.add({ t0: performance.now(), dur: ms, fn, e, res, casts }); this.invalidate(); });
  }

  /**
   * Moves `player` forward one space at a time to `to`, hopping, and turning at the corners.
   * `others` is how many tokens already stand on `to`, so it lands beside them.
   * @param speed - 1 normal; larger is faster (computer turns use 1.4).
   */
  async hop(player: number, to: number, others: number, speed = 1) {
    const p = this.pieces[player];
    const steps = (to - p.at + 40) % 40;
    for (let s = 1; s <= steps; s++) {
      const i = (p.at + 1) % 40;
      const final = s === steps;
      const from = p.holder.position.clone();
      const [x, z, sc] = tokenSpot(i, final ? others : 0, final ? others + 1 : 1);
      const s0 = p.holder.scale.x;
      const yaw0 = p.holder.rotation.y;
      const dir = Math.atan2(-(z - from.z), x - from.x);
      const dYaw = wrap(dir - yaw0);
      if (!final) this.highlight(i);
      await this.tween((final ? 330 : 240) / speed, (k, raw) => {
        p.holder.position.set(from.x + (x - from.x) * k, 4 * (final ? 0.42 : 0.3) * raw * (1 - raw), from.z + (z - from.z) * k);
        p.holder.scale.setScalar(s0 + (sc - s0) * k);
        p.holder.rotation.y = yaw0 + dYaw * Math.min(1, raw * 2.2);
      });
      p.holder.position.y = 0;
      p.at = i;
      const sq = this.squash(p.body, final ? 0.2 : 0.09, final ? 520 : 200 / speed);
      if (final) {
        this.highlight(i, true);
        await sq;
        await this.tween(380 / speed, (k) => { p.holder.rotation.y = dir + wrap(FRAMES[i].yaw - dir) * k; }, ease.outCubic);
      }
    }
  }

  /** Lifts `player` in an arc straight to space `to` (sent to Silk Board, or a card's move backwards). */
  async jump(player: number, to: number, others: number) {
    const p = this.pieces[player];
    const from = p.holder.position.clone();
    const [x, z, sc] = tokenSpot(to, others, others + 1);
    const s0 = p.holder.scale.x;
    const yaw0 = p.holder.rotation.y, dYaw = wrap(FRAMES[to].yaw - yaw0);
    const height = 0.6 + Math.hypot(x - from.x, z - from.z) * 0.12;
    await this.tween(820, (k, raw) => {
      p.holder.position.set(from.x + (x - from.x) * k, 4 * height * raw * (1 - raw), from.z + (z - from.z) * k);
      p.holder.scale.setScalar(s0 + (sc - s0) * k);
      p.holder.rotation.y = yaw0 + dYaw * k;
    });
    p.holder.position.y = 0;
    p.at = to;
    await this.squash(p.body, 0.22, 520);
  }

  private squash(body: THREE.Object3D, amount: number, dur: number) {
    return this.tween(dur, (_, p) => {
      // A damped oscillation: compresses on contact, overshoots once, then settles.
      const s = amount * Math.exp(-p * 5) * Math.cos(p * Math.PI * 2.2);
      body.scale.set(1 + s * 0.6, 1 - s, 1 + s * 0.6);
    }, ease.linear);
  }

  /** Throws both dice from the near edge; they tumble, bounce and settle showing `values`. */
  throwDice(values: [number, number]): Promise<void> {
    const lands = DIE_REST.map((r) => new V3(r.x + (Math.random() - 0.5) * 2 * DIE_SPREAD, 0, r.z + (Math.random() - 0.5) * 2 * DIE_SPREAD));
    const hops = [[0, 0.42, 1], [0.42, 0.68, 0.5], [0.68, 0.84, 0.17], [0.84, 0.93, 0.05]];
    const slack = Math.sqrt(3) * DIE / 2 - DIE / 2;
    return Promise.all(this.dice.map((d, k) => {
      const start = new V3(-1.8 + k * 0.5, 2.6 + k * 0.2, 4.6);
      const qf = BoardScene.dieRest(values[k], Math.random() * Math.PI * 2);
      const axis = new V3(Math.random() - 0.5, Math.random() * 0.4, Math.random() - 0.5).normalize();
      const spin = Math.PI * (5 + Math.random() * 2);
      const qa = new THREE.Quaternion();
      return this.tween(1250 + k * 90, (_, p) => {
        const h = ease.outCubic(Math.min(1, p * 1.15));
        d.position.x = start.x + (lands[k].x - start.x) * h;
        d.position.z = start.z + (lands[k].z - start.z) * h;
        let y = 0;
        for (const [a, b, amp] of hops) if (p >= a && p < b) {
          const u = (p - a) / (b - a);
          y = a === 0 ? start.y * (1 - u * u) : amp * 4 * u * (1 - u);
        }
        const r = ease.outQuart(p);
        d.quaternion.copy(qa.setFromAxisAngle(axis, spin * (1 - r)).multiply(qf));
        d.position.y = DIE / 2 + y + slack * Math.min(1, (1 - r) * 3);
      }, ease.linear);
    })).then(() => {});
  }

  /**
   * The top card of `deck` lifts off its pile and turns over towards the camera. Resolves with
   * the card's position on screen, where the page shows its text.
   */
  async drawCard(deck: 0 | 1): Promise<{ x: number; y: number }> {
    const pile = PILES[deck];
    const c = this.flyCard;
    c.material = this.deckCards[deck].material;
    c.visible = true;
    const from = new V3(pile.x, 0.24, pile.z);
    const to = new V3(pile.x * 0.4, 1.6, pile.z + 0.8);
    await this.tween(520, (k) => {
      c.position.lerpVectors(from, to, k);
      c.rotation.set(-k * 1.1, pile.yaw * (1 - k), Math.PI * k);
      c.scale.setScalar(1 + k * 0.25);
    }, ease.outCubic);
    const v = to.clone().project(this.camera);
    c.visible = false;
    this.shadowsDirty = true;
    this.invalidate();
    return { x: (v.x + 1) / 2 * this.width, y: (1 - v.y) / 2 * this.height };
  }

  /** Outlines space `i` in gold (strong when it is the focus of attention); -1 clears. */
  highlight(i: number, strong = false) {
    if (i < 0) { this.hlGoal.o = 0; this.invalidate(); return; }
    const f = FRAMES[i];
    if (this.hlGoal.o < 0.05) { this.hl.position.x = f.x; this.hl.position.z = f.z; this.hl.scale.set(f.sx, 1, f.sz); }
    Object.assign(this.hlGoal, { x: f.x, z: f.z, sx: f.sx, sz: f.sz, o: strong ? 1 : 0.85 });
    this.invalidate();
  }

  // ---------------------------------------------------------------- camera

  /**
   * Sets the overlays' footprint; the home view keeps the board between them. With `glide`, a
   * camera resting at home glides to the new home instead of jumping.
   */
  setInsets(insets: Insets, glide = false) {
    const i = this.insets;
    if (i.top === insets.top && i.bottom === insets.bottom && (i.left ?? 0) === (insets.left ?? 0) && (i.right ?? 0) === (insets.right ?? 0)) return;
    this.insets = insets;
    if (glide && this.atHome && this.focused < 0) {
      this.setHomePose();
      this.animateCam(this.home, 650, ease.inOut);
      return;
    }
    this.resize();
  }

  /** An upright screen (a phone or a tablet held tall): the board fills the width from more overhead. */
  private isPhone() { return this.width / this.height < 0.8; }

  /** Recomputes the home pose, and the zoom limits that go with it (the gestures hold the camera between them). */
  private setHomePose() {
    this.home = this.homePose();
    this.gestures.minDistance = this.home.r * 0.42;
    this.gestures.maxDistance = this.home.r * 1.3;
  }

  /** The closest home pose at which the whole table fits between the overlays. */
  private homePose(): Pose {
    const w = this.width, h = this.height;
    const { top, bottom, left = 0, right = 0 } = this.insets;
    // The view suits the space the overlays leave, not the whole screen: a phone on its side
    // with a panel down the right leaves a nearly square space, which the overhead view fills best.
    const phone = (w - left - right) / Math.max(1, h - top - bottom) < 1.1;
    this.camera.fov = phone ? 38 : 30;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // A steeper view than a seated player's: names face the camera more and stay readable.
    const polar = phone ? POLAR_TALL : POLAR_WIDE, target = new V3(0, -0.3, 0);
    const mx = phone ? 0.02 : 0.05;
    const avail = (h - top - bottom) / h;
    const availW = (w - left - right) / w;
    const cam = new THREE.PerspectiveCamera(this.camera.fov, w / h, 0.5, 400);
    const e = phone ? FIT_TALL : 6.3;
    const pts: THREE.Vector3[] = [];
    for (const x of [-e, e]) for (const z of [-e, e]) for (const y of [-0.9, 0.2]) pts.push(new V3(x, y, z));
    const v = new V3();
    const box = (r: number) => {
      cam.position.setFromSpherical(new THREE.Spherical(r, polar, 0)).add(target);
      cam.lookAt(target);
      cam.updateMatrixWorld();
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const p of pts) { v.copy(p).project(cam); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
      return { x0, x1, y0, y1 };
    };
    let lo = 4, hi = 300;
    for (let k = 0; k < 32; k++) {
      const mid = (lo + hi) / 2, b = box(mid);
      if ((b.x1 - b.x0) / 2 <= availW * (1 - mx) && (b.y1 - b.y0) / 2 <= avail * 0.97) hi = mid; else lo = mid;
    }
    const b = box(hi);
    // The view offset moves the table into the middle of the space the overlays leave free.
    const cx = (1 + (b.x0 + b.x1) / 2) / 2 * w, wantX = left + (w - left - right) / 2;
    const cy = (1 - (b.y0 + b.y1) / 2) / 2 * h, want = top + (h - top - bottom) / 2;
    return { target, r: hi, polar, az: 0, sx: (cx - wantX) / w, sy: (cy - want) / h };
  }

  private readCam(): Pose {
    const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.camTarget));
    return { target: this.camTarget.clone(), r: s.radius, polar: s.phi, az: s.theta, sx: this.view.sx, sy: this.view.sy };
  }

  private applyCam(st: Pose) {
    this.camera.position.setFromSpherical(new THREE.Spherical(st.r, st.polar, st.az)).add(st.target);
    this.camera.lookAt(st.target);
    this.view.sx = st.sx;
    this.view.sy = st.sy;
    if (st.sx || st.sy) this.camera.setViewOffset(this.width, this.height, st.sx * this.width, st.sy * this.height, this.width, this.height);
    else this.camera.clearViewOffset();
  }

  private animateCam(goal: Pose, dur: number, e = ease.outQuart): Promise<boolean> {
    const from = this.readCam(), gen = ++this.camGen;
    this.camAnimating = true;
    const dAz = wrap(goal.az - from.az);
    const tgt = new V3();
    return this.tween(dur, (k) => {
      if (gen !== this.camGen) return;
      tgt.lerpVectors(from.target, goal.target, k);
      this.camTarget.copy(tgt);
      this.applyCam({ target: tgt, r: from.r + (goal.r - from.r) * k, polar: from.polar + (goal.polar - from.polar) * k, az: from.az + dAz * k, sx: from.sx + (goal.sx - from.sx) * k, sy: from.sy + (goal.sy - from.sy) * k });
    }, e, true, false).then(() => {
      if (gen !== this.camGen) return false;
      this.camAnimating = false;
      if (this.homeMoved && this.atHome && this.focused < 0) {
        this.applyCam(this.home);
        this.camTarget.copy(this.home.target);
        this.invalidate();
      }
      this.homeMoved = false;
      return true;
    });
  }

  private setHome(home: boolean) {
    if (home === this.atHome) return;
    this.atHome = home;
    this.onViewChange(home);
  }

  /** The camera's angle round the board (radians; 0 looks from the +z side, at Majestic's row). */
  private azimuth(): number {
    const p = this.camera.position, t = this.camTarget;
    return Math.atan2(p.x - t.x, p.z - t.z);
  }

  /** Switches the spaces' labels between printed (`fixed`) and turning to the camera (`face`). */
  setLabelMode(mode: LabelMode) {
    this.labels.setMode(mode, this.azimuth(), performance.now());
    this.invalidate();
  }

  /**
   * Swings the camera to face space `i` up close, leaving room for the page's card beside it.
   * @param at - where on screen (CSS pixels) the space should end up; by default beside a card on
   *   the right, or above one at the bottom of an upright screen.
   */
  focus(i: number, at?: { x: number; y: number }) {
    if (this.focused < 0) this.saved = this.readCam();
    this.focused = i;
    this.gestures.enabled = false;
    this.gestures.halt();
    this.highlight(i, true);
    const f = FRAMES[i], phone = this.isPhone();
    const sx = at ? 0.5 - at.x / this.width : phone ? 0 : 0.16, sy = at ? 0.5 - at.y / this.height : phone ? 0.17 : 0;
    this.animateCam({ target: new V3(f.x * 0.94, 0.05, f.z * 0.94), r: this.home.r * (phone ? 0.42 : 0.5), polar: phone ? 0.62 : 0.74, az: f.az, sx, sy }, 900);
  }

  /** Returns from `focus` to where the camera was before it. */
  unfocus() {
    if (this.focused < 0) return;
    this.focused = -1;
    this.highlight(this.hoverIndex);
    const back = this.saved ?? this.home;
    this.saved = null;
    this.animateCam(back, 750, ease.inOut).then((mine) => { if (mine) this.gestures.enabled = true; });
  }

  /**
   * Fits the table to a screen just laid out afresh (a phone turned), without waiting for the
   * canvas's resize to be observed. A view at home slides in from the middle of the new screen,
   * a little farther off and turned by `spin` (radians), to its new home over `ms`; `jump` skips
   * that. A view the player moved keeps its angle and distance. A space in focus stays in
   * focus, and closing its card returns to the new home.
   */
  reframe(jump = false, spin = 0, ms = 800) {
    const glide = !jump && this.atHome && this.focused < 0;
    this.holdView = glide;
    this.resize();
    this.holdView = false;
    this.saved = null;
    if (!glide) return;
    // The home pose's view offset puts the table in the middle of the space the overlays leave;
    // shifting it by half the difference of opposite insets puts it in the middle of the screen.
    const h = this.home, { top, bottom, left = 0, right = 0 } = this.insets;
    const from = { ...h, r: h.r * 1.08, az: h.az + spin, sx: h.sx + (left - right) / (2 * this.width), sy: h.sy + (top - bottom) / (2 * this.height) };
    this.camTarget.copy(h.target);
    this.applyCam(from);
    this.animateCam(h, ms, ease.inOut);
  }

  /** The player whose token the camera is following, or -1. */
  private chase = -1;
  /** The pose the camera keeps while following: home's angle and view offset, closer in. */
  private chasePose: Pose | null = null;

  /**
   * Has the camera follow player `p`'s token (-1 stops and glides back home). It moves in to
   * about 1.6× the home view's scale and keeps the token in the middle of the space the
   * overlays leave, only while the view is at home: a view the player has turned or zoomed,
   * or a space in focus, stays where it is.
   */
  follow(p: number) {
    if (p === this.chase) return;
    const was = this.chase;
    this.chase = p;
    if (p < 0) {
      this.chasePose = null;
      if (was >= 0 && this.atHome && this.focused < 0) this.animateCam(this.home, 800, ease.inOut);
      return;
    }
    this.chasePose = { ...this.home, r: this.home.r * 0.62, target: this.home.target.clone() };
    this.invalidate();
  }

  /** One frame of following: eases the camera's target towards the token. Returns true while it is still moving. */
  private chaseStep(dt: number): boolean {
    const pose = this.chasePose;
    if (this.chase < 0 || !pose || !this.atHome || this.focused >= 0 || this.camAnimating) return false;
    const piece = this.pieces[this.chase];
    if (!piece) return false;
    const h = piece.holder.position;
    // Not quite on the token: a corner token keeps a little of the board's middle in view.
    const goal = new V3(h.x * 0.86, this.home.target.y, h.z * 0.86);
    const cur = this.readCam();
    const k = 1 - Math.exp(-dt * 5);
    pose.target.copy(cur.target).lerp(goal, k);
    const r = cur.r + (this.home.r * 0.62 - cur.r) * k;
    this.applyCam({ ...pose, r, az: cur.az + wrap(this.home.az - cur.az) * k, polar: cur.polar + (this.home.polar - cur.polar) * k });
    this.camTarget.copy(pose.target);
    return pose.target.distanceTo(goal) > 0.004 || Math.abs(r - this.home.r * 0.62) > 0.01;
  }

  /** Eases the camera back to the home view. */
  resetView() {
    this.focused = -1;
    this.saved = null;
    this.animateCam(this.home, 700, ease.inOut).then((mine) => { if (mine) { this.gestures.enabled = true; this.setHome(true); } });
  }

  /** Where space `i` (or a deck's pile, with `pile`) is on screen, in CSS pixels. */
  screenOf(i: number, pile = false): { x: number; y: number } {
    const p = pile ? PILES[i] : FRAMES[i];
    const v = new V3(p.x, 0, p.z).project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: r.left + (v.x + 1) / 2 * this.width, y: r.top + (1 - v.y) / 2 * this.height };
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.width = r.width;
    this.height = r.height;
    if (!this.stats.frames && !this.gpu.fast && this.quality === 'auto') this.renderer.setPixelRatio(Math.max(1, Math.min(this.dprCap, Math.sqrt(START_PIXELS / (r.width * r.height)))));
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / r.height;
    this.setHomePose();
    // A camera gliding home (after the overlays moved) would land on the home it set out for;
    // it takes the new one when it arrives instead.
    if (this.atHome && this.focused < 0 && !this.holdView) {
      if (this.camAnimating) this.homeMoved = true;
      else { this.applyCam(this.home); this.camTarget.copy(this.home.target); }
    }
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  // ---------------------------------------------------------------- input

  private ray = new THREE.Raycaster();
  private plane = new THREE.Plane(new V3(0, 1, 0), 0);

  /** The space under client point (x, y), or -1. A ray–plane test: no meshes are traversed. */
  pick(x: number, y: number): number {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
    const hit = new V3();
    if (!this.ray.ray.intersectPlane(this.plane, hit)) return -1;
    return spaceAt(hit.x, hit.z);
  }

  private bindPointer() {
    const c = this.canvas;
    // A tap picks; a drag, or any press with a second finger down, is a gesture and picks nothing.
    const down = new Set<number>();
    c.addEventListener('pointerdown', (e) => {
      down.add(e.pointerId);
      this.pickDown = down.size === 1 && e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    });
    c.addEventListener('pointercancel', (e) => { down.delete(e.pointerId); this.pickDown = null; });
    c.addEventListener('pointerup', (e) => {
      down.delete(e.pointerId);
      const d = this.pickDown;
      this.pickDown = null;
      c.classList.remove('grabbing');
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) return;
      this.onPick(this.pick(e.clientX, e.clientY), e.clientX, e.clientY);
    });
    c.addEventListener('pointermove', (e) => {
      if (this.pickDown && Math.hypot(e.clientX - this.pickDown.x, e.clientY - this.pickDown.y) > 6) c.classList.add('grabbing');
      if (this.focused >= 0 || e.pointerType !== 'mouse' || e.buttons) return;
      const i = this.pick(e.clientX, e.clientY);
      if (i !== this.hoverIndex) { this.hoverIndex = i; this.highlight(i); c.classList.toggle('pointer', i >= 0); }
    });
    c.addEventListener('pointerleave', () => { if (this.focused < 0) { this.hoverIndex = -1; this.highlight(-1); } });
  }

  // ---------------------------------------------------------------- frames

  /** Asks for a frame; frames keep coming only while something is moving. */
  invalidate() {
    if (this.running || !this.booted) return;
    this.running = true;
    requestAnimationFrame(this.tick);
  }

  private last = performance.now();

  private tick = (now: number) => {
    const t0 = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    let moving = this.tweens.size > 0;
    let casting = false;
    for (const tw of this.tweens) {
      if (tw.casts) casting = true;
      const p = Math.min(1, (now - tw.t0) / tw.dur);
      tw.fn(tw.e(p), p);
      if (p >= 1) { this.tweens.delete(tw); tw.res(); }
    }
    if (this.chaseStep(dt)) moving = true;
    // A flick keeps the board gliding for a moment after the hand lets go.
    if (!this.camAnimating && this.gestures.enabled && this.gestures.update(dt * 1000)) moving = true;
    this.labels.setView(this.azimuth(), now);
    const flipping = this.labels.moving;
    if (this.labels.tick(now)) moving = true;
    // Plates sit on the labels' price lines, so they follow every flip, including its last frame.
    if (flipping) this.markers.arrange(this.labels);
    const g = this.hlGoal, hl = this.hl;
    const k = 1 - Math.exp(-dt * 22);
    hl.position.x += (g.x - hl.position.x) * k;
    hl.position.z += (g.z - hl.position.z) * k;
    hl.scale.x += (g.sx - hl.scale.x) * k;
    hl.scale.z += (g.sz - hl.scale.z) * k;
    const mat = hl.material as THREE.MeshBasicMaterial;
    mat.opacity += (g.o - mat.opacity) * (1 - Math.exp(-dt * 14));
    hl.visible = mat.opacity > 0.01;
    if (Math.abs(g.o - mat.opacity) > 0.005 || Math.abs(g.x - hl.position.x) > 0.002 || Math.abs(g.z - hl.position.z) > 0.002) moving = true;

    // Shadows depend only on the lights and the objects casting them: a camera move, a label
    // flip or a highlight easing leaves the shadow map as it is.
    if (casting || this.shadowsDirty) this.renderer.shadowMap.needsUpdate = true;
    this.shadowsDirty = false;
    this.markers.update(this.camera, this.width, this.height, this.pieces.map((p) => p.at));
    this.renderer.render(this.scene, this.camera);

    // Frame intervals only count between consecutive drawn frames: a gap after idling is not a slow frame.
    // Resizing the drawing buffer clears it, so a change of resolution always gets one more frame.
    const resized = this.q.prevDrawn && this.adapt(now - this.q.lastAt, now);
    this.q.lastAt = now;
    this.q.prevDrawn = moving;

    const ms = performance.now() - t0;
    const s = this.stats;
    s.frames++;
    s.lastMs = ms;
    this.onFrame?.(now, ms);
    s.avgMs = s.avgMs ? s.avgMs * 0.92 + ms * 0.08 : ms;
    s.calls = this.renderer.info.render.calls;
    s.triangles = this.renderer.info.render.triangles;
    s.pixelRatio = this.renderer.getPixelRatio();
    if (moving || resized) requestAnimationFrame(this.tick);
    else this.running = false;
  };

  /**
   * Adaptive quality. Learns the display's refresh period from the steadiest frame pace, then
   * keeps frames inside it by lowering the render resolution when frames run late and raising it
   * when there is room. A slightly late pace steps down by 0.25×; a far slower one drops in
   * proportion to the pixels it can afford. Changes are at least 1.2 s apart (3 s going up), so
   * the picture never flickers between sizes. Returns true when it changed the resolution.
   */
  private adapt(interval: number, now: number): boolean {
    const q = this.q;
    q.samples.push(interval);
    // Slow frames decide sooner: waiting for 24 of them on a struggling device would take seconds.
    if (q.samples.length < (interval > 50 ? 6 : 24)) return false;
    const sorted = q.samples.sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1], p90 = sorted[Math.floor(sorted.length * 0.9)];
    q.samples = [];
    // Frames cannot come faster than the display refreshes, so a steady pace above 60 Hz reveals
    // a faster display. Rates below 60 are never inferred: a slow device would look like one.
    if (this.quality !== 'auto') return false;
    const hz = RATES.reduce((best, r) => (Math.abs(1000 / r - median) < Math.abs(1000 / best - median) ? r : best), 60);
    if (hz > 60 && 1000 / hz < q.period * 0.97) { q.period = 1000 / hz; this.stats.hz = hz; }
    const dpr = this.renderer.getPixelRatio();
    let next = dpr;
    // The aim is 60 frames a second: chasing a faster display's rate would trade the picture's
    // sharpness for frames few would notice, and switch back and forth between the two.
    const goal = Math.max(q.period, 1000 / 60);
    if (median > goal * 1.35 && dpr > MIN_SCALE && now - q.changedAt > 1200) {
      // Pixel cost scales with the square of the ratio: aim for the period with a little room.
      const fit = dpr * Math.sqrt((goal * 0.9) / median);
      next = Math.max(MIN_SCALE, Math.min(dpr - 0.25, Math.round(fit * 4) / 4));
    } else if (p90 < goal * 1.08 && dpr < this.dprCap && now - q.changedAt > 3000) next = Math.min(this.dprCap, dpr + 0.25);
    if (next === dpr) return false;
    q.changedAt = now;
    this.renderer.setPixelRatio(next);
    this.renderer.setSize(this.width, this.height, false);
    return true;
  }

  /** How the picture's resolution is chosen; see `setQuality`. */
  private quality: Quality = 'auto';

  /**
   * `auto` adapts the resolution to keep 60 frames a second (see `adapt`); `sharp` always draws
   * at the screen's full resolution (up to 3×); `fast` draws about one pixel per CSS pixel (0.75×
   * on a screen of ordinary density), for steady frames and less battery on a slow device.
   */
  setQuality(mode: Quality) {
    this.quality = mode;
    const dpr = window.devicePixelRatio || 1;
    const ratio = mode === 'sharp' ? Math.min(dpr, 3) : mode === 'fast' ? Math.max(0.75, Math.min(1, dpr * 0.5)) : this.dprCap;
    this.q.samples = [];
    this.q.changedAt = performance.now();
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
    this.invalidate();
  }

  /** Frees the GPU resources; the scene cannot be used afterwards. */
  dispose() {
    this.tweens.clear();
    for (const rt of this.prints) rt.dispose();
    this.copier?.material.dispose();
    this.gestures.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) { for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose(); mat.dispose(); }
    });
    this.renderer.dispose();
  }
}

/** Resolves in a new task: a message, which unlike a timeout is not delayed in background tabs. */
const nextTask = () => new Promise<void>((resolve) => {
  const c = new MessageChannel();
  c.port1.onmessage = () => resolve();
  c.port2.postMessage(0);
});

/** An angle wrapped to (−π, π]. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
