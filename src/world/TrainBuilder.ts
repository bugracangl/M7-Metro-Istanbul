import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PlayerController, WalkableSurface, WallCollider } from '../core/PlayerController';
import {
  M7_COLORS,
  MECIDIYEKOY_STATION_INDEX,
  type StationData,
} from '../data/stations';
import {
  getDestinationDisplayName,
  type MetroDirection,
  type ServiceLine,
  type TrainDestination,
} from '../state/MetroState';
import {
  CAR_BODY_LENGTH,
  CAR_CENTERS_Z,
  DOOR_CENTERS_Z,
  DOOR_OFFSETS_IN_CAR,
  GANGWAY_CENTERS_Z,
  TRAIN_BODY_END_Z,
  TRAIN_DOOR_HEIGHT,
  TRAIN_DOOR_WIDTH,
  TRAIN_FLOOR_Y,
  TRAIN_NOSE_Z,
  type TrainSide,
} from './MetroGeometry';
import type { SignageGenerator } from './SignageGenerator';

export interface TrainRouteInfo {
  direction: MetroDirection;
  serviceLine: ServiceLine;
  destination: TrainDestination;
  mode: 'next' | 'current';
  station: StationData;
  isTerminal?: boolean;
}

export interface BuiltTrain {
  root: THREE.Group;
  setTrainDoorsOpen(side: TrainSide | 'both', openRatio: number): void;
  attachCollision(): void;
  detachCollision(): void;
  isCollisionAttached(): boolean;
  setDirection(travelSign: 1 | -1, destination: TrainDestination): void;
  setRouteInfo(info: TrainRouteInfo): void;
  setDoorWarning(level: number): void;
  isPointInside(x: number, y: number, z: number): boolean;
  isPointInDoorThreshold(x: number, z: number, side: TrainSide): boolean;
  dispose(): void;
}

const WINDOW_BAYS_Z: ReadonlyArray<readonly [number, number]> = [
  [-10.2, -8.6],
  [-6.85, -3.48],
  [-1.68, 1.68],
  [3.48, 6.85],
  [8.6, 10.2],
];

const DOOR_SLIDE = 0.68;

function boxPart(
  sx: number,
  sy: number,
  sz: number,
  x: number,
  y: number,
  z: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rotX) g.rotateX(rotX);
  if (rotY) g.rotateY(rotY);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  return g;
}

function cylPart(
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  x: number,
  y: number,
  z: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, segs);
  if (rotX) g.rotateX(rotX);
  if (rotY) g.rotateY(rotY);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  return g;
}

function mergeAndDispose(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge train geometries.');
  }
  return merged;
}

export class TrainBuilder {
  constructor(
    private readonly signage: SignageGenerator,
    private readonly player: PlayerController,
  ) {}

  public build(): BuiltTrain {
    const root = new THREE.Group();
    root.name = 'm7-train-4car';

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textureDisposers: Array<() => void> = [];

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    };

