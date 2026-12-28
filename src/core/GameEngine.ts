import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

export type FrameUpdateCallback = (deltaTime: number, fps: number) => void;
export type GraphicsQuality = 'low' | 'medium' | 'high';

export interface GraphicsQualityConfig {
  readonly id: GraphicsQuality;
  readonly labelTr: string;
  readonly hintTr: string;
  readonly maxPixelRatio: number;
  readonly bloomEnabled: boolean;
  readonly shadowsEnabled: boolean;
  readonly shadowMapSize: number;
  readonly clearcoatEnabled: boolean;
  readonly maxAnisotropy: number;
  readonly fogScale: number;
  readonly undergroundCameraFar: number;
}

export interface GpuRendererInfo {
  readonly rawRenderer: string;
  readonly shortRenderer: string;
  readonly isSoftwareRenderer: boolean;
  readonly isLowEndGpu: boolean;
}

export type QualityChangeListener = (config: GraphicsQualityConfig) => void;

export const GRAPHICS_QUALITY_ORDER: readonly GraphicsQuality[] = ['low', 'medium', 'high'];

export const GRAPHICS_QUALITY_PRESETS: Readonly<Record<GraphicsQuality, GraphicsQualityConfig>> = {
  low: {
    id: 'low',
    labelTr: 'Düşük',
    hintTr: 'Dahili GPU · Gölgesiz',
    maxPixelRatio: 1.0,
    bloomEnabled: false,
    shadowsEnabled: false,
    shadowMapSize: 0,
    clearcoatEnabled: false,
    maxAnisotropy: 1,
    fogScale: 0.78,
    undergroundCameraFar: 165,
  },
  medium: {
    id: 'medium',
    labelTr: 'Orta',
    hintTr: 'Dengeli · Bloom Kapalı',
    maxPixelRatio: 1.25,
    bloomEnabled: false,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    clearcoatEnabled: true,
    maxAnisotropy: 4,
    fogScale: 0.92,
    undergroundCameraFar: 260,
  },
  high: {
    id: 'high',
    labelTr: 'Yüksek',
    hintTr: 'Bloom · Tam Gölge',
    maxPixelRatio: 1.5,
    bloomEnabled: true,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    clearcoatEnabled: true,
    maxAnisotropy: 8,
    fogScale: 1.0,
    undergroundCameraFar: 380,
  },
};

const STORAGE_QUALITY_KEY = 'm7_graphics_quality';
const MAX_DELTA_TIME = 0.05;
const DEFAULT_CAMERA_FAR = 380;

const SOFTWARE_RENDERER_RE =
  /swiftshader|llvmpipe|softpipe|microsoft basic render|software rasterizer|subzero|mesa offscreen/i;

const LOW_END_GPU_RE =
  /\bintel\b.*\b(hd graphics|uhd graphics|gma|bay trail|cherry trail|celeron|pentium)\b|\bradeon\(tm\)\s*r[2-5]\b|\bvega\s*[23]\b|\bgeforce\s*(gt\s*[1-7]\d{2}|mx\s*1[1-5]0|9[1-4]0m|8[1-4]0m)\b|\bmali-[gt][0-6]\d\b|\badreno\s*\(tm\)\s*[3-5]\d{2}\b/i;

