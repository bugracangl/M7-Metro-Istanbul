import * as THREE from 'three';
import { M7_COLORS, M7_STATIONS, type StationData } from '../data/stations';
import type { MetroDirection } from '../state/MetroState';

export interface WayfindingSignOptions {
  title: string;
  subtitle?: string;
  arrow?: 'left' | 'right' | 'down' | 'up';
  variant?: 'metro' | 'exit';
  showLogo?: boolean;
}

export interface LiveLedOverride {
  etaSec: number;
  docked: boolean;
}

export interface LiveLedScreenHandle {
  texture: THREE.CanvasTexture;
  update: (simSeconds: number, override?: LiveLedOverride | null) => void;
  setDirection: (direction: MetroDirection) => void;
  dispose: () => void;
}

export interface TrainLcdInfo {
  direction: MetroDirection;
  modeLabel: string;
  stationName: string;
  transferText: string;
  currentIndex: number;
}

export interface TrainLcdScreenHandle {
  texture: THREE.CanvasTexture;
  update: (info: TrainLcdInfo) => void;
  dispose: () => void;
}

export interface TrainDestinationDisplayHandle {
  texture: THREE.CanvasTexture;
  setText: (text: string) => void;
  dispose: () => void;
}

const TRANSFER_BADGE_COLORS: Record<string, string> = {
  M2: '#009B4C',
  Metrobüs: '#C9961A',
  M11: '#7B2CBF',
  T5: '#7A5C8F',
  T4: '#D4622A',
  M3: '#2A8AC9',
};

const MULTI_LINE_STATION_LABELS: Record<string, [string, string]> = {
  'Veysel Karani - Akşemsettin': ['Veysel Karani', 'Akşemsettin'],
  'Kazım Karabekir': ['Kazım', 'Karabekir'],
  'Karadeniz Mahallesi': ['Karadeniz', 'Mahallesi'],
  'Tekstilkent - Giyimkent': ['Tekstilkent', 'Giyimkent'],
  'Göztepe Mahallesi': ['Göztepe', 'Mahallesi'],
};

export class SignageGenerator {
  private readonly maxAnisotropy: number;
  private logoImage: HTMLImageElement | null = null;
  private logoLoaded = false;
  private readonly logoRedrawCallbacks = new Set<() => void>();

  constructor(maxAnisotropy = 8) {
    this.maxAnisotropy = Math.min(Math.max(1, maxAnisotropy), 8);
    this.preloadLogo();
  }

