import type { StationData } from '../data/stations';
import type { PlayerZone } from '../state/MetroState';

export interface MotorAudioTelemetry {
  speedRatio: number;
  accelMps2: number;
  trainZ: number;
  isClosingWarning: boolean;
}

type AudioStateListener = (state: { volume: number; muted: boolean }) => void;

const STORAGE_VOLUME_KEY = 'm7_audio_volume';
const STORAGE_MUTED_KEY = 'm7_audio_muted';
const VMAX_MPS = 22.2222;
const RAIL_JOINT_SPACING_M = 18.0;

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
  private readonly listeners = new Set<AudioStateListener>();

  private announcementToken = 0;
  private activeVoiceSource: AudioBufferSourceNode | null = null;
  private activeVoiceGain: GainNode | null = null;

  private railDistanceAcc = 0;
  private warningBeepTimer = 0;

  constructor() {
    this.loadPreferences();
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
    this.applyMasterGain();
    this.notify();
  }

  public setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.savePreferences();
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
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {
        // Ignore browser autoplay rejection outside user gesture
      });
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.ctx || !this.playStateGain) return;
    const now = this.ctx.currentTime;
    this.playStateGain.gain.setTargetAtTime(paused ? 0 : 1, now, 0.04);
    if (paused) {
      this.warningBeepTimer = 0;
    }
  }

  public stopAnnouncements(): void {
    this.announcementToken++;
    if (this.ctx && this.activeVoiceSource && this.activeVoiceGain) {
      const now = this.ctx.currentTime;
      const src = this.activeVoiceSource;
      const gain = this.activeVoiceGain;
      this.activeVoiceSource = null;
      this.activeVoiceGain = null;
      try {
        gain.gain.setTargetAtTime(0, now, 0.015);
        src.stop(now + 0.05);
      } catch {
        // Ignore already-stopped source
      }
    }
  }

  public playTurnstileBeep(): void {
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
    gain.gain.linearRampToValueAtTime(0.18, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.115);

    const osc2Gain = this.ctx.createGain();
    osc2Gain.gain.value = 0.22;

    osc1.connect(gain);
    osc2.connect(osc2Gain);
    osc2Gain.connect(gain);
    gain.connect(this.sfxGain);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.13);
    osc2.stop(now + 0.13);
  }

  public playDoorPneumaticHiss(zone: PlayerZone): void {
    if (!this.ctx || !this.sfxGain || !this.whiteNoiseBuffer) return;
    const zoneGain = zone === 'TRAIN' ? 0.22 : zone === 'PLATFORM' ? 0.16 : 0.02;
    if (zoneGain <= 0.01) return;

    const now = this.ctx.currentTime;

    // Pneumatic air release hiss
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2100, now);
    filter.frequency.exponentialRampToValueAtTime(950, now + 0.85);
    filter.Q.value = 1.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(zoneGain, now + 0.06);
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
    thump.frequency.setValueAtTime(115, now);
    thump.frequency.exponentialRampToValueAtTime(48, now + 0.11);
    thumpGain.gain.setValueAtTime(zoneGain * 0.65, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    thump.connect(thumpGain);
    thumpGain.connect(this.sfxGain);
    thump.start(now);
    thump.stop(now + 0.14);
  }

  public playApproachingAnnouncement(station: StationData, zone: PlayerZone): void {
    if (!this.ctx || !this.paInputGain) return;
    const paLevel = zone === 'TRAIN' ? 1.0 : zone === 'PLATFORM' ? 0.35 : 0;
    if (paLevel <= 0) return;

    const idx = String(station.index).padStart(2, '0');
    const trFile = `${idx}_approaching_tr.mp3`;
    const enFile = `${idx}_approaching_en.mp3`;
    void this.runAnnouncementSequence([trFile, enFile], paLevel);
  }

  public playArrivalAnnouncement(station: StationData, zone: PlayerZone): void {
    if (!this.ctx || !this.paInputGain) return;
    const paLevel = zone === 'TRAIN' ? 1.0 : zone === 'PLATFORM' ? 0.65 : 0.1;

    const idx = String(station.index).padStart(2, '0');
    const arrFile = `${idx}_arrival.mp3`;
    void this.runAnnouncementSequence([arrFile], paLevel);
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
    const accel = telemetry.accelMps2;

    // Spatial attenuation by player zone
    let zoneMix = 0.03;
    if (playerZone === 'TRAIN') {
      zoneMix = 1.0;
    } else if (playerZone === 'PLATFORM') {
      const dist = Math.abs(telemetry.trainZ);
      const prox = Math.max(0, 1 - dist / 135);
      zoneMix = prox * prox * 0.36;
    }

    // --- Hyundai Rotem IGBT VVVF Traction Inverter Pitch & Load Curve ---
    let baseFreq = 180;
    let carrierFreq = 540;
    let vvvfGainTarget = 0;

    if (s >= 0.012) {
      const isAccel = accel > 0.12;
      const isBraking = accel < -0.12;
      const loadFactor = isAccel ? 1.0 : isBraking ? 0.88 : 0.42;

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
      vvvfGainTarget = 0.125 * loadFactor * fadeEdge * zoneMix;
    }

    this.vvvfOsc1.frequency.setTargetAtTime(baseFreq, now, 0.035);
    this.vvvfOsc2.frequency.setTargetAtTime(baseFreq * 1.0045, now, 0.035);
    this.vvvfSubOsc.frequency.setTargetAtTime(carrierFreq, now, 0.04);
    this.vvvfFilter.frequency.setTargetAtTime(
      playerZone === 'TRAIN' ? 750 + s * 1550 : 520 + s * 750,
      now,
      0.05,
    );
    this.vvvfGain.gain.setTargetAtTime(vvvfGainTarget, now, 0.045);

    // --- Tunnel Airflow & Rolling Rumble ---
    const rumbleCutoff =
      playerZone === 'TRAIN' ? 110 + s * 620 : 85 + s * 320;
    const rumbleLevel = Math.pow(s, 1.2) * 0.26 * zoneMix;
    this.rumbleFilter.frequency.setTargetAtTime(rumbleCutoff, now, 0.05);
    this.rumbleGain.gain.setTargetAtTime(rumbleLevel, now, 0.05);

    // --- Constant Quiet Cabin HVAC Hum ---
    const hvacLevel = playerZone === 'TRAIN' ? 0.022 : playerZone === 'PLATFORM' ? 0.008 : 0.005;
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
        const warnVol = playerZone === 'TRAIN' ? 0.14 : 0.11;
        this.playDoorWarningPulse(warnVol);
      }
    } else {
      this.warningBeepTimer = 0;
    }
  }

  public dispose(): void {
    this.stopAnnouncements();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }

  private buildGraph(ctx: AudioContext): void {
    this.masterGain = ctx.createGain();
    this.playStateGain = ctx.createGain();
    this.playStateGain.gain.value = this.paused ? 0 : 1;

    this.playStateGain.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);
    this.applyMasterGain();

    // Direct SFX bus
    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = 1.0;
    this.sfxGain.connect(this.playStateGain);

    // --- Cabin PA Speaker Filter Chain (HPF 320 Hz -> Presence -> LPF 3800 Hz -> Dry + Metallic Cabin Convolver) ---
    this.paInputGain = ctx.createGain();
    this.paInputGain.gain.value = 0.95;

    const hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = 320;
    hpf.Q.value = 0.7;

    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 1450;
    presence.Q.value = 1.1;
    presence.gain.value = 2.5;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = 3800;
    lpf.Q.value = 0.8;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.82;

    const convolver = ctx.createConvolver();
    convolver.buffer = this.createMetallicCabinImpulse(ctx, 0.38);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.22;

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
    this.vvvfFilter.frequency.value = 900;
    this.vvvfFilter.Q.value = 1.4;

    this.vvvfOsc1 = ctx.createOscillator();
    this.vvvfOsc1.type = 'sine';
    this.vvvfOsc1.frequency.value = 180;

    this.vvvfOsc2 = ctx.createOscillator();
    this.vvvfOsc2.type = 'triangle';
    this.vvvfOsc2.frequency.value = 181;
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.45;

    this.vvvfSubOsc = ctx.createOscillator();
    this.vvvfSubOsc.type = 'sine';
    this.vvvfSubOsc.frequency.value = 540;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.28;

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
    this.rumbleFilter.frequency.value = 140;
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
        const decay = Math.pow(1 - t, 3.2);
        const earlyTap = i === 420 || i === 980 || i === 1640 ? 0.5 : 0;
        data[i] = ((Math.random() * 2 - 1) * 0.45 + earlyTap) * decay;
      }
    }
    return buffer;
  }

  private async runAnnouncementSequence(files: string[], paLevel: number): Promise<void> {
    if (!this.ctx || !this.paInputGain) return;
    this.stopAnnouncements();
    const token = this.announcementToken;

    // Pre-fetch all clips in parallel while chime plays
    const bufferPromises = files.map((file) => this.loadAnnouncementBuffer(file));

    // 1. Play M7 3-note electric-piano chime through PA
    this.scheduleM7Chime(paLevel);
    await this.waitMs(1480);
    if (token !== this.announcementToken) return;

    // 2. Play each decoded MP3 clip sequentially
    for (let i = 0; i < bufferPromises.length; i++) {
      const buffer = await bufferPromises[i];
      if (token !== this.announcementToken) return;
      if (!buffer || !this.ctx || !this.paInputGain) continue;

      await this.playBufferThroughPa(buffer, paLevel, token);
      if (token !== this.announcementToken) return;

      if (i < bufferPromises.length - 1) {
        await this.waitMs(280);
        if (token !== this.announcementToken) return;
      }
    }
  }

  private scheduleM7Chime(paLevel: number): void {
    if (!this.ctx || !this.paInputGain) return;
    const now = this.ctx.currentTime + 0.02;
    // Warm 3-note electric-piano triad arpeggio inspired by Istanbul Metro M7 chime
    const notes = [349.23, 440.0, 523.25]; // F4 -> A4 -> C5

    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.34;
      const freq = notes[i];

      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const noteGain = this.ctx.createGain();
      const overtoneGain = this.ctx.createGain();

      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(freq, start);
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(freq * 2, start);
      overtoneGain.gain.setValueAtTime(0.24, start);
      overtoneGain.gain.exponentialRampToValueAtTime(0.01, start + 0.45);

      noteGain.gain.setValueAtTime(0.0001, start);
      noteGain.gain.linearRampToValueAtTime(0.24 * paLevel, start + 0.018);
      noteGain.gain.exponentialRampToValueAtTime(0.0001, start + 1.15);

      osc1.connect(noteGain);
      osc2.connect(overtoneGain);
      overtoneGain.connect(noteGain);
      noteGain.connect(this.paInputGain);

      osc1.start(start);
      osc2.start(start);
      osc1.stop(start + 1.2);
      osc2.stop(start + 1.2);
    }
  }

  private playBufferThroughPa(
    buffer: AudioBuffer,
    paLevel: number,
    token: number,
  ): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ctx || !this.paInputGain || token !== this.announcementToken) {
        resolve();
        return;
      }
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;

      const gain = this.ctx.createGain();
      gain.gain.value = 0.92 * paLevel;

      source.connect(gain);
      gain.connect(this.paInputGain);

      this.activeVoiceSource = source;
      this.activeVoiceGain = gain;

      source.onended = () => {
        if (this.activeVoiceSource === source) {
          this.activeVoiceSource = null;
          this.activeVoiceGain = null;
        }
        resolve();
      };

      try {
        source.start();
      } catch {
        resolve();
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
      .catch(() => null);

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
      osc.frequency.setValueAtTime(145, t);
      osc.frequency.exponentialRampToValueAtTime(52, t + 0.065);
      gain.gain.setValueAtTime(0.055 * intensity, t);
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
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(980, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.01);
    gain.gain.setValueAtTime(level, now + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.muted ? 0 : this.volume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.025);
  }

  private waitMs(ms: number): Promise<void> {
    return new Promise((resolve) => {
      window.setTimeout(resolve, ms);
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
