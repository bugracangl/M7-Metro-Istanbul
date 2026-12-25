import * as THREE from 'three';
import type { PlayerController } from '../core/PlayerController';
import { M7_STATIONS, type StationData } from '../data/stations';
import type { MetroDirection, MetroState, TrainPhase } from '../state/MetroState';
import {
  DOOR_CENTERS_Z,
  TRAIN_FLOOR_Y,
  getPaksSideFor,
  getStationTrackXs,
  getTrackX,
  getTrainPlatformSide,
  getTravelSign,
  type PaksSide,
  type TrainSide,
} from './MetroGeometry';
import type { StationManager } from './StationManager';
import { TrainBuilder, type BuiltTrain } from './TrainBuilder';
import { TunnelSystem } from './TunnelSystem';

type InternalTrainState =
  | 'WAITING'
  | 'ARRIVING'
  | 'DOCK_PAUSE'
  | 'DOORS_OPENING'
  | 'DWELL'
  | 'CLOSING_WARNING'
  | 'DOORS_CLOSING'
  | 'RIDING'
  | 'DEPARTING';

const INITIAL_ETA = 45;
const HEADWAY_ETA = 90;
const ARRIVAL_T = 12;
const ARRIVAL_D = 120;
const DOCK_PAUSE = 1;
const DOOR_ANIM = 2.5;
const DWELL = 18;
const WARNING = 3;
const RIDE_T = 120;
const ACCEL_T = 15;
const BRAKE_T = 17;
const VMAX = 22.2222; // ~80 km/h
const S_TOTAL = VMAX * 104; // 2311.1088 m
const PRESWAP_T = 15;
const DEPART_ACCEL = 1.1;
const DEPART_HIDE = 260;
const PARK = 1000;

function smoothS(u: number): number {
  const c = Math.max(0, Math.min(1, u));
  return c * c * (3 - 2 * c);
}

function integralS(u: number): number {
  const c = Math.max(0, Math.min(1, u));
  const c3 = c * c * c;
  return c3 - (c3 * c) / 2;
}

function rideProfile(t: number): { speed: number; dist: number; accel: number } {
  const clamped = Math.max(0, Math.min(RIDE_T, t));
  if (clamped < ACCEL_T) {
    const u = clamped / ACCEL_T;
    return {
      speed: VMAX * smoothS(u),
      dist: VMAX * ACCEL_T * integralS(u),
      accel: (VMAX / ACCEL_T) * 6 * u * (1 - u),
    };
  }
  const cruiseEnd = RIDE_T - BRAKE_T; // 103
  if (clamped <= cruiseEnd) {
    return {
      speed: VMAX,
      dist: VMAX * (ACCEL_T / 2 + (clamped - ACCEL_T)),
      accel: 0,
    };
  }
  const w = (RIDE_T - clamped) / BRAKE_T;
  return {
    speed: VMAX * smoothS(w),
    dist: S_TOTAL - VMAX * BRAKE_T * integralS(w),
    accel: -(VMAX / BRAKE_T) * 6 * w * (1 - w),
  };
}

function mapTrainPhase(state: InternalTrainState): TrainPhase {
  switch (state) {
    case 'WAITING':
    case 'ARRIVING':
      return 'APPROACHING';
    case 'DOCK_PAUSE':
    case 'DOORS_OPENING':
    case 'DWELL':
    case 'CLOSING_WARNING':
    case 'DOORS_CLOSING':
      return 'DOCKED';
    case 'RIDING':
      return 'IN_TUNNEL';
    case 'DEPARTING':
      return 'DEPARTING';
  }
}

export class TrainController {
  private readonly train: BuiltTrain;
  private readonly tunnel: TunnelSystem;

  private state: InternalTrainState = 'WAITING';
  private stateTimer = 0;
  private etaSec = INITIAL_ETA;
  private doorRatio = 0;
  private speedMps = 0;
  private accelMps2 = 0;

