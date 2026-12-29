/**
 * Pure-math WebGPU Camera, Orbit/Pan/Zoom pointer controller, and deterministic
 * CameraTrajectory evaluator for Scenarios 07 & 08.
 *
 * Zero per-frame TypedArray or object allocations in hot paths.
 */

export type Scenario07Route =
  | 'overview'
  | 'arterial-fly'
  | 'fast-sweep'
  | 'boundary-bounce'
  | 'zoom-cycle'
  | 'revisit-loop';

export type TrajectoryMode = Scenario07Route | 'integrated-city-loop';

export type IntegratedCitySegmentName =
  | 'high-overview'
  | 'low-flythrough'
  | 'commercial-street'
  | 'park'
  | 'intersection'
  | 'fast-cross-zone';

export interface CameraPose {
  position: Float32Array;
  target: Float32Array;
  fovY: number;
}

export interface CameraOptions {
  fovYRadians?: number;
  aspect?: number;
  near?: number;
  far?: number;
  position?: readonly [number, number, number];
  target?: readonly [number, number, number];
  up?: readonly [number, number, number];
}

export function createCameraPose(): CameraPose {
  return {
    position: new Float32Array(3),
    target: new Float32Array(3),
    fovY: Math.PI / 3,
  };
}

/**
 * Column-major 4x4 matrix camera for WebGPU (NDC depth in [0, 1], right-handed).
 */
export class Camera {
  public readonly position = new Float32Array(3);
  public readonly target = new Float32Array(3);
  public readonly up = new Float32Array([0, 1, 0]);

  public fovY: number;
  public aspect: number;
  public near: number;
  public far: number;

  public readonly viewMatrix = new Float32Array(16);
  public readonly projMatrix = new Float32Array(16);
  public readonly viewProjMatrix = new Float32Array(16);

  private readonly _zAxis = new Float32Array(3);
  private readonly _xAxis = new Float32Array(3);
  private readonly _yAxis = new Float32Array(3);

  constructor(options: CameraOptions = {}) {
    this.fovY = options.fovYRadians ?? Math.PI / 3;
    this.aspect = options.aspect ?? 16 / 9;
    this.near = options.near ?? 0.5;
    this.far = options.far ?? 12000;

    if (options.position) {
      this.position[0] = options.position[0];
      this.position[1] = options.position[1];
      this.position[2] = options.position[2];
    } else {
      this.position[0] = 2500;
      this.position[1] = 350;
      this.position[2] = 3200;
    }

    if (options.target) {
      this.target[0] = options.target[0];
      this.target[1] = options.target[1];
      this.target[2] = options.target[2];
    } else {
      this.target[0] = 2500;
      this.target[1] = 0;
      this.target[2] = 2500;
    }

    if (options.up) {
      this.up[0] = options.up[0];
      this.up[1] = options.up[1];
      this.up[2] = options.up[2];
    }

    this.updateMatrices();
  }

  public setAspect(width: number, height: number): void {
    const safeHeight = height > 0 ? height : 1;
    this.aspect = width / safeHeight;
    this.updateMatrices();
  }

  public applyPose(pose: CameraPose): void {
    this.position[0] = pose.position[0];
    this.position[1] = pose.position[1];
    this.position[2] = pose.position[2];
    this.target[0] = pose.target[0];
    this.target[1] = pose.target[1];
    this.target[2] = pose.target[2];
    this.fovY = pose.fovY;
    this.updateMatrices();
  }

  public setLookAt(
    px: number,
    py: number,
    pz: number,
    tx: number,
    ty: number,
    tz: number,
  ): void {
    this.position[0] = px;
    this.position[1] = py;
    this.position[2] = pz;
    this.target[0] = tx;
    this.target[1] = ty;
    this.target[2] = tz;
    this.updateMatrices();
  }

  /**
   * Recomputes viewMatrix, projMatrix (WebGPU [0,1] Z), and viewProjMatrix in-place.
   * Zero heap allocations.
   */
  public updateMatrices(): void {
    computeLookAtMatrix(
      this.position,
      this.target,
      this.up,
      this.viewMatrix,
      this._xAxis,
      this._yAxis,
      this._zAxis,
    );
    computePerspectiveZeroToOne(
      this.fovY,
      this.aspect,
      this.near,
      this.far,
      this.projMatrix,
    );
    multiplyMat4(this.projMatrix, this.viewMatrix, this.viewProjMatrix);
  }

