import * as THREE from 'three';
import type { GameEngine, GraphicsQuality, GraphicsQualityConfig } from '../core/GameEngine';
import type { InteractionSystem } from '../core/InteractionSystem';
import type { PlayerController } from '../core/PlayerController';
import {
  M7_STATIONS,
  MAHMUTBEY_STATION_INDEX,
  MECIDIYEKOY_STATION_INDEX,
  YILDIZ_STATION_INDEX,
} from '../data/stations';
import type { MetroState } from '../state/MetroState';
import { SignageGenerator } from './SignageGenerator';
import { StationBuilder, type BuiltStation, type PaksSide } from './StationBuilder';

export type StationLoadMode = 'initial' | 'preserve' | 'inTrain';

const STATION_ENV_INTENSITY = 0.78;
const VIADUCT_ENV_INTENSITY = 0.44;
const VIADUCT_TRAIN_ENV_INTENSITY = 0.30;
const TUNNEL_ENV_INTENSITY = 0.24;

const STATION_HEMI_INTENSITY = 0.58;
const VIADUCT_HEMI_INTENSITY = 0.48;
const VIADUCT_TRAIN_HEMI_INTENSITY = 0.36;
const TUNNEL_HEMI_INTENSITY = 0.16;

const STATION_KEY_INTENSITY = 0.50;
const VIADUCT_KEY_INTENSITY = 0.72;
const VIADUCT_TRAIN_KEY_INTENSITY = 0.36;

const UNDERGROUND_EXPOSURE = 1.02;
const VIADUCT_EXPOSURE = 0.89;
const VIADUCT_TRAIN_EXPOSURE = 0.87;
const VIADUCT_CAMERA_FAR = 380;

export class StationManager {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly signage: SignageGenerator;
  private readonly builder: StationBuilder;
  private readonly stationLightRig = new THREE.Group();
  private readonly stationPointLights: THREE.PointLight[] = [];
  private readonly stationLightBaseIntensities: number[] = [];
  private readonly turnstileScanListeners = new Set<() => void>();
  private readonly unsubscribeQuality: () => void;
  private hemiLight!: THREE.HemisphereLight;
  private keyDirLight!: THREE.DirectionalLight;
  private activeStation: BuiltStation | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private daylightEnvRenderTarget: THREE.WebGLRenderTarget | null = null;

  // Single source of truth for outdoor/viaduct daylight (0.0 = underground, 1.0 = open-air viaduct)
  private outdoorFactor = 0;
  private targetOutdoorFactor = 0;

  // Dirty-tracking state to skip redundant atmospheric & shadow work on stationary frames
  private lastAtmOutdoor = -1;
  private lastAtmRootZ = Number.NaN;
  private lastAtmInTrain = false;
  private lastAtmQuality: GraphicsQuality | null = null;

  // Scratch objects to keep frame update strictly allocation-free
  private readonly scratchFoot = { x: 0, y: 0, z: 0 };
  private readonly tunnelBgColor = new THREE.Color('#0c0f15');
  private readonly viaductBgColor = new THREE.Color('#6EAEE2');
  private readonly viaductFogColor = new THREE.Color('#9AC4E6');
  private readonly undergroundHemiSky = new THREE.Color('#e8f1ff');
  private readonly undergroundHemiGround = new THREE.Color('#2e3542');
  private readonly viaductHemiSky = new THREE.Color('#b6daf6');
  private readonly viaductHemiGround = new THREE.Color('#4a4e54');
  private readonly undergroundKeyColor = new THREE.Color('#fffbf4');
  private readonly viaductKeyColor = new THREE.Color('#fff1d8');
  private readonly undergroundKeyPos = new THREE.Vector3(4, 12, -10);
  private readonly viaductKeyPos = new THREE.Vector3(26, 20, -14);

