import * as THREE from 'three';

export interface InteractableConfig {
  object: THREE.Object3D;
  label: string | (() => string);
  onInteract: () => void;
}

type PromptChangeCallback = (promptText: string | null) => void;

const INTERACT_RANGE_METERS = 3.0;

export class InteractionSystem {
  private readonly camera: THREE.Camera;
  private readonly raycaster = new THREE.Raycaster();
  private readonly centerNdc = new THREE.Vector2(0, 0);

  private readonly interactables: InteractableConfig[] = [];
  private readonly targetObjects: THREE.Object3D[] = [];
  private readonly objectToConfig = new Map<THREE.Object3D, InteractableConfig>();

  private activeTarget: InteractableConfig | null = null;
  private lastPrompt: string | null = null;
  private enabled = false;
  private onPromptChange: PromptChangeCallback | null = null;

  constructor(camera: THREE.Camera) {
    this.camera = camera;
    this.raycaster.near = 0.1;
    this.raycaster.far = INTERACT_RANGE_METERS;
    window.addEventListener('keydown', this.handleKeyDown);
  }

  public setPromptHandler(callback: PromptChangeCallback): void {
    this.onPromptChange = callback;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.activeTarget = null;
      this.emitPrompt(null);
    }
  }

  public register(config: InteractableConfig): void {
    this.interactables.push(config);
    this.targetObjects.push(config.object);
    this.objectToConfig.set(config.object, config);
  }

  public clear(): void {
    this.interactables.length = 0;
    this.targetObjects.length = 0;
    this.objectToConfig.clear();
    this.activeTarget = null;
    this.emitPrompt(null);
  }

  public update(): void {
    if (!this.enabled || this.targetObjects.length === 0) {
      this.activeTarget = null;
      this.emitPrompt(null);
      return;
    }

    this.raycaster.setFromCamera(this.centerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(this.targetObjects, true);

    let matched: InteractableConfig | null = null;
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      if (hit.distance > INTERACT_RANGE_METERS) break;
      const found = this.resolveInteractable(hit.object);
      if (found) {
        matched = found;
        break;
      }
    }

    this.activeTarget = matched;
    if (matched) {
      const label = typeof matched.label === 'function' ? matched.label() : matched.label;
      this.emitPrompt(`[E] ${label}`);
    } else {
      this.emitPrompt(null);
    }
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
  }

  private resolveInteractable(obj: THREE.Object3D | null): InteractableConfig | null {
    let cursor: THREE.Object3D | null = obj;
    while (cursor) {
      const config = this.objectToConfig.get(cursor);
      if (config) return config;
      cursor = cursor.parent;
    }
    return null;
  }

  private emitPrompt(promptText: string | null): void {
    if (this.lastPrompt === promptText) return;
    this.lastPrompt = promptText;
    if (this.onPromptChange) {
      this.onPromptChange(promptText);
    }
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.enabled || event.repeat || event.code !== 'KeyE') return;
    if (!this.activeTarget) return;

    this.activeTarget.onInteract();
    const label =
      typeof this.activeTarget.label === 'function'
        ? this.activeTarget.label()
        : this.activeTarget.label;
    this.emitPrompt(`[E] ${label}`);
  };
}
