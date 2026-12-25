import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { InteractionSystem } from '../core/InteractionSystem';
import type { PlayerController } from '../core/PlayerController';
import { M7_STATIONS } from '../data/stations';
import type { MetroState } from '../state/MetroState';
import { SignageGenerator } from './SignageGenerator';
import { StationBuilder, type BuiltStation, type PaksSide } from './StationBuilder';

export type StationLoadMode = 'initial' | 'preserve' | 'inTrain';

export class StationManager {
  private readonly signage: SignageGenerator;
  private readonly builder: StationBuilder;
  private readonly stationLightRig = new THREE.Group();
  private readonly turnstileScanListeners = new Set<() => void>();
  private hemiLight!: THREE.HemisphereLight;
  private keyDirLight!: THREE.DirectionalLight;
  private activeStation: BuiltStation | null = null;
  private envTexture: THREE.Texture | null = null;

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

  private setupEnvironmentAndLighting(renderer: THREE.WebGLRenderer): void {
    this.scene.background = new THREE.Color('#0c0f15');
    this.scene.fog = new THREE.Fog('#0c0f15', 56, 118);

    // One-time PMREM RoomEnvironment bake for realistic reflections on granite, brushed aluminum & glass
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    this.envTexture = pmrem.fromScene(roomEnv, 0.04).texture;
    this.scene.environment = this.envTexture;
    this.scene.environmentIntensity = 0.46;
    roomEnv.dispose();
    pmrem.dispose();

    // Balanced underground lighting rig (low dynamic light count for solid 60+ FPS)
    this.hemiLight = new THREE.HemisphereLight('#e4eeff', '#252b36', 0.54);
    this.hemiLight.position.set(0, 10, 0);
    this.scene.add(this.hemiLight);

    this.keyDirLight = new THREE.DirectionalLight('#fffaf2', 0.52);
    this.keyDirLight.position.set(4, 12, -10);
    this.keyDirLight.castShadow = true;
    this.keyDirLight.shadow.mapSize.set(1024, 1024);
    this.keyDirLight.shadow.camera.near = 1;
    this.keyDirLight.shadow.camera.far = 45;
    this.keyDirLight.shadow.camera.left = -16;
    this.keyDirLight.shadow.camera.right = 16;
    this.keyDirLight.shadow.camera.top = 18;
    this.keyDirLight.shadow.camera.bottom = -18;
    this.keyDirLight.shadow.bias = -0.0006;
    this.scene.add(this.keyDirLight);

    // Station local point lights move with the station root during tunnel treadmill scroll
    this.scene.add(this.stationLightRig);

    const concourseLight = new THREE.PointLight('#f4f8ff', 7.5, 28, 1.4);
    concourseLight.position.set(0, 7.8, -14);
    this.stationLightRig.add(concourseLight);

    const platformLights: Array<[number, number, number]> = [
      [0, 3.35, -22],
      [0, 3.35, 2],
      [0, 3.35, 24],
    ];
    for (const [lx, ly, lz] of platformLights) {
      const pLight = new THREE.PointLight('#eef4ff', 6.5, 36, 1.45);
      pLight.position.set(lx, ly, lz);
      this.stationLightRig.add(pLight);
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
    const wasOnPlatform = mode === 'preserve' && prevFoot.y < 2.5;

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

    if (mode === 'inTrain') {
      return;
    }

    if (mode === 'initial') {
      // Initial passenger spawn: Upper Concourse facing the 5 turnstiles & hanging Peronlar signs
      this.player.setPosition(0, 5.0, -21.5);
      this.player.lookAt(0, 6.55, -14.5);
      this.metroState.playerZone = 'CONCOURSE';
    } else if (wasOnPlatform) {
      const [minSafeX, maxSafeX] = this.activeStation.platformSafeXRange;
      const clampedX = Math.max(minSafeX, Math.min(maxSafeX, prevFoot.x));
      const clampedZ = Math.max(-44, Math.min(44, prevFoot.z));
      this.player.setPosition(clampedX, 0.0, clampedZ);
      this.metroState.playerZone = 'PLATFORM';
    } else {
      // Preserve upper concourse placement safely
      const clampedX = Math.max(-6.8, Math.min(6.8, prevFoot.x));
      const clampedZ = Math.max(-23.2, Math.min(-8.4, prevFoot.z));
      this.player.setPosition(clampedX, 5.0, clampedZ);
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

    // Automatically update playerZone between CONCOURSE and PLATFORM as player traverses stairs/escalator
    if (this.metroState.playerZone !== 'TRAIN') {
      const nextZone = foot.y >= 2.5 ? 'CONCOURSE' : 'PLATFORM';
      if (this.metroState.playerZone !== nextZone) {
        this.metroState.playerZone = nextZone;
      }
    }

    const rootZ = this.getStationOffsetZ();
    this.stationLightRig.position.z = rootZ;

    // Smoothly darken ambient lighting & pull fog closer when deep in tunnel away from station
    const k = 1 - THREE.MathUtils.smoothstep(Math.abs(rootZ), 60, 160);
    this.hemiLight.intensity = 0.12 + k * (0.54 - 0.12);
    this.keyDirLight.intensity = k * 0.52;
    this.scene.environmentIntensity = 0.16 + k * (0.46 - 0.16);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = 22 + k * (56 - 22);
      this.scene.fog.far = 95 + k * (118 - 95);
    }

    this.activeStation?.update(deltaTime, scaledDeltaTime, foot, simSeconds);
  }

  public dispose(): void {
    if (this.activeStation) {
      this.scene.remove(this.activeStation.root);
      this.activeStation.dispose();
      this.activeStation = null;
    }
    this.envTexture?.dispose();
    this.envTexture = null;
  }
}