  constructor(
    private readonly engine: GameEngine,
    private readonly player: PlayerController,
    private readonly interaction: InteractionSystem,
    private readonly metroState: MetroState,
  ) {
    this.scene = engine.scene;
    this.renderer = engine.renderer;

    const qualityConfig = engine.getQualityConfig();
    this.setupEnvironmentAndLighting(this.renderer, qualityConfig);

    const maxAnisotropy = Math.min(
      this.renderer.capabilities.getMaxAnisotropy(),
      qualityConfig.maxAnisotropy,
    );
    this.signage = new SignageGenerator(maxAnisotropy);
    this.builder = new StationBuilder(this.signage);

    this.unsubscribeQuality = engine.onQualityChange((config) => {
      this.applyGraphicsQuality(config);
    });

    this.loadStation(this.metroState.currentStationIndex, 'initial');
  }

  private applyGraphicsQuality(config: GraphicsQualityConfig): void {
    const cappedAniso = Math.min(
      this.renderer.capabilities.getMaxAnisotropy(),
      config.maxAnisotropy,
    );
    this.signage.setMaxAnisotropy(cappedAniso);

    this.keyDirLight.castShadow = config.shadowsEnabled;
    if (!config.shadowsEnabled) {
      if (this.keyDirLight.shadow.map) {
        if (this.keyDirLight.shadow.map.depthTexture) {
          this.keyDirLight.shadow.map.depthTexture.dispose();
          this.keyDirLight.shadow.map.depthTexture = null;
        }
        this.keyDirLight.shadow.map.dispose();
        this.keyDirLight.shadow.map = null;
      }
    } else {
      const targetSize = config.shadowMapSize > 0 ? config.shadowMapSize : 1024;
      if (
        this.keyDirLight.shadow.mapSize.x !== targetSize ||
        this.keyDirLight.shadow.mapSize.y !== targetSize
      ) {
        this.keyDirLight.shadow.mapSize.set(targetSize, targetSize);
      }
      this.keyDirLight.shadow.needsUpdate = true;
      this.engine.requestShadowUpdate();
    }

    this.applyAtmosphericLighting(true);
  }

  private createSubwayEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color('#141922');

