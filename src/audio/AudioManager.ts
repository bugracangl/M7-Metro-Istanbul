import {
  ALIBEYKOY_STATION_INDEX,
  FULYA_STATION_INDEX,
  KAGITHANE_STATION_INDEX,
  MAHMUTBEY_STATION_INDEX,
  MECIDIYEKOY_STATION_INDEX,
  YILDIZ_STATION_INDEX,
  type StationData,
} from '../data/stations';
import type { PlayerZone, ServiceLine } from '../state/MetroState';

export interface MotorAudioTelemetry {
  speedRatio: number;
  accelMps2: number;
  trainZ: number;
  isClosingWarning: boolean;
}

export interface ArrivalAnnouncementOptions {
  isTerminal?: boolean;
  serviceLine?: ServiceLine;
}

type AnnouncementPriority = 1 | 2; // 1 = APPROACHING, 2 = ARRIVAL (higher priority)

const PAUSE = '__PAUSE__' as const;
type PhraseToken = string | typeof PAUSE;

interface AnnouncementSegment {
  tokens: PhraseToken[];
  stitched: boolean;
}

interface QueuedAnnouncement {
  segments: AnnouncementSegment[];
  paLevel: number;
  priority: AnnouncementPriority;
  preDelayMs: number;
}

interface ScheduledVoiceEntry {
  source: AudioBufferSourceNode;
  startTime: number;
}

type AudioStateListener = (state: { volume: number; muted: boolean }) => void;

const STORAGE_VOLUME_KEY = 'm7_audio_volume';
const STORAGE_MUTED_KEY = 'm7_audio_muted';
const VMAX_MPS = 22.2222;
const RAIL_JOINT_SPACING_M = 18.0;
const CHIME_TO_VOICE_PAUSE_MS = 200;
const BETWEEN_CLIPS_PAUSE_MS = 250;
const INTERRUPT_RECOVERY_PAUSE_MS = 100;
const CHIME_DURATION_MS = 1380;

// Tight bilingual phrase stitching & silence trimming parameters (~40ms word gaps)
const WORD_STITCH_GAP_SEC = 0.04;
const SENTENCE_PAUSE_SEC = 0.21;
const SILENCE_TRIM_THRESHOLD = 0.008;
const SILENCE_TRIM_MARGIN_SEC = 0.014;
const SILENCE_TRIM_FADE_SEC = 0.009;
const SCHEDULE_LOOKAHEAD_SEC = 0.015;

const KARADENIZ_MAHALLESI_STATION_INDEX = 12;

const PHRASE = {
  // Native English phrases + "Istanbul Airport" + transit line codes (en-US-AvaMultilingualNeural)
  EN_NEXT_STATION: 'phrases/en_next_station.mp3',
  EN_FINAL_STOP: 'phrases/en_final_stop.mp3',
  EN_TRANSFER_OPPOSITE: 'phrases/en_transfer_opposite.mp3',
  EN_AND: 'phrases/en_and.mp3',
  EN_DIRECTION: 'phrases/en_direction.mp3',
  EN_TAKE_BELONGINGS: 'phrases/en_take_belongings.mp3',
  EN_CHANGE_M2: 'phrases/en_change_m2.mp3',
  EN_CHANGE_M3: 'phrases/en_change_m3.mp3',
  EN_CHANGE_M11: 'phrases/en_change_m11.mp3',
  EN_CHANGE_T4: 'phrases/en_change_t4.mp3',
  EN_CHANGE_T5: 'phrases/en_change_t5.mp3',
  EN_ISTANBUL_AIRPORT: 'phrases/en_istanbul_airport.mp3',
  EN_METRO_LINE: 'phrases/en_metro_line.mp3',
  EN_METRO_LINE_AND: 'phrases/en_metro_line_and.mp3',
  EN_TRAM_LINE: 'phrases/en_tram_line.mp3',
  EN_BUS_TERMINAL_TRAM_LINE: 'phrases/en_bus_terminal_tram_line.mp3',
  // Turkish proper place names ONLY (tr-TR-EmelNeural)
  TR_YENIKAPI_HACIOSMAN: 'phrases/tr_yenikapi_haciosman.mp3',
  TR_METROBUS: 'phrases/tr_metrobus.mp3',
  TR_GAYRETTEPE: 'phrases/tr_gayrettepe.mp3',
  TR_HALKALI: 'phrases/tr_halkali.mp3',
  TR_EMINONU: 'phrases/tr_eminonu.mp3',
  TR_TOPKAPI_MESCIDI_SELAM: 'phrases/tr_topkapi_mescidi_selam.mp3',
  TR_BAKIRKOY_KAYASEHIR: 'phrases/tr_bakirkoy_kayasehir.mp3',
} as const;

function stationNameClip(stationIndex: number): string {
  return `${String(stationIndex).padStart(2, '0')}_name_tr.mp3`;
}

