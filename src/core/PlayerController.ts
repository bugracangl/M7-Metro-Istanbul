import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';

export type CollisionLayer = 'station' | 'train';

export interface WallCollider {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export type RampAxis = 'none' | 'x+' | 'x-' | 'z+' | 'z-';

export interface WalkableSurface {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minHeight: number;
  maxHeight: number;
  rampAxis?: RampAxis;
}

type LockChangeListener = (locked: boolean) => void;

const EYE_HEIGHT = 1.59;
const PLAYER_RADIUS = 0.32;
const PLAYER_HEIGHT = 1.71;
const STEP_CLEARANCE = 0.25;
const MAX_STEP_UP = 0.55;

const WALK_SPEED = 2.25;
const BRISK_WALK_SPEED = 3.85;
const MOVE_SMOOTHING = 14;
const VERTICAL_SMOOTHING = 18;

const BOB_AMP_WALK = 0.022;
const BOB_AMP_BRISK = 0.034;
const BOB_FREQ_WALK = 8.5;
const BOB_FREQ_BRISK = 11.5;

export class PlayerController {
  public readonly controls: PointerLockControls;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly stationWalls: WallCollider[] = [];
  private readonly trainWalls: WallCollider[] = [];
  private readonly stationSurfaces: WalkableSurface[] = [];
  private readonly trainSurfaces: WalkableSurface[] = [];
  private readonly lockListeners = new Set<LockChangeListener>();

  private readonly pressedKeys = new Set<string>();
  private fallbackActive = false;
  private isDraggingFallback = false;
  private footX = 0;
  private footY = 0;
  private footZ = 0;

  private velocityX = 0;
  private velocityZ = 0;
  private bobPhase = 0;
  private bobOffsetY = 0;
  private extraVertical = 0;
  private targetPitch = 0;
  private appliedPitch = 0;
  private targetRoll = 0;
  private appliedRoll = 0;

  // Scratch vectors to avoid per-frame allocations
  private readonly forwardVec = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  private readonly moveDir = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera;
    this.domElement = domElement;
    this.controls = new PointerLockControls(camera, domElement);

    this.controls.addEventListener('lock', this.handleLock);
    this.controls.addEventListener('unlock', this.handleUnlock);

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.clearKeys);
    this.domElement.addEventListener('mousedown', this.handleFallbackMouseDown);
    window.addEventListener('mouseup', this.handleFallbackMouseUp);
    window.addEventListener('mousemove', this.handleFallbackMouseMove);
    document.addEventListener('pointerlockerror', this.handlePointerLockError, true);