  /**
   * Copies viewProj (16 floats) + cameraPos (4 floats: x,y,z,1) into `out` starting at `floatOffset`.
   */
  public writeCameraUniforms(out: Float32Array, floatOffset = 0): void {
    out.set(this.viewProjMatrix, floatOffset);
    out[floatOffset + 16] = this.position[0];
    out[floatOffset + 17] = this.position[1];
    out[floatOffset + 18] = this.position[2];
    out[floatOffset + 19] = 1.0;
  }
}

export function computeLookAtMatrix(
  eye: Float32Array,
  target: Float32Array,
  up: Float32Array,
  out: Float32Array,
  xAxis: Float32Array = new Float32Array(3),
  yAxis: Float32Array = new Float32Array(3),
  zAxis: Float32Array = new Float32Array(3),
): Float32Array {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let zLen = Math.hypot(zx, zy, zz);
  if (zLen < 1e-6) {
    zx = 0;
    zy = 0;
    zz = 1;
    zLen = 1;
  }
  zx /= zLen;
  zy /= zLen;
  zz /= zLen;
  zAxis[0] = zx;
  zAxis[1] = zy;
  zAxis[2] = zz;

  // x = cross(up, z)
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  let xLen = Math.hypot(xx, xy, xz);
  if (xLen < 1e-6) {
    // Fallback when view direction is collinear with up
    const fx = Math.abs(zz) < 0.9 ? 0 : 1;
    const fz = Math.abs(zz) < 0.9 ? 1 : 0;
    xx = 0 * zz - fz * zy;
    xy = fz * zx - fx * zz;
    xz = fx * zy - 0 * zx;
    xLen = Math.hypot(xx, xy, xz) || 1;
  }
  xx /= xLen;
  xy /= xLen;
  xz /= xLen;
  xAxis[0] = xx;
  xAxis[1] = xy;
  xAxis[2] = xz;

  // y = cross(z, x)
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  yAxis[0] = yx;
  yAxis[1] = yy;
  yAxis[2] = yz;

  // Column-major
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;

  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;

  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;

  out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  out[15] = 1;

  return out;
}

/**
 * Right-handed perspective projection with WebGPU [0, 1] depth range.
 */
export function computePerspectiveZeroToOne(
  fovY: number,
  aspect: number,
  near: number,
  far: number,
  out: Float32Array,
): Float32Array {
  const f = 1.0 / Math.tan(fovY * 0.5);
  const nf = 1.0 / (near - far);

  out[0] = f / aspect;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;

  out[4] = 0;
  out[5] = f;
  out[6] = 0;
  out[7] = 0;

  out[8] = 0;
  out[9] = 0;
  out[10] = far * nf;
  out[11] = -1;

  out[12] = 0;
  out[13] = 0;
  out[14] = far * near * nf;
  out[15] = 0;

  return out;
}

/**
 * Right-handed orthographic projection with WebGPU [0, 1] depth range.
 */
export function computeOrthoZeroToOne(
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
  out: Float32Array,
): Float32Array {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);

  out[0] = -2 * lr;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;

  out[4] = 0;
  out[5] = -2 * bt;
  out[6] = 0;
  out[7] = 0;

  out[8] = 0;
  out[9] = 0;
  out[10] = nf;
  out[11] = 0;

  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = near * nf;
  out[15] = 1;

  return out;
}

/**
 * Column-major 4x4 matrix multiplication: out = a * b.
 */
export function multiplyMat4(
  a: Float32Array,
  b: Float32Array,
  out: Float32Array,
): Float32Array {
  const a00 = a[0], a01 = a[4], a02 = a[8], a03 = a[12];
  const a10 = a[1], a11 = a[5], a12 = a[9], a13 = a[13];
  const a20 = a[2], a21 = a[6], a22 = a[10], a23 = a[14];
  const a30 = a[3], a31 = a[7], a32 = a[11], a33 = a[15];

  for (let col = 0; col < 4; col++) {
    const offset = col * 4;
    const b0 = b[offset];
    const b1 = b[offset + 1];
    const b2 = b[offset + 2];
    const b3 = b[offset + 3];

    out[offset] = a00 * b0 + a01 * b1 + a02 * b2 + a03 * b3;
    out[offset + 1] = a10 * b0 + a11 * b1 + a12 * b2 + a13 * b3;
    out[offset + 2] = a20 * b0 + a21 * b1 + a22 * b2 + a23 * b3;
    out[offset + 3] = a30 * b0 + a31 * b1 + a32 * b2 + a33 * b3;
  }

  return out;
}