export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private playStateGain: GainNode | null = null;
  private paInputGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;

  // Continuous traction / cabin acoustics nodes (created once on unlock)
  private vvvfOsc1: OscillatorNode | null = null;
  private vvvfOsc2: OscillatorNode | null = null;
  private vvvfSubOsc: OscillatorNode | null = null;
  private vvvfFilter: BiquadFilterNode | null = null;
  private vvvfGain: GainNode | null = null;

  private rumbleFilter: BiquadFilterNode | null = null;
  private rumbleGain: GainNode | null = null;
  private hvacGain: GainNode | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;

  private volume = 0.8;
  private muted = false;
  private paused = true;

  private readonly bufferCache = new Map<string, Promise<AudioBuffer | null>>();
  private readonly trimmedBufferCache = new Map<string, AudioBuffer>();
  private readonly listeners = new Set<AudioStateListener>();

  // Strict single-channel sequential announcement queue + generation cancellation token
  private announcementGeneration = 0;
  private announcementQueue: QueuedAnnouncement[] = [];
  private isAnnouncementPlaying = false;
  private activeAnnouncementPriority: AnnouncementPriority | 0 = 0;

  private activeVoiceSources: ScheduledVoiceEntry[] = [];
  private activeVoiceGain: GainNode | null = null;
  private activeVoiceResolve: (() => void) | null = null;

  private activeChimeOscs: OscillatorNode[] = [];
  private activeChimeGain: GainNode | null = null;

  private activeWaitTimer: number | null = null;
  private activeWaitResolve: (() => void) | null = null;

  private railDistanceAcc = 0;
  private warningBeepTimer = 0;
  private lastSpeedRatio = 0;

  private readonly handleUserGesture = (): void => {
    if (!this.ctx || this.ctx.state !== 'running') {
      this.unlock();
    }
  };

  constructor() {
    this.loadPreferences();
    // Capture-phase gesture listeners ensure AudioContext creates/resumes even if UI cards stopPropagation
    window.addEventListener('pointerdown', this.handleUserGesture, { capture: true, passive: true });
    window.addEventListener('click', this.handleUserGesture, { capture: true, passive: true });
    window.addEventListener('keydown', this.handleUserGesture, { capture: true, passive: true });
  }

  public getVolume(): number {
    return this.volume;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(value: number): void {
    const clamped = Math.max(0, Math.min(1, value));
    if (Math.abs(this.volume - clamped) < 1e-4) return;
    this.volume = clamped;
    this.savePreferences();
    if (clamped > 0 && !this.muted) {
      this.ensureRunning();
    }
    this.applyMasterGain();
    this.notify();
  }

  public setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.savePreferences();
    if (!muted) {
      this.ensureRunning();
    }
    this.applyMasterGain();
    this.notify();
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public subscribe(listener: AudioStateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      this.ctx = new AudioCtor();
      this.buildGraph(this.ctx);
    }
    this.ensureRunning();
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      this.ensureRunning();
    }
    if (!this.ctx || !this.playStateGain) return;
    const now = this.ctx.currentTime;
    const gainParam = this.playStateGain.gain;
    gainParam.cancelScheduledValues(now);
    gainParam.setTargetAtTime(paused ? 0 : 1, now, 0.035);
    if (paused) {
      this.warningBeepTimer = 0;
    }
  }

  public stopAnnouncements(): void {
    this.announcementGeneration++;
    this.announcementQueue.length = 0;
    this.isAnnouncementPlaying = false;
    this.activeAnnouncementPriority = 0;
    this.haltActiveAudio();
  }

  public playTurnstileBeep(): void {
    this.unlock();
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(2450, now);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(3675, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.38, now + 0.006);
    gain.gain.setValueAtTime(0.35, now + 0.085);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.145);

    const osc2Gain = this.ctx.createGain();
    osc2Gain.gain.value = 0.24;

    osc1.connect(gain);
    osc2.connect(osc2Gain);
    osc2Gain.connect(gain);
    gain.connect(this.sfxGain);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.155);
    osc2.stop(now + 0.155);
  }

  public playDoorPneumaticHiss(zone: PlayerZone): void {
    if (!this.ctx || !this.sfxGain || !this.whiteNoiseBuffer) return;
    this.ensureRunning();
    const zoneGain = zone === 'TRAIN' ? 0.34 : zone === 'PLATFORM' ? 0.26 : 0.04;
    if (zoneGain <= 0.01) return;

    const now = this.ctx.currentTime;

    // Pneumatic air release hiss
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(980, now + 0.85);
    filter.Q.value = 1.1;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(zoneGain, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.92);

    // Subtle mechanical door latch thump
    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(118, now);
    thump.frequency.exponentialRampToValueAtTime(48, now + 0.11);
    thumpGain.gain.setValueAtTime(zoneGain * 0.72, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    thump.connect(thumpGain);
    thumpGain.connect(this.sfxGain);
    thump.start(now);
    thump.stop(now + 0.14);
  }

  public playApproachingAnnouncement(
    station: StationData,
    zone: PlayerZone,
    serviceLine: ServiceLine = 'MAIN',
  ): void {
    if (!this.ctx || !this.paInputGain) return;
    const paLevel = zone === 'TRAIN' ? 1.0 : zone === 'PLATFORM' ? 0.65 : 0;
    if (paLevel <= 0) return;

    let trFile: string;
    if (station.index === MECIDIYEKOY_STATION_INDEX) {
      trFile =
        serviceLine === 'MAIN'
          ? '02_approaching_from_main_tr.mp3'
          : '02_approaching_from_shuttle_tr.mp3';
    } else {
      const idx = String(station.index).padStart(2, '0');
      trFile = `${idx}_approaching_tr.mp3`;
    }

    const segments: AnnouncementSegment[] = [
      { tokens: [trFile], stitched: false },
      {
        tokens: this.buildEnglishApproachingSequence(station.index, serviceLine),
        stitched: true,
      },
    ];

    // Full TR clip plays first, followed cleanly by silence-trimmed modular EN/TR stitched sequence
    this.enqueueAnnouncement(segments, paLevel, 1);
  }

  public playArrivalAnnouncement(
    station: StationData,
    zone: PlayerZone,
    options?: ArrivalAnnouncementOptions,
  ): void {
    if (!this.ctx || !this.paInputGain) return;
    const paLevel = zone === 'TRAIN' ? 1.0 : zone === 'PLATFORM' ? 0.85 : 0.25;
    if (paLevel <= 0) return;

    let segments: AnnouncementSegment[];
    if (options?.isTerminal && station.index === MAHMUTBEY_STATION_INDEX) {
      segments = [
        { tokens: ['terminal_mahmutbey_tr.mp3'], stitched: false },
        {
          tokens: [
            stationNameClip(MAHMUTBEY_STATION_INDEX),
            PAUSE,
            PHRASE.EN_FINAL_STOP,
            PAUSE,
            PHRASE.EN_TAKE_BELONGINGS,
          ],
          stitched: true,
        },
      ];
    } else if (options?.isTerminal && station.index === YILDIZ_STATION_INDEX) {
      segments = [
        { tokens: ['terminal_yildiz_tr.mp3'], stitched: false },
        {
          tokens: [
            stationNameClip(YILDIZ_STATION_INDEX),
            PAUSE,
            PHRASE.EN_FINAL_STOP,
            PAUSE,
            PHRASE.EN_TAKE_BELONGINGS,
          ],
          stitched: true,
        },
      ];
    } else {
      const idx = String(station.index).padStart(2, '0');
      segments = [{ tokens: [`${idx}_arrival.mp3`], stitched: false }];
    }

    this.enqueueAnnouncement(segments, paLevel, 2);
  }

  private buildEnglishApproachingSequence(
    stationIndex: number,
    serviceLine: ServiceLine,
  ): PhraseToken[] {
    const tokens: PhraseToken[] = [PHRASE.EN_NEXT_STATION, stationNameClip(stationIndex)];

    if (stationIndex === MECIDIYEKOY_STATION_INDEX) {
      tokens.push(PAUSE, PHRASE.EN_FINAL_STOP, PAUSE, PHRASE.EN_TRANSFER_OPPOSITE);
      if (serviceLine === 'MAIN') {
        tokens.push(
          stationNameClip(FULYA_STATION_INDEX),
          PHRASE.EN_AND,
          stationNameClip(YILDIZ_STATION_INDEX),
        );
      } else {
        tokens.push(stationNameClip(MAHMUTBEY_STATION_INDEX), PHRASE.EN_DIRECTION);
      }
      tokens.push(
        PAUSE,
        PHRASE.EN_CHANGE_M2,
        PHRASE.TR_YENIKAPI_HACIOSMAN,
        PHRASE.EN_METRO_LINE_AND,
        PHRASE.TR_METROBUS,
      );
      return tokens;
    }

    if (stationIndex === YILDIZ_STATION_INDEX || stationIndex === MAHMUTBEY_STATION_INDEX) {
      tokens.push(PAUSE, PHRASE.EN_FINAL_STOP);
    }

    switch (stationIndex) {
      case KAGITHANE_STATION_INDEX:
        // [en: "Change here for M11"] + [tr: "Gayrettepe"] + [en: "Istanbul Airport"] + [tr: "Halkalı"] + [en: "Metro Line."]
        tokens.push(
          PAUSE,
          PHRASE.EN_CHANGE_M11,
          PHRASE.TR_GAYRETTEPE,
          PHRASE.EN_ISTANBUL_AIRPORT,
          PHRASE.TR_HALKALI,
          PHRASE.EN_METRO_LINE,
        );
        break;
      case ALIBEYKOY_STATION_INDEX:
        // [en: "Change here for T5"] + [tr: "Eminönü"] + [tr: "Alibeyköy"] + [en: "Bus Terminal Tram Line."]
        tokens.push(
          PAUSE,
          PHRASE.EN_CHANGE_T5,
          PHRASE.TR_EMINONU,
          stationNameClip(ALIBEYKOY_STATION_INDEX),
          PHRASE.EN_BUS_TERMINAL_TRAM_LINE,
        );
        break;
      case KARADENIZ_MAHALLESI_STATION_INDEX:
        // [en: "Change here for T4"] + [tr: "Topkapı, Mescid-i Selam"] + [en: "Tram Line."]
        tokens.push(
          PAUSE,
          PHRASE.EN_CHANGE_T4,
          PHRASE.TR_TOPKAPI_MESCIDI_SELAM,
          PHRASE.EN_TRAM_LINE,
        );
        break;
      case MAHMUTBEY_STATION_INDEX:
        // [en: "Change here for M3"] + [tr: "Bakırköy Sahil, Kayaşehir Merkez"] + [en: "Metro Line."]
        tokens.push(
          PAUSE,
          PHRASE.EN_CHANGE_M3,
          PHRASE.TR_BAKIRKOY_KAYASEHIR,
          PHRASE.EN_METRO_LINE,
        );
        break;
    }

    return tokens;
  }

  public update(
    deltaTime: number,
    telemetry: MotorAudioTelemetry,
    playerZone: PlayerZone,
  ): void {
    if (!this.ctx || this.paused) return;
    if (!this.vvvfOsc1 || !this.vvvfOsc2 || !this.vvvfSubOsc || !this.vvvfFilter || !this.vvvfGain) {
      return;
    }
    if (!this.rumbleFilter || !this.rumbleGain || !this.hvacGain) return;

    const now = this.ctx.currentTime;
    const s = Math.max(0, Math.min(1, telemetry.speedRatio));
    const inferredAccel =
      deltaTime > 1e-4 ? ((s - this.lastSpeedRatio) * VMAX_MPS) / deltaTime : 0;
    this.lastSpeedRatio = s;
    const accel = Math.abs(telemetry.accelMps2) > 0.02 ? telemetry.accelMps2 : inferredAccel;

    // Spatial attenuation by player zone (audible train approach/departure from platform)
    let zoneMix = 0.04;
    if (playerZone === 'TRAIN') {
      zoneMix = 1.0;
    } else if (playerZone === 'PLATFORM') {
      const dist = Math.abs(telemetry.trainZ);
      const prox = Math.max(0, 1 - dist / 145);
      zoneMix = Math.pow(prox, 1.5) * 0.62;
    }

    // --- Hyundai Rotem IGBT VVVF Traction Inverter Pitch & Load Curve ---
    let baseFreq = 180;
    let carrierFreq = 540;
    let vvvfGainTarget = 0;

    if (s >= 0.012) {
      const isAccel = accel > 0.12;
      const isBraking = accel < -0.12;
      const loadFactor = isAccel ? 1.0 : isBraking ? 0.92 : 0.55;

      if (s < 0.12) {
        // Stage 1: Asynchronous PWM startup whine
        const u = (s - 0.012) / 0.108;
        baseFreq = 135 + u * 95;
        carrierFreq = 460 + Math.floor(u * 3) * 45 + u * 60;
      } else if (s < 0.26) {
        // Stage 2: Stepped pulse-mode transition
        const u = (s - 0.12) / 0.14;
        baseFreq = 230 + u * 85;
        carrierFreq = 620 + u * 160;
      } else {
        // Stage 3: Smooth synchronous traction sweep (0.26 -> 1.0 => 80 km/h)
        const u = (s - 0.26) / 0.74;
        baseFreq = 255 + u * 475;
        carrierFreq = baseFreq * 1.98;
      }

      const fadeEdge = Math.min(1, (s - 0.012) / 0.04);
      vvvfGainTarget = 0.28 * loadFactor * fadeEdge * zoneMix;
    }

    this.vvvfOsc1.frequency.setTargetAtTime(baseFreq, now, 0.035);
    this.vvvfOsc2.frequency.setTargetAtTime(baseFreq * 1.0045, now, 0.035);
    this.vvvfSubOsc.frequency.setTargetAtTime(carrierFreq, now, 0.04);
    this.vvvfFilter.frequency.setTargetAtTime(
      playerZone === 'TRAIN' ? 920 + s * 1850 : 620 + s * 980,
      now,
      0.05,
    );
    this.vvvfGain.gain.setTargetAtTime(vvvfGainTarget, now, 0.045);

    // --- Tunnel Airflow & Rolling Rumble ---
    const rumbleCutoff =
      playerZone === 'TRAIN' ? 125 + s * 680 : 95 + s * 360;
    const rumbleLevel = Math.pow(s, 1.15) * 0.34 * zoneMix;
    this.rumbleFilter.frequency.setTargetAtTime(rumbleCutoff, now, 0.05);
    this.rumbleGain.gain.setTargetAtTime(rumbleLevel, now, 0.05);

    // --- Constant Quiet Cabin & Station HVAC Ambience ---
    const hvacLevel = playerZone === 'TRAIN' ? 0.035 : playerZone === 'PLATFORM' ? 0.016 : 0.01;
    this.hvacGain.gain.setTargetAtTime(hvacLevel, now, 0.12);

    // --- Speed-Linked Bogie Rail Joint Double-Click ("ta-dum") ---
    if (s > 0.08 && zoneMix > 0.15) {
      this.railDistanceAcc += s * VMAX_MPS * deltaTime;
      if (this.railDistanceAcc >= RAIL_JOINT_SPACING_M) {
        this.railDistanceAcc %= RAIL_JOINT_SPACING_M;
        this.playRailJointPair(zoneMix * Math.min(1, s * 1.1));
      }
    }

    // --- Door Closing Warning Repeating Tone ("dıt-dıt-dıt") ---
    if (telemetry.isClosingWarning && playerZone !== 'CONCOURSE') {
      this.warningBeepTimer -= deltaTime;
      if (this.warningBeepTimer <= 0) {
        this.warningBeepTimer = 0.34;
        const warnVol = playerZone === 'TRAIN' ? 0.28 : 0.22;
        this.playDoorWarningPulse(warnVol);
      }
    } else {
      this.warningBeepTimer = 0;
    }
  }

  public dispose(): void {
    window.removeEventListener('pointerdown', this.handleUserGesture, { capture: true });
    window.removeEventListener('click', this.handleUserGesture, { capture: true });
    window.removeEventListener('keydown', this.handleUserGesture, { capture: true });
    this.stopAnnouncements();
    this.bufferCache.clear();
    this.trimmedBufferCache.clear();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }

  private ensureRunning(): void {
    if (!this.ctx) return;
    const state = this.ctx.state as string;
    if (state === 'suspended' || state === 'interrupted') {
      this.ctx.resume().catch(() => {
        // Ignore browser autoplay rejection outside user gesture
      });
    }
  }

  private buildGraph(ctx: AudioContext): void {
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.volume;

    this.playStateGain = ctx.createGain();
    this.playStateGain.gain.value = this.paused ? 0 : 1;

    // Gentle master safety limiter prevents clipping when PA, VVVF, and SFX stack, while preserving true 0 mute at masterGain
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 12;
    limiter.ratio.value = 4;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.12;

    this.playStateGain.connect(limiter);
    limiter.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);

    // Direct SFX bus
    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = 1.0;
    this.sfxGain.connect(this.playStateGain);

    // --- Cabin PA Speaker Filter Chain (HPF 180 Hz -> Presence 2.2 kHz -> LPF 5.8 kHz -> Dry + Tight Cabin Reverb) ---
    // Wide enough to preserve Turkish speech body/sibilants & F4 chime clarity while retaining authentic PA speaker character
    this.paInputGain = ctx.createGain();
    this.paInputGain.gain.value = 1.35;

    const hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = 180;
    hpf.Q.value = 0.65;

    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 2200;
    presence.Q.value = 0.9;
    presence.gain.value = 3.5;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = 5800;
    lpf.Q.value = 0.7;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.95;

    const convolver = ctx.createConvolver();
    convolver.buffer = this.createMetallicCabinImpulse(ctx, 0.32);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.16;

    this.paInputGain.connect(hpf);
    hpf.connect(presence);
    presence.connect(lpf);
    lpf.connect(dryGain);
    lpf.connect(convolver);
    convolver.connect(wetGain);
    dryGain.connect(this.playStateGain);
    wetGain.connect(this.playStateGain);

    // --- Pre-generated Noise Buffers ---
    this.whiteNoiseBuffer = this.createNoiseBuffer(ctx, 2.0, false);
    const brownNoiseBuffer = this.createNoiseBuffer(ctx, 3.0, true);

    // --- Continuous VVVF Inverter Oscillators ---
    this.vvvfGain = ctx.createGain();
    this.vvvfGain.gain.value = 0;

    this.vvvfFilter = ctx.createBiquadFilter();
    this.vvvfFilter.type = 'lowpass';
    this.vvvfFilter.frequency.value = 1000;
    this.vvvfFilter.Q.value = 1.3;

    this.vvvfOsc1 = ctx.createOscillator();
    this.vvvfOsc1.type = 'sine';
    this.vvvfOsc1.frequency.value = 180;

    this.vvvfOsc2 = ctx.createOscillator();
    this.vvvfOsc2.type = 'triangle';
    this.vvvfOsc2.frequency.value = 181;
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.48;

    this.vvvfSubOsc = ctx.createOscillator();
    this.vvvfSubOsc.type = 'sine';
    this.vvvfSubOsc.frequency.value = 540;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.3;

    this.vvvfOsc1.connect(this.vvvfFilter);
    this.vvvfOsc2.connect(osc2Gain);
    osc2Gain.connect(this.vvvfFilter);
    this.vvvfSubOsc.connect(subGain);
    subGain.connect(this.vvvfFilter);

    this.vvvfFilter.connect(this.vvvfGain);
    this.vvvfGain.connect(this.playStateGain);

    this.vvvfOsc1.start();
    this.vvvfOsc2.start();
    this.vvvfSubOsc.start();

    // --- Tunnel Airflow & Rolling Rumble (looping brown noise) ---
    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = brownNoiseBuffer;
    rumbleSrc.loop = true;

    this.rumbleFilter = ctx.createBiquadFilter();
    this.rumbleFilter.type = 'lowpass';
    this.rumbleFilter.frequency.value = 150;
    this.rumbleFilter.Q.value = 0.7;

    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = 0;

    rumbleSrc.connect(this.rumbleFilter);
    this.rumbleFilter.connect(this.rumbleGain);
    this.rumbleGain.connect(this.playStateGain);
    rumbleSrc.start();

    // --- Cabin HVAC Hum ---
    const hvacSrc = ctx.createBufferSource();
    hvacSrc.buffer = brownNoiseBuffer;
    hvacSrc.loop = true;

    const hvacFilter = ctx.createBiquadFilter();
    hvacFilter.type = 'bandpass';
    hvacFilter.frequency.value = 250;
    hvacFilter.Q.value = 0.9;

    this.hvacGain = ctx.createGain();
    this.hvacGain.gain.value = 0;

    hvacSrc.connect(hvacFilter);
    hvacFilter.connect(this.hvacGain);
    this.hvacGain.connect(this.playStateGain);
    hvacSrc.start();
  }

  private createNoiseBuffer(ctx: AudioContext, durationSec: number, brown: boolean): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      if (brown) {
        last = (last + 0.025 * white) / 1.025;
        data[i] = Math.max(-1, Math.min(1, last * 3.4));
      } else {
        data[i] = white;
      }
    }
    return buffer;
  }

  private createMetallicCabinImpulse(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const decay = Math.pow(1 - t, 3.4);
        const earlyTap = i === 380 || i === 890 || i === 1480 ? 0.45 : 0;
        data[i] = ((Math.random() * 2 - 1) * 0.42 + earlyTap) * decay;
      }
    }
    return buffer;
  }

  private enqueueAnnouncement(
    segments: AnnouncementSegment[],
    paLevel: number,
    priority: AnnouncementPriority,
  ): void {
    if (!this.ctx || !this.paInputGain || segments.length === 0 || paLevel <= 0) return;
    this.ensureRunning();

    if (this.isAnnouncementPlaying) {
      if (priority >= this.activeAnnouncementPriority) {
        // Higher-priority or superseding announcement: immediately stop active clip/chime, clear pending, wait 100ms, then start
        const generation = ++this.announcementGeneration;
        this.announcementQueue.length = 0;
        this.haltActiveAudio();
        this.announcementQueue.push({
          segments,
          paLevel,
          priority,
          preDelayMs: INTERRUPT_RECOVERY_PAUSE_MS,
        });
        void this.drainAnnouncementQueue(generation);
        return;
      }

      // Lower-priority request while higher-priority plays: keep only latest queued item to play after completion
      this.announcementQueue = this.announcementQueue.filter((item) => item.priority > priority);
      this.announcementQueue.push({
        segments,
        paLevel,
        priority,
        preDelayMs: CHIME_TO_VOICE_PAUSE_MS,
      });
      return;
    }

    const generation = ++this.announcementGeneration;
    this.announcementQueue.push({
      segments,
      paLevel,
      priority,
      preDelayMs: 0,
    });
    void this.drainAnnouncementQueue(generation);
  }

  private async drainAnnouncementQueue(generation: number): Promise<void> {
    this.isAnnouncementPlaying = true;
    try {
      while (generation === this.announcementGeneration && this.announcementQueue.length > 0) {
        const item = this.announcementQueue.shift()!;
        this.activeAnnouncementPriority = item.priority;

        // Pre-fetch and decode every unique clip across all segments while pre-delay + chime play
        const filePromises = new Map<string, Promise<AudioBuffer | null>>();
        for (const seg of item.segments) {
          for (const token of seg.tokens) {
            if (token !== PAUSE && !filePromises.has(token)) {
              filePromises.set(token, this.loadAnnouncementBuffer(token));
            }
          }
        }

        if (item.preDelayMs > 0) {
          await this.waitCancellable(item.preDelayMs, generation);
          if (generation !== this.announcementGeneration) return;
        }

        // 1. Play M7 3-note electric-piano chime (strictly single-channel)
        await this.playM7Chime(item.paLevel, generation);
        if (generation !== this.announcementGeneration) return;

        // 2. Clean 200ms pause before first voice clip
        await this.waitCancellable(CHIME_TO_VOICE_PAUSE_MS, generation);
        if (generation !== this.announcementGeneration) return;

        // 3. Play each segment strictly sequentially (250ms pause between TR -> stitched EN)
        let playedAnySegment = false;
        for (const seg of item.segments) {
          const decodedMap = new Map<string, AudioBuffer | null>();
          for (const token of seg.tokens) {
            if (token === PAUSE || decodedMap.has(token)) continue;
            const buffer = await (filePromises.get(token) ?? this.loadAnnouncementBuffer(token));
            if (generation !== this.announcementGeneration) return;
            decodedMap.set(token, buffer);
          }

          if (!this.ctx || !this.paInputGain) continue;
          const hasPlayableBuffer = seg.tokens.some(
            (token) => token !== PAUSE && decodedMap.get(token) != null,
          );
          if (!hasPlayableBuffer) continue;

          if (playedAnySegment) {
            await this.waitCancellable(BETWEEN_CLIPS_PAUSE_MS, generation);
            if (generation !== this.announcementGeneration) return;
          }

          if (seg.stitched) {
            await this.playStitchedSequenceThroughPa(
              seg.tokens,
              decodedMap,
              item.paLevel,
              generation,
            );
          } else {
            const firstFile = seg.tokens.find((token): token is string => token !== PAUSE);
            const buffer = firstFile ? decodedMap.get(firstFile) : null;
            if (buffer) {
              await this.playClipThroughPa(buffer, item.paLevel, generation);
            }
          }
          if (generation !== this.announcementGeneration) return;
          playedAnySegment = true;
        }
      }
    } finally {
      if (generation === this.announcementGeneration) {
        this.isAnnouncementPlaying = false;
        this.activeAnnouncementPriority = 0;
      }
    }
  }

  private haltActiveAudio(): void {
    // 1. Cancel any pending sleep timer immediately so superseded coroutine exits cleanly
    if (this.activeWaitTimer !== null) {
      window.clearTimeout(this.activeWaitTimer);
      this.activeWaitTimer = null;
    }
    if (this.activeWaitResolve) {
      const resolve = this.activeWaitResolve;
      this.activeWaitResolve = null;
      resolve();
    }

    // 2. Immediately silence & stop all active chime oscillators
    if (this.activeChimeGain && this.ctx) {
      const now = this.ctx.currentTime;
      const chimeGain = this.activeChimeGain;
      this.activeChimeGain = null;
      try {
        chimeGain.gain.cancelScheduledValues(now);
        chimeGain.gain.setTargetAtTime(0, now, 0.01);
      } catch {
        // Ignore
      }
      window.setTimeout(() => {
        try {
          chimeGain.disconnect();
        } catch {
          // Ignore
        }
      }, 60);
    } else {
      this.activeChimeGain = null;
    }

    if (this.activeChimeOscs.length > 0) {
      const oscs = this.activeChimeOscs;
      this.activeChimeOscs = [];
      const stopAt = this.ctx ? this.ctx.currentTime + 0.035 : 0;
      for (const osc of oscs) {
        try {
          osc.stop(stopAt);
        } catch {
          // Ignore already-stopped oscillator
        }
      }
    }

    // 3. Immediately silence & stop all active/future-scheduled MP3 voice sources and resolve Promise
    if (this.activeVoiceSources.length > 0 || this.activeVoiceGain || this.activeVoiceResolve) {
      const entries = this.activeVoiceSources;
      const gain = this.activeVoiceGain;
      const resolve = this.activeVoiceResolve;
      this.activeVoiceSources = [];
      this.activeVoiceGain = null;
      this.activeVoiceResolve = null;

      for (const entry of entries) {
        entry.source.onended = null;
      }

      if (this.ctx && gain) {
        const now = this.ctx.currentTime;
        try {
          gain.gain.cancelScheduledValues(now);
          gain.gain.setTargetAtTime(0, now, 0.012);
        } catch {
          // Ignore
        }
        for (const entry of entries) {
          try {
            if (entry.startTime > now + 0.005) {
              // Abort future-scheduled stitched clips immediately before they ever begin
              entry.source.stop(0);
              entry.source.disconnect();
            } else {
              entry.source.stop(now + 0.04);
            }
          } catch {
            // Ignore already-stopped source
          }
        }
        window.setTimeout(() => {
          try {
            gain.disconnect();
          } catch {
            // Ignore
          }
        }, 60);
      } else {
        for (const entry of entries) {
          try {
            entry.source.stop();
          } catch {
            // Ignore
          }
        }
      }
      resolve?.();
    }
  }

  private async playM7Chime(paLevel: number, generation: number): Promise<void> {
    if (!this.ctx || !this.paInputGain || generation !== this.announcementGeneration) return;
    this.ensureRunning();

    // Ensure strict single-channel exclusivity before spawning chime nodes
    this.haltActiveAudio();
    if (generation !== this.announcementGeneration || !this.ctx || !this.paInputGain) return;

    const now = this.ctx.currentTime + 0.02;
    const chimeBusGain = this.ctx.createGain();
    chimeBusGain.gain.setValueAtTime(1.0, now);
    chimeBusGain.connect(this.paInputGain);
    this.activeChimeGain = chimeBusGain;

    const oscs: OscillatorNode[] = [];
    // Warm 3-note electric-piano triad arpeggio inspired by Istanbul Metro M7 chime
    const notes = [349.23, 440.0, 523.25]; // F4 -> A4 -> C5

    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.28;
      const freq = notes[i];

      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const noteGain = this.ctx.createGain();
      const overtoneGain = this.ctx.createGain();

      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(freq, start);
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(freq * 2, start);
      overtoneGain.gain.setValueAtTime(0.28, start);
      overtoneGain.gain.exponentialRampToValueAtTime(0.01, start + 0.38);

      noteGain.gain.setValueAtTime(0.0001, start);
      noteGain.gain.linearRampToValueAtTime(0.46 * paLevel, start + 0.016);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.78);

      osc1.connect(noteGain);
      osc2.connect(overtoneGain);
      overtoneGain.connect(noteGain);
      noteGain.connect(chimeBusGain);

      osc1.start(start);
      osc2.start(start);
      osc1.stop(start + 0.8);
      osc2.stop(start + 0.8);
      oscs.push(osc1, osc2);
    }

    this.activeChimeOscs = oscs;
    await this.waitCancellable(CHIME_DURATION_MS, generation);

    if (this.activeChimeGain === chimeBusGain) {
      this.activeChimeGain = null;
      this.activeChimeOscs = [];
      try {
        chimeBusGain.disconnect();
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Trims leading and trailing silence below `threshold` while retaining a 14ms safety margin
   * and applying a 9ms micro fade-in/fade-out at both edges for click-free bilingual stitching.
   */
  public trimSilence(buffer: AudioBuffer, threshold = SILENCE_TRIM_THRESHOLD): AudioBuffer {
    if (!this.ctx || buffer.length === 0) return buffer;

    const numChannels = buffer.numberOfChannels;
    const length = buffer.length;
    let firstActive = length;
    let lastActive = -1;

    for (let ch = 0; ch < numChannels; ch++) {
      const data = buffer.getChannelData(ch);
      let chFirst = 0;
      while (chFirst < firstActive && Math.abs(data[chFirst]) < threshold) {
        chFirst++;
      }
      if (chFirst < firstActive) {
        firstActive = chFirst;
      }

      let chLast = length - 1;
      while (chLast > lastActive && Math.abs(data[chLast]) < threshold) {
        chLast--;
      }
      if (chLast > lastActive) {
        lastActive = chLast;
      }
    }

    if (lastActive < firstActive) return buffer;

    const marginSamples = Math.round(buffer.sampleRate * SILENCE_TRIM_MARGIN_SEC);
    const startSample = Math.max(0, firstActive - marginSamples);
    const endSample = Math.min(length, lastActive + 1 + marginSamples);
    const trimmedLength = endSample - startSample;
    if (trimmedLength <= 0) return buffer;

    const trimmed = this.ctx.createBuffer(numChannels, trimmedLength, buffer.sampleRate);
    const fadeSamples = Math.min(
      Math.round(buffer.sampleRate * SILENCE_TRIM_FADE_SEC),
      Math.floor(trimmedLength / 2),
    );

    for (let ch = 0; ch < numChannels; ch++) {
      const src = buffer.getChannelData(ch);
      const dst = trimmed.getChannelData(ch);
      dst.set(src.subarray(startSample, endSample));

      for (let i = 0; i < fadeSamples; i++) {
        const ramp = i / fadeSamples;
        dst[i] *= ramp;
        dst[trimmedLength - 1 - i] *= ramp;
      }
    }

    return trimmed;
  }

  private getTrimmedBuffer(filename: string, raw: AudioBuffer): AudioBuffer {
    const cached = this.trimmedBufferCache.get(filename);
    if (cached) return cached;
    const trimmed = this.trimSilence(raw, SILENCE_TRIM_THRESHOLD);
    this.trimmedBufferCache.set(filename, trimmed);
    return trimmed;
  }

  private playClipThroughPa(
    buffer: AudioBuffer,
    paLevel: number,
    generation: number,
  ): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ctx || !this.paInputGain || generation !== this.announcementGeneration) {
        resolve();
        return;
      }

      // Guarantee no concurrent voice or chime source exists before starting this clip
      if (this.activeVoiceSources.length > 0 || this.activeChimeOscs.length > 0) {
        this.haltActiveAudio();
        if (generation !== this.announcementGeneration || !this.ctx || !this.paInputGain) {
          resolve();
          return;
        }
      }

      this.ensureRunning();
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;

      const gain = this.ctx.createGain();
      gain.gain.value = 1.15 * paLevel;

      source.connect(gain);
      gain.connect(this.paInputGain);

      const startTime = this.ctx.currentTime;
      this.activeVoiceSources = [{ source, startTime }];
      this.activeVoiceGain = gain;
      this.activeVoiceResolve = resolve;

      source.onended = () => {
        if (this.activeVoiceGain === gain) {
          this.activeVoiceSources = [];
          this.activeVoiceGain = null;
          this.activeVoiceResolve = null;
        }
        try {
          gain.disconnect();
        } catch {
          // Ignore
        }
        resolve();
      };

      try {
        source.start();
      } catch {
        if (this.activeVoiceGain === gain) {
          this.activeVoiceSources = [];
          this.activeVoiceGain = null;
          this.activeVoiceResolve = null;
        }
        try {
          gain.disconnect();
        } catch {
          // Ignore
        }
        resolve();
      }
    });
  }

  private playStitchedSequenceThroughPa(
    tokens: PhraseToken[],
    decodedMap: Map<string, AudioBuffer | null>,
    paLevel: number,
    generation: number,
  ): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ctx || !this.paInputGain || generation !== this.announcementGeneration) {
        resolve();
        return;
      }

      // Guarantee strict single-channel exclusivity before scheduling stitched sequence
      if (this.activeVoiceSources.length > 0 || this.activeChimeOscs.length > 0) {
        this.haltActiveAudio();
        if (generation !== this.announcementGeneration || !this.ctx || !this.paInputGain) {
          resolve();
          return;
        }
      }

      const plan: Array<{ buffer: AudioBuffer; offsetSec: number }> = [];
      let offsetSec = 0;
      let pendingGapSec = 0;

      for (const token of tokens) {
        if (token === PAUSE) {
          if (plan.length > 0) {
            pendingGapSec = Math.max(pendingGapSec, SENTENCE_PAUSE_SEC);
          }
          continue;
        }

        const raw = decodedMap.get(token);
        if (!raw) continue;
        const trimmed = this.getTrimmedBuffer(token, raw);

        if (plan.length > 0) {
          offsetSec += pendingGapSec > 0 ? pendingGapSec : WORD_STITCH_GAP_SEC;
        }
        plan.push({ buffer: trimmed, offsetSec });
        offsetSec += trimmed.duration;
        pendingGapSec = 0;
      }

      if (plan.length === 0) {
        resolve();
        return;
      }

      this.ensureRunning();
      const ctx = this.ctx;
      const baseTime = ctx.currentTime + SCHEDULE_LOOKAHEAD_SEC;

      const seqGain = ctx.createGain();
      seqGain.gain.value = 1.15 * paLevel;
      seqGain.connect(this.paInputGain);

      const scheduled: ScheduledVoiceEntry[] = [];
      for (const step of plan) {
        const source = ctx.createBufferSource();
        source.buffer = step.buffer;
        source.connect(seqGain);
        scheduled.push({ source, startTime: baseTime + step.offsetSec });
      }

      this.activeVoiceSources = scheduled;
      this.activeVoiceGain = seqGain;
      this.activeVoiceResolve = resolve;

      const lastEntry = scheduled[scheduled.length - 1];
      const cleanupAndResolve = () => {
        if (this.activeVoiceGain === seqGain) {
          this.activeVoiceSources = [];
          this.activeVoiceGain = null;
          this.activeVoiceResolve = null;
        }
        try {
          seqGain.disconnect();
        } catch {
          // Ignore
        }
        resolve();
      };

      lastEntry.source.onended = cleanupAndResolve;

      try {
        for (const entry of scheduled) {
          entry.source.start(entry.startTime);
        }
      } catch {
        for (const entry of scheduled) {
          try {
            entry.source.stop();
          } catch {
            // Ignore
          }
        }
        cleanupAndResolve();
      }
    });
  }

  private loadAnnouncementBuffer(filename: string): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(filename);
    if (cached) return cached;

    const url = `${import.meta.env.BASE_URL}assets/audio/announcements/${filename}`;
    const promise = fetch(url)
      .then((res) => {
        if (!res.ok) return null;
        return res.arrayBuffer();
      })
      .then((arrayBuf) => {
        if (!arrayBuf || !this.ctx) return null;
        return this.ctx.decodeAudioData(arrayBuf.slice(0));
      })
      .catch(() => null)
      .then((decoded) => {
        if (!decoded) {
          this.bufferCache.delete(filename);
        }
        return decoded;
      });

    this.bufferCache.set(filename, promise);
    return promise;
  }

  private playRailJointPair(intensity: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    for (const delay of [0, 0.11]) {
      const t = now + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(148, t);
      osc.frequency.exponentialRampToValueAtTime(52, t + 0.065);
      gain.gain.setValueAtTime(0.11 * intensity, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
      osc.connect(gain);
      gain.connect(this.sfxGain);
      osc.start(t);
      osc.stop(t + 0.08);
    }
  }

  private playDoorWarningPulse(level: number): void {
    if (!this.ctx || !this.sfxGain) return;
    const now = this.ctx.currentTime;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const osc2Gain = this.ctx.createGain();
    const gain = this.ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(980, now);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(1960, now);
    osc2Gain.gain.value = 0.22;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.008);
    gain.gain.setValueAtTime(level, now + 0.125);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.155);

    osc1.connect(gain);
    osc2.connect(osc2Gain);
    osc2Gain.connect(gain);
    gain.connect(this.sfxGain);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.165);
    osc2.stop(now + 0.165);
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.muted ? 0 : this.volume;
    const gainParam = this.masterGain.gain;
    gainParam.cancelScheduledValues(now);
    gainParam.setTargetAtTime(target, now, 0.02);
  }

  private waitCancellable(ms: number, generation: number): Promise<void> {
    if (generation !== this.announcementGeneration || ms <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      if (this.activeWaitTimer !== null) {
        window.clearTimeout(this.activeWaitTimer);
        this.activeWaitTimer = null;
      }
      this.activeWaitResolve = resolve;
      this.activeWaitTimer = window.setTimeout(() => {
        this.activeWaitTimer = null;
        if (this.activeWaitResolve === resolve) {
          this.activeWaitResolve = null;
        }
        resolve();
      }, ms);
    });
  }

  private loadPreferences(): void {
    try {
      const savedVol = window.localStorage.getItem(STORAGE_VOLUME_KEY);
      if (savedVol !== null) {
        const parsed = Number(savedVol);
        if (Number.isFinite(parsed)) {
          this.volume = Math.max(0, Math.min(1, parsed));
        }
      }
      const savedMuted = window.localStorage.getItem(STORAGE_MUTED_KEY);
      if (savedMuted === 'true') {
        this.muted = true;
      }
    } catch {
      // Ignore storage restrictions
    }
  }

  private savePreferences(): void {
    try {
      window.localStorage.setItem(STORAGE_VOLUME_KEY, String(this.volume));
      window.localStorage.setItem(STORAGE_MUTED_KEY, String(this.muted));
    } catch {
      // Ignore storage restrictions
    }
  }

  private notify(): void {
    const state = { volume: this.volume, muted: this.muted };
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}
