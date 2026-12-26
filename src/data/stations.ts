export type StationLayout = 'side_tunnel' | 'island';

export interface StationData {
  id: string;
  index: number;
  name: string;
  layout: StationLayout;
  transfers: string[];
  travelTimeSec: number;
  accentColor: string;
  transferTextTr: string;
  transferTextEn: string;
}

export const M7_COLORS = {
  LINE_PINK: '#EC93B5',
  SIGNAGE_NAVY: '#1A2B5C',
  WARNING_RED: '#C8232C',
  TRAIN_TURQUOISE: '#5CC0DC',
  TACTILE_YELLOW: '#E5B82E',
} as const;

export const YILDIZ_STATION_INDEX = 0;
export const FULYA_STATION_INDEX = 1;
export const MECIDIYEKOY_STATION_INDEX = 2;
export const MAHMUTBEY_STATION_INDEX = 16;

export const DEFAULT_STATION_INDEX = 10;

export const M7_STATIONS: readonly StationData[] = [
  {
    id: 'yildiz',
    index: 0,
    name: 'Yıldız',
    layout: 'side_tunnel',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#D4A017',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'fulya',
    index: 1,
    name: 'Fulya',
    layout: 'side_tunnel',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#C84B31',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'mecidiyekoy',
    index: 2,
    name: 'Mecidiyeköy',
    layout: 'island',
    transfers: ['M2', 'Metrobüs'],
    travelTimeSec: 120,
    accentColor: '#2E6F95',
    transferTextTr: 'M2 Yenikapı - Hacıosman Metro Hattı ve Metrobüs',
    transferTextEn: 'M2 Yenikapı - Hacıosman Metro Line and Metrobüs',
  },
  {
    id: 'caglayan',
    index: 3,
    name: 'Çağlayan',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#3B7A57',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'kagithane',
    index: 4,
    name: 'Kağıthane',
    layout: 'island',
    transfers: ['M11'],
    travelTimeSec: 120,
    accentColor: '#D4A017',
    transferTextTr: 'M11 Gayrettepe - İstanbul Havalimanı - Halkalı Metro Hattı',
    transferTextEn: 'M11 Gayrettepe - Istanbul Airport - Halkalı Metro Line',
  },
  {
    id: 'nurtepe',
    index: 5,
    name: 'Nurtepe',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#4A6FA5',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'alibeykoy',
    index: 6,
    name: 'Alibeyköy',
    layout: 'island',
    transfers: ['T5'],
    travelTimeSec: 120,
    accentColor: '#8B5E83',
    transferTextTr: 'T5 Eminönü - Alibeyköy Cep Otogarı Tramvay Hattı',
    transferTextEn: 'T5 Eminönü - Alibeyköy Bus Terminal Tram Line',
  },
  {
    id: 'circir',
    index: 7,
    name: 'Çırçır',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#C84B31',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'veysel-karani-aksemsettin',
    index: 8,
    name: 'Veysel Karani - Akşemsettin',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#3B7A57',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'yesilpinar',
    index: 9,
    name: 'Yeşilpınar',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#2E8B57',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'kazim-karabekir',
    index: 10,
    name: 'Kazım Karabekir',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#D4A017',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'yenimahalle',
    index: 11,
    name: 'Yenimahalle',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#4A6FA5',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'karadeniz-mahallesi',
    index: 12,
    name: 'Karadeniz Mahallesi',
    layout: 'island',
    transfers: ['T4'],
    travelTimeSec: 120,
    accentColor: '#B85D19',
    transferTextTr: 'T4 Topkapı - Mescid-i Selam Tramvay Hattı',
    transferTextEn: 'T4 Topkapı - Mescid-i Selam Tram Line',
  },
  {
    id: 'tekstilkent-giyimkent',
    index: 13,
    name: 'Tekstilkent - Giyimkent',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#5C6F84',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'oruc-reis',
    index: 14,
    name: 'Oruç Reis',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#C84B31',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'goztepe-mahallesi',
    index: 15,
    name: 'Göztepe Mahallesi',
    layout: 'island',
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#3B7A57',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'mahmutbey',
    index: 16,
    name: 'Mahmutbey',
    layout: 'island',
    transfers: ['M3'],
    travelTimeSec: 120,
    accentColor: '#2E6F95',
    transferTextTr: 'M3 Bakırköy Sahil - Kayaşehir Merkez Metro Hattı',
    transferTextEn: 'M3 Bakırköy Sahil - Kayaşehir Merkez Metro Line',
  },
] as const;

export function getStationByIndex(index: number): StationData {
  const clamped = Math.max(0, Math.min(M7_STATIONS.length - 1, Math.floor(index)));
  return M7_STATIONS[clamped];
}
