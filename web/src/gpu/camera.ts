import {
  clamp,
  DEG2RAD,
  latLonToVec3,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  normalize3,
  type Mat4,
  type Vec3,
} from './math';

export const SUN_DIRECTION: Vec3 = normalize3([0.52, 0.34, 0.78]);

const DEFAULT_YAW = 0.18;
const DEFAULT_PITCH = 0.27;
const DEFAULT_DISTANCE = 2.72;
const MIN_DISTANCE = 2.02;
const MAX_DISTANCE = 5.6;
const MIN_PITCH = -1.22;
const MAX_PITCH = 1.22;
const FOV_Y = 38 * DEG2RAD;
const NEAR = 0.05;
const FAR = 100;

export interface CameraFrame {
  eye: Vec3;
  view: Mat4;
  proj: Mat4;
  viewProj: Mat4;
  invViewProj: Mat4;
  yaw: number;
  pitch: number;
  distance: number;
}

function shortestAngle(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Hand-written orbit camera. Pointer deltas update target angles; the frame
 * loop eases toward them. No third-party camera library is involved.
 */
export class OrbitCamera {
  yaw = DEFAULT_YAW;
  pitch = DEFAULT_PITCH;
  distance = DEFAULT_DISTANCE;
  targetYaw = DEFAULT_YAW;
  targetPitch = DEFAULT_PITCH;
  targetDistance = DEFAULT_DISTANCE;
  aspect = 1;
  dragging = false;
  autoRotate = true;
  reducedMotion = false;

  reset(): void {
    this.targetYaw = DEFAULT_YAW;
    this.targetPitch = DEFAULT_PITCH;
    this.targetDistance = DEFAULT_DISTANCE;
  }

  /** Current target angles in radians, for shareable view state. */
  getView(): { yaw: number; pitch: number; distance: number } {
    return { yaw: this.targetYaw, pitch: this.targetPitch, distance: this.targetDistance };
  }

  /** Restore a shared camera immediately and stop auto-rotation. */
  setView(view: { yaw: number; pitch: number; distance: number }): void {
    if (!Number.isFinite(view.yaw) || !Number.isFinite(view.pitch) || !Number.isFinite(view.distance)) return;
    this.autoRotate = false;
    const yaw = this.yaw + shortestAngle(this.yaw, view.yaw);
    this.yaw = yaw;
    this.targetYaw = yaw;
    this.pitch = clamp(view.pitch, MIN_PITCH, MAX_PITCH);
    this.targetPitch = this.pitch;
    this.distance = clamp(view.distance, MIN_DISTANCE, MAX_DISTANCE);
    this.targetDistance = this.distance;
  }

  focusLatLon(latDeg: number, lonDeg: number): void {
    if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return;
    // Snap the target across the antimeridian to avoid a long spin.
    const target = lonDeg * DEG2RAD;
    this.targetYaw = this.targetYaw + shortestAngle(this.targetYaw, target);
    this.targetPitch = clamp(latDeg * DEG2RAD, MIN_PITCH, MAX_PITCH);
    this.targetDistance = clamp(Math.min(this.targetDistance, 2.42), MIN_DISTANCE, MAX_DISTANCE);
  }

  orbit(dxPixels: number, dyPixels: number): void {
    this.autoRotate = false;
    this.targetYaw -= dxPixels * 0.0052;
    this.targetPitch = clamp(this.targetPitch + dyPixels * 0.0046, MIN_PITCH, MAX_PITCH);
  }

  zoom(deltaY: number): void {
    this.targetDistance = clamp(this.targetDistance * Math.exp(deltaY * 0.0011), MIN_DISTANCE, MAX_DISTANCE);
  }

  update(dtSeconds: number): void {
    const dt = clamp(dtSeconds, 0, 0.1);
    if (this.autoRotate && !this.dragging && !this.reducedMotion) {
      this.targetYaw += dt * 0.032;
    }
    const k = 1 - Math.exp(-dt * 9);
    this.yaw += shortestAngle(this.yaw, this.targetYaw) * k;
    this.pitch += (this.targetPitch - this.pitch) * k;
    this.distance += (this.targetDistance - this.distance) * k;
  }

  eye(): Vec3 {
    const cp = Math.cos(this.pitch);
    return [
      this.distance * cp * Math.sin(this.yaw),
      this.distance * Math.sin(this.pitch),
      this.distance * cp * Math.cos(this.yaw),
    ];
  }

  frame(): CameraFrame {
    const eye = this.eye();
    const view = mat4LookAt(eye, [0, 0, 0], [0, 1, 0]);
    const proj = mat4Perspective(FOV_Y, Math.max(this.aspect, 0.25), NEAR, FAR);
    const viewProj = mat4Multiply(proj, view);
    return {
      eye,
      view,
      proj,
      viewProj,
      invViewProj: mat4Invert(viewProj),
      yaw: this.yaw,
      pitch: this.pitch,
      distance: this.distance,
    };
  }
}

/** Default camera position for the initial view (lon 10E, lat 15N). */
export const INITIAL_VIEW = {
  lat: 15,
  lon: 10,
  position: latLonToVec3(15, 10, 1),
};