export interface OrbitControlOptions {
  minDistance?: number;
  maxDistance?: number;
  rotateSpeed?: number;
  panSpeed?: number;
  zoomSpeed?: number;
}

/**
 * Orbit / Pan / Zoom pointer controller attached to a canvas element.
 */
export class OrbitCameraController {
  private readonly camera: Camera;
  private readonly minDistance: number;
  private readonly maxDistance: number;
  private readonly rotateSpeed: number;
  private readonly panSpeed: number;
  private readonly zoomSpeed: number;

  private yaw = 0;
  private pitch = 0.45;
  private distance = 600;

  private dragging = false;
  private dragMode: 'orbit' | 'pan' = 'orbit';
  private lastX = 0;
  private lastY = 0;
  private detachFn: (() => void) | null = null;

  constructor(camera: Camera, options: OrbitControlOptions = {}) {
    this.camera = camera;
    this.minDistance = options.minDistance ?? 15;
    this.maxDistance = options.maxDistance ?? 8000;
    this.rotateSpeed = options.rotateSpeed ?? 0.005;
    this.panSpeed = options.panSpeed ?? 0.0015;
    this.zoomSpeed = options.zoomSpeed ?? 0.0012;
    this.syncFromCamera();
  }

  public syncFromCamera(): void {
    const dx = this.camera.position[0] - this.camera.target[0];
    const dy = this.camera.position[1] - this.camera.target[1];
    const dz = this.camera.position[2] - this.camera.target[2];
    const dist = Math.hypot(dx, dy, dz);
    this.distance = Math.min(this.maxDistance, Math.max(this.minDistance, dist || 100));
    this.yaw = Math.atan2(dx, dz);
    this.pitch = Math.asin(Math.max(-0.98, Math.min(0.98, dy / this.distance)));
  }

  public applyToCamera(): void {
    const cosPitch = Math.cos(this.pitch);
    const px = this.camera.target[0] + this.distance * cosPitch * Math.sin(this.yaw);
    const py = this.camera.target[1] + this.distance * Math.sin(this.pitch);
    const pz = this.camera.target[2] + this.distance * cosPitch * Math.cos(this.yaw);
    this.camera.setLookAt(
      px,
      py,
      pz,
      this.camera.target[0],
      this.camera.target[1],
      this.camera.target[2],
    );
  }

  public attach(element: HTMLElement): () => void {
    this.detach();

    const onPointerDown = (e: PointerEvent): void => {
      this.dragging = true;
      this.dragMode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      element.setPointerCapture?.(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent): void => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;

      if (this.dragMode === 'orbit') {
        this.yaw -= dx * this.rotateSpeed;
        const maxPitch = (89 * Math.PI) / 180;
        this.pitch = Math.max(-maxPitch, Math.min(maxPitch, this.pitch + dy * this.rotateSpeed));
      } else {
        const scale = this.distance * this.panSpeed;
        const rightX = Math.cos(this.yaw);
        const rightZ = -Math.sin(this.yaw);
        const forwardX = -Math.sin(this.yaw);
        const forwardZ = -Math.cos(this.yaw);
        this.camera.target[0] -= (rightX * dx - forwardX * dy) * scale;
        this.camera.target[2] -= (rightZ * dx - forwardZ * dy) * scale;
      }
      this.applyToCamera();
    };

    const onPointerUp = (e: PointerEvent): void => {
      this.dragging = false;
      element.releasePointerCapture?.(e.pointerId);
    };

    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const factor = Math.exp(e.deltaY * this.zoomSpeed);
      this.distance = Math.min(this.maxDistance, Math.max(this.minDistance, this.distance * factor));
      this.applyToCamera();
    };

    const onContextMenu = (e: MouseEvent): void => {
      e.preventDefault();
    };

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('pointermove', onPointerMove);
    element.addEventListener('pointerup', onPointerUp);
    element.addEventListener('pointercancel', onPointerUp);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('contextmenu', onContextMenu);

    this.detachFn = () => {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerUp);
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('contextmenu', onContextMenu);
      this.detachFn = null;
    };
    return this.detachFn;
  }

  public detach(): void {
    if (this.detachFn) {
      this.detachFn();
    }
  }
}

export interface CameraTrajectoryOptions {
  mode: TrajectoryMode;
  worldSizeMeters?: number;
  baseFovY?: number;
}

interface TrajectorySegmentSpec {
  name: IntegratedCitySegmentName;
  startSec: number;
  endSec: number;
}

export const INTEGRATED_CITY_LOOP_DURATION_SEC = 330;

