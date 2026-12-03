// Camera controls for the 3D map, built around the point under the cursor:
// - left drag orbits around that point (yaw about world up, pitch about the camera's right axis);
// - right or middle drag (or shift + left) pans so the grabbed point stays under the cursor, so panning speed
//   follows the distance to what you grabbed;
// - the wheel dollies toward the cursor by a share of the distance to what is under it, and keeps a minimum step
//   so you can move through walls and past the point.
// World up is +z. The math is in pure functions so it can be tested without WebGL.
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 0, 1);
/** Radians per pixel dragged. */
const ROTATE_SPEED = 0.005;
/** Share of the distance travelled per wheel notch (100 delta units). */
const DOLLY_SHARE = 0.18;
/** Smallest step per wheel notch, in metres: dollying never stalls at a surface. */
const MIN_STEP = 1.5;
/** Keeps the camera from flipping over the pole. */
const MIN_POLAR = 0.02;

/** Orbits a camera around `pivot`: yaw about world up, then pitch about the camera's right axis (a positive
 *  pitch raises the view toward the horizon; negative looks further down). */
export function orbit(
  position: THREE.Vector3,
  quaternion: THREE.Quaternion,
  pivot: THREE.Vector3,
  yaw: number,
  pitch: number,
): void {
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion);
  // clamp the pitch so the view direction stays off the poles
  const polar = Math.acos(THREE.MathUtils.clamp(-forward.dot(UP), -1, 1)); // 0: looking straight down
  const next = THREE.MathUtils.clamp(polar + pitch, MIN_POLAR, Math.PI - MIN_POLAR);
  // turning about the camera's right axis by a positive angle tilts the view up (polar grows)
  const p = next - polar;
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);
  const q = new THREE.Quaternion().setFromAxisAngle(UP, yaw).multiply(new THREE.Quaternion().setFromAxisAngle(right, p));
  position.sub(pivot).applyQuaternion(q).add(pivot);
  quaternion.premultiply(q).normalize();
}

/** How far one wheel event moves the camera toward a point `distance` away (negative: away from it). */
export function dollyStep(distance: number | null, deltaY: number): number {
  const notches = -deltaY / 100;
  const base = distance !== null && Number.isFinite(distance) ? Math.max(distance, 0) : 40;
  const step = base * (1 - Math.exp(-DOLLY_SHARE * Math.abs(notches)));
  return Math.sign(notches) * Math.max(step, MIN_STEP * Math.min(Math.abs(notches), 3));
}

/** The point where a ray meets the plane through `point` facing the camera (null when parallel). */
export function onViewPlane(ray: THREE.Ray, point: THREE.Vector3, forward: THREE.Vector3): THREE.Vector3 | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(forward, point);
  return ray.intersectPlane(plane, new THREE.Vector3());
}

type Pick = (x: number, y: number) => THREE.Vector3 | null;

export class PivotControls {
  /** Where the camera looks when a preset view is applied (kept for goTo). */
  readonly target = new THREE.Vector3();
  enabled = true;
  private drag: { mode: 'orbit' | 'pan'; x: number; y: number; pivot: THREE.Vector3; moved: boolean } | null = null;
  private wheelPivot: { x: number; y: number; at: number; point: THREE.Vector3 | null } | null = null;
  private readonly ray = new THREE.Raycaster();

  constructor(
    private camera: THREE.PerspectiveCamera,
    private dom: HTMLElement,
    private pick: Pick,
    private onChange: () => void,
  ) {
    dom.addEventListener('pointerdown', this.down);
    dom.addEventListener('pointermove', this.move);
    dom.addEventListener('pointerup', this.up);
    dom.addEventListener('pointercancel', this.up);
    dom.addEventListener('wheel', this.wheel, { passive: false });
    dom.addEventListener('contextmenu', this.noMenu);
  }

  /** Points the camera at `target` (after a preset view moved the camera). */
  update() {
    this.camera.up.copy(UP);
    this.camera.lookAt(this.target);
  }

