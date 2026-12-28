import * as THREE from 'three';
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

const STATION_ENV_INTENSITY = 0.86;
const VIADUCT_ENV_INTENSITY = 0.58;
const TUNNEL_ENV_INTENSITY = 0.22;
const STATION_HEMI_INTENSITY = 0.62;
const VIADUCT_HEMI_INTENSITY = 0.54;
const TUNNEL_HEMI_INTENSITY = 0.16;
const STATION_KEY_INTENSITY = 0.58;
const VIADUCT_KEY_INTENSITY = 1.12;

export class StationManager {
  private readonly signage: SignageGenerator;
  private readonly builder: StationBuilder;
  private readonly stationLightRig = new THREE.Group();
  private readonly stationPointLights: THREE.PointLight[] = [];
  private readonly turnstileScanListeners = new Set<() => void>();
  private hemiLight!: THREE.HemisphereLight;
  private keyDirLight!: THREE.DirectionalLight;
  private activeStation: BuiltStation | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private daylightEnvRenderTarget: THREE.WebGLRenderTarget | null = null;

  // Scratch colors to keep frame update allocation-free
  private readonly tunnelBgColor = new THREE.Color('#0c0f15');
  private readonly viaductBgColor = new THREE.Color('#6EAEE2');
  private readonly viaductFogColor = new THREE.Color('#9AC4E6');
  private readonly undergroundHemiSky = new THREE.Color('#e8f1ff');
  private readonly undergroundHemiGround = new THREE.Color('#2e3542');
  private readonly viaductHemiSky = new THREE.Color('#b6daf6');
  private readonly viaductHemiGround = new THREE.Color('#4a4e54');
  private readonly undergroundKeyColor = new THREE.Color('#fffbf4');
  private readonly viaductKeyColor = new THREE.Color('#fff3dc');

  constructor(
    private readonly scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    private readonly player: PlayerController,
    private readonly interaction: InteractionSystem,
    private readonly metroState: MetroState,
  ) {
    this.setupEnvironmentAndLighting(renderer);

    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    this.signage = new SignageGenerator(maxAnisotropy);
    this.builder = new StationBuilder(this.signage);

    this.loadStation(this.metroState.currentStationIndex, 'initial');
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

    // Crisp HDR overhead square LED light-boxes
    const ledHdrColor = new THREE.Color(4.4, 4.7, 5.2);
    for (let z = -17.5; z <= 17.5; z += 5.0) {
      addPanel(1.35, 0.12, 1.35, -3.4, 4.15, z, ledHdrColor);
      addPanel(1.35, 0.12, 1.35, 3.4, 4.15, z, ledHdrColor);
      if (Math.abs(z) <= 10.5) {
        addPanel(1.35, 0.12, 1.35, 0, 4.15, z + 2.5, ledHdrColor);
      }
    }

    // Continuous linear HDR white PAKS cove light strips on left & right walls
    const coveHdrColor = new THREE.Color(3.6, 3.9, 4.4);
    addPanel(0.25, 0.18, 40, -6.9, 3.15, 0, coveHdrColor);
    addPanel(0.25, 0.18, 40, 6.9, 3.15, 0, coveHdrColor);

    // Subtle M7 ceiling acoustic accent reflections
    addPanel(2.4, 0.08, 3.0, 0, 4.22, -13.0, '#A88224');
    addPanel(2.4, 0.08, 3.0, 0, 4.22, 13.0, '#9E2A32');
    addPanel(0.14, 0.32, 36, -7.5, 1.5, 0, '#B0708A');
    addPanel(0.14, 0.32, 36, 7.5, 1.5, 0, '#B0708A');

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(envScene, 0.012);

    for (const g of tempGeos) g.dispose();
    for (const m of tempMats) m.dispose();
    pmrem.dispose();

    return envTarget;
  }

  private createDaylightEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color('#6FAEE0');

    const tempGeos: THREE.BufferGeometry[] = [];
    const tempMats: THREE.Material[] = [];
    const addMesh = (geo: THREE.BufferGeometry, color: THREE.ColorRepresentation | THREE.Color, pos: [number, number, number]): void => {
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

    // Crisp Istanbul blue sky zenith, stone ground bounce, urban horizon, and focused specular sun disc
    addMesh(new THREE.BoxGeometry(40, 0.4, 40), '#5B9CD4', [0, 12, 0]);
    addMesh(new THREE.BoxGeometry(40, 0.4, 40), '#585A56', [0, -6, 0]);
    addMesh(new THREE.BoxGeometry(0.4, 10, 40), '#9AC0DF', [-18, 2, 0]);
    addMesh(new THREE.BoxGeometry(0.4, 10, 40), '#A3C6E4', [18, 2, 0]);
    addMesh(new THREE.BoxGeometry(40, 10, 0.4), '#96BCDB', [0, 2, -18]);
    addMesh(new THREE.BoxGeometry(40, 10, 0.4), '#96BCDB', [0, 2, 18]);
    // Controlled specular sun disc for metallic/glass reflections without diffuse blow-out
    addMesh(new THREE.SphereGeometry(2.0, 12, 12), new THREE.Color(2.2, 2.0, 1.65), [12, 10, -7]);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(envScene, 0.018);

    for (const g of tempGeos) g.dispose();
    for (const m of tempMats) m.dispose();
    pmrem.dispose();

    return envTarget;
  }