function readSavedQuality(): GraphicsQuality | null {
  try {
    const value = window.localStorage.getItem(STORAGE_QUALITY_KEY);
    if (value === 'low' || value === 'medium' || value === 'high') {
      return value;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return null;
}

function saveQuality(quality: GraphicsQuality): void {
  try {
    window.localStorage.setItem(STORAGE_QUALITY_KEY, quality);
  } catch {
    // Ignore storage write errors
  }
}

function shortenGpuName(rawRenderer: string, isSoftwareRenderer: boolean): string {
  if (!rawRenderer) return 'Bilinmiyor';
  if (isSoftwareRenderer && /swiftshader/i.test(rawRenderer)) {
    return 'SwiftShader';
  }

  let name = rawRenderer.trim();

  // Extract the GPU model from Chromium's "ANGLE (Vendor, Model Direct3D11..., D3D11)" format
  const angleMatch = /^ANGLE\s*\((.+)\)$/i.exec(name);
  if (angleMatch) {
    const inner = angleMatch[1];
    const parts = inner.split(',').map((part) => part.trim());
    if (parts.length >= 2) {
      // Pick the descriptive adapter segment (skip bare vendor like "Intel" or "NVIDIA")
      name = parts[1].length >= 4 ? parts[1] : parts[0];
    } else {
      name = inner;
    }
  }

  name = name
    .replace(/\(R\)|\(TM\)|\(C\)/gi, '')
    .replace(/\(0x[0-9a-f]+\)/gi, '')
    .replace(/\bDirect3D\d*\b.*$/i, '')
    .replace(/\bOpenGL\b.*$/i, '')
    .replace(/\bVulkan\b[\d.\s]*/gi, '')
    .replace(/\bD3D\d+\b.*$/i, '')
    .replace(/\bvs_\d_\d\b.*$/i, '')
    .replace(/\bps_\d_\d\b.*$/i, '')
    .replace(/\bPCIe\/SSE2\b/gi, '')
    .replace(/\s*\/\s*PCIe.*$/i, '')
    .replace(/\s*\(\s*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!name) return rawRenderer.slice(0, 28);
  return name.length > 28 ? `${name.slice(0, 27)}…` : name;
}

function detectGpuRendererInfo(gl: WebGLRenderingContext | WebGL2RenderingContext): GpuRendererInfo {
  let rawRenderer = '';
  try {
    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugExt) {
      const unmasked = gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL);
      if (typeof unmasked === 'string' && unmasked.trim().length > 0) {
        rawRenderer = unmasked.trim();
      }
    }
    if (!rawRenderer) {
      const fallback = gl.getParameter(gl.RENDERER);
      if (typeof fallback === 'string') {
        rawRenderer = fallback.trim();
      }
    }
  } catch {
    rawRenderer = '';
  }

  const isSoftwareRenderer = SOFTWARE_RENDERER_RE.test(rawRenderer);
  const isLowEndGpu = isSoftwareRenderer || LOW_END_GPU_RE.test(rawRenderer);
  const shortRenderer = shortenGpuName(rawRenderer, isSoftwareRenderer);

  return {
    rawRenderer: rawRenderer || 'Unknown WebGL Renderer',
    shortRenderer,
    isSoftwareRenderer,
    isLowEndGpu,
  };
}

export class GameEngine {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly gpuInfo: GpuRendererInfo;

  private quality: GraphicsQuality;
  private hdrTarget: THREE.WebGLRenderTarget | null = null;
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;

  private readonly updateCallbacks: FrameUpdateCallback[] = [];
  private readonly qualityListeners = new Set<QualityChangeListener>();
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

    this.camera = new THREE.PerspectiveCamera(68, width / height, 0.1, DEFAULT_CAMERA_FAR);

    const savedQuality = readSavedQuality();

    this.renderer = new THREE.WebGLRenderer({
      // Disable WebGL default framebuffer MSAA when launching directly in Low preset
      antialias: savedQuality !== 'low',
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // On-demand shadow updates eliminate redundant 60 FPS shadow depth passes for static stations
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.localClippingEnabled = true;

    this.gpuInfo = detectGpuRendererInfo(this.renderer.getContext());

    // Default to Orta on first launch, or Düşük if SwiftShader / low-end integrated GPU is detected
    this.quality = savedQuality ?? (this.gpuInfo.isLowEndGpu ? 'low' : 'medium');

    this.applyQualityToRenderer(false);

    container.appendChild(this.renderer.domElement);
    window.addEventListener('resize', this.handleResize);
  }

  public getGraphicsQuality(): GraphicsQuality {
    return this.quality;
  }

  public getQualityConfig(): GraphicsQualityConfig {
    return GRAPHICS_QUALITY_PRESETS[this.quality];
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    if (this.quality === quality) return;
    const prevShadowsEnabled = GRAPHICS_QUALITY_PRESETS[this.quality].shadowsEnabled;
    this.quality = quality;
    saveQuality(quality);

    const shadowsToggled = prevShadowsEnabled !== GRAPHICS_QUALITY_PRESETS[quality].shadowsEnabled;
    this.applyQualityToRenderer(shadowsToggled);

    const config = this.getQualityConfig();
    for (const listener of this.qualityListeners) {
      listener(config);
    }
  }

  public onQualityChange(listener: QualityChangeListener): () => void {
    this.qualityListeners.add(listener);
    return () => {
      this.qualityListeners.delete(listener);
    };
  }

  /**
   * Triggers a single on-demand shadow map refresh on the next rendered frame
   * (no-op when shadows are disabled in Low quality mode).
   */
  public requestShadowUpdate(): void {
    if (this.renderer.shadowMap.enabled) {
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  /**
   * Synchronizes MeshPhysicalMaterial clearcoat overhead (and optionally shadow shader defines)
   * on an Object3D subtree to match the active Graphics Quality preset.
   */
  public syncObjectMaterialsForQuality(root: THREE.Object3D, forceShadowRecompile = false): void {
    const clearcoatEnabled = this.getQualityConfig().clearcoatEnabled;
    const visited = new Set<THREE.Material>();

    const applyToMaterial = (mat: THREE.Material): void => {
      if (visited.has(mat)) return;
      visited.add(mat);

      let needsUpdate = forceShadowRecompile;
      if (mat instanceof THREE.MeshPhysicalMaterial) {
        if (mat.userData.__baseClearcoat === undefined) {
          mat.userData.__baseClearcoat = mat.clearcoat;
        }
        const baseClearcoat = mat.userData.__baseClearcoat as number;
        const targetClearcoat = clearcoatEnabled ? baseClearcoat : 0;
        if (mat.clearcoat !== targetClearcoat) {
          mat.clearcoat = targetClearcoat;
          needsUpdate = true;
        }
      }

      if (needsUpdate) {
        mat.needsUpdate = true;
      }
    };

    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.material) return;
      if (Array.isArray(mesh.material)) {
        for (let i = 0; i < mesh.material.length; i++) {
          applyToMaterial(mesh.material[i]);
        }
      } else {
        applyToMaterial(mesh.material);
      }
    });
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
    this.disposePostProcessing();
    this.renderer.dispose();
  }

  private computeCappedPixelRatio(): number {
    const maxPr = this.getQualityConfig().maxPixelRatio;
    return Math.min(window.devicePixelRatio || 1, maxPr);
  }

  private ensurePostProcessing(width: number, height: number, pixelRatio: number): void {
    if (this.composer && this.bloomPass && this.hdrTarget) {
      this.bloomPass.resolution.set(width, height);
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(width, height);
      return;
    }

    // Explicit HalfFloatType MSAA render target preserves HDR > 1.0 values for selective optical bloom
    const desiredSamples = pixelRatio > 1.25 ? 2 : 4;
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

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    // Strict selective HDR bloom (threshold >= 1.05, strength <= 0.16): ONLY true HDR emissives bloom, never sunlit walls/floors
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.14, 0.22, 1.05);
    this.composer.addPass(this.bloomPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
  }

  private disposePostProcessing(): void {
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.outputPass) {
      this.outputPass.dispose();
      this.outputPass = null;
    }
    if (this.renderPass) {
      this.renderPass.dispose();
      this.renderPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    if (this.hdrTarget) {
      this.hdrTarget.dispose();
      this.hdrTarget = null;
    }
    this.renderer.setRenderTarget(null);
  }

  private applyQualityToRenderer(shadowsToggled: boolean): void {
    const config = this.getQualityConfig();
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const pixelRatio = this.computeCappedPixelRatio();

    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);

    this.renderer.shadowMap.enabled = config.shadowsEnabled;
    if (config.shadowsEnabled) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (config.bloomEnabled) {
      this.ensurePostProcessing(width, height, pixelRatio);
    } else {
      this.disposePostProcessing();
    }

    this.syncObjectMaterialsForQuality(this.scene, shadowsToggled);
  }

  private readonly handleResize = (): void => {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const pixelRatio = this.computeCappedPixelRatio();

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);

    if (this.composer && this.bloomPass) {
      this.bloomPass.resolution.set(width, height);
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(width, height);
    }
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

    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    this.animationFrameId = requestAnimationFrame(this.tick);
  };
}
