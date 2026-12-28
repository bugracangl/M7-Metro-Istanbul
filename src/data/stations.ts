export type StationLayout = 'side_tunnel' | 'island';
export type StationStructureType = 'underground' | 'viaduct';

export interface StationData {
  id: string;
  index: number;
  name: string;
  layout: StationLayout;
  structureType: StationStructureType;
  exits: readonly [string, string];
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
export const KAGITHANE_STATION_INDEX = 4;
export const ALIBEYKOY_STATION_INDEX = 6;
export const MAHMUTBEY_STATION_INDEX = 16;

export const DEFAULT_STATION_INDEX = 10;

export const M7_STATIONS: readonly StationData[] = [
  {
    id: 'yildiz',
    index: 0,
    name: 'Yıldız',
    layout: 'side_tunnel',
    structureType: 'underground',
    exits: ['Yıldız Mahallesi / YTÜ', 'Dikilitaş / Barbaros Bulvarı'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#C9971A',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'fulya',
    index: 1,
    name: 'Fulya',
    layout: 'side_tunnel',
    structureType: 'underground',
    exits: ['Gayrettepe Mahallesi', 'Emniyet Müdürlüğü / Darphane'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#C4492F',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'mecidiyekoy',
    index: 2,
    name: 'Mecidiyeköy',
    layout: 'island',
    structureType: 'underground',
    exits: ['Mecidiyeköy Meydanı / Cevahir AVM', 'Metrobüs / M2 / Trump Towers'],
    transfers: ['M2', 'Metrobüs'],
    travelTimeSec: 120,
    accentColor: '#1F6E9C',
    transferTextTr: 'M2 Yenikapı - Hacıosman Metro Hattı ve Metrobüs',
    transferTextEn: 'M2 Yenikapı - Hacıosman Metro Line and Metrobüs',
  },
  {
    id: 'caglayan',
    index: 3,
    name: 'Çağlayan',
    layout: 'island',
    structureType: 'underground',
    exits: ['Abide-i Hürriyet Cd. / Adalet Sarayı', 'Çağlayan Meydanı / Polis Merkezi'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#2F7D57',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'kagithane',
    index: 4,
    name: 'Kağıthane',
    layout: 'island',
    structureType: 'viaduct',
    exits: ['Cendere Cd. / M11 Havalimanı Metrosu', 'Eyüpsultan Cd. / Kağıthane Meydanı'],
    transfers: ['M11'],
    travelTimeSec: 120,
    accentColor: '#E09F1F',
    transferTextTr: 'M11 Gayrettepe - İstanbul Havalimanı - Halkalı Metro Hattı',
    transferTextEn: 'M11 Gayrettepe - Istanbul Airport - Halkalı Metro Line',
  },
  {
    id: 'nurtepe',
    index: 5,
    name: 'Nurtepe',
    layout: 'island',
    structureType: 'underground',
    exits: ['Nurtepe Camii', 'Sokullu Caddesi / Hacı Ethem'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#3F66A3',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'alibeykoy',
    index: 6,
    name: 'Alibeyköy',
    layout: 'island',
    structureType: 'viaduct',
    exits: ['Mareşal Fevzi Çakmak Cd. / Demokrasi Parkı', 'T5 Tramvay / Alibeyköy Cep Otogarı'],
    transfers: ['T5'],
    travelTimeSec: 120,
    accentColor: '#E87A24',
    transferTextTr: 'T5 Eminönü - Alibeyköy Cep Otogarı Tramvay Hattı',
    transferTextEn: 'T5 Eminönü - Alibeyköy Bus Terminal Tram Line',
  },
  {
    id: 'circir',
    index: 7,
    name: 'Çırçır',
    layout: 'island',
    structureType: 'underground',
    exits: ['Tevfik Aydeniz Spor Salonu', 'Alibeyköy İtfaiye / Atatürk Bulvarı'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#B83B4B',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'veysel-karani-aksemsettin',
    index: 8,
    name: 'Veysel Karani - Akşemsettin',
    layout: 'island',
    structureType: 'underground',
    exits: ['Cengiz Topel Cd. / EyüpPark AVM', 'Veysel Karani Cd. / Vialand'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#2B8A7E',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'yesilpinar',
    index: 9,
    name: 'Yeşilpınar',
    layout: 'island',
    structureType: 'underground',
    exits: ['Akşemsettin Mahallesi', 'Yeşilpınar Bölge Parkı'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#3E8E41',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'kazim-karabekir',
    index: 10,
    name: 'Kazım Karabekir',
    layout: 'island',
    structureType: 'underground',
    exits: ['Mevlana Mahallesi / Hekimsuyu Cd.', 'Abdi İpekçi Cd. / Küçükköy AİHL'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#D49B1A',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'yenimahalle',
    index: 11,
    name: 'Yenimahalle',
    layout: 'island',
    structureType: 'underground',
    exits: ['Fatih Caddesi', 'Cebeci Caddesi / Galeri Cd.'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#5A5CA8',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'karadeniz-mahallesi',
    index: 12,
    name: 'Karadeniz Mahallesi',
    layout: 'island',
    structureType: 'underground',
    exits: ['Eski Edirne Asfaltı / Venezia AVM', 'Metris / T4 Tramvay'],
    transfers: ['T4'],
    travelTimeSec: 120,
    accentColor: '#CC5B1B',
    transferTextTr: 'T4 Topkapı - Mescid-i Selam Tramvay Hattı',
    transferTextEn: 'T4 Topkapı - Mescid-i Selam Tram Line',
  },
  {
    id: 'tekstilkent-giyimkent',
    index: 13,
    name: 'Tekstilkent - Giyimkent',
    layout: 'island',
    structureType: 'underground',
    exits: ['Tekstilkent / Giyimkent Caddesi', 'Giyimkent / İSPARK Otopark'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#526A85',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'oruc-reis',
    index: 14,
    name: 'Oruç Reis',
    layout: 'island',
    structureType: 'underground',
    exits: ['Oruç Reis Mahallesi / Barbaros Cd.', 'Yüzyıl Mahallesi'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#9B4E73',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'goztepe-mahallesi',
    index: 15,
    name: 'Göztepe Mahallesi',
    layout: 'island',
    structureType: 'underground',
    exits: ['Matbaacılar Cd. / Medipol Mega', 'Yüzyıl Mahallesi / Göztepe'],
    transfers: [],
    travelTimeSec: 120,
    accentColor: '#6B8E23',
    transferTextTr: '',
    transferTextEn: '',
  },
  {
    id: 'mahmutbey',
    index: 16,
    name: 'Mahmutbey',
    layout: 'island',
    structureType: 'underground',
    exits: ['Bosna Caddesi / M3 Kayaşehir Yönü', 'İnönü Caddesi / M3 Bakırköy Yönü'],
    transfers: ['M3'],
    travelTimeSec: 120,
    accentColor: '#247BA0',
    transferTextTr: 'M3 Bakırköy Sahil - Kayaşehir Merkez Metro Hattı',
    transferTextEn: 'M3 Bakırköy Sahil - Kayaşehir Merkez Metro Line',
  },
] as const;

export function getStationByIndex(index: number): StationData {
  const clamped = Math.max(0, Math.min(M7_STATIONS.length - 1, Math.floor(index)));
  return M7_STATIONS[clamped];
}
