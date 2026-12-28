import {
  GRAPHICS_QUALITY_ORDER,
  GRAPHICS_QUALITY_PRESETS,
  type GpuRendererInfo,
  type GraphicsQuality,
} from '../core/GameEngine';
import { M7_STATIONS } from '../data/stations';
import type { MetroState } from '../state/MetroState';

export type OverlayMode = 'START' | 'PLAYING' | 'PAUSED';

export interface HudCallbacks {
  onStartClick: (selectedStationIndex: number) => void;
  onStartStationPreview: (stationIndex: number) => void;
  onResumeClick: () => void;
  onJumpStation: (stationIndex: number) => void;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onGraphicsQualityChange: (quality: GraphicsQuality) => void;
}

export interface HudInitialSettings {
  volume: number;
  muted: boolean;
  graphicsQuality: GraphicsQuality;
  gpuInfo: GpuRendererInfo;
}

export class HUD {
  private readonly root: HTMLDivElement;
  private readonly startOverlay: HTMLDivElement;
  private readonly pauseOverlay: HTMLDivElement;
  private readonly crosshair: HTMLDivElement;
  private readonly interactPrompt: HTMLDivElement;
  private readonly muteBadge: HTMLDivElement;
  private readonly debugOverlay: HTMLDivElement;
  private readonly timeScaleBadge: HTMLDivElement;

  private readonly startStationSelect: HTMLSelectElement;
  private readonly pauseStationSelect: HTMLSelectElement;
  private readonly pauseStatusEl: HTMLDivElement;
  private readonly volumeSlider: HTMLInputElement;
  private readonly volumeValueEl: HTMLSpanElement;
  private readonly muteToggleBtn: HTMLButtonElement;
  private readonly qualityHintEl: HTMLSpanElement;
  private readonly qualityButtons = new Map<GraphicsQuality, HTMLButtonElement>();

  private readonly debugStationEl: HTMLSpanElement;
  private readonly debugDirectionEl: HTMLSpanElement;
  private readonly debugZoneEl: HTMLSpanElement;
  private readonly debugTrainPhaseEl: HTMLSpanElement;
  private readonly debugSpeedEl: HTMLSpanElement;
  private readonly debugEtaEl: HTMLSpanElement;
  private readonly debugTimeScaleEl: HTMLSpanElement;
  private readonly debugQualityEl: HTMLSpanElement;
  private readonly debugGpuEl: HTMLSpanElement;
  private readonly debugFpsEl: HTMLSpanElement;

  private lastSpeedText = '';
  private lastEtaText = '';
  private lastFps = -1;
  private debugVisible = false;
  private mode: OverlayMode = 'START';