    // --- Shared PBR Material Kit ---
    const bodyWhiteMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#F4F6F8',
        roughness: 0.28,
        metalness: 0.05,
        clearcoat: 0.68,
        clearcoatRoughness: 0.14,
        envMapIntensity: 1.18,
      }),
    );

    const stripeMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: M7_COLORS.TRAIN_TURQUOISE,
        roughness: 0.28,
        metalness: 0.05,
        clearcoat: 0.58,
        envMapIntensity: 1.08,
      }),
    );

    const windowGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#1E2A33',
        transparent: true,
        opacity: 0.32,
        roughness: 0.05,
        metalness: 0.05,
        clearcoat: 0.9,
        envMapIntensity: 1.38,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );

    const windshieldMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#0B1218',
        transparent: true,
        opacity: 0.28,
        roughness: 0.04,
        metalness: 0.05,
        clearcoat: 0.9,
        envMapIntensity: 1.35,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );

    const floorMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#AEB3BA',
        roughness: 0.9,
        metalness: 0.04,
      }),
    );

    const underframeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2A2E35',
        roughness: 0.78,
        metalness: 0.25,
      }),
    );

    const bogieMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1C1F24',
        roughness: 0.55,
        metalness: 0.6,
      }),
    );

    const seatMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2E86C1',
        roughness: 0.6,
        metalness: 0.05,
      }),
    );

    const interiorPanelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#E6E9ED',
        roughness: 0.55,
        metalness: 0.06,
      }),
    );

    const stainlessMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#D5DCE5',
        roughness: 0.2,
        metalness: 0.92,
        envMapIntensity: 1.32,
      }),
    );

    const ledStripMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#FFFFFF',
        emissive: '#F5FAFF',
        emissiveIntensity: 1.65,
        roughness: 0.2,
      }),
    );

    const doorIndicatorMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2B1B05',
        emissive: '#FFB020',
        emissiveIntensity: 0.05,
        roughness: 0.3,
      }),
    );

    const gangwayMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#23272D',
        roughness: 0.88,
        metalness: 0.08,
      }),
    );

    const blackMaskMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#0E1013',
        roughness: 0.22,
        metalness: 0.1,
        clearcoat: 0.85,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.28,
      }),
    );

    const consoleMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3A3F47',
        roughness: 0.6,
        metalness: 0.25,
      }),
    );

    const handrailGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#B8D4E8',
        transparent: true,
        opacity: 0.34,
        roughness: 0.06,
        envMapIntensity: 1.25,
        depthWrite: false,
      }),
    );

    // Dynamic Train LCD & Front Destination Displays
    const trainLcd = this.signage.createTrainLcdScreen();
    textureDisposers.push(trainLcd.dispose);
    const lcdMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: trainLcd.texture,
        emissiveMap: trainLcd.texture,
        emissive: '#FFFFFF',
        emissiveIntensity: 0.78,
        roughness: 0.25,
      }),
    );

    const destDisplay = this.signage.createTrainDestinationDisplay();
    textureDisposers.push(destDisplay.dispose);
    const destDisplayMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: destDisplay.texture,
        toneMapped: false,
      }),
    );

    const glowTexture = this.signage.createGlowTexture();
    textureDisposers.push(() => glowTexture.dispose());

    const dummy = new THREE.Object3D();

    const addCarInstanced = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh => {
      const inst = new THREE.InstancedMesh(geo, mat, CAR_CENTERS_Z.length);
      for (let i = 0; i < CAR_CENTERS_Z.length; i++) {
        dummy.position.set(0, 0, CAR_CENTERS_Z[i]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      root.add(inst);
      return inst;
    };

    const addNoseInstanced = (geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh => {
      const inst = new THREE.InstancedMesh(geo, mat, 2);
      // Instance 0: Nose A (+Z end)
      dummy.position.set(0, 0, TRAIN_BODY_END_Z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(0, dummy.matrix);
      // Instance 1: Nose B (-Z end, rotated 180 deg)
      dummy.position.set(0, 0, -TRAIN_BODY_END_Z);
      dummy.rotation.set(0, Math.PI, 0);
      dummy.updateMatrix();
      inst.setMatrixAt(1, dummy.matrix);
      inst.instanceMatrix.needsUpdate = true;
      root.add(inst);
      return inst;
    };

    // =========================================================================
    // 1. CAR-LOCAL MERGED PARTS (instanced x4 across CAR_CENTERS_Z)
    // =========================================================================
    // Build wall z-segments between door openings across [-10.5, +10.5]
    const solidZSegments: Array<[number, number]> = [];
    {
      let cur = -CAR_BODY_LENGTH / 2;
      for (const dOff of DOOR_OFFSETS_IN_CAR) {
        const dMin = dOff - TRAIN_DOOR_WIDTH / 2;
        if (dMin > cur + 0.01) solidZSegments.push([cur, dMin]);
        cur = dOff + TRAIN_DOOR_WIDTH / 2;
      }
      if (CAR_BODY_LENGTH / 2 > cur + 0.01) {
        solidZSegments.push([cur, CAR_BODY_LENGTH / 2]);
      }
    }

    const bodyWhiteParts: THREE.BufferGeometry[] = [];
    const stripeParts: THREE.BufferGeometry[] = [];
    const windowGlassParts: THREE.BufferGeometry[] = [];
    const seatParts: THREE.BufferGeometry[] = [];
    const interiorPanelParts: THREE.BufferGeometry[] = [];
    const stainlessParts: THREE.BufferGeometry[] = [];
    const ledStripParts: THREE.BufferGeometry[] = [];
    const doorIndParts: THREE.BufferGeometry[] = [];
    const lcdParts: THREE.BufferGeometry[] = [];

    // Roof + rounded roof-edge cylinders
    bodyWhiteParts.push(boxPart(2.94, 0.3, CAR_BODY_LENGTH, 0, 2.6, 0));
    bodyWhiteParts.push(cylPart(0.18, 0.18, CAR_BODY_LENGTH, 10, -1.29, 2.45, 0, Math.PI / 2));
    bodyWhiteParts.push(cylPart(0.18, 0.18, CAR_BODY_LENGTH, 10, 1.29, 2.45, 0, Math.PI / 2));

    // Car-end walls framing the open gangway opening (x in [-0.8, 0.8], y in [0.05, 2.05])
    for (const endSign of [-1, 1]) {
      const zEnd = endSign * (CAR_BODY_LENGTH / 2 - 0.04);
      bodyWhiteParts.push(boxPart(0.67, 2.4, 0.08, -1.135, 1.25, zEnd));
      bodyWhiteParts.push(boxPart(0.67, 2.4, 0.08, 1.135, 1.25, zEnd));
      bodyWhiteParts.push(boxPart(1.6, 0.4, 0.08, 0, 2.25, zEnd));
    }

    // Interior ceiling panel
    interiorPanelParts.push(boxPart(2.74, 0.04, CAR_BODY_LENGTH, 0, 2.32, 0));

    // Ceiling continuous LED strips
    ledStripParts.push(boxPart(0.12, 0.02, 20.6, -0.55, 2.29, 0));
    ledStripParts.push(boxPart(0.12, 0.02, 20.6, 0.55, 2.29, 0));

    // Mirrored side geometry (±X)
    for (const sx of [-1, 1]) {
      const wallX = sx * 1.42;
      const stripeX = sx * 1.476;

      // Solid wall segments (lower band y 0.05..0.95, upper band y 1.88..2.45) + turquoise stripe
      for (const [z1, z2] of solidZSegments) {
        const len = z2 - z1;
        const midZ = (z1 + z2) / 2;
        bodyWhiteParts.push(boxPart(0.1, 0.9, len, wallX, 0.5, midZ));
        bodyWhiteParts.push(boxPart(0.1, 0.57, len, wallX, 2.165, midZ));
        stripeParts.push(boxPart(0.012, 0.37, len, stripeX, 0.735, midZ));
      }

      // Window band piers (y 0.95..1.88) between solid segment edges and window bays
      for (const [z1, z2] of solidZSegments) {
        const bay = WINDOW_BAYS_Z.find(([bz1, bz2]) => bz1 >= z1 - 0.05 && bz2 <= z2 + 0.05);
        if (!bay) {
          bodyWhiteParts.push(boxPart(0.1, 0.93, z2 - z1, wallX, 1.415, (z1 + z2) / 2));
        } else {
          const leftPier = bay[0] - z1;
          if (leftPier > 0.02) {
            bodyWhiteParts.push(boxPart(0.1, 0.93, leftPier, wallX, 1.415, z1 + leftPier / 2));
          }
          const rightPier = z2 - bay[1];
          if (rightPier > 0.02) {
            bodyWhiteParts.push(boxPart(0.1, 0.93, rightPier, wallX, 1.415, bay[1] + rightPier / 2));
          }
        }
      }

      // Door headers (y 2.0..2.45), door-top warning indicators, above-door LCDs, vertical grab poles
      for (const dOff of DOOR_OFFSETS_IN_CAR) {
        bodyWhiteParts.push(boxPart(0.1, 0.45, TRAIN_DOOR_WIDTH, wallX, 2.225, dOff));
        doorIndParts.push(boxPart(0.03, 0.04, 0.4, sx * 1.33, 2.06, dOff));
        doorIndParts.push(boxPart(0.03, 0.04, 0.4, sx * 1.49, 2.08, dOff));

        // Inward-facing above-door LCD route strip (1.0 x 0.16)
        const lcdPlane = new THREE.PlaneGeometry(1.0, 0.16);
        lcdPlane.rotateY(sx > 0 ? -Math.PI / 2 : Math.PI / 2);
        lcdPlane.translate(sx * 1.34, 2.17, dOff);
        lcdParts.push(lcdPlane);

        // Vertical stainless grab poles flanking doors
        for (const pOff of [-0.85, 0.85]) {
          stainlessParts.push(cylPart(0.02, 0.02, 2.25, 8, sx * 0.98, 1.175, dOff + pOff));
        }
      }

      // Window glass panes & longitudinal metro benches
      for (const [bz1, bz2] of WINDOW_BAYS_Z) {
        const bayLen = bz2 - bz1;
        const bayMid = (bz1 + bz2) / 2;
        windowGlassParts.push(boxPart(0.02, 0.91, Math.max(0.2, bayLen - 0.04), wallX, 1.415, bayMid));

        const benchLen = Math.max(0.4, bayLen - 0.15);
        seatParts.push(boxPart(0.45, 0.1, benchLen, sx * 1.145, 0.43, bayMid));
        seatParts.push(boxPart(0.07, 0.47, benchLen, sx * 1.335, 0.715, bayMid));
        interiorPanelParts.push(boxPart(0.42, 0.33, benchLen, sx * 1.15, 0.215, bayMid));
      }

      // Horizontal overhead grab bar + hand straps every 0.5m
      stainlessParts.push(cylPart(0.018, 0.018, CAR_BODY_LENGTH - 0.4, 8, sx * 0.78, 1.92, 0, Math.PI / 2));
      for (let hz = -9.5; hz <= 9.5; hz += 0.5) {
        stainlessParts.push(boxPart(0.01, 0.22, 0.025, sx * 0.78, 1.81, hz));
        const torus = new THREE.TorusGeometry(0.055, 0.008, 6, 12);
        torus.rotateY(Math.PI / 2);
        torus.translate(sx * 0.78, 1.66, hz);
        stainlessParts.push(torus);
      }
    }

    // Bogies (2 frames + 8 wheels per car)
    const bogieParts: THREE.BufferGeometry[] = [];
    for (const bz of [-7.5, 7.5]) {
      bogieParts.push(boxPart(2.3, 0.35, 2.8, 0, -0.55, bz));
      for (const wx of [-0.7175, 0.7175]) {
        for (const wz of [-1.05, 1.05]) {
          bogieParts.push(cylPart(0.42, 0.42, 0.12, 12, wx, -0.47, bz + wz, 0, 0, Math.PI / 2));
        }
      }
    }

    addCarInstanced(trackGeo(mergeAndDispose(bodyWhiteParts)), bodyWhiteMat);
    addCarInstanced(trackGeo(mergeAndDispose(stripeParts)), stripeMat);
    addCarInstanced(trackGeo(mergeAndDispose(windowGlassParts)), windowGlassMat);
    addCarInstanced(trackGeo(new THREE.BoxGeometry(2.74, 0.2, CAR_BODY_LENGTH)).translate(0, -0.05, 0), floorMat);
    addCarInstanced(trackGeo(new THREE.BoxGeometry(2.8, 0.6, 20.6)).translate(0, -0.45, 0), underframeMat);
    addCarInstanced(trackGeo(mergeAndDispose(bogieParts)), bogieMat);
    addCarInstanced(trackGeo(mergeAndDispose(seatParts)), seatMat);
    addCarInstanced(trackGeo(mergeAndDispose(interiorPanelParts)), interiorPanelMat);
    addCarInstanced(trackGeo(mergeAndDispose(stainlessParts)), stainlessMat);
    addCarInstanced(trackGeo(mergeAndDispose(ledStripParts)), ledStripMat);
    addCarInstanced(trackGeo(mergeAndDispose(doorIndParts)), doorIndicatorMat);
    addCarInstanced(trackGeo(mergeAndDispose(lcdParts)), lcdMat);

    // =========================================================================
    // 2. OPEN GANGWAY BELLOWS (instanced x3 at GANGWAY_CENTERS_Z)
    // =========================================================================
    const gangwayParts: THREE.BufferGeometry[] = [];
    for (let r = 0; r < 5; r++) {
      const rz = -0.4 + r * 0.2;
      gangwayParts.push(boxPart(0.35, 2.1, 0.12, -1.025, 1.1, rz));
      gangwayParts.push(boxPart(0.35, 2.1, 0.12, 1.025, 1.1, rz));
      gangwayParts.push(boxPart(2.4, 0.22, 0.12, 0, 2.22, rz));
    }
    gangwayParts.push(boxPart(1.6, 0.04, 1.0, 0, 0.03, 0));

    const gangwayInst = new THREE.InstancedMesh(
      trackGeo(mergeAndDispose(gangwayParts)),
      gangwayMat,
      GANGWAY_CENTERS_Z.length,
    );
    for (let i = 0; i < GANGWAY_CENTERS_Z.length; i++) {
      dummy.position.set(0, 0, GANGWAY_CENTERS_Z[i]);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      gangwayInst.setMatrixAt(i, dummy.matrix);
    }
    gangwayInst.instanceMatrix.needsUpdate = true;
    root.add(gangwayInst);

    // =========================================================================
    // 3. DRIVERLESS NOSES (instanced x2 at ±TRAIN_BODY_END_Z)
    // =========================================================================
    const noseWhiteParts: THREE.BufferGeometry[] = [
      boxPart(2.94, 0.35, 1.35, 0, 2.6, 0.675),
      boxPart(0.1, 3.15, 1.3, -1.42, 0.875, 0.65),
      boxPart(0.1, 3.15, 1.3, 1.42, 0.875, 0.65),
      cylPart(0.15, 0.15, 3.15, 10, -1.32, 0.875, 1.35),
      cylPart(0.15, 0.15, 3.15, 10, 1.32, 0.875, 1.35),
    ];

    const noseBlackParts: THREE.BufferGeometry[] = [
      // Lower front mask
      boxPart(2.74, 1.65, 0.24, 0, 0.125, 1.38),
      // Windshield side pillars (leaving 2.5m x 1.3m panoramic opening)
      boxPart(0.22, 1.35, 0.2, -1.36, 1.6, 1.38),
      boxPart(0.22, 1.35, 0.2, 1.36, 1.6, 1.38),
      // Upper black frame around destination display
      boxPart(2.74, 0.34, 0.18, 0, 2.38, 1.36),
      // Front mechanical coupler
      boxPart(0.35, 0.3, 0.45, 0, -0.45, 1.65),
      boxPart(0.5, 0.35, 0.12, 0, -0.45, 1.88),
    ];

    const noseStripeParts: THREE.BufferGeometry[] = [
      boxPart(0.015, 0.37, 1.32, -1.476, 0.735, 0.66),
      boxPart(0.015, 0.37, 1.32, 1.476, 0.735, 0.66),
      // Turquoise corner wraps & plates behind angled headlights
      boxPart(0.85, 0.35, 0.04, -0.95, 0.78, 1.505),
      boxPart(0.85, 0.35, 0.04, 0.95, 0.78, 1.505),
    ];

    const noseConsoleParts: THREE.BufferGeometry[] = [
      boxPart(2.6, 0.95, 0.55, 0, 0.525, 0.695),
    ];

    const noseFloorCeilingParts: THREE.BufferGeometry[] = [
      boxPart(2.74, 0.2, 1.45, 0, -0.05, 0.725),
      boxPart(2.74, 0.04, 1.45, 0, 2.32, 0.725),
    ];

    const noseRailParts: THREE.BufferGeometry[] = [
      cylPart(0.022, 0.022, 2.52, 8, 0, 1.35, 0.42, 0, 0, Math.PI / 2),
      cylPart(0.018, 0.018, 0.36, 8, -1.2, 1.18, 0.42),
      cylPart(0.018, 0.018, 0.36, 8, 1.2, 1.18, 0.42),
    ];

    addNoseInstanced(trackGeo(mergeAndDispose(noseWhiteParts)), bodyWhiteMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseBlackParts)), blackMaskMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseStripeParts)), stripeMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseConsoleParts)), consoleMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseFloorCeilingParts)), floorMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseRailParts)), stainlessMat);

    // Panoramic front windshield (clearly see-through from inside!)
    addNoseInstanced(
      trackGeo(boxPart(2.5, 1.3, 0.03, 0, 1.6, 1.42, -0.12)),
      windshieldMat,
    );

    // Interior glass handrail behind emergency console
    addNoseInstanced(
      trackGeo(boxPart(2.5, 0.32, 0.02, 0, 1.18, 0.42)),
      handrailGlassMat,
    );

    // Oval top front destination display + black ellipse backing
    const ovalBackingGeo = trackGeo(new THREE.CircleGeometry(0.56, 32));
    ovalBackingGeo.scale(1.06, 0.28, 1);
    ovalBackingGeo.translate(0, 2.47, 1.455);
    addNoseInstanced(ovalBackingGeo, blackMaskMat);

    const ovalDispGeo = trackGeo(new THREE.CircleGeometry(0.5, 32));
    ovalDispGeo.scale(1.0, 0.24, 1);
    ovalDispGeo.translate(0, 2.47, 1.465);
    addNoseInstanced(ovalDispGeo, destDisplayMat);

    // Angular LED headlight eyebrows (per-instance color via setColorAt)
    const headlightGeo = trackGeo(
      mergeAndDispose([
        boxPart(0.62, 0.07, 0.04, -0.92, 0.82, 1.52, 0, 0, 0.18),
        boxPart(0.62, 0.07, 0.04, 0.92, 0.82, 1.52, 0, 0, -0.18),
        boxPart(0.5, 0.12, 0.04, -0.92, 0.71, 1.52),
        boxPart(0.5, 0.12, 0.04, 0.92, 0.71, 1.52),
      ]),
    );
    const headlightMat = trackMat(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const headlightInst = addNoseInstanced(headlightGeo, headlightMat);
    const frontColor = new THREE.Color(1.75, 1.95, 2.15);
    const rearColor = new THREE.Color(1.85, 0.22, 0.22);
    headlightInst.setColorAt(0, frontColor);
    headlightInst.setColorAt(1, rearColor);
    if (headlightInst.instanceColor) headlightInst.instanceColor.needsUpdate = true;

    // Headlight glow sprites (4 total: 2 on +Z nose, 2 on -Z nose)
    const spriteMats: THREE.SpriteMaterial[] = [];
    const noseASprites: THREE.Sprite[] = [];
    const noseBSprites: THREE.Sprite[] = [];

    for (const endSign of [1, -1]) {
      for (const hx of [-0.92, 0.92]) {
        const sm = trackMat(
          new THREE.SpriteMaterial({
            map: glowTexture,
            color: endSign > 0 ? '#DDF6FF' : '#FF3030',
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
            toneMapped: false,
          }),
        );
        spriteMats.push(sm);
        const sprite = new THREE.Sprite(sm);
        sprite.position.set(hx, 0.76, endSign * (TRAIN_BODY_END_Z + 1.6));
        sprite.scale.setScalar(endSign > 0 ? 1.4 : 0.6);
        root.add(sprite);
        if (endSign > 0) noseASprites.push(sprite);
        else noseBSprites.push(sprite);
      }
    }

    // =========================================================================
    // 4. ROOF PANTOGRAPHS (cars 1 and 2, reaching y = 3.76 to meet catenary 3.78)
    // =========================================================================
    const pantoParts: THREE.BufferGeometry[] = [
      boxPart(1.1, 0.12, 1.3, 0, 2.81, 0),
      // Lower & upper diamond arms
      boxPart(0.06, 0.62, 0.06, 0, 3.12, -0.22, 0.55),
      boxPart(0.06, 0.62, 0.06, 0, 3.12, 0.22, -0.55),
      boxPart(0.06, 0.62, 0.06, 0, 3.48, -0.22, -0.55),
      boxPart(0.06, 0.62, 0.06, 0, 3.48, 0.22, 0.55),
      // Contact pan-head bar at y = 3.76
      boxPart(1.6, 0.04, 0.08, 0, 3.76, 0),
    ];
    const pantoInst = new THREE.InstancedMesh(trackGeo(mergeAndDispose(pantoParts)), darkSteelLike(bogieMat), 2);
    for (let i = 0; i < 2; i++) {
      dummy.position.set(0, 0, CAR_CENTERS_Z[i + 1]);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pantoInst.setMatrixAt(i, dummy.matrix);
    }
    pantoInst.instanceMatrix.needsUpdate = true;
    root.add(pantoInst);

    // =========================================================================
    // 5. CABIN INTERIOR POINT LIGHTS (3 lights, persistent children, never toggled)
    // =========================================================================
    for (const lz of [-30, 0, 30]) {
      const cabinLight = new THREE.PointLight('#F3F8FF', 5, 18, 1.5);
      cabinLight.position.set(0, 2.05, lz);
      root.add(cabinLight);
    }

    // =========================================================================
    // 6. SLIDING TRAIN DOORS (16 double-doors per side => 32 leaves per side)
    // =========================================================================
    const leafFrameGeo = trackGeo(new THREE.BoxGeometry(0.04, 1.93, 0.7));
    const leafGlassGeo = trackGeo(new THREE.BoxGeometry(0.045, 1.0, 0.44));
    const leafStripeGeo = trackGeo(new THREE.BoxGeometry(0.046, 0.37, 0.7));

    interface SideDoorsRuntime {
      side: TrainSide;
      xSign: -1 | 1;
      frames: THREE.InstancedMesh;
      glasses: THREE.InstancedMesh;
      stripes: THREE.InstancedMesh;
      openRatio: number;
      doorColliders: WallCollider[];
      collidersRemoved: boolean;
    }

    const createSideDoors = (side: TrainSide, xSign: -1 | 1): SideDoorsRuntime => {
      const frames = new THREE.InstancedMesh(leafFrameGeo, bodyWhiteMat, DOOR_CENTERS_Z.length * 2);
      const glasses = new THREE.InstancedMesh(leafGlassGeo, windowGlassMat, DOOR_CENTERS_Z.length * 2);
      const stripes = new THREE.InstancedMesh(leafStripeGeo, stripeMat, DOOR_CENTERS_Z.length * 2);
      root.add(frames, glasses, stripes);

      return {
        side,
        xSign,
        frames,
        glasses,
        stripes,
        openRatio: 0,
        doorColliders: [],
        collidersRemoved: false,
      };
    };

    const leftDoors = createSideDoors('left', -1);
    const rightDoors = createSideDoors('right', 1);

    const updateDoorVisuals = (sd: SideDoorsRuntime, ratio: number): void => {
      sd.openRatio = Math.max(0, Math.min(1, ratio));
      const slide = sd.openRatio * DOOR_SLIDE;
      const x = sd.xSign * 1.5;

      let idx = 0;
      for (let i = 0; i < DOOR_CENTERS_Z.length; i++) {
        const dz = DOOR_CENTERS_Z[i];
        const leafZs = [dz - 0.35 - slide, dz + 0.35 + slide];
        for (const lz of leafZs) {
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);

          dummy.position.set(x, 1.015, lz);
          dummy.updateMatrix();
          sd.frames.setMatrixAt(idx, dummy.matrix);

          dummy.position.set(x, 1.265, lz);
          dummy.updateMatrix();
          sd.glasses.setMatrixAt(idx, dummy.matrix);

          dummy.position.set(x, 0.735, lz);
          dummy.updateMatrix();
          sd.stripes.setMatrixAt(idx, dummy.matrix);

          idx++;
        }
      }
      sd.frames.instanceMatrix.needsUpdate = true;
      sd.glasses.instanceMatrix.needsUpdate = true;
      sd.stripes.instanceMatrix.needsUpdate = true;
    };

    updateDoorVisuals(leftDoors, 0);
    updateDoorVisuals(rightDoors, 0);

    // =========================================================================
    // 7. COLLISION SYSTEM (train-local templates offset by root.position.x/z)
    // =========================================================================
    let collisionAttached = false;

    // Precompute local static wall collider templates (side walls, benches, gangways, consoles)
    const staticWallTemplates: WallCollider[] = [];
    const surfaceTemplates: WalkableSurface[] = [
      // Main cabin floor
      {
        minX: -1.37,
        maxX: 1.37,
        minZ: -44.9,
        maxZ: 44.9,
        minHeight: TRAIN_FLOOR_Y,
        maxHeight: TRAIN_FLOOR_Y,
        rampAxis: 'none',
      },
    ];

    // Door threshold walkable strips on both sides
    for (const dz of DOOR_CENTERS_Z) {
      surfaceTemplates.push(
        {
          minX: 1.3,
          maxX: 1.95,
          minZ: dz - 0.7,
          maxZ: dz + 0.7,
          minHeight: TRAIN_FLOOR_Y,
          maxHeight: TRAIN_FLOOR_Y,
          rampAxis: 'none',
        },
        {
          minX: -1.95,
          maxX: -1.3,
          minZ: dz - 0.7,
          maxZ: dz + 0.7,
          minHeight: TRAIN_FLOOR_Y,
          maxHeight: TRAIN_FLOOR_Y,
          rampAxis: 'none',
        },
      );
    }

    // Full-length side walls excluding the 16 door openings
    const sideWallZSegs: Array<[number, number]> = [];
    {
      let cur = -TRAIN_NOSE_Z;
      for (const dz of DOOR_CENTERS_Z) {
        const dMin = dz - TRAIN_DOOR_WIDTH / 2;
        if (dMin > cur + 0.01) sideWallZSegs.push([cur, dMin]);
        cur = dz + TRAIN_DOOR_WIDTH / 2;
      }
      if (TRAIN_NOSE_Z > cur + 0.01) sideWallZSegs.push([cur, TRAIN_NOSE_Z]);
    }

    for (const [z1, z2] of sideWallZSegs) {
      staticWallTemplates.push(
        { minX: -1.53, maxX: -1.37, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: z1, maxZ: z2 },
        { minX: 1.37, maxX: 1.53, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: z1, maxZ: z2 },
      );
    }

    // Longitudinal benches per car
    for (const cz of CAR_CENTERS_Z) {
      for (const [bz1, bz2] of WINDOW_BAYS_Z) {
        const z1 = cz + bz1 + 0.075;
        const z2 = cz + bz2 - 0.075;
        staticWallTemplates.push(
          { minX: -1.37, maxX: -0.92, minY: TRAIN_FLOOR_Y, maxY: 0.48, minZ: z1, maxZ: z2 },
          { minX: 0.92, maxX: 1.37, minY: TRAIN_FLOOR_Y, maxY: 0.48, minZ: z1, maxZ: z2 },
        );
      }
    }

    // Gangway narrowing walls
    for (const gz of GANGWAY_CENTERS_Z) {
      staticWallTemplates.push(
        { minX: -1.53, maxX: -0.8, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: gz - 0.6, maxZ: gz + 0.6 },
        { minX: 0.8, maxX: 1.53, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: gz - 0.6, maxZ: gz + 0.6 },
      );
    }

    // End emergency consoles (front & rear)
    staticWallTemplates.push(
      { minX: -1.45, maxX: 1.45, minY: TRAIN_FLOOR_Y, maxY: 1.35, minZ: 43.85, maxZ: 45.2 },
      { minX: -1.45, maxX: 1.45, minY: TRAIN_FLOOR_Y, maxY: 1.35, minZ: -45.2, maxZ: -43.85 },
    );

    const syncDoorColliders = (sd: SideDoorsRuntime): void => {
      if (!collisionAttached) return;
      const shouldOpen = sd.openRatio >= 0.75;
      if (shouldOpen && !sd.collidersRemoved) {
        for (const c of sd.doorColliders) {
          this.player.removeWallCollider(c);
        }
        sd.collidersRemoved = true;
      } else if (!shouldOpen && sd.collidersRemoved) {
        for (const c of sd.doorColliders) {
          this.player.addWallCollider(c, 'train');
        }
        sd.collidersRemoved = false;
      }
    };

    const attachCollision = (): void => {
      this.player.clearCollidersAndSurfaces('train');
      const ox = root.position.x;
      const oz = root.position.z;

      for (const s of surfaceTemplates) {
        this.player.addWalkableSurface(
          {
            minX: s.minX + ox,
            maxX: s.maxX + ox,
            minZ: s.minZ + oz,
            maxZ: s.maxZ + oz,
            minHeight: s.minHeight,
            maxHeight: s.maxHeight,
            rampAxis: s.rampAxis,
          },
          'train',
        );
      }

      for (const w of staticWallTemplates) {
        this.player.addWallCollider(
          {
            minX: w.minX + ox,
            maxX: w.maxX + ox,
            minY: w.minY,
            maxY: w.maxY,
            minZ: w.minZ + oz,
            maxZ: w.maxZ + oz,
          },
          'train',
        );
      }

      for (const sd of [leftDoors, rightDoors]) {
        sd.doorColliders = [];
        const minX = sd.xSign > 0 ? 1.37 + ox : -1.53 + ox;
        const maxX = sd.xSign > 0 ? 1.53 + ox : -1.37 + ox;
        const openNow = sd.openRatio >= 0.75;
        for (const dz of DOOR_CENTERS_Z) {
          const dc: WallCollider = {
            minX,
            maxX,
            minY: TRAIN_FLOOR_Y,
            maxY: TRAIN_FLOOR_Y + TRAIN_DOOR_HEIGHT,
            minZ: dz - 0.72 + oz,
            maxZ: dz + 0.72 + oz,
          };
          sd.doorColliders.push(dc);
          if (!openNow) {
            this.player.addWallCollider(dc, 'train');
          }
        }
        sd.collidersRemoved = openNow;
      }

      collisionAttached = true;
    };

    const detachCollision = (): void => {
      if (!collisionAttached) return;
      this.player.clearCollidersAndSurfaces('train');
      leftDoors.doorColliders = [];
      rightDoors.doorColliders = [];
      leftDoors.collidersRemoved = false;
      rightDoors.collidersRemoved = false;
      collisionAttached = false;
    };

    const setTrainDoorsOpen = (side: TrainSide | 'both', openRatio: number): void => {
      if (side === 'left' || side === 'both') {
        updateDoorVisuals(leftDoors, openRatio);
        syncDoorColliders(leftDoors);
      }
      if (side === 'right' || side === 'both') {
        updateDoorVisuals(rightDoors, openRatio);
        syncDoorColliders(rightDoors);
      }
    };

    const setDirection = (travelSign: 1 | -1, destination: TrainDestination): void => {
      destDisplay.setText(destination);
      const frontIsA = travelSign > 0;
      headlightInst.setColorAt(0, frontIsA ? frontColor : rearColor);
      headlightInst.setColorAt(1, frontIsA ? rearColor : frontColor);
      if (headlightInst.instanceColor) headlightInst.instanceColor.needsUpdate = true;

      for (const s of noseASprites) {
        s.material.color.set(frontIsA ? '#DDF6FF' : '#FF3030');
        s.scale.setScalar(frontIsA ? 1.4 : 0.6);
      }
      for (const s of noseBSprites) {
        s.material.color.set(frontIsA ? '#FF3030' : '#DDF6FF');
        s.scale.setScalar(frontIsA ? 0.6 : 1.4);
      }
    };

    const setRouteInfo = (info: TrainRouteInfo): void => {
      const modeLabel =
        info.mode === 'next'
          ? info.isTerminal
            ? 'Gelecek İstasyon · Son İstasyon'
            : 'Gelecek İstasyon'
          : info.isTerminal
            ? 'Son İstasyon'
            : 'İstasyon';

      let transferText = info.station.transferTextTr
        ? `Aktarma: ${info.station.transferTextTr}`
        : '';

      if (info.station.index === MECIDIYEKOY_STATION_INDEX) {
        const crossPlatformHint =
          info.serviceLine === 'MAIN'
            ? 'Karşı Peron: Fulya - Yıldız Mekik'
            : 'Karşı Peron: Mahmutbey Ana Hat';
        transferText = `${crossPlatformHint} · M2, Metrobüs`;
      }

      trainLcd.update({
        direction: info.direction,
        serviceLine: info.serviceLine,
        destinationName: getDestinationDisplayName(info.destination),
        modeLabel,
        stationName: info.station.name,
        transferText,
        currentIndex: info.station.index,
      });
    };

    const setDoorWarning = (level: number): void => {
      doorIndicatorMat.emissiveIntensity = 0.05 + Math.max(0, Math.min(1, level)) * 2.4;
    };

    const isPointInside = (x: number, y: number, z: number): boolean => {
      const lx = x - root.position.x;
      const lz = z - root.position.z;
      return Math.abs(lx) < 1.4 && Math.abs(lz) < TRAIN_NOSE_Z && y > -0.5 && y < 1.5;
    };

    const isPointInDoorThreshold = (x: number, z: number, side: TrainSide): boolean => {
      const s = side === 'right' ? 1 : -1;
      const lxs = (x - root.position.x) * s;
      if (lxs < 1.08 || lxs > 2.2) return false;
      const lz = z - root.position.z;
      for (let i = 0; i < DOOR_CENTERS_Z.length; i++) {
        if (Math.abs(lz - DOOR_CENTERS_Z[i]) < 1.0) return true;
      }
      return false;
    };

    const dispose = (): void => {
      detachCollision();
      for (const d of textureDisposers) d();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    };

    return {
      root,
      setTrainDoorsOpen,
      attachCollision,
      detachCollision,
      isCollisionAttached: () => collisionAttached,
      setDirection,
      setRouteInfo,
      setDoorWarning,
      isPointInside,
      isPointInDoorThreshold,
      dispose,
    };
  }
}

function darkSteelLike(mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  return mat;
}