  private rideT = 0;
  private nextStationIndex = 10;
  private preSwapped = false;
  private approachingAnnounced = false;

  private trackX = -7.1;
  private platformSide: TrainSide = 'right';
  private paksSide: PaksSide | 'both' = 'mahmutbey';
  private travelSign: 1 | -1 = 1;

  private realTime = 0;
  private smoothedPitch = 0;
  private lastEmittedSpeedRatio = -1;
  private teleportSlot = 0;

  private readonly scratchForward = new THREE.Vector3();

  // Phase 3 audio event hooks
  private readonly speedListeners = new Set<(speedRatio: number) => void>();
  private readonly doorsOpeningListeners = new Set<() => void>();
  private readonly doorsClosingWarningListeners = new Set<() => void>();
  private readonly doorsClosingListeners = new Set<() => void>();
  private readonly approachingListeners = new Set<(nextStation: StationData) => void>();
  private readonly arrivedListeners = new Set<(station: StationData) => void>();

  constructor(
    scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly player: PlayerController,
    private readonly metroState: MetroState,
    private readonly stationManager: StationManager,
  ) {
    this.train = new TrainBuilder(this.stationManager.getSignage(), this.player).build();
    scene.add(this.train.root);

    this.tunnel = new TunnelSystem(scene);
    const active = this.stationManager.getActiveStation();
    const layout = active ? active.layout : 'island';
    this.tunnel.configure(getStationTrackXs(layout));
    this.tunnel.setStationHole(0);
    this.tunnel.setScroll(0);

    this.refreshTrack();
    this.train.setDirection(this.travelSign, this.metroState.direction);
    this.parkTrain();
    this.setInternalState('WAITING');
    this.etaSec = INITIAL_ETA;
  }

  public onTrainSpeedChange(cb: (speedRatio: number) => void): () => void {
    this.speedListeners.add(cb);
    return () => this.speedListeners.delete(cb);
  }

  public onDoorsOpening(cb: () => void): () => void {
    this.doorsOpeningListeners.add(cb);
    return () => this.doorsOpeningListeners.delete(cb);
  }

  public onDoorsClosingWarning(cb: () => void): () => void {
    this.doorsClosingWarningListeners.add(cb);
    return () => this.doorsClosingWarningListeners.delete(cb);
  }

  public onDoorsClosing(cb: () => void): () => void {
    this.doorsClosingListeners.add(cb);
    return () => this.doorsClosingListeners.delete(cb);
  }

  public onApproachingStation(cb: (nextStation: StationData) => void): () => void {
    this.approachingListeners.add(cb);
    return () => this.approachingListeners.delete(cb);
  }

  public onArrivedStation(cb: (station: StationData) => void): () => void {
    this.arrivedListeners.add(cb);
    return () => this.arrivedListeners.delete(cb);
  }

  public isRiding(): boolean {
    return this.state === 'RIDING';
  }

  public getTelemetry(): { speedKmh: number; etaSec: number | null } {
    let eta: number | null = null;
    if (this.state === 'WAITING' || this.state === 'ARRIVING') {
      eta = Math.max(0, this.etaSec);
    } else if (this.state === 'RIDING') {
      eta = Math.max(0, RIDE_T - this.rideT);
    }
    return {
      speedKmh: this.speedMps * 3.6,
      etaSec: eta,
    };
  }

  public getAudioTelemetry(): {
    speedRatio: number;
    accelMps2: number;
    trainZ: number;
    isClosingWarning: boolean;
  } {
    return {
      speedRatio: Math.max(0, Math.min(1, this.speedMps / VMAX)),
      accelMps2: this.accelMps2,
      trainZ: this.train.root.position.z,
      isClosingWarning: this.state === 'CLOSING_WARNING',
    };
  }

  public prepareForStationJump(): void {
    this.train.detachCollision();
    this.doorRatio = 0;
    this.train.setTrainDoorsOpen('both', 0);
    this.stationManager.getActiveStation()?.setDoorsOpen('both', 0);
    this.player.setCameraMotionOffsets(0, 0);
    this.speedMps = 0;
    this.accelMps2 = 0;
    this.approachingAnnounced = false;
  }