  constructor(
    private readonly state: MetroState,
    callbacks: HudCallbacks,
    initialSettings: HudInitialSettings,
  ) {
    this.root = document.createElement('div');
    this.root.id = 'hud-root';
    document.body.appendChild(this.root);

    // =========================================================================
    // 1. START SCREEN OVERLAY
    // =========================================================================
    this.startOverlay = document.createElement('div');
    this.startOverlay.className = 'overlay start-overlay';

    const startCard = document.createElement('div');
    startCard.className = 'glass-card start-card';

    const logoWrap = document.createElement('div');
    logoWrap.className = 'm7-logo-wrap';

    const logoImg = document.createElement('img');
    logoImg.className = 'm7-logo-img';
    logoImg.src = `${import.meta.env.BASE_URL}assets/images/m7logo.png`;
    logoImg.alt = 'M7';

    const logoFallback = document.createElement('div');
    logoFallback.className = 'm7-logo-fallback hidden';
    logoFallback.textContent = 'M7';
    logoFallback.setAttribute('aria-hidden', 'true');

    logoImg.addEventListener('error', () => {
      logoImg.classList.add('hidden');
      logoFallback.classList.remove('hidden');
    });
    logoWrap.append(logoImg, logoFallback);

    const title = document.createElement('h1');
    title.className = 'start-title';
    title.textContent = 'M7 Yıldız - Mahmutbey Metro Hattı';

    // Starting station selector
    const startStationField = document.createElement('div');
    startStationField.className = 'field-group';

    const startStationLabel = document.createElement('label');
    startStationLabel.className = 'field-label';
    startStationLabel.htmlFor = 'start-station-select';
    startStationLabel.textContent = 'Başlangıç İstasyonu';

    this.startStationSelect = this.createStationSelect('start-station-select');
    this.startStationSelect.value = String(this.state.currentStationIndex);
    this.startStationSelect.addEventListener('change', () => {
      const idx = Number(this.startStationSelect.value);
      callbacks.onStartStationPreview(idx);
    });

    startStationField.append(startStationLabel, this.startStationSelect);

    // Concise Turkish controls legend
    const controlsGrid = document.createElement('div');
    controlsGrid.className = 'controls-legend';
    const legendItems: Array<[string, string]> = [
      ['WASD', 'Yürü'],
      ['Shift', 'Hızlı Yürü'],
      ['E', 'Etkileşim'],
      ['M', 'Sesi Kapat'],
      ['ESC', 'Duraklat'],
    ];
    for (const [key, desc] of legendItems) {
      const item = document.createElement('div');
      item.className = 'legend-item';
      const kbd = document.createElement('kbd');
      kbd.className = 'legend-key';
      kbd.textContent = key;
      const text = document.createElement('span');
      text.className = 'legend-desc';
      text.textContent = desc;
      item.append(kbd, text);
      controlsGrid.appendChild(item);
    }

    const startButton = document.createElement('button');
    startButton.type = 'button';
    startButton.id = 'start-button';
    startButton.className = 'primary-button';
    startButton.textContent = 'Başlat';
    startButton.addEventListener('click', (event) => {
      event.stopPropagation();
      callbacks.onStartClick(Number(this.startStationSelect.value));
    });

    startCard.append(logoWrap, title, startStationField, controlsGrid, startButton);
    this.startOverlay.appendChild(startCard);

    // =========================================================================
    // 2. PAUSE MENU OVERLAY (ESC)
    // =========================================================================
    this.pauseOverlay = document.createElement('div');
    this.pauseOverlay.className = 'overlay pause-overlay hidden';

    const pauseCard = document.createElement('div');
    pauseCard.className = 'glass-card pause-card';
    pauseCard.addEventListener('click', (e) => e.stopPropagation());
    pauseCard.addEventListener('mousedown', (e) => e.stopPropagation());

    const pauseHeader = document.createElement('div');
    pauseHeader.className = 'pause-header';
    const pauseTitle = document.createElement('h2');
    pauseTitle.className = 'pause-title';
    pauseTitle.textContent = 'Duraklatıldı';
    this.pauseStatusEl = document.createElement('div');
    this.pauseStatusEl.className = 'pause-status';
    pauseHeader.append(pauseTitle, this.pauseStatusEl);

    const resumeButton = document.createElement('button');
    resumeButton.type = 'button';
    resumeButton.id = 'resume-button';
    resumeButton.className = 'primary-button';
    resumeButton.textContent = 'Devam Et';
    resumeButton.addEventListener('click', () => {
      if (this.mode === 'PAUSED') {
        callbacks.onResumeClick();
      }
    });

    // Quick-jump station selector
    const jumpGroup = document.createElement('div');
    jumpGroup.className = 'field-group';
    const jumpLabel = document.createElement('label');
    jumpLabel.className = 'field-label';
    jumpLabel.htmlFor = 'pause-station-select';
    jumpLabel.textContent = 'Hızlı İstasyon Geçişi';

    const jumpRow = document.createElement('div');
    jumpRow.className = 'inline-row';
    this.pauseStationSelect = this.createStationSelect('pause-station-select');
    const jumpButton = document.createElement('button');
    jumpButton.type = 'button';
    jumpButton.id = 'jump-station-button';
    jumpButton.className = 'secondary-button';
    jumpButton.textContent = 'İstasyona Git';
    jumpButton.addEventListener('click', () => {
      callbacks.onJumpStation(Number(this.pauseStationSelect.value));
    });
    jumpRow.append(this.pauseStationSelect, jumpButton);
    jumpGroup.append(jumpLabel, jumpRow);

    // Graphics Quality preset selector (applies live at runtime without reload)
    const qualityGroup = document.createElement('div');
    qualityGroup.className = 'field-group';

    const qualityHeader = document.createElement('div');
    qualityHeader.className = 'field-header';
    const qualityLabel = document.createElement('span');
    qualityLabel.id = 'graphics-quality-label';
    qualityLabel.className = 'field-label';
    qualityLabel.textContent = 'Grafik Kalitesi';
    this.qualityHintEl = document.createElement('span');
    this.qualityHintEl.className = 'quality-hint';
    qualityHeader.append(qualityLabel, this.qualityHintEl);

    const qualitySegmented = document.createElement('div');
    qualitySegmented.className = 'quality-segmented';
    qualitySegmented.setAttribute('role', 'group');
    qualitySegmented.setAttribute('aria-labelledby', 'graphics-quality-label');

    for (const presetId of GRAPHICS_QUALITY_ORDER) {
      const preset = GRAPHICS_QUALITY_PRESETS[presetId];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `quality-${presetId}`;
      btn.className = 'quality-option';
      btn.textContent = preset.labelTr;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        callbacks.onGraphicsQualityChange(presetId);
      });
      this.qualityButtons.set(presetId, btn);
      qualitySegmented.appendChild(btn);
    }

    qualityGroup.append(qualityHeader, qualitySegmented);

    // Master volume + Mute controls
    const audioGroup = document.createElement('div');
    audioGroup.className = 'field-group';
    const audioHeader = document.createElement('div');
    audioHeader.className = 'field-header';
    const volLabel = document.createElement('label');
    volLabel.className = 'field-label';
    volLabel.htmlFor = 'volume-slider';
    volLabel.textContent = 'Ses Seviyesi';
    this.volumeValueEl = document.createElement('span');
    this.volumeValueEl.className = 'volume-readout';
    audioHeader.append(volLabel, this.volumeValueEl);

    const audioRow = document.createElement('div');
    audioRow.className = 'inline-row';

    this.volumeSlider = document.createElement('input');
    this.volumeSlider.type = 'range';
    this.volumeSlider.id = 'volume-slider';
    this.volumeSlider.className = 'volume-slider';
    this.volumeSlider.min = '0';
    this.volumeSlider.max = '100';
    this.volumeSlider.step = '1';
    this.volumeSlider.addEventListener('input', () => {
      callbacks.onVolumeChange(Number(this.volumeSlider.value) / 100);
    });

    this.muteToggleBtn = document.createElement('button');
    this.muteToggleBtn.type = 'button';
    this.muteToggleBtn.id = 'mute-toggle-button';
    this.muteToggleBtn.className = 'secondary-button';
    this.muteToggleBtn.addEventListener('click', () => {
      callbacks.onToggleMute();
    });

    audioRow.append(this.volumeSlider, this.muteToggleBtn);
    audioGroup.append(audioHeader, audioRow);

    pauseCard.append(pauseHeader, resumeButton, jumpGroup, qualityGroup, audioGroup);
    this.pauseOverlay.appendChild(pauseCard);

    // =========================================================================
    // 3. MINIMAL IN-GAME HUD
    // =========================================================================
    this.crosshair = document.createElement('div');
    this.crosshair.className = 'crosshair hidden';

    this.interactPrompt = document.createElement('div');
    this.interactPrompt.className = 'interact-prompt hidden';

    this.muteBadge = document.createElement('div');
    this.muteBadge.id = 'mute-badge';
    this.muteBadge.className = 'mute-badge hidden';
    this.muteBadge.textContent = 'SES KAPALI · [M]';

    this.timeScaleBadge = document.createElement('div');
    this.timeScaleBadge.className = 'timescale-badge hidden';

    // Top-right technical debug overlay — HIDDEN by default (toggleable with F3)
    this.debugOverlay = document.createElement('div');
    this.debugOverlay.className = 'debug-overlay hidden';

    this.debugStationEl = this.createDebugRow('İstasyon');
    this.debugDirectionEl = this.createDebugRow('Yön');
    this.debugZoneEl = this.createDebugRow('Bölge');
    this.debugTrainPhaseEl = this.createDebugRow('Tren');
    this.debugSpeedEl = this.createDebugRow('Hız');
    this.debugEtaEl = this.createDebugRow('Varış');
    this.debugTimeScaleEl = this.createDebugRow('Zaman');
    this.debugQualityEl = this.createDebugRow('Kalite');
    this.debugGpuEl = this.createDebugRow('GPU');
    this.debugGpuEl.textContent = initialSettings.gpuInfo.shortRenderer;
    this.debugGpuEl.title = initialSettings.gpuInfo.rawRenderer;
    this.debugGpuEl.classList.add('debug-gpu-val');
    if (initialSettings.gpuInfo.isSoftwareRenderer) {
      this.debugGpuEl.classList.add('debug-gpu-software');
    }
    this.debugFpsEl = this.createDebugRow('FPS');

    if (initialSettings.gpuInfo.isSoftwareRenderer) {
      const swWarning = document.createElement('div');
      swWarning.className = 'debug-gpu-warning';
      swWarning.setAttribute('role', 'status');
      swWarning.textContent = `⚠ Yazılım Render (${initialSettings.gpuInfo.shortRenderer})`;
      swWarning.title = initialSettings.gpuInfo.rawRenderer;
      this.debugOverlay.appendChild(swWarning);
    }

    this.updateTrainTelemetry(0, null);

    this.root.append(
      this.crosshair,
      this.interactPrompt,
      this.muteBadge,
      this.timeScaleBadge,
      this.debugOverlay,
      this.pauseOverlay,
      this.startOverlay,
    );

    this.syncAudioUI(initialSettings.volume, initialSettings.muted);
    this.syncGraphicsQuality(initialSettings.graphicsQuality);
    this.syncState();
    this.state.subscribe(() => this.syncState());
  }

  public setMode(mode: OverlayMode): void {
    this.mode = mode;
    this.startOverlay.classList.toggle('hidden', mode !== 'START');
    this.pauseOverlay.classList.toggle('hidden', mode !== 'PAUSED');
    this.crosshair.classList.toggle('hidden', mode !== 'PLAYING');
    if (mode === 'PAUSED') {
      this.pauseStationSelect.value = String(this.state.currentStationIndex);
    }
    if (mode !== 'PLAYING') {
      this.setInteractPrompt(null);
    }
  }

  public setInteractPrompt(promptText: string | null): void {
    if (!promptText || this.mode !== 'PLAYING') {
      this.interactPrompt.classList.add('hidden');
      this.crosshair.classList.remove('crosshair-active');
      return;
    }
    this.interactPrompt.textContent = promptText;
    this.interactPrompt.classList.remove('hidden');
    this.crosshair.classList.add('crosshair-active');
  }

  public syncAudioUI(volume: number, muted: boolean): void {
    const pct = Math.round(Math.max(0, Math.min(1, volume)) * 100);
    this.volumeSlider.value = String(pct);
    this.volumeValueEl.textContent = `${pct}%`;
    this.muteToggleBtn.textContent = muted ? 'Sesi Aç' : 'Sesi Kapat';
    this.muteToggleBtn.classList.toggle('button-muted', muted);
    this.muteBadge.classList.toggle('hidden', !muted);
  }

  public syncGraphicsQuality(quality: GraphicsQuality): void {
    const preset = GRAPHICS_QUALITY_PRESETS[quality];
    this.qualityHintEl.textContent = preset.hintTr;
    this.debugQualityEl.textContent = preset.labelTr;

    for (const [id, btn] of this.qualityButtons) {
      const isActive = id === quality;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }

  public toggleDebug(): void {
    this.debugVisible = !this.debugVisible;
    this.debugOverlay.classList.toggle('hidden', !this.debugVisible);
    if (this.debugVisible && this.lastFps >= 0) {
      this.debugFpsEl.textContent = String(this.lastFps);
    }
  }

  public updateFps(fps: number): void {
    if (fps === this.lastFps) return;
    this.lastFps = fps;
    if (this.debugVisible) {
      this.debugFpsEl.textContent = String(fps);
    }
  }

  public updateTrainTelemetry(speedKmh: number, etaSec: number | null): void {
    const speedText = `${Math.round(speedKmh)} km/s`;
    if (speedText !== this.lastSpeedText) {
      this.lastSpeedText = speedText;
      this.debugSpeedEl.textContent = speedText;
    }
    const etaText = etaSec !== null ? `${Math.ceil(etaSec)} sn` : '—';
    if (etaText !== this.lastEtaText) {
      this.lastEtaText = etaText;
      this.debugEtaEl.textContent = etaText;
    }
  }

  private syncState(): void {
    const station = this.state.getCurrentStation();
    const serviceTag = this.state.serviceLine === 'SHUTTLE' ? 'Mekik' : 'Ana Hat';
    this.debugStationEl.textContent = station.name;
    this.debugDirectionEl.textContent = `${this.state.getDestination()} (${serviceTag})`;
    this.debugZoneEl.textContent = this.state.playerZone;
    this.debugTrainPhaseEl.textContent = this.state.trainPhase;
    this.debugTimeScaleEl.textContent = `${this.state.timeScale}x`;

    const dirLabel = this.state.getDirectionLabel();
    this.pauseStatusEl.textContent = `${station.name} · ${dirLabel}`;
    this.startStationSelect.value = String(this.state.currentStationIndex);

    if (this.state.timeScale !== 1) {
      this.timeScaleBadge.textContent = `${this.state.timeScale}x`;
      this.timeScaleBadge.classList.remove('hidden');
    } else {
      this.timeScaleBadge.classList.add('hidden');
    }
  }

  private createStationSelect(id: string): HTMLSelectElement {
    const select = document.createElement('select');
    select.id = id;
    select.className = 'station-select';
    for (const station of M7_STATIONS) {
      const opt = document.createElement('option');
      opt.value = String(station.index);
      opt.textContent = station.name;
      select.appendChild(opt);
    }
    return select;
  }

  private createDebugRow(label: string): HTMLSpanElement {
    const row = document.createElement('div');
    row.className = 'debug-row';

    const key = document.createElement('span');
    key.className = 'debug-key';
    key.textContent = label;

    const val = document.createElement('span');
    val.className = 'debug-val';

    row.append(key, val);
    this.debugOverlay.appendChild(row);
    return val;
  }
}
