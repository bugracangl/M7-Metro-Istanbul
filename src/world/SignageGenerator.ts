import * as THREE from 'three';
import {
  M7_COLORS,
  M7_STATIONS,
  MECIDIYEKOY_STATION_INDEX,
  type StationData,
} from '../data/stations';
import {
  getDirectionDisplayLabel,
  getServiceBounds,
  type MetroDirection,
  type ServiceLine,
} from '../state/MetroState';

export interface WayfindingSignOptions {
  title: string;
  subtitle?: string;
  arrow?: 'left' | 'right' | 'down' | 'up';
  variant?: 'metro' | 'exit';
  showLogo?: boolean;
  transferBadges?: string[];
}

export interface LiveLedOverride {
  etaSec: number;
  docked: boolean;
}

export interface LiveLedScreenHandle {
  texture: THREE.CanvasTexture;
  update: (simSeconds: number, override?: LiveLedOverride | null) => void;
  setDirection: (direction: MetroDirection, destinationText?: string) => void;
  dispose: () => void;
}

export interface TrainLcdInfo {
  direction: MetroDirection;
  serviceLine: ServiceLine;
  destinationName: string;
  mode: 'next' | 'current';
  modeLabel: string;
  stationName: string;
  transferText: string;
  currentStationIndex: number;
  nextStationIndex: number | null;
  blinkOn: boolean;
  isTerminal?: boolean;
}

export interface TrainLcdScreenHandle {
  texture: THREE.CanvasTexture;
  update: (info: TrainLcdInfo) => void;
  dispose: () => void;
}

export interface TrainCoveInfoScreenHandle {
  texture: THREE.CanvasTexture;
  update: (elapsedSec: number) => void;
  dispose: () => void;
}

export interface TrainDestinationDisplayHandle {
  texture: THREE.CanvasTexture;
  setText: (text: string) => void;
  dispose: () => void;
}

export interface PbrTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

