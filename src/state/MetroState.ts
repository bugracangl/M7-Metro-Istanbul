import { DEFAULT_STATION_INDEX, getStationByIndex, type StationData } from '../data/stations';

export type MetroDirection = 'MAHMUTBEY' | 'YILDIZ';
export type TrainPhase = 'APPROACHING' | 'DOCKED' | 'DEPARTING' | 'IN_TUNNEL';
export type PlayerZone = 'CONCOURSE' | 'PLATFORM' | 'TRAIN';
export type TimeScaleValue = 1 | 5 | 10;

type StateListener = (state: MetroState) => void;

const TIME_SCALE_CYCLE: readonly TimeScaleValue[] = [1, 5, 10];

export class MetroState {
  private _currentStationIndex: number = DEFAULT_STATION_INDEX;
  private _direction: MetroDirection = 'MAHMUTBEY';
  private _trainPhase: TrainPhase = 'DOCKED';
  private _playerZone: PlayerZone = 'PLATFORM';
  private _timeScale: TimeScaleValue = 1;
  public simTimeSeconds = 0;
  private readonly listeners = new Set<StateListener>();

  get currentStationIndex(): number {
    return this._currentStationIndex;
  }

  set currentStationIndex(value: number) {
    const clamped = Math.max(0, Math.min(16, Math.floor(value)));
    if (this._currentStationIndex === clamped) return;
    this._currentStationIndex = clamped;
    this.notify();
  }

  get direction(): MetroDirection {
    return this._direction;
  }

  set direction(value: MetroDirection) {
    if (this._direction === value) return;
    this._direction = value;
    this.notify();
  }

  get trainPhase(): TrainPhase {
    return this._trainPhase;
  }

  set trainPhase(value: TrainPhase) {
    if (this._trainPhase === value) return;
    this._trainPhase = value;
    this.notify();
  }

  get playerZone(): PlayerZone {
    return this._playerZone;
  }

  set playerZone(value: PlayerZone) {
    if (this._playerZone === value) return;
    this._playerZone = value;
    this.notify();
  }

  get timeScale(): TimeScaleValue {
    return this._timeScale;
  }

  set timeScale(value: TimeScaleValue) {
    if (this._timeScale === value) return;
    this._timeScale = value;
    this.notify();
  }

  getCurrentStation(): StationData {
    return getStationByIndex(this._currentStationIndex);
  }

  cycleTimeScale(): TimeScaleValue {
    const idx = TIME_SCALE_CYCLE.indexOf(this._timeScale);
    const next = TIME_SCALE_CYCLE[(idx + 1) % TIME_SCALE_CYCLE.length];
    this.timeScale = next;
    return next;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this);
    }
  }
}