  public resetForNewStation(): void {
    this.train.detachCollision();
    this.doorRatio = 0;
    this.train.setTrainDoorsOpen('both', 0);
    this.stationManager.getActiveStation()?.setDoorsOpen('both', 0);
    this.stationManager.setStationOffsetZ(0);

    const active = this.stationManager.getActiveStation();
    const layout = active ? active.layout : 'island';
    this.tunnel.configure(getStationTrackXs(layout));
    this.tunnel.setScroll(0);
    this.tunnel.setStationHole(0);

    this.refreshTrack();
    this.train.setDirection(this.travelSign, this.metroState.direction);
    this.parkTrain();
    this.speedMps = 0;
    this.accelMps2 = 0;
    this.approachingAnnounced = false;
    this.setInternalState('WAITING');
    this.etaSec = 30;
  }

  public devTeleportCycle(): void {
    if (this.state === 'RIDING') return;

    const paksX = this.trackX + (this.platformSide === 'right' ? 1.75 : -1.75);
    const platformSign = this.platformSide === 'right' ? 1 : -1;

    for (let attempt = 0; attempt < 3; attempt++) {
      const slot = this.teleportSlot;
      this.teleportSlot = (this.teleportSlot + 1) % 3;

      if (slot === 0) {
        const px = paksX + platformSign * 1.2;
        const pz = DOOR_CENTERS_Z[9];
        this.player.setPosition(px, 0, pz);
        this.player.lookAt(paksX, 1.5, pz);
        this.metroState.playerZone = 'PLATFORM';
        return;
      }

      if (slot === 1) {
        if (!this.train.isCollisionAttached()) continue;
        this.player.setPosition(this.trackX, TRAIN_FLOOR_Y, this.travelSign * 43.2);
        this.player.lookAt(this.trackX, 1.6, this.travelSign * 80);
        this.metroState.playerZone = 'TRAIN';
        return;
      }

      this.player.setPosition(0, 5.0, -21.5);
      this.player.lookAt(0, 6.55, -14.5);
      this.metroState.playerZone = 'CONCOURSE';
      return;
    }
  }

  public update(deltaTime: number, scaledDeltaTime: number): void {
    this.realTime += deltaTime;
    const foot = this.player.getFootPosition();
    const aboard =
      this.train.isCollisionAttached() &&
      this.train.isPointInside(foot.x, foot.y, foot.z);

    if (aboard) {
      if (this.metroState.playerZone !== 'TRAIN') {
        this.metroState.playerZone = 'TRAIN';
      }
    } else if (this.metroState.playerZone === 'TRAIN') {
      this.metroState.playerZone = foot.y >= 2.5 ? 'CONCOURSE' : 'PLATFORM';
    }

    this.stepStateMachine(scaledDeltaTime, foot, aboard);

    // Sync tunnel station cutout hole to current station offset
    this.tunnel.setStationHole(this.stationManager.getStationOffsetZ());

    // Emit speed ratio changes
    const speedRatio = Math.max(0, Math.min(1, this.speedMps / VMAX));
    if (
      Math.abs(speedRatio - this.lastEmittedSpeedRatio) >= 0.01 ||
      (speedRatio === 0 && this.lastEmittedSpeedRatio !== 0)
    ) {
      this.lastEmittedSpeedRatio = speedRatio;
      for (const cb of this.speedListeners) cb(speedRatio);
    }

    // Subtle cabin micro-vibration & acceleration/braking pitch impulse
    this.updateCameraMotion(deltaTime, speedRatio);

    // Sync station LED ETA, train LCD route strip, and door warning indicators
    this.updateDisplaysAndIndicators();
  }

  public dispose(): void {
    this.train.dispose();
    this.tunnel.dispose();
  }

