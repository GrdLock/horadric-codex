// One model on its own, for the Model tab of Actor and Appearance pages: the map's model parts and textures
// (same backend commands and binary layout), lit like the map, with the map's orbit / pan / dolly controls.
import * as THREE from 'three';
import { PivotControls } from './camera3d';
import type { LoadedModel } from './api';

const BACKGROUND = 0x2a2a30;
const FALLBACK_COLOUR: [number, number, number] = [0.6, 0.6, 0.6];

/** Effect shells and helper meshes (no texture, `fx*` materials) are hidden unless asked for. */
export function isEffectPart(material: string | undefined, texture: number | undefined): boolean {
  return !texture && /^fx/i.test(material ?? '');
}

export class ModelScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  readonly controls: PivotControls;
  private root = new THREE.Group();
  private materials = new Map<string, THREE.MeshLambertMaterial>();
  private textures = new Map<number, THREE.Texture>();
  private waiting = new Map<number, THREE.MeshLambertMaterial[]>();
  private width = 1;
  private height = 1;
  private dirty = true;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.background = new THREE.Color(BACKGROUND);
    this.camera.up.set(0, 0, 1);
    this.controls = new PivotControls(this.camera, canvas, (x, y) => this.pick(x, y), () => (this.dirty = true));
    const hemi = new THREE.HemisphereLight(0xfff3dd, 0x4a4038, 1.8);
    hemi.position.set(0, 0, 1);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff0d6, 2.2);
    key.position.set(-0.6, -0.8, 1).multiplyScalar(10);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xd0e0ff, 0.8);
    rim.position.set(0.8, 0.6, 0.4).multiplyScalar(10);
    this.scene.add(rim);
    this.scene.add(this.root);
    this.renderer.setAnimationLoop(() => {
      if (!this.dirty) return;
      this.dirty = false;
      this.renderer.render(this.scene, this.camera);
    });
  }

  private pick(x: number, y: number): THREE.Vector3 | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1), this.camera);
    const hit = ray.intersectObjects(this.root.children, true)[0];
    return hit ? hit.point.clone() : null;
  }

  private material(texture: number | undefined, alpha: boolean, colour: [number, number, number] | undefined) {
    const key = texture ? `t${texture}${alpha ? 'a' : ''}` : `c${(colour ?? FALLBACK_COLOUR).join(',')}`;
    let m = this.materials.get(key);
    if (m) return m;
    const c = colour ?? FALLBACK_COLOUR;
    m = new THREE.MeshLambertMaterial({
      color: new THREE.Color().setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace),
      side: THREE.DoubleSide,
      alphaTest: texture && alpha ? 0.45 : 0,
    });
    if (texture) {
      const t = this.textures.get(texture);
      if (t) {
        m.map = t;
        m.color.set(0xffffff);
      } else this.waiting.set(texture, [...(this.waiting.get(texture) ?? []), m]);
    }
    this.materials.set(key, m);
    return m;
  }

  /** Shows the parts of one level of detail (0 = the most detailed). Returns how many parts were drawn. */
  setModel(model: LoadedModel, lod: number, effects: boolean): number {
    for (const child of [...this.root.children]) {
      this.root.remove(child);
      (child as THREE.Mesh).geometry.dispose();
    }
    let drawn = 0;
    for (const { part, positions, uvs, normals, indices } of model.parts) {
      if (part.lod !== lod || (!effects && isEffectPart(part.material, part.texture))) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs.slice(), 2));
      geo.setAttribute('normal', new THREE.BufferAttribute(normals.slice(), 3, true));
      geo.setIndex(new THREE.BufferAttribute(indices.slice(), 1));
      this.root.add(new THREE.Mesh(geo, this.material(part.texture, part.alpha, part.color)));
      drawn += 1;
    }
    this.dirty = true;
    return drawn;
  }

  /** Points the camera at the whole model from the front-left, a little above. */
  frame() {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 0.05);
    const dist = r / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.1;
    this.camera.near = Math.max(0.001, r / 200);
    this.camera.far = r * 200 + dist;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).add(new THREE.Vector3(-0.55, -0.75, 0.35).normalize().multiplyScalar(dist));
    this.controls.update();
    this.dirty = true;
  }

  /** Textures the shown materials are waiting for. */
  wantedTextures(): number[] {
    return [...this.waiting.keys()];
  }

  setTexture(sno: number, rgba: Uint8Array<ArrayBuffer>, width: number, height: number) {
    const t = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    this.textures.set(sno, t);
    for (const m of this.waiting.get(sno) ?? []) {
      m.map = t;
      m.color.set(0xffffff);
      m.needsUpdate = true;
    }
    this.waiting.delete(sno);
    this.dirty = true;
  }

  setSize(width: number, height: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.controls.dispose();
    this.root.children.forEach((c) => (c as THREE.Mesh).geometry.dispose());
    this.materials.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.renderer.dispose();
  }
}
