// The 3D scene of one area, drawn with three.js: heightfield ground, instanced models with near/far detail,
// rings for markers that have no model, labels, camera presets and picking. No React here: Map3D.tsx creates
// it and load3d.ts feeds it data as it arrives.
import * as THREE from 'three';
import { PivotControls } from './camera3d';
import type { Area, Instances, LoadedModel, ModelPart } from './api';
import { cameraViews, medianZ, nearDistance, sectionColour, splitLod, type CameraView, type V3 } from './lod';
import { dropPixelsAfterUpload } from './texmem';
import { labelSearchText, tagColour } from './view2d';

const OUTDOOR_SKY = 0xcdb995;
const INDOOR_SKY = 0x1d1a17;
const FALLBACK_COLOUR: V3 = [0.6, 0.58, 0.55];
/** Most labels shown at once (nearest first). */
const MAX_LABELS = 120;

export type PickHit =
  | { kind: 'instance'; batch: number; index: number; point: V3 }
  | { kind: 'label'; label: number; point: V3 }
  | { kind: 'ground'; tile: number; point: V3 };

export interface SceneStats {
  instances: number;
  near: number;
  far: number;
  placeholders: number;
}

interface InstanceSet {
  batch: number;
  tag: string;
  kind: 'model' | 'helper' | 'greybox' | 'placeholder';
  n: number;
  pos: Float32Array;
  mtx: Float32Array;
  r: number;
  hasFar: boolean;
  near: THREE.InstancedMesh[];
  far: THREE.InstancedMesh[];
  nearIdx: Int32Array;
  farIdx: Int32Array;
  /** The near/far order last uploaded to the GPU, to skip uploads when nothing changed. */
  prevNear: Int32Array;
  prevFar: Int32Array;
  /** Instances in the uploaded near/far buffers (-1 before the first split). */
  uploaded: [number, number];
  /** Instances drawn now (0 while hidden), for the stats. */
  drawn: [number, number];
  /** Added since the last split. */
  fresh: boolean;
}

interface LabelItem {
  p: THREE.Vector3;
  text: string;
  /** Lowercase name and prefab chain, what the highlight box matches (as in 2D). */
  search: string;
  tag: string;
  zone: boolean;
  index: number;
}