    const tempGeos: THREE.BufferGeometry[] = [];
    const tempMats: THREE.Material[] = [];
    const addPanel = (
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      color: THREE.ColorRepresentation | THREE.Color,
    ): void => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const mat = new THREE.MeshBasicMaterial({
        color: color instanceof THREE.Color ? color : new THREE.Color(color),
        toneMapped: false,
      });
      tempGeos.push(geo);
      tempMats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      envScene.add(mesh);
    };

    // Underground architectural hall shell for physically grounded reflections
    addPanel(16, 0.2, 44, 0, 4.4, 0, '#141922');
    addPanel(16, 0.2, 44, 0, -3.2, 0, '#303742');
    addPanel(0.2, 7.6, 44, -7.8, 0.6, 0, '#626B78');
    addPanel(0.2, 7.6, 44, 7.8, 0.6, 0, '#626B78');
    addPanel(0.24, 1.8, 44, -7.65, -2.1, 0, '#1C212A');
    addPanel(0.24, 1.8, 44, 7.65, -2.1, 0, '#1C212A');
    addPanel(16, 7.6, 0.2, 0, 0.6, -21.8, '#4A5260');
    addPanel(16, 7.6, 0.2, 0, 0.6, 21.8, '#4A5260');

    // Controlled HDR overhead square LED light-boxes (crisp reflections without blooming floors)
    const ledHdrColor = new THREE.Color(2.6, 2.8, 3.1);
    for (let z = -17.5; z <= 17.5; z += 5.0) {
      addPanel(1.35, 0.12, 1.35, -3.4, 4.15, z, ledHdrColor);
      addPanel(1.35, 0.12, 1.35, 3.4, 4.15, z, ledHdrColor);
      if (Math.abs(z) <= 10.5) {
        addPanel(1.35, 0.12, 1.35, 0, 4.15, z + 2.5, ledHdrColor);
      }
    }

    // Linear HDR white PAKS cove light strips on left & right walls
    const coveHdrColor = new THREE.Color(2.2, 2.4, 2.7);
    addPanel(0.25, 0.18, 40, -6.9, 3.15, 0, coveHdrColor);
    addPanel(0.25, 0.18, 40, 6.9, 3.15, 0, coveHdrColor);

    // Subtle M7 ceiling acoustic accent reflections
    addPanel(2.4, 0.08, 3.0, 0, 4.22, -13.0, '#A88224');
    addPanel(2.4, 0.08, 3.0, 0, 4.22, 13.0, '#9E2A32');
    addPanel(0.14, 0.32, 36, -7.5, 1.5, 0, '#B0708A');
    addPanel(0.14, 0.32, 36, 7.5, 1.5, 0, '#B0708A');

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(envScene, 0.016);

    for (const g of tempGeos) g.dispose();
    for (const m of tempMats) m.dispose();
    pmrem.dispose();

    return envTarget;
  }

  private createDaylightEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color('#5A96C8');

    const tempGeos: THREE.BufferGeometry[] = [];
    const tempMats: THREE.Material[] = [];
    const addMesh = (
      geo: THREE.BufferGeometry,
      color: THREE.ColorRepresentation | THREE.Color,
      pos: [number, number, number],
    ): void => {
      const mat = new THREE.MeshBasicMaterial({
        color: color instanceof THREE.Color ? color : new THREE.Color(color),
        toneMapped: false,
      });
      tempGeos.push(geo);
      tempMats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(pos[0], pos[1], pos[2]);
      envScene.add(mesh);
    };

    // Balanced Istanbul sky zenith, muted stone ground bounce, and capped sun disc (no bloom glare spikes)
    addMesh(new THREE.BoxGeometry(40, 0.4, 40), '#4E89BE', [0, 12, 0]);
    addMesh(new THREE.BoxGeometry(40, 0.4, 40), '#4C4F4C', [0, -6, 0]);
    addMesh(new THREE.BoxGeometry(0.4, 10, 40), '#82A9CA', [-18, 2, 0]);
    addMesh(new THREE.BoxGeometry(0.4, 10, 40), '#88B0D0', [18, 2, 0]);
    addMesh(new THREE.BoxGeometry(40, 10, 0.4), '#80A6C6', [0, 2, -18]);
    addMesh(new THREE.BoxGeometry(40, 10, 0.4), '#80A6C6', [0, 2, 18]);
    // Soft sun highlight below HDR bloom blow-out threshold so metallic train ceiling stays natural
    addMesh(new THREE.SphereGeometry(2.2, 12, 12), new THREE.Color(1.25, 1.18, 1.05), [12, 10, -7]);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(envScene, 0.024);

    for (const g of tempGeos) g.dispose();
    for (const m of tempMats) m.dispose();
    pmrem.dispose();

    return envTarget;
  }

  private setupEnvironmentAndLighting(
    renderer: THREE.WebGLRenderer,
    qualityConfig: GraphicsQualityConfig,
  ): void {
    this.scene.background = this.tunnelBgColor.clone();
    this.scene.fog = new THREE.Fog('#0c0f15', 58, 124);

    // One-time PMREM bakes for both underground halls and daylight viaduct stations
    this.envRenderTarget = this.createSubwayEnvironment(renderer);
    this.daylightEnvRenderTarget = this.createDaylightEnvironment(renderer);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = STATION_ENV_INTENSITY;

    // Persistent lighting rig (zero light toggling or dynamic add/remove at runtime)
    this.hemiLight = new THREE.HemisphereLight('#e8f1ff', '#2e3542', STATION_HEMI_INTENSITY);
    this.hemiLight.position.set(0, 10, 0);
    this.scene.add(this.hemiLight);

    this.keyDirLight = new THREE.DirectionalLight('#fffbf4', STATION_KEY_INTENSITY);
    this.keyDirLight.position.copy(this.undergroundKeyPos);
    this.keyDirLight.castShadow = qualityConfig.shadowsEnabled;
    const shadowSize = qualityConfig.shadowMapSize > 0 ? qualityConfig.shadowMapSize : 1024;
    this.keyDirLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.keyDirLight.shadow.camera.near = 1;
    this.keyDirLight.shadow.camera.far = 48;
    this.keyDirLight.shadow.camera.left = -18;
    this.keyDirLight.shadow.camera.right = 18;
    this.keyDirLight.shadow.camera.top = 20;
    this.keyDirLight.shadow.camera.bottom = -20;
    this.keyDirLight.shadow.bias = -0.0006;
    this.scene.add(this.keyDirLight);

    // Station local point lights move with the station root during tunnel treadmill scroll (kept at 4 lights for 60+ FPS)
    this.scene.add(this.stationLightRig);

    const stationLights: Array<{
      pos: [number, number, number];
      color: string;
      intensity: number;
      distance: number;
      decay: number;
    }> = [
      // Concourse main hall
      { pos: [0, 7.8, -16.5], color: '#f5f9ff', intensity: 11.0, distance: 32, decay: 1.3 },
      // Stairwell / mezzanine transition
      { pos: [0.4, 6.2, -2.5], color: '#f4f8ff', intensity: 11.5, distance: 26, decay: 1.3 },
      // Platform north & south zones
      { pos: [0, 3.35, -20], color: '#eef4ff', intensity: 9.2, distance: 44, decay: 1.32 },
      { pos: [0, 3.35, 20], color: '#eef4ff', intensity: 9.2, distance: 44, decay: 1.32 },
    ];

    for (const cfg of stationLights) {
      const pt = new THREE.PointLight(cfg.color, cfg.intensity, cfg.distance, cfg.decay);
      pt.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      this.stationLightRig.add(pt);
      this.stationPointLights.push(pt);
      this.stationLightBaseIntensities.push(cfg.intensity);
    }
  }

  private configureLightingForStructure(isViaduct: boolean): void {
    if (isViaduct) {
      this.keyDirLight.shadow.camera.near = 2;
      this.keyDirLight.shadow.camera.far = 92;
      this.keyDirLight.shadow.camera.left = -36;
      this.keyDirLight.shadow.camera.right = 36;
      this.keyDirLight.shadow.camera.top = 38;
      this.keyDirLight.shadow.camera.bottom = -38;
      this.keyDirLight.shadow.camera.updateProjectionMatrix();

      // Reposition existing point lights for enclosed ground concourse (y=-5) + subtle shaded canopy fill
      const viaductPos: Array<[number, number, number, number]> = [
        [0, -1.9, -18.0, 9.5],
        [0, -1.9, -10.5, 8.8],
        [0, 4.2, -20.0, 2.0],
        [0, 4.2, 20.0, 2.0],
      ];
      for (let i = 0; i < this.stationPointLights.length && i < viaductPos.length; i++) {
        const [x, y, z, intensity] = viaductPos[i];
        this.stationPointLights[i].position.set(x, y, z);
        this.stationLightBaseIntensities[i] = intensity;
      }
    } else {
      this.keyDirLight.shadow.camera.near = 1;
      this.keyDirLight.shadow.camera.far = 48;
      this.keyDirLight.shadow.camera.left = -18;
      this.keyDirLight.shadow.camera.right = 18;
      this.keyDirLight.shadow.camera.top = 20;
      this.keyDirLight.shadow.camera.bottom = -20;
      this.keyDirLight.shadow.camera.updateProjectionMatrix();

      const undergroundPos: Array<[number, number, number, number]> = [
        [0, 7.8, -16.5, 11.0],
        [0.4, 6.2, -2.5, 11.5],
        [0, 3.35, -20.0, 9.2],
        [0, 3.35, 20.0, 9.2],
      ];
      for (let i = 0; i < this.stationPointLights.length && i < undergroundPos.length; i++) {
        const [x, y, z, intensity] = undergroundPos[i];
        this.stationPointLights[i].position.set(x, y, z);
        this.stationLightBaseIntensities[i] = intensity;
      }
    }
  }

  public getActiveStation(): BuiltStation | null {
    return this.activeStation;
  }

  public getSignage(): SignageGenerator {
    return this.signage;
  }

  public getOutdoorFactor(): number {
    return this.outdoorFactor;
  }

  /**
   * Sets target outdoor daylight factor (0.0 = underground tunnel/station, 1.0 = open-air viaduct).
   * Pass `instant = true` on discrete station loads/jumps so daylight never lingers across a jump.
   */
  public setTargetOutdoorFactor(target: number, instant = false): void {
    const clamped = Math.max(0, Math.min(1, target));
    this.targetOutdoorFactor = clamped;
    if (instant) {
      this.outdoorFactor = clamped;
      this.applyAtmosphericLighting(true);
    }
  }

  public onTurnstileScan(cb: () => void): () => void {
    this.turnstileScanListeners.add(cb);
    return () => this.turnstileScanListeners.delete(cb);
  }

  public setStationOffsetZ(z: number): void {
    const prevZ = this.activeStation ? this.activeStation.root.position.z : 0;
    if (this.activeStation) {
      this.activeStation.root.position.z = z;
    }
    this.stationLightRig.position.z = z;
    if (Math.abs(z - prevZ) > 1e-4 && Math.abs(z) < 96) {
      this.engine.requestShadowUpdate();
    }
  }

  public getStationOffsetZ(): number {
    return this.activeStation ? this.activeStation.root.position.z : 0;
  }

  public loadStation(stationIndex: number, mode: StationLoadMode = 'initial'): void {
    const prevFoot = this.player.getFootPosition();
    const wasOnPlatform = mode === 'preserve' && Math.abs(prevFoot.y) < 2.5;

    // Dispose and remove previous active station completely so ghost stations/meshes can never accumulate
    if (this.activeStation) {
      this.scene.remove(this.activeStation.root);
      this.activeStation.dispose();
      this.activeStation = null;
    }

    // Clear ONLY the station collision layer so train colliders remain intact during mid-ride pre-swap
    this.player.clearCollidersAndSurfaces('station');
    this.interaction.clear();

    const safeIndex = ((stationIndex % M7_STATIONS.length) + M7_STATIONS.length) % M7_STATIONS.length;
    this.metroState.currentStationIndex = safeIndex;

    if (mode !== 'inTrain') {
      if (safeIndex < MECIDIYEKOY_STATION_INDEX) {
        this.metroState.serviceLine = 'SHUTTLE';
        if (safeIndex === YILDIZ_STATION_INDEX) {
          this.metroState.direction = 'MAHMUTBEY';
        }
      } else if (safeIndex > MECIDIYEKOY_STATION_INDEX) {
        this.metroState.serviceLine = 'MAIN';
        if (safeIndex === MAHMUTBEY_STATION_INDEX) {
          this.metroState.direction = 'YILDIZ';
        }
      } else {
        if (wasOnPlatform && prevFoot.x > 0.3) {
          this.metroState.serviceLine = 'SHUTTLE';
          this.metroState.direction = 'YILDIZ';
        } else {
          this.metroState.serviceLine = 'MAIN';
          this.metroState.direction = 'MAHMUTBEY';
        }
      }
    }

    const station = this.metroState.getCurrentStation();
    const isViaduct = station.structureType === 'viaduct';

    this.activeStation = this.builder.buildStation(
      station,
      this.metroState.direction,
      this.player,
      this.interaction,
      () => {
        for (const cb of this.turnstileScanListeners) cb();
      },
    );
    this.activeStation.root.position.z = 0;
    this.stationLightRig.position.z = 0;
    this.scene.add(this.activeStation.root);
    this.engine.syncObjectMaterialsForQuality(this.activeStation.root);
    this.configureLightingForStructure(isViaduct);
    this.engine.requestShadowUpdate();

    if (mode === 'inTrain') {
      // Mid-ride pre-swap happens while the train is still inside an underground tunnel (~255m out):
      // NEVER snap outdoorFactor to 1 prematurely; keep current tunnel outdoorFactor synchronized!
      this.activeStation.setOutdoorFactor(this.outdoorFactor);
      this.applyAtmosphericLighting(true);
      return;
    }

    // Direct station spawn/jump: snap outdoorFactor immediately to the loaded station's real structureType
    this.setTargetOutdoorFactor(isViaduct ? 1 : 0, true);

    const concourseY = this.activeStation.concourseY;
    if (mode === 'initial') {
      // Initial passenger spawn: Concourse facing the 5 turnstiles & hanging Peronlar signs
      this.player.setPosition(0, concourseY, -21.5);
      this.player.lookAt(0, concourseY + 1.55, -14.5);
      this.metroState.playerZone = 'CONCOURSE';
    } else if (wasOnPlatform) {
      const [minSafeX, maxSafeX] = this.activeStation.platformSafeXRange;
      const clampedX = Math.max(minSafeX, Math.min(maxSafeX, prevFoot.x));
      let clampedZ = Math.max(-44, Math.min(44, prevFoot.z));
      // Avoid spawning inside the viaduct platform stairwell opening [-2..2] x [-8.6..2.2]
      if (
        isViaduct &&
        Math.abs(clampedX) < 2.4 &&
        clampedZ > -9.0 &&
        clampedZ < 2.6
      ) {
        clampedZ = 4.2;
      }
      this.player.setPosition(clampedX, 0.0, clampedZ);
      this.metroState.playerZone = 'PLATFORM';
    } else {
      // Preserve concourse placement safely
      const clampedX = Math.max(-6.8, Math.min(6.8, prevFoot.x));
      const clampedZ = Math.max(-23.2, Math.min(-8.8, prevFoot.z));
      this.player.setPosition(clampedX, concourseY, clampedZ);
      this.metroState.playerZone = 'CONCOURSE';
    }
  }

  public cycleStation(): void {
    const nextIndex = (this.metroState.currentStationIndex + 1) % M7_STATIONS.length;
    this.loadStation(nextIndex, 'preserve');
  }

  public setDoorsOpen(side: PaksSide | 'both', openRatio: number): void {
    this.activeStation?.setDoorsOpen(side, openRatio);
  }

  public update(deltaTime: number, scaledDeltaTime: number, simSeconds: number): void {
    const foot = this.player.copyFootPosition(this.scratchFoot);

    // Automatically update playerZone between CONCOURSE (|y| >= 2.5) and PLATFORM (|y| < 2.5)
    if (this.metroState.playerZone !== 'TRAIN') {
      const nextZone = Math.abs(foot.y) >= 2.5 ? 'CONCOURSE' : 'PLATFORM';
      if (this.metroState.playerZone !== nextZone) {
        this.metroState.playerZone = nextZone;
      }
    }

    const rootZ = this.getStationOffsetZ();
    this.stationLightRig.position.z = rootZ;

    // Smoothly interpolate outdoorFactor toward targetOutdoorFactor (strictly 0 inside underground tunnels/stations)
    if (deltaTime > 0) {
      const blend = 1 - Math.exp(-7 * deltaTime);
      this.outdoorFactor += (this.targetOutdoorFactor - this.outdoorFactor) * blend;
    } else {
      this.outdoorFactor = this.targetOutdoorFactor;
    }
    if (this.outdoorFactor < 0.002 && this.targetOutdoorFactor === 0) {
      this.outdoorFactor = 0;
    } else if (this.outdoorFactor > 0.998 && this.targetOutdoorFactor === 1) {
      this.outdoorFactor = 1;
    }

    this.applyAtmosphericLighting(false);
    this.activeStation?.update(deltaTime, scaledDeltaTime, foot, simSeconds);
  }

  private applyAtmosphericLighting(force = false): void {
    const of = this.outdoorFactor;
    const rootZ = this.getStationOffsetZ();
    const inTrain = this.metroState.playerZone === 'TRAIN';
    const qualityConfig = this.engine.getQualityConfig();

    if (
      !force &&
      Math.abs(of - this.lastAtmOutdoor) < 1e-5 &&
      Math.abs(rootZ - this.lastAtmRootZ) < 1e-4 &&
      inTrain === this.lastAtmInTrain &&
      qualityConfig.id === this.lastAtmQuality
    ) {
      return;
    }

    const outdoorChanged = Math.abs(of - this.lastAtmOutdoor) >= 1e-4;
    this.lastAtmOutdoor = of;
    this.lastAtmRootZ = rootZ;
    this.lastAtmInTrain = inTrain;
    this.lastAtmQuality = qualityConfig.id;

    const stationProximity = 1 - THREE.MathUtils.smoothstep(Math.abs(rootZ), 52, 130);

    // Strictly switch IBL environment map: underground tunnels/stations NEVER keep daylight sky IBL
    const desiredEnv =
      of > 0.35
        ? (this.daylightEnvRenderTarget?.texture ?? this.envRenderTarget?.texture ?? null)
        : (this.envRenderTarget?.texture ?? null);
    if (this.scene.environment !== desiredEnv) {
      this.scene.environment = desiredEnv;
    }

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.tunnelBgColor).lerp(this.viaductBgColor, of);
    }

    const fogScale = qualityConfig.fogScale;
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(this.tunnelBgColor).lerp(this.viaductFogColor, of);
      const undergroundNear = (24 + stationProximity * (58 - 24)) * fogScale;
      const undergroundFar = (96 + stationProximity * (124 - 96)) * fogScale;
      const viaductNear = 145 * fogScale;
      const viaductFar = 340 * fogScale;
      this.scene.fog.near = undergroundNear + of * (viaductNear - undergroundNear);
      this.scene.fog.far = undergroundFar + of * (viaductFar - undergroundFar);
    }

    // Trim far clipping plane underground in Low/Medium presets while preserving 380m for the 320m viaduct sky dome
    const desiredCameraFar = of < 0.01 ? qualityConfig.undergroundCameraFar : VIADUCT_CAMERA_FAR;
    if (this.engine.camera.far !== desiredCameraFar) {
      this.engine.camera.far = desiredCameraFar;
      this.engine.camera.updateProjectionMatrix();
    }

    this.hemiLight.color.copy(this.undergroundHemiSky).lerp(this.viaductHemiSky, of);
    this.hemiLight.groundColor.copy(this.undergroundHemiGround).lerp(this.viaductHemiGround, of);
    const undergroundHemi =
      TUNNEL_HEMI_INTENSITY + stationProximity * (STATION_HEMI_INTENSITY - TUNNEL_HEMI_INTENSITY);
    const viaductHemi = inTrain ? VIADUCT_TRAIN_HEMI_INTENSITY : VIADUCT_HEMI_INTENSITY;
    this.hemiLight.intensity = undergroundHemi * (1 - of) + viaductHemi * of;

    // Strictly bind directional sunlight to outdoorFactor (attenuated inside train cabin to prevent roof-less glare)
    this.keyDirLight.color.copy(this.undergroundKeyColor).lerp(this.viaductKeyColor, of);
    this.keyDirLight.position.lerpVectors(this.undergroundKeyPos, this.viaductKeyPos, of);
    const undergroundKey = stationProximity * STATION_KEY_INTENSITY;
    const viaductKey = inTrain ? VIADUCT_TRAIN_KEY_INTENSITY : VIADUCT_KEY_INTENSITY;
    this.keyDirLight.intensity = undergroundKey * (1 - of) + viaductKey * of;

    if (outdoorChanged || force) {
      this.engine.requestShadowUpdate();
    }

    const undergroundEnv =
      TUNNEL_ENV_INTENSITY + stationProximity * (STATION_ENV_INTENSITY - TUNNEL_ENV_INTENSITY);
    const viaductEnv = inTrain ? VIADUCT_TRAIN_ENV_INTENSITY : VIADUCT_ENV_INTENSITY;
    this.scene.environmentIntensity = undergroundEnv * (1 - of) + viaductEnv * of;

    // Scale station point lights smoothly to 0 deep in tunnels
    for (let i = 0; i < this.stationPointLights.length; i++) {
      this.stationPointLights[i].intensity =
        (this.stationLightBaseIntensities[i] ?? 0) * stationProximity;
    }

    // Cap viaduct exposure cleanly to prevent daylight overexposure/washout
    const viaductExposure = inTrain ? VIADUCT_TRAIN_EXPOSURE : VIADUCT_EXPOSURE;
    this.renderer.toneMappingExposure =
      UNDERGROUND_EXPOSURE * (1 - of) + viaductExposure * of;

    // Sync viaduct sky dome & floor sunlight decals so daylight NEVER bleeds into tunnels
    this.activeStation?.setOutdoorFactor(of);
  }

  public dispose(): void {
    this.unsubscribeQuality();
    if (this.activeStation) {
      this.scene.remove(this.activeStation.root);
      this.activeStation.dispose();
      this.activeStation = null;
    }
    this.builder.dispose();
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.daylightEnvRenderTarget?.dispose();
    this.daylightEnvRenderTarget = null;
    this.scene.environment = null;
  }
}
