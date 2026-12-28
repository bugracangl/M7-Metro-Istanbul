import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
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
  structureType: StationData['structureType'];
  concourseY: number;
  platformSafeXRange: [number, number];
  setDoorsOpen: (side: PaksSide | 'both', openRatio: number) => void;
  setTrainEta: (direction: MetroDirection, etaSec: number | null, docked: boolean) => void;
  setDoorIndicator: (side: PaksSide | 'both', level: number) => void;
  setOutdoorFactor: (outdoorFactor: number) => void;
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
const VIADUCT_CONCOURSE_Y = -5.0;
const VIADUCT_CONCOURSE_CEILING_Y = -1.42;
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
  private readonly sharedPerforatedMetal: THREE.CanvasTexture;
  private readonly sharedViaductSky: THREE.CanvasTexture;
  private readonly sharedApartmentFacade: THREE.CanvasTexture;
  private readonly sharedSunlightStreaks: THREE.CanvasTexture;

  constructor(private readonly signage: SignageGenerator) {
    this.sharedLightGranite = this.signage.createGraniteTileTextures('light');
    this.sharedDarkGranite = this.signage.createGraniteTileTextures('dark');
    this.sharedWallCladding = this.signage.createWallCladdingTextures();
    this.sharedStairTextures = this.signage.createStairTreadTextures();
    this.sharedEscStepTextures = this.signage.createEscalatorStepTextures();
    this.sharedTactile = this.signage.createTactileYellowTextures();
    this.sharedBoardingTex = this.signage.createBoardingDecalTexture();
    this.sharedReaderTex = this.signage.createIstanbulkartReaderTexture();
    this.sharedPerforatedMetal = this.signage.createPerforatedMetalTexture();
    this.sharedViaductSky = this.signage.createViaductSkyTexture();
    this.sharedApartmentFacade = this.signage.createApartmentFacadeTexture();
    this.sharedSunlightStreaks = this.signage.createSunlightStreakTexture();
  }

  public dispose(): void {
    const disposeSet = (set: PbrTextureSet): void => {
      set.map.dispose();
      set.roughnessMap.dispose();
      set.bumpMap.dispose();
    };
    disposeSet(this.sharedLightGranite);
    disposeSet(this.sharedDarkGranite);
    disposeSet(this.sharedWallCladding);
    disposeSet(this.sharedStairTextures.tread);
    disposeSet(this.sharedStairTextures.riser);
    disposeSet(this.sharedEscStepTextures);
    disposeSet(this.sharedTactile);
    this.sharedBoardingTex.dispose();
    this.sharedReaderTex.dispose();
    this.sharedPerforatedMetal.dispose();
    this.sharedViaductSky.dispose();
    this.sharedApartmentFacade.dispose();
    this.sharedSunlightStreaks.dispose();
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
    const sharedLedScreens = new Map<
      string,
      { handle: LiveLedScreenHandle; mat: THREE.MeshStandardMaterial }
    >();
    const etaOverridePool: Record<MetroDirection, LiveLedOverride> = {
      MAHMUTBEY: { etaSec: 0, docked: false },
      YILDIZ: { etaSec: 0, docked: false },
    };
    const etaOverrides: Record<MetroDirection, LiveLedOverride | null> = {
      MAHMUTBEY: null,
      YILDIZ: null,
    };
    const turnstiles: TurnstileGateState[] = [];
    const paksWalls: PaksWallRuntime[] = [];

    // Viaduct outdoor atmosphere handles faded cleanly to 0 inside underground tunnels
    let viaductSkyDome: THREE.Mesh | null = null;
    let viaductSkyDomeMat: THREE.MeshBasicMaterial | null = null;
    let viaductSunNorthMat: THREE.MeshBasicMaterial | null = null;
    let viaductSunSouthMat: THREE.MeshBasicMaterial | null = null;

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
    const isViaduct = station.structureType === 'viaduct';
    const concourseY = isViaduct ? VIADUCT_CONCOURSE_Y : CONCOURSE_Y;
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
        envMapIntensity: 0.95,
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
        envMapIntensity: 0.95,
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
        clearcoat: 0.55,
        clearcoatRoughness: 0.14,
        envMapIntensity: 1.05,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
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
        emissiveIntensity: 1.28,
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
        envMapIntensity: 0.95,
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
        envMapIntensity: 0.92,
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
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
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
      arrow: isViaduct ? 'up' : 'down',
      variant: 'metro',
      transferBadges: station.transfers.length > 0 ? station.transfers : undefined,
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
      transferBadges: station.transfers.length > 0 ? station.transfers : undefined,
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
      transferBadges: station.transfers.length > 0 ? station.transfers : undefined,
    });
    textureDisposers.push(sideBDirSign.dispose);
    const yildizDirSignMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: sideBDirSign.texture,
        roughness: 0.35,
        metalness: 0.08,
      }),
    );

    // Authentic Çıkış 1 / Çıkış 2 exit directory boards (hanging & wall variants) for all 17 stations
    const exitDirHanging = this.signage.createExitDirectoryTexture(station, 'hanging');
    textureDisposers.push(exitDirHanging.dispose);
    const exitDirHangingMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: exitDirHanging.texture,
        roughness: 0.34,
        metalness: 0.06,
      }),
    );

    const exitDirWall = this.signage.createExitDirectoryTexture(station, 'wall');
    textureDisposers.push(exitDirWall.dispose);
    const exitDirWallMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: exitDirWall.texture,
        roughness: 0.34,
        metalness: 0.06,
      }),
    );

    // Dedicated transfer signboard (displays official Metrobüs logo + M2 badge at Mecidiyeköy, etc.)
    let transferSignMat: THREE.MeshStandardMaterial | null = null;
    if (station.transfers.length > 0) {
      const transferSign = this.signage.createWayfindingTexture({
        title: isMecidiyekoy ? 'M2 Metro · Metrobüs' : `${station.transfers.join(' / ')} Aktarma`,
        subtitle: station.transferTextTr,
        arrow: 'up',
        variant: 'metro',
        showLogo: false,
        transferBadges: station.transfers,
      });
      textureDisposers.push(transferSign.dispose);
      transferSignMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: transferSign.texture,
          roughness: 0.34,
          metalness: 0.08,
        }),
      );
    }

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

    // Static opaque geometry batcher: merges repeated boxes/cylinders by (material, shadow) bucket
    interface StaticBatchBucket {
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      geometries: THREE.BufferGeometry[];
    }
    const staticBatchBuckets = new Map<string, StaticBatchBucket>();

    const pushStaticGeometry = (
      rawGeo: THREE.BufferGeometry,
      material: THREE.Material,
      castShadow = false,
      receiveShadow = true,
    ): void => {
      if (material.transparent) {
        const mesh = new THREE.Mesh(trackGeo(rawGeo), material);
        mesh.castShadow = castShadow;
        mesh.receiveShadow = receiveShadow;
        root.add(mesh);
        return;
      }

      let geo = rawGeo;
      if (geo.index) {
        const nonIndexed = geo.toNonIndexed();
        geo.dispose();
        geo = nonIndexed;
      }
      if (!geo.getAttribute('normal')) {
        geo.computeVertexNormals();
      }
      if (!geo.getAttribute('uv')) {
        const count = geo.getAttribute('position').count;
        geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
      }
      for (const attrName of Object.keys(geo.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
          geo.deleteAttribute(attrName);
        }
      }

      const key = `${material.uuid}|${castShadow ? 1 : 0}|${receiveShadow ? 1 : 0}`;
      let bucket = staticBatchBuckets.get(key);
      if (!bucket) {
        bucket = { material, castShadow, receiveShadow, geometries: [] };
        staticBatchBuckets.set(key, bucket);
      }
      bucket.geometries.push(geo);
    };

    const flushStaticBatches = (): void => {
      for (const bucket of staticBatchBuckets.values()) {
        if (bucket.geometries.length === 0) continue;
        const merged =
          bucket.geometries.length === 1
            ? bucket.geometries[0]
            : mergeGeometries(bucket.geometries, false);
        if (bucket.geometries.length > 1) {
          for (const g of bucket.geometries) g.dispose();
        }
        if (merged) {
          trackGeo(merged);
          const mesh = new THREE.Mesh(merged, bucket.material);
          mesh.castShadow = bucket.castShadow;
          mesh.receiveShadow = bucket.receiveShadow;
          root.add(mesh);
        }
        bucket.geometries.length = 0;
      }
      staticBatchBuckets.clear();
    };

    // Helper for adding static box with optional AABB WallCollider (batched for opaque materials)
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
    ): void => {
      if (material.transparent) {
        const mesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(sx, sy, sz)), material);
        mesh.position.set(cx, cy, cz);
        mesh.castShadow = castShadow;
        mesh.receiveShadow = receiveShadow;
        root.add(mesh);
      } else {
        const geo = new THREE.BoxGeometry(sx, sy, sz);
        geo.translate(cx, cy, cz);
        pushStaticGeometry(geo, material, castShadow, receiveShadow);
      }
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
    };

    // Helper for double-sided hanging sign with suspension rods (single 6-material box = zero Z-fighting)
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
      const signMesh = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(width + 0.02, height + 0.02, 0.054)),
        [aluminumMat, aluminumMat, aluminumMat, aluminumMat, frontMat, backMat],
      );
      signMesh.position.set(x, y, z);
      signMesh.rotation.y = rotY;
      root.add(signMesh);

      const rodLen = Math.max(0.12, ceilingY - (y + height / 2));
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      for (const rx of [-width * 0.36, width * 0.36]) {
        const rodGeo = new THREE.CylinderGeometry(0.014, 0.014, rodLen, 8);
        rodGeo.translate(x + rx * cosR, y + height / 2 + rodLen / 2, z - rx * sinR);
        pushStaticGeometry(rodGeo, stainlessMat, false, false);
      }
    };

    // Helper for double-sided glowing emerald-green "Çıkış" exit lightbox (single 6-material box = zero Z-fighting)
    const addGreenExitSign = (
      x: number,
      y: number,
      z: number,
      ceilingY: number,
      rotY = 0,
    ): void => {
      const width = 0.72;
      const height = 0.27;
      const signMesh = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(width + 0.02, height + 0.02, 0.068)),
        [darkSteelMat, darkSteelMat, darkSteelMat, darkSteelMat, greenExitSignMat, greenExitSignMat],
      );
      signMesh.position.set(x, y, z);
      signMesh.rotation.y = rotY;
      root.add(signMesh);

      const rodLen = Math.max(0.1, ceilingY - (y + height / 2));
      const cosR = Math.cos(rotY);
      const sinR = Math.sin(rotY);
      for (const rx of [-width * 0.32, width * 0.32]) {
        const rodGeo = new THREE.CylinderGeometry(0.01, 0.01, rodLen, 6);
        rodGeo.translate(x + rx * cosR, y + height / 2 + rodLen / 2, z - rx * sinR);
        pushStaticGeometry(rodGeo, stainlessMat, false, false);
      }
    };

    const dummy = new THREE.Object3D();

    // Helper for suspended Live LED Departure Screen (matches refs/m7yildiz.jpg & refs/orig.jpg)
    // Shares 1 CanvasTexture & material per (screenDir, destinationText) to cut texture memory & uploads by 50-67%
    const addLiveLedScreen = (
      x: number,
      y: number,
      z: number,
      ceilingY: number,
      screenDir: MetroDirection,
      destinationText: string,
    ): void => {
      const screenKey = `${screenDir}|${destinationText}`;
      let shared = sharedLedScreens.get(screenKey);
      if (!shared) {
        const handle = this.signage.createLiveLedScreen(screenDir, destinationText);
        ledScreens.push({ handle, dir: screenDir });
        textureDisposers.push(handle.dispose);

        const mat = trackMat(
          new THREE.MeshStandardMaterial({
            map: handle.texture,
            emissiveMap: handle.texture,
            emissive: '#FFFFFF',
            emissiveIntensity: 0.82,
            roughness: 0.2,
            metalness: 0.05,
          }),
        );
        shared = { handle, mat };
        sharedLedScreens.set(screenKey, shared);
      }

      // Dark metallic outer bezel housing (depth 0.106 -> ±0.053) batched into static darkSteelMat
      addBox(x, y, z, 1.78, 0.52, 0.106, darkSteelMat, false, false, false);

      // Double-sided glowing LED core protruding +0.018m past housing on both faces (±0.071 -> zero Z-fighting)
      const screenCore = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(1.68, 0.44, 0.142)),
        [darkSteelMat, darkSteelMat, darkSteelMat, darkSteelMat, shared.mat, shared.mat],
      );
      screenCore.position.set(x, y, z);
      root.add(screenCore);

      const rodLen = Math.max(0.22, ceilingY - (y + 0.26));
      for (const rx of [-0.62, 0.62]) {
        const rodGeo = new THREE.CylinderGeometry(0.018, 0.018, rodLen, 8);
        rodGeo.translate(x + rx, y + 0.26 + rodLen / 2, z);
        pushStaticGeometry(rodGeo, stainlessMat, false, false);
      }
    };

    // Shared builder for 5 modern stainless-steel interactive turnstiles at Z = TURNSTILE_Z
    const buildTurnstileRow = (yBase: number, cMinX: number, cMaxX: number): void => {
      const cabinetXs = [-3.0, -1.8, -0.6, 0.6, 1.8, 3.0];
      const aisleXs = [-2.4, -1.2, 0.0, 1.2, 2.4];

      for (const cx of cabinetXs) {
        addBox(cx, yBase + 0.5, TURNSTILE_Z, 0.26, 1.0, 1.36, stainlessMat, true, true, true);
        addBox(cx, yBase + 0.03, TURNSTILE_Z, 0.28, 0.06, 1.4, skirtingTrimMat);
        addBox(cx, yBase + 1.02, TURNSTILE_Z, 0.27, 0.04, 1.32, blackGraniteMat);
        addBox(cx, yBase + 0.5, TURNSTILE_Z - 0.69, 0.24, 0.92, 0.05, darkSteelMat);
        addBox(cx, yBase + 0.5, TURNSTILE_Z + 0.69, 0.24, 0.92, 0.05, darkSteelMat);
      }

      // Side glass barriers closing the rest of the concourse width
      const leftBarrierW = Math.abs(cMinX - -3.13);
      addBox((cMinX + -3.13) / 2, yBase + 0.62, TURNSTILE_Z, leftBarrierW, 1.24, 0.06, barrierGlassMat);
      addBox((cMinX + -3.13) / 2, yBase + 1.25, TURNSTILE_Z, leftBarrierW, 0.06, 0.08, stainlessMat);
      addBox((cMinX + -3.13) / 2, yBase + 0.05, TURNSTILE_Z, leftBarrierW, 0.1, 0.09, skirtingTrimMat);
      player.addWallCollider({
        minX: cMinX,
        maxX: -3.13,
        minY: yBase,
        maxY: yBase + 2.5,
        minZ: TURNSTILE_Z - 0.18,
        maxZ: TURNSTILE_Z + 0.18,
      });

      const rightBarrierW = Math.abs(cMaxX - 3.13);
      addBox((3.13 + cMaxX) / 2, yBase + 0.62, TURNSTILE_Z, rightBarrierW, 1.24, 0.06, barrierGlassMat);
      addBox((3.13 + cMaxX) / 2, yBase + 1.25, TURNSTILE_Z, rightBarrierW, 0.06, 0.08, stainlessMat);
      addBox((3.13 + cMaxX) / 2, yBase + 0.05, TURNSTILE_Z, rightBarrierW, 0.1, 0.09, skirtingTrimMat);
      player.addWallCollider({
        minX: 3.13,
        maxX: cMaxX,
        minY: yBase,
        maxY: yBase + 2.5,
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

        const leftFlap = new THREE.Mesh(flapGeo, flapGlassMat);
        leftFlap.position.set(ax - 0.23, yBase + 0.56, TURNSTILE_Z);
        root.add(leftFlap);

        const rightFlap = new THREE.Mesh(flapGeo, flapGlassMat);
        rightFlap.position.set(ax + 0.23, yBase + 0.56, TURNSTILE_Z);
        root.add(rightFlap);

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
        readerPad.position.set(rightCabX, yBase + 1.046, TURNSTILE_Z - 0.45);
        readerPad.rotation.x = -Math.PI / 2 + 0.18;
        interactGroup.add(readerPad);

        const statusBar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.05, 0.04)), statusMat);
        statusBar.position.set(rightCabX, yBase + 0.9, TURNSTILE_Z - 0.72);
        interactGroup.add(statusBar);

        const hitBox = new THREE.Mesh(hitBoxGeo, hitBoxMat);
        hitBox.position.set(ax, yBase + 1.2, TURNSTILE_Z - 0.45);
        interactGroup.add(hitBox);

        const gateCollider: WallCollider = {
          minX: ax - 0.46,
          maxX: ax + 0.46,
          minY: yBase,
          maxY: yBase + 1.6,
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
    };

    // =========================================================================
    // 1. CONCOURSE (TURNİKE HOLÜ) & 2. STAIR/ESCALATOR SHAFT
    //    Underground: Upper concourse y = +5.0 -> stairs DOWN to platform y = 0.0
    //    Viaduct:     Ground concourse y = -5.0 -> stairs UP to platform y = 0.0
    // =========================================================================
    const concourseMinX = -7.5;
    const concourseMaxX = 7.5;
    const concourseMinZ = -24.0;
    const concourseMaxZ = 5.5;
    const slabThickness = 0.35;
    const shaftW = shaftMaxX - shaftMinX;

    if (!isViaduct) {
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

      // Concourse dark skirting base & upper ceiling contact-shadow trim (E/W trimmed 0.08m to butt N/S cleanly)
      addBox(0, CONCOURSE_Y + 0.06, concourseMinZ + 0.02, 15.0, 0.12, 0.04, skirtingTrimMat);
      addBox(0, CONCOURSE_Y + 0.06, concourseMaxZ - 0.02, 15.0, 0.12, 0.04, skirtingTrimMat);
      addBox(concourseMinX + 0.02, CONCOURSE_Y + 0.06, -9.25, 0.04, 0.12, 29.42, skirtingTrimMat);
      addBox(concourseMaxX - 0.02, CONCOURSE_Y + 0.06, -9.25, 0.04, 0.12, 29.42, skirtingTrimMat);

      addBox(0, CONCOURSE_CEILING_Y - 0.05, concourseMinZ + 0.02, 15.0, 0.1, 0.04, ceilingShadowTrimMat);
      addBox(0, CONCOURSE_CEILING_Y - 0.05, concourseMaxZ - 0.02, 15.0, 0.1, 0.04, ceilingShadowTrimMat);
      addBox(concourseMinX + 0.02, CONCOURSE_CEILING_Y - 0.05, -9.25, 0.04, 0.1, 29.42, ceilingShadowTrimMat);
      addBox(concourseMaxX - 0.02, CONCOURSE_CEILING_Y - 0.05, -9.25, 0.04, 0.1, 29.42, ceilingShadowTrimMat);

      // Concourse wall M7 pink datum stripes + distinct per-station architectural accent band
      addBox(concourseMinX + 0.02, CONCOURSE_Y + 2.28, -9.25, 0.04, 0.14, 29.4, pinkAccentMat);
      addBox(concourseMaxX - 0.02, CONCOURSE_Y + 2.28, -9.25, 0.04, 0.14, 29.4, pinkAccentMat);
      addBox(concourseMinX + 0.02, CONCOURSE_Y + 2.04, -9.25, 0.04, 0.24, 29.4, accentPanelMat);
      addBox(concourseMaxX - 0.02, CONCOURSE_Y + 2.04, -9.25, 0.04, 0.24, 29.4, accentPanelMat);

      // Concourse street-entrance glass vestibule framing + authentic Çıkış 1 / Çıkış 2 directory behind spawn (Z = -23.95)
      addBox(0, CONCOURSE_Y + 1.35, -23.92, 4.4, 2.7, 0.08, barrierGlassMat);
      addBox(-2.2, CONCOURSE_Y + 1.35, -23.9, 0.12, 2.7, 0.14, stainlessMat);
      addBox(2.2, CONCOURSE_Y + 1.35, -23.9, 0.12, 2.7, 0.14, stainlessMat);
      addBox(0, CONCOURSE_Y + 2.72, -23.9, 4.52, 0.14, 0.14, stainlessMat);
      addHangingSign(0, CONCOURSE_Y + 2.74, -22.0, 2.6, 0.78, CONCOURSE_CEILING_Y - 0.3, exitDirHangingMat, exitDirHangingMat, 0);
      addGreenExitSign(0, CONCOURSE_Y + 2.94, -23.25, CONCOURSE_CEILING_Y - 0.3, 0);

      // Concourse wall-mounted Çıkış 1 / Çıkış 2 directory plaque beside entrance (clears wall & accent band cleanly)
      const concourseExitPlaque = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(1.45, 0.96)),
        exitDirWallMat,
      );
      concourseExitPlaque.position.set(concourseMinX + 0.06, CONCOURSE_Y + 1.4, -18.0);
      concourseExitPlaque.rotation.y = Math.PI / 2;
      root.add(concourseExitPlaque);

      // Concourse & stairwell top exposed dark ceiling plenum + open metal grid + white LEDs + accent/red panels
      const concourseGridY = CONCOURSE_CEILING_Y - 0.32; // 8.08m
      addBox(0, CONCOURSE_CEILING_Y + 0.14, -9.25, 15.4, 0.24, 30.0, darkCeilingMat);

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

      // Concourse ribbed yellow tactile guidance path (18mm proud of granite; non-overlapping T-junction)
      addBox(0, CONCOURSE_Y + 0.009, -18.8, 0.48, 0.018, 6.2, tactileShortZMat);
      if (Math.abs(shaftMidX) > 0.05) {
        // Stop longitudinal run cleanly at cross-strip north edge (-8.79) so T-junction has zero coplanar overlap
        addBox(0, CONCOURSE_Y + 0.009, -11.645, 0.48, 0.018, 5.71, tactileShortZMat);
        addBox(
          shaftMidX / 2,
          CONCOURSE_Y + 0.009,
          -8.55,
          Math.abs(shaftMidX) + 0.48,
          0.018,
          0.48,
          tactileCrossMat,
        );
      } else {
        addBox(0, CONCOURSE_Y + 0.009, -11.4, 0.48, 0.018, 6.2, tactileShortZMat);
      }

      // Concourse hanging signs: M7 Station Name, Peronlar, Çıkış 1/2 & Transfer boards (official Metrobüs logo at Mecidiyeköy)
      addHangingSign(0, CONCOURSE_Y + 2.55, -17.4, 2.7, 0.62, concourseGridY, stationSignMat, stationSignMat, Math.PI);
      addHangingSign(0, CONCOURSE_Y + 2.55, -12.2, 2.5, 0.58, concourseGridY, peronlarSignMat, exitDirHangingMat, Math.PI);
      if (transferSignMat) {
        addHangingSign(3.6, CONCOURSE_Y + 2.55, -12.2, 2.5, 0.58, concourseGridY, transferSignMat, transferSignMat, Math.PI);
      }
      addHangingSign(
        shaftMidX,
        CONCOURSE_Y + 2.55,
        -8.6,
        2.6,
        0.58,
        concourseGridY,
        peronlarSignMat,
        exitDirHangingMat,
        Math.PI,
      );
      addGreenExitSign(shaftMidX, CONCOURSE_Y + 2.74, -9.4, concourseGridY, 0);

      buildTurnstileRow(CONCOURSE_Y, concourseMinX, concourseMaxX);

      // Concourse glass balustrades & stainless stanchions around stairwell opening [shaftMinX..shaftMaxX] x [STAIR_TOP_Z..CUTOUT_END_Z]
      const cutoutLen = CUTOUT_END_Z - STAIR_TOP_Z;
      const cutoutMidZ = (STAIR_TOP_Z + CUTOUT_END_Z) / 2;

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

      dummy.position.set(stairLaneCenterX, topY + 0.008, frontZ - 0.012);
      dummy.updateMatrix();
      stairNosings.setMatrixAt(s, dummy.matrix);

      dummy.position.set(escLaneCenterX, topY - stepRise / 2, zPos);
      dummy.updateMatrix();
      escSteps.setMatrixAt(s, dummy.matrix);

      dummy.position.set(escLaneCenterX, topY + 0.008, frontZ - 0.01);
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

    // Textured ribbed yellow tactile comb plates at top and bottom of stationary escalator (32mm proud, clears granite)
    addBox(escLaneCenterX, CONCOURSE_Y + 0.009, STAIR_TOP_Z - 0.24, laneHalfW - 0.1, 0.018, 0.44, tactileCrossMat);
    addBox(escLaneCenterX, 0.016, STAIR_BOTTOM_Z + 0.24, laneHalfW - 0.1, 0.032, 0.44, tactileCrossMat);

    // =========================================================================
    // 2B. ARCHITECTURAL COMPOSITE STAIRWELL ENCLOSURE & SOFFIT BULKHEAD
    //     Eliminates any black void between platform (y=0) & concourse (y=5.0)
    // =========================================================================
    const concourseSlabBotY = CONCOURSE_Y - slabThickness; // 4.65m (cleanly below concourse floor slab)

    // Back wall under upper stair landing (capped cleanly at y=4.65 underside of concourse slab)
    addBox(shaftMidX, concourseSlabBotY / 2, STAIR_TOP_Z - 0.15, shaftW + 0.36, concourseSlabBotY, 0.3, bulkheadCladdingMat, false);
    addBox(shaftMidX, 0.06, STAIR_TOP_Z - 0.32, shaftW + 0.38, 0.12, 0.04, skirtingTrimMat);
    player.addWallCollider({
      minX: shaftMinX - 0.2,
      maxX: shaftMaxX + 0.2,
      minY: 0,
      maxY: 4.55,
      minZ: STAIR_TOP_Z - 0.32,
      maxZ: STAIR_TOP_Z,
    });

    // Left & right gray composite stairwell cheek walls capped at y=4.65 (zero coplanar Z-fighting with concourse floor!)
    const cheekLen = stairRun + 0.3;
    const cheekCenterZ = stairMidZ;
    addBox(shaftMinX - 0.12, concourseSlabBotY / 2, cheekCenterZ, 0.24, concourseSlabBotY, cheekLen, bulkheadCladdingMat, false);
    addBox(shaftMaxX + 0.12, concourseSlabBotY / 2, cheekCenterZ, 0.24, concourseSlabBotY, cheekLen, bulkheadCladdingMat, false);

    // Dark base skirting on platform outer faces + recessed upper shadow reveal inside slab cutout edge (below y=4.98)
    addBox(shaftMinX - 0.255, 0.06, cheekCenterZ, 0.03, 0.12, cheekLen + 0.04, skirtingTrimMat);
    addBox(shaftMaxX + 0.255, 0.06, cheekCenterZ, 0.03, 0.12, cheekLen + 0.04, skirtingTrimMat);
    addBox(shaftMinX + 0.018, CONCOURSE_Y - 0.075, cheekCenterZ, 0.03, 0.11, cheekLen, skirtingTrimMat);
    addBox(shaftMaxX - 0.018, CONCOURSE_Y - 0.075, cheekCenterZ, 0.03, 0.11, cheekLen, skirtingTrimMat);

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

    // Overhead architectural gray composite soffit bulkhead above lower stair/escalator entrance
    // Starts cleanly at cheek wall south face (z = 2.15) and caps cleanly at y = 4.65 (zero cheek/slab overlap!)
    const bulkheadStartZ = STAIR_BOTTOM_Z + 0.15; // 2.15m
    const bulkheadEndZ = CUTOUT_END_Z + 0.14; // 4.34m
    const bulkheadDepth = bulkheadEndZ - bulkheadStartZ;
    const bulkheadCenterZ = (bulkheadStartZ + bulkheadEndZ) / 2;
    const bulkheadBottomY = 3.48;
    const bulkheadHeight = concourseSlabBotY - bulkheadBottomY; // 1.17m (flush against concourse slab underside)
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
    // Crisp dark architectural shadow-reveal trim framing bottom edge of bulkhead soffit (non-overlapping corners)
    addBox(shaftMidX, bulkheadBottomY + 0.025, bulkheadEndZ + 0.015, bulkheadWidth + 0.06, 0.05, 0.03, skirtingTrimMat);
    addBox(shaftMidX, bulkheadBottomY + 0.025, bulkheadStartZ - 0.015, bulkheadWidth + 0.06, 0.05, 0.03, skirtingTrimMat);
    addBox(shaftMidX - bulkheadWidth / 2 - 0.015, bulkheadBottomY + 0.025, bulkheadCenterZ, 0.03, 0.05, bulkheadDepth, skirtingTrimMat);
    addBox(shaftMidX + bulkheadWidth / 2 + 0.015, bulkheadBottomY + 0.025, bulkheadCenterZ, 0.03, 0.05, bulkheadDepth, skirtingTrimMat);

    // Bright recessed square LED downlights embedded in the underside soffit above stair & escalator entry
    addBox(stairLaneCenterX, bulkheadBottomY - 0.018, bulkheadCenterZ, 0.82, 0.032, 0.82, ledEmissiveMat);
    addBox(escLaneCenterX, bulkheadBottomY - 0.018, bulkheadCenterZ, 0.82, 0.032, 0.82, ledEmissiveMat);

      // Glowing green "Çıkış" exit sign + M7 pink-bordered exit directory hanging beneath bulkhead
      addGreenExitSign(shaftMidX, 3.24, bulkheadEndZ + 0.18, bulkheadBottomY + 0.25, 0);
      addHangingSign(
        shaftMidX,
        2.82,
        bulkheadEndZ - 0.28,
        2.3,
        0.66,
        bulkheadBottomY,
        exitDirHangingMat,
        peronlarSignMat,
        0,
      );
    } else {
      // =======================================================================
      // VIADUCT GROUND ENTRANCE CONCOURSE (y = -5.0m .. -1.42m, refs/orig.jpg)
      // + ASCENDING STAIRCASE & ESCALATOR UP TO ELEVATED PLATFORM (y = 0.0m)
      // =======================================================================
      const vConcourseY = VIADUCT_CONCOURSE_Y;
      const vCeilY = VIADUCT_CONCOURSE_CEILING_Y;
      const vConcourseH = vCeilY - vConcourseY; // 3.58m
      const vMidY = vConcourseY + vConcourseH / 2;
      const vConcourseEndZ = -7.8;
      const vConcourseLen = vConcourseEndZ - concourseMinZ; // 16.2m
      const vConcourseMidZ = (concourseMinZ + vConcourseEndZ) / 2;

      const viaductConcreteMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#A7ADB6',
          roughness: 0.78,
          metalness: 0.06,
          envMapIntensity: 0.85,
        }),
      );

      const mosaicTex = this.signage.createConcourseMosaicTexture(station.accentColor);
      textureDisposers.push(() => mosaicTex.dispose());
      const concourseMosaicMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: mosaicTex,
          roughness: 0.42,
          metalness: 0.14,
          envMapIntensity: 0.9,
        }),
      );

      const portalBanner = this.signage.createViaductPortalTexture(station);
      textureDisposers.push(portalBanner.dispose);
      const portalBannerMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: portalBanner.texture,
          roughness: 0.36,
          metalness: 0.08,
        }),
      );

      // Continuous ground concourse granite floor slab (y = -5.0)
      addBox(0, vConcourseY - slabThickness / 2, vConcourseMidZ, 15.0, slabThickness, vConcourseLen, concourseFloorMat, false, false, true);
      player.addWalkableSurface({
        minX: concourseMinX,
        maxX: concourseMaxX,
        minZ: concourseMinZ,
        maxZ: vConcourseEndZ,
        minHeight: vConcourseY,
        maxHeight: vConcourseY,
        rampAxis: 'none',
      });

      // Concourse ceiling (underside of viaduct box-girder, stops cleanly before stairwell cutout at z = -8.4)
      const vCeilSpan = -8.4 - concourseMinZ;
      addBox(0, vCeilY + 0.08, (concourseMinZ + -8.4) / 2, 15.4, 0.18, vCeilSpan, viaductConcreteMat);
      for (const lz of [-21.5, -17.5, -13.5, -9.8]) {
        addBox(-4.2, vCeilY - 0.02, lz, 2.2, 0.04, 0.28, ledEmissiveMat);
        addBox(0, vCeilY - 0.02, lz, 2.2, 0.04, 0.28, ledEmissiveMat);
        addBox(4.2, vCeilY - 0.02, lz, 2.2, 0.04, 0.28, ledEmissiveMat);
      }

      // West & East architectural concrete viaduct concourse walls + skirting
      addBox(concourseMinX - 0.15, vMidY, vConcourseMidZ, 0.3, vConcourseH, vConcourseLen + 0.4, wallPanelMat, true);
      addBox(concourseMaxX + 0.15, vMidY, vConcourseMidZ, 0.3, vConcourseH, vConcourseLen + 0.4, wallPanelMat, true);
      addBox(concourseMinX + 0.02, vConcourseY + 0.06, vConcourseMidZ, 0.04, 0.12, vConcourseLen, skirtingTrimMat);
      addBox(concourseMaxX - 0.02, vConcourseY + 0.06, vConcourseMidZ, 0.04, 0.12, vConcourseLen, skirtingTrimMat);

      // North street entrance portal wall (z = -24.0) matching refs/orig.jpg concrete piers + arched white station header
      addBox(-6.05, vMidY, concourseMinZ - 0.15, 2.9, vConcourseH, 0.38, viaductConcreteMat, true);
      addBox(6.05, vMidY, concourseMinZ - 0.15, 2.9, vConcourseH, 0.38, viaductConcreteMat, true);
      // Clear daylight entrance glass bay
      addBox(0, vConcourseY + 1.25, concourseMinZ - 0.05, 9.2, 2.5, 0.08, barrierGlassMat, true);
      addBox(-4.6, vConcourseY + 1.25, concourseMinZ - 0.02, 0.12, 2.5, 0.14, stainlessMat);
      addBox(4.6, vConcourseY + 1.25, concourseMinZ - 0.02, 0.12, 2.5, 0.14, stainlessMat);
      // Arched off-white viaduct entrance fascia ("M7 ALİBEYKÖY İSTASYONU / M7 KAĞITHANE İSTASYONU · 2020 · GİRİŞ 1")
      const portalPanel = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(9.2, 1.16)),
        portalBannerMat,
      );
      portalPanel.position.set(0, vConcourseY + 2.98, concourseMinZ + 0.07);
      root.add(portalPanel);

      // Wall-mounted Çıkış 1 / Çıkış 2 directory plaque on west concourse wall
      const vExitPlaque = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(1.45, 0.96)),
        exitDirWallMat,
      );
      vExitPlaque.position.set(concourseMinX + 0.04, vConcourseY + 1.65, -18.2);
      vExitPlaque.rotation.y = Math.PI / 2;
      root.add(vExitPlaque);

      // South colorful mosaic feature wall (yellow/orange/gray/charcoal panels from refs/orig.jpg) cleanly below lintel
      const flankW = shaftMinX - concourseMinX; // 5.5m
      const mosaicH = vConcourseH - 0.24;
      const mosaicMidY = vConcourseY + mosaicH / 2;
      addBox(concourseMinX + flankW / 2, mosaicMidY, vConcourseEndZ + 0.15, flankW, mosaicH, 0.3, concourseMosaicMat, true);
      addBox(shaftMaxX + flankW / 2, mosaicMidY, vConcourseEndZ + 0.15, flankW, mosaicH, 0.3, concourseMosaicMat, true);
      // Viaduct concrete portal lintel framing top of stair bay (cleanly above mosaic flank walls)
      addBox(0, vCeilY - 0.12, vConcourseEndZ + 0.15, 15.2, 0.24, 0.34, viaductConcreteMat);

      // Tactile yellow path from spawn straight through center turnstile to foot of ascending stairs (18mm proud)
      addBox(0, vConcourseY + 0.009, -18.8, 0.48, 0.018, 6.2, tactileShortZMat);
      addBox(0, vConcourseY + 0.009, -11.4, 0.48, 0.018, 6.2, tactileShortZMat);

      // Overhead live LED departure display & wayfinding signs right above turnstiles (matches refs/orig.jpg!)
      addLiveLedScreen(0, vConcourseY + 2.74, -14.8, vCeilY, 'MAHMUTBEY', 'Mahmutbey');
      addHangingSign(-3.3, vConcourseY + 2.74, -14.8, 2.35, 0.56, vCeilY, peronlarSignMat, exitDirHangingMat, Math.PI);
      addHangingSign(3.3, vConcourseY + 2.74, -14.8, 2.35, 0.62, vCeilY, exitDirHangingMat, peronlarSignMat, Math.PI);
      addHangingSign(0, vConcourseY + 2.66, -21.8, 2.6, 0.78, vCeilY, exitDirHangingMat, exitDirHangingMat, 0);
      addGreenExitSign(0, vConcourseY + 3.12, -23.0, vCeilY, 0);

      // 5 interactive stainless-steel turnstiles at ground concourse level (y = -5.0)
      buildTurnstileRow(vConcourseY, concourseMinX, concourseMaxX);

      // --- Ascending Staircase + Stationary Escalator (z = -8.0 at y = -5.0 -> z = +2.0 at y = 0.0) ---
      const vStairStartZ = STAIR_TOP_Z; // -8.0 (bottom at y = -5.0)
      const vStairEndZ = STAIR_BOTTOM_Z; // +2.0 (top at y = 0.0)
      const vStairRun = vStairEndZ - vStairStartZ; // 10.0m
      const vRiseTotal = Math.abs(vConcourseY); // 5.0m
      const vStepCount = 28;
      const vStepDepth = vStairRun / vStepCount;
      const vStepRise = vRiseTotal / vStepCount;
      const vLaneHalfW = (shaftMaxX - shaftMinX - 0.24) / 2;
      const vStairLaneX = shaftMinX + vLaneHalfW / 2;
      const vEscLaneX = shaftMaxX - vLaneHalfW / 2;
      const vStairMidZ = (vStairStartZ + vStairEndZ) / 2;
      const vSlopeLen = Math.hypot(vStairRun, vRiseTotal);
      const vSlopeAngle = Math.atan2(vRiseTotal, vStairRun);

      // Smooth walkable ascending ramp (rampAxis 'z+' rises from -5.0 at minZ to 0.0 at maxZ)
      player.addWalkableSurface({
        minX: shaftMinX,
        maxX: shaftMaxX,
        minZ: vStairStartZ - 0.05,
        maxZ: vStairEndZ + 0.05,
        minHeight: vConcourseY,
        maxHeight: 0.0,
        rampAxis: 'z+',
      });

      const vStairStepMaterials = [
        stairRiserMat,
        stairRiserMat,
        stairTreadMat,
        stairRiserMat,
        stairRiserMat,
        stairRiserMat,
      ];
      const vStairSteps = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(vLaneHalfW, vStepRise, vStepDepth + 0.02)),
        vStairStepMaterials,
        vStepCount,
      );
      const vStairNosings = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(vLaneHalfW - 0.02, 0.016, 0.032)),
        darkSteelMat,
        vStepCount,
      );

      const vEscStepMaterials = [
        escStepRiserMat,
        escStepRiserMat,
        escStepTopMat,
        escStepRiserMat,
        escStepRiserMat,
        escStepRiserMat,
      ];
      const vEscSteps = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(vLaneHalfW - 0.14, vStepRise, vStepDepth + 0.02)),
        vEscStepMaterials,
        vStepCount,
      );
      const vEscYellowEdges = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(vLaneHalfW - 0.15, 0.015, 0.028)),
        escYellowTrimMat,
        vStepCount,
      );

      for (let s = 0; s < vStepCount; s++) {
        const topY = vConcourseY + (s + 1) * vStepRise;
        const zPos = vStairStartZ + (s + 0.5) * vStepDepth;
        const backZ = zPos - vStepDepth / 2;

        dummy.position.set(vStairLaneX, topY - vStepRise / 2, zPos);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        vStairSteps.setMatrixAt(s, dummy.matrix);

        dummy.position.set(vStairLaneX, topY + 0.008, backZ + 0.012);
        dummy.updateMatrix();
        vStairNosings.setMatrixAt(s, dummy.matrix);

        dummy.position.set(vEscLaneX, topY - vStepRise / 2, zPos);
        dummy.updateMatrix();
        vEscSteps.setMatrixAt(s, dummy.matrix);

        dummy.position.set(vEscLaneX, topY + 0.008, backZ + 0.01);
        dummy.updateMatrix();
        vEscYellowEdges.setMatrixAt(s, dummy.matrix);
      }
      vStairSteps.instanceMatrix.needsUpdate = true;
      vStairNosings.instanceMatrix.needsUpdate = true;
      vEscSteps.instanceMatrix.needsUpdate = true;
      vEscYellowEdges.instanceMatrix.needsUpdate = true;
      root.add(vStairSteps, vStairNosings, vEscSteps, vEscYellowEdges);

      // Solid inclined underside soffit slab & cheek walls capped between y=-4.98 and y=-0.30 (zero floor Z-fighting!)
      const vUnderSlab = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(shaftW + 0.36, 0.45, vSlopeLen + 0.2)),
        viaductConcreteMat,
      );
      vUnderSlab.position.set(shaftMidX, vConcourseY / 2 - 0.28, vStairMidZ);
      vUnderSlab.rotation.x = -vSlopeAngle;
      root.add(vUnderSlab);

      const vCheekH = vRiseTotal - 0.32; // y in [-4.98 .. -0.30], cleanly below platform slab and above concourse floor
      const vCheekMidY = -2.64;
      addBox(shaftMinX - 0.12, vCheekMidY, vStairMidZ, 0.24, vCheekH, vStairRun + 0.6, bulkheadCladdingMat);
      addBox(shaftMaxX + 0.12, vCheekMidY, vStairMidZ, 0.24, vCheekH, vStairRun + 0.6, bulkheadCladdingMat);

      // Ascending staircase stainless handrails & stanchions
      const vStairRailXs = [shaftMinX + 0.09, shaftMidX - 0.15];
      const vStairRailGeo = trackGeo(new THREE.CylinderGeometry(0.024, 0.024, vSlopeLen + 0.08, 10));
      const vStairReturnGeo = trackGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.36, 10));
      const vPostCoords: Array<[number, number, number]> = [];
      for (const rx of vStairRailXs) {
        const rail = new THREE.Mesh(vStairRailGeo, stainlessMat);
        rail.position.set(rx, vConcourseY / 2 + 0.92, vStairMidZ);
        rail.rotation.x = Math.PI / 2 - vSlopeAngle;
        root.add(rail);

        const botRet = new THREE.Mesh(vStairReturnGeo, stainlessMat);
        botRet.position.set(rx, vConcourseY + 0.92, vStairStartZ - 0.18);
        botRet.rotation.x = Math.PI / 2;
        root.add(botRet);

        const topRet = new THREE.Mesh(vStairReturnGeo, stainlessMat);
        topRet.position.set(rx, 0.92, vStairEndZ + 0.18);
        topRet.rotation.x = Math.PI / 2;
        root.add(topRet);

        for (const pz of [-8.34, -6.5, -4.75, -3.0, -1.25, 0.5, 2.34]) {
          const clampedZ = Math.max(vStairStartZ, Math.min(vStairEndZ, pz));
          const baseY = vConcourseY + vRiseTotal * ((clampedZ - vStairStartZ) / vStairRun);
          vPostCoords.push([rx, baseY + 0.46, pz]);
        }
      }
      const vStairPosts = new THREE.InstancedMesh(
        trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.92, 8)),
        stainlessMat,
        vPostCoords.length,
      );
      vPostCoords.forEach(([px, py, pz], i) => {
        dummy.position.set(px, py, pz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        vStairPosts.setMatrixAt(i, dummy.matrix);
      });
      vStairPosts.instanceMatrix.needsUpdate = true;
      root.add(vStairPosts);

      // Center divider between ascending stairs & escalator
      const vCenterCurb = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(0.14, 0.34, vSlopeLen + 0.2)),
        bulkheadCladdingMat,
      );
      vCenterCurb.position.set(shaftMidX - 0.03, vConcourseY / 2 + 0.16, vStairMidZ);
      vCenterCurb.rotation.x = -vSlopeAngle;
      root.add(vCenterCurb);

      // Ascending escalator balustrades, glass, rubber handrails & rounded drum newels
      const vDrumGeo = trackGeo(new THREE.CylinderGeometry(0.42, 0.42, 0.14, 16));
      const vArcGeo = trackGeo(new THREE.TorusGeometry(0.44, 0.042, 8, 16, Math.PI));
      for (const bx of [shaftMidX + 0.12, shaftMaxX - 0.09]) {
        const skirt = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.14, 0.36, vSlopeLen + 0.52)),
          stainlessMat,
        );
        skirt.position.set(bx, vConcourseY / 2 + 0.16, vStairMidZ);
        skirt.rotation.x = -vSlopeAngle;
        root.add(skirt);

        const glassPanel = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.032, 0.58, vSlopeLen + 0.38)),
          barrierGlassMat,
        );
        glassPanel.position.set(bx, vConcourseY / 2 + 0.63, vStairMidZ);
        glassPanel.rotation.x = -vSlopeAngle;
        root.add(glassPanel);

        const rail = new THREE.Mesh(
          trackGeo(new THREE.BoxGeometry(0.092, 0.055, vSlopeLen + 0.52)),
          rubberMat,
        );
        rail.position.set(bx, vConcourseY / 2 + 0.96, vStairMidZ);
        rail.rotation.x = -vSlopeAngle;
        root.add(rail);

        for (const isTop of [false, true]) {
          const baseY = isTop ? 0.0 : vConcourseY;
          const dirSign = isTop ? 1 : -1;
          const landingZ = isTop ? vStairEndZ : vStairStartZ;
          const noseZ = landingZ + dirSign * 0.64;

          addBox(bx, baseY + 0.18, landingZ + dirSign * 0.34, 0.14, 0.36, 0.64, stainlessMat);
          addBox(bx, baseY + 0.64, landingZ + dirSign * 0.34, 0.032, 0.56, 0.6, barrierGlassMat);
          addBox(bx, baseY + 0.96, landingZ + dirSign * 0.36, 0.092, 0.055, 0.66, rubberMat);

          const drum = new THREE.Mesh(vDrumGeo, stainlessMat);
          drum.rotation.z = Math.PI / 2;
          drum.position.set(bx, baseY + 0.52, noseZ);
          root.add(drum);

          const noseWrapGroup = new THREE.Group();
          noseWrapGroup.position.set(bx, baseY + 0.52, noseZ);
          noseWrapGroup.rotation.y = isTop ? -Math.PI / 2 : Math.PI / 2;
          const arcMesh = new THREE.Mesh(vArcGeo, rubberMat);
          arcMesh.rotation.z = -Math.PI / 2;
          noseWrapGroup.add(arcMesh);
          root.add(noseWrapGroup);
        }
      }

      // Tactile yellow comb plates at bottom & top of ascending escalator (clears granite apron cleanly)
      addBox(vEscLaneX, vConcourseY + 0.009, vStairStartZ - 0.24, vLaneHalfW - 0.1, 0.018, 0.44, tactileCrossMat);
      addBox(vEscLaneX, 0.016, vStairEndZ + 0.24, vLaneHalfW - 0.1, 0.032, 0.44, tactileCrossMat);

      // Stairwell cheek & center-divider colliders (covering concourse -5.0 through platform guardrail +1.35)
      player.addWallCollider({
        minX: shaftMinX - 0.24,
        maxX: shaftMinX,
        minY: vConcourseY,
        maxY: 1.35,
        minZ: -8.5,
        maxZ: vStairEndZ + 0.15,
      });
      player.addWallCollider({
        minX: shaftMaxX,
        maxX: shaftMaxX + 0.24,
        minY: vConcourseY,
        maxY: 1.35,
        minZ: -8.5,
        maxZ: vStairEndZ + 0.15,
      });
      player.addWallCollider({
        minX: shaftMidX - 0.12,
        maxX: shaftMidX + 0.12,
        minY: vConcourseY,
        maxY: 1.2,
        minZ: vStairStartZ + 0.15,
        maxZ: vStairEndZ - 0.15,
      });
    }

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
      const paksWallGlassMat = isViaduct
        ? trackMat(
            new THREE.MeshPhysicalMaterial({
              color: '#D6E8F5',
              metalness: 0.04,
              roughness: 0.05,
              transparent: true,
              opacity: 0.16,
              clearcoat: 1.0,
              clearcoatRoughness: 0.04,
              envMapIntensity: 0.85,
              depthWrite: false,
            }),
          )
        : paksGlassMat;

      const trackDeckMat = isViaduct
        ? trackMat(
            new THREE.MeshStandardMaterial({
              color: '#9BA2AC',
              roughness: 0.84,
              metalness: 0.05,
              envMapIntensity: 0.72,
            }),
          )
        : concreteDarkMat;

      // Continuous upper brushed-aluminum PAKS fascia (y: 2.17..3.35) + top reveal trim seated cleanly on top
      addBox(wallX, 2.76, 0, 0.18, 1.18, PLATFORM_LENGTH, aluminumMat);
      addBox(wallX + inwardSign * 0.09, 3.375, 0, 0.05, 0.05, PLATFORM_LENGTH, ceilingShadowTrimMat);

      if (isViaduct) {
        // Horizontal louver ventilation band along top of viaduct PAKS fascia (y in [3.08..3.32], clear of fascia & route boards)
        addBox(wallX + inwardSign * 0.11, 3.2, 0, 0.03, 0.24, PLATFORM_LENGTH, darkSteelMat);
        for (const ly of [3.13, 3.2, 3.27]) {
          addBox(wallX + inwardSign * 0.133, ly, 0, 0.016, 0.02, PLATFORM_LENGTH, aluminumMat);
        }
      } else {
        // Continuous linear white LED cove strip along top of underground PAKS (y in [3.25..3.31])
        addBox(wallX + inwardSign * 0.115, 3.28, 0, 0.05, 0.06, PLATFORM_LENGTH, ledEmissiveMat);
      }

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

      // Instanced fixed glass panels + bottom aluminum kickplates + fixed-only floor skirting + mullions (capped below fascia)
      const fixedGlassMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.04, DOOR_HEIGHT - 0.16, 1)),
        paksWallGlassMat,
        fixedSegments.length,
      );
      const kickPlateMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.14, 0.16, 1)),
        aluminumMat,
        fixedSegments.length,
      );
      const skirtingMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.032, 0.056, 1)),
        skirtingTrimMat,
        fixedSegments.length,
      );
      const mullionMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.14, DOOR_HEIGHT, 0.1)),
        isViaduct ? darkSteelMat : aluminumMat,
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

        dummy.position.set(wallX + inwardSign * 0.086, 0.028, midZ);
        dummy.scale.set(1, 1, segLen);
        dummy.updateMatrix();
        skirtingMesh.setMatrixAt(s, dummy.matrix);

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
      skirtingMesh.instanceMatrix.needsUpdate = true;
      root.add(fixedGlassMesh, kickPlateMesh, skirtingMesh);

      let mIdx = 0;
      for (const dz of doorCentersZ) {
        for (const edge of [-DOOR_OPENING_WIDTH / 2, DOOR_OPENING_WIDTH / 2]) {
          dummy.position.set(wallX, DOOR_HEIGHT / 2, dz + edge);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          mullionMesh.setMatrixAt(mIdx++, dummy.matrix);
        }
      }
      for (const endZ of [-PLATFORM_HALF_LEN, PLATFORM_HALF_LEN]) {
        dummy.position.set(wallX, DOOR_HEIGHT / 2, endZ);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mullionMesh.setMatrixAt(mIdx++, dummy.matrix);
      }
      mullionMesh.instanceMatrix.needsUpdate = true;
      root.add(mullionMesh);

      // 16 synchronized sliding double-doors (left & right leaves via InstancedMesh)
      const leafGlassGeo = trackGeo(new THREE.BoxGeometry(0.035, DOOR_HEIGHT - 0.12, DOOR_LEAF_WIDTH));
      const leafFrameGeo = trackGeo(new THREE.BoxGeometry(0.06, 0.1, DOOR_LEAF_WIDTH));

      const leftLeafGlass = new THREE.InstancedMesh(leafGlassGeo, paksWallGlassMat, doorCentersZ.length);
      const rightLeafGlass = new THREE.InstancedMesh(leafGlassGeo, paksWallGlassMat, doorCentersZ.length);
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

      // PAKS door-top warning indicators (16 per wall; red illuminated bar on viaduct stations)
      const indicatorMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: isViaduct ? '#4B0E16' : '#2A1A05',
          emissive: isViaduct ? '#FF2B36' : '#FFB020',
          emissiveIntensity: isViaduct ? 0.42 : 0.05,
          roughness: 0.35,
          metalness: 0.1,
        }),
      );
      const indicatorMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(0.03, 0.055, isViaduct ? 0.62 : 0.5)),
        indicatorMat,
        doorCentersZ.length,
      );
      for (let ind = 0; ind < doorCentersZ.length; ind++) {
        dummy.position.set(wallX + inwardSign * 0.108, 2.245, doorCentersZ[ind]);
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
        openRatio: -1,
        indicatorMat,
      };
      updatePaksDoorTransforms(paksRuntime, 0);
      paksWalls.push(paksRuntime);

      // PSD Above-Door Route Diagrams (8 high-DPI boards per PAKS wall sharing 1 CanvasTexture)
      // Sized & offset (+0.022m proud of fascia) to clear both door warning bars and viaduct louvers/LED strips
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
      const routePlaneGeo = trackGeo(new THREE.PlaneGeometry(2.15, isViaduct ? 0.72 : 0.86));
      const routeBoards = new THREE.InstancedMesh(routePlaneGeo, routeMat, 8);
      for (let r = 0; r < 8; r++) {
        const dz = doorCentersZ[r * 2];
        dummy.position.set(wallX + inwardSign * 0.112, isViaduct ? 2.68 : 2.76, dz);
        dummy.rotation.set(0, inwardSign > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        routeBoards.setMatrixAt(r, dummy.matrix);
      }
      routeBoards.instanceMatrix.needsUpdate = true;
      root.add(routeBoards);

      // Floor boarding-queue arrows in front of all 16 PAKS doors (16mm proud + polygonOffset = zero Z-fighting)
      const decalGeo = trackGeo(new THREE.PlaneGeometry(2.1, 1.05));
      const decals = new THREE.InstancedMesh(decalGeo, boardingDecalMat, doorCentersZ.length);
      for (let d = 0; d < doorCentersZ.length; d++) {
        dummy.position.set(wallX + inwardSign * 0.65, 0.016, doorCentersZ[d]);
        dummy.rotation.set(-Math.PI / 2, 0, inwardSign > 0 ? Math.PI / 2 : -Math.PI / 2);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        decals.setMatrixAt(d, dummy.matrix);
      }
      decals.instanceMatrix.needsUpdate = true;
      root.add(decals);

      // --- Recessed Track Bed & Tunnel Portal Transitions Beyond PAKS Glass ---
      const trackCenterX = wallX - inwardSign * TRACK_OFFSET_FROM_PAKS;
      const outerWallX = wallX - inwardSign * 4.25;
      const trackFloorY = -1.15;
      const trackSpanLen = STATION_PORTAL_Z * 2; // 93m

      // Pit floor slab & under-platform vertical concrete wall
      addBox(trackCenterX, trackFloorY - 0.1, 0, 5.0, 0.2, trackSpanLen, trackDeckMat);
      addBox(wallX - inwardSign * 0.08, trackFloorY / 2, 0, 0.2, Math.abs(trackFloorY), PLATFORM_LENGTH + 1, trackDeckMat);

      if (isViaduct) {
        // Low precast concrete viaduct edge girder curb (glass curtain wall rises openly above y = -0.20)
        addBox(outerWallX, -0.72, 0, 0.38, 1.08, trackSpanLen, trackDeckMat);
      } else {
        // Dark underground outer tunnel retaining wall
        addBox(outerWallX, 1.6, 0, 0.35, 5.8, trackSpanLen, concreteDarkMat);
      }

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
        if (isViaduct) {
          addBox(trackCenterX, 4.58, endZ, 4.4, 0.22, 0.22, darkSteelMat);
        } else {
          addBox(trackCenterX, 4.15, endZ, 4.2, 0.65, 0.5, trackDeckMat);
        }
      }
    };

    const updatePaksDoorTransforms = (runtime: PaksWallRuntime, openRatio: number): void => {
      const clamped = Math.max(0, Math.min(1, openRatio));
      if (Math.abs(clamped - runtime.openRatio) < 1e-5) {
        return;
      }
      runtime.openRatio = clamped;
      const slide = clamped * DOOR_SLIDE_DISTANCE;
      // Offset sliding leaves on track side by 0.115m: clears fixed kickplate/mullion by +15mm & train body by +13.5cm
      const trackSideOffset = -runtime.inwardSign * 0.115;

      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);

      for (let i = 0; i < runtime.doorCentersZ.length; i++) {
        const dz = runtime.doorCentersZ[i];
        const leftZ = dz - DOOR_LEAF_WIDTH / 2 - slide;
        const rightZ = dz + DOOR_LEAF_WIDTH / 2 + slide;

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
    // 4. PLATFORM ARCHITECTURE — VIADUCT vs UNDERGROUND ISLAND vs SIDE_TUNNEL
    // =========================================================================
    let platformSafeXRange: [number, number];

    if (isIsland && isViaduct) {
      // --- DAYLIGHT VIADUCT ISLAND PLATFORM (Kağıthane & Alibeyköy, refs/*_2024.jpg) ---
      platformSafeXRange = [-4.6, 4.6];

      const viaductPlatformFloorMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: platformGranite.map,
          roughnessMap: platformGranite.roughnessMap,
          bumpMap: platformGranite.bumpMap,
          bumpScale: 0.012,
          color: '#DAE0E8',
          roughness: 1.0,
          metalness: 0.05,
          envMapIntensity: 0.85,
        }),
      );

      const steelStructureMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#D5DCE4',
          roughness: 0.36,
          metalness: 0.56,
          envMapIntensity: 0.92,
        }),
      );

      const roofCanopyMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#EEF2F7',
          roughness: 0.5,
          metalness: 0.24,
          envMapIntensity: 0.85,
        }),
      );

      const skylightGlassMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#E6F2FC',
          emissive: '#CFE6FA',
          emissiveIntensity: 0.14,
          roughness: 0.14,
          metalness: 0.02,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
        }),
      );

      const curtainGlassMat = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: '#D8EAF6',
          metalness: 0.04,
          roughness: 0.05,
          transparent: true,
          opacity: 0.14,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          envMapIntensity: 0.85,
          depthWrite: false,
        }),
      );

      const cableTrayMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#BCC4CE',
          roughness: 0.4,
          metalness: 0.72,
          envMapIntensity: 0.95,
        }),
      );

      const perfBandTex = this.sharedPerforatedMetal.clone();
      perfBandTex.repeat.set(46, 2);
      perfBandTex.needsUpdate = true;
      textureDisposers.push(() => perfBandTex.dispose());
      const perfBandMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: perfBandTex,
          color: '#FFFFFF',
          transparent: true,
          alphaTest: 0.2,
          roughness: 0.42,
          metalness: 0.62,
          side: THREE.DoubleSide,
          envMapIntensity: 0.85,
        }),
      );

      const perfEndTex = this.sharedPerforatedMetal.clone();
      perfEndTex.repeat.set(6, 2);
      perfEndTex.needsUpdate = true;
      textureDisposers.push(() => perfEndTex.dispose());
      const perfEndMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: perfEndTex,
          color: '#FFFFFF',
          transparent: true,
          alphaTest: 0.2,
          roughness: 0.42,
          metalness: 0.62,
          side: THREE.DoubleSide,
        }),
      );

      const perfBenchTex = this.sharedPerforatedMetal.clone();
      perfBenchTex.repeat.set(6, 3);
      perfBenchTex.needsUpdate = true;
      textureDisposers.push(() => perfBenchTex.dispose());
      const perfBenchMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: perfBenchTex,
          color: '#343B45',
          roughness: 0.34,
          metalness: 0.76,
          envMapIntensity: 0.95,
        }),
      );

      // Elevated platform floor slabs SPLIT cleanly around ascending stairwell cutout (x in [-2..2], z in [-8.4..+2.0])
      const vCutMinX = shaftMinX;
      const vCutMaxX = shaftMaxX;
      const vCutMinZ = -8.4;
      const vCutMaxZ = STAIR_BOTTOM_Z; // +2.0

      const addViaductPlatformSlab = (x1: number, x2: number, z1: number, z2: number): void => {
        const w = x2 - x1;
        const d = z2 - z1;
        if (w <= 0.05 || d <= 0.05) return;
        addBox((x1 + x2) / 2, -0.15, (z1 + z2) / 2, w, 0.3, d, viaductPlatformFloorMat, false, false, true);
        player.addWalkableSurface({
          minX: x1,
          maxX: x2,
          minZ: z1,
          maxZ: z2,
          minHeight: 0,
          maxHeight: 0,
          rampAxis: 'none',
        });
      };

      addViaductPlatformSlab(-5.5, 5.5, -PLATFORM_HALF_LEN, vCutMinZ); // North main platform
      addViaductPlatformSlab(-5.5, 5.5, vCutMaxZ, PLATFORM_HALF_LEN); // South main platform
      addViaductPlatformSlab(-5.5, vCutMinX, vCutMinZ, vCutMaxZ); // West walkway beside stairwell
      addViaductPlatformSlab(vCutMaxX, 5.5, vCutMinZ, vCutMaxZ); // East walkway beside stairwell

      // Stairwell opening perimeter rim + glass balustrades guarding North, West & East edges (South z=+2.0 open!)
      addBox(0, -0.15, vCutMinZ - 0.04, vCutMaxX - vCutMinX + 0.16, 0.32, 0.08, aluminumMat);
      addBox(0, 0.56, vCutMinZ - 0.05, vCutMaxX - vCutMinX + 0.16, 1.04, 0.05, barrierGlassMat);
      addBox(0, 1.1, vCutMinZ - 0.05, vCutMaxX - vCutMinX + 0.2, 0.06, 0.08, stainlessMat);
      player.addWallCollider({
        minX: vCutMinX - 0.18,
        maxX: vCutMaxX + 0.18,
        minY: 0,
        maxY: 1.35,
        minZ: vCutMinZ - 0.18,
        maxZ: vCutMinZ + 0.08,
      });

      const vCutLen = vCutMaxZ - vCutMinZ;
      const vCutMidZ = (vCutMinZ + vCutMaxZ) / 2;
      for (const gx of [vCutMinX - 0.05, vCutMaxX + 0.05]) {
        addBox(gx, 0.56, vCutMidZ, 0.05, 1.04, vCutLen + 0.1, barrierGlassMat);
        addBox(gx, 1.1, vCutMidZ, 0.08, 0.06, vCutLen + 0.14, stainlessMat);
      }

      // Glossy speckled dark granite apron at top landing of ascending stairs/escalator (stops cleanly at cross tactile z=4.62)
      addBox(0, 0.008, 3.31, 4.8, 0.016, 2.62, blackGraniteMat);

      // Continuous yellow tactile strips along both PAKS edges + non-overlapping cross tactile connector (top 32mm)
      addBox(-4.4, 0.016, 0, 0.56, 0.032, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(4.4, 0.016, 0, 0.56, 0.032, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(0, 0.016, 4.9, 8.24, 0.032, 0.56, tactileCrossMat);

      // Diagonal natural sunlight streaks across gray stone floor (soft opacity scaled by outdoorFactor, y=0.036 clear of tactile)
      const sunNorthTex = this.sharedSunlightStreaks.clone();
      sunNorthTex.repeat.set(1.2, 4.2);
      sunNorthTex.needsUpdate = true;
      textureDisposers.push(() => sunNorthTex.dispose());
      viaductSunNorthMat = trackMat(
        new THREE.MeshBasicMaterial({
          map: sunNorthTex,
          color: '#FFF6DE',
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      const sunNorthPlane = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(10.2, 36.4)),
        viaductSunNorthMat,
      );
      sunNorthPlane.rotation.x = -Math.PI / 2;
      sunNorthPlane.position.set(0, 0.036, -27.2);
      root.add(sunNorthPlane);

      const sunSouthTex = this.sharedSunlightStreaks.clone();
      sunSouthTex.repeat.set(1.2, 5.0);
      sunSouthTex.needsUpdate = true;
      textureDisposers.push(() => sunSouthTex.dispose());
      viaductSunSouthMat = trackMat(
        new THREE.MeshBasicMaterial({
          map: sunSouthTex,
          color: '#FFF6DE',
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      const sunSouthPlane = new THREE.Mesh(
        trackGeo(new THREE.PlaneGeometry(10.2, 42.6)),
        viaductSunSouthMat,
      );
      sunSouthPlane.rotation.x = -Math.PI / 2;
      sunSouthPlane.position.set(0, 0.036, 24.0);
      root.add(sunSouthPlane);

      // Full-height PAKS + sunlit open precast track beds on BOTH sides
      buildPaksAndTrack(
        'mahmutbey',
        -5.35,
        +1,
        'MAHMUTBEY',
        'left',
        'MAIN',
        sideATitle,
      );
      buildPaksAndTrack(
        'yildiz',
        +5.35,
        -1,
        'YILDIZ',
        'left',
        'MAIN',
        sideBTitle,
      );

      // --- Full-Length Transparent Glass Curtain Outer Walls (x = ±9.60) + Dark Perforated Metal Bands ---
      const outerCurtainSpan = STATION_PORTAL_Z * 2; // 93m
      const bayZs: number[] = [];
      for (let z = -46; z <= 46; z += 4.6) {
        bayZs.push(Number(z.toFixed(2)));
      }
      const curtainPostGeo = trackGeo(new THREE.BoxGeometry(0.14, 5.0, 0.14));
      const spiderClampGeo = trackGeo(new THREE.CylinderGeometry(0.055, 0.055, 0.07, 10));
      spiderClampGeo.rotateZ(Math.PI / 2);

      for (const sideSign of [-1, 1] as const) {
        const wallX = sideSign * 9.6;

        // Continuous full-height transparent glass curtain wall
        const glassMesh = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(outerCurtainSpan, 4.95)),
          curtainGlassMat,
        );
        glassMesh.position.set(wallX, 2.28, 0);
        glassMesh.rotation.y = sideSign > 0 ? -Math.PI / 2 : Math.PI / 2;
        root.add(glassMesh);

        // Two dark charcoal perforated horizontal metal bands (+0.025m clear of curtain post inner faces at ±0.07; no alphaTest shadow cost)
        const lowerPerf = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(outerCurtainSpan, 0.56)),
          perfBandMat,
        );
        lowerPerf.position.set(wallX - sideSign * 0.095, 0.82, 0);
        lowerPerf.rotation.y = sideSign > 0 ? -Math.PI / 2 : Math.PI / 2;
        root.add(lowerPerf);

        const upperPerf = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(outerCurtainSpan, 0.92)),
          perfBandMat,
        );
        upperPerf.position.set(wallX - sideSign * 0.095, 2.6, 0);
        upperPerf.rotation.y = sideSign > 0 ? -Math.PI / 2 : Math.PI / 2;
        root.add(upperPerf);

        // Horizontal curtain transoms framing perforated bands & roof eaves
        for (const ty of [-0.16, 0.54, 1.1, 2.14, 3.06, 4.68]) {
          addBox(wallX, ty, 0, 0.12, 0.07, outerCurtainSpan, darkSteelMat);
        }

        // Instanced vertical steel curtain posts + stainless spider-bolt clamps
        const posts = new THREE.InstancedMesh(curtainPostGeo, steelStructureMat, bayZs.length);
        const clamps = new THREE.InstancedMesh(spiderClampGeo, stainlessMat, bayZs.length * 4);
        let cIdx = 0;
        for (let i = 0; i < bayZs.length; i++) {
          const bz = bayZs[i];
          dummy.position.set(wallX, 2.32, bz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          posts.setMatrixAt(i, dummy.matrix);

          for (const cy of [0.32, 1.56, 3.42, 4.35]) {
            dummy.position.set(wallX - sideSign * 0.04, cy, bz);
            dummy.updateMatrix();
            clamps.setMatrixAt(cIdx++, dummy.matrix);
          }
        }
        posts.instanceMatrix.needsUpdate = true;
        clamps.instanceMatrix.needsUpdate = true;
        root.add(posts, clamps);

        // Large white pink-bordered Station Nameplates ("M7 KAĞITHANE" / "M7 ALİBEYKÖY") cleanly +0.030m proud of upperPerf
        for (const sz of [-34, -18, 0, 18, 34]) {
          const nameplate = new THREE.Mesh(
            trackGeo(new THREE.PlaneGeometry(3.25, 0.72)),
            stationSignMat,
          );
          nameplate.position.set(wallX - sideSign * 0.125, 2.6, sz);
          nameplate.rotation.y = sideSign > 0 ? -Math.PI / 2 : Math.PI / 2;
          root.add(nameplate);
        }
      }

      // --- Transparent Glass & Perforated Metal End Windbreak Screens (z = ±46.0) ---
      for (const endSign of [-1, 1] as const) {
        const endZ = endSign * (PLATFORM_HALF_LEN + 0.05);
        addBox(0, 2.4, endZ, 10.8, 4.8, 0.08, curtainGlassMat, true);
        addBox(0, 0.08, endZ, 10.8, 0.16, 0.14, aluminumMat);
        addBox(0, 4.78, endZ, 10.8, 0.14, 0.14, steelStructureMat);
        for (const ex of [-5.3, -2.65, 0, 2.65, 5.3]) {
          addBox(ex, 2.4, endZ, 0.12, 4.8, 0.14, steelStructureMat);
        }
        const endPerf = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(10.6, 0.86)),
          perfEndMat,
        );
        endPerf.position.set(0, 2.6, endZ - endSign * 0.095);
        endPerf.rotation.y = endSign > 0 ? Math.PI : 0;
        root.add(endPerf);

        const endNameplate = new THREE.Mesh(
          trackGeo(new THREE.PlaneGeometry(3.2, 0.72)),
          stationSignMat,
        );
        endNameplate.position.set(0, 2.6, endZ - endSign * 0.125);
        endNameplate.rotation.y = endSign > 0 ? Math.PI : 0;
        root.add(endNameplate);
      }

      // --- Open Sunlit Pitched White/Light-Gray Steel Viaduct Roof + Exposed Steel I-Beams ---
      const roofLen = PLATFORM_LENGTH + 2.5;
      const roofPitchAngle = 0.122; // ~7° outward slope from central ridge down to glass eaves
      const wingSpan = 9.05;
      const westWing = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(wingSpan, 0.14, roofLen)),
        roofCanopyMat,
      );
      westWing.position.set(-5.85, 5.2, 0);
      westWing.rotation.z = roofPitchAngle;
      westWing.castShadow = true;
      westWing.receiveShadow = true;
      root.add(westWing);

      const eastWing = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(wingSpan, 0.14, roofLen)),
        roofCanopyMat,
      );
      eastWing.position.set(5.85, 5.2, 0);
      eastWing.rotation.z = -roofPitchAngle;
      eastWing.castShadow = true;
      eastWing.receiveShadow = true;
      root.add(eastWing);

      // Central translucent daylight ridge skylight (x in [-1.45..+1.45], y = 5.76)
      addBox(0, 5.78, 0, 2.9, 0.08, roofLen, skylightGlassMat);
      addBox(-1.42, 5.74, 0, 0.16, 0.24, roofLen, steelStructureMat);
      addBox(1.42, 5.74, 0, 0.16, 0.24, roofLen, steelStructureMat);
      // Longitudinal roof purlins
      for (const px of [-8.8, -5.8, -3.2, 3.2, 5.8, 8.8]) {
        const py = 5.72 - Math.abs(px) * Math.tan(roofPitchAngle);
        addBox(px, py - 0.14, 0, 0.12, 0.14, roofLen, steelStructureMat);
      }

      // Exposed light-gray steel I-beam rafters spaced every 4.6m (cast shadows across platform!)
      const rafterWebGeo = trackGeo(new THREE.BoxGeometry(wingSpan + 0.15, 0.34, 0.08));
      const rafterFlangeGeo = trackGeo(new THREE.BoxGeometry(wingSpan + 0.15, 0.05, 0.22));
      const ridgeTieGeo = trackGeo(new THREE.BoxGeometry(2.9, 0.26, 0.16));

      const rafterWebs = new THREE.InstancedMesh(rafterWebGeo, steelStructureMat, bayZs.length * 2);
      const rafterBotFlanges = new THREE.InstancedMesh(rafterFlangeGeo, steelStructureMat, bayZs.length * 2);
      const ridgeTies = new THREE.InstancedMesh(ridgeTieGeo, steelStructureMat, bayZs.length);
      rafterWebs.castShadow = true;
      rafterBotFlanges.castShadow = true;

      for (let i = 0; i < bayZs.length; i++) {
        const bz = bayZs[i];

        // West slope I-beam
        dummy.position.set(-5.85, 4.98, bz);
        dummy.rotation.set(0, 0, roofPitchAngle);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        rafterWebs.setMatrixAt(i * 2, dummy.matrix);

        dummy.position.set(-5.85, 4.81, bz);
        dummy.updateMatrix();
        rafterBotFlanges.setMatrixAt(i * 2, dummy.matrix);

        // East slope I-beam
        dummy.position.set(5.85, 4.98, bz);
        dummy.rotation.set(0, 0, -roofPitchAngle);
        dummy.updateMatrix();
        rafterWebs.setMatrixAt(i * 2 + 1, dummy.matrix);

        dummy.position.set(5.85, 4.81, bz);
        dummy.updateMatrix();
        rafterBotFlanges.setMatrixAt(i * 2 + 1, dummy.matrix);

        // Ridge tie beam
        dummy.position.set(0, 5.56, bz);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        ridgeTies.setMatrixAt(i, dummy.matrix);
      }
      rafterWebs.instanceMatrix.needsUpdate = true;
      rafterBotFlanges.instanceMatrix.needsUpdate = true;
      ridgeTies.instanceMatrix.needsUpdate = true;
      root.add(rafterWebs, rafterBotFlanges, ridgeTies);

      // --- Exposed Structural Steel H-Columns + Diagonal V-Struts Along Center Spine (x = 0) ---
      const colZs = [-38, -28, -18, 10, 20, 30, 40];
      const strutLen = 2.85;
      for (const cz of colZs) {
        // 3-part exposed steel H-column (web + two outer flanges)
        addBox(0, 2.75, cz, 0.1, 5.5, 0.44, steelStructureMat, false, true, true);
        addBox(0, 2.75, cz - 0.22, 0.44, 5.5, 0.08, steelStructureMat, false, true, true);
        addBox(0, 2.75, cz + 0.22, 0.44, 5.5, 0.08, steelStructureMat, false, true, true);
        // Dark steel base plinth + M7 pink & station identity bands
        addBox(0, 0.09, cz, 0.56, 0.18, 0.58, darkSteelMat);
        addBox(0, 2.38, cz, 0.48, 0.14, 0.52, pinkAccentMat);
        addBox(0, 2.22, cz, 0.48, 0.1, 0.52, accentPanelMat);

        // Diagonal steel V-struts supporting canopy rafters (batched into shadow-casting steel mesh)
        for (const dirX of [-1, 1]) {
          const strutGeo = new THREE.BoxGeometry(0.14, strutLen, 0.14);
          strutGeo.rotateZ(-dirX * 0.72);
          strutGeo.translate(dirX * 1.15, 4.42, cz);
          pushStaticGeometry(strutGeo, steelStructureMat, true, false);
        }

        player.addWallCollider({
          minX: -0.28,
          maxX: 0.28,
          minY: 0,
          maxY: 4.0,
          minZ: cz - 0.29,
          maxZ: cz + 0.29,
        });
      }

      // --- Overhead Galvanized Perforated Metal Cable Trays (x = ±2.45, y = 4.22) + Linear Lights ---
      const hangerRodGeo = trackGeo(new THREE.CylinderGeometry(0.016, 0.016, 1.28, 6));
      for (const tx of [-2.45, 2.45]) {
        addBox(tx, 4.22, 0, 0.56, 0.055, PLATFORM_LENGTH - 2, cableTrayMat);
        addBox(tx - 0.295, 4.26, 0, 0.03, 0.11, PLATFORM_LENGTH - 2, cableTrayMat);
        addBox(tx + 0.295, 4.26, 0, 0.03, 0.11, PLATFORM_LENGTH - 2, cableTrayMat);
        // Slim linear white architectural light fixtures under cable tray
        addBox(tx, 4.16, 0, 0.12, 0.04, PLATFORM_LENGTH - 4, ledEmissiveMat);

        const rods = new THREE.InstancedMesh(hangerRodGeo, stainlessMat, bayZs.length * 2);
        for (let i = 0; i < bayZs.length; i++) {
          const bz = bayZs[i];
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.position.set(tx - 0.24, 4.86, bz);
          dummy.updateMatrix();
          rods.setMatrixAt(i * 2, dummy.matrix);

          dummy.position.set(tx + 0.24, 4.86, bz);
          dummy.updateMatrix();
          rods.setMatrixAt(i * 2 + 1, dummy.matrix);
        }
        rods.instanceMatrix.needsUpdate = true;
        root.add(rods);
      }

      // --- Metallic Perforated Platform Benches along Center Spine (refs/Kağıthane_Metro_İstasyonu_M7_2024.jpg) ---
      const benchZs = [-33, -23, -13, 15, 25, 35];
      for (const bz of benchZs) {
        // Back-to-back contoured dark perforated metal seats & slanted backrests (batched, no shadow-pass overhead)
        addBox(-0.27, 0.45, bz, 0.46, 0.055, 2.75, perfBenchMat, false, false, true);
        addBox(0.27, 0.45, bz, 0.46, 0.055, 2.75, perfBenchMat, false, false, true);

        const backWestGeo = new THREE.BoxGeometry(0.045, 0.42, 2.75);
        backWestGeo.rotateZ(0.14);
        backWestGeo.translate(-0.06, 0.68, bz);
        pushStaticGeometry(backWestGeo, perfBenchMat, false, true);

        const backEastGeo = new THREE.BoxGeometry(0.045, 0.42, 2.75);
        backEastGeo.rotateZ(-0.14);
        backEastGeo.translate(0.06, 0.68, bz);
        pushStaticGeometry(backEastGeo, perfBenchMat, false, true);

        // Brushed stainless steel U-legs & tubular armrests
        for (const lz of [bz - 1.15, bz, bz + 1.15]) {
          addBox(0, 0.22, lz, 0.88, 0.44, 0.06, stainlessMat);
          addBox(-0.28, 0.56, lz, 0.44, 0.045, 0.05, stainlessMat);
          addBox(0.28, 0.56, lz, 0.44, 0.045, 0.05, stainlessMat);
        }

        player.addWallCollider({
          minX: -0.56,
          maxX: 0.56,
          minY: 0,
          maxY: 0.95,
          minZ: bz - 1.42,
          maxZ: bz + 1.42,
        });
      }

      // --- Red Vertical Emergency / Info Pillars (refs/Kağıthane_Metro_İstasyonu_M7_2024.jpg) ---
      const redPillar = this.signage.createRedInfoPillarTexture(station);
      textureDisposers.push(redPillar.dispose);
      const redPillarFaceMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: redPillar.texture,
          roughness: 0.28,
          metalness: 0.18,
          envMapIntensity: 0.9,
        }),
      );
      const redPillarBodyMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#C8232C',
          roughness: 0.3,
          metalness: 0.2,
          envMapIntensity: 0.9,
        }),
      );
      const redPillarFaceGeo = trackGeo(new THREE.BoxGeometry(0.38, 2.26, 0.252));
      const redPillarFaceMats = [
        redPillarBodyMat,
        redPillarBodyMat,
        redPillarBodyMat,
        redPillarBodyMat,
        redPillarFaceMat,
        redPillarFaceMat,
      ];
      for (const pz of [-20.5, 12.5, 32.5]) {
        // Outer red steel frame (depth 0.22 -> ±0.110) + protruding 6-material graphic core (±0.126 = +16mm clear!)
        addBox(0, 1.18, pz, 0.42, 2.36, 0.22, redPillarBodyMat, true, true, true);
        addBox(0, 0.04, pz, 0.48, 0.08, 0.28, darkSteelMat);

        const faceCore = new THREE.Mesh(redPillarFaceGeo, redPillarFaceMats);
        faceCore.position.set(0, 1.18, pz);
        root.add(faceCore);
      }

      // Freestanding double-sided Exit Directory & Transfer Totem Boards along center spine
      const totemCoreGeo = trackGeo(new THREE.BoxGeometry(1.48, 1.0, 0.096));
      const totemCoreMats = [
        aluminumMat,
        aluminumMat,
        aluminumMat,
        aluminumMat,
        exitDirWallMat,
        exitDirWallMat,
      ];
      for (const dz of [-15.5, 6.8]) {
        // Aluminum frame (depth 0.06 -> ±0.030) + protruding 6-material display core (±0.048 = +18mm clear!)
        addBox(0, 1.35, dz, 1.56, 1.08, 0.06, aluminumMat, true);
        addBox(-0.74, 0.9, dz, 0.06, 1.8, 0.08, stainlessMat);
        addBox(0.74, 0.9, dz, 0.06, 1.8, 0.08, stainlessMat);

        const totemCore = new THREE.Mesh(totemCoreGeo, totemCoreMats);
        totemCore.position.set(0, 1.35, dz);
        root.add(totemCore);
      }

      // --- Hanging Viaduct Wayfinding Signs, Live LED Screens, Exit Signs & CCTV ---
      for (const sz of [-26, -10, 10, 26]) {
        addHangingSign(-3.3, 2.95, sz, 2.5, 0.56, 4.22, stationSignMat, stationSignMat, 0);
        addHangingSign(3.3, 2.95, sz, 2.5, 0.56, 4.22, stationSignMat, stationSignMat, 0);
      }
      addHangingSign(-3.1, 2.92, 5.2, 2.35, 0.54, 4.22, mahmutbeyDirSignMat, mahmutbeyDirSignMat, 0);
      addHangingSign(3.1, 2.92, 5.2, 2.35, 0.54, 4.22, yildizDirSignMat, yildizDirSignMat, 0);
      addHangingSign(0, 2.98, 2.4, 2.55, 0.72, 4.22, exitDirHangingMat, exitDirHangingMat, 0);
      if (transferSignMat) {
        addHangingSign(0, 2.98, -11.5, 2.5, 0.58, 4.22, transferSignMat, exitDirHangingMat, 0);
      }

      for (const ez of [-12, 5.5, 18]) {
        addGreenExitSign(-2.45, 3.62, ez, 4.18, 0);
        addGreenExitSign(2.45, 3.62, ez, 4.18, 0);
      }

      for (const lz of [-18, 18]) {
        addLiveLedScreen(-3.35, 2.9, lz, 4.22, 'MAHMUTBEY', 'Mahmutbey');
        addLiveLedScreen(3.35, 2.9, lz, 4.22, 'YILDIZ', 'Mecidiyeköy');
      }

      addCctvCameras(
        [
          [-2.45, 3.68, -22],
          [2.45, 3.68, -22],
          [-2.45, 3.68, 12],
          [2.45, 3.68, 12],
          [-2.45, 3.68, 30],
          [2.45, 3.68, 30],
        ],
        4.18,
      );

      // --- Lightweight Procedural Istanbul Outdoor Backdrop (Fades & hides cleanly via setOutdoorFactor underground) ---
      viaductSkyDomeMat = trackMat(
        new THREE.MeshBasicMaterial({
          map: this.sharedViaductSky,
          side: THREE.BackSide,
          fog: false,
          transparent: true,
          opacity: 1,
          depthWrite: false,
        }),
      );
      viaductSkyDome = new THREE.Mesh(
        trackGeo(new THREE.SphereGeometry(320, 24, 16)),
        viaductSkyDomeMat,
      );
      viaductSkyDome.position.set(0, 14, 0);
      root.add(viaductSkyDome);

      // Valley ground plane + sloping green Istanbul hillsides flanking ±X
      const valleyGroundMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#7E867D',
          roughness: 0.95,
          metalness: 0.0,
        }),
      );
      const valleyGround = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(520, 520)), valleyGroundMat);
      valleyGround.rotation.x = -Math.PI / 2;
      valleyGround.position.set(0, -5.95, 0);
      root.add(valleyGround);

      const hillsideMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#6C8460',
          roughness: 0.94,
          metalness: 0.0,
        }),
      );
      for (const sideSign of [-1, 1] as const) {
        const slope = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(105, 18, 440)), hillsideMat);
        slope.position.set(sideSign * 82, 3.6, 0);
        slope.rotation.z = sideSign * 0.24;
        root.add(slope);
      }

      // Structural precast viaduct piers below elevated deck (clear of concourse zone z in [-24..-7.8])
      const viaductPierMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: '#A5ACB5',
          roughness: 0.84,
          metalness: 0.05,
        }),
      );
      for (const pz of [-42, -31, 9, 24, 39]) {
        addBox(-6.6, -3.68, pz, 1.3, 4.65, 1.6, viaductPierMat);
        addBox(6.6, -3.68, pz, 1.3, 4.65, 1.6, viaductPierMat);
      }

      // Station-specific valley landmark below the viaduct
      if (station.id === 'kagithane') {
        // Blue-gray Kağıthane Deresi stream corridor running parallel along west valley floor
        const streamMat = trackMat(
          new THREE.MeshStandardMaterial({
            color: '#4E7B96',
            roughness: 0.16,
            metalness: 0.34,
            envMapIntensity: 1.4,
          }),
        );
        const streamMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(14.5, 240)), streamMat);
        streamMesh.rotation.x = -Math.PI / 2;
        streamMesh.position.set(-19.5, -5.68, 0);
        root.add(streamMesh);

        // Concrete river embankments & parallel Kağıthane boulevard
        addBox(-11.8, -5.35, 0, 1.0, 1.2, 240, viaductPierMat);
        addBox(-27.2, -5.35, 0, 1.0, 1.2, 240, viaductPierMat);
        const roadMat = trackMat(
          new THREE.MeshStandardMaterial({ color: '#4B5058', roughness: 0.9, metalness: 0.02 }),
        );
        const roadMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(11.0, 240)), roadMat);
        roadMesh.rotation.x = -Math.PI / 2;
        roadMesh.position.set(17.5, -5.85, 0);
        root.add(roadMesh);
      } else {
        // Alibeyköy: Cep Otogarı boulevard, stylized yellow/turquoise IETT buses & T5 tram corridor
        const roadMat = trackMat(
          new THREE.MeshStandardMaterial({ color: '#4B5058', roughness: 0.9, metalness: 0.02 }),
        );
        const plazaMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(46, 220)), roadMat);
        plazaMesh.rotation.x = -Math.PI / 2;
        plazaMesh.position.set(0, -5.86, 0);
        root.add(plazaMesh);

        // Stylized Istanbul bus silhouettes parked in Alibeyköy Cep Otogarı bays
        const busMat = trackMat(
          new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.42, metalness: 0.2 }),
        );
        const busPalette = [
          new THREE.Color('#F2C22E'),
          new THREE.Color('#1FA2C4'),
          new THREE.Color('#E8EDF2'),
          new THREE.Color('#D9383A'),
        ];
        const busPositions: Array<[number, number, number]> = [
          [-18, -4.4, -36],
          [-18, -4.4, -20],
          [-18, -4.4, 14],
          [-18, -4.4, 30],
          [18, -4.4, -28],
          [18, -4.4, 18],
          [18, -4.4, 34],
          [24, -4.4, -6],
        ];
        const buses = new THREE.InstancedMesh(
          trackGeo(new THREE.BoxGeometry(2.6, 3.0, 11.2)),
          busMat,
          busPositions.length,
        );
        for (let b = 0; b < busPositions.length; b++) {
          const [bx, by, bz] = busPositions[b];
          dummy.position.set(bx, by, bz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          buses.setMatrixAt(b, dummy.matrix);
          buses.setColorAt(b, busPalette[b % busPalette.length]);
        }
        buses.instanceMatrix.needsUpdate = true;
        if (buses.instanceColor) buses.instanceColor.needsUpdate = true;
        root.add(buses);

        // T5 tramway catenary track strip parallel on east edge
        addBox(13.2, -5.75, 0, 0.08, 0.14, 220, railSteelMat);
        addBox(14.65, -5.75, 0, 0.08, 0.14, 220, railSteelMat);
      }

      // Instanced Istanbul Hillside Apartment Blocks (single InstancedMesh with warm stucco palette)
      const aptTex = this.sharedApartmentFacade.clone();
      aptTex.repeat.set(2, 2.5);
      aptTex.needsUpdate = true;
      textureDisposers.push(() => aptTex.dispose());
      const aptMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: aptTex,
          color: '#FFFFFF',
          roughness: 0.85,
          metalness: 0.05,
        }),
      );
      const aptPalette = [
        new THREE.Color('#E8DDD0'),
        new THREE.Color('#D8CFC4'),
        new THREE.Color('#E5C9A8'),
        new THREE.Color('#D4B6A4'),
        new THREE.Color('#D6DDE5'),
        new THREE.Color('#E2D5B8'),
        new THREE.Color('#C9D2D9'),
      ];
      const aptBlocks: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; c: number }> = [];
      for (const sideSign of [-1, 1] as const) {
        for (let row = 0; row < 3; row++) {
          for (let col = 0; col < 12; col++) {
            const seed = (row * 17 + col * 31 + (sideSign > 0 ? 7 : 3) + station.index * 5) % 100;
            const bx = sideSign * (31 + row * 21 + (seed % 7));
            const bz = -105 + col * 19 + ((seed % 5) - 2) * 1.4;
            const sx = 9.5 + (seed % 5) * 1.6;
            const sz = 10.0 + ((seed * 3) % 5) * 1.5;
            const sy = 14.0 + (seed % 9) * 2.2;
            const baseElev = -5.8 + row * 5.4;
            aptBlocks.push({
              x: bx,
              y: baseElev + sy / 2,
              z: bz,
              sx,
              sy,
              sz,
              c: seed % aptPalette.length,
            });
          }
        }
      }
      const aptMesh = new THREE.InstancedMesh(
        trackGeo(new THREE.BoxGeometry(1, 1, 1)),
        aptMat,
        aptBlocks.length,
      );
      for (let i = 0; i < aptBlocks.length; i++) {
        const b = aptBlocks[i];
        dummy.position.set(b.x, b.y, b.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(b.sx, b.sy, b.sz);
        dummy.updateMatrix();
        aptMesh.setMatrixAt(i, dummy.matrix);
        aptMesh.setColorAt(i, aptPalette[b.c]);
      }
      aptMesh.instanceMatrix.needsUpdate = true;
      if (aptMesh.instanceColor) aptMesh.instanceColor.needsUpdate = true;
      root.add(aptMesh);

      // Instanced Green Valley Trees lining both sides outside the glass curtain walls
      const trunkMat = trackMat(
        new THREE.MeshStandardMaterial({ color: '#5E4938', roughness: 0.94, metalness: 0.0 }),
      );
      const foliageMat = trackMat(
        new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.88, metalness: 0.0 }),
      );
      const leafTints = [
        new THREE.Color('#3F6E3E'),
        new THREE.Color('#4F7F45'),
        new THREE.Color('#2F5B33'),
        new THREE.Color('#5A8B4B'),
      ];
      const treeCoords: Array<[number, number, number, number]> = [];
      for (const sideSign of [-1, 1] as const) {
        const minTreeX = station.id === 'kagithane' && sideSign < 0 ? 28.5 : 14.5;
        for (let t = 0; t < 32; t++) {
          const h = (t * 23 + (sideSign > 0 ? 11 : 5) + station.index * 7) % 97;
          const tx = sideSign * (minTreeX + (h % 12));
          const tz = -92 + t * 5.9 + ((h % 3) - 1) * 0.9;
          const scale = 0.85 + (h % 5) * 0.18;
          treeCoords.push([tx, -5.9, tz, scale]);
        }
      }
      const trunks = new THREE.InstancedMesh(
        trackGeo(new THREE.CylinderGeometry(0.22, 0.34, 3.6, 6)),
        trunkMat,
        treeCoords.length,
      );
      const crowns = new THREE.InstancedMesh(
        trackGeo(new THREE.DodecahedronGeometry(2.6, 1)),
        foliageMat,
        treeCoords.length,
      );
      for (let i = 0; i < treeCoords.length; i++) {
        const [tx, ty, tz, sc] = treeCoords[i];
        dummy.rotation.set(0, i * 0.7, 0);
        dummy.position.set(tx, ty + 1.8 * sc, tz);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        trunks.setMatrixAt(i, dummy.matrix);

        dummy.position.set(tx, ty + 4.9 * sc, tz);
        dummy.scale.set(sc * 1.15, sc * 1.25, sc * 1.15);
        dummy.updateMatrix();
        crowns.setMatrixAt(i, dummy.matrix);
        crowns.setColorAt(i, leafTints[i % leafTints.length]);
      }
      trunks.instanceMatrix.needsUpdate = true;
      crowns.instanceMatrix.needsUpdate = true;
      if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
      root.add(trunks, crowns);
    } else if (isIsland) {
      // --- LAYOUT A: UNDERGROUND ISLAND PLATFORM (92m x 11m, refs/m7kazimkarabekir.jpg) ---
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

      // Glossy speckled black granite inlay around staircase/escalator landing (top 16mm + polygonOffset)
      addBox(0, 0.008, 4.9, 5.2, 0.016, 6.2, blackGraniteMat);

      // Continuous ribbed yellow tactile paving strips (top 32mm, +16mm proud of granite; zero T-junction overlap)
      addBox(-4.4, 0.016, 0, 0.56, 0.032, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(4.4, 0.016, 0, 0.56, 0.032, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(0, 0.016, 6.6, 8.24, 0.032, 0.56, tactileCrossMat);
      addBox(-1.1, 0.016, 4.26, 0.56, 0.032, 4.12, tactileShortZMat);

      // Platform end bulkhead walls (Z = -46 and Z = +46), width 10.9m to clear train body at x ±5.63
      addBox(0, 2.25, -PLATFORM_HALF_LEN - 0.15, 10.9, 4.5, 0.3, wallPanelMat, true);
      addBox(0, 2.25, PLATFORM_HALF_LEN + 0.15, 10.9, 4.5, 0.3, wallPanelMat, true);
      // Distinct per-station architectural accent datum stripe on end walls
      addBox(0, 2.28, -PLATFORM_HALF_LEN + 0.02, 10.7, 0.18, 0.04, accentPanelMat);
      addBox(0, 2.28, PLATFORM_HALF_LEN - 0.02, 10.7, 0.18, 0.04, accentPanelMat);
      // Dark skirting & ceiling shadow reveal trim on platform end walls
      addBox(0, 0.06, -PLATFORM_HALF_LEN + 0.02, 10.7, 0.12, 0.04, skirtingTrimMat);
      addBox(0, 0.06, PLATFORM_HALF_LEN - 0.02, 10.7, 0.12, 0.04, skirtingTrimMat);
      addBox(0, 3.72, -PLATFORM_HALF_LEN + 0.02, 10.7, 0.1, 0.04, ceilingShadowTrimMat);
      addBox(0, 3.72, PLATFORM_HALF_LEN - 0.02, 10.7, 0.1, 0.04, ceilingShadowTrimMat);

      // Structural support columns clad in seamed composite panels (capped cleanly at y=3.67 beneath ceiling grid beams)
      for (const cz of [-32, -16, 16, 32]) {
        addBox(0, 1.835, cz, 0.65, 3.67, 0.65, columnCladdingMat, true);
        addBox(0, 2.34, cz, 0.69, 0.14, 0.69, pinkAccentMat);
        addBox(0, 2.16, cz, 0.69, 0.14, 0.69, accentPanelMat);
        addBox(0, 0.07, cz, 0.71, 0.14, 0.71, skirtingTrimMat);
        addBox(0, 3.61, cz, 0.71, 0.12, 0.71, ceilingShadowTrimMat);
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

      // Hanging Station Name Signs, Directional Signs, Exit Directories & Glowing Green "Çıkış" Exit Signs
      for (const sz of [-26, -10, 10, 26]) {
        addHangingSign(-3.3, 2.9, sz, 2.5, 0.56, 3.74, stationSignMat, stationSignMat, 0);
        addHangingSign(3.3, 2.9, sz, 2.5, 0.56, 3.74, stationSignMat, stationSignMat, 0);
      }
      addHangingSign(-3.1, 2.88, 6.2, 2.3, 0.52, 3.74, mahmutbeyDirSignMat, mahmutbeyDirSignMat, 0);
      addHangingSign(3.1, 2.88, 6.2, 2.3, 0.52, 3.74, yildizDirSignMat, yildizDirSignMat, 0);
      addHangingSign(0, 2.9, 8.8, 2.55, 0.72, 3.74, exitDirHangingMat, exitDirHangingMat, 0);
      if (transferSignMat) {
        addHangingSign(0, 2.92, -13.0, 2.55, 0.58, 3.74, transferSignMat, exitDirHangingMat, 0);
        addHangingSign(0, 2.92, 22.0, 2.55, 0.58, 3.74, transferSignMat, transferSignMat, 0);
      }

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

      // Glossy black granite inlay at foot of staircase/escalator (top 16mm + polygonOffset)
      addBox(shaftMidX, 0.008, 4.1, shaftW + 0.6, 0.016, 4.2, blackGraniteMat);

      // Continuous ribbed yellow tactile strip along PAKS edge + non-overlapping cross connector (top 32mm)
      addBox(-3.45, 0.016, 0, 0.56, 0.032, PLATFORM_LENGTH - 1.5, tactileLongMat);
      addBox(-1.46, 0.016, 4.0, 3.42, 0.032, 0.56, tactileCrossMat);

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
            envMapIntensity: 0.92,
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

      // Architectural stairwell-bay ceiling & transition bulkheads capped cleanly beneath concourse slab (y <= 4.65)
      const bayLen = bayMaxZ - bayMinZ;
      const bayCenterZ = (bayMinZ + bayMaxZ) / 2;
      const westWalkW = shaftMinX - 0.12 - -4.45;
      const westWalkCenterX = (-4.45 + (shaftMinX - 0.12)) / 2;
      // Flat ceiling over west walkway beside stairs (x in [-4.45 .. shaftMinX - 0.12])
      addBox(westWalkCenterX, 4.42, bayCenterZ, westWalkW, 0.2, bayLen, darkCeilingMat);
      // Vertical composite fascia above west PAKS sealing plenum (x = -4.35, y = 3.35 .. 4.65)
      addBox(-4.35, 4.0, bayCenterZ, 0.2, 1.3, bayLen + 0.2, bulkheadCladdingMat);
      // North & South vertical portal headers over west walkway closing vault arch into concourse slab (y = 3.82 .. 4.65)
      addBox(westWalkCenterX, 4.235, bayMinZ, westWalkW + 0.12, 0.83, 0.2, bulkheadCladdingMat);
      addBox(westWalkCenterX, 4.235, bayMaxZ, westWalkW + 0.12, 0.83, 0.2, bulkheadCladdingMat);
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
      const wallSignBackingGeo = trackGeo(new THREE.BoxGeometry(3.45, 0.82, 0.064));
      const wallSignCoreGeo = trackGeo(new THREE.BoxGeometry(3.38, 0.76, 0.1));
      const wallSignCoreMats = [
        aluminumMat,
        aluminumMat,
        aluminumMat,
        aluminumMat,
        stationSignMat,
        aluminumMat,
      ];

      for (const sz of [-30, -14, 10, 26, 40]) {
        const wallSignGroup = new THREE.Group();
        wallSignGroup.position.set(wallXAtSign - 0.09, signY, sz);
        wallSignGroup.rotation.order = 'YXZ';
        wallSignGroup.rotation.y = -Math.PI / 2;
        wallSignGroup.rotation.x = wallTiltRad;

        // Extruded 3D silver/white bevel backing frame (±0.032) + protruding 6-material graphic core (±0.050 = +18mm clear!)
        const backing = new THREE.Mesh(wallSignBackingGeo, aluminumMat);
        wallSignGroup.add(backing);

        const core = new THREE.Mesh(wallSignCoreGeo, wallSignCoreMats);
        wallSignGroup.add(core);

        root.add(wallSignGroup);
      }

      // Live LED Departure Screens, directional sign, exit directory & glowing green "Çıkış" exit signs along vaulted promenade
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
      addHangingSign(-2.75, 2.94, 5.2, 2.45, 0.7, 3.85, exitDirHangingMat, exitDirHangingMat, 0);

      // Per-station architectural accent stripe on end bulkhead walls
      addBox((-4.45 + 2.8) / 2, 2.28, -PLATFORM_HALF_LEN + 0.02, 7.2, 0.16, 0.04, accentPanelMat);
      addBox((-4.45 + 2.8) / 2, 2.28, PLATFORM_HALF_LEN - 0.02, 7.2, 0.16, 0.04, accentPanelMat);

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

    // Merge all batched static opaque station meshes into minimal draw calls
    flushStaticBatches();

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
      if (etaSec === null) {
        etaOverrides[direction] = null;
      } else {
        const pooled = etaOverridePool[direction];
        pooled.etaSec = etaSec;
        pooled.docked = docked;
        etaOverrides[direction] = pooled;
      }
    };

    const setDoorIndicator = (side: PaksSide | 'both', level: number): void => {
      const baseIntensity = isViaduct ? 0.38 : 0.05;
      const intensity = baseIntensity + Math.max(0, Math.min(1, level)) * 2.4;
      for (const wall of paksWalls) {
        if (side === 'both' || wall.side === side) {
          wall.indicatorMat.emissiveIntensity = intensity;
        }
      }
    };

    const setOutdoorFactor = (outdoorFactor: number): void => {
      const of = Math.max(0, Math.min(1, outdoorFactor));
      if (viaductSkyDome && viaductSkyDomeMat) {
        viaductSkyDome.visible = of > 0.01;
        viaductSkyDomeMat.opacity = of;
      }
      if (viaductSunNorthMat) {
        viaductSunNorthMat.opacity = 0.14 * of;
      }
      if (viaductSunSouthMat) {
        viaductSunSouthMat.opacity = 0.14 * of;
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

      if (deltaTime <= 0) {
        return;
      }

      // Animate turnstiles & manage 6-second open timer (real deltaTime)
      const nearTurnstileY = Math.abs(playerFoot.y - concourseY) < 0.75;
      for (let i = 0; i < turnstiles.length; i++) {
        const g = turnstiles[i];
        const playerInGate =
          nearTurnstileY &&
          Math.abs(playerFoot.z - g.gateZ) < 0.82 &&
          Math.abs(playerFoot.x - g.aisleX) < 0.55;

        if (g.openTimer > 0) {
          g.openTimer = Math.max(0, g.openTimer - deltaTime);
        }

        const shouldStayOpen = g.openTimer > 0 || playerInGate;
        const targetOpen = shouldStayOpen ? 1 : 0;

        if (Math.abs(targetOpen - g.openProgress) > 1e-4) {
          g.openProgress += (targetOpen - g.openProgress) * Math.min(1, deltaTime * 11);
          if (Math.abs(targetOpen - g.openProgress) <= 1e-4) {
            g.openProgress = targetOpen;
          }
          // Smoothly retract flaps sideways into stainless cabinets
          const retract = g.openProgress * 0.42;
          g.leftFlap.position.x = g.aisleX - 0.23 - retract;
          g.rightFlap.position.x = g.aisleX + 0.23 + retract;
        }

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
      root.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          obj.dispose();
        }
      });
      root.clear();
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
      structureType: station.structureType,
      concourseY,
      platformSafeXRange,
      setDoorsOpen,
      setTrainEta,
      setDoorIndicator,
      setOutdoorFactor,
      update,
      dispose,
    };
  }
}
