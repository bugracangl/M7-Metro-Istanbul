import './style.css';
import { AudioManager } from './audio/AudioManager';
import { GameEngine } from './core/GameEngine';
import { InteractionSystem } from './core/InteractionSystem';
import { PlayerController } from './core/PlayerController';
import { MetroState } from './state/MetroState';
import { HUD } from './ui/HUD';
import { StationManager } from './world/StationManager';
import { TrainController } from './world/TrainController';

function bootstrap(): void {
  const container = document.getElementById('app');
  if (!container) {
    throw new Error('Root #app container not found.');
  }

  const metroState = new MetroState();
  const engine = new GameEngine(container);
  const player = new PlayerController(engine.camera, engine.renderer.domElement);
  const interaction = new InteractionSystem(engine.camera);
  const audioManager = new AudioManager();
  const stationManager = new StationManager(
    engine,
    player,
    interaction,
    metroState,
  );
  const trainController = new TrainController(
    engine.scene,
    engine.camera,
    player,
    metroState,
    stationManager,
  );

  // Sync train, tunnel, and initial station materials to the startup quality preset (e.g. Düşük clearcoat bypass)
  engine.syncObjectMaterialsForQuality(engine.scene);

  // Wire Web Audio operational SFX & 17-station announcements
  stationManager.onTurnstileScan(() => {
    audioManager.playTurnstileBeep();
  });

  trainController.onApproachingStation((nextStation, meta) => {
    audioManager.playApproachingAnnouncement(
      nextStation,
      metroState.playerZone,
      meta.serviceLine,
    );
  });

  trainController.onArrivedStation((station, meta) => {
    audioManager.playArrivalAnnouncement(station, metroState.playerZone, {
      isTerminal: meta.isTerminal,
      serviceLine: meta.serviceLine,
    });
  });

  trainController.onDoorsOpening(() => {
    audioManager.playDoorPneumaticHiss(metroState.playerZone);
  });

  trainController.onDoorsClosing(() => {
    audioManager.playDoorPneumaticHiss(metroState.playerZone);
  });

  const jumpToStation = (stationIndex: number, resumeAfter: boolean): void => {
    audioManager.stopAnnouncements();
    trainController.prepareForStationJump();
    stationManager.loadStation(stationIndex, 'initial');
    trainController.resetForNewStation();
    if (resumeAfter) {
      audioManager.unlock();
      player.lock();
    }
  };

  let hasStarted = false;

  const hud = new HUD(
    metroState,
    {
      onStartClick: (selectedStationIndex) => {
        audioManager.unlock();
        if (selectedStationIndex !== metroState.currentStationIndex) {
          jumpToStation(selectedStationIndex, false);
        }
        hasStarted = true;
        player.lock();
      },
      onStartStationPreview: (stationIndex) => {
        if (!hasStarted && stationIndex !== metroState.currentStationIndex) {
          jumpToStation(stationIndex, false);
        }
      },
      onResumeClick: () => {
        audioManager.unlock();
        player.lock();
      },
      onJumpStation: (stationIndex) => {
        jumpToStation(stationIndex, true);
      },
      onVolumeChange: (vol) => {
        audioManager.setVolume(vol);
      },
      onToggleMute: () => {
        audioManager.toggleMute();
      },
      onGraphicsQualityChange: (quality) => {
        engine.setGraphicsQuality(quality);
      },
    },
    {
      volume: audioManager.getVolume(),
      muted: audioManager.isMuted(),
      graphicsQuality: engine.getGraphicsQuality(),
      gpuInfo: engine.gpuInfo,
    },
  );

  audioManager.subscribe(({ volume, muted }) => {
    hud.syncAudioUI(volume, muted);
  });

  engine.onQualityChange((config) => {
    hud.syncGraphicsQuality(config.id);
  });

  interaction.setPromptHandler((promptText) => {
    hud.setInteractPrompt(promptText);
  });

  player.onLockChange((locked) => {
    interaction.setEnabled(locked);
    audioManager.setPaused(!locked);
    if (locked) {
      hasStarted = true;
      hud.setMode('PLAYING');
    } else if (hasStarted) {
      hud.setMode('PAUSED');
    } else {
      hud.setMode('START');
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.code === 'F3') {
      event.preventDefault();
      hud.toggleDebug();
    } else if (event.code === 'F7') {
      event.preventDefault();
      trainController.devTeleportCycle();
    } else if (event.code === 'F8') {
      event.preventDefault();
      if (trainController.isRiding() || metroState.playerZone === 'TRAIN') {
        return;
      }
      audioManager.stopAnnouncements();
      trainController.prepareForStationJump();
      stationManager.cycleStation();
      trainController.resetForNewStation();
    } else if (event.code === 'F9') {
      event.preventDefault();
      metroState.cycleTimeScale();
    } else if (event.code === 'KeyM' && !event.repeat) {
      audioManager.toggleMute();
    } else if (event.code === 'Escape' && hasStarted && !player.isLocked) {
      hud.setMode('PAUSED');
    }
  });

  engine.onUpdate((deltaTime, fps) => {
    if (player.isLocked) {
      const sdt = deltaTime * metroState.timeScale;
      metroState.simTimeSeconds += sdt;
      player.update(deltaTime);
      trainController.update(deltaTime, sdt);
      stationManager.update(deltaTime, sdt, metroState.simTimeSeconds);
      audioManager.update(
        deltaTime,
        trainController.getAudioTelemetry(),
        metroState.playerZone,
      );
      interaction.update();
      const { speedKmh, etaSec } = trainController.getTelemetry();
      hud.updateTrainTelemetry(speedKmh, etaSec);
    } else {
      stationManager.update(0, 0, metroState.simTimeSeconds);
    }
    hud.updateFps(fps);
  });

  // Renderer & simulation diagnostics (threejs-debug-profiler standard)
  const diag = {
    renderer: engine.renderer.info,
    gpu: engine.gpuInfo,
    get state() {
      const foot = player.getFootPosition();
      const { speedKmh, etaSec } = trainController.getTelemetry();
      return {
        stationIndex: metroState.currentStationIndex,
        stationName: metroState.getCurrentStation().name,
        structureType: metroState.getCurrentStation().structureType,
        outdoorFactor: stationManager.getOutdoorFactor(),
        direction: metroState.direction,
        serviceLine: metroState.serviceLine,
        trainPhase: metroState.trainPhase,
        playerZone: metroState.playerZone,
        graphicsQuality: engine.getGraphicsQuality(),
        speedKmh,
        etaSec,
        foot,
      };
    },
    ...(import.meta.env.DEV
      ? {
          jumpToStation: (idx: number) => jumpToStation(idx, true),
          setCamera: (x: number, y: number, z: number, lx: number, ly: number, lz: number) => {
            player.setPosition(x, y, z);
            player.lookAt(lx, ly, lz);
          },
          stepSim: (seconds: number, step = 0.05) => {
            const steps = Math.max(1, Math.ceil(seconds / step));
            const dt = seconds / steps;
            for (let i = 0; i < steps; i++) {
              metroState.simTimeSeconds += dt;
              trainController.update(dt, dt);
              stationManager.update(dt, dt, metroState.simTimeSeconds);
            }
          },
          stepPlayer: (seconds: number, step = 0.02) => {
            const steps = Math.max(1, Math.ceil(seconds / step));
            const dt = seconds / steps;
            for (let i = 0; i < steps; i++) {
              player.update(dt);
              trainController.update(dt, 0);
            }
          },
          teleportCycle: () => trainController.devTeleportCycle(),
          lockPlayer: () => {
            hasStarted = true;
            player.lock();
          },
        }
      : {}),
  };
  (window as unknown as Record<string, unknown>).__THREE_GAME_DIAGNOSTICS__ = diag;

  engine.start();
}

bootstrap();
