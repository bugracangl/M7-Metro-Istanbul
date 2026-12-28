import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  ALIBEYKOY_STATION_INDEX,
  KAGITHANE_STATION_INDEX,
} from '../data/stations';
import {
  ROUTE_SEGMENT_LENGTH,
  VIADUCT_PORTAL_DISTANCE,
  evaluateSegmentCurvature,
  getRouteSegment,
  type RouteSegmentProfile,
} from './M7RouteCurve';
import { STATION_PORTAL_Z } from './MetroGeometry';

const RING_STEP = 4.0;
const HALF_WINDOW = 236; // Covers [-236m, +236m] symmetrically around train/station
const RING_COUNT = Math.round((HALF_WINDOW * 2) / RING_STEP) + 2; // 120 rings => 476m
const SEG_COUNT = RING_COUNT - 1;
const BODY_STRAIGHT_HALF = 45.4; // Keeps entire 90m train [-45, +45] strictly wall-clear

const RIB_SPACING = 4.0;
const SLEEPER_SPACING = 0.95;
const LIGHT_SPACING = 12.0;
const AMBER_SPACING = 24.0;
const GANTRY_SPACING = 20.0;
const PIER_SPACING = 24.0;

const MAX_RIBS = Math.ceil((HALF_WINDOW * 2 + 16) / RIB_SPACING);
const MAX_SLEEPERS = Math.ceil((HALF_WINDOW * 2 + 16) / SLEEPER_SPACING);
const MAX_LIGHTS = Math.ceil((HALF_WINDOW * 2 + 24) / LIGHT_SPACING);
const MAX_AMBER = Math.ceil((HALF_WINDOW * 2 + 32) / AMBER_SPACING);
const MAX_GANTRIES = Math.ceil((HALF_WINDOW * 2 + 24) / GANTRY_SPACING);
const MAX_PIERS = Math.ceil((HALF_WINDOW * 2 + 24) / PIER_SPACING);

// Snapped viaduct portal distance (multiple of RING_STEP so shell/viaduct cut lands cleanly on a ring)
const PORTAL_SNAP_DIST = Math.round(VIADUCT_PORTAL_DISTANCE / RING_STEP) * RING_STEP; // 176m
const PORTAL_END_SNAP =
  Math.round((ROUTE_SEGMENT_LENGTH - PORTAL_SNAP_DIST) / RING_STEP) * RING_STEP;

interface ProfilePoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  u: number;
}

interface SweptMeshRuntime {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  posAttr: THREE.BufferAttribute;
  normAttr: THREE.BufferAttribute;
  uvAttr: THREE.BufferAttribute;
  idxAttr: THREE.BufferAttribute;
  profile: readonly ProfilePoint[];
  vScale: number;
  lastIndexState: 'none' | 'all' | 'dynamic';
}

interface CurveSample {
  s: number;
  dz: number;
  x: number;
  z: number;
  yaw: number;
  cosY: number;
  sinY: number;
  viaduct: boolean;
}

interface TrackCorridor {
  group: THREE.Group;
  shell: SweptMeshRuntime;
  trackbed: SweptMeshRuntime;
  rails: SweptMeshRuntime;
  conduits: SweptMeshRuntime;
  catenary: SweptMeshRuntime;
  viaductDeck: SweptMeshRuntime;
  viaductRails: SweptMeshRuntime;
  ribs: THREE.InstancedMesh;
  sleepers: THREE.InstancedMesh;
  whiteLights: THREE.InstancedMesh;
  amberLights: THREE.InstancedMesh;
  gantries: THREE.InstancedMesh;
  piers: THREE.InstancedMesh;
  portals: [THREE.Group, THREE.Group];
  outerSign: -1 | 1;
}

function boxPart(
  sx: number,
  sy: number,
  sz: number,
  x: number,
  y: number,
  z: number,
  rotZ = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rotZ) g.rotateZ(rotZ);
  g.translate(x, y, z);
  return g;
}

function mergeAndDispose(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge tunnel geometries.');
  }
  return merged;
}

/**
 * Generates an inward-facing horseshoe TBM concrete tunnel lining profile
 * spanning from floor edges (x = ±2.52, y = -1.15) over the vaulted crown
 * (y = 4.46), plus raised concrete evacuation walkway along the outer side.
 * Deliberately omits the bottom floor segment so `trackbed` owns y = -1.15 with zero Z-fighting.
 */
function buildTunnelShellProfile(outerSign: -1 | 1): ProfilePoint[] {
  // Open horseshoe arch ordered counter-clockwise in XY (right base -> crown -> left base)
  const raw: Array<[number, number]> = [
    [2.52, -1.15],
    [2.68, 0.45],
    [2.68, 1.85],
    [2.38, 2.95],
    [1.76, 3.82],
    [0.92, 4.30],
    [0.0, 4.46],
    [-0.92, 4.30],
    [-1.76, 3.82],
    [-2.38, 2.95],
    [-2.68, 1.85],
    [-2.68, 0.45],
    [-2.52, -1.15],
  ];

  // Build non-shared strip pairs for crisp normals and clean UV wrapping
  const pts: ProfilePoint[] = [];
  let accumU = 0;
  for (let i = 0; i < raw.length; i++) {
    const [x, y] = raw[i];
    if (i > 0) {
      accumU += Math.hypot(x - raw[i - 1][0], y - raw[i - 1][1]);
    }
    const prev = raw[Math.max(0, i - 1)];
    const next = raw[Math.min(raw.length - 1, i + 1)];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const tLen = Math.hypot(tx, ty) || 1;
    // Inward normal for CCW horseshoe arch is (-ty, tx)
    const nx = -ty / tLen;
    const ny = tx / tLen;
    pts.push({ x, y, nx, ny, u: accumU * 0.25 });
  }

  // Append evacuation walkway ledge on outerSign side (sealed flush into wall at ±2.64)
  const wxInner = outerSign * 1.78;
  const wxOuter = outerSign * 2.64;
  const walkwayPts: ProfilePoint[] =
    outerSign < 0
      ? [
          // Top tread (-2.64 -> -1.78 => dx > 0 => +Y up)
          { x: wxOuter, y: -0.20, nx: 0, ny: 1, u: 0 },
          { x: wxInner, y: -0.20, nx: 0, ny: 1, u: 0.35 },
          // Inner riser (-0.20 -> -1.15 => dy < 0 => +X inward)
          { x: wxInner, y: -0.20, nx: 1, ny: 0, u: 0.35 },
          { x: wxInner, y: -1.15, nx: 1, ny: 0, u: 0.7 },
        ]
      : [
          // Inner riser (-1.15 -> -0.20 => dy > 0 => -X inward)
          { x: wxInner, y: -1.15, nx: -1, ny: 0, u: 0 },
          { x: wxInner, y: -0.20, nx: -1, ny: 0, u: 0.35 },
          // Top tread (+1.78 -> +2.64 => dx > 0 => +Y up)
          { x: wxInner, y: -0.20, nx: 0, ny: 1, u: 0.35 },
          { x: wxOuter, y: -0.20, nx: 0, ny: 1, u: 0.7 },
        ];

  return [...pts, ...walkwayPts];
}

