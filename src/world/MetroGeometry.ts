import { MECIDIYEKOY_STATION_INDEX, type StationLayout } from '../data/stations';
import type { MetroDirection, ServiceLine } from '../state/MetroState';

export type PaksSide = 'mahmutbey' | 'yildiz';
export type TrainSide = 'left' | 'right'; // train-local -X / +X

export const PLATFORM_HALF_LEN = 46;
export const STATION_PORTAL_Z = 46.5;

export const CAR_BODY_LENGTH = 21;
export const CAR_CENTERS_Z = [-33, -11, 11, 33] as const;
export const DOOR_OFFSETS_IN_CAR = [-7.75, -2.58, 2.58, 7.75] as const;
export const DOOR_CENTERS_Z: readonly number[] = CAR_CENTERS_Z.flatMap((c) =>
  DOOR_OFFSETS_IN_CAR.map((o) => c + o),
);
export const GANGWAY_CENTERS_Z = [-22, 0, 22] as const;

export const TRACK_OFFSET_FROM_PAKS = 1.75;
export const ISLAND_PAKS_X = 5.35;
export const SIDE_TUNNEL_PAKS_X = -4.35;

export const TRAIN_HALF_WIDTH = 1.47;
export const TRAIN_FLOOR_Y = 0.05;
export const TRAIN_BODY_END_Z = 43.5;
export const TRAIN_NOSE_Z = 45.0;
export const TRAIN_DOOR_WIDTH = 1.4;
export const TRAIN_DOOR_HEIGHT = 1.95;
export const RAIL_TOP_Y = -0.89;

export const getTravelSign = (d: MetroDirection): 1 | -1 => (d === 'MAHMUTBEY' ? 1 : -1);

export function getTrackX(layout: StationLayout, d: MetroDirection): number {
  if (layout === 'side_tunnel') {
    return SIDE_TUNNEL_PAKS_X - TRACK_OFFSET_FROM_PAKS; // -6.10
  }
  return d === 'MAHMUTBEY'
    ? -(ISLAND_PAKS_X + TRACK_OFFSET_FROM_PAKS) // -7.10
    : ISLAND_PAKS_X + TRACK_OFFSET_FROM_PAKS; // +7.10
}

export function getStationTrackX(
  stationIndex: number,
  layout: StationLayout,
  serviceLine: ServiceLine,
  d: MetroDirection,
): number {
  if (layout === 'side_tunnel') {
    return SIDE_TUNNEL_PAKS_X - TRACK_OFFSET_FROM_PAKS; // -6.10
  }
  // Mecidiyeköy (index 2): Side A (-X) is strictly MAIN, Side B (+X) is strictly SHUTTLE
  if (stationIndex === MECIDIYEKOY_STATION_INDEX) {
    return serviceLine === 'MAIN'
      ? -(ISLAND_PAKS_X + TRACK_OFFSET_FROM_PAKS) // -7.10
      : ISLAND_PAKS_X + TRACK_OFFSET_FROM_PAKS; // +7.10
  }
  return getTrackX(layout, d);
}

const SIDE_TUNNEL_TRACK_XS: readonly number[] = [SIDE_TUNNEL_PAKS_X - TRACK_OFFSET_FROM_PAKS];
const ISLAND_TRACK_XS: readonly number[] = [
  -(ISLAND_PAKS_X + TRACK_OFFSET_FROM_PAKS),
  ISLAND_PAKS_X + TRACK_OFFSET_FROM_PAKS,
];

export function getStationTrackXs(layout: StationLayout): readonly number[] {
  return layout === 'side_tunnel' ? SIDE_TUNNEL_TRACK_XS : ISLAND_TRACK_XS;
}

export function getPaksSideFor(layout: StationLayout, d: MetroDirection): PaksSide | 'both' {
  if (layout === 'side_tunnel') return 'both';
  return d === 'MAHMUTBEY' ? 'mahmutbey' : 'yildiz';
}

export function getStationPaksSide(
  stationIndex: number,
  layout: StationLayout,
  serviceLine: ServiceLine,
  d: MetroDirection,
): PaksSide | 'both' {
  if (layout === 'side_tunnel') return 'both';
  if (stationIndex === MECIDIYEKOY_STATION_INDEX) {
    return serviceLine === 'MAIN' ? 'mahmutbey' : 'yildiz';
  }
  return getPaksSideFor(layout, d);
}

export const getTrainPlatformSide = (trackX: number): TrainSide => (trackX < 0 ? 'right' : 'left');
