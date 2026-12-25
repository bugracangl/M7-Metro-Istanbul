import * as THREE from 'three';
import type { InteractionSystem } from '../core/InteractionSystem';
import type { PlayerController, WallCollider } from '../core/PlayerController';
import { M7_COLORS, type StationData } from '../data/stations';
import type { MetroDirection } from '../state/MetroState';
import {
  DOOR_CENTERS_Z,
  STATION_PORTAL_Z,
  TRACK_OFFSET_FROM_PAKS,
  type PaksSide,
} from './MetroGeometry';
import type { LiveLedOverride, LiveLedScreenHandle, SignageGenerator } from './SignageGenerator';

export type { PaksSide } from './MetroGeometry';

interface TurnstileGateState {
  aisleX: number;
  gateZ: number;
  collider: WallCollider;
  colliderActive: boolean;
  openTimer: number;
  openProgress: number;
  leftFlap: THREE.Mesh;
  rightFlap: THREE.Mesh;
  statusMat: THREE.MeshStandardMaterial;
  readerGlowMat: THREE.MeshStandardMaterial;
}

interface PaksWallRuntime {
  side: PaksSide;
  wallX: number;
  inwardSign: number; // +1 if platform is at +X relative to wall (-X wall), -1 if platform is at -X (+X wall)
  doorCentersZ: number[];
  leftLeafGlass: THREE.InstancedMesh;
  rightLeafGlass: THREE.InstancedMesh;
  leftLeafFrame: THREE.InstancedMesh;
  rightLeafFrame: THREE.InstancedMesh;
  doorColliders: WallCollider[];
  doorsColliderRemoved: boolean;
  openRatio: number;
  indicatorMat: THREE.MeshStandardMaterial;
}

export interface BuiltStation {
  root: THREE.Group;
  stationIndex: number;
  layout: StationData['layout'];
  platformSafeXRange: [number, number];
  setDoorsOpen: (side: PaksSide | 'both', openRatio: number) => void;
  setTrainEta: (direction: MetroDirection, etaSec: number | null, docked: boolean) => void;
  setDoorIndicator: (side: PaksSide | 'both', level: number) => void;
  update: (
    deltaTime: number,
    scaledDeltaTime: number,
    playerFoot: { x: number; y: number; z: number },
    simSeconds: number,
  ) => void;
  dispose: () => void;
}

const PLATFORM_LENGTH = 92;
const PLATFORM_HALF_LEN = PLATFORM_LENGTH / 2; // 46m
const CONCOURSE_Y = 5.0;
const CONCOURSE_CEILING_Y = 8.4;
const TURNSTILE_Z = -15.0;
const STAIR_TOP_Z = -8.0;
const STAIR_BOTTOM_Z = 2.0;
const CUTOUT_END_Z = 4.2;

const DOOR_OPENING_WIDTH = 1.9;
const DOOR_LEAF_WIDTH = 0.96;
const DOOR_HEIGHT = 2.18;
const DOOR_SLIDE_DISTANCE = 0.92;
const PAKS_TOTAL_HEIGHT = 3.35;

export class StationBuilder {
  private readonly sharedGranite: { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture };
  private readonly sharedTactileTex: THREE.CanvasTexture;
  private readonly sharedTunnelTex: THREE.CanvasTexture;
  private readonly sharedBoardingTex: THREE.CanvasTexture;
  private readonly sharedReaderTex: THREE.CanvasTexture;

  constructor(private readonly signage: SignageGenerator) {
    this.sharedGranite = this.signage.createGraniteTileTextures();
    this.sharedTactileTex = this.signage.createTactileYellowTexture();
    this.sharedTunnelTex = this.signage.createTunnelCladdingTexture();
    this.sharedBoardingTex = this.signage.createBoardingDecalTexture();
    this.sharedReaderTex = this.signage.createIstanbulkartReaderTexture();
  }

  public buildStation(
    station: StationData,
    activeDirection: MetroDirection,
    player: PlayerController,
    interaction: InteractionSystem,
    onTurnstileScan?: () => void,
  ): BuiltStation {
    const root = new THREE.Group();
    root.name = `station-${station.id}`;

    const geometriesToDispose: THREE.BufferGeometry[] = [];
    const materialsToDispose: THREE.Material[] = [];
    const textureDisposers: Array<() => void> = [];
    const ledScreens: Array<{ handle: LiveLedScreenHandle; dir: MetroDirection }> = [];
    const etaOverrides: Record<MetroDirection, LiveLedOverride | null> = {
      MAHMUTBEY: null,
      YILDIZ: null,
    };
    const turnstiles: TurnstileGateState[] = [];
    const paksWalls: PaksWallRuntime[] = [];

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometriesToDispose.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materialsToDispose.push(m);
      return m;
    };

    // --- Shared PBR Material Kit (per station build, cleanly disposed on switch) ---
    const concourseGraniteMap = this.sharedGranite.map.clone();
    concourseGraniteMap.needsUpdate = true;
    concourseGraniteMap.repeat.set(12, 24);
    const concourseGraniteRough = this.sharedGranite.roughnessMap.clone();
    concourseGraniteRough.needsUpdate = true;
    concourseGraniteRough.repeat.set(12, 24);
    textureDisposers.push(() => {
      concourseGraniteMap.dispose();
      concourseGraniteRough.dispose();
    });

    const platformGraniteMap = this.sharedGranite.map.clone();
    platformGraniteMap.needsUpdate = true;
    platformGraniteMap.repeat.set(9, 76);
    const platformGraniteRough = this.sharedGranite.roughnessMap.clone();
    platformGraniteRough.needsUpdate = true;
    platformGraniteRough.repeat.set(9, 76);
    textureDisposers.push(() => {
      platformGraniteMap.dispose();
      platformGraniteRough.dispose();
    });