function buildTrackbedProfile(): ProfilePoint[] {
  return [
    { x: -2.55, y: -1.15, nx: 0, ny: 1, u: 0 },
    { x: 2.55, y: -1.15, nx: 0, ny: 1, u: 1.5 },
  ];
}

/**
 * Dual standard-gauge steel rails (±0.7175m, top at y = -0.89m) rendered as
 * 3 visible faces (left flank, running crown, right flank) per rail.
 */
function buildRailsProfile(): ProfilePoint[] {
  const pts: ProfilePoint[] = [];
  const halfW = 0.038;
  const yBot = -1.03;
  const yTop = -0.89;
  for (const rx of [-0.7175, 0.7175]) {
    pts.push(
      { x: rx - halfW, y: yBot, nx: -1, ny: 0, u: 0 },
      { x: rx - halfW, y: yTop, nx: -0.5, ny: 0.86, u: 0.2 },
      { x: rx + halfW, y: yTop, nx: 0.5, ny: 0.86, u: 0.5 },
      { x: rx + halfW, y: yBot, nx: 1, ny: 0, u: 0.7 },
    );
  }
  return pts;
}

/**
 * Side cable conduits (3 stacked trays on outer wall, 1 feeder on inner wall)
 * + evacuation walkway safety handrail, with consistent (-dy, +dx) outward winding.
 */
function buildConduitsProfile(outerSign: -1 | 1): ProfilePoint[] {
  const pts: ProfilePoint[] = [];
  const addRibbon = (cx: number, cy: number, halfW: number, halfH: number) => {
    if (cx < 0) {
      // Left wall: top (+Y) then inward right face (+X)
      pts.push(
        { x: cx - halfW, y: cy + halfH, nx: 0, ny: 1, u: 0 },
        { x: cx + halfW, y: cy + halfH, nx: 0.7, ny: 0.7, u: 0.4 },
        { x: cx + halfW, y: cy - halfH, nx: 1, ny: 0, u: 0.8 },
      );
    } else {
      // Right wall: inward left face (-X) then top (+Y)
      pts.push(
        { x: cx - halfW, y: cy - halfH, nx: -1, ny: 0, u: 0 },
        { x: cx - halfW, y: cy + halfH, nx: -0.7, ny: 0.7, u: 0.4 },
        { x: cx + halfW, y: cy + halfH, nx: 0, ny: 1, u: 0.8 },
      );
    }
  };
  // 3 stacked cable conduits along outer wall
  addRibbon(outerSign * 2.28, 0.90, 0.14, 0.045);
  addRibbon(outerSign * 2.28, 1.26, 0.14, 0.045);
  addRibbon(outerSign * 2.28, 1.62, 0.14, 0.045);
  // 1 power conduit along inner wall
  addRibbon(-outerSign * 2.28, 1.56, 0.14, 0.045);
  // Evacuation walkway tubular steel handrail
  addRibbon(outerSign * 2.38, 0.78, 0.03, 0.03);
  return pts;
}

/** Overhead copper catenary contact wire (y = 3.78) + messenger wire (y = 4.15). */
function buildCatenaryProfile(): ProfilePoint[] {
  return [
    { x: 0.025, y: 3.78, nx: 0, ny: -1, u: 0 },
    { x: -0.025, y: 3.78, nx: 0, ny: -1, u: 1 },
    { x: 0.022, y: 4.15, nx: 0, ny: -1, u: 0 },
    { x: -0.022, y: 4.15, nx: 0, ny: -1, u: 1 },
  ];
}

/**
 * Open-air elevated viaduct precast box-girder deck + sculpted left & right
 * concrete safety parapets (all faces wound outward with (-dy, +dx)).
 */
function buildViaductDeckProfile(): ProfilePoint[] {
  const pts: ProfilePoint[] = [];
  const addPoly = (poly: Array<[number, number, number, number]>) => {
    for (let i = 0; i < poly.length; i++) {
      const [x, y, nx, ny] = poly[i];
      pts.push({ x, y, nx, ny, u: i * 0.35 });
    }
  };
  // Left concrete parapet: outer fascia (-X), top coping (+Y), inner face (+X)
  addPoly([
    [-2.82, -2.05, -1, 0],
    [-2.82, 0.22, -1, 0],
    [-2.82, 0.22, 0, 1],
    [-2.42, 0.22, 0, 1],
    [-2.42, 0.22, 1, 0],
    [-2.42, -1.15, 1, 0],
  ]);
  // Right concrete parapet: inner face (-X), top coping (+Y), outer fascia (+X)
  addPoly([
    [2.42, -1.15, -1, 0],
    [2.42, 0.22, -1, 0],
    [2.42, 0.22, 0, 1],
    [2.82, 0.22, 0, 1],
    [2.82, 0.22, 1, 0],
    [2.82, -2.05, 1, 0],
  ]);
  // Underside viaduct girder soffit (-Y)
  addPoly([
    [2.82, -2.05, 0, -1],
    [-2.82, -2.05, 0, -1],
  ]);
  return pts;
}

/** Brushed steel twin safety guardrails running atop both concrete viaduct parapets. */
function buildViaductGuardrailProfile(): ProfilePoint[] {
  const pts: ProfilePoint[] = [];
  for (const sx of [-2.62, 2.62]) {
    for (const ry of [0.64, 1.04]) {
      // Full 3-face box rail (left -X, top +Y, right +X) visible from both train & outside
      pts.push(
        { x: sx - 0.03, y: ry - 0.03, nx: -1, ny: 0, u: 0 },
        { x: sx - 0.03, y: ry + 0.03, nx: -0.5, ny: 0.86, u: 0.3 },
        { x: sx + 0.03, y: ry + 0.03, nx: 0.5, ny: 0.86, u: 0.6 },
        { x: sx + 0.03, y: ry - 0.03, nx: 1, ny: 0, u: 0.9 },
      );
    }
  }
  return pts;
}

/**
 * Creates a procedural weathered TBM concrete lining texture with segmental ring
 * joints and subtle longitudinal bolt seams.
 */
function createTunnelConcreteTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const col = document.createElement('canvas');
  col.width = size;
  col.height = size;
  const cc = col.getContext('2d')!;

  const bmp = document.createElement('canvas');
  bmp.width = size;
  bmp.height = size;
  const bc = bmp.getContext('2d')!;

  cc.fillStyle = '#404650';
  cc.fillRect(0, 0, size, size);
  bc.fillStyle = '#909090';
  bc.fillRect(0, 0, size, size);

  // Subtle concrete panel shading bands
  const ringStep = 128;
  for (let y = 0; y < size; y += ringStep) {
    const grad = cc.createLinearGradient(0, y, 0, y + ringStep);
    grad.addColorStop(0, '#363C45');
    grad.addColorStop(0.15, '#464D58');
    grad.addColorStop(0.85, '#3E454F');
    grad.addColorStop(1, '#30363E');
    cc.fillStyle = grad;
    cc.fillRect(0, y, size, ringStep);
  }

  // Deterministic concrete aggregate & weathered moisture streaks
  let seed = 8291;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 4800; i++) {
    const x = Math.floor(rand() * size);
    const y = Math.floor(rand() * size);
    const v = rand();
    const s = v > 0.82 ? 3 : 2;
    cc.fillStyle = v > 0.55 ? 'rgba(130,140,152,0.10)' : 'rgba(14,17,22,0.16)';
    cc.fillRect(x, y, s, s);
    bc.fillStyle = v > 0.5 ? 'rgba(190,190,190,0.18)' : 'rgba(70,70,70,0.18)';
    bc.fillRect(x, y, s, s);
  }

  // Circumferential precast TBM ring joints & staggered block seams
  cc.strokeStyle = '#1D2128';
  cc.lineWidth = 4;
  bc.strokeStyle = '#1A1A1A';
  bc.lineWidth = 5;
  for (let y = 0; y < size; y += ringStep) {
    cc.beginPath();
    cc.moveTo(0, y);
    cc.lineTo(size, y);
    cc.stroke();
    bc.beginPath();
    bc.moveTo(0, y);
    bc.lineTo(size, y);
    bc.stroke();

    const offset = (y / ringStep) % 2 === 0 ? 0 : 64;
    for (let x = offset; x < size; x += 128) {
      cc.beginPath();
      cc.moveTo(x, y);
      cc.lineTo(x, y + ringStep);
      cc.stroke();
      bc.beginPath();
      bc.moveTo(x, y);
      bc.lineTo(x, y + ringStep);
      bc.stroke();

      // Precast bolt pocket indentation
      cc.fillStyle = '#252A32';
      cc.fillRect(x + 56, y + 54, 14, 18);
      bc.fillStyle = '#242424';
      bc.fillRect(x + 56, y + 54, 14, 18);
    }
  }

  const map = new THREE.CanvasTexture(col);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;

  const bumpMap = new THREE.CanvasTexture(bmp);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;

  return { map, bumpMap };
}

/**
 * Builds a realistic curved concrete arch rib matching the horseshoe tunnel shell.
 */
function buildArchRibGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const archPts: Array<[number, number]> = [
    [-2.54, -1.10],
    [-2.54, 0.45],
    [-2.54, 1.85],
    [-2.24, 2.88],
    [-1.65, 3.70],
    [-0.86, 4.16],
    [0.0, 4.30],
    [0.86, 4.16],
    [1.65, 3.70],
    [2.24, 2.88],
    [2.54, 1.85],
    [2.54, 0.45],
    [2.54, -1.10],
  ];
  for (let i = 0; i < archPts.length - 1; i++) {
    const [x1, y1] = archPts[i];
    const [x2, y2] = archPts[i + 1];
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const len = Math.hypot(x2 - x1, y2 - y1) + 0.08;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    parts.push(boxPart(len, 0.20, 0.34, mx, my, 0, angle));
  }
  return mergeAndDispose(parts);
}

/**
 * Builds an overhead galvanized-steel catenary portal gantry for open-air viaduct spans.
 */
function buildViaductGantryGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    // Left & right steel H-posts mounted on viaduct parapet copings
    boxPart(0.18, 4.85, 0.18, -2.62, 2.25, 0),
    boxPart(0.18, 4.85, 0.18, 2.62, 2.25, 0),
    // Top horizontal steel cross-beam
    boxPart(5.6, 0.24, 0.2, 0, 4.60, 0),
    // Diagonal knee braces
    boxPart(0.95, 0.12, 0.12, -2.22, 4.22, 0, 0.72),
    boxPart(0.95, 0.12, 0.12, 2.22, 4.22, 0, -0.72),
    // Center catenary insulator drop bracket (meets messenger y=4.15 & contact y=3.78)
    boxPart(0.1, 0.78, 0.1, 0, 4.20, 0),
    boxPart(0.55, 0.06, 0.08, 0, 3.84, 0),
  ];
  return mergeAndDispose(parts);
}

/**
 * Builds a monumental precast concrete tunnel portal headwall where the track
 * transitions between dark underground tunnel and open-air elevated viaduct.
 */
function createPortalHeadwall(
  concreteMat: THREE.Material,
  darkTrimMat: THREE.Material,
  hazardMat: THREE.Material,
  geometries: THREE.BufferGeometry[],
  outerSign: -1 | 1,
): THREE.Group {
  const group = new THREE.Group();
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };

  // Left & right massive concrete portal buttresses + top lintel brow + outer embankment wing only
  // (keeps inner center median between parallel ±7.1m tracks completely overlap-free!)
  const concreteGeo = trackGeo(
    mergeAndDispose([
      boxPart(2.2, 7.4, 2.2, -3.75, 2.55, 0),
      boxPart(2.2, 7.4, 2.2, 3.75, 2.55, 0),
      boxPart(9.7, 2.25, 2.4, 0, 5.45, 0),
      // Top concrete parapet cornice cap
      boxPart(10.2, 0.35, 2.75, 0, 6.72, 0),
      // Outer retaining embankment wing (never crosses center median toward parallel track)
      boxPart(3.4, 5.2, 1.2, outerSign * 6.2, 1.45, -0.35),
      // Compact inner transition shoulder stopping cleanly at ±5.85m (< 7.10m track spacing)
      boxPart(1.1, 4.8, 1.2, -outerSign * 5.3, 1.3, -0.35),
    ]),
  );
  group.add(new THREE.Mesh(concreteGeo, concreteMat));

  // Dark recessed inner throat collar framing the tunnel mouth cleanly
  const throatGeo = trackGeo(
    mergeAndDispose([
      boxPart(0.35, 5.8, 2.35, -2.55, 1.72, 0),
      boxPart(0.35, 5.8, 2.35, 2.55, 1.72, 0),
      boxPart(5.45, 0.45, 2.35, 0, 4.46, 0),
    ]),
  );
  group.add(new THREE.Mesh(throatGeo, darkTrimMat));

  // High-visibility amber-yellow portal clearance markers flanking the mouth
  const hazardGeo = trackGeo(
    mergeAndDispose([
      boxPart(0.22, 1.5, 0.08, -2.82, 1.45, 1.16),
      boxPart(0.22, 1.5, 0.08, 2.82, 1.45, 1.16),
      boxPart(0.22, 1.5, 0.08, -2.82, 1.45, -1.16),
      boxPart(0.22, 1.5, 0.08, 2.82, 1.45, -1.16),
    ]),
  );
  group.add(new THREE.Mesh(hazardGeo, hazardMat));

  group.visible = false;
  return group;
}

export class TunnelSystem {
  private readonly corridors: TrackCorridor[] = [];
  private readonly planeMin = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private readonly planeMax = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  // Reusable per-frame curve sample buffer & scratch pose (zero GC allocations during ride)
  private readonly samples: CurveSample[] = Array.from({ length: RING_COUNT }, () => ({
    s: 0,
    dz: 0,
    x: 0,
    z: 0,
    yaw: 0,
    cosY: 1,
    sinY: 0,
    viaduct: false,
  }));
  private readonly dummy = new THREE.Object3D();
  private readonly scratchPose = { x: 0, z: 0, yaw: 0, cosY: 1, sinY: 0, viaduct: false };
  private readonly portalTransitions: Array<{ s: number; flipY: boolean }> = [];