  private setupEnvironmentAndLighting(renderer: THREE.WebGLRenderer): void {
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
    this.keyDirLight.position.set(4, 12, -10);
    this.keyDirLight.castShadow = true;
    this.keyDirLight.shadow.mapSize.set(2048, 2048);
    this.keyDirLight.shadow.camera.near = 1;
    this.keyDirLight.shadow.camera.far = 45;
    this.keyDirLight.shadow.camera.left = -16;
    this.keyDirLight.shadow.camera.right = 16;
    this.keyDirLight.shadow.camera.top = 18;
    this.keyDirLight.shadow.camera.bottom = -18;
    this.keyDirLight.shadow.bias = -0.0005;
    this.scene.add(this.keyDirLight);

    // Station local point lights move with the station root during tunnel treadmill scroll
    this.scene.add(this.stationLightRig);

    const stationLights: Array<{
      pos: [number, number, number];
      color: string;
      intensity: number;
      distance: number;
      decay: number;
    }> = [
      // Concourse main hall
      { pos: [0, 7.8, -16.5], color: '#f5f9ff', intensity: 10.5, distance: 28, decay: 1.35 },
      // Stairwell / mezzanine transition
      { pos: [0.4, 7.65, -3.5], color: '#f5f9ff', intensity: 12.5, distance: 24, decay: 1.3 },
      // Mid-stairwell & escalator fill
      { pos: [0.4, 4.3, -1.2], color: '#f2f7ff', intensity: 9.2, distance: 19, decay: 1.35 },
      // Platform north, center, and south zones
      { pos: [0, 3.35, -24], color: '#eef4ff', intensity: 8.2, distance: 36, decay: 1.4 },
      { pos: [0, 3.35, 5.5], color: '#f2f7ff', intensity: 8.8, distance: 32, decay: 1.38 },
      { pos: [0, 3.35, 26], color: '#eef4ff', intensity: 8.2, distance: 36, decay: 1.4 },
    ];

    for (const cfg of stationLights) {
      const pt = new THREE.PointLight(cfg.color, cfg.intensity, cfg.distance, cfg.decay);
      pt.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      this.stationLightRig.add(pt);
      this.stationPointLights.push(pt);
    }
  }

  private configureLightingForStructure(isViaduct: boolean): void {
    this.scene.environment = isViaduct
      ? (this.daylightEnvRenderTarget?.texture ?? this.envRenderTarget?.texture ?? null)
      : (this.envRenderTarget?.texture ?? null);

    if (isViaduct) {
      this.keyDirLight.color.copy(this.viaductKeyColor);
      this.keyDirLight.position.set(28, 22, -16);
      this.keyDirLight.shadow.camera.near = 2;
      this.keyDirLight.shadow.camera.far = 92;
      this.keyDirLight.shadow.camera.left = -36;
      this.keyDirLight.shadow.camera.right = 36;
      this.keyDirLight.shadow.camera.top = 38;
      this.keyDirLight.shadow.camera.bottom = -38;
      this.keyDirLight.shadow.camera.updateProjectionMatrix();

      // Reposition existing point lights for enclosed ground concourse (y=-5) + subtle sunlit viaduct canopy fill
      const viaductPos: Array<[number, number, number, number]> = [
        [0, -1.9, -18.0, 9.5],
        [0, -1.9, -11.0, 9.0],
        [0, 2.2, -3.0, 3.0],
        [0, 4.3, -24.0, 2.2],
        [0, 4.3, 6.0, 2.2],
        [0, 4.3, 26.0, 2.2],
      ];
      for (let i = 0; i < this.stationPointLights.length && i < viaductPos.length; i++) {
        const [x, y, z, intensity] = viaductPos[i];
        this.stationPointLights[i].position.set(x, y, z);
        this.stationPointLights[i].intensity = intensity;
      }
    } else {
      this.keyDirLight.color.copy(this.undergroundKeyColor);
      this.keyDirLight.position.set(4, 12, -10);
      this.keyDirLight.shadow.camera.near = 1;
      this.keyDirLight.shadow.camera.far = 45;
      this.keyDirLight.shadow.camera.left = -16;
      this.keyDirLight.shadow.camera.right = 16;
      this.keyDirLight.shadow.camera.top = 18;
      this.keyDirLight.shadow.camera.bottom = -18;
      this.keyDirLight.shadow.camera.updateProjectionMatrix();

      const undergroundPos: Array<[number, number, number, number]> = [
        [0, 7.8, -16.5, 10.5],
        [0.4, 7.65, -3.5, 12.5],
        [0.4, 4.3, -1.2, 9.2],
        [0, 3.35, -24.0, 8.2],
        [0, 3.35, 5.5, 8.8],
        [0, 3.35, 26.0, 8.2],
      ];
      for (let i = 0; i < this.stationPointLights.length && i < undergroundPos.length; i++) {
        const [x, y, z, intensity] = undergroundPos[i];
        this.stationPointLights[i].position.set(x, y, z);
        this.stationPointLights[i].intensity = intensity;
      }
    }
  }