  private stepStateMachine(
    sdt: number,
    foot: { x: number; y: number; z: number },
    aboard: boolean,
  ): void {
    const active = this.stationManager.getActiveStation();

    switch (this.state) {
      case 'WAITING': {
        this.speedMps = 0;
        this.accelMps2 = 0;

        let desiredDir: MetroDirection = this.metroState.direction;
        if (active && active.layout === 'island' && this.metroState.playerZone === 'PLATFORM') {
          if (foot.x < -0.3) desiredDir = 'MAHMUTBEY';
          else if (foot.x > 0.3) desiredDir = 'YILDIZ';
        }
        if (this.metroState.currentStationIndex === 0) {
          desiredDir = 'YILDIZ';
        }

        if (desiredDir !== this.metroState.direction) {
          this.metroState.direction = desiredDir;
          this.refreshTrack();
          this.train.setDirection(this.travelSign, desiredDir);
        }

        this.parkTrain();
        this.etaSec = Math.max(0, this.etaSec - sdt);
        if (this.etaSec <= ARRIVAL_T) {
          this.setInternalState('ARRIVING');
        }
        break;
      }

      case 'ARRIVING': {
        this.stateTimer += sdt;
        const u = Math.min(1, this.stateTimer / ARRIVAL_T);
        const rem = 1 - u;
        this.train.root.position.set(this.trackX, 0, -this.travelSign * ARRIVAL_D * rem * rem);
        this.speedMps = (2 * ARRIVAL_D * rem) / ARRIVAL_T;
        this.accelMps2 = 0;
        this.etaSec = Math.max(0, ARRIVAL_T - this.stateTimer);

        if (u >= 1) {
          this.enterDocked();
        }
        break;
      }

      case 'DOCK_PAUSE': {
        this.stateTimer += sdt;
        if (this.stateTimer >= DOCK_PAUSE) {
          this.setInternalState('DOORS_OPENING');
          for (const cb of this.doorsOpeningListeners) cb();
        }
        break;
      }

      case 'DOORS_OPENING': {
        this.stateTimer += sdt;
        this.doorRatio = smoothS(this.stateTimer / DOOR_ANIM);
        this.applyDoors(this.doorRatio);
        if (this.doorRatio >= 1) {
          this.doorRatio = 1;
          this.applyDoors(1);
          this.setInternalState('DWELL');
        }
        break;
      }

      case 'DWELL': {
        this.stateTimer += sdt;
        if (this.stateTimer >= DWELL) {
          this.setInternalState('CLOSING_WARNING');
          for (const cb of this.doorsClosingWarningListeners) cb();
        }
        break;
      }

      case 'CLOSING_WARNING': {
        this.stateTimer += sdt;
        if (this.stateTimer >= WARNING) {
          this.setInternalState('DOORS_CLOSING');
          for (const cb of this.doorsClosingListeners) cb();
        }
        break;
      }

      case 'DOORS_CLOSING': {
        // Check doorway obstruction BEFORE decreasing ratio so colliders never trap the player
        const obstructed = this.train.isPointInDoorThreshold(foot.x, foot.z, this.platformSide);
        if (obstructed) {
          this.doorRatio = Math.min(1, this.doorRatio + sdt / 1.2);
        } else {
          this.doorRatio = Math.max(0, this.doorRatio - sdt / DOOR_ANIM);
        }
        this.applyDoors(this.doorRatio);

        if (this.doorRatio <= 0) {
          this.doorRatio = 0;
          this.applyDoors(0);
          if (aboard) {
            this.startRide();
          } else {
            this.startDeparture();
          }
        }
        break;
      }

      case 'RIDING': {
        this.rideT = Math.min(RIDE_T, this.rideT + sdt);
        const prof = rideProfile(this.rideT);
        this.speedMps = prof.speed;
        this.accelMps2 = prof.accel;

        this.tunnel.setScroll(-this.travelSign * prof.dist);

        const remaining = RIDE_T - this.rideT;
        if (!this.approachingAnnounced && remaining <= 20) {
          this.approachingAnnounced = true;
          const nextSt = M7_STATIONS[this.nextStationIndex];
          for (const cb of this.approachingListeners) cb(nextSt);
        }

        if (!this.preSwapped) {
          this.stationManager.setStationOffsetZ(-this.travelSign * prof.dist);
          if (remaining <= PRESWAP_T) {
            this.preSwap(prof.dist);
          }
        } else {
          this.stationManager.setStationOffsetZ(this.travelSign * (S_TOTAL - prof.dist));
          this.etaSec = Math.max(0, remaining);
        }

        if (this.rideT >= RIDE_T) {
          this.stationManager.setStationOffsetZ(0);
          this.enterDocked();
        }
        break;
      }

      case 'DEPARTING': {
        this.stateTimer += sdt;
        const s = 0.5 * DEPART_ACCEL * this.stateTimer * this.stateTimer;
        this.train.root.position.set(this.trackX, 0, this.travelSign * s);
        this.speedMps = DEPART_ACCEL * this.stateTimer;
        this.accelMps2 = DEPART_ACCEL;

        if (s >= DEPART_HIDE) {
          this.parkTrain();
          this.speedMps = 0;
          this.accelMps2 = 0;
          this.setInternalState('WAITING');
          this.etaSec = HEADWAY_ETA;
        }
        break;
      }
    }
  }