    const concourseFloorMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: concourseGraniteMap,
        roughnessMap: concourseGraniteRough,
        color: '#D5DAE2',
        roughness: 0.72,
        metalness: 0.05,
        envMapIntensity: 1.1,
      }),
    );

    const platformFloorMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: platformGraniteMap,
        roughnessMap: platformGraniteRough,
        color: '#9BA2AD',
        roughness: 0.76,
        metalness: 0.06,
        envMapIntensity: 0.95,
      }),
    );

    const blackGraniteMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#171B22',
        roughness: 0.14,
        metalness: 0.05,
        clearcoat: 0.85,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.35,
      }),
    );

    const wallPanelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#D4D9E0',
        roughness: 0.55,
        metalness: 0.08,
        envMapIntensity: 0.8,
      }),
    );

    const darkCeilingMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#181C23',
        roughness: 0.88,
        metalness: 0.15,
        envMapIntensity: 0.4,
      }),
    );

    const gridMetalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#252B36',
        roughness: 0.55,
        metalness: 0.65,
        envMapIntensity: 0.9,
      }),
    );

    const aluminumMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#C8D0DA',
        roughness: 0.28,
        metalness: 0.84,
        envMapIntensity: 1.15,
      }),
    );

    const stainlessMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#D5DCE5',
        roughness: 0.22,
        metalness: 0.9,
        envMapIntensity: 1.25,
      }),
    );

    const darkSteelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#262C34',
        roughness: 0.42,
        metalness: 0.72,
        envMapIntensity: 0.95,
      }),
    );

    const rubberMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#101216',
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.3,
      }),
    );

    const pinkAccentMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: M7_COLORS.LINE_PINK,
        roughness: 0.42,
        metalness: 0.08,
      }),
    );

    const accentPanelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: station.accentColor,
        roughness: 0.46,
        metalness: 0.15,
      }),
    );

    const redAcousticMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: M7_COLORS.WARNING_RED,
        roughness: 0.55,
        metalness: 0.1,
      }),
    );

    const ledEmissiveMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#FFFFFF',
        emissive: '#F5F9FF',
        emissiveIntensity: 1.65,
        roughness: 0.2,
        metalness: 0.0,
      }),
    );

    const paksGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#BFD6E6',
        metalness: 0.05,
        roughness: 0.08,
        transparent: true,
        opacity: 0.24,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        envMapIntensity: 1.35,
        depthWrite: false,
      }),
    );

    const barrierGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#B8D4E8',
        metalness: 0.04,
        roughness: 0.08,
        transparent: true,
        opacity: 0.3,
        clearcoat: 0.9,
        envMapIntensity: 1.25,
        depthWrite: false,
      }),
    );

    const flapGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#E54858',
        emissive: '#4D0C14',
        emissiveIntensity: 0.25,
        metalness: 0.05,
        roughness: 0.12,
        transparent: true,
        opacity: 0.62,
        clearcoat: 0.8,
        depthWrite: false,
      }),
    );

    const tactileLongTex = this.sharedTactileTex.clone();
    tactileLongTex.needsUpdate = true;
    tactileLongTex.repeat.set(1, 145);
    textureDisposers.push(() => tactileLongTex.dispose());

    const tactileLongMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: tactileLongTex,
        color: '#FFFFFF',
        roughness: 0.62,
        metalness: 0.04,
      }),
    );

    const tactileShortMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: M7_COLORS.TACTILE_YELLOW,
        roughness: 0.62,
        metalness: 0.04,
      }),
    );

    const concreteDarkMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2B3038',
        roughness: 0.9,
        metalness: 0.05,
      }),
    );

    const sleeperMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#52575F',
        roughness: 0.92,
        metalness: 0.04,
      }),
    );

    const railSteelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#8E96A2',
        roughness: 0.32,
        metalness: 0.88,
        envMapIntensity: 1.15,
      }),
    );

    const stairStepMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#6E7580',
        roughness: 0.62,
        metalness: 0.08,
      }),
    );

    const boardingDecalMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: this.sharedBoardingTex,
        transparent: true,
        roughness: 0.45,
        metalness: 0.05,
        depthWrite: false,
      }),
    );

    // --- Dynamic Signage Textures ---
    const stationSign = this.signage.createStationNameTexture(station);
    textureDisposers.push(stationSign.dispose);
    const stationSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: stationSign.texture,
        roughness: 0.32,
        metalness: 0.08,
      }),
    );

    const peronlarSign = this.signage.createWayfindingTexture({
      title: 'Peronlar',
      subtitle: 'Yıldız - Mahmutbey',
      arrow: 'down',
      variant: 'metro',
    });
    textureDisposers.push(peronlarSign.dispose);
    const peronlarSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: peronlarSign.texture,
        roughness: 0.35,
        metalness: 0.08,
      }),
    );

    const mahmutbeyDirSign = this.signage.createWayfindingTexture({
      title: 'Mahmutbey Yönü',
      subtitle: station.transferTextTr || 'Peron 1',
      arrow: 'left',
      variant: 'metro',
    });
    textureDisposers.push(mahmutbeyDirSign.dispose);
    const mahmutbeyDirSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: mahmutbeyDirSign.texture,
        roughness: 0.35,
        metalness: 0.08,
      }),
    );

    const yildizDirSign = this.signage.createWayfindingTexture({
      title: 'Yıldız Yönü',
      subtitle: station.transferTextTr || 'Peron 2',
      arrow: 'right',
      variant: 'metro',
    });
    textureDisposers.push(yildizDirSign.dispose);
    const yildizDirSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: yildizDirSign.texture,
        roughness: 0.35,
        metalness: 0.08,
      }),
    );

    const cikisSign = this.signage.createWayfindingTexture({
      title: 'Çıkış',
      subtitle: 'Turnike Holü',
      variant: 'exit',
      showLogo: false,
    });
    textureDisposers.push(cikisSign.dispose);
    const cikisSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: cikisSign.texture,
        roughness: 0.35,
        metalness: 0.08,
      }),
    );

    // Helper for adding static box with optional AABB WallCollider
    const addBox = (
      cx: number,
      cy: number,
      cz: number,
      sx: number,
      sy: number,
      sz: number,
      material: THREE.Material,
      withCollider = false,
      castShadow = false,
      receiveShadow = true,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(sx, sy, sz)), material);
      mesh.position.set(cx, cy, cz);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      root.add(mesh);
      if (withCollider) {
        player.addWallCollider({
          minX: cx - sx / 2,
          maxX: cx + sx / 2,
          minY: cy - sy / 2,
          maxY: cy + sy / 2,
          minZ: cz - sz / 2,
          maxZ: cz + sz / 2,
        });
      }
      return mesh;
    };

    // Helper for double-sided hanging sign with suspension rods
    const addHangingSign = (
      x: number,
      y: number,
      z: number,
      width: number,
      height: number,
      ceilingY: number,
      frontMat: THREE.Material,
      backMat: THREE.Material,
      rotY = 0,
    ): void => {
      const group = new THREE.Group();
      group.position.set(x, y, z);
      group.rotation.y = rotY;

      const body = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(width + 0.04, height + 0.04, 0.05)),
        aluminumMat,
      );
      group.add(body);

      const faceGeo = trackGeo(new THREE.PlaneGeometry(width, height));
      const front = new THREE.Mesh(faceGeo, frontMat);
      front.position.z = 0.027;
      group.add(front);

      const back = new THREE.Mesh(faceGeo, backMat);
      back.position.z = -0.027;
      back.rotation.y = Math.PI;
      group.add(back);

      const rodLen = Math.max(0.2, ceilingY - (y + height / 2));
      const rodGeo = trackGeo(new THREE.CylinderGeometry(0.014, 0.014, rodLen, 8));
      for (const rx of [-width * 0.36, width * 0.36]) {
        const rod = new THREE.Mesh(rodGeo, stainlessMat);
        rod.position.set(rx, height / 2 + rodLen / 2, 0);
        group.add(rod);
      }

      root.add(group);
    };

    // Layout-specific shaft alignment
    const isIsland = station.layout === 'island';
    const shaftMinX = isIsland ? -2.0 : -0.8;
    const shaftMaxX = isIsland ? 2.0 : 2.6;
    const shaftMidX = (shaftMinX + shaftMaxX) / 2;

    // =========================================================================
    // 1. UPPER CONCOURSE (TURNİKE HOLÜ) — y = 5.0m .. 8.4m
    // =========================================================================
    const concourseMinX = -7.5;
    const concourseMaxX = 7.5;
    const concourseMinZ = -24.0;
    const concourseMaxZ = 5.5;
    const slabThickness = 0.35;

    // Split concourse floor slabs cleanly around stairwell cutout [shaftMinX..shaftMaxX] x [STAIR_TOP_Z..CUTOUT_END_Z]
    const addConcourseFloorSegment = (
      x1: number,
      x2: number,
      z1: number,
      z2: number,
    ): void => {
      const w = x2 - x1;
      const d = z2 - z1;
      if (w <= 0.02 || d <= 0.02) return;
      addBox(
        (x1 + x2) / 2,
        CONCOURSE_Y - slabThickness / 2,
        (z1 + z2) / 2,
        w,
        slabThickness,
        d,
        concourseFloorMat,
        false,
        false,
        true,
      );
      player.addWalkableSurface({
        minX: x1,
        maxX: x2,
        minZ: z1,
        maxZ: z2,
        minHeight: CONCOURSE_Y,
        maxHeight: CONCOURSE_Y,
        rampAxis: 'none',
      });
    };

    // North main concourse (unpaid + turnstiles + paid entry before stairs)
    addConcourseFloorSegment(concourseMinX, concourseMaxX, concourseMinZ, STAIR_TOP_Z);
    // West flank beside stairwell
    addConcourseFloorSegment(concourseMinX, shaftMinX, STAIR_TOP_Z, CUTOUT_END_Z);
    // East flank beside stairwell
    addConcourseFloorSegment(shaftMaxX, concourseMaxX, STAIR_TOP_Z, CUTOUT_END_Z);
    // South overlook balcony past stairwell
    addConcourseFloorSegment(concourseMinX, concourseMaxX, CUTOUT_END_Z, concourseMaxZ);

    // Concourse perimeter walls
    const concourseH = CONCOURSE_CEILING_Y - CONCOURSE_Y;
    const concourseMidY = CONCOURSE_Y + concourseH / 2;
    addBox(0, concourseMidY, concourseMinZ - 0.15, 15.4, concourseH, 0.3, wallPanelMat, true);
    addBox(0, concourseMidY, concourseMaxZ + 0.15, 15.4, concourseH, 0.3, wallPanelMat, true);
    addBox(concourseMinX - 0.15, concourseMidY, -9.25, 0.3, concourseH, 30.0, wallPanelMat, true);
    addBox(concourseMaxX + 0.15, concourseMidY, -9.25, 0.3, concourseH, 30.0, wallPanelMat, true);

    // Concourse wall pink datum stripes
    addBox(concourseMinX + 0.02, CONCOURSE_Y + 2.25, -9.25, 0.04, 0.16, 29.4, pinkAccentMat);
    addBox(concourseMaxX - 0.02, CONCOURSE_Y + 2.25, -9.25, 0.04, 0.16, 29.4, pinkAccentMat);

    // Concourse street-entrance glass vestibule framing behind spawn (Z = -23.95)
    addBox(0, CONCOURSE_Y + 1.35, -23.92, 4.4, 2.7, 0.08, barrierGlassMat);
    addBox(-2.2, CONCOURSE_Y + 1.35, -23.9, 0.12, 2.7, 0.14, stainlessMat);
    addBox(2.2, CONCOURSE_Y + 1.35, -23.9, 0.12, 2.7, 0.14, stainlessMat);
    addBox(0, CONCOURSE_Y + 2.72, -23.9, 4.52, 0.14, 0.14, stainlessMat);
    addHangingSign(0, CONCOURSE_Y + 2.95, -22.2, 2.0, 0.48, CONCOURSE_CEILING_Y, cikisSignMat, cikisSignMat, 0);

    // Concourse ceiling slab + dark metal grid + recessed LED panels (instanced)
    addBox(0, CONCOURSE_CEILING_Y + 0.12, -9.25, 15.4, 0.24, 30.0, darkCeilingMat);

    const concourseLedGeo = trackGeo(new THREE.BoxGeometry(1.2, 0.05, 1.2));
    const concourseLedCount = 3 * 7;
    const concourseLeds = new THREE.InstancedMesh(concourseLedGeo, ledEmissiveMat, concourseLedCount);
    const dummy = new THREE.Object3D();
    let idx = 0;
    for (let gx = -1; gx <= 1; gx++) {
      for (let gz = 0; gz < 7; gz++) {
        dummy.position.set(gx * 4.4, CONCOURSE_CEILING_Y - 0.04, -21.5 + gz * 4.1);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        concourseLeds.setMatrixAt(idx++, dummy.matrix);
      }
    }
    concourseLeds.instanceMatrix.needsUpdate = true;
    root.add(concourseLeds);

    // Concourse tactile yellow guidance path from spawn through center turnstile to stairs
    addBox(0, CONCOURSE_Y + 0.006, -18.8, 0.45, 0.012, 6.2, tactileShortMat);
    addBox(0, CONCOURSE_Y + 0.006, -11.4, 0.45, 0.012, 6.2, tactileShortMat);
    if (Math.abs(shaftMidX) > 0.05) {
      addBox(shaftMidX / 2, CONCOURSE_Y + 0.006, -8.55, Math.abs(shaftMidX) + 0.45, 0.012, 0.45, tactileShortMat);
    }

    // Concourse hanging signs: M7 Station Name & Peronlar ahead of turnstiles, direction signs past turnstiles
    addHangingSign(0, CONCOURSE_Y + 2.65, -17.4, 2.7, 0.62, CONCOURSE_CEILING_Y, stationSignMat, stationSignMat, Math.PI);
    addHangingSign(0, CONCOURSE_Y + 2.65, -12.2, 2.5, 0.58, CONCOURSE_CEILING_Y, peronlarSignMat, cikisSignMat, Math.PI);
    addHangingSign(
      shaftMidX,
      CONCOURSE_Y + 2.65,
      -8.6,
      2.6,
      0.58,
      CONCOURSE_CEILING_Y,
      peronlarSignMat,
      cikisSignMat,
      Math.PI,
    );

    // --- 5 Modern Stainless-Steel Metro Turnstiles at Z = -15.0 ---
    const cabinetXs = [-3.0, -1.8, -0.6, 0.6, 1.8, 3.0];
    const aisleXs = [-2.4, -1.2, 0.0, 1.2, 2.4];

    for (const cx of cabinetXs) {
      // Main stainless-steel turnstile cabinet
      addBox(cx, CONCOURSE_Y + 0.5, TURNSTILE_Z, 0.26, 1.0, 1.36, stainlessMat, true, true, true);
      // Black glass top deck
      addBox(cx, CONCOURSE_Y + 1.02, TURNSTILE_Z, 0.27, 0.04, 1.32, blackGraniteMat);
      // Angled front trim cap
      addBox(cx, CONCOURSE_Y + 0.5, TURNSTILE_Z - 0.69, 0.24, 0.92, 0.05, darkSteelMat);
      addBox(cx, CONCOURSE_Y + 0.5, TURNSTILE_Z + 0.69, 0.24, 0.92, 0.05, darkSteelMat);
    }

    // Side glass barriers closing the rest of the concourse width
    const leftBarrierW = Math.abs(concourseMinX - -3.13);
    addBox((concourseMinX + -3.13) / 2, CONCOURSE_Y + 0.62, TURNSTILE_Z, leftBarrierW, 1.24, 0.06, barrierGlassMat);
    addBox((concourseMinX + -3.13) / 2, CONCOURSE_Y + 1.25, TURNSTILE_Z, leftBarrierW, 0.06, 0.08, stainlessMat);
    player.addWallCollider({
      minX: concourseMinX,
      maxX: -3.13,
      minY: CONCOURSE_Y,
      maxY: CONCOURSE_Y + 2.5,
      minZ: TURNSTILE_Z - 0.18,
      maxZ: TURNSTILE_Z + 0.18,
    });

    const rightBarrierW = Math.abs(concourseMaxX - 3.13);
    addBox((3.13 + concourseMaxX) / 2, CONCOURSE_Y + 0.62, TURNSTILE_Z, rightBarrierW, 1.24, 0.06, barrierGlassMat);
    addBox((3.13 + concourseMaxX) / 2, CONCOURSE_Y + 1.25, TURNSTILE_Z, rightBarrierW, 0.06, 0.08, stainlessMat);
    player.addWallCollider({
      minX: 3.13,
      maxX: concourseMaxX,
      minY: CONCOURSE_Y,
      maxY: CONCOURSE_Y + 2.5,
      minZ: TURNSTILE_Z - 0.18,
      maxZ: TURNSTILE_Z + 0.18,
    });

    const flapGeo = trackGeo(new THREE.BoxGeometry(0.44, 0.72, 0.03));
    const readerPadGeo = trackGeo(new THREE.PlaneGeometry(0.18, 0.18));
    const hitBoxMat = trackMat(new THREE.MeshBasicMaterial({ visible: false }));
    const hitBoxGeo = trackGeo(new THREE.BoxGeometry(0.92, 1.5, 0.65));

    for (let i = 0; i < aisleXs.length; i++) {
      const ax = aisleXs[i];
      const rightCabX = cabinetXs[i + 1];

      // Twin glass barrier flaps inside aisle
      const leftFlap = new THREE.Mesh(flapGeo, flapGlassMat);
      leftFlap.position.set(ax - 0.23, CONCOURSE_Y + 0.56, TURNSTILE_Z);
      root.add(leftFlap);

      const rightFlap = new THREE.Mesh(flapGeo, flapGlassMat);
      rightFlap.position.set(ax + 0.23, CONCOURSE_Y + 0.56, TURNSTILE_Z);
      root.add(rightFlap);

      // Illuminated Istanbulkart reader pad + status bar on right-hand cabinet
      const readerGlowMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: this.sharedReaderTex,
          emissive: '#1E88E5',
          emissiveIntensity: 0.65,
          roughness: 0.25,
          metalness: 0.1,
        }),
      );
      const statusMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#1A2B5C',
          emissive: '#2AA4F4',
          emissiveIntensity: 1.2,
          roughness: 0.25,
        }),
      );

      const interactGroup = new THREE.Group();
      root.add(interactGroup);

      const readerPad = new THREE.Mesh(readerPadGeo, readerGlowMat);
      readerPad.position.set(rightCabX, CONCOURSE_Y + 1.046, TURNSTILE_Z - 0.45);
      readerPad.rotation.x = -Math.PI / 2 + 0.18;
      interactGroup.add(readerPad);

      const statusBar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.05, 0.04)), statusMat);
      statusBar.position.set(rightCabX, CONCOURSE_Y + 0.9, TURNSTILE_Z - 0.72);
      interactGroup.add(statusBar);

      // Ergonomic invisible raycast target covering the aisle entry so looking ahead at eye height triggers easily
      const hitBox = new THREE.Mesh(hitBoxGeo, hitBoxMat);
      hitBox.position.set(ax, CONCOURSE_Y + 1.2, TURNSTILE_Z - 0.45);
      interactGroup.add(hitBox);

      const gateCollider: WallCollider = {
        minX: ax - 0.46,
        maxX: ax + 0.46,
        minY: CONCOURSE_Y,
        maxY: CONCOURSE_Y + 1.6,
        minZ: TURNSTILE_Z - 0.16,
        maxZ: TURNSTILE_Z + 0.16,
      };
      player.addWallCollider(gateCollider);

      const gateState: TurnstileGateState = {
        aisleX: ax,
        gateZ: TURNSTILE_Z,
        collider: gateCollider,
        colliderActive: true,
        openTimer: 0,
        openProgress: 0,
        leftFlap,
        rightFlap,
        statusMat,
        readerGlowMat,
      };
      turnstiles.push(gateState);

      interaction.register({
        object: interactGroup,
        label: 'İstanbulkart Okut',
        onInteract: () => {
          gateState.openTimer = 6.0;
          if (gateState.colliderActive) {
            player.removeWallCollider(gateState.collider);
            gateState.colliderActive = false;
          }
          gateState.statusMat.emissive.set('#18D26E');
          gateState.statusMat.emissiveIntensity = 2.0;
          gateState.readerGlowMat.emissive.set('#18D26E');
          gateState.readerGlowMat.emissiveIntensity = 1.4;
          onTurnstileScan?.();
        },
      });
    }

    // Concourse guardrails around stairwell opening [shaftMinX..shaftMaxX] x [STAIR_TOP_Z..CUTOUT_END_Z]
    const cutoutLen = CUTOUT_END_Z - STAIR_TOP_Z;
    const cutoutMidZ = (STAIR_TOP_Z + CUTOUT_END_Z) / 2;
    addBox(shaftMinX - 0.06, CONCOURSE_Y + 0.56, cutoutMidZ, 0.06, 1.12, cutoutLen, barrierGlassMat);
    addBox(shaftMinX - 0.06, CONCOURSE_Y + 1.14, cutoutMidZ, 0.09, 0.06, cutoutLen, stainlessMat);
    addBox(shaftMaxX + 0.06, CONCOURSE_Y + 0.56, cutoutMidZ, 0.06, 1.12, cutoutLen, barrierGlassMat);
    addBox(shaftMaxX + 0.06, CONCOURSE_Y + 1.14, cutoutMidZ, 0.09, 0.06, cutoutLen, stainlessMat);
    addBox(shaftMidX, CONCOURSE_Y + 0.56, CUTOUT_END_Z + 0.06, shaftMaxX - shaftMinX + 0.2, 1.12, 0.06, barrierGlassMat, true);
    addBox(shaftMidX, CONCOURSE_Y + 1.14, CUTOUT_END_Z + 0.06, shaftMaxX - shaftMinX + 0.2, 0.06, 0.09, stainlessMat);

    // =========================================================================
    // 2. CENTRAL STAIRCASE + STATIONARY ESCALATOR SHAFT (y = 5.0m -> 0.0m)
    // =========================================================================
    const stairRun = STAIR_BOTTOM_Z - STAIR_TOP_Z; // 10.0m
    const stepCount = 28;
    const stepDepth = stairRun / stepCount;
    const stepRise = CONCOURSE_Y / stepCount;
    const laneHalfW = (shaftMaxX - shaftMinX - 0.24) / 2;
    const stairLaneCenterX = shaftMinX + laneHalfW / 2;
    const escLaneCenterX = shaftMaxX - laneHalfW / 2;

    // Smooth walkable descending ramp across both staircase and stationary escalator
    player.addWalkableSurface({
      minX: shaftMinX,
      maxX: shaftMaxX,
      minZ: STAIR_TOP_Z - 0.02,
      maxZ: STAIR_BOTTOM_Z + 0.02,
      minHeight: 0.0,
      maxHeight: CONCOURSE_Y,
      rampAxis: 'z-',
    });

    // Left lane: 28 granite steps (instanced for low draw calls)
    const stairSteps = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(laneHalfW, stepRise, stepDepth + 0.02)),
      stairStepMat,
      stepCount,
    );
    // Right lane: 28 dark metallic escalator steps (instanced)
    const escSteps = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(laneHalfW - 0.14, stepRise, stepDepth + 0.02)),
      darkSteelMat,
      stepCount,
    );

    for (let s = 0; s < stepCount; s++) {
      const topY = CONCOURSE_Y - s * stepRise;
      const zPos = STAIR_TOP_Z + (s + 0.5) * stepDepth;

      dummy.position.set(stairLaneCenterX, topY - stepRise / 2, zPos);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      stairSteps.setMatrixAt(s, dummy.matrix);

      dummy.position.set(escLaneCenterX, topY - stepRise / 2, zPos);
      dummy.updateMatrix();
      escSteps.setMatrixAt(s, dummy.matrix);
    }
    stairSteps.instanceMatrix.needsUpdate = true;
    escSteps.instanceMatrix.needsUpdate = true;
    root.add(stairSteps, escSteps);

    // Solid inclined soffit / enclosure underneath stairs & escalator
    const slopeLen = Math.hypot(stairRun, CONCOURSE_Y);
    const slopeAngle = Math.atan2(CONCOURSE_Y, stairRun);
    const underSlab = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(shaftMaxX - shaftMinX, 0.45, slopeLen)),
      concreteDarkMat,
    );
    underSlab.position.set(shaftMidX, CONCOURSE_Y / 2 - 0.28, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2);
    underSlab.rotation.x = slopeAngle;
    root.add(underSlab);

    // Escalator curved brushed-steel side balustrades & black rubber handrails
    for (const bx of [shaftMidX + 0.12, shaftMaxX - 0.08]) {
      const bal = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.14, 0.92, slopeLen + 0.4)),
        stainlessMat,
      );
      bal.position.set(bx, CONCOURSE_Y / 2 + 0.45, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2);
      bal.rotation.x = slopeAngle;
      root.add(bal);

      const rail = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.16, 0.07, slopeLen + 0.6)),
        rubberMat,
      );
      rail.position.set(bx, CONCOURSE_Y / 2 + 0.94, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2);
      rail.rotation.x = slopeAngle;
      root.add(rail);
    }

    // Yellow comb plates at top and bottom of stationary escalator
    addBox(escLaneCenterX, CONCOURSE_Y + 0.008, STAIR_TOP_Z - 0.18, laneHalfW - 0.1, 0.016, 0.32, tactileShortMat);
    addBox(escLaneCenterX, 0.008, STAIR_BOTTOM_Z + 0.18, laneHalfW - 0.1, 0.016, 0.32, tactileShortMat);

    // Shaft side walls & center divider colliders
    // Back wall under top landing (y: 0..4.55 so it blocks platform walkers below while clearing y=5.0 concourse entry)
    addBox(shaftMidX, 2.25, STAIR_TOP_Z - 0.15, shaftMaxX - shaftMinX + 0.24, 4.5, 0.3, wallPanelMat, true);
    // Left & right full-height shaft side walls (y: 0..6.15)
    addBox(shaftMinX - 0.12, 2.35, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2, 0.22, 4.7, stairRun + 0.2, wallPanelMat, false);
    addBox(shaftMaxX + 0.12, 2.35, (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2, 0.22, 4.7, stairRun + 0.2, wallPanelMat, false);
    player.addWallCollider({
      minX: shaftMinX - 0.24,
      maxX: shaftMinX,
      minY: 0,
      maxY: CONCOURSE_Y + 1.2,
      minZ: STAIR_TOP_Z - 0.2,
      maxZ: CUTOUT_END_Z + 0.1,
    });
    player.addWallCollider({
      minX: shaftMaxX,
      maxX: shaftMaxX + 0.24,
      minY: 0,
      maxY: CONCOURSE_Y + 1.2,
      minZ: STAIR_TOP_Z - 0.2,
      maxZ: CUTOUT_END_Z + 0.1,
    });
    // Center divider collider between staircase and stationary escalator
    player.addWallCollider({
      minX: shaftMidX - 0.12,
      maxX: shaftMidX + 0.12,
      minY: 0,
      maxY: CONCOURSE_Y + 1.2,
      minZ: STAIR_TOP_Z + 0.15,
      maxZ: STAIR_BOTTOM_Z - 0.15,
    });

    // Overhead soffit bulkhead above lower stair landing + hanging Çıkış sign (matches refs/m7kazimkarabekir.jpg)
    addBox(shaftMidX, 4.22, STAIR_BOTTOM_Z + 1.1, shaftMaxX - shaftMinX + 0.5, 1.5, 2.2, concreteDarkMat);
    addHangingSign(shaftMidX, 3.05, STAIR_BOTTOM_Z + 0.4, 2.1, 0.48, 3.55, cikisSignMat, peronlarSignMat, 0);

    // =========================================================================
    // 3. FULL-HEIGHT PAKS (16 SYNCHRONIZED SLIDING DOUBLE-DOORS) & TRACK BED
    // =========================================================================
    const doorCentersZ = [...DOOR_CENTERS_Z];

    const buildPaksAndTrack = (
      side: PaksSide,
      wallX: number,
      inwardSign: number, // +1 for -X wall (faces +X into platform), -1 for +X wall (faces -X into platform)
      routeDir: MetroDirection,
      arrowSide: 'left' | 'right',
    ): void => {
      // Continuous upper brushed-aluminum PAKS fascia (y: 2.18..3.35)
      addBox(wallX, 2.76, 0, 0.18, 1.18, PLATFORM_LENGTH, aluminumMat);
      // Continuous linear white LED cove strip along top of PAKS
      addBox(wallX + inwardSign * 0.11, 3.28, 0, 0.05, 0.06, PLATFORM_LENGTH, ledEmissiveMat);

      // Fixed segments between doors & end caps
      const fixedSegments: Array<[number, number]> = [];
      let prevZ = -PLATFORM_HALF_LEN;
      for (const dz of doorCentersZ) {
        const openStart = dz - DOOR_OPENING_WIDTH / 2;
        if (openStart > prevZ + 0.05) {
          fixedSegments.push([prevZ, openStart]);
        }
        prevZ = dz + DOOR_OPENING_WIDTH / 2;
      }
      if (PLATFORM_HALF_LEN > prevZ + 0.05) {
        fixedSegments.push([prevZ, PLATFORM_HALF_LEN]);
      }

      // Instanced fixed glass panels + bottom aluminum kickplates + vertical mullions
      const fixedGlassMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.04, DOOR_HEIGHT - 0.16, 1)),
        paksGlassMat,
        fixedSegments.length,
      );
      const kickPlateMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.14, 0.16, 1)),
        aluminumMat,
        fixedSegments.length,
      );
      const mullionMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.14, PAKS_TOTAL_HEIGHT, 0.1)),
        aluminumMat,
        doorCentersZ.length * 2 + 2,
      );

      for (let s = 0; s < fixedSegments.length; s++) {
        const [z1, z2] = fixedSegments[s];
        const segLen = z2 - z1;
        const midZ = (z1 + z2) / 2;

        dummy.position.set(wallX, DOOR_HEIGHT / 2 + 0.08, midZ);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, segLen);
        dummy.updateMatrix();
        fixedGlassMesh.setMatrixAt(s, dummy.matrix);

        dummy.position.set(wallX, 0.08, midZ);
        dummy.scale.set(1, 1, segLen);
        dummy.updateMatrix();
        kickPlateMesh.setMatrixAt(s, dummy.matrix);

        // Fixed segment wall collider (always active)
        player.addWallCollider({
          minX: wallX - 0.14,
          maxX: wallX + 0.14,
          minY: 0,
          maxY: PAKS_TOTAL_HEIGHT,
          minZ: z1,
          maxZ: z2,
        });
      }
      fixedGlassMesh.instanceMatrix.needsUpdate = true;
      kickPlateMesh.instanceMatrix.needsUpdate = true;
      root.add(fixedGlassMesh, kickPlateMesh);

      let mIdx = 0;
      for (const dz of doorCentersZ) {
        for (const edge of [-DOOR_OPENING_WIDTH / 2, DOOR_OPENING_WIDTH / 2]) {
          dummy.position.set(wallX, PAKS_TOTAL_HEIGHT / 2, dz + edge);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          mullionMesh.setMatrixAt(mIdx++, dummy.matrix);
        }
      }
      for (const endZ of [-PLATFORM_HALF_LEN, PLATFORM_HALF_LEN]) {
        dummy.position.set(wallX, PAKS_TOTAL_HEIGHT / 2, endZ);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mullionMesh.setMatrixAt(mIdx++, dummy.matrix);
      }
      mullionMesh.instanceMatrix.needsUpdate = true;
      root.add(mullionMesh);

      // 16 synchronized sliding double-doors (left & right leaves via InstancedMesh)
      const leafGlassGeo = trackGeo(new THREE.BoxGeometry(0.035, DOOR_HEIGHT - 0.12, DOOR_LEAF_WIDTH));
      const leafFrameGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.1, DOOR_LEAF_WIDTH));

      const leftLeafGlass = new THREE.InstancedMesh(leafGlassGeo, paksGlassMat, doorCentersZ.length);
      const rightLeafGlass = new THREE.InstancedMesh(leafGlassGeo, paksGlassMat, doorCentersZ.length);
      const leftLeafFrame = new THREE.InstancedMesh(leafFrameGeo, aluminumMat, doorCentersZ.length);
      const rightLeafFrame = new THREE.InstancedMesh(leafFrameGeo, aluminumMat, doorCentersZ.length);
      root.add(leftLeafGlass, rightLeafGlass, leftLeafFrame, rightLeafFrame);

      const doorColliders: WallCollider[] = [];
      for (const dz of doorCentersZ) {
        const dc: WallCollider = {
          minX: wallX - 0.14,
          maxX: wallX + 0.14,
          minY: 0,
          maxY: DOOR_HEIGHT,
          minZ: dz - DOOR_OPENING_WIDTH / 2,
          maxZ: dz + DOOR_OPENING_WIDTH / 2,
        };
        doorColliders.push(dc);
        player.addWallCollider(dc);
      }

      // PAKS door-top warning indicators (16 per wall)
      const indicatorMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#2A1A05',
          emissive: '#FFB020',
          emissiveIntensity: 0.05,
          roughness: 0.35,
          metalness: 0.1,
        }),
      );
      const indicatorMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.03, 0.05, 0.5)),
        indicatorMat,
        doorCentersZ.length,
      );
      for (let ind = 0; ind < doorCentersZ.length; ind++) {
        dummy.position.set(wallX + inwardSign * 0.1, 2.25, doorCentersZ[ind]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        indicatorMesh.setMatrixAt(ind, dummy.matrix);
      }
      indicatorMesh.instanceMatrix.needsUpdate = true;
      root.add(indicatorMesh);

      const paksRuntime: PaksWallRuntime = {
        side,
        wallX,
        inwardSign,
        doorCentersZ,
        leftLeafGlass,
        rightLeafGlass,
        leftLeafFrame,
        rightLeafFrame,
        doorColliders,
        doorsColliderRemoved: false,
        openRatio: 0,
        indicatorMat,
      };
      updatePaksDoorTransforms(paksRuntime, 0);
      paksWalls.push(paksRuntime);

      // PSD Above-Door Route Diagrams (8 high-DPI boards per PAKS wall sharing 1 CanvasTexture)
      const routeDiagram = this.signage.createRouteDiagramTexture(station.index, routeDir, arrowSide);
      textureDisposers.push(routeDiagram.dispose);
      const routeMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: routeDiagram.texture,
          roughness: 0.3,
          metalness: 0.05,
        }),
      );
      const routePlaneGeo = trackGeo(new THREE.PlaneGeometry(2.15, 0.9));
      const routeBoards = new THREE.InstancedMesh(routePlaneGeo, routeMat, 8);
      for (let r = 0; r < 8; r++) {
        const dz = doorCentersZ[r * 2];
        dummy.position.set(wallX + inwardSign * 0.1, 2.74, dz);
        dummy.rotation.set(0, inwardSign > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        routeBoards.setMatrixAt(r, dummy.matrix);
      }
      routeBoards.instanceMatrix.needsUpdate = true;
      root.add(routeBoards);

      // Floor boarding-queue arrows in front of all 16 PAKS doors
      const decalGeo = trackGeo(new THREE.PlaneGeometry(2.1, 1.05));
      const decals = new THREE.InstancedMesh(decalGeo, boardingDecalMat, doorCentersZ.length);
      for (let d = 0; d < doorCentersZ.length; d++) {
        dummy.position.set(wallX + inwardSign * 0.65, 0.008, doorCentersZ[d]);
        dummy.rotation.set(-Math.PI / 2, 0, inwardSign > 0 ? Math.PI / 2 : -Math.PI / 2);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        decals.setMatrixAt(d, dummy.matrix);
      }
      decals.instanceMatrix.needsUpdate = true;
      root.add(decals);

      // --- Recessed Track Bed & Underground Tunnel Portals Beyond PAKS Glass ---
      const trackCenterX = wallX - inwardSign * TRACK_OFFSET_FROM_PAKS;
      const outerWallX = wallX - inwardSign * 4.25;
      const trackFloorY = -1.15;
      const trackSpanLen = STATION_PORTAL_Z * 2; // 93m

      // Pit floor slab & under-platform vertical concrete wall
      addBox(trackCenterX, trackFloorY - 0.1, 0, 5.0, 0.2, trackSpanLen, concreteDarkMat);
      addBox(wallX - inwardSign * 0.08, trackFloorY / 2, 0, 0.2, Math.abs(trackFloorY), PLATFORM_LENGTH + 1, concreteDarkMat);
      // Dark outer tunnel retaining wall
      addBox(outerWallX, 1.6, 0, 0.35, 5.8, trackSpanLen, concreteDarkMat);

      // Concrete sleepers (155 instanced sleepers from -46.2 to +46.2, step 0.6)
      const sleeperCount = 155;
      const sleepers = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(2.2, 0.14, 0.24)),
        sleeperMat,
        sleeperCount,
      );
      for (let sl = 0; sl < sleeperCount; sl++) {
        dummy.position.set(trackCenterX, trackFloorY + 0.07, -46.2 + sl * 0.6);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        sleepers.setMatrixAt(sl, dummy.matrix);
      }
      sleepers.instanceMatrix.needsUpdate = true;
      root.add(sleepers);

      // Dual brushed-steel rails (1.435m standard gauge) + overhead catenary contact wire
      const halfGauge = 0.7175;
      addBox(trackCenterX - halfGauge, trackFloorY + 0.19, 0, 0.08, 0.14, trackSpanLen, railSteelMat);
      addBox(trackCenterX + halfGauge, trackFloorY + 0.19, 0, 0.08, 0.14, trackSpanLen, railSteelMat);
      addBox(trackCenterX, 3.78, 0, 0.02, 0.02, trackSpanLen, railSteelMat);

      // Tunnel portal frame collars at both ends (open into continuous TunnelSystem)
      for (const endZ of [-STATION_PORTAL_Z, STATION_PORTAL_Z]) {
        addBox(trackCenterX, 4.15, endZ, 4.2, 0.65, 0.5, concreteDarkMat);
      }
    };

    const updatePaksDoorTransforms = (runtime: PaksWallRuntime, openRatio: number): void => {
      const clamped = Math.max(0, Math.min(1, openRatio));
      runtime.openRatio = clamped;
      const slide = clamped * DOOR_SLIDE_DISTANCE;
      const trackSideOffset = -runtime.inwardSign * 0.05;

      for (let i = 0; i < runtime.doorCentersZ.length; i++) {
        const dz = runtime.doorCentersZ[i];
        const leftZ = dz - DOOR_LEAF_WIDTH / 2 - slide;
        const rightZ = dz + DOOR_LEAF_WIDTH / 2 + slide;

        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);

        dummy.position.set(runtime.wallX + trackSideOffset, DOOR_HEIGHT / 2 + 0.06, leftZ);
        dummy.updateMatrix();
        runtime.leftLeafGlass.setMatrixAt(i, dummy.matrix);

        dummy.position.set(runtime.wallX + trackSideOffset, DOOR_HEIGHT / 2 + 0.06, rightZ);
        dummy.updateMatrix();
        runtime.rightLeafGlass.setMatrixAt(i, dummy.matrix);

        dummy.position.set(runtime.wallX + trackSideOffset, 0.06, leftZ);
        dummy.updateMatrix();
        runtime.leftLeafFrame.setMatrixAt(i, dummy.matrix);

        dummy.position.set(runtime.wallX + trackSideOffset, 0.06, rightZ);
        dummy.updateMatrix();
        runtime.rightLeafFrame.setMatrixAt(i, dummy.matrix);
      }

      runtime.leftLeafGlass.instanceMatrix.needsUpdate = true;
      runtime.rightLeafGlass.instanceMatrix.needsUpdate = true;
      runtime.leftLeafFrame.instanceMatrix.needsUpdate = true;
      runtime.rightLeafFrame.instanceMatrix.needsUpdate = true;

      const shouldOpenColliders = clamped >= 0.75;
      if (shouldOpenColliders && !runtime.doorsColliderRemoved) {
        for (const c of runtime.doorColliders) {
          player.removeWallCollider(c);
        }
        runtime.doorsColliderRemoved = true;
      } else if (!shouldOpenColliders && runtime.doorsColliderRemoved) {
        for (const c of runtime.doorColliders) {
          player.addWallCollider(c);
        }
        runtime.doorsColliderRemoved = false;
      }
    };

    // Helper for suspended Live LED Departure Screen (matches refs/m7yildiz.jpg)
    const addLiveLedScreen = (
      x: number,
      y: number,
      z: number,
      ceilingY: number,
      screenDir: MetroDirection,
    ): void => {
      const handle = this.signage.createLiveLedScreen(screenDir);
      ledScreens.push({ handle, dir: screenDir });
      textureDisposers.push(handle.dispose);

      const ledScreenMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: handle.texture,
          emissiveMap: handle.texture,
          emissive: '#FFFFFF',
          emissiveIntensity: 0.95,
          roughness: 0.2,
          metalness: 0.05,
        }),
      );

      const group = new THREE.Group();
      group.position.set(x, y, z);

      // Dark metallic bezel housing
      const housing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.78, 0.52, 0.14)), darkSteelMat);
      group.add(housing);

      // Double-sided glowing LED faces (visible walking both directions along platform)
      const faceGeo = trackGeo(new THREE.PlaneGeometry(1.68, 0.44));
      const front = new THREE.Mesh(faceGeo, ledScreenMat);
      front.position.z = 0.073;
      group.add(front);

      const back = new THREE.Mesh(faceGeo, ledScreenMat);
      back.position.z = -0.073;
      back.rotation.y = Math.PI;
      group.add(back);

      const rodLen = Math.max(0.25, ceilingY - (y + 0.26));
      const rodGeo = trackGeo(new THREE.CylinderGeometry(0.018, 0.018, rodLen, 8));
      for (const rx of [-0.62, 0.62]) {
        const rod = new THREE.Mesh(rodGeo, stainlessMat);
        rod.position.set(rx, 0.26 + rodLen / 2, 0);
        group.add(rod);
      }

      root.add(group);
    };

    // Helper for white dome CCTV cameras on drop poles (matches refs/m7yildiz.jpg & m7kazimkarabekir.jpg)
    const addCctvCameras = (positions: Array<[number, number, number]>, ceilingY: number): void => {
      const whitePlasticMat = trackMat(
        new THREE.MeshStandardMaterial({ color: '#E8ECF2', roughness: 0.35, metalness: 0.1 }),
      );
      const domeGlassMat = trackMat(
        new THREE.MeshStandardMaterial({ color: '#0B0E14', roughness: 0.1, metalness: 0.3 }),
      );

      const poleGeo = trackGeo(new THREE.CylinderGeometry(0.022, 0.022, 1, 8));
      const bodyGeo = trackGeo(new THREE.CylinderGeometry(0.1, 0.09, 0.08, 12));
      const domeGeo = trackGeo(new THREE.SphereGeometry(0.082, 12, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2));

      const poles = new THREE.InstancedMesh(poleGeo, whitePlasticMat, positions.length);
      const bodies = new THREE.InstancedMesh(bodyGeo, whitePlasticMat, positions.length);
      const domes = new THREE.InstancedMesh(domeGeo, domeGlassMat, positions.length);

      for (let i = 0; i < positions.length; i++) {
        const [x, y, z] = positions[i];
        const poleLen = Math.max(0.2, ceilingY - y);

        dummy.rotation.set(0, 0, 0);
        dummy.position.set(x, y + poleLen / 2, z);
        dummy.scale.set(1, poleLen, 1);
        dummy.updateMatrix();
        poles.setMatrixAt(i, dummy.matrix);

        dummy.position.set(x, y, z);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        bodies.setMatrixAt(i, dummy.matrix);

        dummy.position.set(x, y - 0.03, z);
        dummy.updateMatrix();
        domes.setMatrixAt(i, dummy.matrix);
      }

      poles.instanceMatrix.needsUpdate = true;
      bodies.instanceMatrix.needsUpdate = true;
      domes.instanceMatrix.needsUpdate = true;
      root.add(poles, bodies, domes);
    };

    // =========================================================================
    // 4. PLATFORM ARCHITECTURE — LAYOUT A (ISLAND) vs LAYOUT B (SIDE_TUNNEL)
    // =========================================================================
    let platformSafeXRange: [number, number];

    if (isIsland) {
      // --- LAYOUT A: ISLAND PLATFORM (92m x 11m, refs/m7kazimkarabekir.jpg) ---
      platformSafeXRange = [-4.6, 4.6];

      addBox(0, -0.15, 0, 11.0, 0.3, PLATFORM_LENGTH, platformFloorMat, false, false, true);
      player.addWalkableSurface({
        minX: -5.5,
        maxX: 5.5,
        minZ: -PLATFORM_HALF_LEN,
        maxZ: PLATFORM_HALF_LEN,
        minHeight: 0,
        maxHeight: 0,
        rampAxis: 'none',
      });

      // Glossy black granite inlay around staircase/escalator landing (matches refs/m7kazimkarabekir.jpg)
      addBox(0, 0.004, 4.9, 5.2, 0.008, 6.2, blackGraniteMat);

      // Continuous yellow tactile paving strips along both PAKS edges + stair landing connectors
      addBox(-4.4, 0.007, 0, 0.56, 0.014, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(4.4, 0.007, 0, 0.56, 0.014, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(0, 0.007, 6.6, 8.8, 0.014, 0.56, tactileShortMat);
      addBox(-1.1, 0.007, 4.4, 0.56, 0.014, 4.4, tactileShortMat);

      // Platform end bulkhead walls (Z = -46 and Z = +46), width 10.9m to clear train body at x ±5.63
      addBox(0, 2.25, -PLATFORM_HALF_LEN - 0.15, 10.9, 4.5, 0.3, wallPanelMat, true);
      addBox(0, 2.25, PLATFORM_HALF_LEN + 0.15, 10.9, 4.5, 0.3, wallPanelMat, true);

      // Structural support columns along center line outside the stair shaft
      for (const cz of [-32, -16, 16, 32]) {
        addBox(0, 2.0, cz, 0.65, 4.0, 0.65, wallPanelMat, true);
        addBox(0, 2.3, cz, 0.69, 0.16, 0.69, pinkAccentMat);
      }

      // Full-height PAKS + Track Beds on BOTH sides
      // Track 1 (-X): Mahmutbey Yönü | Track 2 (+X): Yıldız Yönü
      buildPaksAndTrack('mahmutbey', -5.35, +1, 'MAHMUTBEY', 'left');
      buildPaksAndTrack('yildiz', +5.35, -1, 'YILDIZ', 'left');

      // Exposed dark ceiling slab & open metal grid (y = 3.72m) with square LEDs + accent & red acoustic panels
      addBox(0, 4.42, 0, 11.2, 0.2, PLATFORM_LENGTH, darkCeilingMat);

      // Longitudinal dark grid beams
      const longBeamGeo = trackGeo(new THREE.BoxGeometry(0.1, 0.14, PLATFORM_LENGTH));
      const longBeams = new THREE.InstancedMesh(longBeamGeo, gridMetalMat, 5);
      for (let b = 0; b < 5; b++) {
        dummy.position.set(-4.0 + b * 2.0, 3.74, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        longBeams.setMatrixAt(b, dummy.matrix);
      }
      longBeams.instanceMatrix.needsUpdate = true;
      root.add(longBeams);

      // Cross grid beams (avoiding stairwell cutout Z in [-8..+4.2])
      const crossBeamZs: number[] = [];
      for (let z = -44; z <= 44; z += 4) {
        if (z > STAIR_TOP_Z - 0.5 && z < CUTOUT_END_Z + 0.5) continue;
        crossBeamZs.push(z);
      }
      const crossBeams = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(10.6, 0.12, 0.1)),
        gridMetalMat,
        crossBeamZs.length,
      );
      for (let i = 0; i < crossBeamZs.length; i++) {
        dummy.position.set(0, 3.74, crossBeamZs[i]);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        crossBeams.setMatrixAt(i, dummy.matrix);
      }
      crossBeams.instanceMatrix.needsUpdate = true;
      root.add(crossBeams);

      // Square white recessed ceiling LEDs + station accentColor panels + red acoustic panels
      const ledCoords: Array<[number, number]> = [];
      const accentCoords: Array<[number, number]> = [];
      const redCoords: Array<[number, number]> = [];

      for (let z = -42; z <= 42; z += 4.2) {
        const inShaftZ = z > STAIR_TOP_Z - 1.2 && z < CUTOUT_END_Z + 1.2;
        for (const x of [-3.2, 0, 3.2]) {
          if (inShaftZ && Math.abs(x) < 2.2) continue;
          const cellHash = Math.abs(Math.round(z * 1.3 + x * 2.1));
          if (x !== 0 && cellHash % 2 === 0) {
            ledCoords.push([x, z]);
          } else if (cellHash % 3 === 0) {
            accentCoords.push([x, z]);
          } else if (cellHash % 5 === 0) {
            redCoords.push([x, z]);
          } else if (x === 0) {
            ledCoords.push([x, z]);
          }
        }
      }

      const squareLedMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(1.15, 0.06, 1.15)),
        ledEmissiveMat,
        ledCoords.length,
      );
      ledCoords.forEach(([x, z], i) => {
        dummy.position.set(x, 3.7, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        squareLedMesh.setMatrixAt(i, dummy.matrix);
      });
      squareLedMesh.instanceMatrix.needsUpdate = true;
      root.add(squareLedMesh);

      const accentPanelMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(2.2, 0.06, 2.4)),
        accentPanelMat,
        accentCoords.length,
      );
      accentCoords.forEach(([x, z], i) => {
        dummy.position.set(x, 3.82, z);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        accentPanelMesh.setMatrixAt(i, dummy.matrix);
      });
      accentPanelMesh.instanceMatrix.needsUpdate = true;
      root.add(accentPanelMesh);

      if (redCoords.length > 0) {
        const redPanelMesh = new THREE.InstancedMesh(
          trackGeo(new THREE.BoxGeometry(2.0, 0.06, 2.2)),
          redAcousticMat,
          redCoords.length,
        );
        redCoords.forEach(([x, z], i) => {
          dummy.position.set(x, 3.84, z);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          redPanelMesh.setMatrixAt(i, dummy.matrix);
        });
        redPanelMesh.instanceMatrix.needsUpdate = true;
        root.add(redPanelMesh);
      }

      // Hanging Station Name Signs & Directional Signs
      for (const sz of [-26, -10, 10, 26]) {
        addHangingSign(-3.3, 2.9, sz, 2.5, 0.56, 3.74, stationSignMat, stationSignMat, 0);
        addHangingSign(3.3, 2.9, sz, 2.5, 0.56, 3.74, stationSignMat, stationSignMat, 0);
      }
      addHangingSign(-3.1, 2.88, 6.2, 2.3, 0.52, 3.74, mahmutbeyDirSignMat, mahmutbeyDirSignMat, 0);
      addHangingSign(3.1, 2.88, 6.2, 2.3, 0.52, 3.74, yildizDirSignMat, yildizDirSignMat, 0);

      // Live LED Departure Screens on both track sides
      for (const lz of [-18, 18]) {
        addLiveLedScreen(-3.4, 2.86, lz, 3.74, 'MAHMUTBEY');
        addLiveLedScreen(3.4, 2.86, lz, 3.74, 'YILDIZ');
      }

      // Dome CCTV cameras
      addCctvCameras(
        [
          [-3.8, 3.32, -22],
          [3.8, 3.32, -22],
          [-3.8, 3.32, 12],
          [3.8, 3.32, 12],
          [-3.8, 3.32, 30],
          [3.8, 3.32, 30],
        ],
        3.74,
      );
    } else {
      // --- LAYOUT B: SIDE_TUNNEL (Deep vaulted tunnel, refs/m7yildiz.jpg) ---
      platformSafeXRange = [-3.6, -1.2];

      const platMinX = -4.5;
      const platMaxX = 2.8;
      const platW = platMaxX - platMinX;
      const platCenterX = (platMinX + platMaxX) / 2;

      addBox(platCenterX, -0.15, 0, platW, 0.3, PLATFORM_LENGTH, platformFloorMat, false, false, true);
      player.addWalkableSurface({
        minX: platMinX,
        maxX: platMaxX,
        minZ: -PLATFORM_HALF_LEN,
        maxZ: PLATFORM_HALF_LEN,
        minHeight: 0,
        maxHeight: 0,
        rampAxis: 'none',
      });

      // Continuous yellow tactile strip along PAKS edge + connector to stairs
      addBox(-3.45, 0.007, 0, 0.56, 0.014, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(-1.6, 0.007, 4.0, 3.7, 0.014, 0.56, tactileShortMat);

      // End bulkhead walls (clearing train body at -4.63)
      addBox((-4.45 + 3.0) / 2, 2.35, -PLATFORM_HALF_LEN - 0.15, 7.45, 4.7, 0.3, wallPanelMat, true);
      addBox((-4.45 + 3.0) / 2, 2.35, PLATFORM_HALF_LEN + 0.15, 7.45, 4.7, 0.3, wallPanelMat, true);

      // Full-height PAKS + Track Bed on -X side (matches refs/m7yildiz.jpg)
      const sideDir: MetroDirection = station.index === 0 ? 'MAHMUTBEY' : activeDirection;
      const arrowSide: 'left' | 'right' = sideDir === 'MAHMUTBEY' ? 'left' : 'right';
      buildPaksAndTrack(sideDir === 'MAHMUTBEY' ? 'mahmutbey' : 'yildiz', -4.35, +1, sideDir, arrowSide);

      // Curved light-gray architectural cladding wall panels on +X side (matching refs/m7yildiz.jpg)
      const tunnelTex = this.sharedTunnelTex.clone();
      tunnelTex.needsUpdate = true;
      tunnelTex.repeat.set(38, 2);
      textureDisposers.push(() => tunnelTex.dispose());

      const curvedWallMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: tunnelTex,
          color: '#D4D8DE',
          roughness: 0.42,
          metalness: 0.08,
          envMapIntensity: 0.9,
          side: THREE.DoubleSide,
        }),
      );

      // Curved profile cylinder arc on +X side (from y=0 at X=+2.8 sloping smoothly inward up to y=3.65 at X=+1.85)
      const wallSegs = 12;
      const arcPositions: number[] = [];
      const arcUvs: number[] = [];
      const arcIndices: number[] = [];
      const profilePts: Array<[number, number]> = [];
      for (let i = 0; i <= wallSegs; i++) {
        const t = i / wallSegs;
        const y = t * 3.75;
        // Authentic NATM tunnel curve bending subtly inward toward top
        const x = 2.82 - Math.pow(t, 1.55) * 0.95;
        profilePts.push([x, y]);
      }

      const zSlices = [-PLATFORM_HALF_LEN, PLATFORM_HALF_LEN];
      for (let zi = 0; zi < zSlices.length; zi++) {
        const z = zSlices[zi];
        for (let pi = 0; pi < profilePts.length; pi++) {
          const [px, py] = profilePts[pi];
          arcPositions.push(px, py, z);
          arcUvs.push(zi, pi / wallSegs);
        }
      }
      const stride = profilePts.length;
      for (let pi = 0; pi < stride - 1; pi++) {
        const a = pi;
        const b = pi + 1;
        const c = stride + pi;
        const d = stride + pi + 1;
        arcIndices.push(a, b, d, a, d, c);
      }

      const curvedGeo = trackGeo(new THREE.BufferGeometry());
      curvedGeo.setAttribute('position', new THREE.Float32BufferAttribute(arcPositions, 3));
      curvedGeo.setAttribute('uv', new THREE.Float32BufferAttribute(arcUvs, 2));
      curvedGeo.setIndex(arcIndices);
      curvedGeo.computeVertexNormals();

      const curvedWallMesh = new THREE.Mesh(curvedGeo, curvedWallMat);
      curvedWallMesh.receiveShadow = true;
      root.add(curvedWallMesh);

      // Curved wall collider on +X edge
      player.addWallCollider({
        minX: 2.65,
        maxX: 3.1,
        minY: 0,
        maxY: 4.5,
        minZ: -PLATFORM_HALF_LEN,
        maxZ: PLATFORM_HALF_LEN,
      });

      // Dark vaulted tunnel crown ceiling arch above the platform
      const vaultGeo = trackGeo(
        new THREE.CylinderGeometry(4.4, 4.4, PLATFORM_LENGTH, 18, 1, true, -Math.PI * 0.42, Math.PI * 0.84),
      );
      vaultGeo.rotateX(Math.PI / 2);
      const vaultMesh = new THREE.Mesh(vaultGeo, darkCeilingMat);
      vaultMesh.position.set(-1.3, 1.35, 0);
      vaultMesh.material = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#12151B',
          roughness: 0.9,
          metalness: 0.1,
          side: THREE.BackSide,
        }),
      );
      root.add(vaultMesh);

      // Suspended perforated tech tray + continuous linear white ceiling LED strips (matches refs/m7yildiz.jpg)
      addBox(-2.95, 3.85, 0, 1.35, 0.08, PLATFORM_LENGTH, gridMetalMat);
      addBox(-2.55, 3.74, 0, 0.14, 0.06, PLATFORM_LENGTH - 2, ledEmissiveMat);
      addBox(-3.55, 3.74, 0, 0.1, 0.06, PLATFORM_LENGTH - 2, ledEmissiveMat);

      // Large 3D-framed pink-bordered Station Name Signs mounted flush on the curved +X wall (matches refs/m7yildiz.jpg!)
      const signY = 1.95;
      const signT = signY / 3.75;
      const wallXAtSign = 2.82 - Math.pow(signT, 1.55) * 0.95;
      const wallSlope = (1.55 * 0.95 * Math.pow(signT, 0.55)) / 3.75;
      const wallTiltRad = Math.atan(wallSlope);

      for (const sz of [-30, -14, 10, 26, 40]) {
        const wallSignGroup = new THREE.Group();
        wallSignGroup.position.set(wallXAtSign - 0.09, signY, sz);
        wallSignGroup.rotation.order = 'YXZ';
        wallSignGroup.rotation.y = -Math.PI / 2;
        wallSignGroup.rotation.x = wallTiltRad;

        // Extruded 3D silver/white bevel backing frame
        const backing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.45, 0.82, 0.09)), aluminumMat);
        wallSignGroup.add(backing);

        const face = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(3.38, 0.76)), stationSignMat);
        face.position.z = 0.048;
        wallSignGroup.add(face);

        root.add(wallSignGroup);
      }

      // Live LED Departure Screens & directional sign along the vaulted promenade
      for (const lz of [-20, 8, 28]) {
        addLiveLedScreen(-2.9, 2.95, lz, 3.85, sideDir);
      }
      addHangingSign(
        -2.75,
        2.98,
        -4,
        2.3,
        0.52,
        3.85,
        sideDir === 'MAHMUTBEY' ? mahmutbeyDirSignMat : yildizDirSignMat,
        sideDir === 'MAHMUTBEY' ? mahmutbeyDirSignMat : yildizDirSignMat,
        0,
      );

      // Dome CCTV cameras on ceiling drop poles
      addCctvCameras(
        [
          [-3.15, 3.34, -24],
          [-3.15, 3.34, 4],
          [-3.15, 3.34, 24],
        ],
        3.85,
      );
    }

    // =========================================================================
    // 5. RUNTIME UPDATE & DISPOSAL
    // =========================================================================
    const setDoorsOpen = (side: PaksSide | 'both', openRatio: number): void => {
      for (const wall of paksWalls) {
        if (side === 'both' || wall.side === side) {
          updatePaksDoorTransforms(wall, openRatio);
        }
      }
    };

    const setTrainEta = (
      direction: MetroDirection,
      etaSec: number | null,
      docked: boolean,
    ): void => {
      const other: MetroDirection = direction === 'MAHMUTBEY' ? 'YILDIZ' : 'MAHMUTBEY';
      etaOverrides[other] = null;
      etaOverrides[direction] = etaSec === null ? null : { etaSec, docked };
    };

    const setDoorIndicator = (side: PaksSide | 'both', level: number): void => {
      const intensity = 0.05 + Math.max(0, Math.min(1, level)) * 2.4;
      for (const wall of paksWalls) {
        if (side === 'both' || wall.side === side) {
          wall.indicatorMat.emissiveIntensity = intensity;
        }
      }
    };

    const update = (
      deltaTime: number,
      _scaledDeltaTime: number,
      playerFoot: { x: number; y: number; z: number },
      simSeconds: number,
    ): void => {
      // Update live LED screens (internally throttled to clock/minute changes)
      for (let i = 0; i < ledScreens.length; i++) {
        const entry = ledScreens[i];
        const override =
          station.layout === 'side_tunnel'
            ? (etaOverrides.MAHMUTBEY ?? etaOverrides.YILDIZ)
            : etaOverrides[entry.dir];
        entry.handle.update(simSeconds, override);
      }

      // Animate turnstiles & manage 6-second open timer (real deltaTime)
      for (let i = 0; i < turnstiles.length; i++) {
        const g = turnstiles[i];
        const playerInGate =
          playerFoot.y >= CONCOURSE_Y - 0.5 &&
          Math.abs(playerFoot.z - g.gateZ) < 0.82 &&
          Math.abs(playerFoot.x - g.aisleX) < 0.55;

        if (g.openTimer > 0) {
          g.openTimer = Math.max(0, g.openTimer - deltaTime);
        }

        const shouldStayOpen = g.openTimer > 0 || playerInGate;
        const targetOpen = shouldStayOpen ? 1 : 0;
        g.openProgress += (targetOpen - g.openProgress) * Math.min(1, deltaTime * 11);

        // Smoothly retract flaps sideways into stainless cabinets
        const retract = g.openProgress * 0.42;
        g.leftFlap.position.x = g.aisleX - 0.23 - retract;
        g.rightFlap.position.x = g.aisleX + 0.23 + retract;

        if (!shouldStayOpen && !g.colliderActive) {
          player.addWallCollider(g.collider);
          g.colliderActive = true;
          g.statusMat.emissive.set('#2AA4F4');
          g.statusMat.emissiveIntensity = 1.2;
          g.readerGlowMat.emissive.set('#1E88E5');
          g.readerGlowMat.emissiveIntensity = 0.65;
        }
      }
    };

    const dispose = (): void => {
      for (const d of textureDisposers) {
        d();
      }
      for (const g of geometriesToDispose) {
        g.dispose();
      }
      for (const m of materialsToDispose) {
        m.dispose();
      }
    };

    return {
      root,
      stationIndex: station.index,
      layout: station.layout,
      platformSafeXRange,
      setDoorsOpen,
      setTrainEta,
      setDoorIndicator,
      update,
      dispose,
    };
  }
}
