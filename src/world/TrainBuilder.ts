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

  rc.fillStyle = '#6A6A6A'; // ~0.42 satin sheen down center aisle matching ref photo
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
    rc.fillStyle = v > 0.5 ? 'rgba(130,130,130,0.16)' : 'rgba(80,80,80,0.16)';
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
 * Generates glossy brushed-metallic modular center ceiling panel textures
 * directly matching `refs/IMG_20261227_090137.jpg`.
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

  // High-gloss brushed aluminum ceiling panel base
  const panelGrad = cc.createLinearGradient(0, 0, size, 0);
  panelGrad.addColorStop(0, '#CBD2DC');
  panelGrad.addColorStop(0.25, '#E2E7EE');
  panelGrad.addColorStop(0.5, '#EDF1F6');
  panelGrad.addColorStop(0.75, '#E0E5EC');
  panelGrad.addColorStop(1, '#CBD2DC');
  cc.fillStyle = panelGrad;
  cc.fillRect(0, 0, size, size);

  // Mirror-glossy brushed metallic finish (~0.15 roughness)
  rc.fillStyle = '#262626';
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
    cc.fillStyle = bright ? 'rgba(255,255,255,0.06)' : 'rgba(50,60,72,0.05)';
    cc.fillRect(x, y, 2, h);
    rc.fillStyle = bright ? 'rgba(24,24,24,0.18)' : 'rgba(62,62,62,0.18)';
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
        color: '#F5F7FA',
        roughness: 0.24,
        metalness: 0.06,
        clearcoat: 0.78,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.25,
      }),
    );

    const stripeMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: ROTEM_EXTERIOR_CYAN,
        roughness: 0.24,
        metalness: 0.06,
        clearcoat: 0.72,
        clearcoatRoughness: 0.14,
        envMapIntensity: 1.18,
      }),
    );

    const blackMaskMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#0C0F14',
        roughness: 0.16,
        metalness: 0.14,
        clearcoat: 0.92,
        clearcoatRoughness: 0.09,
        envMapIntensity: 1.38,
      }),
    );

    const windowGlassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#18242E',
        transparent: true,
        opacity: 0.28,
        roughness: 0.04,
        metalness: 0.06,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        envMapIntensity: 1.42,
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
        roughness: 0.03,
        metalness: 0.05,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        envMapIntensity: 1.48,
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
        metalness: 0.05,
        envMapIntensity: 1.15,
      }),
    );

    // Glossy reflective brushed-metallic curved center ceiling spine
    const ceilingTex = createMetallicCeilingTextures();
    textureDisposers.push(ceilingTex.dispose);
    const metallicCeilingMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        map: ceilingTex.map,
        roughnessMap: ceilingTex.roughnessMap,
        bumpMap: ceilingTex.bumpMap,
        bumpScale: 0.006,
        color: '#EAEFF5',
        roughness: 1.0,
        metalness: 0.88,
        clearcoat: 0.58,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.78,
      }),
    );

    const interiorWallMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ECEFF4',
        roughness: 0.48,
        metalness: 0.05,
        envMapIntensity: 0.9,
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
        roughness: 0.36,
        metalness: 0.04,
        clearcoat: 0.35,
        clearcoatRoughness: 0.28,
        envMapIntensity: 1.05,
      }),
    );

    const seatDividerMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: ROTEM_SEAT_ACCENT,
        roughness: 0.45,
        metalness: 0.08,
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
        envMapIntensity: 1.2,
      }),
    );

    const stainlessMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: '#DDE3EC',
        roughness: 0.18,
        metalness: 0.94,
        envMapIntensity: 1.48,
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
        emissiveIntensity: 1.72,
        roughness: 0.16,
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
        opacity: 0.3,
        roughness: 0.05,
        metalness: 0.04,
        clearcoat: 0.9,
        envMapIntensity: 1.35,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );

    // Dynamic Train LCDs, Car-End LED Displays & Front Destination Sign
    const trainLcd = this.signage.createTrainLcdScreen();
    textureDisposers.push(trainLcd.dispose);
    const lcdMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: trainLcd.texture,
        emissiveMap: trainLcd.texture,
        emissive: '#FFFFFF',
        emissiveIntensity: 0.82,
        roughness: 0.22,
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
        roughness: 0.2,
        metalness: 0.92,
        envMapIntensity: 1.5,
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
    const stainlessParts: THREE.BufferGeometry[] = [];
    const strapParts: THREE.BufferGeometry[] = [];
    const windScreenGlassParts: THREE.BufferGeometry[] = [];
    const ledStripParts: THREE.BufferGeometry[] = [];
    const doorIndParts: THREE.BufferGeometry[] = [];
    const lcdParts: THREE.BufferGeometry[] = [];
    const carEndLedParts: THREE.BufferGeometry[] = [];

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

    // Car-end bulkheads framing open gangway (opening x in [-0.82, 0.82], y in [0.05, 2.04])
    for (const endSign of [-1, 1]) {
      const zEnd = endSign * (CAR_BODY_LENGTH / 2 - 0.045);
      bodyWhiteParts.push(boxPart(0.64, 2.42, 0.09, -1.14, 1.26, zEnd));
      bodyWhiteParts.push(boxPart(0.64, 2.42, 0.09, 1.14, 1.26, zEnd));
      bodyWhiteParts.push(boxPart(1.66, 0.42, 0.09, 0, 2.24, zEnd));

      // Clean white interior bulkhead cladding + brushed stainless gangway portal frame
      const zIn = zEnd - endSign * 0.05;
      interiorWallParts.push(boxPart(0.56, 2.28, 0.02, -1.12, 1.19, zIn));
      interiorWallParts.push(boxPart(0.56, 2.28, 0.02, 1.12, 1.19, zIn));
      stainlessParts.push(boxPart(0.05, 2.02, 0.06, -0.82, 1.06, zIn));
      stainlessParts.push(boxPart(0.05, 2.02, 0.06, 0.82, 1.06, zIn));
      stainlessParts.push(boxPart(1.70, 0.05, 0.06, 0, 2.04, zIn));

      // Overhead car-end illuminated LED status display centered above gangway arch
      const zDisp = zIn - endSign * 0.04;
      windowTrimParts.push(boxPart(0.86, 0.18, 0.05, 0, 2.16, zDisp));
      const ledPlane = new THREE.PlaneGeometry(0.78, 0.13);
      if (endSign > 0) ledPlane.rotateY(Math.PI);
      ledPlane.translate(0, 2.16, zDisp - endSign * 0.03);
      carEndLedParts.push(ledPlane);
    }

    // Continuous glowing white recessed ceiling LED light strips flanking curved metallic spine
    ledStripParts.push(boxPart(0.11, 0.025, CAR_BODY_LENGTH - 0.3, -0.58, 2.27, 0));
    ledStripParts.push(boxPart(0.11, 0.025, CAR_BODY_LENGTH - 0.3, 0.58, 2.27, 0));

    // Angled overhead ceiling coves sloping smoothly from LED strips (x=±0.63, y=2.27) to walls (x=±1.38, y=1.94)
    const coveLen = Math.hypot(0.75, 0.33);
    const coveAngle = Math.atan2(0.33, 0.75); // ~23.7 deg
    for (const sx of [-1, 1]) {
      interiorWallParts.push(
        boxPart(coveLen, 0.035, CAR_BODY_LENGTH - 0.1, sx * 1.005, 2.105, 0, 0, 0, -sx * coveAngle),
      );
      // Crisp satin aluminum trim bead framing the LED strip channel
      stainlessParts.push(boxPart(0.028, 0.025, CAR_BODY_LENGTH - 0.2, sx * 0.52, 2.275, 0));
      stainlessParts.push(boxPart(0.028, 0.025, CAR_BODY_LENGTH - 0.2, sx * 0.64, 2.265, 0));
    }

    // Mirrored side exterior livery & interior fittings (±X)
    for (const sx of [-1, 1]) {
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
        blackBandParts.push(boxPart(0.018, 0.44, len, extFaceX, -0.14, midZ));
        // Bold Hyundai Rotem turquoise/cyan side livery stripe (y = 0.22..0.78)
        stripeParts.push(boxPart(0.016, 0.56, len, extFaceX, 0.50, midZ));

        // Clean white interior lower wall trim + recessed stainless under-seat kick panel
        interiorWallParts.push(boxPart(0.02, 0.90, len, intWallX, 0.50, midZ));
        interiorWallParts.push(boxPart(0.02, 0.44, len, intWallX, 2.12, midZ));
      }

      // Window band piers (y = 0.95..1.92): glossy black exterior band + white interior trim
      for (const [z1, z2] of solidZSegments) {
        const bay = WINDOW_BAYS_Z.find(([bz1, bz2]) => bz1 >= z1 - 0.05 && bz2 <= z2 + 0.05);
        if (!bay) {
          bodyWhiteParts.push(boxPart(0.08, 0.97, z2 - z1, wallX, 1.435, (z1 + z2) / 2));
          blackBandParts.push(boxPart(0.018, 0.97, z2 - z1, extFaceX, 1.435, (z1 + z2) / 2));
          interiorWallParts.push(boxPart(0.02, 0.97, z2 - z1, intWallX, 1.435, (z1 + z2) / 2));
        } else {
          const leftPier = bay[0] - z1;
          if (leftPier > 0.02) {
            const lz = z1 + leftPier / 2;
            bodyWhiteParts.push(boxPart(0.08, 0.97, leftPier, wallX, 1.435, lz));
            blackBandParts.push(boxPart(0.018, 0.97, leftPier, extFaceX, 1.435, lz));
            interiorWallParts.push(boxPart(0.02, 0.97, leftPier, intWallX, 1.435, lz));
          }
          const rightPier = z2 - bay[1];
          if (rightPier > 0.02) {
            const rz = bay[1] + rightPier / 2;
            bodyWhiteParts.push(boxPart(0.08, 0.97, rightPier, wallX, 1.435, rz));
            blackBandParts.push(boxPart(0.018, 0.97, rightPier, extFaceX, 1.435, rz));
            interiorWallParts.push(boxPart(0.02, 0.97, rightPier, intWallX, 1.435, rz));
          }
        }
      }

      // Door headers, brushed metal threshold plates, LCD route strips, glass wind-screens & angled stanchions
      for (const dOff of DOOR_OFFSETS_IN_CAR) {
        bodyWhiteParts.push(boxPart(0.09, 0.46, TRAIN_DOOR_WIDTH, wallX, 2.23, dOff));
        interiorWallParts.push(boxPart(0.03, 0.44, TRAIN_DOOR_WIDTH + 0.06, intWallX, 2.18, dOff));
        // Dark anodized door jamb frame
        windowTrimParts.push(boxPart(0.04, 1.96, 0.04, wallX, 1.03, dOff - TRAIN_DOOR_WIDTH / 2));
        windowTrimParts.push(boxPart(0.04, 1.96, 0.04, wallX, 1.03, dOff + TRAIN_DOOR_WIDTH / 2));
        // Brushed stainless doorway floor threshold plate
        stainlessParts.push(boxPart(0.24, 0.012, TRAIN_DOOR_WIDTH, sx * 1.28, 0.056, dOff));

        // Door-closing amber warning indicators (interior + exterior)
        doorIndParts.push(boxPart(0.03, 0.04, 0.42, sx * 1.34, 2.02, dOff));
        doorIndParts.push(boxPart(0.03, 0.04, 0.42, sx * 1.49, 2.04, dOff));

        // Inward-facing above-door dynamic LCD route strip (1.02 x 0.16)
        windowTrimParts.push(boxPart(0.03, 0.19, 1.08, sx * 1.355, 2.16, dOff));
        const lcdPlane = new THREE.PlaneGeometry(1.02, 0.16);
        lcdPlane.rotateY(sx > 0 ? -Math.PI / 2 : Math.PI / 2);
        lcdPlane.translate(sx * 1.336, 2.16, dOff);
        lcdParts.push(lcdPlane);

        // Doorway flanking angled stainless stanchion poles + clear glass wind-screen dividers
        for (const pSide of [-1, 1]) {
          const pz = dOff + pSide * 0.78;
          // Slightly angled vertical brushed stainless grab pole (matches refs/IMG_20261227_090137.jpg!)
          stainlessParts.push(
            poleBetween(sx * 0.98, 0.05, pz, sx * 0.77, 2.25, pz, 0.019, 10),
          );
          // Lower horizontal stainless bar connecting stanchion into wall under wind-screen
          stainlessParts.push(
            poleBetween(sx * 0.96, 0.82, pz, sx * 1.36, 0.82, pz, 0.015, 8),
          );
          // Upper return bracket clamping wind-screen glass to window pier
          stainlessParts.push(
            poleBetween(sx * 0.83, 1.78, pz, sx * 1.36, 1.78, pz, 0.015, 8),
          );
          // Clear tempered glass wind-screen partition beside every doorway
          windScreenGlassParts.push(
            boxPart(0.42, 0.92, 0.016, sx * 1.13, 1.30, pz),
          );
        }
      }

      // Panoramic dark-framed windows, cantilevered bright turquoise benches & angled overhead cove LCDs
      for (let bIdx = 0; bIdx < WINDOW_BAYS_Z.length; bIdx++) {
        const [bz1, bz2] = WINDOW_BAYS_Z[bIdx];
        const bayLen = bz2 - bz1;
        const bayMid = (bz1 + bz2) / 2;

        // Window glass + sleek dark rubber perimeter gasket trim
        windowGlassParts.push(
          boxPart(0.02, 0.93, Math.max(0.2, bayLen - 0.04), wallX, 1.435, bayMid),
        );
        windowTrimParts.push(boxPart(0.07, 0.035, bayLen + 0.04, wallX, 0.955, bayMid));
        windowTrimParts.push(boxPart(0.07, 0.035, bayLen + 0.04, wallX, 1.915, bayMid));
        windowTrimParts.push(boxPart(0.07, 0.96, 0.035, wallX, 1.435, bz1));
        windowTrimParts.push(boxPart(0.07, 0.96, 0.035, wallX, 1.435, bz2));

        // Cantilevered bright turquoise-blue longitudinal bench (open under-seat clearance!)
        const benchLen = Math.max(0.45, bayLen - 0.08);
        // Contoured ergonomic seat pan (y = 0.37..0.44, open underneath to y = 0.05!)
        seatParts.push(boxPart(0.44, 0.075, benchLen, sx * 1.14, 0.415, bayMid));
        // Rounded front thigh bolster lip
        seatParts.push(
          cylPart(0.038, 0.038, benchLen, 10, sx * 0.935, 0.415, bayMid, Math.PI / 2),
        );
        // Gently reclined sculpted backrest (y = 0.45..0.90)
        seatParts.push(
          boxPart(0.065, 0.47, benchLen, sx * 1.325, 0.675, bayMid, 0, 0, sx * 0.10),
        );
        // Sculpted turquoise-blue end-cheek side shrouds wrapping bench ends (visible in ref photo!)
        for (const endSign of [-1, 1]) {
          seatParts.push(
            boxPart(0.45, 0.44, 0.045, sx * 1.145, 0.56, bayMid + endSign * (benchLen / 2 - 0.022)),
          );
        }
        // Subtle recessed wall-mounted dark steel cantilever brackets (visible under open seat!)
        const bracketCount = Math.max(2, Math.round(benchLen / 0.9));
        for (let bi = 0; bi < bracketCount; bi++) {
          const bOff =
            -benchLen * 0.4 + (bracketCount > 1 ? (bi / (bracketCount - 1)) * benchLen * 0.8 : 0);
          windowTrimParts.push(
            boxPart(0.32, 0.06, 0.04, sx * 1.20, 0.34, bayMid + bOff),
          );
          windowTrimParts.push(
            boxPart(0.05, 0.24, 0.05, sx * 1.34, 0.24, bayMid + bOff),
          );
        }
        // Molded seat-position contour dividers (every ~0.52m along bench)
        const seatSlots = Math.max(2, Math.round(benchLen / 0.54));
        for (let si = 1; si < seatSlots; si++) {
          const dzDiv = bayMid - benchLen / 2 + (si / seatSlots) * benchLen;
          seatDividerParts.push(boxPart(0.43, 0.015, 0.018, sx * 1.14, 0.454, dzDiv));
          seatDividerParts.push(
            boxPart(0.02, 0.45, 0.018, sx * 1.29, 0.675, dzDiv, 0, 0, sx * 0.10),
          );
        }

        // Angled overhead cove passenger LCD monitors above main window bays (matching refs/IMG_20261227_090137.jpg!)
        if (bIdx === 1 || bIdx === 3) {
          const monitorX = sx * 0.96;
          const monitorY = 2.09;
          const tiltZ = -sx * 0.62; // ~35 deg downward toward passengers
          windowTrimParts.push(
            boxPart(0.05, 0.28, 0.72, monitorX + sx * 0.02, monitorY + 0.01, bayMid, 0, 0, tiltZ),
          );
          const coveLcd = new THREE.PlaneGeometry(0.64, 0.22);
          coveLcd.rotateY(sx > 0 ? -Math.PI / 2 : Math.PI / 2);
          coveLcd.rotateZ(tiltZ);
          coveLcd.translate(monitorX - sx * 0.012, monitorY - 0.012, bayMid);
          lcdParts.push(coveLcd);
        }

        // Mid-bay angled stainless vertical stanchion pole on the 3 main long window bays
        if (bIdx >= 1 && bIdx <= 3) {
          stainlessParts.push(
            poleBetween(sx * 0.94, 0.42, bayMid, sx * 0.76, 2.25, bayMid, 0.018, 10),
          );
        }
      }

      // Continuous overhead horizontal brushed stainless handrail + ergonomic hanging strap loops
      stainlessParts.push(
        cylPart(0.018, 0.018, CAR_BODY_LENGTH - 0.3, 10, sx * 0.77, 1.94, 0, Math.PI / 2),
      );
      // Overhead handrail ceiling hanger brackets every 2.5m
      for (let hz = -9.5; hz <= 9.5; hz += 2.5) {
        stainlessParts.push(poleBetween(sx * 0.77, 1.94, hz, sx * 0.76, 2.24, hz, 0.013, 6));
      }
      // Sculpted dark-gray hanging hand straps + ergonomic D-loop handles every 0.56m
      for (let hz = -9.4; hz <= 9.4; hz += 0.56) {
        // Strap collar + flexible vertical webbing strip
        strapParts.push(boxPart(0.028, 0.035, 0.032, sx * 0.77, 1.93, hz));
        strapParts.push(boxPart(0.008, 0.18, 0.026, sx * 0.77, 1.83, hz));
        // Rounded ergonomic grip loop (top bridge + side arms + bottom padded grip bar)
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
          // Wheel hub & axle box
          bogieParts.push(boxPart(0.24, 0.24, 0.26, wx * 1.48, -0.47, bz + wz));
        }
      }
      // Axles connecting left/right wheels
      bogieParts.push(cylPart(0.08, 0.08, 1.56, 8, 0, -0.47, bz - 1.05, 0, 0, Math.PI / 2));
      bogieParts.push(cylPart(0.08, 0.08, 1.56, 8, 0, -0.47, bz + 1.05, 0, 0, Math.PI / 2));
    }

    // Two-tone car floor slab (UV mapped cleanly on top +Y face across width X and length Z)
    const carFloorGeo = trackGeo(new THREE.BoxGeometry(2.74, 0.2, CAR_BODY_LENGTH));
    carFloorGeo.translate(0, -0.05, 0);

    // Glossy brushed-metallic curved center ceiling spine running full car length
    const ceilingSpineGeo = trackGeo(
      buildCurvedCeilingSpine(CAR_BODY_LENGTH - 0.08, 0.52, 2.275, 2.345, 10),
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
    addCarInstanced(trackGeo(mergeAndDispose(stainlessParts)), stainlessMat);
    addCarInstanced(trackGeo(mergeAndDispose(strapParts)), strapMat);
    addCarInstanced(trackGeo(mergeAndDispose(windScreenGlassParts)), handrailGlassMat);
    addCarInstanced(trackGeo(mergeAndDispose(ledStripParts)), ledStripMat);
    addCarInstanced(trackGeo(mergeAndDispose(doorIndParts)), doorIndicatorMat);
    addCarInstanced(trackGeo(mergeAndDispose(lcdParts)), lcdMat);
    addCarInstanced(trackGeo(mergeAndDispose(carEndLedParts)), carEndLedMat);

    // =========================================================================
    // 2. FLEXIBLE ACCORDION OPEN-GANGWAY BELLOWS (instanced x3 at GANGWAY_CENTERS_Z)
    // =========================================================================
    const gangwayBellowsParts: THREE.BufferGeometry[] = [];
    const gangwayMetalParts: THREE.BufferGeometry[] = [];

    // 7 pleated dark rubber accordion folds bridging the 1.0m inter-car gap
    for (let r = 0; r < 7; r++) {
      const rz = -0.45 + r * 0.15;
      const pleatOut = r % 2 === 0 ? 0.05 : 0;
      const sideW = 0.28 + pleatOut;
      gangwayBellowsParts.push(boxPart(sideW, 2.08, 0.09, -0.98 - pleatOut * 0.5, 1.09, rz));
      gangwayBellowsParts.push(boxPart(sideW, 2.08, 0.09, 0.98 + pleatOut * 0.5, 1.09, rz));
      gangwayBellowsParts.push(boxPart(2.26 + pleatOut * 2, 0.24, 0.09, 0, 2.22 + pleatOut * 0.3, rz));
    }
    // Smooth metallic articulating turntable bridge floor plate + side grab bars
    gangwayMetalParts.push(boxPart(1.68, 0.036, 1.04, 0, 0.035, 0));
    gangwayMetalParts.push(cylPart(0.56, 0.56, 0.012, 20, 0, 0.052, 0));
    for (const sx of [-1, 1]) {
      gangwayMetalParts.push(
        cylPart(0.016, 0.016, 0.85, 8, sx * 0.82, 1.25, 0, Math.PI / 2),
      );
    }

    const gangwayBellowsInst = new THREE.InstancedMesh(
      trackGeo(mergeAndDispose(gangwayBellowsParts)),
      gangwayMat,
      GANGWAY_CENTERS_Z.length,
    );
    const gangwayMetalInst = new THREE.InstancedMesh(
      trackGeo(mergeAndDispose(gangwayMetalParts)),
      stainlessMat,
      GANGWAY_CENTERS_Z.length,
    );
    for (let i = 0; i < GANGWAY_CENTERS_Z.length; i++) {
      dummy.position.set(0, 0, GANGWAY_CENTERS_Z[i]);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      gangwayBellowsInst.setMatrixAt(i, dummy.matrix);
      gangwayMetalInst.setMatrixAt(i, dummy.matrix);
    }
    gangwayBellowsInst.instanceMatrix.needsUpdate = true;
    gangwayMetalInst.instanceMatrix.needsUpdate = true;
    root.add(gangwayBellowsInst, gangwayMetalInst);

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
    // Sculpted central glossy black V-apron sweeping down between the angled turquoise cheeks
    const centerMaskShape = new THREE.Shape();
    centerMaskShape.moveTo(-1.34, 0.94);
    centerMaskShape.lineTo(1.34, 0.94);
    centerMaskShape.lineTo(0.46, 0.36);
    centerMaskShape.lineTo(-0.46, 0.36);
    centerMaskShape.closePath();
    const centerMaskGeo = new THREE.ExtrudeGeometry(centerMaskShape, {
      depth: 0.22,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.025,
      bevelSegments: 2,
    });
    centerMaskGeo.translate(0, 0, 1.34);
    noseBlackParts.push(centerMaskGeo);

    // Glossy dark lower front skirt bumper framing the recessed central coupler pocket
    noseBlackParts.push(boxPart(2.76, 0.32, 0.34, 0, 0.20, 1.39));
    // Left & right sculpted lower bumper pods flanking central coupler bay (x in [-0.50, +0.50])
    noseBlackParts.push(boxPart(0.92, 0.72, 0.36, -0.94, -0.32, 1.38));
    noseBlackParts.push(boxPart(0.92, 0.72, 0.36, 0.94, -0.32, 1.38));
    // Recessed coupler bay back wall
    noseBlackParts.push(boxPart(1.04, 0.74, 0.12, 0, -0.32, 1.18));

    // Recessed horizontal louvered vent grilles on left & right lower skirt (refs/M7_Kağıthane_Station.jpeg)
    for (const sx of [-1, 1]) {
      for (let slat = 0; slat < 4; slat++) {
        noseCouplerParts.push(
          boxPart(0.44, 0.036, 0.08, sx * 0.92, -0.08 - slat * 0.095, 1.56),
        );
      }
    }

    // --- 3c. Signature Angled Turquoise/Cyan Cheek Wedges + White Borders (refs/M7_Kağıthane_Station.jpeg) ---
    for (const sx of [-1, 1]) {
      // White outer framing chevron behind the turquoise cheek
      const whiteCheek = new THREE.Shape();
      whiteCheek.moveTo(sx * 1.44, 0.94);
      whiteCheek.lineTo(sx * 0.40, 0.58);
      whiteCheek.lineTo(sx * 0.47, 0.30);
      whiteCheek.lineTo(sx * 1.44, 0.08);
      whiteCheek.closePath();
      const whiteCheekGeo = new THREE.ExtrudeGeometry(whiteCheek, {
        depth: 0.12,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.015,
        bevelSegments: 2,
      });
      whiteCheekGeo.translate(0, 0, 1.41);
      noseWhiteParts.push(whiteCheekGeo);

      // Bold vibrant Hyundai Rotem turquoise/cyan cheek wedge sweeping into the slanted headlight housing
      const cyanCheek = new THREE.Shape();
      cyanCheek.moveTo(sx * 1.45, 0.84);
      cyanCheek.lineTo(sx * 0.48, 0.55);
      cyanCheek.lineTo(sx * 0.54, 0.36);
      cyanCheek.lineTo(sx * 1.45, 0.18);
      cyanCheek.closePath();
      const cyanCheekGeo = new THREE.ExtrudeGeometry(cyanCheek, {
        depth: 0.085,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.01,
        bevelSegments: 2,
      });
      cyanCheekGeo.translate(0, 0, 1.47);
      noseCyanParts.push(cyanCheekGeo);

      // Slanted chrome-rimmed headlight bezel surround (sloped higher toward outer corner!)
      noseStainlessParts.push(
        boxPart(0.68, 0.25, 0.06, sx * 0.92, 0.57, 1.54, 0, -sx * 0.14, sx * 0.24),
      );
      // Recessed glossy black headlight housing interior
      noseBlackParts.push(
        boxPart(0.62, 0.19, 0.05, sx * 0.92, 0.57, 1.555, 0, -sx * 0.14, sx * 0.24),
      );
    }

    // --- 3d. Detailed 3D Scharfenberg Automatic Front Coupler Assembly ---
    // Heavy central cast-steel draft bar & support yoke
    noseCouplerParts.push(boxPart(0.26, 0.22, 0.52, 0, -0.46, 1.46));
    // Main sculpted mechanical coupler head housing
    noseCouplerParts.push(boxPart(0.42, 0.30, 0.26, 0, -0.46, 1.78));
    // Iconic Scharfenberg protruding conical centering pin & matching female cone socket
    noseCouplerParts.push(
      cylPart(0.032, 0.075, 0.14, 12, -0.10, -0.46, 1.96, Math.PI / 2),
    );
    noseCouplerParts.push(
      cylPart(0.075, 0.055, 0.08, 12, 0.10, -0.46, 1.92, Math.PI / 2),
    );
    // Lower rectangular electrical contact box directly underneath coupler head
    noseCouplerParts.push(boxPart(0.46, 0.16, 0.22, 0, -0.69, 1.77));
    // Twin curved braided pneumatic/electrical jumper hoses dropping from pocket into coupler
    noseCouplerParts.push(
      hosePart([-0.24, -0.14, 1.28], [-0.26, -0.44, 1.44], [-0.15, -0.46, 1.66], 0.036),
    );
    noseCouplerParts.push(
      hosePart([0.24, -0.14, 1.28], [0.26, -0.44, 1.44], [0.15, -0.46, 1.66], 0.036),
    );

    // --- 3e. Windshield Wiper Blade resting horizontally at base of front glass ---
    noseBlackParts.push(boxPart(0.95, 0.025, 0.03, 0.05, 1.00, 1.49, 0, 0, -0.05));
    noseBlackParts.push(cylPart(0.025, 0.025, 0.05, 8, -0.40, 0.99, 1.48, Math.PI / 2));

    // --- 3f. Interior Driverless Observation Console, Sealed Ceiling Coves & Passenger Barrier ---
    // Low ergonomic console cabinet (keeps panoramic view completely open above y = 0.90!)
    noseConsoleParts.push(boxPart(2.58, 0.84, 0.68, 0, 0.47, 0.86));
    // Sloped upper instrument cover cowl beneath windshield sill
    noseConsoleParts.push(boxPart(2.54, 0.09, 0.56, 0, 0.91, 1.04, 0.16));
    // Passenger brushed stainless-steel leaning handrail + posts right behind console
    noseStainlessParts.push(
      cylPart(0.022, 0.022, 2.56, 10, 0, 1.24, 0.40, 0, 0, Math.PI / 2),
    );
    noseStainlessParts.push(cylPart(0.018, 0.018, 0.42, 8, -1.22, 1.04, 0.40));
    noseStainlessParts.push(cylPart(0.018, 0.018, 0.42, 8, 1.22, 1.04, 0.40));
    noseStainlessParts.push(cylPart(0.018, 0.018, 0.42, 8, 0, 1.04, 0.40));

    // Sealed interior nose ceiling coves & header soffit (prevents any sky gap above windshield!)
    for (const sx of [-1, 1]) {
      noseInteriorParts.push(
        boxPart(coveLen + 0.12, 0.06, 1.32, sx * 0.98, 2.13, 0.64, 0, 0, -sx * coveAngle),
      );
      // Interior roof-shoulder triangular cheek seal above A-pillar
      noseInteriorParts.push(boxPart(0.55, 0.36, 1.32, sx * 1.15, 2.34, 0.64));
    }
    // Full-width interior nose upper soffit slab sealing curved spine to forehead shell
    noseInteriorParts.push(boxPart(2.76, 0.14, 1.34, 0, 2.38, 0.65));
    // Dark interior brow visor sealing windshield top edge directly to soffit
    noseBlackParts.push(boxPart(2.72, 0.28, 0.16, 0, 2.28, 1.20));

    // Nose floor & ceiling continuation
    const noseFloorGeo = trackGeo(new THREE.BoxGeometry(2.74, 0.2, 1.36)).translate(0, -0.05, 0.68);
    const noseCeilingGeo = trackGeo(
      buildCurvedCeilingSpine(1.26, 0.56, 2.275, 2.345, 8),
    ).translate(0, 0, 0.63);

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

    // Clear glass safety partition below the passenger front lean rail
    addNoseInstanced(
      trackGeo(boxPart(2.48, 0.34, 0.02, 0, 1.06, 0.40)),
      handrailGlassMat,
    );

    // Recessed dark glossy oval/pill bezel + glowing amber dot-matrix LED destination sign
    const pillRimGeo = trackGeo(new THREE.CircleGeometry(0.66, 36));
    pillRimGeo.scale(1.06, 0.25, 1);
    pillRimGeo.rotateX(-0.32);
    pillRimGeo.translate(0, 2.46, 1.245);
    addNoseInstanced(pillRimGeo, blackMaskMat);

    const pillDispGeo = trackGeo(new THREE.CircleGeometry(0.57, 36));
    pillDispGeo.scale(1.04, 0.21, 1);
    pillDispGeo.rotateX(-0.32);
    pillDispGeo.translate(0, 2.46, 1.258);
    addNoseInstanced(pillDispGeo, destDisplayMat);

    // Silver İBB emblem centered on the glossy black front mask
    const ibbPlaneGeo = trackGeo(new THREE.PlaneGeometry(0.24, 0.24));
    ibbPlaneGeo.rotateX(-0.08);
    ibbPlaneGeo.translate(0, 0.56, 1.595);
    addNoseInstanced(ibbPlaneGeo, ibbEmblemMat);

    // Lower coupler yellow warning decal strip
    const couplerWarnGeo = trackGeo(new THREE.PlaneGeometry(0.42, 0.11));
    couplerWarnGeo.translate(0, -0.69, 1.886);
    addNoseInstanced(couplerWarnGeo, couplerWarnMat);

    // M7 pink square trainset ID sticker (`15`) in upper-right windshield corner
    const numStickerGeo = trackGeo(new THREE.PlaneGeometry(0.20, 0.20));
    numStickerGeo.rotateX(-0.18);
    numStickerGeo.translate(0.92, 1.98, 1.29);
    addNoseInstanced(numStickerGeo, trainsetNumMat);

    // --- 3g. Separate Directional Headlight Main Beams, Cyan LED Brows & Inner Red Tail Lights ---
    // Circular main LED projector headlamps (outer-center of each slanted cluster)
    const mainBeamGeo = trackGeo(
      mergeAndDispose([
        cylPart(0.082, 0.082, 0.04, 16, -0.92, 0.555, 1.585, Math.PI / 2, -0.14),
        cylPart(0.082, 0.082, 0.04, 16, 0.92, 0.555, 1.585, Math.PI / 2, 0.14),
      ]),
    );
    const mainBeamMat = trackMat(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const mainBeamInst = addNoseInstanced(mainBeamGeo, mainBeamMat);

    // Thin slanted cyan/white LED brow DRL strips along top edge of each headlight housing
    const drlBrowGeo = trackGeo(
      mergeAndDispose([
        boxPart(0.60, 0.028, 0.03, -0.96, 0.66, 1.582, 0, 0.14, -0.24),
        boxPart(0.60, 0.028, 0.03, 0.96, 0.66, 1.582, 0, -0.14, 0.24),
      ]),
    );
    const drlBrowMat = trackMat(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const drlBrowInst = addNoseInstanced(drlBrowGeo, drlBrowMat);

    // Inner circular red LED tail/marker lamps (inward side of each headlight cluster)
    const tailLampGeo = trackGeo(
      mergeAndDispose([
        cylPart(0.052, 0.052, 0.04, 14, -0.71, 0.505, 1.59, Math.PI / 2, -0.14),
        cylPart(0.052, 0.052, 0.04, 14, 0.71, 0.505, 1.59, Math.PI / 2, 0.14),
      ]),
    );
    const tailLampMat = trackMat(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const tailLampInst = addNoseInstanced(tailLampGeo, tailLampMat);

    const beamOnColor = new THREE.Color(2.2, 2.35, 2.55);
    const beamOffColor = new THREE.Color(0.24, 0.28, 0.34);
    const drlOnColor = new THREE.Color(0.95, 2.05, 2.45);
    const drlOffColor = new THREE.Color(0.18, 0.24, 0.28);
    const tailOnColor = new THREE.Color(2.4, 0.18, 0.18);
    const tailOffColor = new THREE.Color(0.35, 0.06, 0.07);

    // Subtle focused headlight glow sprites (keeps turquoise cheeks & windshield view crystal clear!)
    const noseASprites: THREE.Sprite[] = [];
    const noseBSprites: THREE.Sprite[] = [];
    for (const endSign of [1, -1]) {
      for (const hx of [-0.92, 0.92]) {
        const sm = trackMat(
          new THREE.SpriteMaterial({
            map: glowTexture,
            color: endSign > 0 ? '#E4F8FF' : '#FF2E2E',
            opacity: 0.56,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
            toneMapped: false,
          }),
        );
        const sprite = new THREE.Sprite(sm);
        sprite.position.set(hx, 0.555, endSign * (TRAIN_BODY_END_Z + 1.62));
        sprite.scale.setScalar(endSign > 0 ? 0.56 : 0.40);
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
    // 5. PERSISTENT CABIN & FORWARD HEADLIGHT POINT LIGHTS (never toggled)
    // =========================================================================
    for (const lz of [-30, 0, 30]) {
      const cabinLight = new THREE.PointLight('#F4F9FF', 5.6, 20, 1.45);
      cabinLight.position.set(0, 2.08, lz);
      root.add(cabinLight);
    }
    // Single persistent forward LED headlight pool illuminating curved concrete tunnel walls ahead
    const forwardHeadlight = new THREE.PointLight('#E6F4FF', 28, 72, 1.28);
    forwardHeadlight.position.set(0, 1.55, TRAIN_NOSE_Z + 12.0);
    root.add(forwardHeadlight);

    // =========================================================================
    // 6. REALISTIC HYUNDAI ROTEM SLIDING DOORS (16 double-doors per side = 32 leaves/side)
    //    Built with real hollow window openings so passengers see cleanly through door glass!
    // =========================================================================
    // White door structural body: lower panel (y=0.05..0.96), upper header (y=1.91..1.99), narrow side stiles
    const leafWhiteGeo = trackGeo(
      mergeAndDispose([
        boxPart(0.042, 0.91, 0.69, 0, 0.505, 0),
        boxPart(0.042, 0.08, 0.69, 0, 1.95, 0),
        boxPart(0.042, 0.95, 0.11, 0, 1.435, -0.29),
        boxPart(0.042, 0.95, 0.11, 0, 1.435, 0.29),
      ]),
    );
    // Glossy black window surround frame (hollow around the 0.46 x 0.85 clear glass pane!) + lower skirt
    const leafBlackBandGeo = trackGeo(
      mergeAndDispose([
        boxPart(0.048, 0.06, 0.69, 0, 1.88, 0),
        boxPart(0.048, 0.06, 0.69, 0, 0.99, 0),
        boxPart(0.048, 0.84, 0.115, 0, 1.435, -0.288),
        boxPart(0.048, 0.84, 0.115, 0, 1.435, 0.288),
        boxPart(0.048, 0.14, 0.69, 0, 0.09, 0),
      ]),
    );
    const leafGlassGeo = trackGeo(boxPart(0.022, 0.84, 0.46, 0, 1.435, 0));
    const leafStripeGeo = trackGeo(boxPart(0.048, 0.56, 0.69, 0, 0.50, 0));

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
        openRatio: 0,
        doorColliders: [],
        collidersRemoved: false,
      };
    };

    const leftDoors = createSideDoors('left', -1);
    const rightDoors = createSideDoors('right', 1);

    const updateDoorVisuals = (sd: SideDoorsRuntime, ratio: number): void => {
      sd.openRatio = Math.max(0, Math.min(1, ratio));
      const slide = sd.openRatio * DOOR_SLIDE;
      const x = sd.xSign * 1.495;

      let idx = 0;
      for (let i = 0; i < DOOR_CENTERS_Z.length; i++) {
        const dz = DOOR_CENTERS_Z[i];
        const leafZs = [dz - 0.35 - slide, dz + 0.35 + slide];
        for (const lz of leafZs) {
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);

          dummy.position.set(x, 0, lz);
          dummy.updateMatrix();
          sd.frames.setMatrixAt(idx, dummy.matrix);
          sd.glasses.setMatrixAt(idx, dummy.matrix);

          dummy.position.set(x + sd.xSign * 0.002, 0, lz);
          dummy.updateMatrix();
          sd.blackBands.setMatrixAt(idx, dummy.matrix);
          sd.stripes.setMatrixAt(idx, dummy.matrix);

          idx++;
        }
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
        s.scale.setScalar(frontIsA ? 0.56 : 0.40);
      }
      for (const s of noseBSprites) {
        s.material.color.set(frontIsA ? '#FF2E2E' : '#E4F8FF');
        s.scale.setScalar(frontIsA ? 0.40 : 0.56);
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
            ? 'Karşı Peron: Fulya - Yıldız Mekik'
            : 'Karşı Peron: Mahmutbey Ana Hat';
        transferText = `${crossPlatformHint} · M2, Metrobüs`;
      }

      const destName = getDestinationDisplayName(info.destination);
      trainLcd.update({
        direction: info.direction,
        serviceLine: info.serviceLine,
        destinationName: destName,
        modeLabel,
        stationName: info.station.name,
        transferText,
        currentIndex: info.station.index,
      });

      const shortMode =
        info.mode === 'next' ? 'Gelecek İstasyon' : info.isTerminal ? 'Son İstasyon' : 'İstasyon';
      carEndLed.update(shortMode, info.station.name, destName);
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
      setDoorWarning,
      setHeadlightIntensity,
      isPointInside,
      isPointInDoorThreshold,
      dispose,
    };
  }
}
