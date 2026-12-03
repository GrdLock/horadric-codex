// The 3D camera maths: orbiting around a pivot, dolly steps and grab-panning.
import { describe, expect, test } from 'vitest';
import * as THREE from 'three';
import { dollyStep, onViewPlane, orbit } from './camera3d';

function lookingAt(position: THREE.Vector3, target: THREE.Vector3) {
  const cam = new THREE.PerspectiveCamera();
  cam.up.set(0, 0, 1);
  cam.position.copy(position);
  cam.lookAt(target);
  cam.updateMatrixWorld();
  return cam;
}

describe('3D camera', () => {
  test('orbiting keeps the distance to the pivot and the pivot in the same place on screen', () => {
    const pivot = new THREE.Vector3(10, 5, 0);
    const cam = lookingAt(new THREE.Vector3(10, -25, 30), pivot);
    const before = pivot.clone().project(cam);
    const dist = cam.position.distanceTo(pivot);
    orbit(cam.position, cam.quaternion, pivot, 0.7, -0.2);
    cam.updateMatrixWorld();
    expect(cam.position.distanceTo(pivot)).toBeCloseTo(dist);
    const after = pivot.clone().project(cam);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  test('pitch is clamped so the camera never flips over', () => {
    const pivot = new THREE.Vector3();
    const cam = lookingAt(new THREE.Vector3(0, -10, 10), pivot);
    orbit(cam.position, cam.quaternion, pivot, 0, -10);
    cam.updateMatrixWorld();
    // nearly straight down, still above the pivot, up still roughly world +y-ish (not upside down)
    expect(cam.position.z).toBeGreaterThan(9.9);
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    expect(camUp.y).toBeGreaterThan(0);
  });

  test('a positive pitch raises the view toward the horizon', () => {
    const pivot = new THREE.Vector3();
    const cam = lookingAt(new THREE.Vector3(0, -10, 10), pivot);
    const down = () => -new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).z;
    const before = down();
    orbit(cam.position, cam.quaternion, pivot, 0, 0.3);
    expect(down()).toBeLessThan(before);
    expect(cam.position.z).toBeLessThan(10);
  });

  test('dolly steps follow the distance, never stall, and reverse with the wheel', () => {
    expect(dollyStep(100, -100)).toBeCloseTo(100 * (1 - Math.exp(-0.18)));
    expect(dollyStep(100, 100)).toBeCloseTo(-100 * (1 - Math.exp(-0.18)));
    // at a surface the step is still at least 1.5 m: the camera goes through
    expect(dollyStep(0.2, -100)).toBeCloseTo(1.5);
    expect(dollyStep(null, -100)).toBeGreaterThan(1.5);
  });

  test('grab-panning finds the cursor ray on the plane through the grabbed point', () => {
    const ray = new THREE.Ray(new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, -1));
    const at = onViewPlane(ray, new THREE.Vector3(3, 4, 2), new THREE.Vector3(0, 0, -1))!;
    expect(at.toArray()).toEqual([0, 0, 2]);
  });
});