  dispose() {
    this.dom.removeEventListener('pointerdown', this.down);
    this.dom.removeEventListener('pointermove', this.move);
    this.dom.removeEventListener('pointerup', this.up);
    this.dom.removeEventListener('pointercancel', this.up);
    this.dom.removeEventListener('wheel', this.wheel);
    this.dom.removeEventListener('contextmenu', this.noMenu);
  }

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.dom.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private rayAt(x: number, y: number): THREE.Ray {
    const r = this.dom.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((x / Math.max(r.width, 1)) * 2 - 1, -(y / Math.max(r.height, 1)) * 2 + 1), this.camera);
    return this.ray.ray;
  }

  /** What is under the cursor, or a point on the ray at the current target's depth. */
  private pivotAt(x: number, y: number): THREE.Vector3 {
    const hit = this.pick(x, y);
    if (hit) return hit;
    const ray = this.rayAt(x, y);
    const depth = Math.max(this.camera.position.distanceTo(this.target), 10);
    return ray.at(depth, new THREE.Vector3());
  }

  private forward(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
  }

  /** Keeps `target` on the view ray at the pivot's depth (so presets and LOD see a sensible focus). */
  private retarget(pivot: THREE.Vector3) {
    const f = this.forward();
    const depth = Math.max(pivot.clone().sub(this.camera.position).dot(f), 1);
    this.target.copy(this.camera.position).addScaledVector(f, depth);
  }

  private down = (e: PointerEvent) => {
    if (!this.enabled) return;
    const [x, y] = this.local(e);
    const pan = e.button === 1 || e.button === 2 || (e.button === 0 && e.shiftKey);
    if (e.button !== 0 && !pan) return;
    this.drag = { mode: pan ? 'pan' : 'orbit', x, y, pivot: this.pivotAt(x, y), moved: false };
    this.dom.setPointerCapture?.(e.pointerId);
  };

  private move = (e: PointerEvent) => {
    const d = this.drag;
    if (!d) return;
    const [x, y] = this.local(e);
    const dx = x - d.x;
    const dy = y - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    d.moved = true;
    if (d.mode === 'orbit') {
      orbit(this.camera.position, this.camera.quaternion, d.pivot, -dx * ROTATE_SPEED, -dy * ROTATE_SPEED);
    } else {
      // move the camera so the grabbed point is under the cursor again
      const at = onViewPlane(this.rayAt(x, y), d.pivot, this.forward());
      if (at) this.camera.position.add(d.pivot.clone().sub(at));
    }
    this.camera.updateMatrixWorld();
    this.retarget(d.pivot);
    d.x = x;
    d.y = y;
    this.onChange();
  };

  private up = (e: PointerEvent) => {
    if (!this.drag) return;
    this.drag = null;
    this.dom.releasePointerCapture?.(e.pointerId);
  };

  private wheel = (e: WheelEvent) => {
    if (!this.enabled) return;
    e.preventDefault();
    const [x, y] = this.local(e);
    // one pick per gesture: picking every wheel event would stall on large areas
    const now = performance.now();
    const w = this.wheelPivot;
    if (!w || now - w.at > 300 || Math.abs(w.x - x) + Math.abs(w.y - y) > 6) {
      this.wheelPivot = { x, y, at: now, point: this.pick(x, y) };
    } else w.at = now;
    const point = this.wheelPivot!.point;
    const ray = this.rayAt(x, y);
    const distance = point ? point.distanceTo(this.camera.position) : null;
    const step = dollyStep(distance, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY);
    this.camera.position.addScaledVector(ray.direction, step);
    // once past the point, forget it: the next notch picks what is ahead now
    if (point && distance !== null && step >= distance) this.wheelPivot = null;
    this.camera.updateMatrixWorld();
    this.retarget(point ?? ray.at(Math.max((distance ?? 40) - step, 1), new THREE.Vector3()));
    this.onChange();
  };

  private noMenu = (e: Event) => e.preventDefault();
}
