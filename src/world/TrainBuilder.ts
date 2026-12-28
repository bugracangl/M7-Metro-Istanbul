import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PlayerController, WalkableSurface, WallCollider } from '../core/PlayerController';
import {
  M7_COLORS,
  MECIDIYEKOY_STATION_INDEX,
  type StationData,
} from '../data/stations';
import {
  getDestinationDisplayName,
  type MetroDirection,
  type ServiceLine,
  type TrainDestination,
} from '../state/MetroState';
import {
  CAR_BODY_LENGTH,
  CAR_CENTERS_Z,
  DOOR_CENTERS_Z,
  DOOR_OFFSETS_IN_CAR,
  GANGWAY_CENTERS_Z,
  TRAIN_BODY_END_Z,
  TRAIN_DOOR_HEIGHT,
  TRAIN_DOOR_WIDTH,
  TRAIN_FLOOR_Y,
  TRAIN_NOSE_Z,
  type TrainSide,
} from './MetroGeometry';
import type { SignageGenerator } from './SignageGenerator';

export interface TrainRouteInfo {
  direction: MetroDirection;
  serviceLine: ServiceLine;
  destination: TrainDestination;
  mode: 'next' | 'current';
  station: StationData;
  currentStationIndex: number;
  nextStationIndex: number | null;
  blinkOn: boolean;
  isTerminal?: boolean;
}

export interface BuiltTrain {
  root: THREE.Group;
  setTrainDoorsOpen(side: TrainSide | 'both', openRatio: number): void;
  attachCollision(): void;
  detachCollision(): void;
  isCollisionAttached(): boolean;
  setDirection(travelSign: 1 | -1, destination: TrainDestination): void;
  setRouteInfo(info: TrainRouteInfo): void;
  updateScreens(elapsedSec: number): void;
  setOutdoorFactor(outdoorFactor: number): void;
  setDoorWarning(level: number): void;
  setHeadlightIntensity(intensity: number): void;
  isPointInside(x: number, y: number, z: number): boolean;
  isPointInDoorThreshold(x: number, z: number, side: TrainSide): boolean;
  dispose(): void;
}

const WINDOW_BAYS_Z: ReadonlyArray<readonly [number, number]> = [
  [-10.2, -8.62],
  [-6.85, -3.48],
  [-1.68, 1.68],
  [3.48, 6.85],
  [8.62, 10.2],
];

const DOOR_SLIDE = 0.68;

// Signature Hyundai Rotem M7 exterior turquoise & interior seat cyan from refs
const ROTEM_EXTERIOR_CYAN = '#00A8E8';
const ROTEM_SEAT_BLUE = '#0092D6';
const ROTEM_SEAT_ACCENT = '#0074B2';

function boxPart(
  sx: number,
  sy: number,
  sz: number,
  x: number,
  y: number,
  z: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rotX) g.rotateX(rotX);
  if (rotY) g.rotateY(rotY);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  return g;
}

function cylPart(
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  x: number,
  y: number,
  z: number,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, segs);
  if (rotX) g.rotateX(rotX);
  if (rotY) g.rotateY(rotY);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  return g;
}

function normalizeForMerge(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = g.index ? g.toNonIndexed() : g;
  if (nonIndexed !== g) g.dispose();
  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }
  if (!nonIndexed.getAttribute('uv')) {
    const count = nonIndexed.getAttribute('position').count;
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return nonIndexed;
}

function mergeAndDispose(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map(normalizeForMerge);
  const merged = mergeGeometries(normalized, false);
  for (const p of normalized) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge train geometries.');
  }
  return merged;
}

/**
 * Generates a tapered cylinder/tube segment connecting arbitrary 3D points A -> B.
 * Used for slightly angled brushed stainless-steel stanchions matching refs/IMG_20261227_090137.jpg.
 */
function poleBetween(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  segs = 10,
): THREE.BufferGeometry {
  const a = new THREE.Vector3(ax, ay, az);
  const b = new THREE.Vector3(bx, by, bz);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const g = new THREE.CylinderGeometry(radius, radius, len, segs);
  const quat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    dir.normalize(),
  );
  g.applyQuaternion(quat);
  g.translate(mid.x, mid.y, mid.z);
  return g;
}

/**
 * Generates a curved 3D hose/cable using TubeGeometry along a quadratic Bezier path.
 */
function hosePart(
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  radius: number,
): THREE.BufferGeometry {
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(...p0),
    new THREE.Vector3(...p1),
    new THREE.Vector3(...p2),
  );
  return new THREE.TubeGeometry(curve, 12, radius, 8, false);
}

/**
 * Generates a custom sculpted aerodynamic loft between multiple XY cross-section rings
 * positioned along Z. Produces smooth curved Hyundai Rotem M7 nose shells & forehead domes.
 */
function buildLoftedSurface(
  rings: ReadonlyArray<ReadonlyArray<[number, number, number]>>,
  flipWinding = false,
): THREE.BufferGeometry {
  const ringCount = rings.length;
  const ptsPerRing = rings[0].length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < ringCount; r++) {
    const v = r / Math.max(1, ringCount - 1);
    for (let p = 0; p < ptsPerRing; p++) {
      const [x, y, z] = rings[r][p];
      positions.push(x, y, z);
      uvs.push(p / Math.max(1, ptsPerRing - 1), v);
    }
  }

  for (let r = 0; r < ringCount - 1; r++) {
    const row0 = r * ptsPerRing;
    const row1 = (r + 1) * ptsPerRing;
    for (let p = 0; p < ptsPerRing - 1; p++) {
      const a = row0 + p;
      const b = row0 + p + 1;
      const c = row1 + p;
      const d = row1 + p + 1;
      if (flipWinding) {
        indices.push(a, b, c, b, d, c);
      } else {
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

/**
 * Generates a curved arched metallic center ceiling vault along the full car length.
 * UV.x spans across the curved ceiling spine, UV.y repeats cleanly along the car length.
 */
function buildCurvedCeilingSpine(
  length: number,
  halfWidth: number,
  yEdge: number,
  yCrown: number,
  widthSegs = 10,
): THREE.BufferGeometry {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= widthSegs; i++) {
    const t = i / widthSegs; // 0..1 from -halfWidth to +halfWidth
    const x = -halfWidth + t * halfWidth * 2;
    const uNorm = t * 2 - 1; // -1..+1
    const y = yEdge + (yCrown - yEdge) * (1 - uNorm * uNorm);
    pts.push([x, y]);
  }

  const zHalf = length / 2;
  const ring0 = pts.map(([x, y]): [number, number, number] => [x, y, -zHalf]);
  const ring1 = pts.map(([x, y]): [number, number, number] => [x, y, zHalf]);
  const geo = buildLoftedSurface([ring0, ring1], true);

  // Tile V along the 21m car length so modular metallic ceiling panels repeat realistically
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    uv.setY(i, uv.getY(i) * (length / 2.6));
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates the signature Hyundai Rotem M7 two-tone interior floor PBR textures
 * directly matching `refs/IMG_20261227_090137.jpg`:
 * lighter satin-gray center walkway strip flanked by darker matte-gray under-seat side zones.
 */
function createTrainFloorTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  dispose: () => void;
} {
  const size = 512;
  const col = document.createElement('canvas');
  col.width = size;
  col.height = size;
  const cc = col.getContext('2d')!;

  const rgh = document.createElement('canvas');
  rgh.width = size;
  rgh.height = size;
  const rc = rgh.getContext('2d')!;

  const bmp = document.createElement('canvas');
  bmp.width = size;
  bmp.height = size;
  const bc = bmp.getContext('2d')!;

  // Side darker gray floor zones beneath cantilevered seats (0..31% and 69..100%)
  const leftEdge = Math.round(size * 0.305);
  const rightEdge = Math.round(size * 0.695);

  cc.fillStyle = '#7D828A';
  cc.fillRect(0, 0, size, size);
  rc.fillStyle = '#ADADAD'; // ~0.68 matte anti-slip side zones
  rc.fillRect(0, 0, size, size);
  bc.fillStyle = '#808080';
  bc.fillRect(0, 0, size, size);

  // Lighter satin-gray center aisle walkway strip (reflects overhead ceiling LED strips)
  const centerGrad = cc.createLinearGradient(leftEdge, 0, rightEdge, 0);
  centerGrad.addColorStop(0, '#B2B6BC');
  centerGrad.addColorStop(0.5, '#C0C4CA');
  centerGrad.addColorStop(1, '#B2B6BC');
  cc.fillStyle = centerGrad;
  cc.fillRect(leftEdge, 0, rightEdge - leftEdge, size);

  rc.fillStyle = '#8A8A8A'; // ~0.54 satin sheen down center aisle without harsh viaduct glare
  rc.fillRect(leftEdge, 0, rightEdge - leftEdge, size);

  // Subtle welded vinyl seam lines between light center strip and darker side zones
  cc.fillStyle = '#636870';
  cc.fillRect(leftEdge - 2, 0, 4, size);
  cc.fillRect(rightEdge - 2, 0, 4, size);
  bc.fillStyle = '#585858';
  bc.fillRect(leftEdge - 2, 0, 4, size);
  bc.fillRect(rightEdge - 2, 0, 4, size);

  // Fine anti-slip speckled transit flooring quartz granules
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6200; i++) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const v = rand();
    const s = v > 0.85 ? 2 : 1;
    cc.fillStyle = v > 0.55 ? 'rgba(255,255,255,0.14)' : 'rgba(28,32,38,0.14)';
    cc.fillRect(x, y, s, s);
    rc.fillStyle = v > 0.5 ? 'rgba(145,145,145,0.16)' : 'rgba(105,105,105,0.16)';
    rc.fillRect(x, y, s, s);
    bc.fillStyle = v > 0.5 ? 'rgba(175,175,175,0.22)' : 'rgba(95,95,95,0.22)';
    bc.fillRect(x, y, s, s);
  }

  const map = new THREE.CanvasTexture(col);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1, 7);
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(rgh);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(1, 7);

  const bumpMap = new THREE.CanvasTexture(bmp);
  bumpMap.wrapS = THREE.ClampToEdgeWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(1, 7);

  return {
    map,
    roughnessMap,
    bumpMap,
    dispose: () => {
      map.dispose();
      roughnessMap.dispose();
      bumpMap.dispose();
    },
  };
}

/**
 * Generates satin brushed-metallic modular center ceiling panel textures
 * directly matching `refs/IMG_20261227_090137.jpg` while avoiding specular bloom spikes.
 */
function createMetallicCeilingTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  dispose: () => void;
} {
  const size = 512;
  const col = document.createElement('canvas');
  col.width = size;
  col.height = size;
  const cc = col.getContext('2d')!;

  const rgh = document.createElement('canvas');
  rgh.width = size;
  rgh.height = size;
  const rc = rgh.getContext('2d')!;

  const bmp = document.createElement('canvas');
  bmp.width = size;
  bmp.height = size;
  const bc = bmp.getContext('2d')!;

  // Satin brushed aluminum ceiling panel base
  const panelGrad = cc.createLinearGradient(0, 0, size, 0);
  panelGrad.addColorStop(0, '#BCC4CE');
  panelGrad.addColorStop(0.25, '#D2D8E0');
  panelGrad.addColorStop(0.5, '#DCE1E8');
  panelGrad.addColorStop(0.75, '#D0D6DE');
  panelGrad.addColorStop(1, '#BCC4CE');
  cc.fillStyle = panelGrad;
  cc.fillRect(0, 0, size, size);

  // Satin brushed metallic finish (~0.36 roughness prevents harsh specular glare under viaduct sun)
  rc.fillStyle = '#5C5C5C';
  rc.fillRect(0, 0, size, size);
  bc.fillStyle = '#D0D0D0';
  bc.fillRect(0, 0, size, size);

  // Fine longitudinal brushed-stainless grain streaks
  let seed = 9183;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 900; i++) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const h = 30 + Math.floor(rand() * 140);
    const bright = rand() > 0.5;
    cc.fillStyle = bright ? 'rgba(255,255,255,0.05)' : 'rgba(50,60,72,0.05)';
    cc.fillRect(x, y, 2, h);
    rc.fillStyle = bright ? 'rgba(72,72,72,0.18)' : 'rgba(112,112,112,0.18)';
    rc.fillRect(x, y, 2, h);
  }

  // Modular transverse ceiling panel joints + dark recessed HVAC diffuser louvers along edges
  cc.fillStyle = '#3B424D';
  cc.fillRect(0, 0, size, 6);
  cc.fillRect(0, 254, size, 5);
  rc.fillStyle = '#C8C8C8';
  rc.fillRect(0, 0, size, 7);
  rc.fillRect(0, 253, size, 6);
  bc.fillStyle = '#242424';
  bc.fillRect(0, 0, size, 7);
  bc.fillRect(0, 253, size, 6);

  // Twin recessed linear HVAC ventilation slots flanking the polished center spine
  for (const sx of [34, size - 54]) {
    cc.fillStyle = '#252B33';
    cc.fillRect(sx, 14, 20, 232);
    cc.fillRect(sx, 268, 20, 232);
    rc.fillStyle = '#D4D4D4';
    rc.fillRect(sx, 14, 20, 232);
    rc.fillRect(sx, 268, 20, 232);
    bc.fillStyle = '#202020';
    bc.fillRect(sx, 14, 20, 232);
    bc.fillRect(sx, 268, 20, 232);
  }

  // Center round metallic speaker/sensor bezel + service fastener rivets
  cc.fillStyle = '#8B94A0';
  cc.beginPath();
  cc.arc(size / 2, 128, 16, 0, Math.PI * 2);
  cc.fill();
  cc.fillStyle = '#2E343E';
  cc.beginPath();
  cc.arc(size / 2, 128, 11, 0, Math.PI * 2);
  cc.fill();

  const map = new THREE.CanvasTexture(col);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(rgh);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;

  const bumpMap = new THREE.CanvasTexture(bmp);
  bumpMap.wrapS = THREE.ClampToEdgeWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;

  return {
    map,
    roughnessMap,
    bumpMap,
    dispose: () => {
      map.dispose();
      roughnessMap.dispose();
      bumpMap.dispose();
    },
  };
}

/**
 * Generates the authentic silver İBB (İstanbul Büyükşehir Belediyesi) emblem
 * mounted centered on the glossy black Hyundai Rotem front mask (`refs/M7_Kağıthane_Station.jpeg`).
 */
function createIbbEmblemTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createLinearGradient(0, 24, 0, 232);
  grad.addColorStop(0, '#FFFFFF');
  grad.addColorStop(0.45, '#D4DCE6');
  grad.addColorStop(0.75, '#9AA4B2');
  grad.addColorStop(1, '#E6ECF2');

  ctx.fillStyle = grad;
  ctx.strokeStyle = grad;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Iconic 7-hill base wave silhouette
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(46, 178);
  ctx.quadraticCurveTo(128, 224, 210, 178);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(58, 162);
  ctx.quadraticCurveTo(128, 202, 198, 162);
  ctx.stroke();

  // Central stylized tower/minaret silhouette + flanking symmetric dome arches
  ctx.fillRect(118, 56, 20, 114);
  ctx.beginPath();
  ctx.moveTo(128, 26);
  ctx.lineTo(140, 58);
  ctx.lineTo(116, 58);
  ctx.closePath();
  ctx.fill();

  // Left & right symmetric minaret spires & arched shoulders
  for (const s of [-1, 1]) {
    ctx.fillRect(128 + s * 36 - 6, 76, 12, 86);
    ctx.beginPath();
    ctx.moveTo(128 + s * 36, 54);
    ctx.lineTo(128 + s * 43, 78);
    ctx.lineTo(128 + s * 29, 78);
    ctx.closePath();
    ctx.fill();

    ctx.fillRect(128 + s * 62 - 5, 102, 10, 56);
    ctx.beginPath();
    ctx.moveTo(128 + s * 62, 84);
    ctx.lineTo(128 + s * 68, 104);
    ctx.lineTo(128 + s * 56, 104);
    ctx.closePath();
    ctx.fill();
  }

  // Stylized dome arcs bridging spires
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(128, 142, 46, Math.PI * 1.08, Math.PI * 1.92);
  ctx.stroke();

  // Subtle horizontal bridge bars & emblem dots
  ctx.fillRect(88, 162, 80, 10);
  for (const dx of [-24, 0, 24]) {
    ctx.beginPath();
    ctx.arc(128 + dx, 196, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates the lower mechanical coupler yellow high-voltage warning decal strip
 * seen directly beneath the Scharfenberg coupler in `refs/M7_Kağıthane_Station.jpeg`.
 */
function createCouplerWarningTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#9EA5AE';
  ctx.fillRect(0, 0, w, h);

  // Left & right high-visibility yellow hazard plates with warning triangles
  for (const bx of [10, w - 74]) {
    ctx.fillStyle = '#F2C12E';
    ctx.fillRect(bx, 8, 64, 48);
    ctx.strokeStyle = '#14171D';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(bx + 32, 15);
    ctx.lineTo(bx + 52, 49);
    ctx.lineTo(bx + 12, 49);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = '#14171D';
    ctx.font = '900 22px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', bx + 32, 39);
  }

  // Center blue technical coupler badge
  ctx.fillStyle = '#1D74C4';
  ctx.fillRect(98, 14, 60, 36);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 18px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('M7', 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates the pink square trainset ID decal (`15`) in the upper corner of the
 * front panoramic windshield (`refs/M7_Kağıthane_Station.jpeg`).
 */
function createTrainsetNumberTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = M7_COLORS.LINE_PINK;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 6;
  ctx.strokeRect(5, 5, size - 10, size - 10);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 72px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('15', size / 2, size / 2 + 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Dynamic illuminated overhead car-end LED dot-matrix status display mounted above
 * every open gangway arch (`refs/IMG_20261227_090137.jpg`).
 */
function createCarEndLedDisplay(): {
  texture: THREE.CanvasTexture;
  update: (modeLabel: string, stationName: string, destination: string) => void;
  dispose: () => void;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  let lastKey = '';
  const update = (modeLabel: string, stationName: string, destination: string) => {
    const key = `${modeLabel}|${stationName}|${destination}`;
    if (key === lastKey) return;
    lastKey = key;

    ctx.fillStyle = '#06080B';
    ctx.fillRect(0, 0, 512, 96);

    ctx.strokeStyle = '#1E242E';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 508, 92);

    // Top row: glowing emerald-green dot-matrix label (matching refs/IMG_20261227_090137.jpg)
    ctx.fillStyle = '#38F27D';
    ctx.font = '700 22px Consolas, "Courier New", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const topLine = `M7 ${destination.toLocaleUpperCase('tr-TR')}  ·  ${modeLabel.toLocaleUpperCase('tr-TR')}`;
    ctx.fillText(topLine, 256, 28, 480);

    // Bottom row: bright amber-orange station name
    ctx.fillStyle = '#FFB636';
    ctx.font = '700 32px Consolas, "Courier New", monospace';
    ctx.fillText(stationName.toLocaleUpperCase('tr-TR'), 256, 66, 480);

    // Subtle LED pixel matrix scanlines
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    for (let y = 0; y < 96; y += 4) {
      ctx.fillRect(0, y, 512, 1.5);
    }

    texture.needsUpdate = true;
  };

  update('Gelecek İstasyon', 'Kazım Karabekir', 'Mahmutbey');

  return {
    texture,
    update,
    dispose: () => texture.dispose(),
  };
}

export class TrainBuilder {
  constructor(
    private readonly signage: SignageGenerator,
    private readonly player: PlayerController,
  ) {}

  public build(): BuiltTrain {
    const root = new THREE.Group();
    root.name = 'm7-train-4car';

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    const textureDisposers: Array<() => void> = [];

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    };

    // =========================================================================
    // SHARED PBR MATERIAL KIT (Hyundai Rotem M7 Exterior & Interior)
    // =========================================================================
    const bodyWhiteMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#EEF2F6',
        roughness: 0.30,
        metalness: 0.05,
        clearcoat: 0.55,
        clearcoatRoughness: 0.18,
        envMapIntensity: 0.85,
      }),
    );

    const stripeMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: ROTEM_EXTERIOR_CYAN,
        roughness: 0.28,
        metalness: 0.05,
        clearcoat: 0.55,
        clearcoatRoughness: 0.18,
        envMapIntensity: 0.90,
      }),
    );

    const blackMaskMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#0C0F14',
        roughness: 0.20,
        metalness: 0.12,
        clearcoat: 0.78,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.05,
      }),
    );

    const windowGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#18242E',
        transparent: true,
        opacity: 0.26,
        roughness: 0.06,
        metalness: 0.05,
        clearcoat: 0.85,
        clearcoatRoughness: 0.06,
        envMapIntensity: 0.95,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );

    // Crystal-clear driverless panoramic windshield so tunnel curves read vividly from Car 1
    const windshieldMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#101C26',
        transparent: true,
        opacity: 0.16,
        roughness: 0.05,
        metalness: 0.04,
        clearcoat: 0.85,
        clearcoatRoughness: 0.05,
        envMapIntensity: 0.95,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );

    // Two-tone M7 floor PBR texture (lighter center aisle + darker under-seat sides)
    const floorTex = createTrainFloorTextures();
    textureDisposers.push(floorTex.dispose);
    const floorMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: floorTex.map,
        roughnessMap: floorTex.roughnessMap,
        bumpMap: floorTex.bumpMap,
        bumpScale: 0.008,
        color: '#FFFFFF',
        roughness: 1.0,
        metalness: 0.04,
        envMapIntensity: 0.65,
      }),
    );

    // Satin brushed-metallic curved center ceiling spine (calibrated to prevent viaduct specular bloom spikes)
    const ceilingTex = createMetallicCeilingTextures();
    textureDisposers.push(ceilingTex.dispose);
    const metallicCeilingMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        map: ceilingTex.map,
        roughnessMap: ceilingTex.roughnessMap,
        bumpMap: ceilingTex.bumpMap,
        bumpScale: 0.006,
        color: '#DCE2EA',
        roughness: 1.0,
        metalness: 0.68,
        clearcoat: 0.22,
        clearcoatRoughness: 0.28,
        envMapIntensity: 0.85,
      }),
    );

    const interiorWallMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#E6EAEF',
        roughness: 0.56,
        metalness: 0.04,
        envMapIntensity: 0.58,
      }),
    );

    const windowTrimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1A1E26',
        roughness: 0.65,
        metalness: 0.18,
      }),
    );

    const seatMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: ROTEM_SEAT_BLUE,
        roughness: 0.42,
        metalness: 0.04,
        clearcoat: 0.22,
        clearcoatRoughness: 0.34,
        envMapIntensity: 0.72,
      }),
    );

    const seatDividerMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#464D58',
        roughness: 0.52,
        metalness: 0.12,
      }),
    );

    const seatBackTrimMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: ROTEM_SEAT_ACCENT,
        roughness: 0.46,
        metalness: 0.06,
      }),
    );

    const underframeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#20242B',
        roughness: 0.72,
        metalness: 0.32,
      }),
    );

    const bogieMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#191D23',
        roughness: 0.52,
        metalness: 0.66,
      }),
    );

    const couplerSteelMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#6C7582',
        roughness: 0.42,
        metalness: 0.78,
        envMapIntensity: 0.95,
      }),
    );

    const stainlessMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#D4DBE4',
        roughness: 0.24,
        metalness: 0.88,
        envMapIntensity: 1.0,
      }),
    );

    const strapMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#343A44',
        roughness: 0.78,
        metalness: 0.08,
      }),
    );

    const ledStripMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#FFFFFF',
        emissive: '#F5FAFF',
        emissiveIntensity: 1.24,
        roughness: 0.22,
      }),
    );

    const doorIndicatorMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2B1B05',
        emissive: '#FFB020',
        emissiveIntensity: 0.05,
        roughness: 0.3,
      }),
    );

    const gangwayMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#262B32',
        roughness: 0.86,
        metalness: 0.08,
      }),
    );

    const consoleMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2B3038',
        roughness: 0.55,
        metalness: 0.28,
      }),
    );

    const handrailGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#C2DCEC',
        transparent: true,
        opacity: 0.28,
        roughness: 0.06,
        metalness: 0.04,
        clearcoat: 0.75,
        envMapIntensity: 0.9,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );

    // 1. Shared Dynamic Above-Door Station Route Map (DRM) LCD (1 shared CanvasTexture for all 32 doors!)
    const trainLcd = this.signage.createTrainLcdScreen();
    textureDisposers.push(trainLcd.dispose);
    const lcdMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: trainLcd.texture,
        emissiveMap: trainLcd.texture,
        emissive: '#FFFFFF',
        emissiveIntensity: 0.72,
        roughness: 0.24,
        metalness: 0.04,
      }),
    );

    // 2. Shared Overhead Angled Cove Info/Ad LCD Screen (1 shared CanvasTexture cycling every 8s!)
    const coveInfo = this.signage.createTrainCoveInfoScreen();
    textureDisposers.push(coveInfo.dispose);
    const coveScreenMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: coveInfo.texture,
        emissiveMap: coveInfo.texture,
        emissive: '#FFFFFF',
        emissiveIntensity: 0.68,
        roughness: 0.26,
        metalness: 0.04,
      }),
    );

    const carEndLed = createCarEndLedDisplay();
    textureDisposers.push(carEndLed.dispose);
    const carEndLedMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: carEndLed.texture,
        toneMapped: false,
      }),
    );

    const destDisplay = this.signage.createTrainDestinationDisplay();
    textureDisposers.push(destDisplay.dispose);
    const destDisplayMat = trackMat(
      new THREE.MeshBasicMaterial({
        map: destDisplay.texture,
        toneMapped: false,
      }),
    );

    const ibbTex = createIbbEmblemTexture();
    textureDisposers.push(() => ibbTex.dispose());
    const ibbEmblemMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: ibbTex,
        transparent: true,
        alphaTest: 0.08,
        roughness: 0.22,
        metalness: 0.88,
        envMapIntensity: 1.1,
      }),
    );

    const couplerWarnTex = createCouplerWarningTexture();
    textureDisposers.push(() => couplerWarnTex.dispose());
    const couplerWarnMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: couplerWarnTex,
        roughness: 0.42,
        metalness: 0.18,
      }),
    );

    const trainsetNumTex = createTrainsetNumberTexture();
    textureDisposers.push(() => trainsetNumTex.dispose());
    const trainsetNumMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: trainsetNumTex,
        roughness: 0.3,
        metalness: 0.05,
        side: THREE.FrontSide,
      }),
    );

    const glowTexture = this.signage.createGlowTexture();
    textureDisposers.push(() => glowTexture.dispose());

    const dummy = new THREE.Object3D();

    const addCarInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
    ): THREE.InstancedMesh => {
      const inst = new THREE.InstancedMesh(geo, mat, CAR_CENTERS_Z.length);
      for (let i = 0; i < CAR_CENTERS_Z.length; i++) {
        dummy.position.set(0, 0, CAR_CENTERS_Z[i]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      root.add(inst);
      return inst;
    };

    const addNoseInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
    ): THREE.InstancedMesh => {
      const inst = new THREE.InstancedMesh(geo, mat, 2);
      // Instance 0: Nose A (+Z end)
      dummy.position.set(0, 0, TRAIN_BODY_END_Z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(0, dummy.matrix);
      // Instance 1: Nose B (-Z end, rotated 180 deg)
      dummy.position.set(0, 0, -TRAIN_BODY_END_Z);
      dummy.rotation.set(0, Math.PI, 0);
      dummy.updateMatrix();
      inst.setMatrixAt(1, dummy.matrix);
      inst.instanceMatrix.needsUpdate = true;
      root.add(inst);
      return inst;
    };

    // =========================================================================
    // 1. CAR-LOCAL MERGED PARTS (instanced x4 across CAR_CENTERS_Z)
    // =========================================================================
    const solidZSegments: Array<[number, number]> = [];
    {
      let cur = -CAR_BODY_LENGTH / 2;
      for (const dOff of DOOR_OFFSETS_IN_CAR) {
        const dMin = dOff - TRAIN_DOOR_WIDTH / 2;
        if (dMin > cur + 0.01) solidZSegments.push([cur, dMin]);
        cur = dOff + TRAIN_DOOR_WIDTH / 2;
      }
      if (CAR_BODY_LENGTH / 2 > cur + 0.01) {
        solidZSegments.push([cur, CAR_BODY_LENGTH / 2]);
      }
    }

    const bodyWhiteParts: THREE.BufferGeometry[] = [];
    const blackBandParts: THREE.BufferGeometry[] = [];
    const stripeParts: THREE.BufferGeometry[] = [];
    const windowGlassParts: THREE.BufferGeometry[] = [];
    const interiorWallParts: THREE.BufferGeometry[] = [];
    const windowTrimParts: THREE.BufferGeometry[] = [];
    const seatParts: THREE.BufferGeometry[] = [];
    const seatDividerParts: THREE.BufferGeometry[] = [];
    const seatBackTrimParts: THREE.BufferGeometry[] = [];
    const stainlessParts: THREE.BufferGeometry[] = [];
    const strapParts: THREE.BufferGeometry[] = [];
    const windScreenGlassParts: THREE.BufferGeometry[] = [];
    const ledStripParts: THREE.BufferGeometry[] = [];
    const doorIndParts: THREE.BufferGeometry[] = [];
    const drmLcdParts: THREE.BufferGeometry[] = [];
    const coveScreenParts: THREE.BufferGeometry[] = [];

    // Aerodynamic roof crown + rounded roof shoulders + streamlined roof HVAC pods
    bodyWhiteParts.push(boxPart(2.68, 0.28, CAR_BODY_LENGTH, 0, 2.60, 0));
    bodyWhiteParts.push(
      cylPart(0.20, 0.20, CAR_BODY_LENGTH, 12, -1.27, 2.46, 0, Math.PI / 2),
    );
    bodyWhiteParts.push(
      cylPart(0.20, 0.20, CAR_BODY_LENGTH, 12, 1.27, 2.46, 0, Math.PI / 2),
    );
    // Low-profile rooftop HVAC units (2 per car)
    for (const hz of [-4.8, 4.8]) {
      bodyWhiteParts.push(boxPart(1.95, 0.26, 3.8, 0, 2.84, hz));
      blackBandParts.push(boxPart(1.98, 0.14, 0.45, 0, 2.82, hz - 1.92));
      blackBandParts.push(boxPart(1.98, 0.14, 0.45, 0, 2.82, hz + 1.92));
    }

    // Continuous glowing white recessed ceiling LED light strips flanking curved metallic spine (x = ±0.70, y = 2.325)
    ledStripParts.push(boxPart(0.10, 0.024, CAR_BODY_LENGTH - 0.16, -0.70, 2.325, 0));
    ledStripParts.push(boxPart(0.10, 0.024, CAR_BODY_LENGTH - 0.16, 0.70, 2.325, 0));

    // Angled overhead ceiling cove geometry: slopes from (x=±1.375, y=1.94) up to (x=±0.76, y=2.33)
    // Placed strictly over solidZSegments (window bays) so it NEVER slices through the vertical above-door DRM LCD headers!
    const coveDx = 1.375 - 0.76; // 0.615
    const coveDy = 2.33 - 1.94; // 0.39
    const coveLen = Math.hypot(coveDx, coveDy); // 0.7282
    const coveAngle = Math.atan2(coveDy, coveDx); // 0.5651 rad (~32.4 deg)
    const coveMidX = (1.375 + 0.76) / 2; // 1.0675
    const coveMidY = (1.94 + 2.33) / 2; // 2.135
    const coveNormMag = coveLen;
    const coveNxMag = coveDy / coveNormMag; // 0.5356 (inward along -sx)
    const coveNy = -coveDx / coveNormMag; // -0.8445 (downward into cabin)

    for (const sx of [-1, 1]) {
      // Crisp satin aluminum trim beads framing the LED strip channel
      stainlessParts.push(boxPart(0.024, 0.024, CAR_BODY_LENGTH - 0.12, sx * 0.642, 2.33, 0));
      stainlessParts.push(boxPart(0.024, 0.024, CAR_BODY_LENGTH - 0.12, sx * 0.758, 2.33, 0));

      // Angled white ceiling cove segments over window bays ONLY (cleanly clears door DRM headers)
      for (const [z1, z2] of solidZSegments) {
        const len = z2 - z1;
        const midZ = (z1 + z2) / 2;
        interiorWallParts.push(
          boxPart(coveLen, 0.032, len, sx * coveMidX, coveMidY, midZ, 0, 0, -sx * coveAngle),
        );
      }

      // Vertical end-cheek transition triangles closing cove-to-door-header step neatly
      const cheekShape = new THREE.Shape();
      cheekShape.moveTo(sx * 0.76, 2.33);
      cheekShape.lineTo(sx * 1.375, 2.33);
      cheekShape.lineTo(sx * 1.375, 1.94);
      cheekShape.closePath();

      const wallX = sx * 1.425;
      const extFaceX = sx * 1.472;
      const intWallX = sx * 1.375;

      // Exterior body wall segments + Hyundai Rotem white / turquoise / dark-skirt livery
      for (const [z1, z2] of solidZSegments) {
        const len = z2 - z1;
        const midZ = (z1 + z2) / 2;

        // Main structural side shell (white pearl)
        bodyWhiteParts.push(boxPart(0.09, 0.90, len, wallX, 0.50, midZ));
        bodyWhiteParts.push(boxPart(0.09, 0.54, len, wallX, 2.19, midZ));

        // Glossy dark lower skirt band (y = -0.35..0.08) + crisp white pinstripe (0.08..0.22)
        blackBandParts.push(boxPart(0.016, 0.44, len, extFaceX, -0.14, midZ));
        // Bold Hyundai Rotem turquoise/cyan side livery stripe (y = 0.22..0.78)
        stripeParts.push(boxPart(0.016, 0.56, len, extFaceX, 0.50, midZ));

        // Clean white interior lower wall trim (inner face at x = sx * 1.365)
        interiorWallParts.push(boxPart(0.02, 0.90, len, intWallX, 0.50, midZ));
      }

      // Window band piers (y = 0.95..1.92): glossy black exterior band + white interior trim
      for (const [z1, z2] of solidZSegments) {
        const bay = WINDOW_BAYS_Z.find(([bz1, bz2]) => bz1 >= z1 - 0.05 && bz2 <= z2 + 0.05);
        if (!bay) {
          bodyWhiteParts.push(boxPart(0.08, 0.97, z2 - z1, wallX, 1.435, (z1 + z2) / 2));
          blackBandParts.push(boxPart(0.016, 0.97, z2 - z1, extFaceX, 1.435, (z1 + z2) / 2));
          interiorWallParts.push(boxPart(0.02, 0.97, z2 - z1, intWallX, 1.435, (z1 + z2) / 2));
        } else {
          const leftPier = bay[0] - z1;
          if (leftPier > 0.02) {
            const lz = z1 + leftPier / 2;
            bodyWhiteParts.push(boxPart(0.08, 0.97, leftPier, wallX, 1.435, lz));
            blackBandParts.push(boxPart(0.016, 0.97, leftPier, extFaceX, 1.435, lz));
            interiorWallParts.push(boxPart(0.02, 0.97, leftPier, intWallX, 1.435, lz));
          }
          const rightPier = z2 - bay[1];
          if (rightPier > 0.02) {
            const rz = bay[1] + rightPier / 2;
            bodyWhiteParts.push(boxPart(0.08, 0.97, rightPier, wallX, 1.435, rz));
            blackBandParts.push(boxPart(0.016, 0.97, rightPier, extFaceX, 1.435, rz));
            interiorWallParts.push(boxPart(0.02, 0.97, rightPier, intWallX, 1.435, rz));
          }
        }
      }

      // Door headers, wide recessed Dynamic Route Map (DRM) LCDs, glass wind-screens & angled stanchions
      for (const dOff of DOOR_OFFSETS_IN_CAR) {
        bodyWhiteParts.push(boxPart(0.09, 0.48, TRAIN_DOOR_WIDTH, wallX, 2.22, dOff));
        // Clean vertical white interior door header bulkhead (y = 1.95..2.34) + top soffit sealing to LED strip
        interiorWallParts.push(boxPart(0.028, 0.39, TRAIN_DOOR_WIDTH + 0.04, sx * 1.368, 2.145, dOff));
        interiorWallParts.push(boxPart(0.62, 0.032, TRAIN_DOOR_WIDTH + 0.04, sx * 1.07, 2.33, dOff));

        // Side transition cheeks closing cove steps cleanly at both edges of each doorway header
        for (const edgeSign of [-1, 1]) {
          const cheekGeo = new THREE.ExtrudeGeometry(cheekShape, {
            depth: 0.022,
            bevelEnabled: false,
          });
          cheekGeo.translate(0, 0, dOff + edgeSign * (TRAIN_DOOR_WIDTH / 2) - 0.011);
          interiorWallParts.push(cheekGeo);
        }

        // Dark anodized door jamb frame
        windowTrimParts.push(boxPart(0.04, 1.95, 0.04, wallX, 1.025, dOff - TRAIN_DOOR_WIDTH / 2));
        windowTrimParts.push(boxPart(0.04, 1.95, 0.04, wallX, 1.025, dOff + TRAIN_DOOR_WIDTH / 2));
        // Brushed stainless doorway floor threshold plate (cleanly +0.012m above floor y=0.05)
        stainlessParts.push(boxPart(0.24, 0.012, TRAIN_DOOR_WIDTH, sx * 1.25, 0.056, dOff));

        // Door-closing amber warning indicators (interior neatly below DRM bezel at y=1.985 + exterior)
        doorIndParts.push(boxPart(0.026, 0.032, 0.42, sx * 1.34, 1.985, dOff));
        doorIndParts.push(boxPart(0.026, 0.04, 0.42, sx * 1.488, 2.04, dOff));

        // Wide Recessed Above-Door Dynamic Route Map (DRM) LCD (1.04m x 0.206m, 1536:304 aspect)
        // Positioned at y=2.126 so bezel [2.014..2.238] & LCD [2.023..2.229] sit cleanly below
        // the roof-shoulder ceiling overhang (y_min=2.260 at x=±1.27) and above the door indicator (y_max=2.001).
        // Bezel outer face at sx*1.332; LCD face at sx*1.320 (+0.012m clearance -> ZERO Z-fighting!)
        windowTrimParts.push(boxPart(0.024, 0.224, 1.10, sx * 1.344, 2.126, dOff));
        const drmPlane = new THREE.PlaneGeometry(1.04, 0.206);
        drmPlane.rotateY(sx > 0 ? -Math.PI / 2 : Math.PI / 2);
        drmPlane.translate(sx * 1.320, 2.126, dOff);
        drmLcdParts.push(drmPlane);

        // Doorway flanking angled stainless stanchion poles + flush trapezoidal clear glass wind-screens
        for (const pSide of [-1, 1]) {
          const pz = dOff + pSide * 0.78;
          // Angled brushed stainless grab pole from floor (sx*0.97, 0.05) up into ceiling trim (sx*0.77, 2.33)
          stainlessParts.push(
            poleBetween(sx * 0.97, 0.05, pz, sx * 0.77, 2.33, pz, 0.019, 10),
          );
          // Exact X of angled pole at bottom (y=0.82) & top (y=1.78) of wind-screen
          const poleXBot = 0.97 + ((0.82 - 0.05) / (2.33 - 0.05)) * (0.77 - 0.97); // 0.9025
          const poleXTop = 0.97 + ((1.78 - 0.05) / (2.33 - 0.05)) * (0.77 - 0.97); // 0.8182
          // Lower & upper horizontal stainless bars clamping wind-screen glass cleanly between pole and wall
          stainlessParts.push(
            poleBetween(sx * poleXBot, 0.82, pz, sx * 1.36, 0.82, pz, 0.015, 8),
          );
          stainlessParts.push(
            poleBetween(sx * poleXTop, 1.78, pz, sx * 1.36, 1.78, pz, 0.015, 8),
          );
          // Custom trapezoidal tempered glass wind-screen fitting 100% flush with angled pole & wall (ZERO air gap!)
          const wsShape = new THREE.Shape();
          wsShape.moveTo(sx * (poleXBot + 0.015), 0.835);
          wsShape.lineTo(sx * 1.352, 0.835);
          wsShape.lineTo(sx * 1.352, 1.765);
          wsShape.lineTo(sx * (poleXTop + 0.015), 1.765);
          wsShape.closePath();
          const wsGeo = new THREE.ExtrudeGeometry(wsShape, {
            depth: 0.014,
            bevelEnabled: false,
          });
          wsGeo.translate(0, 0, pz - 0.007);
          windScreenGlassParts.push(wsGeo);
        }
      }

      // Panoramic dark-framed windows, cantilevered bright turquoise benches & overhead angled cove info LCDs
      for (let bIdx = 0; bIdx < WINDOW_BAYS_Z.length; bIdx++) {
        const [bz1, bz2] = WINDOW_BAYS_Z[bIdx];
        const bayLen = bz2 - bz1;
        const bayMid = (bz1 + bz2) / 2;

        // Window glass + sleek dark rubber perimeter gasket trim
        windowGlassParts.push(
          boxPart(0.02, 0.93, Math.max(0.2, bayLen - 0.04), wallX, 1.435, bayMid),
        );
        windowTrimParts.push(boxPart(0.068, 0.035, bayLen + 0.04, wallX, 0.955, bayMid));
        windowTrimParts.push(boxPart(0.068, 0.035, bayLen + 0.04, wallX, 1.915, bayMid));
        windowTrimParts.push(boxPart(0.068, 0.96, 0.035, wallX, 1.435, bz1));
        windowTrimParts.push(boxPart(0.068, 0.96, 0.035, wallX, 1.435, bz2));

        // Cantilevered bright turquoise-blue longitudinal bench (strictly wall-clear at x <= 1.355!)
        const benchLen = Math.max(0.45, bayLen - 0.12);
        // Contoured ergonomic seat pan (x in [0.92, 1.35], y in [0.377, 0.452], open underneath!)
        seatParts.push(boxPart(0.43, 0.075, benchLen, sx * 1.135, 0.415, bayMid));
        // Rounded front thigh bolster lip
        seatParts.push(
          cylPart(0.038, 0.038, benchLen, 10, sx * 0.93, 0.415, bayMid, Math.PI / 2),
        );
        // Gently reclined sculpted backrest (max outer x = 1.352 < 1.365 wall -> ZERO wall clipping!)
        seatParts.push(
          boxPart(0.055, 0.45, benchLen, sx * 1.305, 0.675, bayMid, 0, 0, sx * 0.09),
        );
        // Curved ergonomic dark-gray upper backrest shoulder molding (matching refs/IMG_20261227_090137.jpg)
        seatDividerParts.push(
          cylPart(0.028, 0.028, benchLen, 8, sx * 1.326, 0.90, bayMid, Math.PI / 2),
        );
        // Sculpted end-cheek side shrouds placed cleanly OUTSIDE seat pan Z ends (ZERO coplanar Z-fighting!)
        for (const endSign of [-1, 1]) {
          seatBackTrimParts.push(
            boxPart(0.44, 0.48, 0.038, sx * 1.135, 0.60, bayMid + endSign * (benchLen / 2 + 0.02)),
          );
        }
        // Subtle recessed wall-mounted dark steel cantilever brackets (visible under open seat!)
        const bracketCount = Math.max(2, Math.round(benchLen / 0.9));
        for (let bi = 0; bi < bracketCount; bi++) {
          const bOff =
            -benchLen * 0.4 + (bracketCount > 1 ? (bi / (bracketCount - 1)) * benchLen * 0.8 : 0);
          windowTrimParts.push(
            boxPart(0.32, 0.055, 0.04, sx * 1.19, 0.34, bayMid + bOff),
          );
          windowTrimParts.push(
            boxPart(0.045, 0.24, 0.045, sx * 1.335, 0.24, bayMid + bOff),
          );
        }
        // Molded seat-position contour dividers (proud of pan & backrest by +0.016m -> ZERO Z-fighting!)
        const seatSlots = Math.max(2, Math.round(benchLen / 0.54));
        for (let si = 1; si < seatSlots; si++) {
          const dzDiv = bayMid - benchLen / 2 + (si / seatSlots) * benchLen;
          seatDividerParts.push(boxPart(0.41, 0.016, 0.018, sx * 1.135, 0.461, dzDiv));
          seatDividerParts.push(
            boxPart(0.018, 0.42, 0.018, sx * 1.268, 0.675, dzDiv, 0, 0, sx * 0.09),
          );
        }

        // Overhead Angled Cove Digital Info/Ad LCD Screens above main turquoise benches (bays 1 & 3)
        // Mounted cleanly flush onto the angled white ceiling cove with exact normal offset (+0.017m screen clearance!)
        if (bIdx === 1 || bIdx === 3) {
          const screenTiltZ = sx * (Math.PI / 2 - coveAngle);
          const nx = -sx * coveNxMag;
          const ny = coveNy;
          // Dark anodized recessed rectangular frame housing (back sits cleanly against cove inner face +0.016m)
          const bezelOffset = 0.036;
          windowTrimParts.push(
            boxPart(
              0.036,
              0.42,
              0.72,
              sx * coveMidX + nx * bezelOffset,
              coveMidY + ny * bezelOffset,
              bayMid,
              0,
              0,
              screenTiltZ,
            ),
          );
          // 16:9 digital info/ad LCD plane (+0.018m clear in front of bezel front face -> ZERO Z-fighting!)
          const screenOffset = 0.072;
          const coveLcd = new THREE.PlaneGeometry(0.66, 0.37);
          coveLcd.rotateY(sx > 0 ? -Math.PI / 2 : Math.PI / 2);
          coveLcd.rotateZ(screenTiltZ);
          coveLcd.translate(
            sx * coveMidX + nx * screenOffset,
            coveMidY + ny * screenOffset,
            bayMid,
          );
          coveScreenParts.push(coveLcd);
        }

        // Mid-bay angled stainless vertical stanchion pole on the 3 main long window bays
        // Anchored cleanly to floor right in front of seat thigh bolster (x=0.885 -> ZERO seat clipping!)
        if (bIdx >= 1 && bIdx <= 3) {
          stainlessParts.push(
            poleBetween(sx * 0.885, 0.05, bayMid, sx * 0.77, 2.33, bayMid, 0.018, 10),
          );
        }
      }

      // Continuous overhead horizontal brushed stainless handrail + ergonomic hanging strap loops
      stainlessParts.push(
        cylPart(0.018, 0.018, CAR_BODY_LENGTH - 0.3, 10, sx * 0.77, 1.94, 0, Math.PI / 2),
      );
      // Overhead handrail ceiling hanger brackets connecting cleanly up to ceiling trim (y = 2.33)
      for (let hz = -9.5; hz <= 9.5; hz += 2.5) {
        stainlessParts.push(poleBetween(sx * 0.77, 1.94, hz, sx * 0.76, 2.33, hz, 0.013, 6));
      }
      // Sculpted dark-gray hanging hand straps + ergonomic D-loop handles every 0.56m
      for (let hz = -9.4; hz <= 9.4; hz += 0.56) {
        strapParts.push(boxPart(0.028, 0.035, 0.032, sx * 0.77, 1.93, hz));
        strapParts.push(boxPart(0.008, 0.18, 0.026, sx * 0.77, 1.83, hz));
        strapParts.push(boxPart(0.016, 0.018, 0.095, sx * 0.77, 1.735, hz));
        strapParts.push(boxPart(0.016, 0.10, 0.016, sx * 0.77, 1.685, hz - 0.044));
        strapParts.push(boxPart(0.016, 0.10, 0.016, sx * 0.77, 1.685, hz + 0.044));
        strapParts.push(
          cylPart(0.013, 0.013, 0.104, 8, sx * 0.77, 1.635, hz, Math.PI / 2),
        );
      }
    }

    // Bogies (2 detailed steel frames + 8 flanged metro wheels + primary coil springs per car)
    const bogieParts: THREE.BufferGeometry[] = [];
    for (const bz of [-7.5, 7.5]) {
      bogieParts.push(boxPart(2.26, 0.34, 2.75, 0, -0.56, bz));
      for (const wx of [-0.7175, 0.7175]) {
        for (const wz of [-1.05, 1.05]) {
          bogieParts.push(
            cylPart(0.42, 0.42, 0.13, 14, wx, -0.47, bz + wz, 0, 0, Math.PI / 2),
          );
          bogieParts.push(boxPart(0.24, 0.24, 0.26, wx * 1.48, -0.47, bz + wz));
        }
      }
      bogieParts.push(cylPart(0.08, 0.08, 1.56, 8, 0, -0.47, bz - 1.05, 0, 0, Math.PI / 2));
      bogieParts.push(cylPart(0.08, 0.08, 1.56, 8, 0, -0.47, bz + 1.05, 0, 0, Math.PI / 2));
    }

    // Two-tone car floor slab (UV mapped cleanly on top +Y face across width X and length Z)
    const carFloorGeo = trackGeo(new THREE.BoxGeometry(2.74, 0.2, CAR_BODY_LENGTH));
    carFloorGeo.translate(0, -0.05, 0);

    // Satin brushed-metallic curved center ceiling spine running full car length (yEdge=2.33, yCrown=2.40)
    const ceilingSpineGeo = trackGeo(
      buildCurvedCeilingSpine(CAR_BODY_LENGTH - 0.08, 0.64, 2.33, 2.40, 10),
    );

    addCarInstanced(trackGeo(mergeAndDispose(bodyWhiteParts)), bodyWhiteMat);
    addCarInstanced(trackGeo(mergeAndDispose(blackBandParts)), blackMaskMat);
    addCarInstanced(trackGeo(mergeAndDispose(stripeParts)), stripeMat);
    addCarInstanced(trackGeo(mergeAndDispose(windowGlassParts)), windowGlassMat);
    addCarInstanced(trackGeo(mergeAndDispose(interiorWallParts)), interiorWallMat);
    addCarInstanced(trackGeo(mergeAndDispose(windowTrimParts)), windowTrimMat);
    addCarInstanced(carFloorGeo, floorMat);
    addCarInstanced(ceilingSpineGeo, metallicCeilingMat);
    addCarInstanced(
      trackGeo(new THREE.BoxGeometry(2.76, 0.56, 20.6)).translate(0, -0.43, 0),
      underframeMat,
    );
    addCarInstanced(trackGeo(mergeAndDispose(bogieParts)), bogieMat);
    addCarInstanced(trackGeo(mergeAndDispose(seatParts)), seatMat);
    addCarInstanced(trackGeo(mergeAndDispose(seatDividerParts)), seatDividerMat);
    addCarInstanced(trackGeo(mergeAndDispose(seatBackTrimParts)), seatBackTrimMat);
    addCarInstanced(trackGeo(mergeAndDispose(stainlessParts)), stainlessMat);
    addCarInstanced(trackGeo(mergeAndDispose(strapParts)), strapMat);
    addCarInstanced(trackGeo(mergeAndDispose(windScreenGlassParts)), handrailGlassMat);
    addCarInstanced(trackGeo(mergeAndDispose(ledStripParts)), ledStripMat);
    addCarInstanced(trackGeo(mergeAndDispose(doorIndParts)), doorIndicatorMat);
    addCarInstanced(trackGeo(mergeAndDispose(drmLcdParts)), lcdMat);
    addCarInstanced(trackGeo(mergeAndDispose(coveScreenParts)), coveScreenMat);

    // =========================================================================
    // 2. FLEXIBLE ACCORDION OPEN-GANGWAY BELLOWS & INTER-CAR BULKHEADS
    //    Instanced x3 strictly at GANGWAY_CENTERS_Z (never obstructing front/rear panoramic noses!)
    // =========================================================================
    const gangwayBellowsParts: THREE.BufferGeometry[] = [];
    const gangwayMetalParts: THREE.BufferGeometry[] = [];
    const gangwayWhiteParts: THREE.BufferGeometry[] = [];
    const gangwayIntWallParts: THREE.BufferGeometry[] = [];
    const gangwayTrimParts: THREE.BufferGeometry[] = [];
    const gangwayLedParts: THREE.BufferGeometry[] = [];

    // 7 pleated dark rubber accordion folds bridging the 1.0m inter-car gap
    for (let r = 0; r < 7; r++) {
      const rz = -0.45 + r * 0.15;
      const pleatOut = r % 2 === 0 ? 0.05 : 0;
      const sideW = 0.28 + pleatOut;
      gangwayBellowsParts.push(boxPart(sideW, 2.08, 0.09, -0.98 - pleatOut * 0.5, 1.09, rz));
      gangwayBellowsParts.push(boxPart(sideW, 2.08, 0.09, 0.98 + pleatOut * 0.5, 1.09, rz));
      gangwayBellowsParts.push(boxPart(2.26 + pleatOut * 2, 0.24, 0.09, 0, 2.22 + pleatOut * 0.3, rz));
    }

    // Inter-car end bulkheads framing both ends of each gangway (z = ±0.545 in gangway-local space)
    for (const faceSign of [-1, 1]) {
      const zBulk = faceSign * 0.545;
      gangwayWhiteParts.push(boxPart(0.64, 2.40, 0.09, -1.14, 1.25, zBulk));
      gangwayWhiteParts.push(boxPart(0.64, 2.40, 0.09, 1.14, 1.25, zBulk));
      gangwayWhiteParts.push(boxPart(1.66, 0.42, 0.09, 0, 2.24, zBulk));

      // Cabin-facing interior cladding + brushed stainless gangway portal frame
      const zFace = zBulk + faceSign * 0.055;
      gangwayIntWallParts.push(boxPart(0.56, 2.28, 0.02, -1.12, 1.19, zFace));
      gangwayIntWallParts.push(boxPart(0.56, 2.28, 0.02, 1.12, 1.19, zFace));
      gangwayMetalParts.push(boxPart(0.05, 2.02, 0.06, -0.82, 1.06, zFace));
      gangwayMetalParts.push(boxPart(0.05, 2.02, 0.06, 0.82, 1.06, zFace));
      gangwayMetalParts.push(boxPart(1.70, 0.05, 0.06, 0, 2.04, zFace));

      // Overhead car-end illuminated green/amber LED dot-matrix display facing into each adjacent car
      const zDisp = zFace + faceSign * 0.04;
      gangwayTrimParts.push(boxPart(0.86, 0.18, 0.045, 0, 2.18, zDisp));
      const ledPlane = new THREE.PlaneGeometry(0.78, 0.13);
      if (faceSign < 0) ledPlane.rotateY(Math.PI);
      ledPlane.translate(0, 2.18, zDisp + faceSign * 0.04); // +0.0175m clear of bezel -> ZERO Z-fighting
      gangwayLedParts.push(ledPlane);
    }

    // Smooth metallic articulating turntable bridge floor plate + side grab bars
    gangwayMetalParts.push(boxPart(1.68, 0.036, 1.04, 0, 0.035, 0));
    gangwayMetalParts.push(cylPart(0.56, 0.56, 0.012, 20, 0, 0.058, 0));
    for (const sx of [-1, 1]) {
      gangwayMetalParts.push(
        cylPart(0.016, 0.016, 0.85, 8, sx * 0.82, 1.25, 0, Math.PI / 2),
      );
    }

    const addGangwayInstanced = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const inst = new THREE.InstancedMesh(geo, mat, GANGWAY_CENTERS_Z.length);
      for (let i = 0; i < GANGWAY_CENTERS_Z.length; i++) {
        dummy.position.set(0, 0, GANGWAY_CENTERS_Z[i]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      root.add(inst);
      return inst;
    };

    addGangwayInstanced(trackGeo(mergeAndDispose(gangwayBellowsParts)), gangwayMat);
    addGangwayInstanced(trackGeo(mergeAndDispose(gangwayMetalParts)), stainlessMat);
    addGangwayInstanced(trackGeo(mergeAndDispose(gangwayWhiteParts)), bodyWhiteMat);
    addGangwayInstanced(trackGeo(mergeAndDispose(gangwayIntWallParts)), interiorWallMat);
    addGangwayInstanced(trackGeo(mergeAndDispose(gangwayTrimParts)), windowTrimMat);
    addGangwayInstanced(trackGeo(mergeAndDispose(gangwayLedParts)), carEndLedMat);

    // =========================================================================
    // 3. SCULPTED HYUNDAI ROTEM M7 AERODYNAMIC DRIVERLESS NOSES
    //    Directly matching `refs/M7_Kağıthane_Station.jpeg` (instanced x2 at ±43.5m)
    // =========================================================================
    const noseWhiteParts: THREE.BufferGeometry[] = [];
    const noseBlackParts: THREE.BufferGeometry[] = [];
    const noseCyanParts: THREE.BufferGeometry[] = [];
    const noseCouplerParts: THREE.BufferGeometry[] = [];
    const noseInteriorParts: THREE.BufferGeometry[] = [];
    const noseConsoleParts: THREE.BufferGeometry[] = [];
    const noseStainlessParts: THREE.BufferGeometry[] = [];

    // --- 3a. Sleek Curved White/Pearl Upper Forehead Shell (lofted aerodynamic dome!) ---
    const foreheadRings: Array<Array<[number, number, number]>> = [];
    const fhCols = 12;
    const fhRows: Array<{ y: number; zCenter: number; zCorner: number; halfW: number }> = [
      { y: 2.75, zCenter: 0.0, zCorner: 0.0, halfW: 1.38 },
      { y: 2.74, zCenter: 0.58, zCorner: 0.42, halfW: 1.36 },
      { y: 2.66, zCenter: 1.02, zCorner: 0.82, halfW: 1.33 },
      { y: 2.48, zCenter: 1.24, zCorner: 1.06, halfW: 1.31 },
      { y: 2.24, zCenter: 1.34, zCorner: 1.16, halfW: 1.29 },
    ];
    for (const row of fhRows) {
      const ring: Array<[number, number, number]> = [];
      for (let i = 0; i <= fhCols; i++) {
        const u = (i / fhCols) * 2 - 1; // -1..+1
        const u2 = u * u;
        const x = u * row.halfW;
        const z = row.zCenter - (row.zCenter - row.zCorner) * u2;
        const crownDrop = row.y > 2.55 ? 0.14 * u2 * u2 : 0.04 * u2;
        ring.push([x, row.y - crownDrop, z]);
      }
      foreheadRings.push(ring);
    }
    noseWhiteParts.push(buildLoftedSurface(foreheadRings, false));

    // Side body extensions connecting Car 1/4 ends (z=0) smoothly into the curved nose (z=1.18)
    for (const sx of [-1, 1]) {
      // Lower white body band & roof shoulder wrap
      noseWhiteParts.push(boxPart(0.1, 0.88, 1.38, sx * 1.425, 0.50, 0.69));
      noseWhiteParts.push(boxPart(0.1, 0.54, 1.18, sx * 1.425, 2.19, 0.59));
      noseWhiteParts.push(
        cylPart(0.20, 0.20, 1.18, 10, sx * 1.27, 2.46, 0.59, Math.PI / 2),
      );
      // Continuous glossy black side window corner wrapping seamlessly into front windshield mask
      noseBlackParts.push(boxPart(0.11, 1.04, 1.34, sx * 1.42, 1.46, 0.67));
      // Sleek curved corner A-pillars framing the panoramic front windshield (leaving 2.26m clear glass!)
      noseBlackParts.push(
        poleBetween(sx * 1.34, 0.88, 1.42, sx * 1.26, 2.24, 1.20, 0.14, 10),
      );
      // Side turquoise cheek stripe wrapping seamlessly around the nose corner into the angled front wedge
      noseCyanParts.push(boxPart(0.02, 0.56, 1.46, sx * 1.474, 0.50, 0.73));
      // White upper & lower pinstripe frames wrapping around the angled cheek
      noseWhiteParts.push(boxPart(0.02, 0.14, 1.46, sx * 1.472, 0.85, 0.73));
      noseWhiteParts.push(boxPart(0.02, 0.14, 1.46, sx * 1.472, 0.15, 0.73));
      // Glossy black lower side skirt wrapping into lower front bumper
      noseBlackParts.push(boxPart(0.1, 0.52, 1.44, sx * 1.42, -0.18, 0.72));

      // Interior nose wall cladding (white clean finish inside panoramic viewing zone)
      noseInteriorParts.push(boxPart(0.03, 2.26, 1.22, sx * 1.365, 1.18, 0.61));
    }

    // --- 3b. Sculpted Glossy Black Central Front Mask & Lower Bumper Skirt ---
    // Upper windshield brow bezel bridging A-pillars under white forehead
    noseBlackParts.push(boxPart(2.68, 0.18, 0.26, 0, 2.22, 1.24, -0.22));
    // Lower windshield sill & black central inverted-trapezoid apron (carries silver İBB emblem!)
    noseBlackParts.push(boxPart(2.74, 0.16, 0.26, 0, 0.92, 1.42, -0.16));
    // Sculpted central glossy black V-apron sweeping down between the angled turquoise cheeks (front z <= 1.54)
    const centerMaskShape = new THREE.Shape();
    centerMaskShape.moveTo(-1.34, 0.94);
    centerMaskShape.lineTo(1.34, 0.94);
    centerMaskShape.lineTo(0.46, 0.36);
    centerMaskShape.lineTo(-0.46, 0.36);
    centerMaskShape.closePath();
    const centerMaskGeo = new THREE.ExtrudeGeometry(centerMaskShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.02,
      bevelSegments: 2,
    });
    centerMaskGeo.translate(0, 0, 1.36);
    noseBlackParts.push(centerMaskGeo);

    // Glossy dark lower front skirt bumper framing the recessed central coupler pocket
    noseBlackParts.push(boxPart(2.76, 0.32, 0.34, 0, 0.20, 1.37));
    // Left & right sculpted lower bumper pods flanking central coupler bay (x in [-0.50, +0.50])
    noseBlackParts.push(boxPart(0.92, 0.72, 0.36, -0.94, -0.32, 1.36));
    noseBlackParts.push(boxPart(0.92, 0.72, 0.36, 0.94, -0.32, 1.36));
    // Recessed coupler bay back wall
    noseBlackParts.push(boxPart(1.04, 0.74, 0.12, 0, -0.32, 1.18));

    // Recessed horizontal louvered vent grilles on left & right lower skirt (refs/M7_Kağıthane_Station.jpeg)
    for (const sx of [-1, 1]) {
      for (let slat = 0; slat < 4; slat++) {
        noseCouplerParts.push(
          boxPart(0.44, 0.036, 0.08, sx * 0.92, -0.08 - slat * 0.095, 1.55),
        );
      }
    }

    // --- 3c. Signature Angled Turquoise/Cyan Cheek Wedges + White Borders (cleanly layered in Z >= 0.016m) ---
    for (const sx of [-1, 1]) {
      // White outer framing chevron (front z = 1.564)
      const whiteCheek = new THREE.Shape();
      whiteCheek.moveTo(sx * 1.44, 0.94);
      whiteCheek.lineTo(sx * 0.40, 0.58);
      whiteCheek.lineTo(sx * 0.47, 0.30);
      whiteCheek.lineTo(sx * 1.44, 0.08);
      whiteCheek.closePath();
      const whiteCheekGeo = new THREE.ExtrudeGeometry(whiteCheek, {
        depth: 0.09,
        bevelEnabled: true,
        bevelThickness: 0.014,
        bevelSize: 0.014,
        bevelSegments: 2,
      });
      whiteCheekGeo.translate(0, 0, 1.46);
      noseWhiteParts.push(whiteCheekGeo);

      // Bold vibrant Hyundai Rotem turquoise/cyan cheek wedge (front z = 1.584)
      const cyanCheek = new THREE.Shape();
      cyanCheek.moveTo(sx * 1.45, 0.84);
      cyanCheek.lineTo(sx * 0.48, 0.55);
      cyanCheek.lineTo(sx * 0.54, 0.36);
      cyanCheek.lineTo(sx * 1.45, 0.18);
      cyanCheek.closePath();
      const cyanCheekGeo = new THREE.ExtrudeGeometry(cyanCheek, {
        depth: 0.064,
        bevelEnabled: true,
        bevelThickness: 0.01,
        bevelSize: 0.01,
        bevelSegments: 2,
      });
      cyanCheekGeo.translate(0, 0, 1.51);
      noseCyanParts.push(cyanCheekGeo);

      // Slanted chrome-rimmed headlight bezel surround (front z = 1.605)
      noseStainlessParts.push(
        boxPart(0.68, 0.25, 0.04, sx * 0.92, 0.57, 1.585, 0, -sx * 0.14, sx * 0.24),
      );
      // Recessed glossy black headlight housing interior (front z = 1.616)
      noseBlackParts.push(
        boxPart(0.62, 0.19, 0.024, sx * 0.92, 0.57, 1.604, 0, -sx * 0.14, sx * 0.24),
      );
    }

    // --- 3d. Detailed 3D Scharfenberg Automatic Front Coupler Assembly ---
    noseCouplerParts.push(boxPart(0.26, 0.22, 0.52, 0, -0.46, 1.46));
    noseCouplerParts.push(boxPart(0.42, 0.30, 0.26, 0, -0.46, 1.78));
    noseCouplerParts.push(
      cylPart(0.032, 0.075, 0.14, 12, -0.10, -0.46, 1.96, Math.PI / 2),
    );
    noseCouplerParts.push(
      cylPart(0.075, 0.055, 0.08, 12, 0.10, -0.46, 1.92, Math.PI / 2),
    );
    noseCouplerParts.push(boxPart(0.46, 0.16, 0.22, 0, -0.69, 1.77));
    noseCouplerParts.push(
      hosePart([-0.24, -0.14, 1.28], [-0.26, -0.44, 1.44], [-0.15, -0.46, 1.66], 0.036),
    );
    noseCouplerParts.push(
      hosePart([0.24, -0.14, 1.28], [0.26, -0.44, 1.44], [0.15, -0.46, 1.66], 0.036),
    );

    // --- 3e. Windshield Wiper Blade resting horizontally at base of front glass ---
    noseBlackParts.push(boxPart(0.95, 0.025, 0.03, 0.05, 1.00, 1.49, 0, 0, -0.05));
    noseBlackParts.push(cylPart(0.025, 0.025, 0.05, 8, -0.40, 0.99, 1.48, Math.PI / 2));

    // --- 3f. Interior Driverless Observation Console & Sealed Ceiling Coves ---
    noseConsoleParts.push(boxPart(2.58, 0.84, 0.68, 0, 0.47, 0.86));
    noseConsoleParts.push(boxPart(2.54, 0.09, 0.56, 0, 0.91, 1.04, 0.16));

    // Sealed interior nose ceiling coves & header soffit (clears curved ceiling crown y=2.40 completely!)
    for (const sx of [-1, 1]) {
      noseInteriorParts.push(
        boxPart(coveLen + 0.04, 0.04, 1.24, sx * coveMidX, coveMidY, 0.62, 0, 0, -sx * coveAngle),
      );
      noseInteriorParts.push(boxPart(0.50, 0.30, 1.24, sx * 1.15, 2.40, 0.62));
    }
    // Full-width interior nose upper soffit slab cleanly ABOVE curved ceiling crown (y bottom = 2.42 > 2.40!)
    noseInteriorParts.push(boxPart(2.76, 0.12, 1.30, 0, 2.48, 0.64));
    // Dark interior brow visor sealing windshield top edge cleanly to soffit
    noseBlackParts.push(boxPart(2.72, 0.24, 0.16, 0, 2.28, 1.20));

    // Nose floor & ceiling continuation (seamlessly matches car ceiling spine yEdge=2.33, yCrown=2.40)
    const noseFloorGeo = trackGeo(new THREE.BoxGeometry(2.74, 0.2, 1.36)).translate(0, -0.05, 0.68);
    const noseCeilingGeo = trackGeo(
      buildCurvedCeilingSpine(1.24, 0.64, 2.33, 2.40, 8),
    ).translate(0, 0, 0.62);

    addNoseInstanced(trackGeo(mergeAndDispose(noseWhiteParts)), bodyWhiteMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseBlackParts)), blackMaskMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseCyanParts)), stripeMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseCouplerParts)), couplerSteelMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseInteriorParts)), interiorWallMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseConsoleParts)), consoleMat);
    addNoseInstanced(trackGeo(mergeAndDispose(noseStainlessParts)), stainlessMat);
    addNoseInstanced(noseFloorGeo, floorMat);
    addNoseInstanced(noseCeilingGeo, metallicCeilingMat);

    // Swept raked transparent driverless panoramic front windshield (crystal clear from inside!)
    const windshieldGeo = trackGeo(boxPart(2.44, 1.32, 0.028, 0, 1.58, 1.33, -0.18));
    addNoseInstanced(windshieldGeo, windshieldMat);

    // Recessed dark glossy oval/pill bezel + glowing amber dot-matrix LED destination sign (+0.017m separation!)
    const pillRimGeo = trackGeo(new THREE.CircleGeometry(0.66, 36));
    pillRimGeo.scale(1.06, 0.25, 1);
    pillRimGeo.rotateX(-0.32);
    pillRimGeo.translate(0, 2.46, 1.258);
    addNoseInstanced(pillRimGeo, blackMaskMat);

    const pillDispGeo = trackGeo(new THREE.CircleGeometry(0.57, 36));
    pillDispGeo.scale(1.04, 0.21, 1);
    pillDispGeo.rotateX(-0.32);
    pillDispGeo.translate(0, 2.46, 1.275);
    addNoseInstanced(pillDispGeo, destDisplayMat);

    // Silver İBB emblem centered cleanly proud of the glossy black central V-apron (z=1.54 -> 1.562)
    const ibbPlaneGeo = trackGeo(new THREE.PlaneGeometry(0.24, 0.24));
    ibbPlaneGeo.rotateX(-0.08);
    ibbPlaneGeo.translate(0, 0.56, 1.565);
    addNoseInstanced(ibbPlaneGeo, ibbEmblemMat);

    // Lower coupler yellow warning decal strip (+0.016m clear of coupler box front z=1.88)
    const couplerWarnGeo = trackGeo(new THREE.PlaneGeometry(0.42, 0.11));
    couplerWarnGeo.translate(0, -0.69, 1.898);
    addNoseInstanced(couplerWarnGeo, couplerWarnMat);

    // M7 pink square trainset ID sticker (`15`) in upper-right windshield corner
    const numStickerGeo = trackGeo(new THREE.PlaneGeometry(0.20, 0.20));
    numStickerGeo.rotateX(-0.18);
    numStickerGeo.translate(0.92, 1.98, 1.295);
    addNoseInstanced(numStickerGeo, trainsetNumMat);

    // --- 3g. Separate Directional Headlight Main Beams, Cyan LED Brows & Inner Red Tail Lights ---
    const mainBeamGeo = trackGeo(
      mergeAndDispose([
        cylPart(0.082, 0.082, 0.03, 16, -0.92, 0.555, 1.628, Math.PI / 2, -0.14),
        cylPart(0.082, 0.082, 0.03, 16, 0.92, 0.555, 1.628, Math.PI / 2, 0.14),
      ]),
    );
    const mainBeamMat = trackMat(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const mainBeamInst = addNoseInstanced(mainBeamGeo, mainBeamMat);

    const drlBrowGeo = trackGeo(
      mergeAndDispose([
        boxPart(0.60, 0.028, 0.024, -0.96, 0.66, 1.626, 0, 0.14, -0.24),
        boxPart(0.60, 0.028, 0.024, 0.96, 0.66, 1.626, 0, -0.14, 0.24),
      ]),
    );
    const drlBrowMat = trackMat(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const drlBrowInst = addNoseInstanced(drlBrowGeo, drlBrowMat);

    const tailLampGeo = trackGeo(
      mergeAndDispose([
        cylPart(0.052, 0.052, 0.03, 14, -0.71, 0.505, 1.632, Math.PI / 2, -0.14),
        cylPart(0.052, 0.052, 0.03, 14, 0.71, 0.505, 1.632, Math.PI / 2, 0.14),
      ]),
    );
    const tailLampMat = trackMat(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const tailLampInst = addNoseInstanced(tailLampGeo, tailLampMat);

    const beamOnColor = new THREE.Color(1.9, 2.05, 2.25);
    const beamOffColor = new THREE.Color(0.24, 0.28, 0.34);
    const drlOnColor = new THREE.Color(0.85, 1.85, 2.2);
    const drlOffColor = new THREE.Color(0.18, 0.24, 0.28);
    const tailOnColor = new THREE.Color(2.1, 0.18, 0.18);
    const tailOffColor = new THREE.Color(0.35, 0.06, 0.07);

    // Subtle focused headlight glow sprites
    const noseASprites: THREE.Sprite[] = [];
    const noseBSprites: THREE.Sprite[] = [];
    for (const endSign of [1, -1]) {
      for (const hx of [-0.92, 0.92]) {
        const sm = trackMat(
          new THREE.SpriteMaterial({
            map: glowTexture,
            color: endSign > 0 ? '#E4F8FF' : '#FF2E2E',
            opacity: 0.48,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
            toneMapped: false,
          }),
        );
        const sprite = new THREE.Sprite(sm);
        sprite.position.set(hx, 0.555, endSign * (TRAIN_BODY_END_Z + 1.66));
        sprite.scale.setScalar(endSign > 0 ? 0.52 : 0.38);
        root.add(sprite);
        if (endSign > 0) noseASprites.push(sprite);
        else noseBSprites.push(sprite);
      }
    }

    // =========================================================================
    // 4. ROOF PANTOGRAPHS (cars 1 and 2, reaching y = 3.76 to meet catenary 3.78)
    // =========================================================================
    const pantoParts: THREE.BufferGeometry[] = [
      boxPart(1.12, 0.12, 1.32, 0, 2.81, 0),
      boxPart(0.06, 0.62, 0.06, 0, 3.12, -0.22, 0.55),
      boxPart(0.06, 0.62, 0.06, 0, 3.12, 0.22, -0.55),
      boxPart(0.06, 0.62, 0.06, 0, 3.48, -0.22, -0.55),
      boxPart(0.06, 0.62, 0.06, 0, 3.48, 0.22, 0.55),
      boxPart(1.62, 0.04, 0.08, 0, 3.76, 0),
    ];
    const pantoInst = new THREE.InstancedMesh(
      trackGeo(mergeAndDispose(pantoParts)),
      bogieMat,
      2,
    );
    for (let i = 0; i < 2; i++) {
      dummy.position.set(0, 0, CAR_CENTERS_Z[i + 1]);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pantoInst.setMatrixAt(i, dummy.matrix);
    }
    pantoInst.instanceMatrix.needsUpdate = true;
    root.add(pantoInst);

    // =========================================================================
    // 5. PERSISTENT CABIN & FORWARD HEADLIGHT POINT LIGHTS (2 cabin + 1 headlight = low GPU cost!)
    // =========================================================================
    const cabinLights: THREE.PointLight[] = [];
    for (const lz of [-22, 22]) {
      const cabinLight = new THREE.PointLight('#F4F9FF', 4.2, 48, 1.15);
      cabinLight.position.set(0, 2.12, lz);
      root.add(cabinLight);
      cabinLights.push(cabinLight);
    }
    // Single persistent forward LED headlight pool illuminating curved concrete tunnel walls ahead
    const forwardHeadlight = new THREE.PointLight('#E6F4FF', 28, 72, 1.28);
    forwardHeadlight.position.set(0, 1.55, TRAIN_NOSE_Z + 12.0);
    root.add(forwardHeadlight);

    // =========================================================================
    // 6. REALISTIC HYUNDAI ROTEM SLIDING DOORS (16 double-doors per side = 32 leaves/side)
    //    Exterior livery sits strictly outside the white inner panel -> ZERO interior bleed-through
    //    and ZERO door-pocket clipping against car exterior cladding!
    // =========================================================================
    const leafWhiteGeo = trackGeo(
      mergeAndDispose([
        boxPart(0.036, 0.91, 0.69, 0, 0.505, 0),
        boxPart(0.036, 0.08, 0.69, 0, 1.95, 0),
        boxPart(0.036, 0.95, 0.11, 0, 1.435, -0.29),
        boxPart(0.036, 0.95, 0.11, 0, 1.435, 0.29),
      ]),
    );
    // Exterior-only glossy black window surround & lower skirt (thickness 0.008 -> never bleeds inward!)
    const leafBlackBandGeo = trackGeo(
      mergeAndDispose([
        boxPart(0.008, 0.06, 0.69, 0, 1.88, 0),
        boxPart(0.008, 0.06, 0.69, 0, 0.99, 0),
        boxPart(0.008, 0.84, 0.115, 0, 1.435, -0.288),
        boxPart(0.008, 0.84, 0.115, 0, 1.435, 0.288),
        boxPart(0.008, 0.14, 0.69, 0, 0.09, 0),
      ]),
    );
    const leafGlassGeo = trackGeo(boxPart(0.018, 0.84, 0.46, 0, 1.435, 0));
    const leafStripeGeo = trackGeo(boxPart(0.008, 0.56, 0.69, 0, 0.50, 0));

    interface SideDoorsRuntime {
      side: TrainSide;
      xSign: -1 | 1;
      frames: THREE.InstancedMesh;
      blackBands: THREE.InstancedMesh;
      glasses: THREE.InstancedMesh;
      stripes: THREE.InstancedMesh;
      openRatio: number;
      doorColliders: WallCollider[];
      collidersRemoved: boolean;
    }

    const createSideDoors = (side: TrainSide, xSign: -1 | 1): SideDoorsRuntime => {
      const count = DOOR_CENTERS_Z.length * 2;
      const frames = new THREE.InstancedMesh(leafWhiteGeo, bodyWhiteMat, count);
      const blackBands = new THREE.InstancedMesh(leafBlackBandGeo, blackMaskMat, count);
      const glasses = new THREE.InstancedMesh(leafGlassGeo, windowGlassMat, count);
      const stripes = new THREE.InstancedMesh(leafStripeGeo, stripeMat, count);
      root.add(frames, blackBands, glasses, stripes);

      return {
        side,
        xSign,
        frames,
        blackBands,
        glasses,
        stripes,
        openRatio: -1,
        doorColliders: [],
        collidersRemoved: false,
      };
    };

    const leftDoors = createSideDoors('left', -1);
    const rightDoors = createSideDoors('right', 1);

    const updateDoorVisuals = (sd: SideDoorsRuntime, ratio: number): void => {
      const clamped = Math.max(0, Math.min(1, ratio));
      if (Math.abs(clamped - sd.openRatio) < 1e-5) {
        return;
      }
      sd.openRatio = clamped;
      const slide = clamped * DOOR_SLIDE;
      // Inner face at 1.490 (> car exterior face 1.480 -> ZERO pocket clipping when open!)
      const x = sd.xSign * 1.508;
      // Exterior-only cladding sits strictly on the outside face (1.531) -> ZERO interior bleed-through!
      const extCladX = sd.xSign * 1.531;

      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);

      let idx = 0;
      for (let i = 0; i < DOOR_CENTERS_Z.length; i++) {
        const dz = DOOR_CENTERS_Z[i];
        const leftLeafZ = dz - 0.35 - slide;
        const rightLeafZ = dz + 0.35 + slide;

        dummy.position.set(x, 0, leftLeafZ);
        dummy.updateMatrix();
        sd.frames.setMatrixAt(idx, dummy.matrix);
        sd.glasses.setMatrixAt(idx, dummy.matrix);
        dummy.position.set(extCladX, 0, leftLeafZ);
        dummy.updateMatrix();
        sd.blackBands.setMatrixAt(idx, dummy.matrix);
        sd.stripes.setMatrixAt(idx, dummy.matrix);
        idx++;

        dummy.position.set(x, 0, rightLeafZ);
        dummy.updateMatrix();
        sd.frames.setMatrixAt(idx, dummy.matrix);
        sd.glasses.setMatrixAt(idx, dummy.matrix);
        dummy.position.set(extCladX, 0, rightLeafZ);
        dummy.updateMatrix();
        sd.blackBands.setMatrixAt(idx, dummy.matrix);
        sd.stripes.setMatrixAt(idx, dummy.matrix);
        idx++;
      }
      sd.frames.instanceMatrix.needsUpdate = true;
      sd.blackBands.instanceMatrix.needsUpdate = true;
      sd.glasses.instanceMatrix.needsUpdate = true;
      sd.stripes.instanceMatrix.needsUpdate = true;
    };

    updateDoorVisuals(leftDoors, 0);
    updateDoorVisuals(rightDoors, 0);

    // =========================================================================
    // 7. WALKABLE COLLISION SYSTEM (exact PAKS/door/bench/gangway alignment preserved!)
    // =========================================================================
    let collisionAttached = false;

    const staticWallTemplates: WallCollider[] = [];
    const surfaceTemplates: WalkableSurface[] = [
      // Continuous walkable 4-car cabin floor extending right up to the front panoramic viewing railing
      {
        minX: -1.37,
        maxX: 1.37,
        minZ: -44.9,
        maxZ: 44.9,
        minHeight: TRAIN_FLOOR_Y,
        maxHeight: TRAIN_FLOOR_Y,
        rampAxis: 'none',
      },
    ];

    // Door threshold walkable bridges on both sides
    for (const dz of DOOR_CENTERS_Z) {
      surfaceTemplates.push(
        {
          minX: 1.3,
          maxX: 1.95,
          minZ: dz - 0.7,
          maxZ: dz + 0.7,
          minHeight: TRAIN_FLOOR_Y,
          maxHeight: TRAIN_FLOOR_Y,
          rampAxis: 'none',
        },
        {
          minX: -1.95,
          maxX: -1.3,
          minZ: dz - 0.7,
          maxZ: dz + 0.7,
          minHeight: TRAIN_FLOOR_Y,
          maxHeight: TRAIN_FLOOR_Y,
          rampAxis: 'none',
        },
      );
    }

    // Full-length side walls excluding the 16 door openings
    const sideWallZSegs: Array<[number, number]> = [];
    {
      let cur = -TRAIN_NOSE_Z;
      for (const dz of DOOR_CENTERS_Z) {
        const dMin = dz - TRAIN_DOOR_WIDTH / 2;
        if (dMin > cur + 0.01) sideWallZSegs.push([cur, dMin]);
        cur = dz + TRAIN_DOOR_WIDTH / 2;
      }
      if (TRAIN_NOSE_Z > cur + 0.01) sideWallZSegs.push([cur, TRAIN_NOSE_Z]);
    }

    for (const [z1, z2] of sideWallZSegs) {
      staticWallTemplates.push(
        { minX: -1.53, maxX: -1.37, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: z1, maxZ: z2 },
        { minX: 1.37, maxX: 1.53, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: z1, maxZ: z2 },
      );
    }

    // Longitudinal cantilevered benches per car
    for (const cz of CAR_CENTERS_Z) {
      for (const [bz1, bz2] of WINDOW_BAYS_Z) {
        const z1 = cz + bz1 + 0.04;
        const z2 = cz + bz2 - 0.04;
        staticWallTemplates.push(
          { minX: -1.37, maxX: -0.92, minY: TRAIN_FLOOR_Y, maxY: 0.48, minZ: z1, maxZ: z2 },
          { minX: 0.92, maxX: 1.37, minY: TRAIN_FLOOR_Y, maxY: 0.48, minZ: z1, maxZ: z2 },
        );
      }
    }

    // Open-gangway narrowing cheeks
    for (const gz of GANGWAY_CENTERS_Z) {
      staticWallTemplates.push(
        { minX: -1.53, maxX: -0.8, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: gz - 0.6, maxZ: gz + 0.6 },
        { minX: 0.8, maxX: 1.53, minY: TRAIN_FLOOR_Y, maxY: 2.45, minZ: gz - 0.6, maxZ: gz + 0.6 },
      );
    }

    // Front & rear emergency consoles (player stands cleanly right against the glass handrail at ±43.53m)
    staticWallTemplates.push(
      { minX: -1.45, maxX: 1.45, minY: TRAIN_FLOOR_Y, maxY: 1.35, minZ: 43.88, maxZ: 45.2 },
      { minX: -1.45, maxX: 1.45, minY: TRAIN_FLOOR_Y, maxY: 1.35, minZ: -45.2, maxZ: -43.88 },
    );

    const syncDoorColliders = (sd: SideDoorsRuntime): void => {
      if (!collisionAttached) return;
      const shouldOpen = sd.openRatio >= 0.75;
      if (shouldOpen && !sd.collidersRemoved) {
        for (const c of sd.doorColliders) {
          this.player.removeWallCollider(c);
        }
        sd.collidersRemoved = true;
      } else if (!shouldOpen && sd.collidersRemoved) {
        for (const c of sd.doorColliders) {
          this.player.addWallCollider(c, 'train');
        }
        sd.collidersRemoved = false;
      }
    };

    const attachCollision = (): void => {
      this.player.clearCollidersAndSurfaces('train');
      const ox = root.position.x;
      const oz = root.position.z;

      for (const s of surfaceTemplates) {
        this.player.addWalkableSurface(
          {
            minX: s.minX + ox,
            maxX: s.maxX + ox,
            minZ: s.minZ + oz,
            maxZ: s.maxZ + oz,
            minHeight: s.minHeight,
            maxHeight: s.maxHeight,
            rampAxis: s.rampAxis,
          },
          'train',
        );
      }

      for (const w of staticWallTemplates) {
        this.player.addWallCollider(
          {
            minX: w.minX + ox,
            maxX: w.maxX + ox,
            minY: w.minY,
            maxY: w.maxY,
            minZ: w.minZ + oz,
            maxZ: w.maxZ + oz,
          },
          'train',
        );
      }

      for (const sd of [leftDoors, rightDoors]) {
        sd.doorColliders = [];
        const minX = sd.xSign > 0 ? 1.37 + ox : -1.53 + ox;
        const maxX = sd.xSign > 0 ? 1.53 + ox : -1.37 + ox;
        const openNow = sd.openRatio >= 0.75;
        for (const dz of DOOR_CENTERS_Z) {
          const dc: WallCollider = {
            minX,
            maxX,
            minY: TRAIN_FLOOR_Y,
            maxY: TRAIN_FLOOR_Y + TRAIN_DOOR_HEIGHT,
            minZ: dz - 0.72 + oz,
            maxZ: dz + 0.72 + oz,
          };
          sd.doorColliders.push(dc);
          if (!openNow) {
            this.player.addWallCollider(dc, 'train');
          }
        }
        sd.collidersRemoved = openNow;
      }

      collisionAttached = true;
    };

    const detachCollision = (): void => {
      if (!collisionAttached) return;
      this.player.clearCollidersAndSurfaces('train');
      leftDoors.doorColliders = [];
      rightDoors.doorColliders = [];
      leftDoors.collidersRemoved = false;
      rightDoors.collidersRemoved = false;
      collisionAttached = false;
    };

    const setTrainDoorsOpen = (side: TrainSide | 'both', openRatio: number): void => {
      if (side === 'left' || side === 'both') {
        updateDoorVisuals(leftDoors, openRatio);
        syncDoorColliders(leftDoors);
      }
      if (side === 'right' || side === 'both') {
        updateDoorVisuals(rightDoors, openRatio);
        syncDoorColliders(rightDoors);
      }
    };

    const setDirection = (travelSign: 1 | -1, destination: TrainDestination): void => {
      destDisplay.setText(destination);
      const frontIsA = travelSign > 0;

      mainBeamInst.setColorAt(0, frontIsA ? beamOnColor : beamOffColor);
      mainBeamInst.setColorAt(1, frontIsA ? beamOffColor : beamOnColor);
      if (mainBeamInst.instanceColor) mainBeamInst.instanceColor.needsUpdate = true;

      drlBrowInst.setColorAt(0, frontIsA ? drlOnColor : drlOffColor);
      drlBrowInst.setColorAt(1, frontIsA ? drlOffColor : drlOnColor);
      if (drlBrowInst.instanceColor) drlBrowInst.instanceColor.needsUpdate = true;

      tailLampInst.setColorAt(0, frontIsA ? tailOffColor : tailOnColor);
      tailLampInst.setColorAt(1, frontIsA ? tailOnColor : tailOffColor);
      if (tailLampInst.instanceColor) tailLampInst.instanceColor.needsUpdate = true;

      for (const s of noseASprites) {
        s.material.color.set(frontIsA ? '#E4F8FF' : '#FF2E2E');
        s.scale.setScalar(frontIsA ? 0.52 : 0.38);
      }
      for (const s of noseBSprites) {
        s.material.color.set(frontIsA ? '#FF2E2E' : '#E4F8FF');
        s.scale.setScalar(frontIsA ? 0.38 : 0.52);
      }
      forwardHeadlight.position.set(0, 1.55, travelSign * (TRAIN_NOSE_Z + 12.0));
    };

    setDirection(1, 'MAHMUTBEY');

    const setRouteInfo = (info: TrainRouteInfo): void => {
      const modeLabel =
        info.mode === 'next'
          ? info.isTerminal
            ? 'Gelecek İstasyon · Son İstasyon'
            : 'Gelecek İstasyon'
          : info.isTerminal
            ? 'Son İstasyon'
            : 'İstasyon';

      let transferText = info.station.transferTextTr
        ? `Aktarma: ${info.station.transferTextTr}`
        : '';

      if (info.station.index === MECIDIYEKOY_STATION_INDEX) {
        const crossPlatformHint =
          info.serviceLine === 'MAIN'
            ? 'Karşı Peron: Fulya - Yıldız'
            : 'Karşı Peron: Mahmutbey';
        transferText = `${crossPlatformHint} · M2, Metrobüs`;
      }

      const destName = getDestinationDisplayName(info.destination);
      trainLcd.update({
        direction: info.direction,
        serviceLine: info.serviceLine,
        destinationName: destName,
        mode: info.mode,
        modeLabel,
        stationName: info.station.name,
        transferText,
        currentStationIndex: info.currentStationIndex,
        nextStationIndex: info.nextStationIndex,
        blinkOn: info.blinkOn,
        isTerminal: info.isTerminal,
      });

      const shortMode =
        info.mode === 'next' ? 'Gelecek İstasyon' : info.isTerminal ? 'Son İstasyon' : 'İstasyon';
      carEndLed.update(shortMode, info.station.name, destName);
    };

    const updateScreens = (elapsedSec: number): void => {
      coveInfo.update(elapsedSec);
    };

    const setOutdoorFactor = (outdoorFactor: number): void => {
      const of = Math.max(0, Math.min(1, outdoorFactor));
      // Smoothly attenuate interior cabin point lights in bright viaduct daylight so interior never overexposes
      const cabinIntensity = 4.2 * (1 - of) + 2.4 * of;
      for (let i = 0; i < cabinLights.length; i++) {
        cabinLights[i].intensity = cabinIntensity;
      }
    };

    const setDoorWarning = (level: number): void => {
      doorIndicatorMat.emissiveIntensity = 0.05 + Math.max(0, Math.min(1, level)) * 2.4;
    };

    const setHeadlightIntensity = (intensity: number): void => {
      forwardHeadlight.intensity = Math.max(0, intensity);
    };

    const isPointInside = (x: number, y: number, z: number): boolean => {
      const lx = x - root.position.x;
      const lz = z - root.position.z;
      return Math.abs(lx) < 1.4 && Math.abs(lz) < TRAIN_NOSE_Z && y > -0.5 && y < 1.5;
    };

    const isPointInDoorThreshold = (x: number, z: number, side: TrainSide): boolean => {
      const s = side === 'right' ? 1 : -1;
      const lxs = (x - root.position.x) * s;
      if (lxs < 1.08 || lxs > 2.2) return false;
      const lz = z - root.position.z;
      for (let i = 0; i < DOOR_CENTERS_Z.length; i++) {
        if (Math.abs(lz - DOOR_CENTERS_Z[i]) < 1.0) return true;
      }
      return false;
    };

    const dispose = (): void => {
      detachCollision();
      root.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          obj.dispose();
        }
      });
      root.clear();
      for (const d of textureDisposers) d();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    };

    return {
      root,
      setTrainDoorsOpen,
      attachCollision,
      detachCollision,
      isCollisionAttached: () => collisionAttached,
      setDirection,
      setRouteInfo,
      updateScreens,
      setOutdoorFactor,
      setDoorWarning,
      setHeadlightIntensity,
      isPointInside,
      isPointInDoorThreshold,
      dispose,
    };
  }
}
