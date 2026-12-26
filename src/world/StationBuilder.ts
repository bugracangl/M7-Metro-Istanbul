import * as THREE from 'three';
import type { InteractionSystem } from '../core/InteractionSystem';
import type { PlayerController, WallCollider } from '../core/PlayerController';
import {
  FULYA_STATION_INDEX,
  M7_COLORS,
  MAHMUTBEY_STATION_INDEX,
  MECIDIYEKOY_STATION_INDEX,
  YILDIZ_STATION_INDEX,
  type StationData,
} from '../data/stations';
import type { MetroDirection, ServiceLine } from '../state/MetroState';
import {
  DOOR_CENTERS_Z,
  STATION_PORTAL_Z,
  TRACK_OFFSET_FROM_PAKS,
  type PaksSide,
} from './MetroGeometry';
import type {
  LiveLedOverride,
  LiveLedScreenHandle,
  PbrTextureSet,
  SignageGenerator,
} from './SignageGenerator';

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
  private readonly sharedLightGranite: PbrTextureSet;
  private readonly sharedDarkGranite: PbrTextureSet;
  private readonly sharedWallCladding: PbrTextureSet;
  private readonly sharedStairTextures: { tread: PbrTextureSet; riser: PbrTextureSet };
  private readonly sharedEscStepTextures: PbrTextureSet;
  private readonly sharedTactile: PbrTextureSet;
  private readonly sharedBoardingTex: THREE.CanvasTexture;
  private readonly sharedReaderTex: THREE.CanvasTexture;

  constructor(private readonly signage: SignageGenerator) {
    this.sharedLightGranite = this.signage.createGraniteTileTextures('light');
    this.sharedDarkGranite = this.signage.createGraniteTileTextures('dark');
    this.sharedWallCladding = this.signage.createWallCladdingTextures();
    this.sharedStairTextures = this.signage.createStairTreadTextures();
    this.sharedEscStepTextures = this.signage.createEscalatorStepTextures();
    this.sharedTactile = this.signage.createTactileYellowTextures();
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

    const clonePbrSet = (
      src: PbrTextureSet,
      repeatX: number,
      repeatY: number,
      rotation = 0,
    ): PbrTextureSet => {
      const map = src.map.clone();
      const roughnessMap = src.roughnessMap.clone();
      const bumpMap = src.bumpMap.clone();
      for (const tex of [map, roughnessMap, bumpMap]) {
        tex.repeat.set(repeatX, repeatY);
        if (rotation !== 0) {
          tex.center.set(0.5, 0.5);
          tex.rotation = rotation;
        }
        tex.needsUpdate = true;
      }
      textureDisposers.push(() => {
        map.dispose();
        roughnessMap.dispose();
        bumpMap.dispose();
      });
      return { map, roughnessMap, bumpMap };
    };

    // Layout-specific shaft alignment (computed up front so floor UV repeats match true tile scale)
    const isIsland = station.layout === 'island';
    const shaftMinX = isIsland ? -2.0 : -0.8;
    const shaftMaxX = isIsland ? 2.0 : 2.6;
    const shaftMidX = (shaftMinX + shaftMaxX) / 2;

    // --- Shared PBR Material Kit (per station build, cleanly disposed on switch) ---
    const concourseGranite = clonePbrSet(this.sharedLightGranite, 14, 26);
    const platformGranite = clonePbrSet(this.sharedLightGranite, isIsland ? 10 : 7, 78);
    const darkGranite = clonePbrSet(this.sharedDarkGranite, 5, 6);
    const wallCladding = clonePbrSet(this.sharedWallCladding, 5, 2);
    const bulkheadCladding = clonePbrSet(this.sharedWallCladding, 2, 1);
    const columnCladding = clonePbrSet(this.sharedWallCladding, 1, 2);
    const tactileLong = clonePbrSet(this.sharedTactile, 1, 145);
    const tactileShortZ = clonePbrSet(this.sharedTactile, 1, 10);
    const tactileCross = clonePbrSet(this.sharedTactile, 1, 10, Math.PI / 2);

    const concourseFloorMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: concourseGranite.map,
        roughnessMap: concourseGranite.roughnessMap,
        bumpMap: concourseGranite.bumpMap,
        bumpScale: 0.012,
        color: '#DCE1E8',
        roughness: 1.0,
        metalness: 0.05,
        envMapIntensity: 1.35,
      }),
    );

    const platformFloorMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: platformGranite.map,
        roughnessMap: platformGranite.roughnessMap,
        bumpMap: platformGranite.bumpMap,
        bumpScale: 0.012,
        color: '#C7CDD6',
        roughness: 1.0,
        metalness: 0.06,
        envMapIntensity: 1.38,
      }),
    );

    const blackGraniteMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        map: darkGranite.map,
        roughnessMap: darkGranite.roughnessMap,
        bumpMap: darkGranite.bumpMap,
        bumpScale: 0.01,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.06,
        clearcoat: 0.65,
        clearcoatRoughness: 0.1,
        envMapIntensity: 1.5,
      }),
    );

    const wallPanelMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: wallCladding.map,
        roughnessMap: wallCladding.roughnessMap,
        bumpMap: wallCladding.bumpMap,
        bumpScale: 0.018,
        color: '#E2E7EE',
        roughness: 1.0,
        metalness: 0.12,
        envMapIntensity: 0.95,
      }),
    );

    const bulkheadCladdingMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: bulkheadCladding.map,
        roughnessMap: bulkheadCladding.roughnessMap,
        bumpMap: bulkheadCladding.bumpMap,
        bumpScale: 0.015,
        color: '#D7DCE4',
        roughness: 1.0,
        metalness: 0.12,
        envMapIntensity: 0.95,
      }),
    );

    const columnCladdingMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: columnCladding.map,
        roughnessMap: columnCladding.roughnessMap,
        bumpMap: columnCladding.bumpMap,
        bumpScale: 0.014,
        color: '#DCE1E8',
        roughness: 1.0,
        metalness: 0.12,
        envMapIntensity: 0.95,
      }),
    );

    const skirtingTrimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#171B22',
        roughness: 0.5,
        metalness: 0.28,
        envMapIntensity: 0.72,
      }),
    );

    const ceilingShadowTrimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#10131A',
        roughness: 0.85,
        metalness: 0.12,
        envMapIntensity: 0.35,
      }),
    );

    const darkCeilingMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#181C24',
        roughness: 0.86,
        metalness: 0.15,
        envMapIntensity: 0.42,
      }),
    );

    const gridMetalMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#232934',
        roughness: 0.48,
        metalness: 0.68,
        envMapIntensity: 0.95,
      }),
    );

    const aluminumMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#CDD5DF',
        roughness: 0.26,
        metalness: 0.86,
        envMapIntensity: 1.25,
      }),
    );

    const stainlessMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#DAE1EA',
        roughness: 0.2,
        metalness: 0.92,
        envMapIntensity: 1.38,
      }),
    );

    const darkSteelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#252B33',
        roughness: 0.38,
        metalness: 0.74,
        envMapIntensity: 1.05,
      }),
    );

    const rubberMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#101216',
        roughness: 0.9,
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
        roughness: 0.44,
        metalness: 0.16,
        envMapIntensity: 0.85,
      }),
    );

    const redAcousticMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: M7_COLORS.WARNING_RED,
        roughness: 0.52,
        metalness: 0.12,
        envMapIntensity: 0.75,
      }),
    );

    const ledEmissiveMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#FFFFFF',
        emissive: '#F6FAFF',
        emissiveIntensity: 1.85,
        roughness: 0.2,
        metalness: 0.0,
      }),
    );

    const paksGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#BFD6E6',
        metalness: 0.05,
        roughness: 0.06,
        transparent: true,
        opacity: 0.24,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1.48,
        depthWrite: false,
      }),
    );

    const barrierGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#B8D4E8',
        metalness: 0.04,
        roughness: 0.07,
        transparent: true,
        opacity: 0.28,
        clearcoat: 0.95,
        clearcoatRoughness: 0.06,
        envMapIntensity: 1.38,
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

    const tactileLongMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: tactileLong.map,
        roughnessMap: tactileLong.roughnessMap,
        bumpMap: tactileLong.bumpMap,
        bumpScale: 0.024,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.04,
        envMapIntensity: 0.8,
      }),
    );

    const tactileShortZMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: tactileShortZ.map,
        roughnessMap: tactileShortZ.roughnessMap,
        bumpMap: tactileShortZ.bumpMap,
        bumpScale: 0.024,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.04,
        envMapIntensity: 0.8,
      }),
    );

    const tactileCrossMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: tactileCross.map,
        roughnessMap: tactileCross.roughnessMap,
        bumpMap: tactileCross.bumpMap,
        bumpScale: 0.024,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.04,
        envMapIntensity: 0.8,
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
        roughness: 0.3,
        metalness: 0.88,
        envMapIntensity: 1.25,
      }),
    );

    const stairTreadMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: this.sharedStairTextures.tread.map,
        roughnessMap: this.sharedStairTextures.tread.roughnessMap,
        bumpMap: this.sharedStairTextures.tread.bumpMap,
        bumpScale: 0.016,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.06,
        envMapIntensity: 0.9,
      }),
    );

    const stairRiserMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: this.sharedStairTextures.riser.map,
        roughnessMap: this.sharedStairTextures.riser.roughnessMap,
        bumpMap: this.sharedStairTextures.riser.bumpMap,
        bumpScale: 0.012,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.05,
        envMapIntensity: 0.72,
      }),
    );

    const escStepTopMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: this.sharedEscStepTextures.map,
        roughnessMap: this.sharedEscStepTextures.roughnessMap,
        bumpMap: this.sharedEscStepTextures.bumpMap,
        bumpScale: 0.022,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.66,
        envMapIntensity: 1.28,
      }),
    );

    const escStepRiserMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#222730',
        roughness: 0.45,
        metalness: 0.72,
        envMapIntensity: 1.05,
      }),
    );

    const escYellowTrimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: M7_COLORS.TACTILE_YELLOW,
        roughness: 0.38,
        metalness: 0.14,
        envMapIntensity: 0.85,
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

    const isYildiz = station.index === YILDIZ_STATION_INDEX;
    const isFulya = station.index === FULYA_STATION_INDEX;
    const isMecidiyekoy = station.index === MECIDIYEKOY_STATION_INDEX;
    const isMahmutbey = station.index === MAHMUTBEY_STATION_INDEX;

    const peronlarSubtitle = isYildiz
      ? 'Mecidiyeköy Yönü (Mekik)'
      : isFulya
        ? 'Yıldız - Mecidiyeköy (Mekik)'
        : isMecidiyekoy
          ? 'Mahmutbey · Fulya - Yıldız (Mekik)'
          : isMahmutbey
            ? 'Mecidiyeköy Yönü'
            : 'Mecidiyeköy - Mahmutbey';

    const peronlarSign = this.signage.createWayfindingTexture({
      title: 'Peronlar',
      subtitle: peronlarSubtitle,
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

    // Side A (-X track): Main Line westbound ("Mahmutbey Yönü") on 2..15, turnaround eastbound on 16, Shuttle to Mecidiyeköy on 0..1
    const sideATitle =
      isYildiz || isFulya || isMahmutbey ? 'Mecidiyeköy Yönü' : 'Mahmutbey Yönü';
    const sideASubtitle = isMecidiyekoy
      ? 'Peron 1 · Ana Hat · M2 / Metrobüs'
      : isMahmutbey
        ? 'Peron 1 · Son İstasyon · M3'
        : isYildiz
          ? 'Mekik İşletme · Fulya - Mecidiyeköy'
          : isFulya
            ? 'Mekik İşletme'
            : station.transferTextTr || 'Peron 1';

    const sideADirSign = this.signage.createWayfindingTexture({
      title: sideATitle,
      subtitle: sideASubtitle,
      arrow: 'left',
      variant: 'metro',
    });
    textureDisposers.push(sideADirSign.dispose);
    const mahmutbeyDirSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: sideADirSign.texture,
        roughness: 0.35,
        metalness: 0.08,
      }),
    );

    // Side B (+X track): Shuttle ("Fulya - Yıldız Yönü (Aktarma)") at Mecidiyeköy, Main Line eastbound ("Mecidiyeköy Yönü") on 3..16, Shuttle to Yıldız on 1
    const sideBTitle = isMecidiyekoy
      ? 'Fulya - Yıldız Yönü (Aktarma)'
      : isFulya || isYildiz
        ? 'Yıldız Yönü'
        : 'Mecidiyeköy Yönü';
    const sideBSubtitle = isMecidiyekoy
      ? 'Peron 2 · Mekik İşletme'
      : isFulya || isYildiz
        ? 'Mekik İşletme'
        : station.transferTextTr || 'Peron 2';

    const sideBDirSign = this.signage.createWayfindingTexture({
      title: sideBTitle,
      subtitle: sideBSubtitle,
      arrow: 'right',
      variant: 'metro',
    });
    textureDisposers.push(sideBDirSign.dispose);
    const yildizDirSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: sideBDirSign.texture,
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

    const greenExitUp = this.signage.createGlowingExitSignTexture('up');
    textureDisposers.push(greenExitUp.dispose);
    const greenExitSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: greenExitUp.texture,
        emissiveMap: greenExitUp.texture,
        emissive: '#FFFFFF',
        emissiveIntensity: 1.12,
        roughness: 0.22,
        metalness: 0.05,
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

      const rodLen = Math.max(0.12, ceilingY - (y + height / 2));
      const rodGeo = trackGeo(new THREE.CylinderGeometry(0.014, 0.014, rodLen, 8));
      for (const rx of [-width * 0.36, width * 0.36]) {
        const rod = new THREE.Mesh(rodGeo, stainlessMat);
        rod.position.set(rx, height / 2 + rodLen / 2, 0);
        group.add(rod);
      }

      root.add(group);
    };

    // Helper for double-sided glowing emerald-green "Çıkış" exit lightbox (matches refs/m7kazimkarabekir.jpg)
    const addGreenExitSign = (
      x: number,
      y: number,
      z: number,
      ceilingY: number,
      rotY = 0,
    ): void => {
      const width = 0.72;
      const height = 0.27;
      const group = new THREE.Group();
      group.position.set(x, y, z);
      group.rotation.y = rotY;

      const housing = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(width + 0.04, height + 0.04, 0.065)),
        darkSteelMat,
      );
      group.add(housing);

      const faceGeo = trackGeo(new THREE.PlaneGeometry(width, height));
      const front = new THREE.Mesh(faceGeo, greenExitSignMat);
      front.position.z = 0.035;
      group.add(front);

      const back = new THREE.Mesh(faceGeo, greenExitSignMat);
      back.position.z = -0.035;
      back.rotation.y = Math.PI;
      group.add(back);

      const rodLen = Math.max(0.1, ceilingY - (y + height / 2));
      const rodGeo = trackGeo(new THREE.CylinderGeometry(0.01, 0.01, rodLen, 6));
      for (const rx of [-width * 0.32, width * 0.32]) {
        const rod = new THREE.Mesh(rodGeo, stainlessMat);
        rod.position.set(rx, height / 2 + rodLen / 2, 0);
        group.add(rod);
      }

      root.add(group);
    };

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

    // Concourse perimeter walls + dark floor skirting & ceiling shadow reveal trim
    const concourseH = CONCOURSE_CEILING_Y - CONCOURSE_Y;
    const concourseMidY = CONCOURSE_Y + concourseH / 2;
    addBox(0, concourseMidY, concourseMinZ - 0.15, 15.4, concourseH, 0.3, wallPanelMat, true);
    addBox(0, concourseMidY, concourseMaxZ + 0.15, 15.4, concourseH, 0.3, wallPanelMat, true);
    addBox(concourseMinX - 0.15, concourseMidY, -9.25, 0.3, concourseH, 30.0, wallPanelMat, true);
    addBox(concourseMaxX + 0.15, concourseMidY, -9.25, 0.3, concourseH, 30.0, wallPanelMat, true);

    // Concourse dark skirting base & upper ceiling contact-shadow trim
    addBox(0, CONCOURSE_Y + 0.06, concourseMinZ + 0.02, 15.0, 0.12, 0.04, skirtingTrimMat);
    addBox(0, CONCOURSE_Y + 0.06, concourseMaxZ - 0.02, 15.0, 0.12, 0.04, skirtingTrimMat);
    addBox(concourseMinX + 0.02, CONCOURSE_Y + 0.06, -9.25, 0.04, 0.12, 29.5, skirtingTrimMat);
    addBox(concourseMaxX - 0.02, CONCOURSE_Y + 0.06, -9.25, 0.04, 0.12, 29.5, skirtingTrimMat);

    addBox(0, CONCOURSE_CEILING_Y - 0.05, concourseMinZ + 0.02, 15.0, 0.1, 0.04, ceilingShadowTrimMat);
    addBox(0, CONCOURSE_CEILING_Y - 0.05, concourseMaxZ - 0.02, 15.0, 0.1, 0.04, ceilingShadowTrimMat);
    addBox(concourseMinX + 0.02, CONCOURSE_CEILING_Y - 0.05, -9.25, 0.04, 0.1, 29.5, ceilingShadowTrimMat);
    addBox(concourseMaxX - 0.02, CONCOURSE_CEILING_Y - 0.05, -9.25, 0.04, 0.1, 29.5, ceilingShadowTrimMat);

    // Concourse wall pink datum stripes
    addBox(concourseMinX + 0.02, CONCOURSE_Y + 2.25, -9.25, 0.04, 0.16, 29.4, pinkAccentMat);
    addBox(concourseMaxX - 0.02, CONCOURSE_Y + 2.25, -9.25, 0.04, 0.16, 29.4, pinkAccentMat);

    // Concourse street-entrance glass vestibule framing behind spawn (Z = -23.95)
    addBox(0, CONCOURSE_Y + 1.35, -23.92, 4.4, 2.7, 0.08, barrierGlassMat);
    addBox(-2.2, CONCOURSE_Y + 1.35, -23.9, 0.12, 2.7, 0.14, stainlessMat);
    addBox(2.2, CONCOURSE_Y + 1.35, -23.9, 0.12, 2.7, 0.14, stainlessMat);
    addBox(0, CONCOURSE_Y + 2.72, -23.9, 4.52, 0.14, 0.14, stainlessMat);
    addHangingSign(0, CONCOURSE_Y + 2.9, -22.2, 2.0, 0.48, CONCOURSE_CEILING_Y - 0.3, cikisSignMat, cikisSignMat, 0);
    addGreenExitSign(0, CONCOURSE_Y + 2.92, -23.15, CONCOURSE_CEILING_Y - 0.3, 0);

    // Concourse & stairwell top exposed dark ceiling plenum + open metal grid + white LEDs + accent/red panels
    const concourseGridY = CONCOURSE_CEILING_Y - 0.32; // 8.08m
    addBox(0, CONCOURSE_CEILING_Y + 0.14, -9.25, 15.4, 0.24, 30.0, darkCeilingMat);

    const dummy = new THREE.Object3D();

    // Longitudinal dark grid beams across full concourse & stairwell top (7 beams)
    const concourseLongXs = [-6, -4, -2, 0, 2, 4, 6];
    const concourseLongBeams = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(0.1, 0.14, 29.6)),
      gridMetalMat,
      concourseLongXs.length,
    );
    concourseLongXs.forEach((bx, i) => {
      dummy.position.set(bx, concourseGridY, -9.25);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      concourseLongBeams.setMatrixAt(i, dummy.matrix);
    });
    concourseLongBeams.instanceMatrix.needsUpdate = true;
    root.add(concourseLongBeams);

    // Cross dark grid beams across full concourse & stairwell top (10 beams)
    const concourseCrossZs: number[] = [];
    for (let z = -22.5; z <= 4.6; z += 3.0) {
      concourseCrossZs.push(z);
    }
    const concourseCrossBeams = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(15.0, 0.12, 0.1)),
      gridMetalMat,
      concourseCrossZs.length,
    );
    concourseCrossZs.forEach((bz, i) => {
      dummy.position.set(0, concourseGridY, bz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      concourseCrossBeams.setMatrixAt(i, dummy.matrix);
    });
    concourseCrossBeams.instanceMatrix.needsUpdate = true;
    root.add(concourseCrossBeams);

    // Concourse & stairwell top square white recessed LEDs + accentColor + red acoustic panels
    const concourseLedCoords: Array<[number, number]> = [];
    const concourseAccentCoords: Array<[number, number]> = [];
    const concourseRedCoords: Array<[number, number]> = [];

    for (let zi = 0; zi < 9; zi++) {
      const z = -21.0 + zi * 3.0;
      const overStairwell = z >= STAIR_TOP_Z - 0.5 && z <= CUTOUT_END_Z + 0.5;
      for (const x of [-5.0, -1.0, 1.0, 5.0]) {
        const cellHash = Math.abs(Math.round(z * 1.7 + x * 2.3));
        if (overStairwell && Math.abs(x) <= 1.2) {
          // Dense glowing white LEDs & signature accent/red acoustic panels directly visible above the stairwell
          if (zi % 2 === 0) {
            concourseLedCoords.push([x, z]);
          } else if (x < 0) {
            concourseAccentCoords.push([x, z]);
          } else {
            concourseRedCoords.push([x, z]);
          }
        } else if (Math.abs(x) > 3.5 && zi % 2 === 0) {
          concourseLedCoords.push([x, z]);
        } else if (Math.abs(x) <= 1.5 && zi % 2 === 1) {
          concourseLedCoords.push([x, z]);
        } else if (cellHash % 3 === 0) {
          concourseAccentCoords.push([x, z]);
        } else if (cellHash % 4 === 0) {
          concourseRedCoords.push([x, z]);
        }
      }
    }
    // Center row bright LEDs directly over main turnstile axis & stairwell shaft centerline
    for (const z of [-19.5, -13.5, -6.5, -2.5, 1.5]) {
      concourseLedCoords.push([z >= STAIR_TOP_Z ? shaftMidX : 0, z]);
    }

    const concourseLeds = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(1.15, 0.05, 1.15)),
      ledEmissiveMat,
      concourseLedCoords.length,
    );
    concourseLedCoords.forEach(([x, z], i) => {
      dummy.position.set(x, concourseGridY - 0.04, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      concourseLeds.setMatrixAt(i, dummy.matrix);
    });
    concourseLeds.instanceMatrix.needsUpdate = true;
    root.add(concourseLeds);

    if (concourseAccentCoords.length > 0) {
      const concourseAccentPanels = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(1.8, 0.06, 2.5)),
        accentPanelMat,
        concourseAccentCoords.length,
      );
      concourseAccentCoords.forEach(([x, z], i) => {
        dummy.position.set(x, concourseGridY + 0.09, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        concourseAccentPanels.setMatrixAt(i, dummy.matrix);
      });
      concourseAccentPanels.instanceMatrix.needsUpdate = true;
      root.add(concourseAccentPanels);
    }

    if (concourseRedCoords.length > 0) {
      const concourseRedPanels = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(1.8, 0.06, 2.5)),
        redAcousticMat,
        concourseRedCoords.length,
      );
      concourseRedCoords.forEach(([x, z], i) => {
        dummy.position.set(x, concourseGridY + 0.11, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        concourseRedPanels.setMatrixAt(i, dummy.matrix);
      });
      concourseRedPanels.instanceMatrix.needsUpdate = true;
      root.add(concourseRedPanels);
    }

    // Concourse ribbed yellow tactile guidance path from spawn through center turnstile to stairs
    addBox(0, CONCOURSE_Y + 0.006, -18.8, 0.48, 0.012, 6.2, tactileShortZMat);
    addBox(0, CONCOURSE_Y + 0.006, -11.4, 0.48, 0.012, 6.2, tactileShortZMat);
    if (Math.abs(shaftMidX) > 0.05) {
      addBox(
        shaftMidX / 2,
        CONCOURSE_Y + 0.006,
        -8.55,
        Math.abs(shaftMidX) + 0.48,
        0.012,
        0.48,
        tactileCrossMat,
      );
    }

    // Concourse hanging signs: M7 Station Name & Peronlar ahead of turnstiles, direction & exit signs past turnstiles
    addHangingSign(0, CONCOURSE_Y + 2.55, -17.4, 2.7, 0.62, concourseGridY, stationSignMat, stationSignMat, Math.PI);
    addHangingSign(0, CONCOURSE_Y + 2.55, -12.2, 2.5, 0.58, concourseGridY, peronlarSignMat, cikisSignMat, Math.PI);
    addHangingSign(
      shaftMidX,
      CONCOURSE_Y + 2.55,
      -8.6,
      2.6,
      0.58,
      concourseGridY,
      peronlarSignMat,
      cikisSignMat,
      Math.PI,
    );
    addGreenExitSign(shaftMidX, CONCOURSE_Y + 2.74, -9.4, concourseGridY, 0);

    // --- 5 Modern Stainless-Steel Metro Turnstiles at Z = -15.0 ---
    const cabinetXs = [-3.0, -1.8, -0.6, 0.6, 1.8, 3.0];
    const aisleXs = [-2.4, -1.2, 0.0, 1.2, 2.4];

    for (const cx of cabinetXs) {
      // Main stainless-steel turnstile cabinet
      addBox(cx, CONCOURSE_Y + 0.5, TURNSTILE_Z, 0.26, 1.0, 1.36, stainlessMat, true, true, true);
      // Dark plinth contact trim at floor base
      addBox(cx, CONCOURSE_Y + 0.03, TURNSTILE_Z, 0.28, 0.06, 1.4, skirtingTrimMat);
      // Black granite top deck
      addBox(cx, CONCOURSE_Y + 1.02, TURNSTILE_Z, 0.27, 0.04, 1.32, blackGraniteMat);
      // Angled front trim cap
      addBox(cx, CONCOURSE_Y + 0.5, TURNSTILE_Z - 0.69, 0.24, 0.92, 0.05, darkSteelMat);
      addBox(cx, CONCOURSE_Y + 0.5, TURNSTILE_Z + 0.69, 0.24, 0.92, 0.05, darkSteelMat);
    }

    // Side glass barriers closing the rest of the concourse width
    const leftBarrierW = Math.abs(concourseMinX - -3.13);
    addBox((concourseMinX + -3.13) / 2, CONCOURSE_Y + 0.62, TURNSTILE_Z, leftBarrierW, 1.24, 0.06, barrierGlassMat);
    addBox((concourseMinX + -3.13) / 2, CONCOURSE_Y + 1.25, TURNSTILE_Z, leftBarrierW, 0.06, 0.08, stainlessMat);
    addBox((concourseMinX + -3.13) / 2, CONCOURSE_Y + 0.05, TURNSTILE_Z, leftBarrierW, 0.1, 0.09, skirtingTrimMat);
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
    addBox((3.13 + concourseMaxX) / 2, CONCOURSE_Y + 0.05, TURNSTILE_Z, rightBarrierW, 0.1, 0.09, skirtingTrimMat);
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

    // Concourse glass balustrades & stainless stanchions around stairwell opening [shaftMinX..shaftMaxX] x [STAIR_TOP_Z..CUTOUT_END_Z]
    const cutoutLen = CUTOUT_END_Z - STAIR_TOP_Z;
    const cutoutMidZ = (STAIR_TOP_Z + CUTOUT_END_Z) / 2;
    const shaftW = shaftMaxX - shaftMinX;

    // West & East glass balustrades + stainless base shoes + tubular top handrails
    for (const gx of [shaftMinX - 0.06, shaftMaxX + 0.06]) {
      addBox(gx, CONCOURSE_Y + 0.05, cutoutMidZ, 0.1, 0.1, cutoutLen + 0.12, stainlessMat);
      addBox(gx, CONCOURSE_Y + 0.6, cutoutMidZ, 0.04, 1.02, cutoutLen, barrierGlassMat);
      const topRail = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(0.026, 0.026, cutoutLen + 0.16, 10)),
        stainlessMat,
      );
      topRail.rotation.x = Math.PI / 2;
      topRail.position.set(gx, CONCOURSE_Y + 1.14, cutoutMidZ);
      root.add(topRail);
    }

    // South overlook glass balustrade + base shoe + tubular top handrail
    addBox(shaftMidX, CONCOURSE_Y + 0.05, CUTOUT_END_Z + 0.06, shaftW + 0.24, 0.1, 0.1, stainlessMat);
    addBox(shaftMidX, CONCOURSE_Y + 0.6, CUTOUT_END_Z + 0.06, shaftW + 0.2, 1.02, 0.04, barrierGlassMat, true);
    const southRail = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.026, 0.026, shaftW + 0.28, 10)),
      stainlessMat,
    );
    southRail.rotation.z = Math.PI / 2;
    southRail.position.set(shaftMidX, CONCOURSE_Y + 1.14, CUTOUT_END_Z + 0.06);
    root.add(southRail);

    // Instanced stainless stanchion posts around stairwell opening
    const concoursePostCoords: Array<[number, number]> = [];
    for (let pz = STAIR_TOP_Z; pz <= CUTOUT_END_Z + 0.01; pz += 1.74) {
      concoursePostCoords.push([shaftMinX - 0.06, Math.min(CUTOUT_END_Z + 0.06, pz)]);
      concoursePostCoords.push([shaftMaxX + 0.06, Math.min(CUTOUT_END_Z + 0.06, pz)]);
    }
    concoursePostCoords.push([shaftMidX - shaftW * 0.25, CUTOUT_END_Z + 0.06]);
    concoursePostCoords.push([shaftMidX + shaftW * 0.25, CUTOUT_END_Z + 0.06]);

    const concoursePosts = new THREE.InstancedMesh(
      trackGeo(new THREE.CylinderGeometry(0.022, 0.022, 1.12, 8)),
      stainlessMat,
      concoursePostCoords.length,
    );
    concoursePostCoords.forEach(([px, pz], i) => {
      dummy.position.set(px, CONCOURSE_Y + 0.56, pz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      concoursePosts.setMatrixAt(i, dummy.matrix);
    });
    concoursePosts.instanceMatrix.needsUpdate = true;
    root.add(concoursePosts);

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

    // Left lane: 28 concrete stair steps with textured treads (anti-slip strips) & darker risers
    const stairStepMaterials = [
      stairRiserMat,
      stairRiserMat,
      stairTreadMat,
      stairRiserMat,
      stairRiserMat,
      stairRiserMat,
    ];
    const stairSteps = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(laneHalfW, stepRise, stepDepth + 0.02)),
      stairStepMaterials,
      stepCount,
    );
    const stairNosings = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(laneHalfW - 0.02, 0.016, 0.032)),
      darkSteelMat,
      stepCount,
    );

    // Right lane: 28 grooved dark-metal escalator steps with crisp yellow safety edges
    const escStepMaterials = [
      escStepRiserMat,
      escStepRiserMat,
      escStepTopMat,
      escStepRiserMat,
      escStepRiserMat,
      escStepRiserMat,
    ];
    const escSteps = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(laneHalfW - 0.14, stepRise, stepDepth + 0.02)),
      escStepMaterials,
      stepCount,
    );
    const escYellowEdges = new THREE.InstancedMesh(
      trackGeo(new THREE.BoxGeometry(laneHalfW - 0.15, 0.015, 0.028)),
      escYellowTrimMat,
      stepCount,
    );

    for (let s = 0; s < stepCount; s++) {
      const topY = CONCOURSE_Y - s * stepRise;
      const zPos = STAIR_TOP_Z + (s + 0.5) * stepDepth;
      const frontZ = zPos + stepDepth / 2;

      dummy.position.set(stairLaneCenterX, topY - stepRise / 2, zPos);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      stairSteps.setMatrixAt(s, dummy.matrix);

      dummy.position.set(stairLaneCenterX, topY + 0.002, frontZ - 0.012);
      dummy.updateMatrix();
      stairNosings.setMatrixAt(s, dummy.matrix);

      dummy.position.set(escLaneCenterX, topY - stepRise / 2, zPos);
      dummy.updateMatrix();
      escSteps.setMatrixAt(s, dummy.matrix);

      dummy.position.set(escLaneCenterX, topY + 0.003, frontZ - 0.01);
      dummy.updateMatrix();
      escYellowEdges.setMatrixAt(s, dummy.matrix);
    }
    stairSteps.instanceMatrix.needsUpdate = true;
    stairNosings.instanceMatrix.needsUpdate = true;
    escSteps.instanceMatrix.needsUpdate = true;
    escYellowEdges.instanceMatrix.needsUpdate = true;
    root.add(stairSteps, stairNosings, escSteps, escYellowEdges);

    // Solid inclined architectural soffit underneath stairs & escalator
    const slopeLen = Math.hypot(stairRun, CONCOURSE_Y);
    const slopeAngle = Math.atan2(CONCOURSE_Y, stairRun);
    const stairMidZ = (STAIR_TOP_Z + STAIR_BOTTOM_Z) / 2;
    const underSlab = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(shaftW, 0.45, slopeLen)),
      bulkheadCladdingMat,
    );
    underSlab.position.set(shaftMidX, CONCOURSE_Y / 2 - 0.28, stairMidZ);
    underSlab.rotation.x = slopeAngle;
    root.add(underSlab);

    // Staircase twin brushed stainless-steel tubular handrails + stanchion posts (matches refs/m7kazimkarabekir.jpg)
    const stairRailXs = [shaftMinX + 0.09, shaftMidX - 0.15];
    const stairPostCoords: Array<[number, number, number]> = [];
    const stairRailGeo = trackGeo(new THREE.CylinderGeometry(0.024, 0.024, slopeLen + 0.08, 10));
    const stairReturnGeo = trackGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.36, 10));

    for (const rx of stairRailXs) {
      const mainRail = new THREE.Mesh(stairRailGeo, stainlessMat);
      mainRail.position.set(rx, CONCOURSE_Y / 2 + 0.92, stairMidZ);
      mainRail.rotation.x = Math.PI / 2 + slopeAngle;
      root.add(mainRail);

      // Horizontal top & bottom landing returns
      const topReturn = new THREE.Mesh(stairReturnGeo, stainlessMat);
      topReturn.position.set(rx, CONCOURSE_Y + 0.92, STAIR_TOP_Z - 0.18);
      topReturn.rotation.x = Math.PI / 2;
      root.add(topReturn);

      const botReturn = new THREE.Mesh(stairReturnGeo, stainlessMat);
      botReturn.position.set(rx, 0.92, STAIR_BOTTOM_Z + 0.18);
      botReturn.rotation.x = Math.PI / 2;
      root.add(botReturn);

      // Vertical stanchion posts along stair slope + landing ends
      for (const pz of [-8.34, -6.5, -4.75, -3.0, -1.25, 0.5, 2.34]) {
        const clampedZ = Math.max(STAIR_TOP_Z, Math.min(STAIR_BOTTOM_Z, pz));
        const baseY = CONCOURSE_Y * ((STAIR_BOTTOM_Z - clampedZ) / stairRun);
        stairPostCoords.push([rx, baseY + 0.46, pz]);
      }
    }

    const stairPosts = new THREE.InstancedMesh(
      trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.92, 8)),
      stainlessMat,
      stairPostCoords.length,
    );
    stairPostCoords.forEach(([px, py, pz], i) => {
      dummy.position.set(px, py, pz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      stairPosts.setMatrixAt(i, dummy.matrix);
    });
    stairPosts.instanceMatrix.needsUpdate = true;
    root.add(stairPosts);

    // Center divider curb with brushed stainless cap & glass balustrade separating staircase and escalator
    const centerCurb = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.14, 0.34, slopeLen + 0.2)),
      bulkheadCladdingMat,
    );
    centerCurb.position.set(shaftMidX - 0.03, CONCOURSE_Y / 2 + 0.16, stairMidZ);
    centerCurb.rotation.x = slopeAngle;
    root.add(centerCurb);

    const centerGlass = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.03, 0.56, slopeLen + 0.1)),
      barrierGlassMat,
    );
    centerGlass.position.set(shaftMidX - 0.03, CONCOURSE_Y / 2 + 0.62, stairMidZ);
    centerGlass.rotation.x = slopeAngle;
    root.add(centerGlass);

    // Escalator authentic stainless lower skirt + clear glass balustrades + rounded newels + black rubber handrails
    const escNewelDrumGeo = trackGeo(new THREE.CylinderGeometry(0.42, 0.42, 0.14, 16));
    const escNewelRailGeo = trackGeo(new THREE.TorusGeometry(0.44, 0.042, 8, 16, Math.PI));

    for (const bx of [shaftMidX + 0.12, shaftMaxX - 0.09]) {
      // Lower brushed stainless deck & inner skirt housing
      const skirt = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.14, 0.36, slopeLen + 0.52)),
        stainlessMat,
      );
      skirt.position.set(bx, CONCOURSE_Y / 2 + 0.16, stairMidZ);
      skirt.rotation.x = slopeAngle;
      root.add(skirt);

      // Subtle yellow safety skirt deflector stripe
      const skirtStripe = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.148, 0.026, slopeLen + 0.12)),
        escYellowTrimMat,
      );
      skirtStripe.position.set(bx, CONCOURSE_Y / 2 + 0.09, stairMidZ);
      skirtStripe.rotation.x = slopeAngle;
      root.add(skirtStripe);

      // Clear tempered glass balustrade panel rising above stainless skirt
      const glassPanel = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.032, 0.58, slopeLen + 0.38)),
        barrierGlassMat,
      );
      glassPanel.position.set(bx, CONCOURSE_Y / 2 + 0.63, stairMidZ);
      glassPanel.rotation.x = slopeAngle;
      root.add(glassPanel);

      // Brushed stainless top glazing channel
      const glazeTrim = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.056, 0.035, slopeLen + 0.42)),
        stainlessMat,
      );
      glazeTrim.position.set(bx, CONCOURSE_Y / 2 + 0.92, stairMidZ);
      glazeTrim.rotation.x = slopeAngle;
      root.add(glazeTrim);

      // Moving black rubber handrail along glass balustrade
      const rail = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.092, 0.055, slopeLen + 0.52)),
        rubberMat,
      );
      rail.position.set(bx, CONCOURSE_Y / 2 + 0.96, stairMidZ);
      rail.rotation.x = slopeAngle;
      root.add(rail);

      // Bottom & top rounded curved stainless newels with wrapped black rubber handrail noses
      for (const isBottom of [true, false]) {
        const baseY = isBottom ? 0.0 : CONCOURSE_Y;
        const dirSign = isBottom ? 1 : -1;
        const landingZ = isBottom ? STAIR_BOTTOM_Z : STAIR_TOP_Z;
        const noseZ = landingZ + dirSign * 0.64;

        // Horizontal transition skirt, glass & top rail bridging slope into rounded newel
        addBox(bx, baseY + 0.18, landingZ + dirSign * 0.34, 0.14, 0.36, 0.64, stainlessMat);
        addBox(bx, baseY + 0.64, landingZ + dirSign * 0.34, 0.032, 0.56, 0.6, barrierGlassMat);
        addBox(bx, baseY + 0.96, landingZ + dirSign * 0.36, 0.092, 0.055, 0.66, rubberMat);

        // Rounded stainless drum nose
        const drum = new THREE.Mesh(escNewelDrumGeo, stainlessMat);
        drum.rotation.z = Math.PI / 2;
        drum.position.set(bx, baseY + 0.52, noseZ);
        root.add(drum);

        // Wrapped black rubber handrail curve around nose
        const noseWrapGroup = new THREE.Group();
        noseWrapGroup.position.set(bx, baseY + 0.52, noseZ);
        noseWrapGroup.rotation.y = isBottom ? -Math.PI / 2 : Math.PI / 2;
        const arcMesh = new THREE.Mesh(escNewelRailGeo, rubberMat);
        arcMesh.rotation.z = -Math.PI / 2;
        noseWrapGroup.add(arcMesh);
        root.add(noseWrapGroup);
      }
    }

    // Textured ribbed yellow tactile comb plates at top and bottom of stationary escalator
    addBox(escLaneCenterX, CONCOURSE_Y + 0.008, STAIR_TOP_Z - 0.24, laneHalfW - 0.1, 0.016, 0.44, tactileCrossMat);
    addBox(escLaneCenterX, 0.008, STAIR_BOTTOM_Z + 0.24, laneHalfW - 0.1, 0.016, 0.44, tactileCrossMat);

    // =========================================================================
    // 2B. ARCHITECTURAL COMPOSITE STAIRWELL ENCLOSURE & SOFFIT BULKHEAD
    //     Eliminates any black void between platform (y=0) & concourse (y=5.0)
    // =========================================================================
    // Back wall under upper stair landing (seals flush into concourse slab bottom at y=4.65; collider clears concourse floor)
    addBox(shaftMidX, 2.35, STAIR_TOP_Z - 0.15, shaftW + 0.36, 4.7, 0.3, bulkheadCladdingMat, false);
    addBox(shaftMidX, 0.06, STAIR_TOP_Z - 0.32, shaftW + 0.38, 0.12, 0.04, skirtingTrimMat);
    player.addWallCollider({
      minX: shaftMinX - 0.2,
      maxX: shaftMaxX + 0.2,
      minY: 0,
      maxY: 4.55,
      minZ: STAIR_TOP_Z - 0.32,
      maxZ: STAIR_TOP_Z,
    });

    // Left & right full-height gray composite stairwell cheek walls (y = 0.0 .. 5.00 flush with concourse floor!)
    const cheekLen = stairRun + 0.3;
    const cheekCenterZ = stairMidZ;
    addBox(shaftMinX - 0.12, CONCOURSE_Y / 2, cheekCenterZ, 0.24, CONCOURSE_Y, cheekLen, bulkheadCladdingMat, false);
    addBox(shaftMaxX + 0.12, CONCOURSE_Y / 2, cheekCenterZ, 0.24, CONCOURSE_Y, cheekLen, bulkheadCladdingMat, false);

    // Dark base skirting on platform outer faces + upper edge shadow reveal along concourse cutout
    addBox(shaftMinX - 0.25, 0.06, cheekCenterZ, 0.03, 0.12, cheekLen + 0.04, skirtingTrimMat);
    addBox(shaftMaxX + 0.25, 0.06, cheekCenterZ, 0.03, 0.12, cheekLen + 0.04, skirtingTrimMat);
    addBox(shaftMinX + 0.01, CONCOURSE_Y - 0.05, cheekCenterZ, 0.03, 0.1, cheekLen, skirtingTrimMat);
    addBox(shaftMaxX - 0.01, CONCOURSE_Y - 0.05, cheekCenterZ, 0.03, 0.1, cheekLen, skirtingTrimMat);

    // Recessed linear white architectural wall-wash LED strips inside stairwell cheek walls for bright shaft illumination
    addBox(shaftMinX + 0.02, 4.46, stairMidZ + 0.4, 0.04, 0.05, stairRun - 1.2, ledEmissiveMat);
    addBox(shaftMaxX - 0.02, 4.46, stairMidZ + 0.4, 0.04, 0.05, stairRun - 1.2, ledEmissiveMat);

    // Platform-level stair cheek colliders (along stairs/escalator run)
    player.addWallCollider({
      minX: shaftMinX - 0.24,
      maxX: shaftMinX,
      minY: 0,
      maxY: CONCOURSE_Y,
      minZ: STAIR_TOP_Z - 0.2,
      maxZ: STAIR_BOTTOM_Z + 0.15,
    });
    player.addWallCollider({
      minX: shaftMaxX,
      maxX: shaftMaxX + 0.24,
      minY: 0,
      maxY: CONCOURSE_Y,
      minZ: STAIR_TOP_Z - 0.2,
      maxZ: STAIR_BOTTOM_Z + 0.15,
    });
    // Upper concourse stairwell balustrade colliders (full cutout length so players cannot fall from concourse)
    player.addWallCollider({
      minX: shaftMinX - 0.24,
      maxX: shaftMinX,
      minY: CONCOURSE_Y - 0.2,
      maxY: CONCOURSE_Y + 1.35,
      minZ: STAIR_TOP_Z - 0.2,
      maxZ: CUTOUT_END_Z + 0.12,
    });
    player.addWallCollider({
      minX: shaftMaxX,
      maxX: shaftMaxX + 0.24,
      minY: CONCOURSE_Y - 0.2,
      maxY: CONCOURSE_Y + 1.35,
      minZ: STAIR_TOP_Z - 0.2,
      maxZ: CUTOUT_END_Z + 0.12,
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

    // Overhead architectural gray composite soffit bulkhead above lower stair/escalator entrance (matches refs/m7kazimkarabekir.jpg)
    const bulkheadStartZ = 1.65;
    const bulkheadEndZ = CUTOUT_END_Z + 0.14; // 4.34m
    const bulkheadDepth = bulkheadEndZ - bulkheadStartZ;
    const bulkheadCenterZ = (bulkheadStartZ + bulkheadEndZ) / 2;
    const bulkheadBottomY = 3.48;
    const bulkheadHeight = CONCOURSE_Y - bulkheadBottomY; // 1.52m (flush up to y=5.00 concourse edge)
    const bulkheadWidth = shaftW + 0.48;

    addBox(
      shaftMidX,
      bulkheadBottomY + bulkheadHeight / 2,
      bulkheadCenterZ,
      bulkheadWidth,
      bulkheadHeight,
      bulkheadDepth,
      bulkheadCladdingMat,
    );
    // Crisp dark architectural shadow-reveal trim framing bottom edge of bulkhead soffit
    addBox(shaftMidX, bulkheadBottomY + 0.025, bulkheadEndZ + 0.01, bulkheadWidth + 0.02, 0.05, 0.03, skirtingTrimMat);
    addBox(shaftMidX, bulkheadBottomY + 0.025, bulkheadStartZ - 0.01, bulkheadWidth + 0.02, 0.05, 0.03, skirtingTrimMat);
    addBox(shaftMidX - bulkheadWidth / 2 - 0.01, bulkheadBottomY + 0.025, bulkheadCenterZ, 0.03, 0.05, bulkheadDepth + 0.02, skirtingTrimMat);
    addBox(shaftMidX + bulkheadWidth / 2 + 0.01, bulkheadBottomY + 0.025, bulkheadCenterZ, 0.03, 0.05, bulkheadDepth + 0.02, skirtingTrimMat);

    // Bright recessed square LED downlights embedded in the underside soffit above stair & escalator entry
    addBox(stairLaneCenterX, bulkheadBottomY - 0.015, bulkheadCenterZ, 0.82, 0.03, 0.82, ledEmissiveMat);
    addBox(escLaneCenterX, bulkheadBottomY - 0.015, bulkheadCenterZ, 0.82, 0.03, 0.82, ledEmissiveMat);

    // Glowing green "Çıkış" exit sign + M7 pink-bordered wayfinding "Çıkış" sign hanging beneath bulkhead
    addGreenExitSign(shaftMidX, 3.24, bulkheadEndZ + 0.18, bulkheadBottomY + 0.25, 0);
    addHangingSign(
      shaftMidX,
      2.82,
      bulkheadEndZ - 0.28,
      2.1,
      0.46,
      bulkheadBottomY,
      cikisSignMat,
      peronlarSignMat,
      0,
    );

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
      routeServiceLine: ServiceLine,
      routeHeaderOverride?: string,
    ): void => {
      // Continuous upper brushed-aluminum PAKS fascia (y: 2.18..3.35)
      addBox(wallX, 2.76, 0, 0.18, 1.18, PLATFORM_LENGTH, aluminumMat);
      // Dark floor contact-shadow kickplate trim & upper fascia ceiling reveal trim along full PAKS edge
      addBox(wallX + inwardSign * 0.085, 0.028, 0, 0.03, 0.056, PLATFORM_LENGTH, skirtingTrimMat);
      addBox(wallX + inwardSign * 0.09, 3.36, 0, 0.05, 0.05, PLATFORM_LENGTH, ceilingShadowTrimMat);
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
      const routeDiagram = this.signage.createRouteDiagramTexture(
        station.index,
        routeDir,
        arrowSide,
        routeServiceLine,
        routeHeaderOverride,
      );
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
      destinationText: string,
    ): void => {
      const handle = this.signage.createLiveLedScreen(screenDir, destinationText);
      ledScreens.push({ handle, dir: screenDir });
      textureDisposers.push(handle.dispose);

      const ledScreenMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: handle.texture,
          emissiveMap: handle.texture,
          emissive: '#FFFFFF',
          emissiveIntensity: 0.82,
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

      // Glossy speckled black granite inlay around staircase/escalator landing (matches refs/m7kazimkarabekir.jpg)
      addBox(0, 0.004, 4.9, 5.2, 0.008, 6.2, blackGraniteMat);

      // Continuous ribbed yellow tactile paving strips along both PAKS edges + stair landing connectors
      addBox(-4.4, 0.007, 0, 0.56, 0.014, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(4.4, 0.007, 0, 0.56, 0.014, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(0, 0.007, 6.6, 8.8, 0.014, 0.56, tactileCrossMat);
      addBox(-1.1, 0.007, 4.4, 0.56, 0.014, 4.4, tactileShortZMat);

      // Platform end bulkhead walls (Z = -46 and Z = +46), width 10.9m to clear train body at x ±5.63
      addBox(0, 2.25, -PLATFORM_HALF_LEN - 0.15, 10.9, 4.5, 0.3, wallPanelMat, true);
      addBox(0, 2.25, PLATFORM_HALF_LEN + 0.15, 10.9, 4.5, 0.3, wallPanelMat, true);
      // Dark skirting & ceiling shadow reveal trim on platform end walls
      addBox(0, 0.06, -PLATFORM_HALF_LEN + 0.02, 10.7, 0.12, 0.04, skirtingTrimMat);
      addBox(0, 0.06, PLATFORM_HALF_LEN - 0.02, 10.7, 0.12, 0.04, skirtingTrimMat);
      addBox(0, 3.72, -PLATFORM_HALF_LEN + 0.02, 10.7, 0.1, 0.04, ceilingShadowTrimMat);
      addBox(0, 3.72, PLATFORM_HALF_LEN - 0.02, 10.7, 0.1, 0.04, ceilingShadowTrimMat);

      // Structural support columns clad in seamed composite panels with dark floor plinth & ceiling collars
      for (const cz of [-32, -16, 16, 32]) {
        addBox(0, 2.0, cz, 0.65, 4.0, 0.65, columnCladdingMat, true);
        addBox(0, 2.3, cz, 0.69, 0.16, 0.69, pinkAccentMat);
        addBox(0, 0.07, cz, 0.71, 0.14, 0.71, skirtingTrimMat);
        addBox(0, 3.74, cz, 0.71, 0.12, 0.71, ceilingShadowTrimMat);
      }

      // Full-height PAKS + Track Beds on BOTH sides
      // Side A (-X): Main Line westbound ("Mahmutbey Yönü", turnaround eastbound at Mahmutbey)
      // Side B (+X): Mecidiyeköy -> Yıldız Shuttle ("Fulya - Yıldız Yönü (Aktarma)"), stations 3..16 -> Main Line eastbound ("Mecidiyeköy Yönü")
      buildPaksAndTrack(
        'mahmutbey',
        -5.35,
        +1,
        isMahmutbey ? 'YILDIZ' : 'MAHMUTBEY',
        isMahmutbey ? 'right' : 'left',
        'MAIN',
        sideATitle,
      );
      buildPaksAndTrack(
        'yildiz',
        +5.35,
        -1,
        'YILDIZ',
        'left',
        isMecidiyekoy ? 'SHUTTLE' : 'MAIN',
        sideBTitle,
      );

      // Exposed dark ceiling plenum slab (y = 4.42m) SPLIT cleanly around stairwell opening so ZERO slab slices across stairs!
      const ceilHoleMinX = shaftMinX - 0.12;
      const ceilHoleMaxX = shaftMaxX + 0.12;
      const ceilHoleMinZ = STAIR_TOP_Z - 0.15;
      const ceilHoleMaxZ = CUTOUT_END_Z + 0.14;

      const addPlatformCeilingSlab = (x1: number, x2: number, z1: number, z2: number): void => {
        const w = x2 - x1;
        const d = z2 - z1;
        if (w <= 0.05 || d <= 0.05) return;
        addBox((x1 + x2) / 2, 4.42, (z1 + z2) / 2, w, 0.2, d, darkCeilingMat);
      };
      addPlatformCeilingSlab(-5.6, 5.6, -PLATFORM_HALF_LEN, ceilHoleMinZ);
      addPlatformCeilingSlab(-5.6, 5.6, ceilHoleMaxZ, PLATFORM_HALF_LEN);
      addPlatformCeilingSlab(-5.6, ceilHoleMinX, ceilHoleMinZ, ceilHoleMaxZ);
      addPlatformCeilingSlab(ceilHoleMaxX, 5.6, ceilHoleMinZ, ceilHoleMaxZ);

      // Longitudinal dark ceiling grid beams: outer beams (-4, +4) full-length, inner beams (-2, 0, +2) split around stairwell!
      const outerLongBeams = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.1, 0.14, PLATFORM_LENGTH)),
        gridMetalMat,
        2,
      );
      [-4.0, 4.0].forEach((bx, i) => {
        dummy.position.set(bx, 3.74, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        outerLongBeams.setMatrixAt(i, dummy.matrix);
      });
      outerLongBeams.instanceMatrix.needsUpdate = true;
      root.add(outerLongBeams);

      const northInnerLen = ceilHoleMinZ - -PLATFORM_HALF_LEN;
      const southInnerLen = PLATFORM_HALF_LEN - ceilHoleMaxZ;
      const innerNorthBeams = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.1, 0.14, northInnerLen)),
        gridMetalMat,
        3,
      );
      const innerSouthBeams = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.1, 0.14, southInnerLen)),
        gridMetalMat,
        3,
      );
      [-2.0, 0.0, 2.0].forEach((bx, i) => {
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);

        dummy.position.set(bx, 3.74, (-PLATFORM_HALF_LEN + ceilHoleMinZ) / 2);
        dummy.updateMatrix();
        innerNorthBeams.setMatrixAt(i, dummy.matrix);

        dummy.position.set(bx, 3.74, (ceilHoleMaxZ + PLATFORM_HALF_LEN) / 2);
        dummy.updateMatrix();
        innerSouthBeams.setMatrixAt(i, dummy.matrix);
      });
      innerNorthBeams.instanceMatrix.needsUpdate = true;
      innerSouthBeams.instanceMatrix.needsUpdate = true;
      root.add(innerNorthBeams, innerSouthBeams);

      // Cross grid beams (avoiding stairwell cutout, plus crisp framing beams at stairwell north & south edges)
      const crossBeamZs: number[] = [ceilHoleMinZ, ceilHoleMaxZ];
      for (let z = -44; z <= 44; z += 4) {
        if (z > ceilHoleMinZ - 0.5 && z < ceilHoleMaxZ + 0.5) continue;
        crossBeamZs.push(z);
      }
      const crossBeams = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(10.6, 0.12, 0.1)),
        gridMetalMat,
        crossBeamZs.length,
      );
      for (let i = 0; i < crossBeamZs.length; i++) {
        dummy.position.set(0, 3.74, crossBeamZs[i]);
        dummy.rotation.set(0, 0, 0);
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
        const inShaftZ = z > ceilHoleMinZ - 1.0 && z < ceilHoleMaxZ + 1.0;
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

      // Hanging Station Name Signs, Directional Signs & Glowing Green "Çıkış" Exit Signs
      for (const sz of [-26, -10, 10, 26]) {
        addHangingSign(-3.3, 2.9, sz, 2.5, 0.56, 3.74, stationSignMat, stationSignMat, 0);
        addHangingSign(3.3, 2.9, sz, 2.5, 0.56, 3.74, stationSignMat, stationSignMat, 0);
      }
      addHangingSign(-3.1, 2.88, 6.2, 2.3, 0.52, 3.74, mahmutbeyDirSignMat, mahmutbeyDirSignMat, 0);
      addHangingSign(3.1, 2.88, 6.2, 2.3, 0.52, 3.74, yildizDirSignMat, yildizDirSignMat, 0);

      for (const ez of [-14, 15]) {
        addGreenExitSign(-3.15, 3.42, ez, 3.74, 0);
        addGreenExitSign(3.15, 3.42, ez, 3.74, 0);
      }

      // Live LED Departure Screens on both track sides
      const sideALedDest = isMahmutbey ? 'Mecidiyeköy' : 'Mahmutbey';
      const sideBLedDest = isMecidiyekoy ? 'Fulya - Yıldız' : 'Mecidiyeköy';
      for (const lz of [-18, 18]) {
        addLiveLedScreen(-3.4, 2.86, lz, 3.74, 'MAHMUTBEY', sideALedDest);
        addLiveLedScreen(3.4, 2.86, lz, 3.74, 'YILDIZ', sideBLedDest);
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

      // Glossy black granite inlay at foot of staircase/escalator
      addBox(shaftMidX, 0.004, 4.1, shaftW + 0.6, 0.008, 4.2, blackGraniteMat);

      // Continuous ribbed yellow tactile strip along PAKS edge + connector to stairs
      addBox(-3.45, 0.007, 0, 0.56, 0.014, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(-1.6, 0.007, 4.0, 3.7, 0.014, 0.56, tactileCrossMat);

      // End bulkhead walls (clearing train body at -4.63) + dark floor skirting & ceiling reveal trim
      addBox((-4.45 + 3.0) / 2, 2.35, -PLATFORM_HALF_LEN - 0.15, 7.45, 4.7, 0.3, wallPanelMat, true);
      addBox((-4.45 + 3.0) / 2, 2.35, PLATFORM_HALF_LEN + 0.15, 7.45, 4.7, 0.3, wallPanelMat, true);
      addBox((-4.45 + 2.8) / 2, 0.06, -PLATFORM_HALF_LEN + 0.02, 7.2, 0.12, 0.04, skirtingTrimMat);
      addBox((-4.45 + 2.8) / 2, 0.06, PLATFORM_HALF_LEN - 0.02, 7.2, 0.12, 0.04, skirtingTrimMat);

      // Full-height PAKS + Track Bed on -X side (matches refs/m7yildiz.jpg)
      const sideDir: MetroDirection = station.index === 0 ? 'MAHMUTBEY' : activeDirection;
      const arrowSide: 'left' | 'right' = sideDir === 'MAHMUTBEY' ? 'left' : 'right';
      const sideHeaderLabel = sideDir === 'MAHMUTBEY' ? 'Mecidiyeköy Yönü' : 'Yıldız Yönü';
      buildPaksAndTrack(
        sideDir === 'MAHMUTBEY' ? 'mahmutbey' : 'yildiz',
        -4.35,
        +1,
        sideDir,
        arrowSide,
        'SHUTTLE',
        sideHeaderLabel,
      );

      // Curved light-gray PBR composite cladding wall panels on +X side (split cleanly around stairwell bay!)
      const bayMinZ = STAIR_TOP_Z - 0.15;
      const bayMaxZ = CUTOUT_END_Z + 0.14;
      const wallSegs = 12;
      const profilePts: Array<[number, number]> = [];
      for (let i = 0; i <= wallSegs; i++) {
        const t = i / wallSegs;
        const y = t * 3.75;
        // Authentic NATM tunnel curve bending subtly inward toward top
        const x = 2.82 - Math.pow(t, 1.55) * 0.95;
        profilePts.push([x, y]);
      }

      const addCurvedWallSpan = (zStart: number, zEnd: number): void => {
        const spanLen = zEnd - zStart;
        if (spanLen <= 0.1) return;
        const spanPbr = clonePbrSet(this.sharedWallCladding, Math.max(1, spanLen / 2.4), 2);
        const curvedWallMat = trackMat(
          new THREE.MeshStandardMaterial({
            map: spanPbr.map,
            roughnessMap: spanPbr.roughnessMap,
            bumpMap: spanPbr.bumpMap,
            bumpScale: 0.018,
            color: '#DCE1E8',
            roughness: 1.0,
            metalness: 0.12,
            envMapIntensity: 0.98,
            side: THREE.DoubleSide,
          }),
        );

        const arcPositions: number[] = [];
        const arcUvs: number[] = [];
        const arcIndices: number[] = [];
        const zSlices = [zStart, zEnd];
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

        // Dark recessed metallic floor skirting channel & upper crown shadow trim (matches refs/m7yildiz.jpg)
        addBox(2.79, 0.06, (zStart + zEnd) / 2, 0.08, 0.12, spanLen, skirtingTrimMat);
        addBox(1.88, 3.74, (zStart + zEnd) / 2, 0.12, 0.1, spanLen, ceilingShadowTrimMat);
      };

      addCurvedWallSpan(-PLATFORM_HALF_LEN, bayMinZ);
      addCurvedWallSpan(bayMaxZ, PLATFORM_HALF_LEN);

      // Curved wall collider on +X edge
      player.addWallCollider({
        minX: 2.65,
        maxX: 3.1,
        minY: 0,
        maxY: 4.5,
        minZ: -PLATFORM_HALF_LEN,
        maxZ: PLATFORM_HALF_LEN,
      });

      // Dark vaulted tunnel crown ceiling arch SPLIT around the stairwell opening (no black arch cutting across stairs!)
      const vaultMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#12151B',
          roughness: 0.9,
          metalness: 0.1,
          side: THREE.BackSide,
        }),
      );
      const addVaultSpan = (zStart: number, zEnd: number): void => {
        const spanLen = zEnd - zStart;
        if (spanLen <= 0.1) return;
        const vaultGeo = trackGeo(
          new THREE.CylinderGeometry(4.4, 4.4, spanLen, 18, 1, true, -Math.PI * 0.42, Math.PI * 0.84),
        );
        vaultGeo.rotateX(Math.PI / 2);
        const vaultMesh = new THREE.Mesh(vaultGeo, vaultMat);
        vaultMesh.position.set(-1.3, 1.35, (zStart + zEnd) / 2);
        root.add(vaultMesh);
      };
      addVaultSpan(-PLATFORM_HALF_LEN, bayMinZ);
      addVaultSpan(bayMaxZ, PLATFORM_HALF_LEN);

      // Architectural stairwell-bay ceiling & transition bulkheads sealing the vaulted crown flush beneath concourse slab (y <= 4.68)
      const bayLen = bayMaxZ - bayMinZ;
      const bayCenterZ = (bayMinZ + bayMaxZ) / 2;
      const westWalkW = shaftMinX - 0.12 - -4.45;
      const westWalkCenterX = (-4.45 + (shaftMinX - 0.12)) / 2;
      // Flat ceiling over west walkway beside stairs (x in [-4.45 .. shaftMinX - 0.12])
      addBox(westWalkCenterX, 4.42, bayCenterZ, westWalkW, 0.2, bayLen, darkCeilingMat);
      // Vertical composite fascia above west PAKS sealing plenum (x = -4.35, y = 3.35 .. 4.68)
      addBox(-4.35, 4.015, bayCenterZ, 0.2, 1.33, bayLen + 0.2, bulkheadCladdingMat);
      // North & South vertical portal headers over west walkway closing vault arch into concourse slab (y = 3.82 .. 4.68)
      addBox(westWalkCenterX, 4.25, bayMinZ, westWalkW + 0.12, 0.86, 0.2, bulkheadCladdingMat);
      addBox(westWalkCenterX, 4.25, bayMaxZ, westWalkW + 0.12, 0.86, 0.2, bulkheadCladdingMat);
      // South curved-wall architectural pilaster bridging cut edge cleanly into east stairwell bulkhead
      addBox(2.67, 1.88, bayMaxZ, 0.38, 3.76, 0.22, bulkheadCladdingMat);
      addBox(2.67, 0.06, bayMaxZ + 0.12, 0.4, 0.12, 0.04, skirtingTrimMat);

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

      // Live LED Departure Screens, directional sign & glowing green "Çıkış" exit signs along vaulted promenade
      const sideLedDest = sideDir === 'MAHMUTBEY' ? 'Mecidiyeköy' : 'Yıldız';
      for (const lz of [-20, 8, 28]) {
        addLiveLedScreen(-2.9, 2.95, lz, 3.85, sideDir, sideLedDest);
      }
      for (const ez of [-12, 16]) {
        addGreenExitSign(-2.72, 3.48, ez, 3.85, 0);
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
