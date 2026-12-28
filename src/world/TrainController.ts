import * as THREE from 'three';
import type { PlayerController } from '../core/PlayerController';
import {
  FULYA_STATION_INDEX,
  M7_STATIONS,
  MAHMUTBEY_STATION_INDEX,
  MECIDIYEKOY_STATION_INDEX,
  YILDIZ_STATION_INDEX,
  type StationData,
} from '../data/stations';
import {
  getServiceBounds,
  getTrainDestination,
  type MetroDirection,
  type MetroState,
  type ServiceLine,
  type TrainDestination,
  type TrainPhase,
} from '../state/MetroState';
import {
  DOOR_CENTERS_Z,
  TRAIN_FLOOR_Y,
  getStationPaksSide,
  getStationTrackX,
  getStationTrackXs,
  getTrainPlatformSide,
  getTravelSign,
  type PaksSide,
  type TrainSide,
} from './MetroGeometry';
import type { StationManager } from './StationManager';
import { TrainBuilder, type BuiltTrain } from './TrainBuilder';
import { TunnelSystem } from './TunnelSystem';

export interface ApproachingEvent {
  station: StationData;
  serviceLine: ServiceLine;
  isTerminal: boolean;
}

export interface ArrivedEvent {
  station: StationData;
  serviceLine: ServiceLine;
  isTerminal: boolean;
  fromRide: boolean;
}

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
const TRANSFER_ETA = 18;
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
const PRESWAP_T = 20;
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

const SCRATCH_RIDE_PROFILE = { speed: 0, dist: 0, accel: 0 };