    this.syncCameraPosition();
  }

  public get isLocked(): boolean {
    return this.controls.isLocked || this.fallbackActive;
  }

  public lock(): void {
    if (this.controls.isLocked || this.fallbackActive) return;

    if (typeof this.domElement.requestPointerLock !== 'function') {
      this.enterFallbackMode();
      return;
    }

    try {
      const result = this.domElement.requestPointerLock() as unknown as Promise<void> | undefined;
      if (result && typeof result.then === 'function') {
        result.catch(() => {
          this.enterFallbackMode();
        });
      }
    } catch {
      this.enterFallbackMode();
    }
  }

  public unlock(): void {
    if (this.controls.isLocked) {
      this.controls.unlock();
    }
    if (this.fallbackActive) {
      this.exitFallbackMode();
    }
  }

  public onLockChange(listener: LockChangeListener): () => void {
    this.lockListeners.add(listener);
    return () => {
      this.lockListeners.delete(listener);
    };
  }

  public addWallCollider(collider: WallCollider, layer: CollisionLayer = 'station'): void {
    const list = layer === 'train' ? this.trainWalls : this.stationWalls;
    list.push(collider);
  }

  public removeWallCollider(collider: WallCollider): void {
    const sIdx = this.stationWalls.indexOf(collider);
    if (sIdx !== -1) {
      this.stationWalls.splice(sIdx, 1);
      return;
    }
    const tIdx = this.trainWalls.indexOf(collider);
    if (tIdx !== -1) {
      this.trainWalls.splice(tIdx, 1);
    }
  }

  public addWalkableSurface(surface: WalkableSurface, layer: CollisionLayer = 'station'): void {
    const list = layer === 'train' ? this.trainSurfaces : this.stationSurfaces;
    list.push(surface);
  }

  public clearCollidersAndSurfaces(layer: CollisionLayer = 'station'): void {
    if (layer === 'train') {
      this.trainWalls.length = 0;
      this.trainSurfaces.length = 0;
    } else {
      this.stationWalls.length = 0;
      this.stationSurfaces.length = 0;
    }
  }

  public getFootPosition(): { x: number; y: number; z: number } {
    return { x: this.footX, y: this.footY, z: this.footZ };
  }

  public copyFootPosition(out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
    out.x = this.footX;
    out.y = this.footY;
    out.z = this.footZ;
    return out;
  }

  public translateBy(dx: number, dz: number): void {
    this.footX += dx;
    this.footZ += dz;
    this.syncCameraPosition();
  }

  public setCameraMotionOffsets(vertical: number, pitch: number, roll = 0): void {
    this.extraVertical = vertical;
    this.targetPitch = pitch;
    this.targetRoll = roll;
  }

  public setPosition(x: number, footY: number, z: number): void {
    this.footX = x;
    this.footY = footY;
    this.footZ = z;
    this.velocityX = 0;
    this.velocityZ = 0;
    this.bobOffsetY = 0;
    this.syncCameraPosition();
  }

  public lookAt(x: number, y: number, z: number): void {
    this.camera.lookAt(x, y, z);
    this.appliedPitch = 0;
    this.appliedRoll = 0;
  }

  public update(deltaTime: number): void {
    if (!this.isLocked) {
      this.velocityX = 0;
      this.velocityZ = 0;
      this.bobOffsetY *= Math.exp(-12 * deltaTime);
      this.syncCameraPosition();
      this.applyPitchOffset();
      return;
    }

    const forwardInput =
      (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp') ? 1 : 0) -
      (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown') ? 1 : 0);
    const rightInput =
      (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight') ? 1 : 0) -
      (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft') ? 1 : 0);

    const isBrisk =
      this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight');
    const maxSpeed = isBrisk ? BRISK_WALK_SPEED : WALK_SPEED;

    this.camera.getWorldDirection(this.forwardVec);
    this.forwardVec.y = 0;
    if (this.forwardVec.lengthSq() > 1e-6) {
      this.forwardVec.normalize();
    } else {
      this.forwardVec.set(0, 0, -1);
    }

    this.rightVec.crossVectors(this.forwardVec, this.upVec).normalize();

    this.moveDir.set(0, 0, 0);
    if (forwardInput !== 0) {
      this.moveDir.addScaledVector(this.forwardVec, forwardInput);
    }
    if (rightInput !== 0) {
      this.moveDir.addScaledVector(this.rightVec, rightInput);
    }
    if (this.moveDir.lengthSq() > 1e-6) {
      this.moveDir.normalize();
    }

    const targetVx = this.moveDir.x * maxSpeed;
    const targetVz = this.moveDir.z * maxSpeed;
    const moveBlend = 1 - Math.exp(-MOVE_SMOOTHING * deltaTime);
    this.velocityX += (targetVx - this.velocityX) * moveBlend;
    this.velocityZ += (targetVz - this.velocityZ) * moveBlend;

    const prevX = this.footX;
    const prevZ = this.footZ;

    this.footX += this.velocityX * deltaTime;
    this.footZ += this.velocityZ * deltaTime;

    this.resolveWallCollisions();

    const targetFloorY = this.sampleFloorHeight(this.footX, this.footZ, this.footY);
    const verticalBlend = 1 - Math.exp(-VERTICAL_SMOOTHING * deltaTime);
    this.footY += (targetFloorY - this.footY) * verticalBlend;

    const actualDx = this.footX - prevX;
    const actualDz = this.footZ - prevZ;
    const actualSpeed = deltaTime > 1e-5 ? Math.hypot(actualDx, actualDz) / deltaTime : 0;

    if (actualSpeed > 0.15) {
      const bobFreq = isBrisk ? BOB_FREQ_BRISK : BOB_FREQ_WALK;
      const bobAmp = isBrisk ? BOB_AMP_BRISK : BOB_AMP_WALK;
      const speedRatio = Math.min(1, actualSpeed / maxSpeed);
      this.bobPhase += deltaTime * bobFreq * speedRatio;
      const targetBob = Math.sin(this.bobPhase) * bobAmp * speedRatio;
      this.bobOffsetY += (targetBob - this.bobOffsetY) * Math.min(1, deltaTime * 16);
    } else {
      this.bobOffsetY *= Math.exp(-12 * deltaTime);
    }

    this.syncCameraPosition();
    this.applyPitchOffset();
  }

  public dispose(): void {
    this.controls.removeEventListener('lock', this.handleLock);
    this.controls.removeEventListener('unlock', this.handleUnlock);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.clearKeys);
    this.domElement.removeEventListener('mousedown', this.handleFallbackMouseDown);
    window.removeEventListener('mouseup', this.handleFallbackMouseUp);
    window.removeEventListener('mousemove', this.handleFallbackMouseMove);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError, true);
    this.controls.dispose();
  }

  private resolveWallCollisions(): void {
    const playerMinY = this.footY + STEP_CLEARANCE;
    const playerMaxY = this.footY + PLAYER_HEIGHT;
    const radiusSq = PLAYER_RADIUS * PLAYER_RADIUS;

    for (let iter = 0; iter < 3; iter++) {
      this.resolveAgainst(this.stationWalls, playerMinY, playerMaxY, radiusSq);
      this.resolveAgainst(this.trainWalls, playerMinY, playerMaxY, radiusSq);
    }
  }

  private resolveAgainst(
    list: WallCollider[],
    playerMinY: number,
    playerMaxY: number,
    radiusSq: number,
  ): void {
    for (let i = 0; i < list.length; i++) {
      const box = list[i];
      if (box.maxY <= playerMinY || box.minY >= playerMaxY) {
        continue;
      }

      const closestX = Math.max(box.minX, Math.min(this.footX, box.maxX));
      const closestZ = Math.max(box.minZ, Math.min(this.footZ, box.maxZ));

      const dx = this.footX - closestX;
      const dz = this.footZ - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq >= radiusSq) {
        continue;
      }

      if (distSq > 1e-8) {
        const dist = Math.sqrt(distSq);
        const push = PLAYER_RADIUS - dist;
        this.footX += (dx / dist) * push;
        this.footZ += (dz / dist) * push;
      } else {
        // Center penetrated box interior: push out along nearest face
        const penLeft = Math.abs(this.footX - box.minX);
        const penRight = Math.abs(box.maxX - this.footX);
        const penBack = Math.abs(this.footZ - box.minZ);
        const penFront = Math.abs(box.maxZ - this.footZ);
        const minPen = Math.min(penLeft, penRight, penBack, penFront);

        if (minPen === penLeft) {
          this.footX = box.minX - PLAYER_RADIUS;
        } else if (minPen === penRight) {
          this.footX = box.maxX + PLAYER_RADIUS;
        } else if (minPen === penBack) {
          this.footZ = box.minZ - PLAYER_RADIUS;
        } else {
          this.footZ = box.maxZ + PLAYER_RADIUS;
        }
      }
    }
  }

  private sampleFloorHeight(x: number, z: number, currentFootY: number): number {
    let bestHeight = -Infinity;

    const checkList = (list: WalkableSurface[]) => {
      for (let i = 0; i < list.length; i++) {
        const surface = list[i];
        if (
          x < surface.minX ||
          x > surface.maxX ||
          z < surface.minZ ||
          z > surface.maxZ
        ) {
          continue;
        }

        const h = this.evaluateSurfaceHeight(surface, x, z);
        if (h <= currentFootY + MAX_STEP_UP && h > bestHeight) {
          bestHeight = h;
        }
      }
    };

    checkList(this.stationSurfaces);
    checkList(this.trainSurfaces);

    return bestHeight === -Infinity ? 0 : bestHeight;
  }

  private evaluateSurfaceHeight(surface: WalkableSurface, x: number, z: number): number {
    const axis = surface.rampAxis ?? 'none';
    if (axis === 'none') {
      return surface.maxHeight;
    }

    let t = 0;
    if (axis === 'x+') {
      const span = Math.max(1e-5, surface.maxX - surface.minX);
      t = (x - surface.minX) / span;
    } else if (axis === 'x-') {
      const span = Math.max(1e-5, surface.maxX - surface.minX);
      t = (surface.maxX - x) / span;
    } else if (axis === 'z+') {
      const span = Math.max(1e-5, surface.maxZ - surface.minZ);
      t = (z - surface.minZ) / span;
    } else if (axis === 'z-') {
      const span = Math.max(1e-5, surface.maxZ - surface.minZ);
      t = (surface.maxZ - z) / span;
    }

    const clampedT = Math.max(0, Math.min(1, t));
    return surface.minHeight + (surface.maxHeight - surface.minHeight) * clampedT;
  }

  private syncCameraPosition(): void {
    this.camera.position.set(
      this.footX,
      this.footY + EYE_HEIGHT + this.bobOffsetY + this.extraVertical,
      this.footZ,
    );
  }

  private applyPitchOffset(): void {
    const dPitch = this.targetPitch - this.appliedPitch;
    if (Math.abs(dPitch) > 1e-7) {
      this.camera.rotateX(dPitch);
      this.appliedPitch = this.targetPitch;
    }
    if (Math.abs(this.targetRoll - this.appliedRoll) > 1e-6 || Math.abs(this.appliedRoll) > 1e-6) {
      this.lookEuler.setFromQuaternion(this.camera.quaternion);
      this.lookEuler.z = this.targetRoll;
      this.camera.quaternion.setFromEuler(this.lookEuler);
      this.appliedRoll = this.targetRoll;
    }
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Escape' && this.fallbackActive) {
      this.exitFallbackMode();
      return;
    }
    this.pressedKeys.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly clearKeys = (): void => {
    this.pressedKeys.clear();
    this.isDraggingFallback = false;
  };

  private readonly handleLock = (): void => {
    this.fallbackActive = false;
    this.emitLockChange(true);
  };

  private readonly handleUnlock = (): void => {
    this.pressedKeys.clear();
    this.fallbackActive = false;
    this.emitLockChange(false);
  };

  private readonly handlePointerLockError = (event: Event): void => {
    event.stopImmediatePropagation();
  };

  private enterFallbackMode(): void {
    if (this.controls.isLocked || this.fallbackActive) return;
    this.fallbackActive = true;
    this.emitLockChange(true);
  }

  private exitFallbackMode(): void {
    if (!this.fallbackActive) return;
    this.fallbackActive = false;
    this.isDraggingFallback = false;
    this.pressedKeys.clear();
    this.emitLockChange(false);
  }

  private emitLockChange(locked: boolean): void {
    for (const listener of this.lockListeners) {
      listener(locked);
    }
  }

  private readonly handleFallbackMouseDown = (event: MouseEvent): void => {
    if (this.fallbackActive && event.button === 0) {
      this.isDraggingFallback = true;
    }
  };

  private readonly handleFallbackMouseUp = (): void => {
    this.isDraggingFallback = false;
  };

  private readonly handleFallbackMouseMove = (event: MouseEvent): void => {
    if (!this.fallbackActive || !this.isDraggingFallback) return;
    this.lookEuler.setFromQuaternion(this.camera.quaternion);
    this.lookEuler.y -= event.movementX * 0.0022;
    this.lookEuler.x -= event.movementY * 0.0022;
    const maxPitch = Math.PI / 2 - 0.02;
    this.lookEuler.x = Math.max(-maxPitch, Math.min(maxPitch, this.lookEuler.x));
    this.camera.quaternion.setFromEuler(this.lookEuler);
  };
}
