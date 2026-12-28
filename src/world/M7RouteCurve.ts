import {
  ALIBEYKOY_STATION_INDEX,
  KAGITHANE_STATION_INDEX,
  M7_STATIONS,
} from '../data/stations';

/**
 * Total canonical arc-length between consecutive stations, matching
 * `TrainController.ts` (`VMAX * 104 = 2311.1088 m`).
 */
export const ROUTE_SEGMENT_LENGTH = 22.2222 * 104;

/**
 * Length of open-air elevated viaduct extending out from each side of
 * Kağıthane (4) and Alibeyköy (6) stations before entering the concrete
 * tunnel portal headwall (measured from station center z = 0).
 */
export const VIADUCT_PORTAL_DISTANCE = 175;

/**
 * Straight tangent-aligned zone from station center (station platform spans
 * ±46.5m; extra ~25.5m ensures portals & immediate entry/exit tracks are
 * strictly straight with zero lateral offset and zero tangent angle).
 */
export const PORTAL_STRAIGHT_DISTANCE = 72;

export interface CurveArc {
  /** Start distance along canonical segment [0..ROUTE_SEGMENT_LENGTH] (meters). */
  startM: number;
  /** End distance along canonical segment [0..ROUTE_SEGMENT_LENGTH] (meters). */
  endM: number;
  /**
   * Peak signed curvature κ = 1 / R (m⁻¹) when traveling MAHMUTBEY (+Z):
   * - Negative κ bends toward -X (RIGHT turn when facing +Z / Northward on map)
   * - Positive κ bends toward +X (LEFT turn when facing +Z / Southward on map)
   */
  peakKappa: number;
  /** Smooth clothoid ramp length at entry and exit of the arc (meters). */
  rampM: number;
}

export interface RouteSegmentProfile {
  /** Index i connecting station i (s = 0) ↔ station i + 1 (s = ROUTE_SEGMENT_LENGTH). */
  segmentIndex: number;
  fromStationId: string;
  toStationId: string;
  /** Open-air elevated viaduct distance from s = 0 (meters, 0 if underground). */
  startViaductM: number;
  /** Open-air elevated viaduct distance back from s = ROUTE_SEGMENT_LENGTH (meters, 0 if underground). */
  endViaductM: number;
  arcs: readonly CurveArc[];
}

function quinticSmoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/**
 * 16 inter-station curvature profiles derived directly from the real
 * Istanbul M7 Yıldız–Mahmutbey geographic alignment (`refs/8475677.webp`):
 * - Pronounced sweeping bends across Yıldız–Fulya–Mecidiyeköy–Çağlayan–Kağıthane
 * - Elevated open-air viaduct approaches/departures at Kağıthane (4) and Alibeyköy (6)
 * - Gentle S-curves across Alibeyköy–Çırçır–Veysel Karani–Yeşilpınar–Kazım Karabekir–Yenimahalle
 * - Sweeping bends around the northern elbow at Karadeniz Mahallesi and southward
 *   toward Tekstilkent–Oruç Reis–Göztepe–Mahmutbey
 */