export const INTEGRATED_CITY_SEGMENTS: readonly TrajectorySegmentSpec[] = [
  { name: 'high-overview', startSec: 0, endSec: 30 },
  { name: 'low-flythrough', startSec: 30, endSec: 90 },
  { name: 'commercial-street', startSec: 90, endSec: 150 },
  { name: 'park', startSec: 150, endSec: 210 },
  { name: 'intersection', startSec: 210, endSec: 270 },
  { name: 'fast-cross-zone', startSec: 270, endSec: 330 },
];

function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Deterministic camera trajectory evaluator for Scenario 07 (6 routes)
 * and Scenario 08 (exact 330s integrated city loop).
 * Zero allocations during `evaluate()`.
 */
export class CameraTrajectory {
  public readonly mode: TrajectoryMode;
  public readonly worldSize: number;
  public readonly center: number;
  public readonly baseFovY: number;

  constructor(options: CameraTrajectoryOptions) {
    this.mode = options.mode;
    this.worldSize = options.worldSizeMeters ?? 5000;
    this.center = this.worldSize * 0.5;
    this.baseFovY = options.baseFovY ?? Math.PI / 3;
  }

  public getIntegratedSegment(timeSeconds: number): IntegratedCitySegmentName {
    const t =
      ((timeSeconds % INTEGRATED_CITY_LOOP_DURATION_SEC) +
        INTEGRATED_CITY_LOOP_DURATION_SEC) %
      INTEGRATED_CITY_LOOP_DURATION_SEC;
    for (let i = 0; i < INTEGRATED_CITY_SEGMENTS.length; i++) {
      const seg = INTEGRATED_CITY_SEGMENTS[i];
      if (t >= seg.startSec && t < seg.endSec) {
        return seg.name;
      }
    }
    return 'fast-cross-zone';
  }

  public evaluate(timeSeconds: number, outPose: CameraPose): CameraPose {
    const c = this.center;
    const s = this.worldSize;
    outPose.fovY = this.baseFovY;

    switch (this.mode) {
      case 'overview': {
        const angle = timeSeconds * 0.08;
        const radius = s * 0.42;
        outPose.position[0] = c + Math.cos(angle) * radius;
        outPose.position[1] = 1400;
        outPose.position[2] = c + Math.sin(angle) * radius;
        outPose.target[0] = c;
        outPose.target[1] = 0;
        outPose.target[2] = c;
        return outPose;
      }

      case 'arterial-fly': {
        const u = (timeSeconds * 0.04) % 1;
        const x = lerp(s * 0.1, s * 0.9, u);
        outPose.position[0] = x;
        outPose.position[1] = 45 + Math.sin(timeSeconds * 0.5) * 6;
        outPose.position[2] = c + Math.sin(u * Math.PI * 2) * 180;
        outPose.target[0] = Math.min(s, x + 280);
        outPose.target[1] = 18;
        outPose.target[2] = c;
        return outPose;
      }

      case 'fast-sweep': {
        const angle = timeSeconds * 0.45;
        const rx = s * 0.38;
        const rz = s * 0.38;
        outPose.position[0] = c + Math.cos(angle) * rx;
        outPose.position[1] = 180 + Math.sin(angle * 2) * 60;
        outPose.position[2] = c + Math.sin(angle) * rz;
        outPose.target[0] = c + Math.cos(angle + 0.35) * (rx * 0.5);
        outPose.target[1] = 20;
        outPose.target[2] = c + Math.sin(angle + 0.35) * (rz * 0.5);
        return outPose;
      }

      case 'boundary-bounce': {
        // Oscillates across a 256m chunk boundary at x = 2560m
        const boundaryX = 2560;
        const swing = Math.sin(timeSeconds * 0.8) * 160;
        outPose.position[0] = boundaryX + swing;
        outPose.position[1] = 85;
        outPose.position[2] = c + 120;
        outPose.target[0] = boundaryX + swing * 0.3;
        outPose.target[1] = 12;
        outPose.target[2] = c - 140;
        return outPose;
      }

      case 'zoom-cycle': {
        const cycle = 0.5 - 0.5 * Math.cos(timeSeconds * 0.5);
        const height = lerp(35, 1600, smoothstep01(cycle));
        const dist = lerp(90, 1800, smoothstep01(cycle));
        outPose.position[0] = c + dist * 0.4;
        outPose.position[1] = height;
        outPose.position[2] = c + dist * 0.8;
        outPose.target[0] = c;
        outPose.target[1] = 15;
        outPose.target[2] = c;
        return outPose;
      }

      case 'revisit-loop': {
        // Visits 4 zones and returns repeatedly to test chunk residency & zero duplicate loads
        const period = 40;
        const phase = ((timeSeconds % period) + period) % period;
        const seg = Math.floor(phase / 10);
        const localT = smoothstep01((phase % 10) / 10);
        const ax = [c - 900, c + 900, c + 900, c - 900];
        const az = [c - 900, c - 900, c + 900, c + 900];
        const next = (seg + 1) % 4;
        const px = lerp(ax[seg], ax[next], localT);
        const pz = lerp(az[seg], az[next], localT);
        outPose.position[0] = px;
        outPose.position[1] = 140;
        outPose.position[2] = pz + 220;
        outPose.target[0] = px;
        outPose.target[1] = 15;
        outPose.target[2] = pz;
        return outPose;
      }

      case 'integrated-city-loop': {
        return this.evaluateIntegratedLoop(timeSeconds, outPose);
      }
    }
  }