  private enterDocked(): void {
    this.train.root.position.z = 0;
    this.speedMps = 0;
    this.accelMps2 = 0;
    this.train.attachCollision();

    const current = this.metroState.getCurrentStation();
    for (const cb of this.arrivedListeners) cb(current);

    // Automatic terminal direction flip while keeping docked trackX / platformSide / paksSide
    if (this.metroState.currentStationIndex === 16 && this.metroState.direction === 'MAHMUTBEY') {
      this.metroState.direction = 'YILDIZ';
      this.travelSign = getTravelSign('YILDIZ');
      this.train.setDirection(this.travelSign, 'YILDIZ');
    } else if (this.metroState.currentStationIndex === 0 && this.metroState.direction === 'YILDIZ') {
      this.metroState.direction = 'MAHMUTBEY';
      this.travelSign = getTravelSign('MAHMUTBEY');
      this.train.setDirection(this.travelSign, 'MAHMUTBEY');
    }

    this.setInternalState('DOCK_PAUSE');
  }

  private startRide(): void {
    const dir = this.metroState.direction;
    const step = dir === 'MAHMUTBEY' ? 1 : -1;
    this.nextStationIndex = Math.max(
      0,
      Math.min(M7_STATIONS.length - 1, this.metroState.currentStationIndex + step),
    );
    this.rideT = 0;
    this.preSwapped = false;
    this.approachingAnnounced = false;
    this.setInternalState('RIDING');
  }

  private preSwap(currentDist: number): void {
    const dir = this.metroState.direction;
    const next = M7_STATIONS[this.nextStationIndex];
    const newX = getTrackX(next.layout, dir);
    const dx = newX - this.train.root.position.x;

    // Floating-origin X rebase in a single frame so island <-> side_tunnel shift is invisible
    if (Math.abs(dx) > 1e-5) {
      this.train.detachCollision();
      this.train.root.position.x = newX;
      this.train.attachCollision();
      this.player.translateBy(dx, 0);
    }

    this.stationManager.loadStation(this.nextStationIndex, 'inTrain');
    this.tunnel.configure(getStationTrackXs(next.layout));

    this.trackX = newX;
    this.platformSide = getTrainPlatformSide(newX);
    this.paksSide = getPaksSideFor(next.layout, dir);

    this.stationManager.setStationOffsetZ(this.travelSign * (S_TOTAL - currentDist));
    this.preSwapped = true;
  }

  private startDeparture(): void {
    this.train.detachCollision();
    this.setInternalState('DEPARTING');
  }