  private preloadLogo(): void {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.logoImage = img;
      this.logoLoaded = true;
      for (const redraw of this.logoRedrawCallbacks) {
        redraw();
      }
    };
    img.src = `${import.meta.env.BASE_URL}assets/images/m7logo.png`;
  }

  private drawM7Logo(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();

    if (this.logoLoaded && this.logoImage) {
      ctx.drawImage(this.logoImage, cx - radius, cy - radius, radius * 2, radius * 2);
    } else {
      ctx.fillStyle = M7_COLORS.LINE_PINK;
      ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `800 ${Math.round(radius * 0.92)}px "Segoe UI", Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('M7', cx, cy + radius * 0.05);
    }
    ctx.restore();
  }

  private configureTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.maxAnisotropy;
    texture.needsUpdate = true;
    return texture;
  }

  public createStationNameTexture(station: StationData): {
    texture: THREE.CanvasTexture;
    dispose: () => void;
  } {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;

      // Off-white architectural panel with subtle depth gradient
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, '#F7F8FA');
      bgGrad.addColorStop(1, '#E6E9EF');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Top and bottom M7 Line Pink bands
      const bandH = 30;
      ctx.fillStyle = M7_COLORS.LINE_PINK;
      ctx.fillRect(0, 0, w, bandH);
      ctx.fillRect(0, h - bandH, w, bandH);

      // Subtle inner trim line
      ctx.fillStyle = 'rgba(26, 43, 92, 0.10)';
      ctx.fillRect(0, bandH, w, 2);
      ctx.fillRect(0, h - bandH - 2, w, 2);

      // Circular M7 logo on the left
      const logoR = 62;
      const logoCx = 104;
      const logoCy = h / 2;
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 3;
      this.drawM7Logo(ctx, logoCx, logoCy, logoR);
      ctx.restore();

      // Bold uppercase Turkish station name in Signage Navy with 3D-extruded feel
      const upperName = station.name.toLocaleUpperCase('tr-TR');
      const textStartX = 196;
      const maxTextWidth = w - textStartX - 44;

      let fontSize = 86;
      ctx.font = `800 ${fontSize}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
      let measured = ctx.measureText(upperName).width;
      if (measured > maxTextWidth) {
        fontSize = Math.max(44, Math.floor((fontSize * maxTextWidth) / measured));
        ctx.font = `800 ${fontSize}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
      }

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      // Subtle 3D letter extrusion shadow
      ctx.fillStyle = 'rgba(12, 20, 44, 0.30)';
      ctx.fillText(upperName, textStartX + 4, h / 2 + 6);

      ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
      ctx.fillText(upperName, textStartX, h / 2 + 2);

      texture.needsUpdate = true;
    };

    draw();
    this.logoRedrawCallbacks.add(draw);

    return {
      texture,
      dispose: () => {
        this.logoRedrawCallbacks.delete(draw);
        texture.dispose();
      },
    };
  }

  public createWayfindingTexture(options: WayfindingSignOptions): {
    texture: THREE.CanvasTexture;
    dispose: () => void;
  } {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      const isExit = options.variant === 'exit';

      // Panel background
      ctx.fillStyle = isExit ? '#F2F5F8' : '#182442';
      ctx.fillRect(0, 0, w, h);

      // Top & bottom M7 pink accent strips
      ctx.fillStyle = M7_COLORS.LINE_PINK;
      ctx.fillRect(0, 0, w, 22);
      ctx.fillRect(0, h - 22, w, 22);

      let cursorX = 56;

      if (options.showLogo !== false && !isExit) {
        this.drawM7Logo(ctx, cursorX + 48, h / 2, 48);
        cursorX += 126;
      }

      if (isExit) {
        // Green exit badge matching Istanbul Metro overhead exit signage
        ctx.fillStyle = '#0F8A4B';
        ctx.fillRect(46, 56, 136, 144);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 54px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('↑', 114, 128);
        cursorX = 216;
      }

      // Optional directional arrow circle
      if (options.arrow && !isExit) {
        const arrowMap: Record<NonNullable<WayfindingSignOptions['arrow']>, string> = {
          left: '←',
          right: '→',
          down: '↓',
          up: '↑',
        };
        const arrowX = options.arrow === 'right' ? w - 92 : cursorX + 40;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(arrowX, h / 2, 40, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
        ctx.font = '800 48px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(arrowMap[options.arrow], arrowX, h / 2 + 2);

        if (options.arrow !== 'right') {
          cursorX += 108;
        }
      }

      // Main Turkish label
      const rightLimit = options.arrow === 'right' ? w - 155 : w - 42;
      const maxTextW = Math.max(200, rightLimit - cursorX);
      let titleSize = options.subtitle ? 64 : 76;
      ctx.font = `700 ${titleSize}px "Segoe UI", Arial, sans-serif`;
      const measured = ctx.measureText(options.title).width;
      if (measured > maxTextW) {
        titleSize = Math.max(36, Math.floor((titleSize * maxTextW) / measured));
        ctx.font = `700 ${titleSize}px "Segoe UI", Arial, sans-serif`;
      }

      ctx.fillStyle = isExit ? M7_COLORS.SIGNAGE_NAVY : '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(options.title, cursorX, options.subtitle ? h / 2 - 26 : h / 2 + 2);

      if (options.subtitle) {
        ctx.fillStyle = isExit ? '#43536F' : '#C8D6F0';
        ctx.font = '600 32px "Segoe UI", Arial, sans-serif';
        ctx.fillText(options.subtitle, cursorX, h / 2 + 38, maxTextW);
      }

      texture.needsUpdate = true;
    };

    draw();
    this.logoRedrawCallbacks.add(draw);

    return {
      texture,
      dispose: () => {
        this.logoRedrawCallbacks.delete(draw);
        texture.dispose();
      },
    };
  }

  public createLiveLedScreen(initialDirection: MetroDirection): LiveLedScreenHandle {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 288;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    let direction: MetroDirection = initialDirection;
    let lastKey = '';
    // Base simulated clock starting at 14:05
    const baseClockMinutes = 14 * 60 + 5;

    const render = (simSeconds: number, override?: LiveLedOverride | null) => {
      let firstEta: string;
      let secondEta: string;

      if (override) {
        firstEta = override.docked
          ? 'Peronda'
          : `${Math.max(1, Math.ceil(override.etaSec / 60))}dk`;
        secondEta = `${Math.max(1, Math.ceil((override.etaSec + 300) / 60))}dk`;
      } else {
        const cycleSeconds = 300; // 5-minute headway cycle
        const offsetSeconds = direction === 'MAHMUTBEY' ? 175 : 80;
        const phaseSec = (simSeconds + offsetSeconds) % cycleSeconds;
        const firstRemainingSec = Math.max(0, cycleSeconds - phaseSec);
        const firstMin = Math.ceil(firstRemainingSec / 60);
        const secondMin = firstMin + 5;
        firstEta = firstRemainingSec <= 18 ? 'Peronda' : `${firstMin}dk`;
        secondEta = `${secondMin}dk`;
      }

      const totalClockMin = baseClockMinutes + Math.floor(simSeconds / 60);
      const hours = Math.floor(totalClockMin / 60) % 24;
      const mins = totalClockMin % 60;
      const clockText = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
      const destText = direction === 'MAHMUTBEY' ? 'Mahmutbey' : 'Yıldız';

      const stateKey = `${destText}|${firstEta}|${secondEta}|${clockText}`;
      if (stateKey === lastKey) return;
      lastKey = stateKey;

      const w = canvas.width;
      const h = canvas.height;

      // Dark LED matrix housing background
      ctx.fillStyle = '#07090D';
      ctx.fillRect(0, 0, w, h);

      // Subtle inner bezel border
      ctx.strokeStyle = '#1C222D';
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, w - 8, h - 8);

      // Subtle horizontal divider
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(24, h / 2 - 1, w - 48, 2);

      // Row 1: Destination (warm white/amber), ETA (amber), Live Clock (bright white)
      ctx.textBaseline = 'middle';
      const row1Y = 82;
      const row2Y = 208;

      ctx.font = '700 62px Consolas, "Courier New", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#FFF0B8';
      ctx.fillText(destText, 38, row1Y);
      ctx.fillText(destText, 38, row2Y);

      ctx.textAlign = 'right';
      ctx.font = '700 60px Consolas, "Courier New", monospace';
      ctx.fillStyle = firstEta === 'Peronda' ? '#4CF090' : '#FFE8A0';
      ctx.fillText(firstEta, 700, row1Y);

      ctx.fillStyle = '#FFE8A0';
      ctx.fillText(secondEta, 700, row2Y);

      // Row 1 Right: Bright white clock (matches refs/m7yildiz.jpg)
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 68px Consolas, "Courier New", monospace';
      ctx.fillText(clockText, w - 36, row1Y);

      // Row 2 Right: Glowing cyan "4 Vagon" (matches refs/m7yildiz.jpg)
      ctx.fillStyle = M7_COLORS.TRAIN_TURQUOISE;
      ctx.font = '700 58px Consolas, "Courier New", monospace';
      ctx.fillText('4 Vagon', w - 36, row2Y);

      // Subtle LED scanline overlay
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      for (let y = 0; y < h; y += 6) {
        ctx.fillRect(0, y, w, 2);
      }

      texture.needsUpdate = true;
    };

    render(0);

    return {
      texture,
      update: render,
      setDirection: (nextDir: MetroDirection) => {
        if (direction === nextDir) return;
        direction = nextDir;
        lastKey = '';
        render(0);
      },
      dispose: () => {
        texture.dispose();
      },
    };
  }

  public createRouteDiagramTexture(
    currentStationIndex: number,
    direction: MetroDirection,
    arrowSide: 'left' | 'right',
  ): { texture: THREE.CanvasTexture; dispose: () => void } {
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 854;
    const ctx = canvas.getContext('2d')!;

    const w = canvas.width;
    const h = canvas.height;

    // Clean white board
    ctx.fillStyle = '#F7F8FA';
    ctx.fillRect(0, 0, w, h);

    // Top pink band (matches refs/Veysel_Karani_Station_M7_Metro_Line_Route.jpg)
    ctx.fillStyle = M7_COLORS.LINE_PINK;
    ctx.fillRect(0, 14, w, 58);

    // Header row: Navy circle with arrow + direction text
    const headerCenterY = 148;
    const arrowText = arrowSide === 'left' ? '←' : '→';
    const headerLabel = direction === 'MAHMUTBEY' ? 'Mahmutbey Yönü' : 'Yıldız Yönü';

    ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
    ctx.beginPath();
    ctx.arc(140, headerCenterY, 46, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 56px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(arrowText, 140, headerCenterY + 3);

    ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
    ctx.font = '700 84px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(headerLabel, 214, headerCenterY + 4);

    // Thin divider rule under header
    ctx.fillStyle = '#2B3856';
    ctx.fillRect(0, 224, w, 3);

    // Build ordered list of all 17 stations so destination is ALWAYS at the arrowSide
    const orderedStations = [...M7_STATIONS];
    const destinationIsHighIndex = direction === 'MAHMUTBEY'; // Mahmutbey = 16, Yıldız = 0
    const highIndexOnLeft =
      (destinationIsHighIndex && arrowSide === 'left') ||
      (!destinationIsHighIndex && arrowSide === 'right');

    if (highIndexOnLeft) {
      orderedStations.reverse();
    }

    const lineY = 548;
    const startX = 112;
    const endX = w - 112;
    const stepX = (endX - startX) / (orderedStations.length - 1);

    const isStationPassed = (stationIdx: number): boolean => {
      if (direction === 'MAHMUTBEY') {
        return stationIdx < currentStationIndex;
      }
      return stationIdx > currentStationIndex;
    };

    // Draw line segments between consecutive stations
    ctx.lineCap = 'butt';
    ctx.lineWidth = 18;
    for (let i = 0; i < orderedStations.length - 1; i++) {
      const a = orderedStations[i];
      const b = orderedStations[i + 1];
      const x1 = startX + i * stepX;
      const x2 = startX + (i + 1) * stepX;

      const segmentPassed = isStationPassed(a.index) || isStationPassed(b.index);
      ctx.strokeStyle = segmentPassed ? '#A5ABB4' : M7_COLORS.LINE_PINK;
      ctx.beginPath();
      ctx.moveTo(x1, lineY);
      ctx.lineTo(x2, lineY);
      ctx.stroke();
    }

    // Draw station ticks, nodes, angled names, and transfer badges
    for (let i = 0; i < orderedStations.length; i++) {
      const st = orderedStations[i];
      const x = startX + i * stepX;
      const isCurrent = st.index === currentStationIndex;
      const passed = isStationPassed(st.index);
      const hasTransfers = st.transfers.length > 0;

      // Vertical tick or transfer stem
      if (isCurrent) {
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(x, lineY, 24, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#157F4E';
        ctx.beginPath();
        ctx.arc(x, lineY, 19, 0, Math.PI * 2);
        ctx.fill();
      } else if (hasTransfers) {
        // Stem down to transfer badge(s)
        ctx.strokeStyle = passed ? '#9AA0A8' : M7_COLORS.SIGNAGE_NAVY;
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(x, lineY + 12);
        ctx.lineTo(x, lineY + 62);
        ctx.stroke();

        // White hollow transfer ring
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(x, lineY, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 6;
        ctx.strokeStyle = passed ? '#9AA0A8' : M7_COLORS.SIGNAGE_NAVY;
        ctx.stroke();
      } else {
        // Upward station tick
        ctx.strokeStyle = passed ? '#A5ABB4' : M7_COLORS.LINE_PINK;
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(x, lineY);
        ctx.lineTo(x, lineY - 24);
        ctx.stroke();
      }

      // Draw transfer badges below stem (even if current station has transfers)
      if (hasTransfers) {
        if (isCurrent) {
          ctx.strokeStyle = '#157F4E';
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.moveTo(x, lineY + 20);
          ctx.lineTo(x, lineY + 62);
          ctx.stroke();
        }
        const badgeCount = st.transfers.length;
        const badgeSpacing = 44;
        const firstBadgeX = x - ((badgeCount - 1) * badgeSpacing) / 2;

        for (let t = 0; t < badgeCount; t++) {
          const code = st.transfers[t];
          const bx = firstBadgeX + t * badgeSpacing;
          const by = lineY + 86;
          const badgeColor = passed ? '#A5ABB4' : (TRANSFER_BADGE_COLORS[code] ?? '#4A6FA5');

          ctx.fillStyle = badgeColor;
          ctx.beginPath();
          ctx.arc(bx, by, 21, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#FFFFFF';
          ctx.font = '800 17px "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const shortCode = code === 'Metrobüs' ? 'MB' : code;
          ctx.fillText(shortCode, bx, by + 1);
        }
      }

      // Angled station name above the line
      ctx.save();
      ctx.translate(x - 4, lineY - 36);
      ctx.rotate((-42 * Math.PI) / 180);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isCurrent
        ? '#146C43'
        : passed
          ? '#969CA6'
          : M7_COLORS.SIGNAGE_NAVY;
      ctx.font = `${isCurrent ? 800 : 700} 30px "Segoe UI", Arial, sans-serif`;

      const wrapped = MULTI_LINE_STATION_LABELS[st.name];
      if (wrapped) {
        ctx.fillText(wrapped[0], 0, -16);
        ctx.fillText(wrapped[1], 0, 16);
      } else {
        ctx.fillText(st.name, 0, 0);
      }
      ctx.restore();
    }

    // Bottom Warning Red bar
    const barY = h - 106;
    const barH = 92;
    ctx.fillStyle = M7_COLORS.WARNING_RED;
    ctx.fillRect(0, barY, w, barH);

    // Left and right "Do not lean" circular safety pictograms
    this.drawNoLeaningIcon(ctx, 270, barY + barH / 2, 34);
    this.drawNoLeaningIcon(ctx, w - 270, barY + barH / 2, 34);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 50px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Cam Bariyerlere Yaslanmak Tehlikeli ve Yasaktır!', w / 2, barY + barH / 2 + 2);

    const texture = this.configureTexture(canvas);
    return {
      texture,
      dispose: () => texture.dispose(),
    };
  }

  private drawNoLeaningIcon(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
  ): void {
    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();

    // Door line & leaning figure silhouette
    ctx.strokeStyle = '#1A1F29';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx + radius * 0.32, cy - radius * 0.52);
    ctx.lineTo(cx + radius * 0.32, cy + radius * 0.56);
    ctx.stroke();

    ctx.fillStyle = '#1A1F29';
    ctx.beginPath();
    ctx.arc(cx - radius * 0.08, cy - radius * 0.32, radius * 0.14, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx - radius * 0.08, cy - radius * 0.14);
    ctx.lineTo(cx - radius * 0.22, cy + radius * 0.45);
    ctx.moveTo(cx - radius * 0.06, cy - radius * 0.04);
    ctx.lineTo(cx + radius * 0.26, cy - radius * 0.06);
    ctx.stroke();

    // Red prohibition ring + slash
    ctx.strokeStyle = M7_COLORS.WARNING_RED;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 4, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - radius * 0.62, cy - radius * 0.62);
    ctx.lineTo(cx + radius * 0.62, cy + radius * 0.62);
    ctx.stroke();
    ctx.restore();
  }

  public createGraniteTileTextures(): {
    map: THREE.CanvasTexture;
    roughnessMap: THREE.CanvasTexture;
  } {
    const size = 512;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const cctx = colorCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext('2d')!;

    cctx.fillStyle = '#9EA4AC';
    cctx.fillRect(0, 0, size, size);

    rctx.fillStyle = '#303030'; // Low roughness (~0.19) for polished granite
    rctx.fillRect(0, 0, size, size);

    // Subtle tile-to-tile tonal variation (2x2 tiles per repeat)
    const tile = size / 2;
    const shades = ['#A6ACB4', '#9DA3AB', '#A2A8B0', '#9AA0A8'];
    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        cctx.fillStyle = shades[ty * 2 + tx];
        cctx.fillRect(tx * tile + 2, ty * tile + 2, tile - 4, tile - 4);
      }
    }

    // Deterministic granite mineral speckles
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < 4200; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const v = rand();
      const s = v > 0.85 ? 2 : 1;
      cctx.fillStyle = v > 0.55 ? 'rgba(255,255,255,0.14)' : 'rgba(35,40,48,0.16)';
      cctx.fillRect(x, y, s, s);
      rctx.fillStyle = v > 0.5 ? 'rgba(65,65,65,0.22)' : 'rgba(20,20,20,0.22)';
      rctx.fillRect(x, y, s, s);
    }

    // Crisp grout joints
    cctx.strokeStyle = 'rgba(42, 48, 56, 0.55)';
    cctx.lineWidth = 3;
    rctx.strokeStyle = '#C8C8C8'; // Matte grout seams
    rctx.lineWidth = 4;

    for (const pos of [0, tile]) {
      cctx.beginPath();
      cctx.moveTo(pos, 0);
      cctx.lineTo(pos, size);
      cctx.moveTo(0, pos);
      cctx.lineTo(size, pos);
      cctx.stroke();

      rctx.beginPath();
      rctx.moveTo(pos, 0);
      rctx.lineTo(pos, size);
      rctx.moveTo(0, pos);
      rctx.lineTo(size, pos);
      rctx.stroke();
    }

    const map = this.configureTexture(colorCanvas);
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;

    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    roughnessMap.wrapS = THREE.RepeatWrapping;
    roughnessMap.wrapT = THREE.RepeatWrapping;
    roughnessMap.anisotropy = this.maxAnisotropy;

    return { map, roughnessMap };
  }

  public createTactileYellowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = M7_COLORS.TACTILE_YELLOW;
    ctx.fillRect(0, 0, 256, 256);

    // Raised ribbed tactile paving bars
    for (let x = 14; x < 256; x += 42) {
      ctx.fillStyle = '#F3CD4B';
      ctx.fillRect(x, 0, 14, 256);
      ctx.fillStyle = '#BA9218';
      ctx.fillRect(x + 14, 0, 6, 256);
    }

    // Tile seam
    ctx.fillStyle = 'rgba(90, 68, 12, 0.45)';
    ctx.fillRect(0, 0, 256, 4);
    ctx.fillRect(0, 128, 256, 3);

    const tex = this.configureTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  public createTunnelCladdingTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, '#C8CCD2');
    grad.addColorStop(0.5, '#D2D6DC');
    grad.addColorStop(1, '#BCC1C9');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    // Architectural panel reveal joints matching refs/m7yildiz.jpg
    ctx.strokeStyle = '#383E48';
    ctx.lineWidth = 4;
    for (const y of [0, 170, 340]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(512, y);
      ctx.stroke();
    }
    for (const x of [0, 256]) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 512);
      ctx.stroke();
    }

    const tex = this.configureTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  public createBoardingDecalTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 512, 256);

    // Subtle yellow safety border line
    ctx.strokeStyle = M7_COLORS.TACTILE_YELLOW;
    ctx.lineWidth = 10;
    ctx.strokeRect(18, 18, 476, 220);

    // Left & right boarding queue arrows (pointing toward track / top of decal)
    ctx.fillStyle = '#E8ECF2';
    const drawArrow = (cx: number, cy: number, dirY: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, cy + dirY * 56);
      ctx.lineTo(cx - 34, cy - dirY * 6);
      ctx.lineTo(cx - 14, cy - dirY * 6);
      ctx.lineTo(cx - 14, cy - dirY * 54);
      ctx.lineTo(cx + 14, cy - dirY * 54);
      ctx.lineTo(cx + 14, cy - dirY * 6);
      ctx.lineTo(cx + 34, cy - dirY * 6);
      ctx.closePath();
      ctx.fill();
    };

    // Side boarding arrows (toward doors = -Y)
    drawArrow(96, 128, -1, '#1E73BE');
    drawArrow(416, 128, -1, '#1E73BE');
    // Center alighting arrow (out from doors = +Y)
    drawArrow(256, 128, 1, M7_COLORS.WARNING_RED);

    const tex = this.configureTexture(canvas);
    return tex;
  }

  public createIstanbulkartReaderTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#0F182A';
    ctx.fillRect(0, 0, 256, 256);

    // Glowing Istanbulkart blue/yellow contactless rings
    ctx.strokeStyle = '#2AA4F4';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(128, 120, 74, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = M7_COLORS.TACTILE_YELLOW;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(128, 120, 48, 0, Math.PI * 2);
    ctx.stroke();

    // Contactless wave glyph
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 26px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('KART', 128, 120);

    ctx.fillStyle = '#7FD0FF';
    ctx.font = '700 22px "Segoe UI", Arial, sans-serif';
    ctx.fillText('İSTANBULKART', 128, 224);

    return this.configureTexture(canvas);
  }

  public createTrainLcdScreen(): TrainLcdScreenHandle {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    let lastKey = '';
    let lastInfo: TrainLcdInfo | null = null;

    const draw = (info: TrainLcdInfo) => {
      const w = canvas.width;
      const h = canvas.height;

      // Dark navy LCD background
      ctx.fillStyle = '#0B1020';
      ctx.fillRect(0, 0, w, h);

      // Left M7 pink header block (0..230 px)
      ctx.fillStyle = M7_COLORS.LINE_PINK;
      ctx.fillRect(0, 0, 230, h);

      this.drawM7Logo(ctx, 56, h / 2, 42);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 26px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const dirTop = info.direction === 'MAHMUTBEY' ? 'Mahmutbey' : 'Yıldız';
      ctx.fillText(dirTop, 108, h / 2 - 16);
      ctx.fillText('Yönü', 108, h / 2 + 18);

      // Mode label ("Gelecek İstasyon" / "İstasyon")
      ctx.fillStyle = '#9FB3D9';
      ctx.font = '600 24px "Segoe UI", Arial, sans-serif';
      ctx.fillText(info.modeLabel, 260, 40);

      // Station name (auto-fit up to 54px, max width 740)
      let nameSize = 54;
      ctx.font = `700 ${nameSize}px "Segoe UI", Arial, sans-serif`;
      const measured = ctx.measureText(info.stationName).width;
      if (measured > 740) {
        nameSize = Math.max(30, Math.floor((nameSize * 740) / measured));
        ctx.font = `700 ${nameSize}px "Segoe UI", Arial, sans-serif`;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(info.stationName, 260, 92);

      // Transfer text in turquoise
      if (info.transferText) {
        ctx.fillStyle = M7_COLORS.TRAIN_TURQUOISE;
        ctx.font = '600 22px "Segoe UI", Arial, sans-serif';
        ctx.fillText(info.transferText, 260, 134, 740);
      }

      // 17-station progress dots bar at y = 152 from x = 260 to 1000
      const barStartX = 260;
      const barEndX = 1000;
      const barY = 152;
      const total = M7_STATIONS.length;
      const step = (barEndX - barStartX) / (total - 1);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(barStartX, barY);
      ctx.lineTo(barEndX, barY);
      ctx.stroke();

      for (let i = 0; i < total; i++) {
        const stationIdx = info.direction === 'MAHMUTBEY' ? i : total - 1 - i;
        const x = barStartX + i * step;
        const isCurrent = stationIdx === info.currentIndex;
        const passed =
          info.direction === 'MAHMUTBEY'
            ? stationIdx < info.currentIndex
            : stationIdx > info.currentIndex;

        ctx.fillStyle = isCurrent
          ? '#1DB46A'
          : passed
            ? '#7D8591'
            : M7_COLORS.LINE_PINK;
        ctx.beginPath();
        ctx.arc(x, barY, isCurrent ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fill();
      }

      texture.needsUpdate = true;
    };

    const redrawOnLogo = () => {
      if (lastInfo) draw(lastInfo);
    };
    this.logoRedrawCallbacks.add(redrawOnLogo);

    return {
      texture,
      update: (info: TrainLcdInfo) => {
        const key = `${info.direction}|${info.modeLabel}|${info.stationName}|${info.transferText}|${info.currentIndex}`;
        if (key === lastKey) return;
        lastKey = key;
        lastInfo = info;
        draw(info);
      },
      dispose: () => {
        this.logoRedrawCallbacks.delete(redrawOnLogo);
        texture.dispose();
      },
    };
  }

  public createTrainDestinationDisplay(): TrainDestinationDisplayHandle {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);
    let lastText = '';

    const setText = (text: string) => {
      if (text === lastText) return;
      lastText = text;

      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#050608';
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = '#FFB238';
      ctx.font = '700 76px Consolas, "Courier New", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, w / 2, h / 2 + 4, w - 36);

      // Dot-matrix scanline overlay
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      for (let y = 0; y < h; y += 5) {
        ctx.fillRect(0, y, w, 2);
      }

      texture.needsUpdate = true;
    };

    setText('MAHMUTBEY');

    return {
      texture,
      setText,
      dispose: () => texture.dispose(),
    };
  }

  public createGlowTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.3, 'rgba(255, 255, 255, 0.65)');
    grad.addColorStop(0.7, 'rgba(255, 255, 255, 0.16)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    return this.configureTexture(canvas);
  }
}
