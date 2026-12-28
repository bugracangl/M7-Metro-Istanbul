import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export type FrameUpdateCallback = (deltaTime: number, fps: number) => void;

const MAX_DELTA_TIME = 0.05;
const MAX_PIXEL_RATIO = 2;

export class GameEngine {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private readonly hdrTarget: THREE.WebGLRenderTarget;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;

  private readonly updateCallbacks: FrameUpdateCallback[] = [];
  private animationFrameId = 0;
  private isRunning = false;
  private lastTimestamp = 0;

  private fpsFrameCount = 0;
  private fpsElapsed = 0;
  private currentFps = 60;

  constructor(container: HTMLElement) {
    this.scene = new THREE.Scene();

    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

    this.camera = new THREE.PerspectiveCamera(68, width / height, 0.1, 380);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);

    // Explicit HalfFloatType MSAA render target preserves HDR > 1.0 values for selective optical bloom
    const desiredSamples = pixelRatio > 1.5 ? 2 : 4;
    const samples = this.renderer.capabilities.isWebGL2
      ? Math.min(desiredSamples, this.renderer.capabilities.maxSamples || 0)
      : 0;
    this.hdrTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples,
    });

    this.composer = new EffectComposer(this.renderer, this.hdrTarget);
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    // Strict selective HDR bloom (threshold >= 1.05, strength <= 0.16): ONLY true HDR emissives bloom, never sunlit walls/floors
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.14, 0.22, 1.05);
    this.composer.addPass(this.bloomPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    container.appendChild(this.renderer.domElement);
    window.addEventListener('resize', this.handleResize);
  }

  public onUpdate(callback: FrameUpdateCallback): () => void {
    this.updateCallbacks.push(callback);
    return () => {
      const idx = this.updateCallbacks.indexOf(callback);
      if (idx !== -1) {
        this.updateCallbacks.splice(idx, 1);
      }
    };
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.lastTimestamp = performance.now();
    this.animationFrameId = requestAnimationFrame(this.tick);
  }

  public stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    cancelAnimationFrame(this.animationFrameId);
  }

  public dispose(): void {
    this.stop();
    window.removeEventListener('resize', this.handleResize);
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
    this.hdrTarget.dispose();
    this.renderer.dispose();
  }

  private readonly handleResize = (): void => {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);
    this.bloomPass.resolution.set(width, height);
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  };

  private readonly tick = (timestamp: number): void => {
    if (!this.isRunning) return;

    const rawDt = (timestamp - this.lastTimestamp) / 1000;
    this.lastTimestamp = timestamp;
    const deltaTime = Math.min(Math.max(rawDt, 0), MAX_DELTA_TIME);

    this.fpsFrameCount += 1;
    this.fpsElapsed += rawDt > 0 ? Math.min(rawDt, 1) : 0;
    if (this.fpsElapsed >= 0.25) {
      this.currentFps = Math.round(this.fpsFrameCount / this.fpsElapsed);
      this.fpsFrameCount = 0;
      this.fpsElapsed = 0;
    }

    for (let i = 0; i < this.updateCallbacks.length; i++) {
      this.updateCallbacks[i](deltaTime, this.currentFps);
    }

    this.composer.render();
    this.animationFrameId = requestAnimationFrame(this.tick);
  };
}