const RAW_SEGMENT_ARCS: readonly (readonly CurveArc[])[] = [
  // 0: Yıldız (0) ↔ Fulya (1) — pronounced sweeping right bend climbing WNW
  [
    { startM: 76, endM: 540, peakKappa: -0.0046, rampM: 95 },
    { startM: 580, endM: 1260, peakKappa: -0.0054, rampM: 120 },
    { startM: 1320, endM: 1840, peakKappa: 0.0024, rampM: 110 },
    { startM: 1870, endM: 2232, peakKappa: -0.0038, rampM: 85 },
  ],
  // 1: Fulya (1) ↔ Mecidiyeköy (2) — sharp sweeping right climb NNW into Mecidiyeköy
  [
    { startM: 76, endM: 640, peakKappa: -0.0052, rampM: 110 },
    { startM: 700, endM: 1440, peakKappa: -0.0056, rampM: 130 },
    { startM: 1500, endM: 2232, peakKappa: 0.0028, rampM: 110 },
  ],
  // 2: Mecidiyeköy (2) ↔ Çağlayan (3) — climbing NNW then sweeping left toward Çağlayan
  [
    { startM: 76, endM: 720, peakKappa: -0.0048, rampM: 110 },
    { startM: 780, endM: 1580, peakKappa: 0.0052, rampM: 130 },
    { startM: 1620, endM: 2232, peakKappa: 0.0034, rampM: 95 },
  ],
  // 3: Çağlayan (3) ↔ Kağıthane (4, VIADUCT) — sweeping bend arching west onto elevated Kağıthane viaduct
  [
    { startM: 76, endM: 680, peakKappa: -0.0036, rampM: 110 },
    { startM: 740, endM: 1540, peakKappa: 0.0056, rampM: 130 },
    { startM: 1580, endM: 2050, peakKappa: 0.0042, rampM: 110 },
    // Gentle open-air viaduct curve approaching Kağıthane (straightens by s = 2235)
    { startM: 2070, endM: 2235, peakKappa: 0.0024, rampM: 55 },
  ],
  // 4: Kağıthane (4, VIADUCT) ↔ Nurtepe (5) — gentle viaduct exit curve into tunnel portal, then sweeping S-bend
  [
    // Gentle open-air viaduct exit curve leaving Kağıthane
    { startM: 76, endM: 250, peakKappa: 0.0024, rampM: 55 },
    { startM: 290, endM: 980, peakKappa: 0.0046, rampM: 120 },
    { startM: 1040, endM: 1740, peakKappa: -0.0048, rampM: 130 },
    { startM: 1780, endM: 2232, peakKappa: 0.0028, rampM: 95 },
  ],
  // 5: Nurtepe (5) ↔ Alibeyköy (6, VIADUCT) — gentle S-curve emerging onto Alibeyköy viaduct
  [
    { startM: 76, endM: 720, peakKappa: 0.0034, rampM: 115 },
    { startM: 780, endM: 1520, peakKappa: -0.0042, rampM: 125 },
    { startM: 1580, endM: 2040, peakKappa: 0.0026, rampM: 105 },
    // Gentle open-air viaduct curve approaching Alibeyköy
    { startM: 2070, endM: 2235, peakKappa: -0.0022, rampM: 55 },
  ],
  // 6: Alibeyköy (6, VIADUCT) ↔ Çırçır (7) — viaduct exit into tunnel, gentle S-curve westward
  [
    { startM: 76, endM: 250, peakKappa: -0.0022, rampM: 55 },
    { startM: 310, endM: 1040, peakKappa: 0.0034, rampM: 120 },
    { startM: 1120, endM: 1760, peakKappa: -0.0032, rampM: 120 },
    { startM: 1810, endM: 2232, peakKappa: 0.0026, rampM: 95 },
  ],
  // 7: Çırçır (7) ↔ Veysel Karani - Akşemsettin (8) — gentle S-curve past Akşemsettin
  [
    { startM: 76, endM: 760, peakKappa: 0.0030, rampM: 120 },
    { startM: 840, endM: 1620, peakKappa: -0.0038, rampM: 130 },
    { startM: 1680, endM: 2232, peakKappa: 0.0024, rampM: 105 },
  ],
  // 8: Veysel Karani - Akşemsettin (8) ↔ Yeşilpınar (9) — gentle right curve then subtle counter-bend
  [
    { startM: 76, endM: 880, peakKappa: -0.0038, rampM: 125 },
    { startM: 940, endM: 1680, peakKappa: 0.0028, rampM: 120 },
    { startM: 1730, endM: 2232, peakKappa: -0.0032, rampM: 100 },
  ],
  // 9: Yeşilpınar (9) ↔ Kazım Karabekir (10) — gentle cresting S-curve below 2. Çevre Yolu
  [
    { startM: 76, endM: 780, peakKappa: -0.0034, rampM: 120 },
    { startM: 840, endM: 1640, peakKappa: 0.0042, rampM: 130 },
    { startM: 1700, endM: 2232, peakKappa: -0.0026, rampM: 100 },
  ],
  // 10: Kazım Karabekir (10) ↔ Yenimahalle (11) — gentle S-curve dipping SW then curving WNW
  [
    { startM: 76, endM: 820, peakKappa: 0.0038, rampM: 125 },
    { startM: 880, endM: 1660, peakKappa: -0.0044, rampM: 130 },
    { startM: 1710, endM: 2232, peakKappa: 0.0025, rampM: 100 },
  ],
  // 11: Yenimahalle (11) ↔ Karadeniz Mahallesi (12) — sweeping curve around the northern elbow
  [
    { startM: 76, endM: 660, peakKappa: -0.0032, rampM: 110 },
    { startM: 720, endM: 1580, peakKappa: 0.0056, rampM: 135 },
    { startM: 1630, endM: 2232, peakKappa: 0.0040, rampM: 100 },
  ],
  // 12: Karadeniz Mahallesi (12) ↔ Tekstilkent - Giyimkent (13) — sweeping SW corridor curve
  [
    { startM: 76, endM: 820, peakKappa: 0.0052, rampM: 120 },
    { startM: 880, endM: 1640, peakKappa: 0.0034, rampM: 125 },
    { startM: 1700, endM: 2232, peakKappa: -0.0026, rampM: 100 },
  ],
  // 13: Tekstilkent - Giyimkent (13) ↔ Oruç Reis (14) — gentle sweeping S-curve turning SSW
  [
    { startM: 76, endM: 740, peakKappa: 0.0036, rampM: 120 },
    { startM: 800, endM: 1480, peakKappa: -0.0028, rampM: 120 },
    { startM: 1540, endM: 2232, peakKappa: 0.0042, rampM: 110 },
  ],
  // 14: Oruç Reis (14) ↔ Göztepe Mahallesi (15) — pronounced Göztepe elbow sweeping sharply west
  [
    { startM: 76, endM: 640, peakKappa: 0.0026, rampM: 110 },
    { startM: 700, endM: 1580, peakKappa: -0.0058, rampM: 135 },
    { startM: 1630, endM: 2232, peakKappa: -0.0042, rampM: 100 },
  ],
  // 15: Göztepe Mahallesi (15) ↔ Mahmutbey (16) — sweeping final bend into Mahmutbey terminus
  [
    { startM: 76, endM: 740, peakKappa: 0.0034, rampM: 115 },
    { startM: 800, endM: 1660, peakKappa: -0.0050, rampM: 130 },
    { startM: 1720, endM: 2232, peakKappa: 0.0024, rampM: 100 },
  ],
];