const TRANSFER_BADGE_COLORS: Record<string, string> = {
  M2: '#009B4C',
  Metrobüs: '#1F3A8A',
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
  private maxAnisotropy: number;
  private logoImage: HTMLImageElement | null = null;
  private logoLoaded = false;
  private metrobusImage: HTMLImageElement | null = null;
  private metrobusLoaded = false;
  private readonly logoRedrawCallbacks = new Set<() => void>();

  constructor(maxAnisotropy = 8) {
    this.maxAnisotropy = Math.min(Math.max(1, maxAnisotropy), 8);
    this.preloadLogos();
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    this.maxAnisotropy = Math.min(Math.max(1, maxAnisotropy), 8);
  }

  private triggerLogoRedraws(): void {
    for (const redraw of this.logoRedrawCallbacks) {
      redraw();
    }
  }

  private preloadLogos(): void {
    const m7Img = new Image();
    m7Img.crossOrigin = 'anonymous';
    m7Img.onload = () => {
      this.logoImage = m7Img;
      this.logoLoaded = true;
      this.triggerLogoRedraws();
    };
    m7Img.src = `${import.meta.env.BASE_URL}assets/images/m7logo.png`;

    const metrobusImg = new Image();
    metrobusImg.crossOrigin = 'anonymous';
    metrobusImg.onload = () => {
      this.metrobusImage = metrobusImg;
      this.metrobusLoaded = true;
      this.triggerLogoRedraws();
    };
    metrobusImg.src = `${import.meta.env.BASE_URL}assets/logos/metrobus.webp`;
  }

  private drawRoundedRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.arcTo(x + w, y, x + w, y + radius, radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
    ctx.lineTo(x + radius, y + h);
    ctx.arcTo(x, y + h, x, y + h - radius, radius);
    ctx.lineTo(x, y + radius);
    ctx.arcTo(x, y, x + radius, y, radius);
    ctx.closePath();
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

  private drawMetrobusLogo(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    size: number,
    dimmed = false,
    withBorder = false,
  ): void {
    const half = size / 2;
    const x = cx - half;
    const y = cy - half;
    const corner = Math.max(4, size * 0.16);

    ctx.save();
    if (dimmed) {
      ctx.globalAlpha = 0.45;
    }

    this.drawRoundedRectPath(ctx, x, y, size, size, corner);
    ctx.save();
    ctx.clip();

    if (this.metrobusLoaded && this.metrobusImage) {
      ctx.drawImage(this.metrobusImage, x, y, size, size);
    } else {
      // Fallback graphic while WebP preloads (never renders placeholder "MB" text)
      ctx.fillStyle = '#1498D5';
      ctx.fillRect(x, y, size, size * 0.42);
      ctx.fillStyle = '#203276';
      ctx.fillRect(x, y + size * 0.42, size, size * 0.58);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = Math.max(2, size * 0.08);
      ctx.beginPath();
      ctx.moveTo(x + size * 0.25, y + size * 0.34);
      ctx.lineTo(x + size * 0.58, y + size * 0.68);
      ctx.stroke();
    }
    ctx.restore();

    if (withBorder) {
      this.drawRoundedRectPath(ctx, x, y, size, size, corner);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = Math.max(1.5, size * 0.045);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawTransferBadge(
    ctx: CanvasRenderingContext2D,
    code: string,
    cx: number,
    cy: number,
    size: number,
    dimmed = false,
    onDarkBg = false,
  ): void {
    if (code === 'Metrobüs') {
      this.drawMetrobusLogo(ctx, cx, cy, size, dimmed, onDarkBg);
      return;
    }

    const r = size / 2;
    const badgeColor = dimmed ? '#A5ABB4' : (TRANSFER_BADGE_COLORS[code] ?? '#4A6FA5');

    ctx.save();
    ctx.fillStyle = badgeColor;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    if (onDarkBg) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = Math.max(1.5, size * 0.045);
      ctx.stroke();
    }

    ctx.fillStyle = '#FFFFFF';
    const fontScale = code.length >= 3 ? 0.37 : 0.43;
    ctx.font = `800 ${Math.round(size * fontScale)}px "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(code, cx, cy + 1);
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

      // Transfer badges (including official Metrobüs logo) aligned neatly on the right side
      const badges = options.transferBadges ?? [];
      let rightLimit = options.arrow === 'right' ? w - 155 : w - 42;
      if (badges.length > 0) {
        const badgeSize = 86;
        const badgeGap = 16;
        const blockRight = options.arrow === 'right' ? w - 158 : w - 42;
        const blockW = badges.length * badgeSize + (badges.length - 1) * badgeGap;
        const startBx = blockRight - blockW + badgeSize / 2;
        for (let b = 0; b < badges.length; b++) {
          this.drawTransferBadge(
            ctx,
            badges[b],
            startBx + b * (badgeSize + badgeGap),
            h / 2,
            badgeSize,
            false,
            !isExit,
          );
        }
        rightLimit = blockRight - blockW - 24;
      }

      // Main Turkish label
      const maxTextW = Math.max(180, rightLimit - cursorX);
      let titleSize = options.subtitle ? 62 : 74;
      ctx.font = `700 ${titleSize}px "Segoe UI", Arial, sans-serif`;
      const measured = ctx.measureText(options.title).width;
      if (measured > maxTextW) {
        titleSize = Math.max(34, Math.floor((titleSize * maxTextW) / measured));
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

  public createLiveLedScreen(
    initialDirection: MetroDirection,
    initialDestinationText?: string,
  ): LiveLedScreenHandle {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 288;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    let direction: MetroDirection = initialDirection;
    let destinationOverride: string | undefined = initialDestinationText;
    let lastClockMin = -1;
    let lastFirstMin = -2;
    let lastSecondMin = -1;
    let lastDocked = false;
    let lastDestText = '';
    // Base simulated clock starting at 14:05
    const baseClockMinutes = 14 * 60 + 5;

    const render = (simSeconds: number, override?: LiveLedOverride | null) => {
      let docked = false;
      let firstMin = 0;
      let secondMin = 0;

      if (override) {
        docked = override.docked;
        firstMin = docked ? 0 : Math.max(1, Math.ceil(override.etaSec / 60));
        secondMin = Math.max(1, Math.ceil((override.etaSec + 300) / 60));
      } else {
        const cycleSeconds = 300; // 5-minute headway cycle
        const offsetSeconds = direction === 'MAHMUTBEY' ? 175 : 80;
        const phaseSec = (simSeconds + offsetSeconds) % cycleSeconds;
        const firstRemainingSec = Math.max(0, cycleSeconds - phaseSec);
        docked = firstRemainingSec <= 18;
        firstMin = docked ? 0 : Math.ceil(firstRemainingSec / 60);
        secondMin = Math.ceil(firstRemainingSec / 60) + 5;
      }

      const totalClockMin = baseClockMinutes + Math.floor(simSeconds / 60);
      const destText =
        destinationOverride ?? (direction === 'MAHMUTBEY' ? 'Mahmutbey' : 'Mecidiyeköy');

      if (
        totalClockMin === lastClockMin &&
        firstMin === lastFirstMin &&
        secondMin === lastSecondMin &&
        docked === lastDocked &&
        destText === lastDestText
      ) {
        return;
      }

      lastClockMin = totalClockMin;
      lastFirstMin = firstMin;
      lastSecondMin = secondMin;
      lastDocked = docked;
      lastDestText = destText;

      const firstEta = docked ? 'Peronda' : `${firstMin}dk`;
      const secondEta = `${secondMin}dk`;
      const hours = Math.floor(totalClockMin / 60) % 24;
      const mins = totalClockMin % 60;
      const clockText = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;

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

      const destFontSize = destText.length > 11 ? 52 : destText.length > 9 ? 58 : 62;
      ctx.font = `700 ${destFontSize}px Consolas, "Courier New", monospace`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#FFF0B8';
      ctx.fillText(destText, 38, row1Y, 415);
      ctx.fillText(destText, 38, row2Y, 415);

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
      setDirection: (nextDir: MetroDirection, nextDestText?: string) => {
        if (direction === nextDir && destinationOverride === nextDestText) return;
        direction = nextDir;
        destinationOverride = nextDestText;
        lastClockMin = -1;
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
    serviceLine: ServiceLine = currentStationIndex < MECIDIYEKOY_STATION_INDEX ? 'SHUTTLE' : 'MAIN',
    headerLabelOverride?: string,
  ): { texture: THREE.CanvasTexture; dispose: () => void } {
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 854;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    const draw = () => {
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
      const headerLabel =
        headerLabelOverride ??
        getDirectionDisplayLabel(serviceLine, direction, currentStationIndex);

      ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
      ctx.beginPath();
      ctx.arc(140, headerCenterY, 46, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 56px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(arrowText, 140, headerCenterY + 3);

      const maxHeaderW = w - 260;
      let headerSize = 84;
      ctx.font = `700 ${headerSize}px "Segoe UI", Arial, sans-serif`;
      const measuredHeader = ctx.measureText(headerLabel).width;
      if (measuredHeader > maxHeaderW) {
        headerSize = Math.max(52, Math.floor((headerSize * maxHeaderW) / measuredHeader));
        ctx.font = `700 ${headerSize}px "Segoe UI", Arial, sans-serif`;
      }
      ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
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

      const [serviceMin, serviceMax] = getServiceBounds(serviceLine);
      const isInActiveService = (stationIdx: number): boolean =>
        stationIdx >= serviceMin && stationIdx <= serviceMax;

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

      // Draw line segments between consecutive stations (all 17 stations visible; connecting branch dashed)
      ctx.lineCap = 'butt';
      ctx.lineWidth = 18;
      for (let i = 0; i < orderedStations.length - 1; i++) {
        const a = orderedStations[i];
        const b = orderedStations[i + 1];
        const x1 = startX + i * stepX;
        const x2 = startX + (i + 1) * stepX;

        const segmentInService = isInActiveService(a.index) && isInActiveService(b.index);
        const segmentPassed = isStationPassed(a.index) || isStationPassed(b.index);

        if (!segmentInService) {
          ctx.save();
          ctx.setLineDash([18, 12]);
          ctx.strokeStyle = '#C892AB';
          ctx.beginPath();
          ctx.moveTo(x1, lineY);
          ctx.lineTo(x2, lineY);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.strokeStyle = segmentPassed ? '#A5ABB4' : M7_COLORS.LINE_PINK;
          ctx.beginPath();
          ctx.moveTo(x1, lineY);
          ctx.lineTo(x2, lineY);
          ctx.stroke();
        }
      }

      // Draw station ticks, nodes, angled names, and transfer badges
      for (let i = 0; i < orderedStations.length; i++) {
        const st = orderedStations[i];
        const x = startX + i * stepX;
        const isCurrent = st.index === currentStationIndex;
        const inService = isInActiveService(st.index);
        const passed = inService && isStationPassed(st.index);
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
          ctx.strokeStyle = !inService
            ? '#C892AB'
            : passed
              ? '#A5ABB4'
              : M7_COLORS.LINE_PINK;
          ctx.lineWidth = 10;
          ctx.beginPath();
          ctx.moveTo(x, lineY);
          ctx.lineTo(x, lineY - 24);
          ctx.stroke();
        }

        // Draw transfer badges below stem (using real official Metrobüs logo)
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
          const badgeSize = 44;
          const badgeSpacing = 50;
          const firstBadgeX = x - ((badgeCount - 1) * badgeSpacing) / 2;

          for (let t = 0; t < badgeCount; t++) {
            const code = st.transfers[t];
            const bx = firstBadgeX + t * badgeSpacing;
            const by = lineY + 86;
            this.drawTransferBadge(ctx, code, bx, by, badgeSize, passed, false);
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
            : inService
              ? M7_COLORS.SIGNAGE_NAVY
              : '#4D5A78';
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

  private configureRepeatColorTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const tex = this.configureTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  private configureDataTexture(canvas: HTMLCanvasElement, repeat = true): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.NoColorSpace;
    if (repeat) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
    }
    tex.anisotropy = this.maxAnisotropy;
    tex.needsUpdate = true;
    return tex;
  }

  public createGlowingExitSignTexture(arrow: 'up' | 'left' | 'right' | 'none' = 'up'): {
    texture: THREE.CanvasTexture;
    dispose: () => void;
  } {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 192;
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const h = canvas.height;

    // Luminous emerald green emergency/exit lightbox gradient (matches refs/m7kazimkarabekir.jpg)
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 24, w * 0.5, h * 0.5, w * 0.62);
    grad.addColorStop(0, '#13C964');
    grad.addColorStop(0.65, '#0BA54E');
    grad.addColorStop(1, '#077E3B');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle crisp inner white frame
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, w - 20, h - 20);

    // Left ISO running-person-to-door pictogram
    const doorX = 40;
    const doorY = 34;
    const doorW = 86;
    const doorH = 124;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(doorX, doorY, doorW, doorH);
    ctx.fillStyle = '#0A9A49';
    ctx.fillRect(doorX + 10, doorY + 10, doorW - 20, doorH - 10);

    // Stylized running figure silhouette exiting left door
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(doorX + 54, doorY + 34, 11, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    // Torso
    ctx.moveTo(doorX + 50, doorY + 48);
    ctx.lineTo(doorX + 42, doorY + 84);
    // Forward & trailing arms
    ctx.moveTo(doorX + 26, doorY + 62);
    ctx.lineTo(doorX + 48, doorY + 56);
    ctx.lineTo(doorX + 70, doorY + 70);
    // Striding legs
    ctx.moveTo(doorX + 42, doorY + 84);
    ctx.lineTo(doorX + 26, doorY + 114);
    ctx.moveTo(doorX + 42, doorY + 84);
    ctx.lineTo(doorX + 62, doorY + 98);
    ctx.lineTo(doorX + 54, doorY + 118);
    ctx.stroke();

    // Bold white Turkish "ÇIKIŞ" label
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const textCenterX = arrow === 'none' ? 314 : 272;
    ctx.font = '800 72px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
    ctx.fillText('ÇIKIŞ', textCenterX, h / 2 + 4);

    if (arrow !== 'none') {
      const arrowGlyph = arrow === 'left' ? '←' : arrow === 'right' ? '→' : '↑';
      ctx.font = '800 78px "Segoe UI", Arial, sans-serif';
      ctx.fillText(arrowGlyph, 444, h / 2 + 2);
    }

    const texture = this.configureTexture(canvas);
    return {
      texture,
      dispose: () => texture.dispose(),
    };
  }

  public createGraniteTileTextures(variant: 'light' | 'dark' = 'light'): PbrTextureSet {
    const size = 512;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const cctx = colorCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d')!;

    const isDark = variant === 'dark';
    const tile = size / 2;

    cctx.fillStyle = isDark ? '#14181F' : '#9FA6B0';
    cctx.fillRect(0, 0, size, size);

    // Polished granite (~0.16 light, ~0.14 dark) when paired with material roughness = 1.0
    rctx.fillStyle = isDark ? '#242424' : '#292929';
    rctx.fillRect(0, 0, size, size);

    bctx.fillStyle = '#E6E6E6';
    bctx.fillRect(0, 0, size, size);

    // Subtle tile-to-tile tonal variation (2x2 tiles per repeat)
    const shades = isDark
      ? ['#1B2028', '#151920', '#1E242D', '#171C24']
      : ['#B6BCC4', '#ADB4BD', '#B2B9C2', '#A8B0B9'];
    const roughShades = isDark
      ? ['#222222', '#262626', '#232323', '#272727']
      : ['#272727', '#2B2B2B', '#282828', '#2C2C2C'];

    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        const idx = ty * 2 + tx;
        cctx.fillStyle = shades[idx];
        cctx.fillRect(tx * tile + 2, ty * tile + 2, tile - 4, tile - 4);
        rctx.fillStyle = roughShades[idx];
        rctx.fillRect(tx * tile + 2, ty * tile + 2, tile - 4, tile - 4);
      }
    }

    // Deterministic multi-scale granite crystalline speckles (quartz, feldspar, mica)
    let seed = isDark ? 4919 : 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < 6800; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const v = rand();
      const s = v > 0.86 ? 3 : v > 0.52 ? 2 : 1;

      if (isDark) {
        cctx.fillStyle =
          v > 0.84
            ? 'rgba(195,205,220,0.16)'
            : v > 0.45
              ? 'rgba(65,74,88,0.22)'
              : 'rgba(6,8,12,0.34)';
      } else {
        cctx.fillStyle =
          v > 0.72
            ? 'rgba(255,255,255,0.22)'
            : v > 0.36
              ? 'rgba(72,78,88,0.18)'
              : 'rgba(24,28,36,0.24)';
      }
      cctx.fillRect(x, y, s, s);

      rctx.fillStyle = v > 0.55 ? 'rgba(58,58,58,0.24)' : 'rgba(18,18,18,0.24)';
      rctx.fillRect(x, y, s, s);

      bctx.fillStyle = v > 0.5 ? 'rgba(255,255,255,0.10)' : 'rgba(120,120,120,0.10)';
      bctx.fillRect(x, y, s, s);
    }

    // Crisp beveled grout seams (diffuse + matte roughness + recessed bump)
    cctx.strokeStyle = isDark ? 'rgba(8, 10, 14, 0.82)' : 'rgba(42, 48, 56, 0.58)';
    cctx.lineWidth = 3;
    rctx.strokeStyle = isDark ? '#C8C8C8' : '#DCDCDC';
    rctx.lineWidth = 4;
    bctx.strokeStyle = '#1C1C1C';
    bctx.lineWidth = 4;

    for (const pos of [0, tile]) {
      for (const ctx of [cctx, rctx, bctx]) {
        ctx.beginPath();
        ctx.moveTo(pos, 0);
        ctx.lineTo(pos, size);
        ctx.moveTo(0, pos);
        ctx.lineTo(size, pos);
        ctx.stroke();
      }
      // Subtle highlight lip along tile bevel in bump map
      bctx.strokeStyle = '#F5F5F5';
      bctx.lineWidth = 1;
      bctx.beginPath();
      bctx.moveTo(pos + 3, 0);
      bctx.lineTo(pos + 3, size);
      bctx.moveTo(0, pos + 3);
      bctx.lineTo(size, pos + 3);
      bctx.stroke();
      bctx.strokeStyle = '#1C1C1C';
      bctx.lineWidth = 4;
    }

    return {
      map: this.configureRepeatColorTexture(colorCanvas),
      roughnessMap: this.configureDataTexture(roughCanvas),
      bumpMap: this.configureDataTexture(bumpCanvas),
    };
  }

  public createWallCladdingTextures(): PbrTextureSet {
    const size = 512;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const cctx = colorCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rctx = roughCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d')!;

    // Architectural composite wall cladding (2 cols x 3 rows matching refs/m7yildiz.jpg & m7kazimkarabekir.jpg)
    const rowYs = [0, 171, 342, 512];
    const colXs = [0, 256, 512];
    const panelTones = [
      ['#CFD5DD', '#CBD1DA'],
      ['#D4DAE2', '#CFD5DD'],
      ['#C8CFD8', '#CDD3DC'],
    ];

    rctx.fillStyle = '#737373'; // ~0.45 satin architectural composite
    rctx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#E2E2E2';
    bctx.fillRect(0, 0, size, size);

    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 2; c++) {
        const x = colXs[c];
        const y = rowYs[r];
        const pw = colXs[c + 1] - x;
        const ph = rowYs[r + 1] - y;

        const grad = cctx.createLinearGradient(x, y, x, y + ph);
        grad.addColorStop(0, panelTones[r][c]);
        grad.addColorStop(0.55, '#D5DBE3');
        grad.addColorStop(1, '#C2C8D2');
        cctx.fillStyle = grad;
        cctx.fillRect(x, y, pw, ph);

        // Subtle satin roughness variance per panel
        rctx.fillStyle = (r + c) % 2 === 0 ? '#6E6E6E' : '#7A7A7A';
        rctx.fillRect(x + 2, y + 2, pw - 4, ph - 4);
      }
    }

    // Subtle micro-brushed horizontal composite grain
    let seed = 7321;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 650; i++) {
      const y = Math.floor(rand() * size);
      const x = Math.floor(rand() * size);
      const len = 24 + Math.floor(rand() * 90);
      const bright = rand() > 0.5;
      cctx.fillStyle = bright ? 'rgba(255,255,255,0.045)' : 'rgba(30,36,46,0.045)';
      cctx.fillRect(x, y, len, 1);
      rctx.fillStyle = bright ? 'rgba(140,140,140,0.09)' : 'rgba(90,90,90,0.09)';
      rctx.fillRect(x, y, len, 1);
    }

    // Deep architectural panel reveal joints + crisp edge highlights
    cctx.strokeStyle = '#323844';
    cctx.lineWidth = 4;
    rctx.strokeStyle = '#DCDCDC';
    rctx.lineWidth = 5;
    bctx.strokeStyle = '#181818';
    bctx.lineWidth = 5;

    for (const y of [0, 171, 342]) {
      for (const ctx of [cctx, rctx, bctx]) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(size, y);
        ctx.stroke();
      }
      cctx.fillStyle = 'rgba(255,255,255,0.32)';
      cctx.fillRect(0, y + 2, size, 1);
      bctx.fillStyle = '#F6F6F6';
      bctx.fillRect(0, y + 3, size, 1);
    }
    for (const x of [0, 256]) {
      for (const ctx of [cctx, rctx, bctx]) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, size);
        ctx.stroke();
      }
      cctx.fillStyle = 'rgba(255,255,255,0.28)';
      cctx.fillRect(x + 2, 0, 1, size);
      bctx.fillStyle = '#F6F6F6';
      bctx.fillRect(x + 3, 0, 1, size);
    }

    return {
      map: this.configureRepeatColorTexture(colorCanvas),
      roughnessMap: this.configureDataTexture(roughCanvas),
      bumpMap: this.configureDataTexture(bumpCanvas),
    };
  }

  public createStairTreadTextures(): { tread: PbrTextureSet; riser: PbrTextureSet } {
    const w = 512;
    const h = 256;

    // --- 1. Concrete Stair Tread (+Y face: bottom of canvas maps to +Z front nosing edge) ---
    const tCol = document.createElement('canvas');
    tCol.width = w;
    tCol.height = h;
    const tc = tCol.getContext('2d')!;

    const tRough = document.createElement('canvas');
    tRough.width = w;
    tRough.height = h;
    const tr = tRough.getContext('2d')!;

    const tBump = document.createElement('canvas');
    tBump.width = w;
    tBump.height = h;
    const tb = tBump.getContext('2d')!;

    const treadGrad = tc.createLinearGradient(0, 0, 0, h);
    treadGrad.addColorStop(0, '#787F8A');
    treadGrad.addColorStop(0.65, '#8B929D');
    treadGrad.addColorStop(1, '#828994');
    tc.fillStyle = treadGrad;
    tc.fillRect(0, 0, w, h);

    tr.fillStyle = '#929292'; // Matte-satin concrete (~0.57)
    tr.fillRect(0, 0, w, h);
    // Subtle center foot-traffic polish
    const wearGrad = tr.createLinearGradient(0, 0, w, 0);
    wearGrad.addColorStop(0, 'rgba(155,155,155,0.25)');
    wearGrad.addColorStop(0.5, 'rgba(105,105,105,0.32)');
    wearGrad.addColorStop(1, 'rgba(155,155,155,0.25)');
    tr.fillStyle = wearGrad;
    tr.fillRect(0, 0, w, h);

    tb.fillStyle = '#909090';
    tb.fillRect(0, 0, w, h);

    // Deterministic terrazzo/concrete aggregate speckles
    let seed = 2741;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 4200; i++) {
      const x = Math.floor(rand() * w);
      const y = Math.floor(rand() * h);
      const v = rand();
      const s = v > 0.8 ? 2 : 1;
      tc.fillStyle = v > 0.55 ? 'rgba(240,244,250,0.16)' : 'rgba(28,33,40,0.22)';
      tc.fillRect(x, y, s, s);
      tb.fillStyle = v > 0.5 ? 'rgba(195,195,195,0.25)' : 'rgba(95,95,95,0.25)';
      tb.fillRect(x, y, s, s);
    }

    // Front anti-slip edge nosing band (+Z edge = bottom of canvas y=194..252)
    tc.fillStyle = '#4B525D';
    tc.fillRect(0, 192, w, 64);
    tr.fillStyle = '#606060';
    tr.fillRect(0, 192, w, 64);
    tb.fillStyle = '#B8B8B8';
    tb.fillRect(0, 192, w, 64);

    // 3 gritty carborundum anti-slip grip strips + crisp metallic front nosing lip
    for (const sy of [200, 218, 236]) {
      tc.fillStyle = '#1E222A';
      tc.fillRect(10, sy, w - 20, 10);
      tc.fillStyle = '#6C7482';
      tc.fillRect(10, sy + 10, w - 20, 2);

      tr.fillStyle = '#E8E8E8'; // High-grip matte carborundum
      tr.fillRect(10, sy, w - 20, 10);

      tb.fillStyle = '#181818';
      tb.fillRect(10, sy, w - 20, 4);
      tb.fillStyle = '#F2F2F2';
      tb.fillRect(10, sy + 4, w - 20, 6);
    }

    // Bright subtle contrast lip right at nosing front edge
    tc.fillStyle = '#AEB6C2';
    tc.fillRect(0, 250, w, 6);

    // --- 2. Darker Concrete Stair Riser (+Z vertical face: top of canvas = under nosing shadow) ---
    const rCol = document.createElement('canvas');
    rCol.width = w;
    rCol.height = h;
    const rc = rCol.getContext('2d')!;

    const rRough = document.createElement('canvas');
    rRough.width = w;
    rRough.height = h;
    const rr = rRough.getContext('2d')!;

    const rBump = document.createElement('canvas');
    rBump.width = w;
    rBump.height = h;
    const rb = rBump.getContext('2d')!;

    const riserGrad = rc.createLinearGradient(0, 0, 0, h);
    riserGrad.addColorStop(0, '#373D47'); // Shadow directly under overhanging step nosing
    riserGrad.addColorStop(0.24, '#505763');
    riserGrad.addColorStop(1, '#5A616E');
    rc.fillStyle = riserGrad;
    rc.fillRect(0, 0, w, h);

    rr.fillStyle = '#C4C4C4'; // Matte vertical concrete (~0.77)
    rr.fillRect(0, 0, w, h);

    rb.fillStyle = '#888888';
    rb.fillRect(0, 0, w, h);

    for (let i = 0; i < 3200; i++) {
      const x = Math.floor(rand() * w);
      const y = Math.floor(rand() * h);
      const v = rand();
      const s = v > 0.82 ? 2 : 1;
      rc.fillStyle = v > 0.55 ? 'rgba(215,222,232,0.10)' : 'rgba(18,22,28,0.20)';
      rc.fillRect(x, y, s, s);
      rb.fillStyle = v > 0.5 ? 'rgba(175,175,175,0.22)' : 'rgba(85,85,85,0.22)';
      rb.fillRect(x, y, s, s);
    }

    return {
      tread: {
        map: this.configureTexture(tCol),
        roughnessMap: this.configureDataTexture(tRough, false),
        bumpMap: this.configureDataTexture(tBump, false),
      },
      riser: {
        map: this.configureTexture(rCol),
        roughnessMap: this.configureDataTexture(rRough, false),
        bumpMap: this.configureDataTexture(rBump, false),
      },
    };
  }

  public createEscalatorStepTextures(): PbrTextureSet {
    const w = 512;
    const h = 256;

    const colCanvas = document.createElement('canvas');
    colCanvas.width = w;
    colCanvas.height = h;
    const cc = colCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = w;
    roughCanvas.height = h;
    const rc = roughCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = w;
    bumpCanvas.height = h;
    const bc = bumpCanvas.getContext('2d')!;

    // Dark anodized die-cast aluminum base
    cc.fillStyle = '#20252E';
    cc.fillRect(0, 0, w, h);
    rc.fillStyle = '#B8B8B8';
    rc.fillRect(0, 0, w, h);
    bc.fillStyle = '#181818';
    bc.fillRect(0, 0, w, h);

    // High-density longitudinal metallic cleat grooves across step width
    const cleatPitch = 10;
    for (let x = 2; x < w; x += cleatPitch) {
      // Metallic cleat crest
      cc.fillStyle = '#4B5360';
      cc.fillRect(x, 0, 5, h);
      cc.fillStyle = '#6A7382';
      cc.fillRect(x + 1, 0, 2, h);
      // Deep slot
      cc.fillStyle = '#0D1015';
      cc.fillRect(x + 5, 0, 5, h);

      rc.fillStyle = '#404040'; // Glossy brushed steel cleat top (~0.25)
      rc.fillRect(x, 0, 5, h);
      rc.fillStyle = '#C8C8C8'; // Dark matte recessed groove
      rc.fillRect(x + 5, 0, 5, h);

      bc.fillStyle = '#F2F2F2';
      bc.fillRect(x, 0, 5, h);
      bc.fillStyle = '#141414';
      bc.fillRect(x + 5, 0, 5, h);
    }

    // Vivid yellow safety demarcation borders along front (+Z = bottom) & left/right sides
    const drawYellowBand = (x: number, y: number, bw: number, bh: number) => {
      cc.fillStyle = M7_COLORS.TACTILE_YELLOW;
      cc.fillRect(x, y, bw, bh);
      // Keep cleat slots visible over the yellow safety border for authentic machined look
      cc.fillStyle = 'rgba(20, 16, 4, 0.42)';
      for (let gx = Math.floor(x / cleatPitch) * cleatPitch + 5; gx < x + bw; gx += cleatPitch) {
        if (gx >= x) cc.fillRect(gx, y, 4, bh);
      }
      rc.fillStyle = '#686868';
      rc.fillRect(x, y, bw, bh);
    };

    // Front safety strip (maps to +Z nosing edge)
    drawYellowBand(0, h - 34, w, 34);
    // Left & right side demarcation borders
    drawYellowBand(0, 0, 24, h);
    drawYellowBand(w - 24, 0, 24, h);

    return {
      map: this.configureTexture(colCanvas),
      roughnessMap: this.configureDataTexture(roughCanvas, false),
      bumpMap: this.configureDataTexture(bumpCanvas, false),
    };
  }

  public createTactileYellowTextures(): PbrTextureSet {
    const size = 256;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const cc = colorCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rc = roughCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bc = bumpCanvas.getContext('2d')!;

    cc.fillStyle = M7_COLORS.TACTILE_YELLOW;
    cc.fillRect(0, 0, size, size);
    rc.fillStyle = '#C0C0C0'; // Matte recessed tactile channels (~0.75)
    rc.fillRect(0, 0, size, size);
    bc.fillStyle = '#242424';
    bc.fillRect(0, 0, size, size);

    // 6 raised longitudinal tactile guidance ribs per tile width
    for (let x = 12; x < size; x += 42) {
      // Left bevel
      cc.fillStyle = '#F7DA68';
      cc.fillRect(x, 0, 4, size);
      // Raised rib crown
      cc.fillStyle = '#F0C73E';
      cc.fillRect(x + 4, 0, 12, size);
      // Right shadow flank
      cc.fillStyle = '#B58A14';
      cc.fillRect(x + 16, 0, 6, size);

      rc.fillStyle = '#686868'; // Semi-satin raised tactile bars (~0.41)
      rc.fillRect(x, 0, 16, size);

      bc.fillStyle = '#B0B0B0';
      bc.fillRect(x, 0, 3, size);
      bc.fillStyle = '#F4F4F4';
      bc.fillRect(x + 3, 0, 13, size);
      bc.fillStyle = '#707070';
      bc.fillRect(x + 16, 0, 4, size);
    }

    // Crisp horizontal tactile tile seams every 128px
    for (const sy of [0, 128]) {
      cc.fillStyle = 'rgba(84, 62, 10, 0.55)';
      cc.fillRect(0, sy, size, 5);
      rc.fillStyle = '#E0E0E0';
      rc.fillRect(0, sy, size, 5);
      bc.fillStyle = '#101010';
      bc.fillRect(0, sy, size, 6);
    }

    return {
      map: this.configureRepeatColorTexture(colorCanvas),
      roughnessMap: this.configureDataTexture(roughCanvas),
      bumpMap: this.configureDataTexture(bumpCanvas),
    };
  }

  public createTactileYellowTexture(): THREE.CanvasTexture {
    return this.createTactileYellowTextures().map;
  }

  public createTunnelCladdingTexture(): THREE.CanvasTexture {
    return this.createWallCladdingTextures().map;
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
    canvas.width = 1536;
    canvas.height = 304;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    let lastKey = '';
    let lastInfo: TrainLcdInfo | null = null;

    const shortDrmNames: Record<string, [string, string?]> = {
      'Veysel Karani - Akşemsettin': ['Veysel Karani', 'Akşemsettin'],
      'Kazım Karabekir': ['Kazım', 'Karabekir'],
      'Karadeniz Mahallesi': ['Karadeniz', 'Mahallesi'],
      'Tekstilkent - Giyimkent': ['Tekstilkent', 'Giyimkent'],
      'Göztepe Mahallesi': ['Göztepe', 'Mahallesi'],
    };

    const draw = (info: TrainLcdInfo) => {
      const w = canvas.width;
      const h = canvas.height;

      // Crisp modern Istanbul Metro M7 DRM light-silver LCD panel
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, '#F5F7FA');
      bgGrad.addColorStop(1, '#E9EEF5');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Top dark navy header bar (h = 68px)
      const headerH = 68;
      ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
      ctx.fillRect(0, 0, w, headerH);

      // Left M7 pink direction block (0..370px)
      const dirBlockW = 370;
      ctx.fillStyle = M7_COLORS.LINE_PINK;
      ctx.fillRect(0, 0, dirBlockW, headerH);
      this.drawM7Logo(ctx, 44, headerH / 2, 26);

      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const destUpper = info.destinationName.toLocaleUpperCase('tr-TR');
      ctx.font = '800 26px "Segoe UI", Arial, sans-serif';
      ctx.fillText(destUpper, 82, 26, dirBlockW - 96);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = '700 18px "Segoe UI", Arial, sans-serif';
      ctx.fillText('YÖNÜ  →', 82, 51, dirBlockW - 96);

      // Header center: Mode pill + bold active/approaching station name
      const pillX = dirBlockW + 22;
      const isNextMode = info.mode === 'next';
      const statusText = isNextMode
        ? info.isTerminal
          ? 'GELECEK · SON İSTASYON'
          : 'GELECEK İSTASYON'
        : info.isTerminal
          ? 'SON İSTASYON'
          : 'İSTASYON';
      ctx.fillStyle = isNextMode ? '#F59E0B' : '#16A34A';
      this.drawRoundedRectPath(ctx, pillX, 16, 224, 36, 8);
      ctx.fill();
      ctx.fillStyle = '#0D1424';
      ctx.font = '800 17px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(statusText, pillX + 112, 35, 212);

      // Station title in header
      const focusIdx =
        isNextMode && info.nextStationIndex !== null
          ? info.nextStationIndex
          : info.currentStationIndex;
      const focusStation = M7_STATIONS[focusIdx] ?? M7_STATIONS[info.currentStationIndex];
      const headerTransfers = focusStation?.transfers ?? [];
      const badgeReserve = headerTransfers.length > 0 ? headerTransfers.length * 46 + 26 : 16;

      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.font = '800 32px "Segoe UI", Arial, sans-serif';
      ctx.fillText(
        info.stationName,
        pillX + 242,
        headerH / 2 + 1,
        w - (pillX + 242) - badgeReserve,
      );

      // Header right transfer badges for current/approaching station
      if (headerTransfers.length > 0) {
        const bSize = 38;
        const bGap = 10;
        const startBx = w - 20 - (headerTransfers.length - 1) * (bSize + bGap) - bSize / 2;
        for (let b = 0; b < headerTransfers.length; b++) {
          this.drawTransferBadge(
            ctx,
            headerTransfers[b],
            startBx + b * (bSize + bGap),
            headerH / 2,
            bSize,
            false,
            true,
          );
        }
      }

      // Thin M7 pink accent rule below header
      ctx.fillStyle = M7_COLORS.LINE_PINK;
      ctx.fillRect(0, headerH, w, 4);

      // --- Full 17-Station Dynamic Route Map (left -> right along active direction) ---
      const ordered = [...M7_STATIONS];
      if (info.direction === 'YILDIZ') {
        ordered.reverse();
      }

      const [serviceMin, serviceMax] = getServiceBounds(info.serviceLine);
      const isInService = (idx: number) => idx >= serviceMin && idx <= serviceMax;
      const isPassed = (idx: number) => {
        if (!isInService(idx)) return false;
        if (info.direction === 'MAHMUTBEY') {
          return idx < info.currentStationIndex;
        }
        return idx > info.currentStationIndex;
      };

      const startX = 64;
      const endX = w - 64;
      const stepX = (endX - startX) / (ordered.length - 1);
      const lineY = 236;

      // 1. Route line segments
      ctx.lineWidth = 10;
      ctx.lineCap = 'butt';
      for (let i = 0; i < ordered.length - 1; i++) {
        const a = ordered[i];
        const b = ordered[i + 1];
        const x1 = startX + i * stepX;
        const x2 = startX + (i + 1) * stepX;

        const segInService = isInService(a.index) && isInService(b.index);
        const isActiveLeg =
          info.nextStationIndex !== null &&
          ((a.index === info.currentStationIndex && b.index === info.nextStationIndex) ||
            (b.index === info.currentStationIndex && a.index === info.nextStationIndex));
        const segPassed =
          segInService && !isActiveLeg && (isPassed(a.index) || isPassed(b.index));

        if (!segInService) {
          ctx.save();
          ctx.setLineDash([10, 8]);
          ctx.strokeStyle = '#C7B8C5';
          ctx.beginPath();
          ctx.moveTo(x1, lineY);
          ctx.lineTo(x2, lineY);
          ctx.stroke();
          ctx.restore();
        } else if (isActiveLeg) {
          ctx.strokeStyle = info.blinkOn ? '#16A34A' : '#E07AA3';
          ctx.beginPath();
          ctx.moveTo(x1, lineY);
          ctx.lineTo(x2, lineY);
          ctx.stroke();

          // Moving directional chevron midpoint between current & next station
          const mx = (x1 + x2) / 2;
          ctx.fillStyle = info.blinkOn ? '#FFFFFF' : '#FFF7D6';
          ctx.beginPath();
          ctx.moveTo(mx + 8, lineY);
          ctx.lineTo(mx - 5, lineY - 6);
          ctx.lineTo(mx - 5, lineY + 6);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.strokeStyle = segPassed ? '#B2B8C2' : M7_COLORS.LINE_PINK;
          ctx.beginPath();
          ctx.moveTo(x1, lineY);
          ctx.lineTo(x2, lineY);
          ctx.stroke();
        }
      }

      // 2. Station nodes, angled station names & transfer badges (NO "Mekik Aktarma" label)
      for (let i = 0; i < ordered.length; i++) {
        const st = ordered[i];
        const x = startX + i * stepX;
        const inServ = isInService(st.index);
        const passed = isPassed(st.index);
        const isCurrent = st.index === info.currentStationIndex;
        const isNext = info.nextStationIndex !== null && st.index === info.nextStationIndex;

        if (isNext && !isCurrent) {
          // 1 Hz blinking next-station beacon
          if (info.blinkOn) {
            ctx.fillStyle = 'rgba(245, 158, 11, 0.34)';
            ctx.beginPath();
            ctx.arc(x, lineY, 17, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(x, lineY, 12, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = info.blinkOn ? '#F59E0B' : '#16A34A';
          ctx.beginPath();
          ctx.arc(x, lineY, 8.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (isCurrent) {
          // Solid highlighted current station ring
          ctx.fillStyle = 'rgba(22, 163, 74, 0.24)';
          ctx.beginPath();
          ctx.arc(x, lineY, 16, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(x, lineY, 12, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#15803D';
          ctx.beginPath();
          ctx.arc(x, lineY, 8.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Standard station dot
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(x, lineY, 8.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.lineWidth = 3.5;
          ctx.strokeStyle = !inServ
            ? '#B9A6B5'
            : passed
              ? '#9BA3AE'
              : M7_COLORS.SIGNAGE_NAVY;
          ctx.stroke();
        }

        // Angled readable station names above the line
        ctx.save();
        ctx.translate(x - 2, lineY - 18);
        ctx.rotate((-38 * Math.PI) / 180);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        const isHighlighted = isCurrent || isNext;
        ctx.fillStyle = isNext && !isCurrent
          ? info.blinkOn
            ? '#B45309'
            : '#0F766E'
          : isCurrent
            ? '#146C43'
            : !inServ
              ? '#7C8596'
              : passed
                ? '#98A0AC'
                : M7_COLORS.SIGNAGE_NAVY;
        ctx.font = `${isHighlighted ? 800 : 700} ${isHighlighted ? 19 : 17}px "Segoe UI", Arial, sans-serif`;

        const multi = shortDrmNames[st.name];
        if (multi && multi[1]) {
          ctx.fillText(multi[0], 0, -9);
          ctx.fillText(multi[1], 0, 10);
        } else {
          ctx.fillText(st.name, 0, 0);
        }
        ctx.restore();

        // Compact transfer badges beneath transfer stations (M2, Metrobüs, M11, T5, T4, M3)
        if (st.transfers.length > 0) {
          const bSize = 24;
          const bGap = 4;
          const totalW = st.transfers.length * bSize + (st.transfers.length - 1) * bGap;
          const firstBx = x - totalW / 2 + bSize / 2;
          for (let t = 0; t < st.transfers.length; t++) {
            this.drawTransferBadge(
              ctx,
              st.transfers[t],
              firstBx + t * (bSize + bGap),
              lineY + 34,
              bSize,
              passed && !isCurrent && !isNext,
              false,
            );
          }
        }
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
        const blinkKey = info.nextStationIndex !== null ? (info.blinkOn ? '1' : '0') : '0';
        const key = `${info.direction}|${info.serviceLine}|${info.destinationName}|${info.mode}|${info.stationName}|${info.currentStationIndex}|${info.nextStationIndex ?? -1}|${info.isTerminal ? 'T' : 'F'}|${blinkKey}`;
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

  /**
   * Single shared lightweight CanvasTexture for overhead angled ceiling cove LCD info/ad screens
   * (matching refs/IMG_20261227_090137.jpg), cycling authentic Metro İstanbul public notices every ~8s.
   */
  public createTrainCoveInfoScreen(): TrainCoveInfoScreenHandle {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 288;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    let lastSlide = -1;
    const SLIDE_COUNT = 4;
    const SLIDE_DURATION_SEC = 8.0;

    const drawSlide = (slideIndex: number) => {
      const w = canvas.width;
      const h = canvas.height;

      if (slideIndex === 0) {
        // Slide 0: M7 Driverless Line Overview & Interchanges
        const bg = ctx.createLinearGradient(0, 0, w, h);
        bg.addColorStop(0, '#132044');
        bg.addColorStop(1, '#1E3468');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        ctx.fillStyle = M7_COLORS.LINE_PINK;
        ctx.fillRect(0, 0, w, 16);
        ctx.fillRect(0, h - 12, w, 12);

        this.drawM7Logo(ctx, 78, 96, 44);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '800 32px "Segoe UI", Arial, sans-serif';
        ctx.fillText('YILDIZ - MAHMUTBEY', 142, 80, 344);
        ctx.fillStyle = M7_COLORS.TRAIN_TURQUOISE;
        ctx.font = '700 21px "Segoe UI", Arial, sans-serif';
        ctx.fillText('SÜRÜCÜSÜZ METRO HATTI · 17 İSTASYON', 142, 114, 344);

        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        ctx.fillRect(36, 158, w - 72, 2);

        ctx.fillStyle = '#DCE6F7';
        ctx.textAlign = 'center';
        ctx.font = '700 18px "Segoe UI", Arial, sans-serif';
        ctx.fillText('RAYLI SİSTEM VE METROBÜS AKTARMALARI', w / 2, 184);

        const codes = ['M2', 'Metrobüs', 'M11', 'T5', 'T4', 'M3'];
        const bSize = 46;
        const bGap = 18;
        const startX = (w - (codes.length * bSize + (codes.length - 1) * bGap)) / 2 + bSize / 2;
        for (let i = 0; i < codes.length; i++) {
          this.drawTransferBadge(ctx, codes[i], startX + i * (bSize + bGap), 232, bSize, false, true);
        }
      } else if (slideIndex === 1) {
        // Slide 1: Priority Seating Public Notice
        ctx.fillStyle = '#F2F6FB';
        ctx.fillRect(0, 0, w, h);

        ctx.fillStyle = M7_COLORS.TRAIN_TURQUOISE;
        ctx.fillRect(0, 0, w, 66);
        this.drawM7Logo(ctx, 42, 33, 22);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '800 26px "Segoe UI", Arial, sans-serif';
        ctx.fillText('ÖNCELİKLİ KOLTUKLAR', 78, 34);

        // Stylized turquoise priority seat icon circles
        const labels = ['YAŞLI', 'HAMİLE', 'ENGELLİ', 'ÇOCUKLU'];
        for (let i = 0; i < labels.length; i++) {
          const cx = 82 + i * 116;
          ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
          ctx.beginPath();
          ctx.arc(cx, 134, 36, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.font = '800 14px "Segoe UI", Arial, sans-serif';
          ctx.fillText(labels[i], cx, 135);
        }

        ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
        ctx.textAlign = 'center';
        ctx.font = '700 22px "Segoe UI", Arial, sans-serif';
        ctx.fillText('Lütfen öncelikli koltukları ihtiyaç', w / 2, 206);
        ctx.fillText('sahiplerine bırakalım.', w / 2, 236);

        ctx.fillStyle = M7_COLORS.LINE_PINK;
        ctx.fillRect(0, h - 14, w, 14);
      } else if (slideIndex === 2) {
        // Slide 2: Boarding & Door Safety Notice
        ctx.fillStyle = '#151E34';
        ctx.fillRect(0, 0, w, h);

        ctx.fillStyle = M7_COLORS.WARNING_RED;
        ctx.fillRect(0, 0, w, 62);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 26px "Segoe UI", Arial, sans-serif';
        ctx.fillText('GÜVENLİ YOLCULUK KURALLARI', w / 2, 32);

        const tips = [
          '•  İnen yolculara öncelik veriniz.',
          '•  Kapı kapanma uyarısında araca binmeyiniz.',
          '•  Sırt çantalarınızı elinizde taşıyınız.',
        ];
        ctx.textAlign = 'left';
        ctx.fillStyle = '#EDF3FC';
        ctx.font = '700 22px "Segoe UI", Arial, sans-serif';
        tips.forEach((tip, i) => {
          ctx.fillText(tip, 36, 114 + i * 48, w - 72);
        });

        ctx.fillStyle = M7_COLORS.TACTILE_YELLOW;
        ctx.fillRect(36, 246, w - 72, 6);
      } else {
        // Slide 3: Metro İstanbul Passenger Info / ALO 153
        const bg = ctx.createLinearGradient(0, 0, w, h);
        bg.addColorStop(0, '#0D78A8');
        bg.addColorStop(1, '#1A2B5C');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawM7Logo(ctx, w / 2, 64, 34);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 30px "Segoe UI", Arial, sans-serif';
        ctx.fillText('METRO İSTANBUL', w / 2, 128);
        ctx.fillStyle = '#CBEAFF';
        ctx.font = '600 21px "Segoe UI", Arial, sans-serif';
        ctx.fillText('İstanbul’un Kalbinde Güvenli Yolculuk', w / 2, 166);

        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        this.drawRoundedRectPath(ctx, 76, 198, w - 152, 54, 12);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 23px "Segoe UI", Arial, sans-serif';
        ctx.fillText('ALO 153  ·  metro.istanbul', w / 2, 226);
      }

      texture.needsUpdate = true;
    };

    const redrawOnLogo = () => {
      if (lastSlide >= 0) drawSlide(lastSlide);
    };
    this.logoRedrawCallbacks.add(redrawOnLogo);

    drawSlide(0);
    lastSlide = 0;

    return {
      texture,
      update: (elapsedSec: number) => {
        const idx = Math.floor(Math.max(0, elapsedSec) / SLIDE_DURATION_SEC) % SLIDE_COUNT;
        if (idx === lastSlide) return;
        lastSlide = idx;
        drawSlide(idx);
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

      const fontSize = text.length >= 11 ? 62 : text.length >= 9 ? 70 : 76;
      ctx.fillStyle = '#FFB238';
      ctx.font = `700 ${fontSize}px Consolas, "Courier New", monospace`;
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

  public createExitDirectoryTexture(
    station: StationData,
    style: 'hanging' | 'wall' = 'hanging',
  ): { texture: THREE.CanvasTexture; dispose: () => void } {
    const canvas = document.createElement('canvas');
    canvas.width = style === 'hanging' ? 1024 : 768;
    canvas.height = style === 'hanging' ? 320 : 512;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;

      // Crisp off-white Istanbul Metro exit panel with M7 pink top & bottom borders
      ctx.fillStyle = '#F5F7FA';
      ctx.fillRect(0, 0, w, h);

      const bandH = style === 'hanging' ? 20 : 24;
      ctx.fillStyle = M7_COLORS.LINE_PINK;
      ctx.fillRect(0, 0, w, bandH);
      ctx.fillRect(0, h - bandH, w, bandH);

      const drawExitBadge = (bx: number, by: number, num: string, boxSize: number) => {
        ctx.save();
        this.drawRoundedRectPath(ctx, bx, by - boxSize / 2, boxSize, boxSize, 8);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = M7_COLORS.SIGNAGE_NAVY;
        ctx.stroke();

        ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
        ctx.font = `800 ${Math.round(boxSize * 0.62)}px "Segoe UI", Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(num, bx + boxSize / 2, by + 2);
        ctx.restore();
      };

      if (style === 'hanging') {
        // Horizontal 2-row hanging sign matching refs/Alibeyköy_Metro_İstasyonu_M7_2024.jpg
        const rowYs = [104, 218];
        const arrows = ['←', '→'];

        ctx.fillStyle = 'rgba(26, 43, 92, 0.14)';
        ctx.fillRect(28, h / 2 - 1, w - 56, 2);

        const hasTransfers = station.transfers.length > 0;
        const badgeReserve = hasTransfers ? station.transfers.length * 76 + 18 : 0;

        for (let r = 0; r < 2; r++) {
          const ry = rowYs[r];
          // Green exit tag + "Çıkış" + boxed number
          ctx.fillStyle = '#0F8A4B';
          this.drawRoundedRectPath(ctx, 28, ry - 30, 52, 60, 8);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '800 36px "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(arrows[r], 54, ry + 1);

          ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
          ctx.font = '800 34px "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText('Çıkış', 94, ry - 12);
          ctx.fillStyle = '#53627C';
          ctx.font = '600 21px "Segoe UI", Arial, sans-serif';
          ctx.fillText('Exit', 94, ry + 18);

          drawExitBadge(188, ry, String(r + 1), 54);

          const labelX = 260;
          const rowBadgeW =
            r === 1 && hasTransfers ? badgeReserve : r === 0 && station.index === 4 ? 76 : 0;
          const maxW = w - labelX - 28 - rowBadgeW;
          ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
          ctx.font = '700 34px "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(station.exits[r], labelX, ry + 1, maxW);
        }

        // Draw official transfer badges right beside the matching exit row
        if (hasTransfers) {
          const targetRowY = station.index === 4 ? rowYs[0] : rowYs[1];
          const bSize = 62;
          const bGap = 12;
          const startBx = w - 30 - (station.transfers.length - 1) * (bSize + bGap) - bSize / 2;
          for (let t = 0; t < station.transfers.length; t++) {
            this.drawTransferBadge(
              ctx,
              station.transfers[t],
              startBx + t * (bSize + bGap),
              targetRowY,
              bSize,
              false,
              false,
            );
          }
        }
      } else {
        // Wall-mounted exit directory board matching refs/M7_Alibeyköy_Metro_istasyonu.jpg
        ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
        ctx.font = '800 40px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('ÇIKIŞLAR / EXITS', 38, 72);

        ctx.fillStyle = 'rgba(26, 43, 92, 0.16)';
        ctx.fillRect(36, 108, w - 72, 3);

        const blocks = [
          { y: 168, num: '1', arrow: '→', text: station.exits[0] },
          { y: 332, num: '2', arrow: '↓', text: station.exits[1] },
        ];

        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
          ctx.font = '800 38px "Segoe UI", Arial, sans-serif';
          ctx.fillText(`Çıkış`, 40, b.y);
          ctx.fillStyle = '#53627C';
          ctx.font = '600 24px "Segoe UI", Arial, sans-serif';
          ctx.fillText('Exit', 40, b.y + 34);

          drawExitBadge(152, b.y + 8, b.num, 58);

          ctx.fillStyle = '#0F8A4B';
          ctx.font = '800 44px "Segoe UI", Arial, sans-serif';
          ctx.fillText(b.arrow, 228, b.y + 8);

          ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
          ctx.font = '700 32px "Segoe UI", Arial, sans-serif';
          const parts = b.text.split(' / ');
          if (parts.length > 1) {
            ctx.fillText(parts[0], 40, b.y + 80, w - 80);
            ctx.fillStyle = '#334466';
            ctx.font = '600 28px "Segoe UI", Arial, sans-serif';
            ctx.fillText(parts.slice(1).join(' · '), 40, b.y + 116, w - 80);
          } else {
            ctx.fillText(b.text, 40, b.y + 84, w - 80);
          }

          if (i === 0) {
            ctx.fillStyle = 'rgba(26, 43, 92, 0.14)';
            ctx.fillRect(36, 286, w - 72, 2);
          }
        }

        if (station.transfers.length > 0) {
          const bSize = 68;
          const bGap = 14;
          const startBx = w - 42 - (station.transfers.length - 1) * (bSize + bGap) - bSize / 2;
          const by = station.index === 4 ? 176 : 340;
          for (let t = 0; t < station.transfers.length; t++) {
            this.drawTransferBadge(
              ctx,
              station.transfers[t],
              startBx + t * (bSize + bGap),
              by,
              bSize,
              false,
              false,
            );
          }
        }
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

  public createViaductPortalTexture(station: StationData): {
    texture: THREE.CanvasTexture;
    dispose: () => void;
  } {
    const canvas = document.createElement('canvas');
    canvas.width = 1536;
    canvas.height = 384;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;

      // Off-white matte enamel architectural viaduct arch fascia (matches refs/orig.jpg)
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#EAEDE8');
      bg.addColorStop(1, '#DCE1DC');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Subtle curved arch shadow along top edge
      ctx.strokeStyle = 'rgba(40, 48, 56, 0.24)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(0, 88);
      ctx.quadraticCurveTo(w / 2, -20, w, 88);
      ctx.stroke();

      // Left M7 pink roundel
      this.drawM7Logo(ctx, 260, 168, 44);

      // Bold 3D metallic-gray Turkish station title matching refs/orig.jpg
      const titleText = `${station.name.toLocaleUpperCase('tr-TR')} İSTASYONU`;
      ctx.font = '800 72px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(20, 24, 30, 0.34)';
      ctx.fillText(titleText, 330, 174, 860);
      ctx.fillStyle = '#52585E';
      ctx.fillText(titleText, 326, 170, 860);

      // Right iconic Istanbul Metro blue-red M emblem
      const mx = w - 210;
      const my = 186;
      ctx.save();
      ctx.fillStyle = '#1B387C';
      ctx.beginPath();
      ctx.arc(mx, my, 54, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#C8232C';
      ctx.beginPath();
      ctx.moveTo(mx - 36, my + 24);
      ctx.lineTo(mx, my + 62);
      ctx.lineTo(mx + 36, my + 24);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '900 68px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('M', mx, my + 2);
      ctx.restore();

      // Year "2020" & "GİRİŞ 1"
      ctx.textAlign = 'center';
      ctx.fillStyle = '#585F66';
      ctx.font = '700 40px "Segoe UI", Arial, sans-serif';
      ctx.fillText('2020', w / 2, 248);

      ctx.font = '800 46px "Segoe UI", Arial, sans-serif';
      ctx.fillText('GİRİŞ', w / 2 - 36, 316);
      this.drawRoundedRectPath(ctx, w / 2 + 44, 286, 56, 56, 8);
      ctx.strokeStyle = '#585F66';
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillText('1', w / 2 + 72, 316);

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

  public createRedInfoPillarTexture(station: StationData): {
    texture: THREE.CanvasTexture;
    dispose: () => void;
  } {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 1024;
    const ctx = canvas.getContext('2d')!;
    const texture = this.configureTexture(canvas);

    ctx.fillStyle = '#CE262D';
    ctx.fillRect(0, 0, 256, 1024);

    // Subtle vertical metallic bevel
    const grad = ctx.createLinearGradient(0, 0, 256, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0.12)');
    grad.addColorStop(0.5, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.16)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 1024);

    // Top SOS / Emergency Help header box
    ctx.fillStyle = '#FFFFFF';
    this.drawRoundedRectPath(ctx, 26, 72, 204, 150, 12);
    ctx.fill();
    ctx.fillStyle = '#C8232C';
    ctx.font = '900 54px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SOS', 128, 124);
    ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
    ctx.font = '700 22px "Segoe UI", Arial, sans-serif';
    ctx.fillText('ACİL YARDIM', 128, 184);

    // Intercom speaker grille & call button panel
    ctx.fillStyle = '#1D222B';
    this.drawRoundedRectPath(ctx, 42, 310, 172, 240, 10);
    ctx.fill();
    ctx.fillStyle = '#6A727F';
    for (let gy = 344; gy <= 416; gy += 14) {
      ctx.fillRect(66, gy, 124, 5);
    }
    ctx.fillStyle = '#E53935';
    ctx.beginPath();
    ctx.arc(128, 488, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Lower white info plate
    ctx.fillStyle = '#F5F7FA';
    this.drawRoundedRectPath(ctx, 26, 610, 204, 210, 10);
    ctx.fill();
    ctx.fillStyle = M7_COLORS.SIGNAGE_NAVY;
    ctx.font = '800 24px "Segoe UI", Arial, sans-serif';
    ctx.fillText('METRO İSTANBUL', 128, 652);
    ctx.fillStyle = '#39465E';
    ctx.font = '700 22px "Segoe UI", Arial, sans-serif';
    ctx.fillText(station.name.toLocaleUpperCase('tr-TR'), 128, 696, 184);
    ctx.fillStyle = '#55637A';
    ctx.font = '600 18px "Segoe UI", Arial, sans-serif';
    ctx.fillText('ALO 153', 128, 760);

    texture.needsUpdate = true;
    return {
      texture,
      dispose: () => texture.dispose(),
    };
  }

  public createPerforatedMetalTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // Dark anodized perforated architectural metal band (matches refs/Kağıthane_Metro_İstasyonu_M7_2024.jpg)
    ctx.fillStyle = '#1E232B';
    ctx.fillRect(0, 0, size, size);

    // Subtle metallic sheen gradient
    const sheen = ctx.createLinearGradient(0, 0, 0, size);
    sheen.addColorStop(0, 'rgba(255,255,255,0.09)');
    sheen.addColorStop(0.5, 'rgba(0,0,0,0.05)');
    sheen.addColorStop(1, 'rgba(255,255,255,0.06)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, size, size);

    // Punch crisp staggered circular perforation grid using destination-out
    ctx.globalCompositeOperation = 'destination-out';
    const spacing = 16;
    const holeR = 3.8;
    for (let row = 0; row < size / spacing; row++) {
      const y = row * spacing + spacing / 2;
      const offsetX = row % 2 === 0 ? 0 : spacing / 2;
      for (let col = -1; col <= size / spacing; col++) {
        const x = col * spacing + offsetX + spacing / 2;
        ctx.beginPath();
        ctx.arc(x, y, holeR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';

    // Crisp horizontal top & bottom frame borders
    ctx.fillStyle = '#13171D';
    ctx.fillRect(0, 0, size, 8);
    ctx.fillRect(0, size - 8, size, 8);

    return this.configureRepeatColorTexture(canvas);
  }

  public createConcourseMosaicTexture(accentColor: string): THREE.CanvasTexture {
    const w = 1024;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    // Geometric modular concourse cladding matching refs/orig.jpg (yellow, orange, white, gray, charcoal)
    const palette = ['#F0F2F5', '#D2D7DE', '#9BA3AE', '#454C56', '#F2C929', accentColor];
    const cols = 8;
    const rows = 4;
    const cellW = w / cols;
    const cellH = h / rows;

    const layout: number[][] = [
      [1, 2, 0, 3, 2, 1, 5, 2],
      [4, 4, 1, 0, 3, 0, 5, 3],
      [4, 0, 4, 2, 1, 2, 3, 0],
      [0, 1, 4, 0, 2, 1, 0, 2],
    ];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const color = palette[layout[r][c]];
        ctx.fillStyle = color;
        ctx.fillRect(c * cellW, r * cellH, cellW, cellH);

        // Subtle satin panel highlight
        const grad = ctx.createLinearGradient(0, r * cellH, 0, (r + 1) * cellH);
        grad.addColorStop(0, 'rgba(255,255,255,0.10)');
        grad.addColorStop(1, 'rgba(0,0,0,0.08)');
        ctx.fillStyle = grad;
        ctx.fillRect(c * cellW, r * cellH, cellW, cellH);
      }
    }

    // Architectural reveal seams
    ctx.strokeStyle = '#252B33';
    ctx.lineWidth = 4;
    for (let c = 0; c <= cols; c++) {
      ctx.beginPath();
      ctx.moveTo(c * cellW, 0);
      ctx.lineTo(c * cellW, h);
      ctx.stroke();
    }
    for (let r = 0; r <= rows; r++) {
      ctx.beginPath();
      ctx.moveTo(0, r * cellH);
      ctx.lineTo(w, r * cellH);
      ctx.stroke();
    }

    return this.configureTexture(canvas);
  }

  public createViaductSkyTexture(): THREE.CanvasTexture {
    const w = 1024;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    // Crisp Istanbul daylight sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0.0, '#3C82C8');
    sky.addColorStop(0.32, '#6BAEE5');
    sky.addColorStop(0.54, '#B9DBF5');
    sky.addColorStop(0.66, '#DFEEF9');
    sky.addColorStop(1.0, '#C7D3DF');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Warm sun glow in upper-east quadrant
    const sunGlow = ctx.createRadialGradient(w * 0.74, h * 0.24, 6, w * 0.74, h * 0.24, 150);
    sunGlow.addColorStop(0, 'rgba(255, 252, 236, 0.95)');
    sunGlow.addColorStop(0.35, 'rgba(255, 246, 214, 0.42)');
    sunGlow.addColorStop(1, 'rgba(255, 246, 214, 0)');
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, w, h);

    // Soft layered cumulus cloud puffs
    const drawCloud = (cx: number, cy: number, scale: number, alpha: number) => {
      const puffs: Array<[number, number, number]> = [
        [-42, 8, 28],
        [-16, -6, 36],
        [18, -2, 34],
        [46, 10, 26],
        [4, 12, 30],
      ];
      for (const [dx, dy, r] of puffs) {
        const px = cx + dx * scale;
        const py = cy + dy * scale;
        const rad = r * scale;
        const g = ctx.createRadialGradient(px, py - rad * 0.2, rad * 0.15, px, py, rad);
        g.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
        g.addColorStop(0.7, `rgba(244, 249, 255, ${alpha * 0.65})`);
        g.addColorStop(1, 'rgba(244, 249, 255, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    drawCloud(160, 148, 1.35, 0.72);
    drawCloud(410, 128, 1.65, 0.68);
    drawCloud(670, 162, 1.25, 0.6);
    drawCloud(890, 142, 1.5, 0.72);
    drawCloud(280, 205, 1.1, 0.48);
    drawCloud(560, 210, 1.3, 0.5);
    drawCloud(810, 202, 1.15, 0.45);

    const tex = this.configureTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  public createApartmentFacadeTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // Neutral light warm stucco base (tinted per-instance via InstancedMesh instanceColor)
    ctx.fillStyle = '#E6E2DC';
    ctx.fillRect(0, 0, size, size);

    // Subtle horizontal floor slab bands
    for (let y = 0; y < size; y += 32) {
      ctx.fillStyle = 'rgba(70, 74, 82, 0.16)';
      ctx.fillRect(0, y, size, 3);
    }

    // Crisp Istanbul apartment windows & recessed balcony openings
    for (let row = 0; row < 8; row++) {
      const wy = row * 32 + 7;
      for (let col = 0; col < 6; col++) {
        const wx = col * 42 + 8;
        ctx.fillStyle = '#4C647D';
        ctx.fillRect(wx, wy, 26, 18);
        // Sky reflection tint on upper glass pane
        ctx.fillStyle = 'rgba(180, 214, 240, 0.45)';
        ctx.fillRect(wx + 2, wy + 2, 22, 7);
        // White PVC frame divider
        ctx.strokeStyle = '#F2F4F7';
        ctx.lineWidth = 2;
        ctx.strokeRect(wx, wy, 26, 18);
      }
    }

    return this.configureRepeatColorTexture(canvas);
  }

  public createSunlightStreakTexture(): THREE.CanvasTexture {
    const w = 512;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);

    // Diagonal sunlit beams separated by crisp viaduct structural shadow bands (matches refs/M7_Alibeyköy_Metro_istasyonu.jpg)
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-0.34);
    ctx.translate(-w, -h);

    for (let y = 0; y < h * 2.2; y += 112) {
      const grad = ctx.createLinearGradient(0, y, 0, y + 66);
      grad.addColorStop(0.0, 'rgba(255, 248, 224, 0)');
      grad.addColorStop(0.14, 'rgba(255, 249, 228, 0.56)');
      grad.addColorStop(0.86, 'rgba(255, 249, 228, 0.52)');
      grad.addColorStop(1.0, 'rgba(255, 248, 224, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, y, w * 2.2, 66);
    }
    ctx.restore();

    const tex = this.configureRepeatColorTexture(canvas);
    return tex;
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