  public getActiveStation(): BuiltStation | null {
    return this.activeStation;
  }

  public getSignage(): SignageGenerator {
    return this.signage;
  }

  public onTurnstileScan(cb: () => void): () => void {
    this.turnstileScanListeners.add(cb);
    return () => this.turnstileScanListeners.delete(cb);
  }

  public setStationOffsetZ(z: number): void {
    if (this.activeStation) {
      this.activeStation.root.position.z = z;
    }
    this.stationLightRig.position.z = z;
  }

  public getStationOffsetZ(): number {
    return this.activeStation ? this.activeStation.root.position.z : 0;
  }

  public loadStation(stationIndex: number, mode: StationLoadMode = 'initial'): void {
    const prevFoot = this.player.getFootPosition();
    const wasOnPlatform = mode === 'preserve' && Math.abs(prevFoot.y) < 2.5;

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
    this.configureLightingForStructure(station.structureType === 'viaduct');

    if (mode === 'inTrain') {
      return;
    }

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
        station.structureType === 'viaduct' &&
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
    const foot = this.player.getFootPosition();

    // Automatically update playerZone between CONCOURSE (|y| >= 2.5) and PLATFORM (|y| < 2.5)
    if (this.metroState.playerZone !== 'TRAIN') {
      const nextZone = Math.abs(foot.y) >= 2.5 ? 'CONCOURSE' : 'PLATFORM';
      if (this.metroState.playerZone !== nextZone) {
        this.metroState.playerZone = nextZone;
      }
    }

    const rootZ = this.getStationOffsetZ();
    this.stationLightRig.position.z = rootZ;

    const isViaduct = this.activeStation?.structureType === 'viaduct';
    const k = isViaduct
      ? 1 - THREE.MathUtils.smoothstep(Math.abs(rootZ), 132, 198)
      : 1 - THREE.MathUtils.smoothstep(Math.abs(rootZ), 58, 152);

    if (isViaduct) {
      if (this.scene.background instanceof THREE.Color) {
        this.scene.background.copy(this.tunnelBgColor).lerp(this.viaductBgColor, k);
      }
      this.hemiLight.color.copy(this.undergroundHemiSky).lerp(this.viaductHemiSky, k);
      this.hemiLight.groundColor.copy(this.undergroundHemiGround).lerp(this.viaductHemiGround, k);
      this.hemiLight.intensity =
        TUNNEL_HEMI_INTENSITY + k * (VIADUCT_HEMI_INTENSITY - TUNNEL_HEMI_INTENSITY);
      this.keyDirLight.intensity = k * VIADUCT_KEY_INTENSITY;
      this.scene.environmentIntensity =
        TUNNEL_ENV_INTENSITY + k * (VIADUCT_ENV_INTENSITY - TUNNEL_ENV_INTENSITY);
      if (this.scene.fog instanceof THREE.Fog) {
        this.scene.fog.color.copy(this.tunnelBgColor).lerp(this.viaductFogColor, k);
        this.scene.fog.near = 24 + k * (145 - 24);
        this.scene.fog.far = 96 + k * (340 - 96);
      }
    } else {
      if (this.scene.background instanceof THREE.Color) {
        this.scene.background.copy(this.tunnelBgColor);
      }
      this.hemiLight.color.copy(this.undergroundHemiSky);
      this.hemiLight.groundColor.copy(this.undergroundHemiGround);
      this.hemiLight.intensity =
        TUNNEL_HEMI_INTENSITY + k * (STATION_HEMI_INTENSITY - TUNNEL_HEMI_INTENSITY);
      this.keyDirLight.intensity = k * STATION_KEY_INTENSITY;
      this.scene.environmentIntensity =
        TUNNEL_ENV_INTENSITY + k * (STATION_ENV_INTENSITY - TUNNEL_ENV_INTENSITY);
      if (this.scene.fog instanceof THREE.Fog) {
        this.scene.fog.color.copy(this.tunnelBgColor);
        this.scene.fog.near = 24 + k * (58 - 24);
        this.scene.fog.far = 96 + k * (124 - 96);
      }
    }

    this.activeStation?.update(deltaTime, scaledDeltaTime, foot, simSeconds);
  }

  public dispose(): void {
    if (this.activeStation) {
      this.scene.remove(this.activeStation.root);
      this.activeStation.dispose();
      this.activeStation = null;
    }
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.daylightEnvRenderTarget?.dispose();
    this.daylightEnvRenderTarget = null;
    this.scene.environment = null;
  }
}