  private evaluateIntegratedLoop(timeSeconds: number, outPose: CameraPose): CameraPose {
    const t =
      ((timeSeconds % INTEGRATED_CITY_LOOP_DURATION_SEC) +
        INTEGRATED_CITY_LOOP_DURATION_SEC) %
      INTEGRATED_CITY_LOOP_DURATION_SEC;
    const c = this.center;
    const s = this.worldSize;

    if (t < 30) {
      // 0..30s: High overview (30s)
      const u = t / 30;
      const angle = u * Math.PI * 0.5;
      outPose.position[0] = c + Math.cos(angle) * (s * 0.36);
      outPose.position[1] = lerp(1500, 1100, smoothstep01(u));
      outPose.position[2] = c + Math.sin(angle) * (s * 0.36);
      outPose.target[0] = c;
      outPose.target[1] = 0;
      outPose.target[2] = c;
    } else if (t < 90) {
      // 30..90s: Low flythrough (60s)
      const u = (t - 30) / 60;
      const x = lerp(s * 0.15, s * 0.85, u);
      const z = c + Math.sin(u * Math.PI * 2) * 350;
      outPose.position[0] = x;
      outPose.position[1] = 70 + Math.sin(u * Math.PI * 4) * 15;
      outPose.position[2] = z;
      outPose.target[0] = x + 220;
      outPose.target[1] = 22;
      outPose.target[2] = z + Math.cos(u * Math.PI * 2) * 100;
    } else if (t < 150) {
      // 90..150s: Dense commercial street view (60s)
      const u = (t - 90) / 60;
      const z = lerp(c - 450, c + 450, u);
      outPose.position[0] = c + 40;
      outPose.position[1] = 16;
      outPose.position[2] = z;
      outPose.target[0] = c + 120;
      outPose.target[1] = 28;
      outPose.target[2] = z + 180;
    } else if (t < 210) {
      // 150..210s: Large park view (60s)
      const u = (t - 150) / 60;
      const angle = u * Math.PI * 2;
      const parkCenterX = c - 700;
      const parkCenterZ = c + 500;
      outPose.position[0] = parkCenterX + Math.cos(angle) * 260;
      outPose.position[1] = 28 + Math.sin(angle * 2) * 8;
      outPose.position[2] = parkCenterZ + Math.sin(angle) * 260;
      outPose.target[0] = parkCenterX;
      outPose.target[1] = 12;
      outPose.target[2] = parkCenterZ;
    } else if (t < 270) {
      // 210..270s: Complex intersection view (60s)
      const u = (t - 210) / 60;
      const angle = u * Math.PI * 1.5;
      const ix = c + 300;
      const iz = c - 200;
      outPose.position[0] = ix + Math.cos(angle) * 140;
      outPose.position[1] = 38;
      outPose.position[2] = iz + Math.sin(angle) * 140;
      outPose.target[0] = ix;
      outPose.target[1] = 4;
      outPose.target[2] = iz;
    } else {
      // 270..330s: Fast cross-zone flight (60s)
      const u = (t - 270) / 60;
      const su = smoothstep01(u);
      const px = lerp(s * 0.12, s * 0.88, su);
      const pz = lerp(s * 0.85, s * 0.15, su);
      outPose.position[0] = px;
      outPose.position[1] = 220 + Math.sin(u * Math.PI) * 160;
      outPose.position[2] = pz;
      outPose.target[0] = px + 300;
      outPose.target[1] = 10;
      outPose.target[2] = pz - 250;
    }

    return outPose;
  }
}