  // Track & route state
  private trackXs: readonly number[] = [-7.1, 7.1];
  private activeTrackX = -7.1;
  private mode: 'station' | 'ride' = 'station';
  private stationIndex = 10;
  private rideSegmentIndex = 10;
  private rideSCanon = 0;
  private lastBuildKey = '';
  private currentCurvature = 0;
  private readonly scratchApproachPose = { dx: 0, z: 0, yaw: 0 };
  private readonly scratchCurveSpan = { sRef: 0, sSnap: 0 };

  // Shared materials
  private readonly concreteMat: THREE.MeshStandardMaterial;
  private readonly trackbedMat: THREE.MeshStandardMaterial;
  private readonly ribMat: THREE.MeshStandardMaterial;
  private readonly steelMat: THREE.MeshStandardMaterial;
  private readonly sleeperMat: THREE.MeshStandardMaterial;
  private readonly trayMat: THREE.MeshStandardMaterial;
  private readonly catenaryMat: THREE.MeshStandardMaterial;
  private readonly whiteLightMat: THREE.MeshStandardMaterial;
  private readonly amberLightMat: THREE.MeshStandardMaterial;
  private readonly viaductConcreteMat: THREE.MeshStandardMaterial;
  private readonly viaductSteelMat: THREE.MeshStandardMaterial;
  private readonly portalDarkMat: THREE.MeshStandardMaterial;
  private readonly portalHazardMat: THREE.MeshStandardMaterial;

  // Shared instanced geometries
  private readonly ribGeo: THREE.BufferGeometry;
  private readonly sleeperGeo: THREE.BufferGeometry;
  private readonly whiteLightGeo: THREE.BufferGeometry;
  private readonly amberLightGeo: THREE.BufferGeometry;
  private readonly gantryGeo: THREE.BufferGeometry;
  private readonly pierGeo: THREE.BufferGeometry;