/** "hsl(h s% l%)" (what tagColour returns) as a three.js colour. */
export function cssHsl(css: string): THREE.Color {
  const m = /hsl\(\s*([\d.]+)[\s,]+([\d.]+)%[\s,]+([\d.]+)%/.exec(css);
  const c = new THREE.Color();
  return m ? c.setHSL(Number(m[1]) / 360, Number(m[2]) / 100, Number(m[3]) / 100, THREE.SRGBColorSpace) : c.set(0x5ff0d0);
}

export class AreaScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: PivotControls;
  private groups = new Map<string, THREE.Group>();
  private sets: InstanceSet[] = [];
  private geos = new Map<number, { parts: { geo: THREE.BufferGeometry; part: ModelPart }[]; model: LoadedModel }>();
  private materials = new Map<string, THREE.MeshLambertMaterial>();
  private textures = new Map<number, THREE.Texture>();
  private waiting = new Map<number, THREE.MeshLambertMaterial[]>();
  private groundMaterial: THREE.MeshLambertMaterial | null = null;
  private groundTexture: number | null = null;
  private placeholderGeo: THREE.BoxGeometry | null = null;
  private labels: LabelItem[] = [];
  private labelPool: HTMLDivElement[] = [];
  private pin: { mesh: THREE.Group; label: LabelItem } | null = null;
  private ringMeshes: THREE.InstancedMesh[] = [];
  private inst: Instances | null = null;
  private lastCam = new THREE.Vector3(1e9, 0, 0);
  private lastRelod = 0;
  /** New instances arrived: re-sort them on the next tick (once, not per model). */
  private stale = false;
  private dirty = true;
  private width = 1;
  private height = 1;
  private hidden = { helper: true, greybox: true };
  private showLabels = true;
  private query = '';
  private drawDistance: number;
  private stats: SceneStats = { instances: 0, near: 0, far: 0, placeholders: 0 };
  views: CameraView[] = [];
  onStats: ((s: SceneStats) => void) | null = null;
  /** A label pill was clicked (index into `area.labels`). */
  onLabelClick: ((label: number) => void) | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    private labelRoot: HTMLElement,
    private area: Area,
    drawDistance: number,
  ) {
    this.drawDistance = drawDistance;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const sky = new THREE.Color(area.interior ? INDOOR_SKY : OUTDOOR_SKY);
    this.scene.background = sky;
    this.scene.fog = new THREE.Fog(sky, drawDistance * 0.3, drawDistance);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.3, drawDistance * 1.5);
    this.camera.up.set(0, 0, 1);
    this.controls = new PivotControls(
      this.camera,
      canvas,
      (x, y) => {
        const hit = this.pick(x, y);
        return hit ? new THREE.Vector3(...hit.point) : null;
      },
      () => (this.dirty = true),
    );
    const hemi = new THREE.HemisphereLight(
      area.interior ? 0xf2e6d0 : 0xfff3dd,
      area.interior ? 0x4a4038 : 0x6a5840,
      area.interior ? 2.1 : 1.6,
    );
    hemi.position.set(0, 0, 1);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff0d6, area.interior ? 1.2 : 2.4);
    sun.position.set(-0.45, -0.35, 1).multiplyScalar(100);
    this.scene.add(sun);
    this.views = cameraViews(area.bounds, 0, area.interior);
    this.goTo('overview');
    this.renderer.setAnimationLoop((t) => this.frame(t));
  }

  // ---- sizing, camera, settings ----

  setSize(width: number, height: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  goTo(key: CameraView['key']) {
    const v = this.views.find((x) => x.key === key) ?? this.views[0];
    if (!v) return;
    this.camera.position.set(...v.position);
    this.controls.target.set(...v.target);
    this.controls.update();
    this.relod('all');
  }

  setDrawDistance(d: number) {
    this.drawDistance = d;
    const fog = this.scene.fog as THREE.Fog;
    fog.near = d * 0.3;
    fog.far = d;
    this.camera.far = d * 1.5;
    this.camera.updateProjectionMatrix();
    this.relod('all');
  }

  /** Shows or hides each tag's group (keys not listed are left as they are). */
  setTagsVisible(on: Record<string, boolean>) {
    for (const [key, v] of Object.entries(on)) this.group(key).visible = v;
    this.relod('all');
  }

  get instances(): Instances | null {
    return this.inst;
  }

  setHidden(helper: boolean, greybox: boolean) {
    this.hidden = { helper, greybox };
    this.relod('all');
  }

  setLabels(show: boolean, query: string) {
    this.showLabels = show;
    this.query = query;
    this.dirty = true;
  }

  private group(key: string): THREE.Group {
    let g = this.groups.get(key);
    if (!g) {
      g = new THREE.Group();
      g.name = key;
      this.scene.add(g);
      this.groups.set(key, g);
    }
    return g;
  }

  // ---- instances ----

  /** The area's instance buffer; also re-aims the camera at the ground level of what's placed. */
  setInstances(inst: Instances) {
    this.inst = inst;
    const pos = new Float32Array(Math.min(inst.count, 8000) * 3);
    const step = Math.max(1, Math.floor(inst.count / 8000));
    for (let i = 0, k = 0; i < inst.count && k < pos.length; i += step, k += 3) {
      pos[k] = inst.floats[i * 11];
      pos[k + 1] = inst.floats[i * 11 + 1];
      pos[k + 2] = inst.floats[i * 11 + 2];
    }
    this.views = cameraViews(this.area.bounds, medianZ(pos), this.area.interior);
    this.goTo('overview');
  }

  // ---- textures and materials ----

  private material(texture: number | null | undefined, alpha: boolean, colour: V3 | null | undefined) {
    const key = texture ? `t${texture}${alpha ? 'a' : ''}` : `c${(colour ?? FALLBACK_COLOUR).join(',')}`;
    let m = this.materials.get(key);
    if (m) return m;
    const c = colour ?? FALLBACK_COLOUR;
    m = new THREE.MeshLambertMaterial({
      color: new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace),
      side: THREE.DoubleSide,
      alphaTest: texture && alpha ? 0.45 : 0,
    });
    if (texture) this.whenTexture(texture, m);
    this.materials.set(key, m);
    return m;
  }

  private whenTexture(sno: number, m: THREE.MeshLambertMaterial) {
    const t = this.textures.get(sno);
    if (t) {
      m.map = t;
      m.color.set(0xffffff);
      m.needsUpdate = true;
    } else {
      const list = this.waiting.get(sno) ?? [];
      list.push(m);
      this.waiting.set(sno, list);
    }
  }

  /** Textures to load, in the order they were first needed. */
  wantedTextures(): number[] {
    return [...this.waiting.keys()];
  }

  setTexture(sno: number, rgba: Uint8Array<ArrayBuffer>, width: number, height: number) {
    if (this.textures.has(sno)) return;
    const t = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    t.needsUpdate = true;
    dropPixelsAfterUpload(t);
    this.textures.set(sno, t);
    for (const m of this.waiting.get(sno) ?? []) {
      m.map = t;
      m.color.set(0xffffff);
      m.needsUpdate = true;
    }
    this.waiting.delete(sno);
    this.dirty = true;
  }

  /** A texture that couldn't be read: its materials keep their average colour. */
  dropTexture(sno: number) {
    this.waiting.delete(sno);
  }

  // ---- ground ----

  /**
   * The ground of one tile from its collision heightfield, textured with the area's most common terrain
   * texture and tinted by each section's colour and the walkable mask (`mask`: one value per minimap pixel,
   * rows = world x, columns = world y). The game's layer blending isn't decoded; this approximates it.
   */
  addGround(tileIndex: number, n: number, cell: number, heights: Float32Array, mask: { data: Uint8Array; w: number; h: number } | null) {
    const tile = this.area.tiles[tileIndex];
    if (!tile || n < 2) return;
    const mats = this.area.terrainMaterials;
    if (!this.groundMaterial) {
      // the most common textured section material across the area is the base everything is tinted against
      const count = new Map<string, number>();
      for (const t of this.area.tiles) for (const s of t.sections) if (s.material !== null) count.set(String(s.material), (count.get(String(s.material)) ?? 0) + 1);
      const best = [...count.entries()].filter(([k]) => mats[k]?.texture).sort((a, b) => b[1] - a[1])[0]?.[0];
      const base: V3 = (best && mats[best]?.color) || (this.area.interior ? [0.37, 0.34, 0.3] : [0.54, 0.5, 0.44]);
      this.groundMaterial = new THREE.MeshLambertMaterial({
        color: new THREE.Color().setRGB(base[0], base[1], base[2], THREE.LinearSRGBColorSpace),
        vertexColors: true,
        side: THREE.DoubleSide,
      });
      this.groundMaterial.userData.base = base;
      const tex = best ? mats[best]?.texture : null;
      if (tex) {
        this.groundTexture = tex;
        this.whenTexture(tex, this.groundMaterial);
      }
    }
    const base = this.groundMaterial.userData.base as V3;
    const L = Math.max(tile.lines, 1);
    const sec: V3[][] = Array.from({ length: L }, () => Array.from({ length: L }, () => base));
    for (const s of tile.sections) {
      const c = s.material !== null ? mats[String(s.material)]?.color : null;
      if (c && s.line < L && s.sec < L) sec[s.line][s.sec] = c;
    }
    const count = n * n;
    const pos = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const col = new Float32Array(count * 3);
    for (let ix = 0; ix < n; ix++) {
      for (let iy = 0; iy < n; iy++) {
        const k = ix * n + iy;
        const wx = tile.p[0] + ix * cell;
        const wy = tile.p[1] + iy * cell;
        pos[k * 3] = wx;
        pos[k * 3 + 1] = wy;
        pos[k * 3 + 2] = heights[k];
        uv[k * 2] = wx / 4;
        uv[k * 2 + 1] = wy / 4;
        const u = ix / (n - 1);
        const v = iy / (n - 1);
        let shade = 1;
        if (mask) {
          const r = Math.min(mask.h - 1, Math.round(u * (mask.h - 1)));
          const c = Math.min(mask.w - 1, Math.round(v * (mask.w - 1)));
          shade = 0.78 + 0.32 * (mask.data[(r * mask.w + c) * 4] / 255);
        }
        const mix = sectionColour(sec, L, u, v);
        for (let c = 0; c < 3; c++) col[k * 3 + c] = Math.min(Math.max(mix[c] / Math.max(base[c], 0.01), 0.45), 1.6) * shade;
      }
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let q = 0;
    for (let i = 0; i < n - 1; i++) {
      for (let j = 0; j < n - 1; j++) {
        const a = i * n + j;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        idx.set([a, c, b, b, c, d], q);
        q += 6;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.groundMaterial);
    mesh.userData.ground = tileIndex;
    this.group('terrain').add(mesh);
    this.dirty = true;
  }

  // ---- models ----

  /** Adds a loaded model and every batch that places it; the textures it needs show up in `wantedTextures`. */
  addModel(model: LoadedModel, batches: number[]) {
    if (!this.inst) return;
    const usable = !model.problem && model.parts.length > 0;
    if (usable && !this.geos.has(model.sno)) {
      this.geos.set(model.sno, {
        model,
        parts: model.parts.map(({ part, positions, uvs, normals, indices }) => {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
          geo.setAttribute('uv', new THREE.BufferAttribute(uvs.slice(), 2));
          geo.setAttribute('normal', new THREE.BufferAttribute(normals.slice(), 3, true));
          geo.setIndex(new THREE.BufferAttribute(indices.slice(), 1));
          return { geo, part };
        }),
      });
    }
    const m4 = new THREE.Matrix4();
    const P = new THREE.Vector3();
    const Q = new THREE.Quaternion();
    const S = new THREE.Vector3();
    for (const bi of batches) {
      const b = this.area.batches[bi];
      if (!b) continue;
      const tag = this.area.tags[b.tag]?.key ?? 'static';
      const kind: InstanceSet['kind'] = usable
        ? model.helper
          ? 'helper'
          : model.greybox
            ? 'greybox'
            : 'model'
        : model.problem?.kind === 'encrypted'
          ? 'placeholder'
          : 'model';
      if (!usable && kind !== 'placeholder') continue;
      const mtx = new Float32Array(b.count * 16);
      const pos = new Float32Array(b.count * 3);
      let smax = 1;
      for (let i = 0; i < b.count; i++) {
        const k = (b.offset + i) * 11;
        const f = this.inst.floats;
        P.set(f[k], f[k + 1], f[k + 2]);
        Q.set(f[k + 3], f[k + 4], f[k + 5], f[k + 6]);
        S.set(f[k + 7], f[k + 8], f[k + 9]);
        m4.compose(P, Q, S).toArray(mtx, i * 16);
        pos[i * 3] = f[k];
        pos[i * 3 + 1] = f[k + 1];
        pos[i * 3 + 2] = f[k + 2];
        smax = Math.max(smax, Math.abs(f[k + 7]), Math.abs(f[k + 8]), Math.abs(f[k + 9]));
      }
      const set: InstanceSet = {
        batch: bi,
        tag,
        kind,
        n: b.count,
        pos,
        mtx,
        r: (usable ? model.radius || 2 : 1) * smax,
        hasFar: false,
        near: [],
        far: [],
        nearIdx: new Int32Array(b.count),
        farIdx: new Int32Array(b.count),
        prevNear: new Int32Array(b.count),
        prevFar: new Int32Array(b.count),
        uploaded: [-1, -1],
        drawn: [0, 0],
        fresh: true,
      };
      const make = (geo: THREE.BufferGeometry, mat: THREE.Material, far: boolean) => {
        const im = new THREE.InstancedMesh(geo, mat, b.count);
        im.instanceMatrix.array.set(mtx);
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.computeBoundingSphere(); // over every instance; kept while the drawn count changes
        im.userData.set = set;
        im.userData.far = far;
        (far ? set.far : set.near).push(im);
        this.group(tag).add(im);
      };
      if (kind === 'placeholder') {
        this.placeholderGeo ??= new THREE.BoxGeometry(1.5, 1.5, 1.5);
        make(this.placeholderGeo, this.material(null, false, [0.42, 0.42, 0.45]), false);
        this.stats.placeholders += b.count;
      } else {
        const g = this.geos.get(model.sno)!;
        set.hasFar = g.parts.some((p) => p.part.lod === 1);
        for (const { geo, part } of g.parts) make(geo, this.material(part.texture, part.alpha, part.color), part.lod === 1);
      }
      this.sets.push(set);
      this.stats.instances += b.count;
    }
    this.stale = true;
    this.dirty = true;
  }

  // ---- markers without a model: rings on the ground ----

  setMarkers() {
    const byTag = new Map<string, number[]>();
    const search = labelSearchText(this.area);
    this.area.labels.forEach((l, i) => {
      const tag = this.area.tags[this.area.sources[l.source]?.tag]?.key;
      if (!tag) return;
      this.labels.push({
        p: new THREE.Vector3(l.p[0], l.p[1], l.p[2] + 2.5),
        text: l.name,
        search: search[i],
        tag,
        zone: tag.startsWith('zone:'),
        index: i,
      });
      if (!l.model) byTag.set(tag, [...(byTag.get(tag) ?? []), i]);
    });
    const ring = new THREE.RingGeometry(0.7, 0.95, 40);
    const m4 = new THREE.Matrix4();
    for (const [tag, list] of byTag) {
      const mat = new THREE.MeshBasicMaterial({ color: cssHsl(tagColour(tag)), transparent: true, opacity: 0.85, side: THREE.DoubleSide });
      const im = new THREE.InstancedMesh(ring, mat, list.length);
      list.forEach((li, k) => {
        const p = this.area.labels[li].p;
        im.setMatrixAt(k, m4.makeTranslation(p[0], p[1], p[2] + 0.08));
      });
      im.computeBoundingSphere();
      im.userData.labels = list;
      this.ringMeshes.push(im);
      this.group(tag).add(im);
    }
    this.dirty = true;
  }

  // ---- near/far switching ----

  /**
   * Splits instances into near (full model) and far (simple version or none) for the camera position.
   * 'camera': only when the camera moved; 'new': the sets added since the last split, or all of them if the
   * camera moved; 'all': every set (a toggle or a setting changed). Buffers are uploaded only when they change.
   */
  private relod(mode: 'all' | 'new' | 'camera') {
    const c = this.camera.position;
    const moved = c.distanceToSquared(this.lastCam) >= 16;
    if (mode === 'camera' && !moved) return;
    const every = mode === 'all' || moved;
    if (every) this.lastCam.copy(c);
    const cam: V3 = [c.x, c.y, c.z];
    let near = 0;
    let far = 0;
    for (const s of this.sets) {
      if (every || s.fresh) this.split(s, cam);
      near += s.drawn[0];
      far += s.drawn[1];
    }
    this.stats.near = near;
    this.stats.far = far;
    this.onStats?.({ ...this.stats });
    this.dirty = true;
  }

  private split(s: InstanceSet, cam: V3) {
    s.fresh = false;
    const shown =
      this.group(s.tag).visible &&
      !(s.kind === 'helper' && this.hidden.helper) &&
      !(s.kind === 'greybox' && this.hidden.greybox);
    if (!shown) {
      for (const m of s.near) m.visible = false;
      for (const m of s.far) m.visible = false;
      s.drawn = [0, 0];
      return;
    }
    const [a, b] = splitLod(s.pos, s.n, cam, nearDistance(s.r, this.drawDistance), this.drawDistance, s.r, s.hasFar, s.nearIdx, s.farIdx);
    const fill = (meshes: THREE.InstancedMesh[], idx: Int32Array, prev: Int32Array, count: number, k: 0 | 1) => {
      let same = count === s.uploaded[k];
      for (let j = 0; same && j < count; j++) same = idx[j] === prev[j];
      if (!same) {
        prev.set(idx.subarray(0, count));
        s.uploaded[k] = count;
        for (const m of meshes) {
          const arr = m.instanceMatrix.array as Float32Array;
          for (let j = 0; j < count; j++) arr.set(s.mtx.subarray(idx[j] * 16, idx[j] * 16 + 16), j * 16);
          m.instanceMatrix.clearUpdateRanges();
          m.instanceMatrix.addUpdateRange(0, count * 16);
          m.instanceMatrix.needsUpdate = true;
        }
      }
      for (const m of meshes) {
        m.count = count;
        m.visible = count > 0;
      }
    };
    fill(s.near, s.nearIdx, s.prevNear, a, 0);
    fill(s.far, s.farIdx, s.prevFar, b, 1);
    s.drawn = [a, b];
  }

  // ---- the pin of a "Show on map" link ----

  /** A gold pin standing on a place, labelled; null removes it. */
  setPin(p: V3 | null) {
    if (this.pin) {
      this.scene.remove(this.pin.mesh);
      this.pin.mesh.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.geometry.dispose();
          (m.material as THREE.Material).dispose();
        }
      });
      this.pin = null;
    }
    if (p) {
      const g = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({ color: 0xd9b26a, fog: false });
      const needle = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 12, 8), mat);
      needle.rotation.x = Math.PI / 2; // cylinders stand on y; this scene's up is z
      needle.position.z = 6;
      const head = new THREE.Mesh(new THREE.SphereGeometry(1.6, 20, 14), mat.clone());
      head.position.z = 13;
      g.add(needle, head);
      g.position.set(p[0], p[1], p[2]);
      this.scene.add(g);
      const label: LabelItem = {
        p: new THREE.Vector3(p[0], p[1], p[2] + 15),
        text: 'Pinned place',
        search: '',
        tag: '',
        zone: false,
        index: -1,
      };
      this.pin = { mesh: g, label };
    }
    this.dirty = true;
  }

  // ---- labels ----

  private updateLabels() {
    const root = this.labelRoot;
    const shown: { item: LabelItem; d: number }[] = [];
    if (this.showLabels || this.query) {
      const cam = this.camera.position;
      for (const item of this.labels) {
        if (!this.group(item.tag).visible) continue;
        const hit = this.query !== '' && item.search.includes(this.query);
        if (!hit && (!this.showLabels || !item.zone)) continue;
        // highlighted markers show as far as models are drawn, other zone labels only up close
        const d = cam.distanceTo(item.p);
        if (d > (hit ? this.drawDistance : 60)) continue;
        shown.push({ item, d });
      }
      shown.sort((x, y) => x.d - y.d);
      shown.length = Math.min(shown.length, MAX_LABELS);
    }
    if (this.pin) shown.unshift({ item: this.pin.label, d: 0 });
    const v = new THREE.Vector3();
    let used = 0;
    for (const { item } of shown) {
      v.copy(item.p).project(this.camera);
      if (v.z > 1) continue;
      let el = this.labelPool[used];
      if (!el) {
        const pill = document.createElement('div');
        pill.style.cssText =
          'position:absolute;transform:translate(-50%,-130%);padding:1px 6px;border-radius:4px;font-size:11px;white-space:nowrap;pointer-events:none;border:1px solid;';
        // a click on a pill picks its label, like clicking its anchor in the scene
        pill.addEventListener('click', (e) => {
          const i = Number(pill.dataset.label);
          if (i >= 0) {
            e.stopPropagation();
            this.onLabelClick?.(i);
          }
        });
        // the wheel still moves the camera over a pill
        pill.addEventListener(
          'wheel',
          (e) => {
            e.preventDefault();
            this.renderer.domElement.dispatchEvent(new WheelEvent('wheel', e));
          },
          { passive: false },
        );
        el = pill;
        root.appendChild(el);
        this.labelPool.push(el);
      }
      const hit = item === this.pin?.label || (this.query !== '' && item.search.includes(this.query));
      el.textContent = item.text;
      el.dataset.label = String(item.index);
      el.style.pointerEvents = item.index >= 0 ? 'auto' : 'none';
      el.style.cursor = item.index >= 0 ? 'pointer' : '';
      el.style.background = hit ? 'rgba(60, 46, 10, 0.9)' : item.zone ? 'rgba(14, 22, 40, 0.85)' : 'rgba(10, 30, 28, 0.85)';
      el.style.color = hit ? '#ffe7a8' : item.zone ? '#9cc8ff' : '#7ff5dc';
      el.style.borderColor = hit ? '#d9b26a' : item.zone ? '#3a5a8a' : '#2f8f7c';
      el.style.left = `${((v.x + 1) / 2) * this.width}px`;
      el.style.top = `${((1 - v.y) / 2) * this.height}px`;
      el.style.display = 'block';
      used++;
    }
    for (let i = used; i < this.labelPool.length; i++) this.labelPool[i].style.display = 'none';
  }

  // ---- picking ----

  pick(x: number, y: number): PickHit | null {
    const ray = new THREE.Raycaster();
    ray.far = this.drawDistance;
    ray.setFromCamera(new THREE.Vector2((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
    const objects: THREE.Object3D[] = [];
    this.scene.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh) objects.push(o);
    });
    for (const hit of ray.intersectObjects(objects, false)) {
      const o = hit.object;
      const point: V3 = [hit.point.x, hit.point.y, hit.point.z];
      if (o.userData.set && hit.instanceId !== undefined) {
        const s = o.userData.set as InstanceSet;
        const idx = o.userData.far ? s.farIdx : s.nearIdx;
        return { kind: 'instance', batch: s.batch, index: idx[hit.instanceId], point };
      }
      if (o.userData.labels && hit.instanceId !== undefined) {
        return { kind: 'label', label: (o.userData.labels as number[])[hit.instanceId], point };
      }
      if (o.userData.ground !== undefined) return { kind: 'ground', tile: o.userData.ground as number, point };
    }
    return null;
  }

  // ---- the loop ----

  private frame(t: number) {
    if (t - this.lastRelod > 200) {
      this.lastRelod = t;
      this.relod(this.stale ? 'new' : 'camera');
      this.stale = false;
    }
    // three.js redraws only when something changed: the camera, the data or a texture
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
    this.updateLabels();
  }

  /** Forces a redraw (e.g. after the canvas was resized). */
  invalidate() {
    this.dirty = true;
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.controls.dispose();
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        geos.add(m.geometry);
        for (const x of Array.isArray(m.material) ? m.material : [m.material]) mats.add(x);
        if ((m as THREE.InstancedMesh).isInstancedMesh) (m as THREE.InstancedMesh).dispose();
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.labelPool.forEach((el) => el.remove());
    this.renderer.dispose();
  }

  /** The texture the ground is waiting for, if any. */
  get groundTextureSno() {
    return this.groundTexture;
  }
}