function rideProfile(t: number): { speed: number; dist: number; accel: number } {
  const clamped = Math.max(0, Math.min(RIDE_T, t));
  if (clamped < ACCEL_T) {
    const u = clamped / ACCEL_T;
    SCRATCH_RIDE_PROFILE.speed = VMAX * smoothS(u);
    SCRATCH_RIDE_PROFILE.dist = VMAX * ACCEL_T * integralS(u);
    SCRATCH_RIDE_PROFILE.accel = (VMAX / ACCEL_T) * 6 * u * (1 - u);
    return SCRATCH_RIDE_PROFILE;
  }
  const cruiseEnd = RIDE_T - BRAKE_T; // 103
  if (clamped <= cruiseEnd) {
    SCRATCH_RIDE_PROFILE.speed = VMAX;
    SCRATCH_RIDE_PROFILE.dist = VMAX * (ACCEL_T / 2 + (clamped - ACCEL_T));
    SCRATCH_RIDE_PROFILE.accel = 0;
    return SCRATCH_RIDE_PROFILE;
  }
  const w = (RIDE_T - clamped) / BRAKE_T;
  SCRATCH_RIDE_PROFILE.speed = VMAX * smoothS(w);
  SCRATCH_RIDE_PROFILE.dist = S_TOTAL - VMAX * BRAKE_T * integralS(w);
  SCRATCH_RIDE_PROFILE.accel = -(VMAX / BRAKE_T) * 6 * w * (1 - w);
  return SCRATCH_RIDE_PROFILE;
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
  private rideSegmentIndex = 10;
  private rideFromStationIndex = 10;
  private nextStationIndex = 10;
  private preSwapped = false;
  private approachingAnnounced = false;

  private trackX = -7.1;
  private platformSide: TrainSide = 'right';
  private paksSide: PaksSide | 'both' = 'mahmutbey';
  private travelSign: 1 | -1 = 1;
  private arrivalSign: 1 | -1 = 1;
  private arrivingDestination: TrainDestination = 'MAHMUTBEY';
  private isIncomingTerminalApproach = false;

  private realTime = 0;
  private smoothedPitch = 0;
  private smoothedRoll = 0;
  private lastEmittedSpeedRatio = -1;
  private teleportSlot = 0;

  private readonly scratchForward = new THREE.Vector3();
  private readonly scratchFoot = { x: 0, y: 0, z: 0 };
  private readonly scratchTelemetry: { speedKmh: number; etaSec: number | null } = {
    speedKmh: 0,
    etaSec: null,
  };
  private readonly scratchAudioTelemetry = {
    speedRatio: 0,
    accelMps2: 0,
    trainZ: 0,
    isClosingWarning: false,
  };

  // Cached route-display fields to avoid per-frame TrainRouteInfo & LCD string allocations
  private lastRouteDir: MetroDirection | null = null;
  private lastRouteService: ServiceLine | null = null;
  private lastRouteDest: TrainDestination | null = null;
  private lastRouteMode: 'next' | 'current' | null = null;
  private lastRouteStationIdx = -1;
  private lastRouteCurIdx = -1;
  private lastRouteNextIdx: number | null = -2;
  private lastRouteBlink = false;
  private lastRouteTerminal = false;

  // Phase 3 audio event hooks
  private readonly speedListeners = new Set<(speedRatio: number) => void>();
  private readonly doorsOpeningListeners = new Set<() => void>();
  private readonly doorsClosingWarningListeners = new Set<() => void>();
  private readonly doorsClosingListeners = new Set<() => void>();
  private readonly approachingListeners = new Set<
    (nextStation: StationData, meta: ApproachingEvent) => void
  >();
  private readonly arrivedListeners = new Set<
    (station: StationData, meta: ArrivedEvent) => void
  >();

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
    this.refreshTrack();

    const active = this.stationManager.getActiveStation();
    const layout = active ? active.layout : 'island';
    this.tunnel.setStationMode(
      this.metroState.currentStationIndex,
      getStationTrackXs(layout),
      this.trackX,
    );
    this.tunnel.setStationHole(0);
    this.stationManager.setTargetOutdoorFactor(this.tunnel.getOutdoorFactor(), true);
    this.train.setOutdoorFactor(this.stationManager.getOutdoorFactor());

    this.train.setDirection(this.arrivalSign, this.arrivingDestination);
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

  public onApproachingStation(
    cb: (nextStation: StationData, meta: ApproachingEvent) => void,
  ): () => void {
    this.approachingListeners.add(cb);
    return () => this.approachingListeners.delete(cb);
  }

  public onArrivedStation(
    cb: (station: StationData, meta: ArrivedEvent) => void,
  ): () => void {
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
    this.scratchTelemetry.speedKmh = this.speedMps * 3.6;
    this.scratchTelemetry.etaSec = eta;
    return this.scratchTelemetry;
  }

  public getAudioTelemetry(): {
    speedRatio: number;
    accelMps2: number;
    trainZ: number;
    isClosingWarning: boolean;
  } {
    this.scratchAudioTelemetry.speedRatio = Math.max(0, Math.min(1, this.speedMps / VMAX));
    this.scratchAudioTelemetry.accelMps2 = this.accelMps2;
    this.scratchAudioTelemetry.trainZ = this.train.root.position.z;
    this.scratchAudioTelemetry.isClosingWarning = this.state === 'CLOSING_WARNING';
    return this.scratchAudioTelemetry;
  }

  public prepareForStationJump(): void {
    this.train.detachCollision();
    this.doorRatio = 0;
    this.train.setTrainDoorsOpen('both', 0);
    this.stationManager.getActiveStation()?.setDoorsOpen('both', 0);
    this.smoothedPitch = 0;
    this.smoothedRoll = 0;
    this.player.setCameraMotionOffsets(0, 0, 0);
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

    this.refreshTrack();
    const active = this.stationManager.getActiveStation();
    const layout = active ? active.layout : 'island';
    this.tunnel.setStationMode(
      this.metroState.currentStationIndex,
      getStationTrackXs(layout),
      this.trackX,
    );
    this.tunnel.setStationHole(0);
    this.stationManager.setTargetOutdoorFactor(this.tunnel.getOutdoorFactor(), true);
    this.train.setOutdoorFactor(this.stationManager.getOutdoorFactor());

    this.train.setDirection(this.arrivalSign, this.arrivingDestination);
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

      const concourseY = this.stationManager.getActiveStation()?.concourseY ?? 5.0;
      this.player.setPosition(0, concourseY, -21.5);
      this.player.lookAt(0, concourseY + 1.55, -14.5);
      this.metroState.playerZone = 'CONCOURSE';
      return;
    }
  }

  public update(deltaTime: number, scaledDeltaTime: number): void {
    this.realTime += deltaTime;
    const foot = this.player.copyFootPosition(this.scratchFoot);
    const aboard =
      this.train.isCollisionAttached() &&
      this.train.isPointInside(foot.x, foot.y, foot.z);

    if (aboard) {
      if (this.metroState.playerZone !== 'TRAIN') {
        this.metroState.playerZone = 'TRAIN';
      }
    } else if (this.metroState.playerZone === 'TRAIN') {
      this.metroState.playerZone = Math.abs(foot.y) >= 2.5 ? 'CONCOURSE' : 'PLATFORM';
    }

    this.stepStateMachine(scaledDeltaTime, foot, aboard);

    // Sync tunnel station cutout hole to current station offset
    this.tunnel.setStationHole(this.stationManager.getStationOffsetZ());

    // Single source of truth for outdoor daylight (strictly 0 inside all underground tunnels/stations)
    const outdoorTarget = this.tunnel.getOutdoorFactor();
    this.stationManager.setTargetOutdoorFactor(outdoorTarget);
    const currentOutdoor = this.stationManager.getOutdoorFactor();
    this.train.setOutdoorFactor(currentOutdoor);

    // Bright forward tunnel headlight pool inside underground tunnels; subdued on daylight viaducts
    const inDarkTunnel = this.state === 'RIDING' && currentOutdoor < 0.35;
    this.train.setHeadlightIntensity(inDarkTunnel ? 32 * (1 - currentOutdoor) : 4);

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

    // Sync station LED ETA, above-door DRM route LCD, overhead cove info screens, and door indicators
    this.train.updateScreens(this.realTime);
    this.updateDisplaysAndIndicators();
  }

  public dispose(): void {
    this.train.dispose();
    this.tunnel.dispose();
  }

  private isPlayerOnOppositePlatformSide(foot: { x: number; y: number; z: number }): boolean {
    const active = this.stationManager.getActiveStation();
    if (!active || active.layout !== 'island' || this.metroState.playerZone !== 'PLATFORM') {
      return false;
    }
    return (this.trackX < 0 && foot.x > 0.3) || (this.trackX > 0 && foot.x < -0.3);
  }

  private stepStateMachine(
    sdt: number,
    foot: { x: number; y: number; z: number },
    aboard: boolean,
  ): void {
    const active = this.stationManager.getActiveStation();
    const stationIndex = this.metroState.currentStationIndex;

    switch (this.state) {
      case 'WAITING': {
        this.speedMps = 0;
        this.accelMps2 = 0;

        let desiredService: ServiceLine = this.metroState.serviceLine;
        let desiredDir: MetroDirection = this.metroState.direction;

        if (stationIndex === MECIDIYEKOY_STATION_INDEX) {
          // Cross-platform transfer at Mecidiyeköy: Side A (-X) = MAIN, Side B (+X) = SHUTTLE
          if (this.metroState.playerZone === 'PLATFORM') {
            if (foot.x < -0.3) {
              desiredService = 'MAIN';
              desiredDir = 'MAHMUTBEY';
            } else if (foot.x > 0.3) {
              desiredService = 'SHUTTLE';
              desiredDir = 'YILDIZ';
            }
          } else {
            desiredDir = desiredService === 'MAIN' ? 'MAHMUTBEY' : 'YILDIZ';
          }
        } else if (stationIndex === YILDIZ_STATION_INDEX) {
          desiredService = 'SHUTTLE';
          desiredDir = 'MAHMUTBEY'; // outbound toward Fulya / Mecidiyeköy
        } else if (stationIndex === FULYA_STATION_INDEX) {
          desiredService = 'SHUTTLE';
        } else {
          // Stations 3..16 belong strictly to MAIN service
          desiredService = 'MAIN';
          if (active && active.layout === 'island' && this.metroState.playerZone === 'PLATFORM') {
            if (foot.x < -0.3) desiredDir = 'MAHMUTBEY';
            else if (foot.x > 0.3) desiredDir = 'YILDIZ';
          }
        }

        if (
          desiredService !== this.metroState.serviceLine ||
          desiredDir !== this.metroState.direction
        ) {
          const switchedService = desiredService !== this.metroState.serviceLine;
          this.metroState.serviceLine = desiredService;
          this.metroState.direction = desiredDir;
          this.refreshTrack();
          this.tunnel.setStationMode(
            stationIndex,
            getStationTrackXs(active ? active.layout : 'island'),
            this.trackX,
          );
          this.train.setDirection(this.arrivalSign, this.arrivingDestination);
          if (switchedService && stationIndex === MECIDIYEKOY_STATION_INDEX) {
            this.etaSec = Math.max(ARRIVAL_T + 2, Math.min(this.etaSec, TRANSFER_ETA));
          }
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
        const rawZ = -this.arrivalSign * ARRIVAL_D * rem * rem;
        const pose = this.tunnel.sampleStationApproachPose(stationIndex, rawZ);
        this.train.root.position.set(this.trackX + pose.dx, 0, pose.z);
        this.train.root.rotation.set(0, pose.yaw, 0);
        this.speedMps = (2 * ARRIVAL_D * rem) / ARRIVAL_T;
        this.accelMps2 = 0;
        this.etaSec = Math.max(0, ARRIVAL_T - this.stateTimer);

        if (u >= 1) {
          this.enterDocked(false);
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
        // At Mecidiyeköy, if the disembarked player walks across to the connecting service side, wrap up dwell smoothly
        if (
          stationIndex === MECIDIYEKOY_STATION_INDEX &&
          this.isPlayerOnOppositePlatformSide(foot)
        ) {
          this.stateTimer = Math.max(this.stateTimer, DWELL - 2.0);
        }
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

        const remaining = RIDE_T - this.rideT;
        // ~25s before arrival at 1x, scaled safely for 5x/10x so announcements never skip or clip
        const approachTriggerSec = Math.min(
          RIDE_T - 12,
          Math.max(25, 16 * this.metroState.timeScale),
        );
        if (!this.approachingAnnounced && remaining <= approachTriggerSec) {
          this.approachingAnnounced = true;
          const nextSt = M7_STATIONS[this.nextStationIndex];
          const serviceLine = this.metroState.serviceLine;
          const [minIdx, maxIdx] = getServiceBounds(serviceLine);
          const meta: ApproachingEvent = {
            station: nextSt,
            serviceLine,
            isTerminal: nextSt.index === minIdx || nextSt.index === maxIdx,
          };
          for (const cb of this.approachingListeners) cb(nextSt, meta);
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

        // Update curved 3D tunnel/viaduct around the rock-solid straight walkable train frame
        const curActive = this.stationManager.getActiveStation();
        const curLayout = curActive ? curActive.layout : 'island';
        const sCanonTrain = this.travelSign > 0 ? prof.dist : S_TOTAL - prof.dist;
        this.tunnel.setRideProgress(
          this.rideSegmentIndex,
          sCanonTrain,
          this.trackX,
          getStationTrackXs(curLayout),
        );

        if (this.rideT >= RIDE_T) {
          if (!this.preSwapped) {
            this.preSwap(S_TOTAL);
          }
          this.stationManager.setStationOffsetZ(0);
          this.enterDocked(true);
        }
        break;
      }

      case 'DEPARTING': {
        this.stateTimer += sdt;
        const s = 0.5 * DEPART_ACCEL * this.stateTimer * this.stateTimer;
        const rawZ = this.travelSign * s;
        const pose = this.tunnel.sampleStationApproachPose(stationIndex, rawZ);
        this.train.root.position.set(this.trackX + pose.dx, 0, pose.z);
        this.train.root.rotation.set(0, pose.yaw, 0);
        this.speedMps = DEPART_ACCEL * this.stateTimer;
        this.accelMps2 = DEPART_ACCEL;

        if (s >= DEPART_HIDE) {
          const waitingOnOppositeSide = this.isPlayerOnOppositePlatformSide(foot);
          this.parkTrain();
          this.speedMps = 0;
          this.accelMps2 = 0;
          this.setInternalState('WAITING');
          this.etaSec = waitingOnOppositeSide ? TRANSFER_ETA : HEADWAY_ETA;
        }
        break;
      }
    }
  }

  private enterDocked(fromRide: boolean): void {
    this.train.root.position.set(this.trackX, 0, 0);
    this.train.root.rotation.set(0, 0, 0);
    this.speedMps = 0;
    this.accelMps2 = 0;
    this.train.attachCollision();

    const current = this.metroState.getCurrentStation();
    this.tunnel.setStationMode(current.index, getStationTrackXs(current.layout), this.trackX);
    const serviceLine = this.metroState.serviceLine;
    const isTerminal =
      (serviceLine === 'MAIN' &&
        (current.index === MECIDIYEKOY_STATION_INDEX ||
          (current.index === MAHMUTBEY_STATION_INDEX &&
            (fromRide || this.isIncomingTerminalApproach)))) ||
      (serviceLine === 'SHUTTLE' &&
        (current.index === YILDIZ_STATION_INDEX ||
          current.index === MECIDIYEKOY_STATION_INDEX));

    const arrivedMeta: ArrivedEvent = {
      station: current,
      serviceLine,
      isTerminal,
      fromRide,
    };
    for (const cb of this.arrivedListeners) cb(current, arrivedMeta);

    // Automatic terminal direction flip while keeping docked trackX / platformSide / paksSide
    if (serviceLine === 'MAIN') {
      if (current.index === MAHMUTBEY_STATION_INDEX) {
        this.metroState.direction = 'YILDIZ';
        this.travelSign = getTravelSign('YILDIZ');
      } else if (current.index === MECIDIYEKOY_STATION_INDEX) {
        this.metroState.direction = 'MAHMUTBEY';
        this.travelSign = getTravelSign('MAHMUTBEY');
      } else {
        this.travelSign = getTravelSign(this.metroState.direction);
      }
    } else {
      // SHUTTLE: turns around strictly at Yıldız (0) and Mecidiyeköy (2)
      if (current.index === YILDIZ_STATION_INDEX) {
        this.metroState.direction = 'MAHMUTBEY';
        this.travelSign = getTravelSign('MAHMUTBEY');
      } else if (current.index === MECIDIYEKOY_STATION_INDEX) {
        this.metroState.direction = 'YILDIZ';
        this.travelSign = getTravelSign('YILDIZ');
      } else {
        this.travelSign = getTravelSign(this.metroState.direction);
      }
    }

    const outboundDestination = getTrainDestination(serviceLine, this.metroState.direction);
    this.train.setDirection(this.travelSign, outboundDestination);

    this.setInternalState('DOCK_PAUSE');
  }

  private startRide(): void {
    const serviceLine = this.metroState.serviceLine;
    const dir = this.metroState.direction;
    const [minIdx, maxIdx] = getServiceBounds(serviceLine);
    const step = dir === 'MAHMUTBEY' ? 1 : -1;
    const fromIdx = this.metroState.currentStationIndex;
    this.rideFromStationIndex = fromIdx;
    this.nextStationIndex = Math.max(minIdx, Math.min(maxIdx, fromIdx + step));
    this.rideSegmentIndex = Math.min(fromIdx, this.nextStationIndex);
    this.travelSign = getTravelSign(dir);
    this.train.root.position.set(this.trackX, 0, 0);
    this.train.root.rotation.set(0, 0, 0);
    this.train.setDirection(this.travelSign, getTrainDestination(serviceLine, dir));
    this.rideT = 0;
    this.preSwapped = false;
    this.approachingAnnounced = false;
    this.setInternalState('RIDING');
  }

  private preSwap(currentDist: number): void {
    const serviceLine = this.metroState.serviceLine;
    const dir = this.metroState.direction;
    const next = M7_STATIONS[this.nextStationIndex];
    const newX = getStationTrackX(next.index, next.layout, serviceLine, dir);
    const dx = newX - this.train.root.position.x;

    // Floating-origin X rebase in a single frame so island <-> side_tunnel or Mecidiyeköy track shifts are invisible
    if (Math.abs(dx) > 1e-5) {
      this.train.detachCollision();
      this.train.root.position.x = newX;
      this.train.attachCollision();
      this.player.translateBy(dx, 0);
    }

    this.stationManager.loadStation(this.nextStationIndex, 'inTrain');

    this.trackX = newX;
    this.platformSide = getTrainPlatformSide(newX);
    this.paksSide = getStationPaksSide(next.index, next.layout, serviceLine, dir);

    const sCanonTrain = this.travelSign > 0 ? currentDist : S_TOTAL - currentDist;
    this.tunnel.setRideProgress(
      this.rideSegmentIndex,
      sCanonTrain,
      newX,
      getStationTrackXs(next.layout),
    );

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
    const stationIndex = this.metroState.currentStationIndex;
    const serviceLine = this.metroState.serviceLine;
    const dir = this.metroState.direction;

    this.trackX = getStationTrackX(stationIndex, layout, serviceLine, dir);
    this.platformSide = getTrainPlatformSide(this.trackX);
    this.paksSide = getStationPaksSide(stationIndex, layout, serviceLine, dir);
    this.travelSign = getTravelSign(dir);

    if (stationIndex === MECIDIYEKOY_STATION_INDEX) {
      if (serviceLine === 'MAIN') {
        // Side A (-X): arrives from Çağlayan (+Z -> 0), then departs back to Mahmutbey (+Z)
        this.arrivalSign = -1;
        this.arrivingDestination = 'MECİDİYEKÖY';
        this.isIncomingTerminalApproach = true;
        this.travelSign = 1;
      } else {
        // Side B (+X): arrives from Fulya/Yıldız (-Z -> 0), then departs back to Fulya & Yıldız (-Z)
        this.arrivalSign = 1;
        this.arrivingDestination = 'MECİDİYEKÖY';
        this.isIncomingTerminalApproach = true;
        this.travelSign = -1;
      }
    } else if (stationIndex === YILDIZ_STATION_INDEX) {
      // Arrives from Fulya (+Z -> 0), then departs back to Fulya & Mecidiyeköy (+Z)
      this.arrivalSign = -1;
      this.arrivingDestination = 'YILDIZ';
      this.isIncomingTerminalApproach = true;
      this.travelSign = 1;
    } else if (stationIndex === MAHMUTBEY_STATION_INDEX && this.trackX < 0) {
      // Side A (-X): arrives from Göztepe (-Z -> 0), then turns around toward Mecidiyeköy (-Z)
      this.arrivalSign = 1;
      this.arrivingDestination = 'MAHMUTBEY';
      this.isIncomingTerminalApproach = true;
      this.travelSign = -1;
    } else {
      this.arrivalSign = this.travelSign;
      this.arrivingDestination = getTrainDestination(serviceLine, dir);
      this.isIncomingTerminalApproach = false;
    }
  }

  private parkTrain(): void {
    this.train.root.position.set(this.trackX, 0, -this.arrivalSign * PARK);
    this.train.root.rotation.set(0, 0, 0);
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

      // Gentle centripetal curve banking feel proportional to κ * v²
      const kappa = this.tunnel.getCurrentCurvature();
      const rollTarget = THREE.MathUtils.clamp(
        -kappa * this.travelSign * this.speedMps * this.speedMps * 0.0065 * fwdDot,
        -0.013,
        0.013,
      );

      const blend = 1 - Math.exp(-4 * dt);
      this.smoothedPitch += (pitchTarget - this.smoothedPitch) * blend;
      this.smoothedRoll += (rollTarget - this.smoothedRoll) * blend;
      this.player.setCameraMotionOffsets(vertical, this.smoothedPitch, this.smoothedRoll);
    } else {
      const decay = Math.exp(-6 * dt);
      this.smoothedPitch *= decay;
      this.smoothedRoll *= decay;
      if (Math.abs(this.smoothedPitch) < 1e-6) this.smoothedPitch = 0;
      if (Math.abs(this.smoothedRoll) < 1e-6) this.smoothedRoll = 0;
      this.player.setCameraMotionOffsets(0, this.smoothedPitch, this.smoothedRoll);
    }
  }

  private updateDisplaysAndIndicators(): void {
    const active = this.stationManager.getActiveStation();
    const serviceLine = this.metroState.serviceLine;
    const dir = this.metroState.direction;
    const isDocked =
      this.state === 'DOCK_PAUSE' ||
      this.state === 'DOORS_OPENING' ||
      this.state === 'DWELL' ||
      this.state === 'CLOSING_WARNING' ||
      this.state === 'DOORS_CLOSING';

    // Platform LED ETA (mapped accurately to Side A / Side B on island platforms)
    if (active) {
      let ledEta: number | null = null;
      if (this.state === 'WAITING' || this.state === 'ARRIVING') {
        ledEta = this.etaSec;
      } else if (isDocked) {
        ledEta = 0;
      } else if (this.state === 'RIDING' && this.preSwapped) {
        ledEta = Math.max(0, RIDE_T - this.rideT);
      }

      const ledDir: MetroDirection =
        active.stationIndex === MECIDIYEKOY_STATION_INDEX
          ? serviceLine === 'MAIN'
            ? 'MAHMUTBEY'
            : 'YILDIZ'
          : active.stationIndex === MAHMUTBEY_STATION_INDEX
            ? this.trackX < 0
              ? 'MAHMUTBEY'
              : 'YILDIZ'
            : dir;
      active.setTrainEta(ledDir, ledEta, isDocked);
    }

    // Train interior above-door Dynamic Route Map (DRM) LCD & car-end LED displays
    const currentStation = this.metroState.getCurrentStation();
    const [minIdx, maxIdx] = getServiceBounds(serviceLine);
    const activeDestination: TrainDestination =
      this.state === 'WAITING' || this.state === 'ARRIVING'
        ? this.arrivingDestination
        : getTrainDestination(serviceLine, dir);
    // 1 Hz blink cycle (0.5s ON / 0.5s OFF) — texture only redraws on half-second flip!
    const blinkOn = Math.floor(this.realTime * 2) % 2 === 0;
    const step = dir === 'MAHMUTBEY' ? 1 : -1;
    const upcomingDockedIdx = currentStation.index + step;
    const hasUpcomingDocked = upcomingDockedIdx >= minIdx && upcomingDockedIdx <= maxIdx;

    let routeMode: 'next' | 'current';
    let routeStation: StationData;
    let routeCurIdx: number;
    let routeNextIdx: number | null;
    let routeIsTerminal: boolean;

    if (isDocked) {
      routeMode = 'current';
      routeStation = currentStation;
      routeCurIdx = currentStation.index;
      routeNextIdx = hasUpcomingDocked ? upcomingDockedIdx : null;
      routeIsTerminal = false;
    } else if (this.state === 'RIDING') {
      const nextSt = M7_STATIONS[this.nextStationIndex];
      routeMode = 'next';
      routeStation = nextSt;
      routeCurIdx = this.rideFromStationIndex;
      routeNextIdx = this.nextStationIndex;
      routeIsTerminal = nextSt.index === minIdx || nextSt.index === maxIdx;
    } else {
      routeMode = 'next';
      routeStation = currentStation;
      routeCurIdx = currentStation.index;
      routeNextIdx = currentStation.index;
      routeIsTerminal = this.isIncomingTerminalApproach;
    }

    if (
      dir !== this.lastRouteDir ||
      serviceLine !== this.lastRouteService ||
      activeDestination !== this.lastRouteDest ||
      routeMode !== this.lastRouteMode ||
      routeStation.index !== this.lastRouteStationIdx ||
      routeCurIdx !== this.lastRouteCurIdx ||
      routeNextIdx !== this.lastRouteNextIdx ||
      blinkOn !== this.lastRouteBlink ||
      routeIsTerminal !== this.lastRouteTerminal
    ) {
      this.lastRouteDir = dir;
      this.lastRouteService = serviceLine;
      this.lastRouteDest = activeDestination;
      this.lastRouteMode = routeMode;
      this.lastRouteStationIdx = routeStation.index;
      this.lastRouteCurIdx = routeCurIdx;
      this.lastRouteNextIdx = routeNextIdx;
      this.lastRouteBlink = blinkOn;
      this.lastRouteTerminal = routeIsTerminal;

      this.train.setRouteInfo({
        direction: dir,
        serviceLine,
        destination: activeDestination,
        mode: routeMode,
        station: routeStation,
        currentStationIndex: routeCurIdx,
        nextStationIndex: routeNextIdx,
        blinkOn,
        isTerminal: routeIsTerminal,
      });
    }

    // Flashing door-closing warning indicators
    const isWarning = this.state === 'CLOSING_WARNING' || this.state === 'DOORS_CLOSING';
    const level = isWarning ? (Math.floor(this.realTime * 5) % 2 === 1 ? 1 : 0.15) : 0;
    this.train.setDoorWarning(level);
    active?.setDoorIndicator(this.paksSide, level);
  }
}