  constructor(private readonly scene: THREE.Scene) {
    const clippingPlanes = [this.planeMin, this.planeMax];

    const concreteTex = createTunnelConcreteTextures();
    this.textures.push(concreteTex.map, concreteTex.bumpMap);

    this.concreteMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: concreteTex.map,
        bumpMap: concreteTex.bumpMap,
        bumpScale: 0.035,
        color: '#7A8390',
        emissive: '#141C27',
        emissiveIntensity: 0.48,
        roughness: 0.88,
        metalness: 0.05,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.trackbedMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3B424C',
        emissive: '#0C1118',
        emissiveIntensity: 0.35,
        roughness: 0.92,
        metalness: 0.04,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.ribMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#373E49',
        emissive: '#101620',
        emissiveIntensity: 0.42,
        roughness: 0.86,
        metalness: 0.08,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.steelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#9BA5B4',
        roughness: 0.28,
        metalness: 0.88,
        envMapIntensity: 1.2,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.sleeperMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#565C65',
        roughness: 0.92,
        metalness: 0.04,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.trayMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#4F5763',
        roughness: 0.58,
        metalness: 0.52,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.catenaryMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#C27E3E',
        roughness: 0.36,
        metalness: 0.84,
        side: THREE.DoubleSide,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.whiteLightMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#FFFFFF',
        emissive: '#DCEEFF',
        emissiveIntensity: 2.5,
        roughness: 0.18,
        metalness: 0.0,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.amberLightMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#FFE0B0',
        emissive: '#FF9E2C',
        emissiveIntensity: 2.35,
        roughness: 0.2,
        metalness: 0.0,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.viaductConcreteMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#AEB5BE',
        roughness: 0.84,
        metalness: 0.05,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.viaductSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#B8C2CE',
        roughness: 0.32,
        metalness: 0.82,
        envMapIntensity: 1.15,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    this.portalDarkMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#22272F',
        roughness: 0.88,
        metalness: 0.08,
      }),
    );

    this.portalHazardMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#E5B82E',
        emissive: '#E5B82E',
        emissiveIntensity: 0.32,
        roughness: 0.45,
        metalness: 0.1,
      }),
    );

    this.ribGeo = this.trackGeo(buildArchRibGeometry());
    this.sleeperGeo = this.trackGeo(new THREE.BoxGeometry(2.2, 0.14, 0.24));
    this.whiteLightGeo = this.trackGeo(new THREE.BoxGeometry(0.11, 0.10, 1.35));
    this.amberLightGeo = this.trackGeo(new THREE.BoxGeometry(0.09, 0.14, 0.42));
    this.gantryGeo = this.trackGeo(buildViaductGantryGeometry());
    this.pierGeo = this.trackGeo(
      mergeAndDispose([
        boxPart(2.2, 9.2, 1.65, 0, -6.6, 0),
        boxPart(4.8, 0.85, 1.85, 0, -2.35, 0),
      ]),
    );

    // Pre-allocate 2 full track corridors (index 0: left/negative X track, index 1: right/positive X track)
    this.corridors.push(this.createCorridor(0, -1));
    this.corridors.push(this.createCorridor(1, 1));

    this.setStationHole(0);
    this.rebuildCorridors();
  }

  public configure(trackXs: readonly number[], stationIndex?: number, activeTrackX?: number): void {
    this.trackXs = trackXs;
    if (stationIndex !== undefined) {
      this.stationIndex = stationIndex;
    }
    if (activeTrackX !== undefined) {
      this.activeTrackX = activeTrackX;
    } else if (trackXs.length > 0 && !trackXs.includes(this.activeTrackX)) {
      this.activeTrackX = trackXs[0];
    }
    this.lastBuildKey = '';
    this.rebuildCorridors();
  }

  public setStationMode(
    stationIndex: number,
    trackXs: readonly number[],
    activeTrackX?: number,
  ): void {
    this.mode = 'station';
    this.stationIndex = stationIndex;
    this.trackXs = trackXs;
    this.activeTrackX =
      activeTrackX !== undefined ? activeTrackX : (trackXs[0] ?? -7.1);
    this.currentCurvature = 0;
    this.lastBuildKey = '';
    this.rebuildCorridors();
  }

  public setRideProgress(
    segmentIndex: number,
    sCanonTrain: number,
    activeTrackX: number,
    trackXs: readonly number[],
  ): void {
    this.mode = 'ride';
    this.rideSegmentIndex = segmentIndex;
    this.rideSCanon = sCanonTrain;
    this.activeTrackX = activeTrackX;
    this.trackXs = trackXs;
    this.rebuildCorridors();
  }

  /** Legacy compatibility wrapper (no-op when driven by setRideProgress). */
  public setScroll(_offsetZ: number): void {
    // Driven deterministically via setRideProgress() along the curved spline.
  }

  public getCurrentCurvature(): number {
    return this.currentCurvature;
  }

  public isTrainOnViaduct(): boolean {
    return this.getOutdoorFactor() > 0.5;
  }

  /**
   * Returns exact target outdoor daylight factor (`0.0` = underground tunnel/station,
   * `1.0` = open-air viaduct or viaduct station) driven directly by portal coordinates.
   */
  public getOutdoorFactor(): number {
    if (this.mode === 'station') {
      return this.stationIndex === KAGITHANE_STATION_INDEX ||
        this.stationIndex === ALIBEYKOY_STATION_INDEX
        ? 1
        : 0;
    }

    const seg = getRouteSegment(this.rideSegmentIndex);
    if (!seg) return 0;

    let factor = 0;
    if (seg.startViaductM > 0) {
      const startOut = 1 - THREE.MathUtils.smoothstep(
        this.rideSCanon,
        PORTAL_SNAP_DIST - 14,
        PORTAL_SNAP_DIST + 6,
      );
      if (startOut > factor) factor = startOut;
    }
    if (seg.endViaductM > 0) {
      const endOut = THREE.MathUtils.smoothstep(
        this.rideSCanon,
        PORTAL_END_SNAP - 6,
        PORTAL_END_SNAP + 14,
      );
      if (endOut > factor) factor = endOut;
    }
    return factor;
  }

  /**
   * Evaluates the curved track centerline relative to a docked station center
   * at distance `zOffset` (meters, positive = +Z Mahmutbey side, negative = -Z Yıldız side).
   * Strictly `(0, zOffset, 0)` inside the straight station/portal apron `|zOffset| <= 72m`.
   */
  public sampleStationApproachPose(
    stationIndex: number,
    zOffset: number,
  ): { dx: number; z: number; yaw: number } {
    if (Math.abs(zOffset) <= 72) {
      this.scratchApproachPose.dx = 0;
      this.scratchApproachPose.z = zOffset;
      this.scratchApproachPose.yaw = 0;
      return this.scratchApproachPose;
    }
    const sign = zOffset >= 0 ? 1 : -1;
    const seg = getRouteSegment(sign > 0 ? stationIndex : stationIndex - 1);
    if (!seg) {
      this.scratchApproachPose.dx = 0;
      this.scratchApproachPose.z = zOffset;
      this.scratchApproachPose.yaw = 0;
      return this.scratchApproachPose;
    }

    const step = 4.0;
    let curD = 72;
    const targetD = Math.abs(zOffset);
    let x = 0;
    let z = sign * curD;
    let theta = 0;

    while (curD < targetD - 1e-4) {
      const ds = Math.min(step, targetD - curD);
      const midD = curD + ds * 0.5;
      const sCanon = sign > 0 ? midD : ROUTE_SEGMENT_LENGTH - midD;
      const kappa = evaluateSegmentCurvature(seg, sCanon);
      const thetaMid = theta + 0.5 * sign * kappa * ds;
      x += sign * Math.sin(thetaMid) * ds;
      z += sign * Math.cos(thetaMid) * ds;
      theta += sign * kappa * ds;
      curD += ds;
    }

    this.scratchApproachPose.dx = x;
    this.scratchApproachPose.z = z;
    this.scratchApproachPose.yaw = theta;
    return this.scratchApproachPose;
  }

  public setStationHole(centerZ: number | null): void {
    if (centerZ === null) {
      this.planeMin.constant = 1e6;
      this.planeMax.constant = -(1e6 + 1);
      return;
    }
    const zMin = centerZ - STATION_PORTAL_Z;
    const zMax = centerZ + STATION_PORTAL_Z;
    this.planeMin.constant = zMin;
    this.planeMax.constant = -zMax;
  }

  public dispose(): void {
    for (const c of this.corridors) {
      this.scene.remove(c.group);
      c.ribs.dispose();
      c.sleepers.dispose();
      c.whiteLights.dispose();
      c.amberLights.dispose();
      c.gantries.dispose();
      c.piers.dispose();
    }
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
  }

  private createSweptMesh(
    profile: readonly ProfilePoint[],
    material: THREE.Material,
    vScale: number,
  ): SweptMeshRuntime {
    const pCount = profile.length;
    const vertCount = RING_COUNT * pCount;
    const maxQuadCount = SEG_COUNT * (pCount - 1);

    const posArr = new Float32Array(vertCount * 3);
    const normArr = new Float32Array(vertCount * 3);
    const uvArr = new Float32Array(vertCount * 2);
    const idxArr = new Uint16Array(maxQuadCount * 6);

    const geometry = this.trackGeo(new THREE.BufferGeometry());
    const posAttr = new THREE.BufferAttribute(posArr, 3);
    const normAttr = new THREE.BufferAttribute(normArr, 3);
    const uvAttr = new THREE.BufferAttribute(uvArr, 2);
    const idxAttr = new THREE.BufferAttribute(idxArr, 1);

    posAttr.setUsage(THREE.DynamicDrawUsage);
    normAttr.setUsage(THREE.DynamicDrawUsage);
    uvAttr.setUsage(THREE.DynamicDrawUsage);
    idxAttr.setUsage(THREE.DynamicDrawUsage);

    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('normal', normAttr);
    geometry.setAttribute('uv', uvAttr);
    geometry.setIndex(idxAttr);
    geometry.setDrawRange(0, 0);

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;

    return {
      mesh,
      geometry,
      posAttr,
      normAttr,
      uvAttr,
      idxAttr,
      profile,
      vScale,
      lastIndexState: 'none',
    };
  }

  private createCorridor(index: number, outerSign: -1 | 1): TrackCorridor {
    const group = new THREE.Group();
    group.name = `curved-tunnel-corridor-${index}`;

    const shell = this.createSweptMesh(
      buildTunnelShellProfile(outerSign),
      this.concreteMat,
      0.16,
    );
    const trackbed = this.createSweptMesh(buildTrackbedProfile(), this.trackbedMat, 0.25);
    const rails = this.createSweptMesh(buildRailsProfile(), this.steelMat, 0.5);
    const conduits = this.createSweptMesh(
      buildConduitsProfile(outerSign),
      this.trayMat,
      0.25,
    );
    const catenary = this.createSweptMesh(buildCatenaryProfile(), this.catenaryMat, 0.25);
    const viaductDeck = this.createSweptMesh(
      buildViaductDeckProfile(),
      this.viaductConcreteMat,
      0.15,
    );
    const viaductRails = this.createSweptMesh(
      buildViaductGuardrailProfile(),
      this.viaductSteelMat,
      0.25,
    );

    const ribs = new THREE.InstancedMesh(this.ribGeo, this.ribMat, MAX_RIBS);
    const sleepers = new THREE.InstancedMesh(this.sleeperGeo, this.sleeperMat, MAX_SLEEPERS);
    const whiteLights = new THREE.InstancedMesh(
      this.whiteLightGeo,
      this.whiteLightMat,
      MAX_LIGHTS,
    );
    const amberLights = new THREE.InstancedMesh(
      this.amberLightGeo,
      this.amberLightMat,
      MAX_AMBER,
    );
    const gantries = new THREE.InstancedMesh(
      this.gantryGeo,
      this.viaductSteelMat,
      MAX_GANTRIES,
    );
    const piers = new THREE.InstancedMesh(this.pierGeo, this.viaductConcreteMat, MAX_PIERS);

    for (const inst of [ribs, sleepers, whiteLights, amberLights, gantries, piers]) {
      inst.frustumCulled = false;
      inst.count = 0;
    }

    const portal0 = createPortalHeadwall(
      this.viaductConcreteMat,
      this.portalDarkMat,
      this.portalHazardMat,
      this.geometries,
      outerSign,
    );
    const portal1 = createPortalHeadwall(
      this.viaductConcreteMat,
      this.portalDarkMat,
      this.portalHazardMat,
      this.geometries,
      -outerSign as -1 | 1, // portal1 is rotated 180° around Y so -outerSign lands on world outerSign!
    );

    group.add(
      shell.mesh,
      trackbed.mesh,
      rails.mesh,
      conduits.mesh,
      catenary.mesh,
      viaductDeck.mesh,
      viaductRails.mesh,
      ribs,
      sleepers,
      whiteLights,
      amberLights,
      gantries,
      piers,
      portal0,
      portal1,
    );

    this.scene.add(group);

    return {
      group,
      shell,
      trackbed,
      rails,
      conduits,
      catenary,
      viaductDeck,
      viaductRails,
      ribs,
      sleepers,
      whiteLights,
      amberLights,
      gantries,
      piers,
      portals: [portal0, portal1],
      outerSign,
    };
  }

  private isSegmentViaduct(seg: RouteSegmentProfile | null, sCanon: number): boolean {
    if (!seg) return false;
    if (seg.startViaductM > 0 && sCanon <= PORTAL_SNAP_DIST) return true;
    if (seg.endViaductM > 0 && sCanon >= PORTAL_END_SNAP) return true;
    return false;
  }

  private sampleCurvatureAt(dz: number): number {
    if (this.mode === 'station') {
      if (Math.abs(dz) <= 72) return 0;
      if (dz > 0) {
        const seg = getRouteSegment(this.stationIndex);
        return evaluateSegmentCurvature(seg, dz);
      }
      const seg = getRouteSegment(this.stationIndex - 1);
      return evaluateSegmentCurvature(seg, ROUTE_SEGMENT_LENGTH + dz);
    }

    const sCanon = this.rideSCanon + dz;
    if (sCanon <= 0 || sCanon >= ROUTE_SEGMENT_LENGTH) return 0;
    const seg = getRouteSegment(this.rideSegmentIndex);
    return evaluateSegmentCurvature(seg, sCanon);
  }

  private isViaductAt(dz: number): boolean {
    if (this.mode === 'station') {
      if (
        this.stationIndex === KAGITHANE_STATION_INDEX ||
        this.stationIndex === ALIBEYKOY_STATION_INDEX
      ) {
        return Math.abs(dz) <= PORTAL_SNAP_DIST;
      }
      return false;
    }

    const sCanon = this.rideSCanon + dz;
    const seg = getRouteSegment(this.rideSegmentIndex);
    if (!seg) return false;
    if (sCanon < 0) return seg.startViaductM > 0;
    if (sCanon > ROUTE_SEGMENT_LENGTH) return seg.endViaductM > 0;
    return this.isSegmentViaduct(seg, sCanon);
  }

  /**
   * Computes the exact dual-end Frenet curve centerline across the sliding window
   * `[-236m, +236m]` anchored to multiples of `RING_STEP = 4m` in world arc-length.
   * Inside `|dz| <= BODY_STRAIGHT_HALF`, the corridor stays strictly straight so
   * the 4-car walkable train never clips tunnel walls; ahead and behind the noses
   * it integrates exact RK2 curved coordinates `(x, z, yaw)`.
   */
  private computeCurveSamples(): { sRef: number; sSnap: number } {
    const sRef = this.mode === 'station' ? 0 : this.rideSCanon;
    const sSnap = Math.floor((sRef - HALF_WINDOW) / RING_STEP) * RING_STEP;

    // Track current curvature at the front/center of the train for subtle ride feel
    this.currentCurvature = this.mode === 'ride' ? this.sampleCurvatureAt(0) : 0;

    // Fill canonical arc-length & viaduct flags first
    let firstFwdIdx = RING_COUNT;
    let lastBackIdx = -1;

    for (let i = 0; i < RING_COUNT; i++) {
      const s = sSnap + i * RING_STEP;
      const dz = s - sRef;
      const sample = this.samples[i];
      sample.s = s;
      sample.dz = dz;
      sample.viaduct = this.isViaductAt(dz);

      if (Math.abs(dz) <= BODY_STRAIGHT_HALF) {
        sample.x = 0;
        sample.z = dz;
        sample.yaw = 0;
        sample.cosY = 1;
        sample.sinY = 0;
      }
      if (dz > BODY_STRAIGHT_HALF && firstFwdIdx === RING_COUNT) {
        firstFwdIdx = i;
      }
      if (dz < -BODY_STRAIGHT_HALF) {
        lastBackIdx = i;
      }
    }

    // Forward RK2 integration from dz = +BODY_STRAIGHT_HALF outward into +Z
    if (firstFwdIdx < RING_COUNT) {
      let curDz = BODY_STRAIGHT_HALF;
      let cx = 0;
      let cz = BODY_STRAIGHT_HALF;
      let theta = 0;

      for (let i = firstFwdIdx; i < RING_COUNT; i++) {
        const sample = this.samples[i];
        const ds = sample.dz - curDz;
        const midDz = curDz + ds * 0.5;
        const kappa = this.sampleCurvatureAt(midDz);
        const thetaMid = theta + 0.5 * kappa * ds;
        cx += Math.sin(thetaMid) * ds;
        cz += Math.cos(thetaMid) * ds;
        theta += kappa * ds;
        curDz = sample.dz;

        sample.x = cx;
        sample.z = cz;
        sample.yaw = theta;
        sample.cosY = Math.cos(theta);
        sample.sinY = Math.sin(theta);
      }
    }

    // Backward RK2 integration from dz = -BODY_STRAIGHT_HALF outward into -Z
    if (lastBackIdx >= 0) {
      let curDz = -BODY_STRAIGHT_HALF;
      let cx = 0;
      let cz = -BODY_STRAIGHT_HALF;
      let theta = 0;

      for (let i = lastBackIdx; i >= 0; i--) {
        const sample = this.samples[i];
        const ds = curDz - sample.dz; // positive step magnitude going backward
        const midDz = curDz - ds * 0.5;
        const kappa = this.sampleCurvatureAt(midDz);
        const thetaMid = theta - 0.5 * kappa * ds;
        cx -= Math.sin(thetaMid) * ds;
        cz -= Math.cos(thetaMid) * ds;
        theta -= kappa * ds;
        curDz = sample.dz;

        sample.x = cx;
        sample.z = cz;
        sample.yaw = theta;
        sample.cosY = Math.cos(theta);
        sample.sinY = Math.sin(theta);
      }
    }

    this.scratchCurveSpan.sRef = sRef;
    this.scratchCurveSpan.sSnap = sSnap;
    return this.scratchCurveSpan;
  }

  /**
   * Interpolates exact curved world pose at arbitrary canonical coordinate `sTarget`
   * inside the computed ring window.
   */
  private interpolatePoseAtS(
    sTarget: number,
    sSnap: number,
    lateralOffset: number,
    out: { x: number; z: number; yaw: number; cosY: number; sinY: number; viaduct: boolean },
  ): boolean {
    const fIdx = (sTarget - sSnap) / RING_STEP;
    if (fIdx < 0 || fIdx >= RING_COUNT - 1) return false;
    const i0 = Math.floor(fIdx);
    const t = fIdx - i0;
    const a = this.samples[i0];
    const b = this.samples[i0 + 1];

    const cx = a.x + (b.x - a.x) * t;
    const cz = a.z + (b.z - a.z) * t;
    const yaw = a.yaw + (b.yaw - a.yaw) * t;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    out.x = this.activeTrackX + cx + lateralOffset * cosY;
    out.z = cz - lateralOffset * sinY;
    out.yaw = yaw;
    out.cosY = cosY;
    out.sinY = sinY;
    out.viaduct = t < 0.5 ? a.viaduct : b.viaduct;
    return true;
  }

  private updateSweptMesh(
    swept: SweptMeshRuntime,
    lateralOffset: number,
    modeFilter: 'all' | 'tunnel' | 'viaduct',
    stripBreaks: readonly number[],
    hasMixedViaduct: boolean,
  ): void {
    // Fast skip: if purely underground and this is a viaduct-only mesh, zero draw range without touching GPU buffers
    if (modeFilter === 'viaduct' && !hasMixedViaduct) {
      if (swept.lastIndexState !== 'none') {
        swept.geometry.setDrawRange(0, 0);
        swept.lastIndexState = 'none';
      }
      return;
    }

    const pos = swept.posAttr.array as Float32Array;
    const norm = swept.normAttr.array as Float32Array;
    const uv = swept.uvAttr.array as Float32Array;
    const idx = swept.idxAttr.array as Uint16Array;

    const prof = swept.profile;
    const pCount = prof.length;
    const vScale = swept.vScale;

    for (let r = 0; r < RING_COUNT; r++) {
      const samp = this.samples[r];
      const baseX = this.activeTrackX + samp.x + lateralOffset * samp.cosY;
      const baseZ = samp.z - lateralOffset * samp.sinY;
      const cosY = samp.cosY;
      const sinY = samp.sinY;
      const vCoord = samp.s * vScale;

      let vOff = r * pCount;
      for (let p = 0; p < pCount; p++) {
        const pt = prof[p];
        const i3 = vOff * 3;
        const i2 = vOff * 2;
        pos[i3] = baseX + pt.x * cosY;
        pos[i3 + 1] = pt.y;
        pos[i3 + 2] = baseZ - pt.x * sinY;

        norm[i3] = pt.nx * cosY;
        norm[i3 + 1] = pt.ny;
        norm[i3 + 2] = -pt.nx * sinY;

        uv[i2] = pt.u;
        uv[i2 + 1] = vCoord;
        vOff++;
      }
    }

    swept.posAttr.needsUpdate = true;
    swept.normAttr.needsUpdate = true;
    swept.uvAttr.needsUpdate = true;

    // Only rebuild & re-upload index buffer when topology actually changes (saves massive GPU bandwidth underground)
    const isUniformAll = modeFilter === 'all' || (modeFilter === 'tunnel' && !hasMixedViaduct);
    if (isUniformAll && swept.lastIndexState === 'all') {
      return;
    }

    let writeIdx = 0;
    for (let r = 0; r < SEG_COUNT; r++) {
      if (!isUniformAll) {
        const midDz = 0.5 * (this.samples[r].dz + this.samples[r + 1].dz);
        const isViaductSeg = this.isViaductAt(midDz);
        if (modeFilter === 'tunnel' && isViaductSeg) continue;
        if (modeFilter === 'viaduct' && !isViaductSeg) continue;
      }

      const row0 = r * pCount;
      const row1 = (r + 1) * pCount;
      for (let p = 0; p < pCount - 1; p++) {
        // Skip bridge quads across disconnected sub-ribbons (e.g. left rail -> right rail)
        let broken = false;
        for (let b = 0; b < stripBreaks.length; b++) {
          if (p === stripBreaks[b]) {
            broken = true;
            break;
          }
        }
        if (broken) continue;

        const a = row0 + p;
        const b = row0 + p + 1;
        const c = row1 + p;
        const d = row1 + p + 1;

        idx[writeIdx++] = a;
        idx[writeIdx++] = c;
        idx[writeIdx++] = b;
        idx[writeIdx++] = b;
        idx[writeIdx++] = c;
        idx[writeIdx++] = d;
      }
    }

    swept.idxAttr.needsUpdate = true;
    swept.geometry.setDrawRange(0, writeIdx);
    swept.lastIndexState = isUniformAll ? 'all' : 'dynamic';
  }

  private rebuildCorridors(): void {
    const key = `${this.mode}|${this.stationIndex}|${this.rideSegmentIndex}|${this.rideSCanon.toFixed(3)}|${this.activeTrackX.toFixed(2)}|${this.trackXs.length}`;
    if (key === this.lastBuildKey) return;
    this.lastBuildKey = key;

    const { sRef, sSnap } = this.computeCurveSamples();
    const sMin = sSnap;
    const sMax = sSnap + SEG_COUNT * RING_STEP;

    const pose = this.scratchPose;
    const portalTransitions = this.portalTransitions;
    portalTransitions.length = 0;

    // Determine visible portal transition coordinates (if any fall within sliding window)
    if (this.mode === 'station') {
      if (
        this.stationIndex === KAGITHANE_STATION_INDEX ||
        this.stationIndex === ALIBEYKOY_STATION_INDEX
      ) {
        portalTransitions.push({ s: PORTAL_SNAP_DIST, flipY: false });
        portalTransitions.push({ s: -PORTAL_SNAP_DIST, flipY: true });
      }
    } else {
      const seg = getRouteSegment(this.rideSegmentIndex);
      if (seg) {
        if (seg.startViaductM > 0 && PORTAL_SNAP_DIST >= sMin && PORTAL_SNAP_DIST <= sMax) {
          portalTransitions.push({ s: PORTAL_SNAP_DIST, flipY: false });
        }
        if (seg.endViaductM > 0 && PORTAL_END_SNAP >= sMin && PORTAL_END_SNAP <= sMax) {
          portalTransitions.push({ s: PORTAL_END_SNAP, flipY: true });
        }
      }
    }

    const anyViaductInWindow =
      portalTransitions.length > 0 ||
      this.isViaductAt(0) ||
      this.isViaductAt(140) ||
      this.isViaductAt(-140);

    for (let t = 0; t < this.corridors.length; t++) {
      const corridor = this.corridors[t];
      if (t >= this.trackXs.length) {
        corridor.group.visible = false;
        continue;
      }

      const trackX = this.trackXs[t];
      const isActiveTrack = Math.abs(trackX - this.activeTrackX) < 0.1;

      // During deep underground rides, hide the adjacent isolated TBM bore (invisible through solid rock)
      // while ALWAYS showing both parallel tracks on stations & open-air viaduct stretches!
      if (this.mode === 'ride' && !isActiveTrack && !anyViaductInWindow) {
        corridor.group.visible = false;
        continue;
      }

      corridor.group.visible = true;
      const lateralOffset = trackX - this.activeTrackX;

      // Update swept continuous curved meshes (zero allocations, static index fast-path underground)
      // Shell profile has 13 horseshoe arch pts (0..12) + 4 walkway pts (13..16) -> breaks after 12 & 14
      this.updateSweptMesh(corridor.shell, lateralOffset, 'tunnel', [12, 14], anyViaductInWindow);
      this.updateSweptMesh(corridor.trackbed, lateralOffset, 'all', [], anyViaductInWindow);
      this.updateSweptMesh(corridor.rails, lateralOffset, 'all', [3], anyViaductInWindow);
      this.updateSweptMesh(corridor.conduits, lateralOffset, 'tunnel', [2, 5, 8, 11], anyViaductInWindow);
      this.updateSweptMesh(corridor.catenary, lateralOffset, 'all', [1], anyViaductInWindow);
      this.updateSweptMesh(
        corridor.viaductDeck,
        lateralOffset,
        'viaduct',
        [1, 3, 5, 7, 9, 11],
        anyViaductInWindow,
      );
      this.updateSweptMesh(
        corridor.viaductRails,
        lateralOffset,
        'viaduct',
        [3, 7, 11],
        anyViaductInWindow,
      );

      // --- Instanced Concrete Arch Ribs (underground only, every 4m) ---
      let ribCount = 0;
      const firstRibS = Math.ceil(sMin / RIB_SPACING) * RIB_SPACING;
      for (let s = firstRibS; s <= sMax && ribCount < MAX_RIBS; s += RIB_SPACING) {
        if (this.isViaductAt(s - sRef)) continue;
        if (!this.interpolatePoseAtS(s, sSnap, lateralOffset, pose)) continue;
        this.dummy.position.set(pose.x, 0, pose.z);
        this.dummy.rotation.set(0, pose.yaw, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        corridor.ribs.setMatrixAt(ribCount++, this.dummy.matrix);
      }
      corridor.ribs.count = ribCount;
      if (ribCount > 0) corridor.ribs.instanceMatrix.needsUpdate = true;

      // --- Instanced Concrete Sleepers (continuous across tunnels AND viaducts!) ---
      let sleeperCount = 0;
      const firstSleeperS = Math.ceil(sMin / SLEEPER_SPACING) * SLEEPER_SPACING;
      for (
        let s = firstSleeperS;
        s <= sMax && sleeperCount < MAX_SLEEPERS;
        s += SLEEPER_SPACING
      ) {
        if (!this.interpolatePoseAtS(s, sSnap, lateralOffset, pose)) continue;
        this.dummy.position.set(pose.x, -1.08, pose.z);
        this.dummy.rotation.set(0, pose.yaw, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        corridor.sleepers.setMatrixAt(sleeperCount++, this.dummy.matrix);
      }
      corridor.sleepers.count = sleeperCount;
      if (sleeperCount > 0) corridor.sleepers.instanceMatrix.needsUpdate = true;

      // --- Instanced Cool-White Tunnel Luminaires (every 12m along outer arch curve) ---
      let lightCount = 0;
      const lightOffsetX = corridor.outerSign * 2.26;
      const firstLightS = Math.ceil(sMin / LIGHT_SPACING) * LIGHT_SPACING;
      for (let s = firstLightS; s <= sMax && lightCount < MAX_LIGHTS; s += LIGHT_SPACING) {
        if (this.isViaductAt(s - sRef)) continue;
        if (!this.interpolatePoseAtS(s, sSnap, lateralOffset, pose)) continue;
        this.dummy.position.set(
          pose.x + lightOffsetX * pose.cosY,
          2.68,
          pose.z - lightOffsetX * pose.sinY,
        );
        this.dummy.rotation.set(0, pose.yaw, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        corridor.whiteLights.setMatrixAt(lightCount++, this.dummy.matrix);
      }
      corridor.whiteLights.count = lightCount;
      if (lightCount > 0) corridor.whiteLights.instanceMatrix.needsUpdate = true;

      // --- Instanced Warm Amber Tunnel Guide Beacons (every 24m along lower inner wall) ---
      let amberCount = 0;
      const amberOffsetX = -corridor.outerSign * 2.38;
      const firstAmberS = Math.ceil(sMin / AMBER_SPACING) * AMBER_SPACING + 6;
      for (let s = firstAmberS; s <= sMax && amberCount < MAX_AMBER; s += AMBER_SPACING) {
        if (this.isViaductAt(s - sRef)) continue;
        if (!this.interpolatePoseAtS(s, sSnap, lateralOffset, pose)) continue;
        this.dummy.position.set(
          pose.x + amberOffsetX * pose.cosY,
          0.35,
          pose.z - amberOffsetX * pose.sinY,
        );
        this.dummy.rotation.set(0, pose.yaw, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        corridor.amberLights.setMatrixAt(amberCount++, this.dummy.matrix);
      }
      corridor.amberLights.count = amberCount;
      if (amberCount > 0) corridor.amberLights.instanceMatrix.needsUpdate = true;

      // --- Instanced Open-Air Viaduct Overhead Catenary Gantries & Structural Piers ---
      let gantryCount = 0;
      let pierCount = 0;
      if (anyViaductInWindow) {
        const firstGantryS = Math.ceil(sMin / GANTRY_SPACING) * GANTRY_SPACING;
        for (
          let s = firstGantryS;
          s <= sMax && gantryCount < MAX_GANTRIES;
          s += GANTRY_SPACING
        ) {
          if (!this.isViaductAt(s - sRef)) continue;
          if (!this.interpolatePoseAtS(s, sSnap, lateralOffset, pose)) continue;
          this.dummy.position.set(pose.x, 0, pose.z);
          this.dummy.rotation.set(0, pose.yaw, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          corridor.gantries.setMatrixAt(gantryCount++, this.dummy.matrix);
        }

        const firstPierS = Math.ceil(sMin / PIER_SPACING) * PIER_SPACING;
        for (let s = firstPierS; s <= sMax && pierCount < MAX_PIERS; s += PIER_SPACING) {
          if (!this.isViaductAt(s - sRef)) continue;
          if (!this.interpolatePoseAtS(s, sSnap, lateralOffset, pose)) continue;
          this.dummy.position.set(pose.x, 0, pose.z);
          this.dummy.rotation.set(0, pose.yaw, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          corridor.piers.setMatrixAt(pierCount++, this.dummy.matrix);
        }
      }
      corridor.gantries.count = gantryCount;
      if (gantryCount > 0) corridor.gantries.instanceMatrix.needsUpdate = true;
      corridor.piers.count = pierCount;
      if (pierCount > 0) corridor.piers.instanceMatrix.needsUpdate = true;

      // --- Concrete Tunnel Portal Headwalls at Exact Viaduct↔Tunnel Mouths ---
      for (let p = 0; p < 2; p++) {
        const portal = corridor.portals[p];
        const info = portalTransitions[p];
        if (info && this.interpolatePoseAtS(info.s, sSnap, lateralOffset, pose)) {
          portal.visible = true;
          portal.position.set(pose.x, 0, pose.z);
          portal.rotation.set(0, pose.yaw + (info.flipY ? Math.PI : 0), 0);
        } else {
          portal.visible = false;
        }
      }
    }
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }
}