  private applyDoors(ratio: number): void {
    this.train.setTrainDoorsOpen(this.platformSide, ratio);
    this.stationManager.getActiveStation()?.setDoorsOpen(this.paksSide, ratio);
  }

  private refreshTrack(): void {
    const active = this.stationManager.getActiveStation();
    const layout = active ? active.layout : 'island';
    const dir = this.metroState.direction;
    this.trackX = getTrackX(layout, dir);
    this.platformSide = getTrainPlatformSide(this.trackX);
    this.paksSide = getPaksSideFor(layout, dir);
    this.travelSign = getTravelSign(dir);
  }

  private parkTrain(): void {
    this.train.root.position.set(this.trackX, 0, -this.travelSign * PARK);
  }

  private setInternalState(next: InternalTrainState): void {
    this.state = next;
    this.stateTimer = 0;
    this.metroState.trainPhase = mapTrainPhase(next);
  }

  private updateCameraMotion(dt: number, speedRatio: number): void {
    if (this.metroState.playerZone === 'TRAIN' && this.state === 'RIDING') {
      const vertical =
        speedRatio *
        (0.0028 * Math.sin(this.realTime * 41) + 0.0016 * Math.sin(this.realTime * 67 + 1.3));

      this.camera.getWorldDirection(this.scratchForward);
      this.scratchForward.y = 0;
      const lenSq = this.scratchForward.lengthSq();
      const fwdDot =
        lenSq > 1e-6 ? (this.scratchForward.z / Math.sqrt(lenSq)) * this.travelSign : 0;

      const clampedAccel = Math.max(-1, Math.min(1, this.accelMps2 / 2.2));
      const pitchTarget =
        clampedAccel * 0.0045 * fwdDot + speedRatio * 0.0005 * Math.sin(this.realTime * 29);

      const blend = 1 - Math.exp(-4 * dt);
      this.smoothedPitch += (pitchTarget - this.smoothedPitch) * blend;
      this.player.setCameraMotionOffsets(vertical, this.smoothedPitch);
    } else {
      const decay = Math.exp(-6 * dt);
      this.smoothedPitch *= decay;
      if (Math.abs(this.smoothedPitch) < 1e-6) this.smoothedPitch = 0;
      this.player.setCameraMotionOffsets(0, this.smoothedPitch);
    }
  }

  private updateDisplaysAndIndicators(): void {
    const active = this.stationManager.getActiveStation();
    const dir = this.metroState.direction;
    const isDocked =
      this.state === 'DOCK_PAUSE' ||
      this.state === 'DOORS_OPENING' ||
      this.state === 'DWELL' ||
      this.state === 'CLOSING_WARNING' ||
      this.state === 'DOORS_CLOSING';

    // Platform LED ETA
    if (active) {
      let ledEta: number | null = null;
      if (this.state === 'WAITING' || this.state === 'ARRIVING') {
        ledEta = this.etaSec;
      } else if (isDocked) {
        ledEta = 0;
      } else if (this.state === 'RIDING' && this.preSwapped) {
        ledEta = Math.max(0, RIDE_T - this.rideT);
      }
      active.setTrainEta(dir, ledEta, isDocked);
    }

    // Train interior above-door LCD route strip
    const currentStation = this.metroState.getCurrentStation();
    if (isDocked) {
      this.train.setRouteInfo({ direction: dir, mode: 'current', station: currentStation });
    } else if (this.state === 'RIDING') {
      this.train.setRouteInfo({
        direction: dir,
        mode: 'next',
        station: M7_STATIONS[this.nextStationIndex],
      });
    } else {
      this.train.setRouteInfo({ direction: dir, mode: 'next', station: currentStation });
    }

    // Flashing door-closing warning indicators
    const isWarning = this.state === 'CLOSING_WARNING' || this.state === 'DOORS_CLOSING';
    const level = isWarning ? (Math.floor(this.realTime * 5) % 2 === 1 ? 1 : 0.15) : 0;
    this.train.setDoorWarning(level);
    active?.setDoorIndicator(this.paksSide, level);
  }
}