export const M7_ROUTE_SEGMENTS: readonly RouteSegmentProfile[] = RAW_SEGMENT_ARCS.map(
  (arcs, segmentIndex) => {
    const fromStation = M7_STATIONS[segmentIndex];
    const toStation = M7_STATIONS[segmentIndex + 1];
    return {
      segmentIndex,
      fromStationId: fromStation.id,
      toStationId: toStation.id,
      startViaductM:
        segmentIndex === KAGITHANE_STATION_INDEX || segmentIndex === ALIBEYKOY_STATION_INDEX
          ? VIADUCT_PORTAL_DISTANCE
          : 0,
      endViaductM:
        segmentIndex + 1 === KAGITHANE_STATION_INDEX ||
        segmentIndex + 1 === ALIBEYKOY_STATION_INDEX
          ? VIADUCT_PORTAL_DISTANCE
          : 0,
      arcs,
    };
  },
);

export function getRouteSegment(segmentIndex: number): RouteSegmentProfile | null {
  if (segmentIndex < 0 || segmentIndex >= M7_ROUTE_SEGMENTS.length) {
    return null;
  }
  return M7_ROUTE_SEGMENTS[segmentIndex];
}

/**
 * Evaluates C²-smooth signed curvature κ(s) along a canonical route segment
 * (`s ∈ [0, ROUTE_SEGMENT_LENGTH]`). Strictly zero within `PORTAL_STRAIGHT_DISTANCE`
 * of both stations so every platform & portal stays perfectly tangent-aligned.
 */
export function evaluateSegmentCurvature(
  segment: RouteSegmentProfile | null,
  sCanon: number,
): number {
  if (!segment) return 0;
  if (
    sCanon <= PORTAL_STRAIGHT_DISTANCE ||
    sCanon >= ROUTE_SEGMENT_LENGTH - PORTAL_STRAIGHT_DISTANCE
  ) {
    return 0;
  }

  let kappa = 0;
  const arcs = segment.arcs;
  for (let i = 0; i < arcs.length; i++) {
    const arc = arcs[i];
    if (sCanon <= arc.startM || sCanon >= arc.endM) continue;

    const span = arc.endM - arc.startM;
    const ramp = Math.min(arc.rampM, span * 0.48);
    let env = 1;
    if (sCanon < arc.startM + ramp) {
      env = quinticSmoothstep((sCanon - arc.startM) / ramp);
    } else if (sCanon > arc.endM - ramp) {
      env = quinticSmoothstep((arc.endM - sCanon) / ramp);
    }
    kappa += arc.peakKappa * env;
  }
  return kappa;
}

/**
 * Returns true if canonical position `sCanon` on `segment` lies on an open-air
 * elevated viaduct span (approaching or leaving Kağıthane / Alibeyköy).
 */
export function isSegmentPointViaduct(
  segment: RouteSegmentProfile | null,
  sCanon: number,
): boolean {
  if (!segment) return false;
  if (segment.startViaductM > 0 && sCanon <= segment.startViaductM) {
    return true;
  }
  if (segment.endViaductM > 0 && sCanon >= ROUTE_SEGMENT_LENGTH - segment.endViaductM) {
    return true;
  }
  return false;
}
