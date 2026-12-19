// @ts-nocheck
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { app, BrowserWindow, ipcMain, net, powerSaveBlocker, session } = require('electron');

// Real-time desktop audio & MIDI performance switches (Windows WASAPI / macOS CoreAudio)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-ipc-flooding-protection');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('disable-hang-monitor');

let mainWindow = null;
let powerSaveId = null;
let fluidProc = null;
let currentSampleRate = 48000;
let currentBufferFrames = 128;
let currentDeviceId = 'default';

const fluidCacheDir = path.join(os.tmpdir(), 'workestra-fluidsynth-cache');
fs.mkdirSync(fluidCacheDir, { recursive: true });

// Dedicated FluidSynth MIDI channel per workstation module (with independent Synth A/B/C layers)
const MODULE_CHANNEL = {
  pianoA: 0,
  pianoB: 1,
  organA: 2,
  organB: 3,
  strings: 4,
  synth: 5,
  synthA: 5,
  pads: 6,
  synthB: 7,
  synthC: 8,
  drums: 9,
};

const soundBankByTimbre = new Map(); // timbreId -> { sfId, format, path, presetIndex }
const wavBankByTimbre = new Map(); // timbreId -> { path, format }
const channelTimbreMap = new Map(); // ch -> timbreId
const channelPresetSig = new Map(); // ch -> string
const activeNotesByChannel = new Map(); // ch -> Set<number>
const activePadNotes = [];
const drumLoopTimers = new Map(); // padId -> NodeJS.Timeout
const activeWavProcs = new Set(); // ChildProcess for one-shots
const drumWavLoopState = new Map(); // padId -> { active: boolean, proc: ChildProcess | null }
let padWavLoopState = { active: false, proc: null };
let nextSfId = 1;
let telemetryTimer = null;
let lastSyncState = null;
let currentEqBrightnessOffset = 0; // -18..+18 MIDI CC74 offset from 8-band EQ
let currentEqGainTrim = 1.0;
let lastNativeKeyNoiseMs = 0;
let realismWavPaths = null;

function createPcmWavFile(outPath, durationSec, genSample) {
  const sampleRate = 44100;
  const numSamples = Math.max(128, Math.floor(sampleRate * durationSec));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, genSample(i, numSamples, sampleRate)));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  fs.writeFileSync(outPath, buf);
  return outPath;
}

function ensureRealismWavCache() {
  if (realismWavPaths) return realismWavPaths;
  realismWavPaths = {
    pedalDown: createPcmWavFile(
      path.join(fluidCacheDir, '__workestra_pedal_down.wav'),
      0.13,
      (i, n, sr) =>
        Math.exp(-i / (n * 0.24)) *
        (Math.sin((2 * Math.PI * 82 * i) / sr) * 0.55 + (Math.random() * 2 - 1) * 0.28)
    ),
    pedalUp: createPcmWavFile(
      path.join(fluidCacheDir, '__workestra_pedal_up.wav'),
      0.16,
      (i, n, sr) =>
        Math.exp(-i / (n * 0.32)) *
        (Math.sin((2 * Math.PI * 145 * i) / sr) * 0.35 + (Math.random() * 2 - 1) * 0.25)
    ),
    keyDown: createPcmWavFile(
      path.join(fluidCacheDir, '__workestra_key_down.wav'),
      0.05,
      (i, n, sr) =>
        Math.exp(-i / (n * 0.25)) *
        (Math.sin((2 * Math.PI * 130 * i) / sr) * 0.45 + (Math.random() * 2 - 1) * 0.3)
    ),
    keyUp: createPcmWavFile(
      path.join(fluidCacheDir, '__workestra_key_up.wav'),
      0.04,
      (i, n, sr) =>
        Math.exp(-i / (n * 0.22)) *
        (Math.sin((2 * Math.PI * 240 * i) / sr) * 0.38 + (Math.random() * 2 - 1) * 0.26)
    ),
  };
  return realismWavPaths;
}

function detectFluidBinary() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(
      path.join(
        process.resourcesPath,
        'fluidsynth',
        process.platform === 'win32' ? 'fluidsynth.exe' : 'fluidsynth'
      )
    );
  }
  if (process.platform === 'darwin') {
    candidates.push(
      '/opt/homebrew/bin/fluidsynth',
      '/usr/local/bin/fluidsynth',
      '/opt/local/bin/fluidsynth',
      '/usr/bin/fluidsynth'
    );
  } else if (process.platform === 'win32') {
    candidates.push(
      'C:\\ProgramData\\chocolatey\\bin\\fluidsynth.exe',
      'C:\\tools\\fluidsynth\\bin\\fluidsynth.exe',
      path.join(os.homedir(), 'scoop', 'shims', 'fluidsynth.exe')
    );
  } else {
    candidates.push('/usr/bin/fluidsynth', '/usr/local/bin/fluidsynth');
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      return c;
    }
  }

  const probe = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(probe, ['fluidsynth'], { encoding: 'utf8' });
  if (res.status === 0 && res.stdout) {
    const found = res.stdout.split(/\r?\n/)[0].trim();
    if (found) return found;
  }
  return null;
}

function getDefaultDriver() {
  if (process.platform === 'win32') return 'wasapi';
  if (process.platform === 'darwin') return 'coreaudio';
  return 'alsa';
}

function listNativeAudioDevices() {
  const driver = getDefaultDriver().toUpperCase();
  const list = [];
  if (process.platform === 'darwin') {
    try {
      const res = spawnSync('system_profiler', ['SPAudioDataType', '-json'], {
        encoding: 'utf8',
        timeout: 2500,
      });
      if (res.status === 0 && res.stdout) {
        const parsed = JSON.parse(res.stdout);
        const sections = parsed?.SPAudioDataType || [];
        for (const sec of sections) {
          const items = Array.isArray(sec?._items) ? sec._items : [];
          for (const item of items) {
            const outChannels = Number(item?.coreaudio_output_source ? 2 : item?.coreaudio_device_output || 0);
            const name = item?._name;
            if (name && (outChannels > 0 || item?.coreaudio_default_audio_output_device || /uca|usb|output|built-in|speaker|headphone|interface|audio/i.test(name))) {
              list.push({ id: name, name, driver: 'CoreAudio' });
            }
          }
        }
      }
    } catch {
      // fallback below
    }
  }
  if (list.length === 0) {
    list.push({ id: 'default', name: `Saída Padrão (${driver})`, driver });
  }
  return list;
}

function sendTelemetry(ev) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('native-audio-telemetry', ev);
  }
}

function writeFluidCmd(line) {
  if (fluidProc && fluidProc.stdin && !fluidProc.stdin.destroyed) {
    fluidProc.stdin.write(`${line}\n`);
  }
}

function getTotalActiveVoices() {
  let count = 0;
  for (const s of activeNotesByChannel.values()) count += s.size;
  count += activeWavProcs.size;
  if (padWavLoopState.active) count += 1;
  return count;
}

function emitMeterTelemetry() {
  const meters = {};
  for (const [mod, ch] of Object.entries(MODULE_CHANNEL)) {
    const cnt = activeNotesByChannel.get(ch)?.size || 0;
    meters[mod] = cnt > 0 ? Math.min(1, 0.28 + cnt * 0.14) : 0;
  }
  if (padWavLoopState.active) {
    meters.pads = Math.max(meters.pads || 0, 0.55);
  }
  if (activeWavProcs.size > 0 || drumWavLoopState.size > 0) {
    meters.drums = Math.max(meters.drums || 0, 0.6);
  }
  sendTelemetry({
    type: 'meters',
    meters,
    activeVoices: getTotalActiveVoices(),
  });
}

function reloadCachedSoundFonts() {
  channelPresetSig.clear();
  let reloadId = 1;
  for (const [timbreId, entry] of soundBankByTimbre.entries()) {
    if (fs.existsSync(entry.path)) {
      entry.sfId = reloadId++;
      writeFluidCmd(`load "${entry.path}"`);
    } else {
      soundBankByTimbre.delete(timbreId);
    }
  }
  nextSfId = reloadId;
  if (lastSyncState) {
    applySyncStateToFluid(lastSyncState);
  }
}

function startFluidSynth(sampleRate = 48000, bufferFrames = 128, deviceId = 'default', driverOverride = null) {
  const bin = detectFluidBinary();
  if (!bin) {
    const err =
      process.platform === 'darwin'
        ? 'FluidSynth não encontrado. Instale com: brew install fluid-synth'
        : 'FluidSynth não encontrado no PATH ou em resources/fluidsynth.';
    sendTelemetry({ type: 'error', message: err });
    return {
      ok: false,
      driver: 'Nativo Indisponível',
      engine: 'FluidSynth não encontrado',
    };
  }

  if (fluidProc) {
    try {
      fluidProc.kill();
    } catch {
      // ignore
    }
    fluidProc = null;
  }

  currentSampleRate = sampleRate;
  currentBufferFrames = bufferFrames;
  currentDeviceId = deviceId || 'default';

  const driver = driverOverride || getDefaultDriver();
  const args = [
    '-a',
    driver,
    '-r',
    String(sampleRate),
    '-z',
    String(bufferFrames),
    '-o',
    'synth.polyphony=128',
    '-o',
    'audio.periods=2',
  ];

  if (currentDeviceId && currentDeviceId !== 'default') {
    if (driver === 'coreaudio') {
      args.push('-o', `audio.coreaudio.device=${currentDeviceId}`);
    } else if (driver === 'wasapi') {
      args.push('-o', `audio.wasapi.device=${currentDeviceId}`);
    } else if (driver === 'dsound') {
      args.push('-o', `audio.dsound.device=${currentDeviceId}`);
    }
  }

  args.push('-s');

  const env = {
    ...process.env,
    PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
  };

  fluidProc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env });

  fluidProc.stderr.on('data', (chunk) => {
    const msg = String(chunk || '').trim();
    if (msg && /error|failed|unable|cannot/i.test(msg)) {
      sendTelemetry({ type: 'error', message: `FluidSynth: ${msg}` });
    }
  });

  fluidProc.on('exit', (code) => {
    const exitedProc = fluidProc;
    if (exitedProc === fluidProc) {
      fluidProc = null;
    }
    if (process.platform === 'win32' && driver === 'wasapi' && code !== 0 && !driverOverride) {
      startFluidSynth(sampleRate, bufferFrames, deviceId, 'dsound');
    }
  });

  reloadCachedSoundFonts();

  if (!telemetryTimer) {
    telemetryTimer = setInterval(emitMeterTelemetry, 65);
  }

  return {
    ok: true,
    driver: `${driver.toUpperCase()} (${currentDeviceId === 'default' ? 'Sistema' : currentDeviceId})`,
    engine: 'FluidSynth + CoreAudio WAV Native',
  };
}

function levelToCc7(level, headroom = 0.76) {
  const norm = Math.max(0, Math.min(100, Number(level) || 0)) / 100;
  if (norm <= 0) return 0;
  return Math.max(1, Math.min(127, Math.round(norm * 127 * headroom)));
}

function clampCc(val) {
  return Math.max(0, Math.min(127, Math.round(val)));
}

function assignChannelTimbre(ch, timbreId, presetIndexOverride, bankOverride, progOverride) {
  if (!timbreId) {
    channelTimbreMap.delete(ch);
    return;
  }
  channelTimbreMap.set(ch, timbreId);
  const bank = soundBankByTimbre.get(timbreId);
  if (!bank) return;
  const presetIdx = presetIndexOverride ?? bank.presetIndex ?? 0;
  const bankNum = bankOverride ?? bank.bank ?? 0;
  const progNum = progOverride ?? bank.program ?? presetIdx;
  const sig = `${bank.sfId}:${bankNum}:${progNum}`;
  if (channelPresetSig.get(ch) !== sig) {
    channelPresetSig.set(ch, sig);
    // SST: Only update program selection on channel for new notes; existing sustained voices keep ringing
    writeFluidCmd(`select ${ch} ${bank.sfId} ${bankNum} ${progNum}`);
  }
}

function applySyncStateToFluid(state) {
  if (!state) return;
  lastSyncState = state;
  const { piano, synth, organ, strings, pads, drums } = state;
  const anySolo = Boolean(piano?.solo || synth?.solo || strings?.solo);

  const pianoAudible = Boolean(piano?.on) && (!anySolo || Boolean(piano?.solo));
  const organAudible = Boolean(organ?.on) && !anySolo;
  const stringsAudible = Boolean(strings?.on) && (!anySolo || Boolean(strings?.solo));
  const synthAudible = Boolean(synth?.on) && (!anySolo || Boolean(synth?.solo));

  // Piano A & B (includes FELT tone, String Resonance reverb boost & Soft Pedal CC67)
  const feltA = piano?.channelA?.timbreTone === 'FELT';
  const feltB = piano?.channelB?.timbreTone === 'FELT';
  const strResBoost = piano?.stringRes ? 16 : 0;

  assignChannelTimbre(MODULE_CHANNEL.pianoA, piano?.channelA?.timbreId);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pianoA} 7 ${
      pianoAudible && piano?.channelA?.enabled ? levelToCc7(piano.channelA.level) : 0
    }`
  );
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pianoA} 74 ${clampCc(((piano?.channelA?.filterCutoff ?? 10) / 10) * 127 * (feltA ? 0.52 : 1) + currentEqBrightnessOffset)}`
  );
  writeFluidCmd(`cc ${MODULE_CHANNEL.pianoA} 67 ${feltA ? 112 : 0}`);
  writeFluidCmd(`cc ${MODULE_CHANNEL.pianoA} 72 ${piano?.softRelease ? 88 : 64}`);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pianoA} 91 ${clampCc(((piano?.channelA?.reverbMix ?? piano?.reverbMix ?? 35) / 100) * 105 + strResBoost)}`
  );

  assignChannelTimbre(MODULE_CHANNEL.pianoB, piano?.channelB?.timbreId);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pianoB} 7 ${
      pianoAudible && piano?.channelB?.enabled ? levelToCc7(piano.channelB.level) : 0
    }`
  );
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pianoB} 74 ${clampCc(((piano?.channelB?.filterCutoff ?? 10) / 10) * 127 * (feltB ? 0.52 : 1) + currentEqBrightnessOffset)}`
  );
  writeFluidCmd(`cc ${MODULE_CHANNEL.pianoB} 67 ${feltB ? 112 : 0}`);
  writeFluidCmd(`cc ${MODULE_CHANNEL.pianoB} 72 ${piano?.softRelease ? 88 : 64}`);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pianoB} 91 ${clampCc(((piano?.channelB?.reverbMix ?? piano?.reverbMix ?? 35) / 100) * 105 + strResBoost)}`
  );

  // Organ A & B
  assignChannelTimbre(MODULE_CHANNEL.organA, organ?.timbreId);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.organA} 7 ${
      organAudible && organ?.channelA?.enabled ? levelToCc7(organ.channelA.level) : 0
    }`
  );
  writeFluidCmd(`cc ${MODULE_CHANNEL.organA} 93 ${organ?.vibChorusOn ? 75 : 0}`);
  writeFluidCmd(`cc ${MODULE_CHANNEL.organA} 74 ${clampCc(96 + currentEqBrightnessOffset)}`);

  assignChannelTimbre(MODULE_CHANNEL.organB, organ?.timbreId);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.organB} 7 ${
      organAudible && organ?.channelB?.enabled ? levelToCc7(organ.channelB.level) : 0
    }`
  );
  writeFluidCmd(`cc ${MODULE_CHANNEL.organB} 93 ${organ?.vibChorusOn ? 75 : 0}`);
  writeFluidCmd(`cc ${MODULE_CHANNEL.organB} 74 ${clampCc(96 + currentEqBrightnessOffset)}`);

  // Strings
  assignChannelTimbre(MODULE_CHANNEL.strings, strings?.timbreId);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.strings} 7 ${stringsAudible ? levelToCc7(strings?.level) : 0}`
  );
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.strings} 93 ${clampCc(((strings?.chorusLevel ?? 0) / 3) * 127)}`
  );
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.strings} 74 ${clampCc(((strings?.brightness ?? 7) / 10) * 127 + currentEqBrightnessOffset)}`
  );

  // Synth (3 independent layers A, B, C)
  const synthLayerCfg = [
    { ch: MODULE_CHANNEL.synthA, chState: synth?.channelA, fallbackId: synth?.timbreId },
    { ch: MODULE_CHANNEL.synthB, chState: synth?.channelB, fallbackId: '' },
    { ch: MODULE_CHANNEL.synthC, chState: synth?.channelC, fallbackId: '' },
  ];
  const activeSynthCount = synthLayerCfg.filter((l) => l.chState?.enabled).length;
  const synthScale = activeSynthCount <= 1 ? 0.85 : activeSynthCount === 2 ? 0.7 : 0.58;
  for (const l of synthLayerCfg) {
    const tid = l.chState?.timbreId !== undefined ? l.chState.timbreId : l.fallbackId;
    assignChannelTimbre(l.ch, tid);
    writeFluidCmd(
      `cc ${l.ch} 7 ${synthAudible && l.chState?.enabled ? levelToCc7(l.chState.level, synthScale) : 0}`
    );
    writeFluidCmd(
      `cc ${l.ch} 74 ${clampCc((synth?.filterOn ? ((synth?.filterFreq ?? 8) / 10) * 127 : 127) + currentEqBrightnessOffset)}`
    );
    writeFluidCmd(`cc ${l.ch} 71 ${clampCc(((synth?.filterRes ?? 1) / 10) * 127)}`);
  }
  if (synth?.channelC?.pan !== undefined) {
    writeFluidCmd(`cc ${MODULE_CHANNEL.synthC} 10 ${clampCc(64 + (synth.channelC.pan / 50) * 63)}`);
  }

  // Continuous Pads
  assignChannelTimbre(MODULE_CHANNEL.pads, pads?.timbreId);
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pads} 7 ${pads?.on && pads?.isPlaying ? levelToCc7(pads.level, 0.64) : 0}`
  );
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.pads} 74 ${clampCc(((pads?.cutoff ?? 5) / 10) * 127 + currentEqBrightnessOffset)}`
  );

  // Drums
  writeFluidCmd(
    `cc ${MODULE_CHANNEL.drums} 7 ${drums?.on ? levelToCc7(drums?.masterLevel, 0.85) : 0}`
  );
}

function spawnNativeWavPlayback(wavPath, volumeNorm, onExit) {
  const gain = Math.max(0.02, Math.min(1.8, volumeNorm));
  if (process.platform === 'darwin') {
    const proc = spawn('afplay', ['-v', gain.toFixed(3), wavPath], { stdio: 'ignore' });
    activeWavProcs.add(proc);
    proc.on('exit', () => {
      activeWavProcs.delete(proc);
      if (onExit) onExit();
    });
    return proc;
  }
  if (process.platform === 'win32') {
    const safePath = wavPath.replace(/'/g, "''");
    const proc = spawn(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `(New-Object Media.SoundPlayer '${safePath}').PlaySync()`],
      { stdio: 'ignore', windowsHide: true }
    );
    activeWavProcs.add(proc);
    proc.on('exit', () => {
      activeWavProcs.delete(proc);
      if (onExit) onExit();
    });
    return proc;
  }
  const proc = spawn('aplay', ['-q', wavPath], { stdio: 'ignore' });
  activeWavProcs.add(proc);
  proc.on('exit', () => {
    activeWavProcs.delete(proc);
    if (onExit) onExit();
  });
  return proc;
}

function stopWavPadLoop() {
  padWavLoopState.active = false;
  if (padWavLoopState.proc) {
    try {
      padWavLoopState.proc.kill();
    } catch {
      // ignore
    }
    padWavLoopState.proc = null;
  }
}

function startWavPadLoop(wavPath, levelNorm) {
  stopWavPadLoop();
  padWavLoopState.active = true;
  const runNext = () => {
    if (!padWavLoopState.active || !fs.existsSync(wavPath)) return;
    padWavLoopState.proc = spawnNativeWavPlayback(wavPath, levelNorm, () => {
      padWavLoopState.proc = null;
      if (padWavLoopState.active) runNext();
    });
  };
  runNext();
}

function stopActivePadNotes() {
  stopWavPadLoop();
  const ch = MODULE_CHANNEL.pads;
  for (const note of activePadNotes) {
    writeFluidCmd(`noteoff ${ch} ${note}`);
    activeNotesByChannel.get(ch)?.delete(note);
  }
  activePadNotes.length = 0;
}

function stopAllDrumLoopTimers() {
  for (const timer of drumLoopTimers.values()) {
    clearInterval(timer);
  }
  drumLoopTimers.clear();
  for (const entry of drumWavLoopState.values()) {
    entry.active = false;
    if (entry.proc) {
      try {
        entry.proc.kill();
      } catch {
        // ignore
      }
    }
  }
  drumWavLoopState.clear();
  for (const p of Array.from(activeWavProcs)) {
    try {
      p.kill();
    } catch {
      // ignore
    }
  }
  activeWavProcs.clear();
}

ipcMain.handle('native-audio-status', () => {
  const bin = detectFluidBinary();
  const driver = getDefaultDriver().toUpperCase();
  const devices = listNativeAudioDevices();
  return {
    available: Boolean(bin),
    backendEngine: bin
      ? 'FluidSynth Nativo + CoreAudio/WASAPI'
      : `CoreAudio / WASAPI Direto (Electron Low-Latency · ${driver})`,
    driverName: bin ? driver : `${driver} (Chromium WebAudio)`,
    sampleRate: currentSampleRate,
    bufferFrames: currentBufferFrames,
    nativeDevices: devices,
  };
});

ipcMain.on('native-audio-cmd', (_event, cmd) => {
  if (!cmd || typeof cmd !== 'object') return;

  switch (cmd.type) {
    case 'hello': {
      const sr = cmd.sampleRate || 48000;
      const bf = cmd.bufferFrames || 128;
      const dev = cmd.deviceId || 'default';
      const info = startFluidSynth(sr, bf, dev);
      sendTelemetry({
        type: 'status',
        backendEngine: info.engine,
        driverName: info.driver,
        sampleRate: sr,
        bufferFrames: bf,
        nativeDevices: listNativeAudioDevices(),
      });
      break;
    }
    case 'configureAudio': {
      const sr = cmd.sampleRate || 48000;
      const bf = cmd.bufferFrames || 128;
      const dev = cmd.deviceId || 'default';
      if (
        !fluidProc ||
        sr !== currentSampleRate ||
        bf !== currentBufferFrames ||
        dev !== currentDeviceId
      ) {
        const info = startFluidSynth(sr, bf, dev);
        sendTelemetry({
          type: 'status',
          backendEngine: info.engine,
          driverName: info.driver,
          sampleRate: sr,
          bufferFrames: bf,
        });
      }

      // Compute Master 8-Band EQ loudness & brightness shaping for FluidSynth
      const eqOn = cmd.masterEqEnabled !== false && Array.isArray(cmd.masterEqBands);
      const bands = eqOn ? cmd.masterEqBands : [0, 0, 0, 0, 0, 0, 0, 0];
      const avgGainDb = bands.reduce((acc, b) => acc + (Number(b) || 0), 0) / 8;
      const highAvgDb = ((Number(bands[5]) || 0) + (Number(bands[6]) || 0) + (Number(bands[7]) || 0)) / 3;
      const lowAvgDb = ((Number(bands[0]) || 0) + (Number(bands[1]) || 0)) / 2;
      currentEqGainTrim = Math.pow(10, Math.max(-6, Math.min(6, avgGainDb * 0.45)) / 20);
      currentEqBrightnessOffset = Math.round(Math.max(-24, Math.min(24, (highAvgDb - lowAvgDb * 0.35) * 2.2)));

      const normVol = Math.max(0, Math.min(100, cmd.masterVolume ?? 85)) / 100;
      const fluidGain = (Math.pow(normVol, 1.85) * 1.1 * currentEqGainTrim).toFixed(4);
      writeFluidCmd(`gain ${fluidGain}`);

      // Reverb type + decay curves
      const revMixNorm = Math.max(0, Math.min(100, cmd.reverbMix ?? 28)) / 100;
      const revDecay = Math.max(0.5, Math.min(6.0, cmd.reverbDecay ?? 2.6));
      const rType = cmd.reverbType || 'STAGE';
      const roomScale = rType === 'ROOM' ? 0.55 : rType === 'STAGE' ? 0.78 : rType === 'HALL' ? 0.92 : 1.0;
      const damp = rType === 'ROOM' ? 0.55 : rType === 'STAGE' ? 0.38 : rType === 'HALL' ? 0.25 : 0.16;
      writeFluidCmd(`reverb ${revMixNorm > 0.01 ? 1 : 0}`);
      writeFluidCmd(`set synth.reverb.level ${(revMixNorm * 0.9).toFixed(3)}`);
      writeFluidCmd(`set synth.reverb.room-size ${Math.min(1.0, (revDecay / 6.0) * roomScale).toFixed(3)}`);
      writeFluidCmd(`set synth.reverb.damp ${damp.toFixed(2)}`);
      writeFluidCmd(`set synth.reverb.width 0.85`);

      // Warm FluidSynth Chorus engine
      writeFluidCmd('chorus 1');
      writeFluidCmd('set synth.chorus.nr 3');
      writeFluidCmd('set synth.chorus.level 0.42');
      writeFluidCmd('set synth.chorus.speed 0.45');
      writeFluidCmd('set synth.chorus.depth 4.5');

      if (lastSyncState) {
        applySyncStateToFluid(lastSyncState);
      }
      break;
    }
    case 'loadTimbre': {
      if (cmd.format === 'wav' && cmd.binaryBase64) {
        const outPath = path.join(fluidCacheDir, `${cmd.timbreId}.wav`);
        fs.writeFileSync(outPath, Buffer.from(cmd.binaryBase64, 'base64'));
        wavBankByTimbre.set(cmd.timbreId, { path: outPath, format: 'wav' });
        sendTelemetry({
          type: 'status',
          loadedTimbres: Array.from(new Set([...soundBankByTimbre.keys(), ...wavBankByTimbre.keys()])),
        });
      } else if ((cmd.format === 'sf2' || cmd.format === 'sf3') && cmd.binaryBase64) {
        const outPath = path.join(fluidCacheDir, `${cmd.timbreId}.${cmd.format}`);
        fs.writeFileSync(outPath, Buffer.from(cmd.binaryBase64, 'base64'));
        let entry = soundBankByTimbre.get(cmd.timbreId);
        if (!entry) {
          entry = {
            sfId: nextSfId++,
            format: cmd.format,
            path: outPath,
            presetIndex: cmd.presetIndex || 0,
            bank: cmd.bank ?? 0,
            program: cmd.program ?? cmd.presetIndex ?? 0,
          };
          soundBankByTimbre.set(cmd.timbreId, entry);
          writeFluidCmd(`load "${outPath}"`);
        } else {
          entry.presetIndex = cmd.presetIndex || 0;
          entry.bank = cmd.bank ?? entry.bank ?? 0;
          entry.program = cmd.program ?? cmd.presetIndex ?? entry.program ?? 0;
        }
        for (const [ch, tid] of channelTimbreMap.entries()) {
          if (tid === cmd.timbreId) {
            channelPresetSig.delete(ch);
            assignChannelTimbre(ch, tid, entry.presetIndex, entry.bank, entry.program);
          }
        }
        if (lastSyncState) applySyncStateToFluid(lastSyncState);
        sendTelemetry({
          type: 'status',
          loadedTimbres: Array.from(new Set([...soundBankByTimbre.keys(), ...wavBankByTimbre.keys()])),
        });
      }
      break;
    }
    case 'selectPreset': {
      const entry = soundBankByTimbre.get(cmd.timbreId);
      if (entry) {
        entry.presetIndex = cmd.presetIndex || 0;
        entry.bank = cmd.bank ?? entry.bank ?? 0;
        entry.program = cmd.program ?? cmd.presetIndex ?? 0;
        for (const [ch, tid] of channelTimbreMap.entries()) {
          if (tid === cmd.timbreId) {
            channelPresetSig.delete(ch);
            assignChannelTimbre(ch, tid, entry.presetIndex, entry.bank, entry.program);
          }
        }
      }
      break;
    }
    case 'unloadTimbre': {
      const entry = soundBankByTimbre.get(cmd.timbreId);
      if (entry) {
        soundBankByTimbre.delete(cmd.timbreId);
        try {
          if (fs.existsSync(entry.path)) fs.unlinkSync(entry.path);
        } catch {
          // ignore
        }
      }
      const wavEntry = wavBankByTimbre.get(cmd.timbreId);
      if (wavEntry) {
        wavBankByTimbre.delete(cmd.timbreId);
        try {
          if (fs.existsSync(wavEntry.path)) fs.unlinkSync(wavEntry.path);
        } catch {
          // ignore
        }
      }
      break;
    }
    case 'syncState': {
      applySyncStateToFluid(cmd);
      break;
    }
    case 'noteOn': {
      const ch = MODULE_CHANNEL[cmd.module] ?? 0;
      const vel = Math.max(1, Math.min(127, Math.round((cmd.velocity || 0.8) * 127)));
      writeFluidCmd(`noteon ${ch} ${cmd.midi} ${vel}`);
      if (!activeNotesByChannel.has(ch)) activeNotesByChannel.set(ch, new Set());
      activeNotesByChannel.get(ch).add(cmd.midi);
      if (
        (cmd.module === 'pianoA' || cmd.module === 'pianoB') &&
        lastSyncState?.piano?.on &&
        lastSyncState?.piano?.keyNoise
      ) {
        const nowMs = Date.now();
        if (nowMs - lastNativeKeyNoiseMs >= 45 && activeWavProcs.size < 4) {
          lastNativeKeyNoiseMs = nowMs;
          const cache = ensureRealismWavCache();
          spawnNativeWavPlayback(cache.keyDown, 0.14 * (0.45 + (cmd.velocity || 0.8) * 0.55));
        }
      }
      break;
    }
    case 'noteOff': {
      const ch = MODULE_CHANNEL[cmd.module] ?? 0;
      writeFluidCmd(`noteoff ${ch} ${cmd.midi}`);
      activeNotesByChannel.get(ch)?.delete(cmd.midi);
      if (
        !cmd.fromSustain &&
        (cmd.module === 'pianoA' || cmd.module === 'pianoB') &&
        lastSyncState?.piano?.on &&
        lastSyncState?.piano?.keyNoise
      ) {
        const nowMs = Date.now();
        if (nowMs - lastNativeKeyNoiseMs >= 45 && activeWavProcs.size < 4) {
          lastNativeKeyNoiseMs = nowMs;
          const cache = ensureRealismWavCache();
          spawnNativeWavPlayback(cache.keyUp, 0.09);
        }
      }
      break;
    }
    case 'sustain': {
      const val = cmd.down ? 127 : 0;
      const sustByCh = {
        [MODULE_CHANNEL.pianoA]: lastSyncState?.piano?.channelA?.sustainPedal !== false,
        [MODULE_CHANNEL.pianoB]: lastSyncState?.piano?.channelB?.sustainPedal !== false,
        [MODULE_CHANNEL.organA]: Boolean(lastSyncState?.organ?.channelA?.sustainPedal),
        [MODULE_CHANNEL.organB]: Boolean(lastSyncState?.organ?.channelA?.sustainPedal),
        [MODULE_CHANNEL.strings]: lastSyncState?.strings?.sustainPedal !== false,
        [MODULE_CHANNEL.synthA]: lastSyncState?.synth?.channelA?.sustainPedal !== false,
        [MODULE_CHANNEL.synthB]: lastSyncState?.synth?.channelB?.sustainPedal !== false,
        [MODULE_CHANNEL.synthC]: lastSyncState?.synth?.channelC?.sustainPedal !== false,
      };
      for (const ch of new Set(Object.values(MODULE_CHANNEL))) {
        const sendVal = !cmd.down ? 0 : sustByCh[ch] ? val : 0;
        writeFluidCmd(`cc ${ch} 64 ${sendVal}`);
      }
      if (
        lastSyncState?.piano?.on &&
        (lastSyncState?.piano?.channelA?.enabled || lastSyncState?.piano?.channelB?.enabled) &&
        lastSyncState?.piano?.pedalNoise &&
        activeWavProcs.size < 4
      ) {
        const cache = ensureRealismWavCache();
        spawnNativeWavPlayback(cmd.down ? cache.pedalDown : cache.pedalUp, cmd.down ? 0.18 : 0.12);
      }
      break;
    }
    case 'pitchBend': {
      const wheel = Math.max(0, Math.min(16383, Math.round(8192 + ((cmd.semitones || 0) / 2) * 8191)));
      for (const ch of new Set(Object.values(MODULE_CHANNEL))) {
        writeFluidCmd(`pitch_bend ${ch} ${wheel}`);
      }
      break;
    }
    case 'modWheel': {
      const ccVal = Math.max(0, Math.min(127, Math.round((cmd.value || 0) * 127)));
      for (const ch of new Set(Object.values(MODULE_CHANNEL))) {
        writeFluidCmd(`cc ${ch} 1 ${ccVal}`);
      }
      break;
    }
    case 'startPad': {
      stopActivePadNotes();
      const wavEntry = cmd.timbreId ? wavBankByTimbre.get(cmd.timbreId) : null;
      if (wavEntry && fs.existsSync(wavEntry.path)) {
        const padNorm = Math.pow(Math.max(0, Math.min(100, cmd.level ?? 52)) / 100, 1.8) * 0.72;
        startWavPadLoop(wavEntry.path, padNorm);
        break;
      }
      const keyMap = {
        C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, F: 5,
        'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11,
      };
      const semi = keyMap[String(cmd.key || 'C').toUpperCase()] ?? 0;
      const rootMidi = 60 + semi;
      const ch = MODULE_CHANNEL.pads;
      assignChannelTimbre(ch, cmd.timbreId);
      const notes = [rootMidi];
      if (cmd.addFifth) notes.push(rootMidi + 7);
      if (cmd.addOctave) notes.push(rootMidi + 12);
      if (!activeNotesByChannel.has(ch)) activeNotesByChannel.set(ch, new Set());
      for (const n of notes) {
        writeFluidCmd(`noteon ${ch} ${n} 96`);
        activeNotesByChannel.get(ch).add(n);
        activePadNotes.push(n);
      }
      break;
    }
    case 'stopPad': {
      stopActivePadNotes();
      break;
    }
    case 'triggerDrumPad': {
      const padId = cmd.padId ?? 0;
      if (drumLoopTimers.has(padId)) {
        clearInterval(drumLoopTimers.get(padId));
        drumLoopTimers.delete(padId);
        if (cmd.loop) break;
      }
      if (drumWavLoopState.has(padId)) {
        const prev = drumWavLoopState.get(padId);
        prev.active = false;
        try { prev.proc?.kill(); } catch { /* ignore */ }
        drumWavLoopState.delete(padId);
        if (cmd.loop) break;
      }

      const wavEntry = cmd.timbreId ? wavBankByTimbre.get(cmd.timbreId) : null;
      const padGain = Math.pow(Math.max(0, Math.min(100, cmd.level ?? 85)) / 100, 1.8) * (cmd.velocity || 0.9);
      if (wavEntry && fs.existsSync(wavEntry.path)) {
        if (cmd.loop) {
          const bpm = Math.max(30, Math.min(500, cmd.loopTempo || 120));
          const intervalMs = Math.round(60000 / bpm);
          const loopEntry = { active: true, proc: null };
          drumWavLoopState.set(padId, loopEntry);
          const fireWav = () => {
            if (!loopEntry.active) return;
            loopEntry.proc = spawnNativeWavPlayback(wavEntry.path, padGain);
          };
          fireWav();
          const timer = setInterval(fireWav, intervalMs);
          drumLoopTimers.set(padId, timer);
        } else {
          spawnNativeWavPlayback(wavEntry.path, padGain);
        }
        break;
      }

      const gmNote = 36 + (padId % 16);
      const vel = Math.max(1, Math.min(127, Math.round((cmd.velocity || 0.9) * (Math.pow((cmd.level ?? 80) / 100, 2)) * 127)));
      const fireHit = () => {
        writeFluidCmd(`noteon ${MODULE_CHANNEL.drums} ${gmNote} ${Math.max(1, vel)}`);
        setTimeout(() => {
          writeFluidCmd(`noteoff ${MODULE_CHANNEL.drums} ${gmNote}`);
        }, 120);
      };
      fireHit();
      if (cmd.loop) {
        const bpm = Math.max(30, Math.min(500, cmd.loopTempo || 120));
        const timer = setInterval(fireHit, Math.round(60000 / bpm));
        drumLoopTimers.set(padId, timer);
      }
      break;
    }
    case 'stopDrumLoops': {
      stopAllDrumLoopTimers();
      break;
    }
    case 'panic': {
      stopActivePadNotes();
      stopAllDrumLoopTimers();
      activeNotesByChannel.clear();
      writeFluidCmd('reset');
      break;
    }
    default:
      break;
  }
});

// ---------------- CIFRA CLUB OFFLINE-BRIDGE FETCHER (ELECTRON LOCAL IP) ----------------

const CC_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const CC_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb'];
const CC_NOTE_SEMI = {
  C: 0, 'B#': 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, FB: 4, 'E#': 5,
  F: 5, 'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11, CB: 11,
};
const CC_FLAT_KEYS = new Set(['F', 'BB', 'A#', 'EB', 'D#', 'AB', 'G#', 'DB', 'C#', 'GB', 'DM', 'GM', 'CM', 'FM', 'BBM']);
const CC_CHORD_RE = /^([A-G])([#b]?)(m(?!aj)|maj|min|dim|aug|sus|add|M|°|\+|[0-9])*(?:[#b+\-0-9()°])*(?:\/([A-G][#b]?))?$/;

function ccSlugify(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' e ')
    .replace(/['’`"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function ccStripParens(text) {
  return String(text || '').replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}

function ccNormalizeKey(raw) {
  const m = String(raw || '').trim().replace(/♯/g, '#').replace(/♭/g, 'b').match(/^([A-Ga-g])([#b]?)(m?)/);
  return m ? `${m[1].toUpperCase()}${m[2]}${m[3]}` : 'C';
}

function ccKeySemi(key) {
  const m = ccNormalizeKey(key).match(/^([A-G][#b]?)/);
  return m && m[1].toUpperCase() in CC_NOTE_SEMI ? CC_NOTE_SEMI[m[1].toUpperCase()] : null;
}

function ccDecodeEntities(str) {
  return str
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(parseInt(d, 10)));
}

const CC_SECTION_PREFIX_RE =
  /^(?:\[[^\]]+\]\s*|(?:Intro|Solo|Ponte|Refrão|Refrao|Verso|Estrofe|Final|Turnaround|Instrumental|Pré-Refrão|Pre-Refrao)\s*:\s*)+/i;

function ccIsChordToken(tok) {
  const t = tok.trim().replace(/^[[(]+|[\]),.:;]+$/g, '');
  if (!t || /-{2,}/.test(t) || t.includes('|')) return false;
  return Boolean(CC_CHORD_RE.test(t));
}

function ccIsChordLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || /^[A-Ga-g][#b]?\s*\|/.test(trimmed) || /\|.*-{2,}/.test(trimmed)) return false;
  if (/^\[[^\]]+\]\s*$/.test(trimmed)) return false;
  const content = trimmed.replace(CC_SECTION_PREFIX_RE, '').trim();
  if (!content) return false;
  const tokens = content.split(/\s+/).map((t) => t.replace(/\|/g, '').trim()).filter(Boolean);
  if (!tokens.length) return false;
  let chords = 0;
  for (const tok of tokens) {
    if (ccIsChordToken(tok)) chords++;
    else if (!/^(x\d+|\(\d+x\)|-|–|—|\/|%)$/i.test(tok)) return false;
  }
  return chords >= 1;
}

function ccTransposeRoot(root, semiDelta, preferFlat) {
  const base = CC_NOTE_SEMI[root.toUpperCase()];
  if (base === undefined) return root;
  const idx = ((base + semiDelta) % 12 + 12) % 12;
  return preferFlat ? CC_FLAT[idx] : CC_SHARP[idx];
}

function ccTransposeToken(tok, semiDelta, preferFlat) {
  const m = tok.match(/^([^A-G]*)([A-G][#b]?)(.*?)(\/([A-G][#b]?))?([^A-Za-z0-9#b+()°/]*)$/);
  if (!m) return tok;
  const newBass = m[4] && m[5] ? `/${ccTransposeRoot(m[5], semiDelta, preferFlat)}` : '';
  return `${m[1]}${ccTransposeRoot(m[2], semiDelta, preferFlat)}${m[3]}${newBass}${m[6]}`;
}

function ccTransposeCifra(text, fromKey, toKey) {
  const f = ccKeySemi(fromKey);
  const t = ccKeySemi(toKey);
  if (f === null || t === null) return text;
  const diff = ((t - f) % 12 + 12) % 12;
  if (diff === 0) return text;
  const preferFlat = CC_FLAT_KEYS.has(ccNormalizeKey(toKey).toUpperCase());
  return text
    .split('\n')
    .map((line) => {
      if (!ccIsChordLine(line)) {
        return line.replace(/\[([A-G][#b]?[^\]]*)\]/g, (full, inner) =>
          ccIsChordToken(inner) ? `[${ccTransposeToken(inner, diff, preferFlat)}]` : full
        );
      }
      const lead = line.match(CC_SECTION_PREFIX_RE);
      const prefix = lead ? lead[0] : '';
      const body = prefix ? line.slice(prefix.length) : line;
      const transposedBody = body.replace(/\S+/g, (tok) =>
        ccIsChordToken(tok.replace(/\|/g, '')) ? ccTransposeToken(tok, diff, preferFlat) : tok
      );
      return `${prefix}${transposedBody}`;
    })
    .join('\n');
}

function ccParseHtml(html) {
  if (!html || /<title>\s*Access Denied\s*<\/title>/i.test(html)) return null;
  let pre = null;
  const modernPre = html.match(/<pre[^>]*data-chord-content="true"[^>]*>([\s\S]*?)<\/pre>/i);
  const cnt = html.match(/class="[^"]*cifra_cnt[^"]*"[\s\S]*?<pre[^>]*>([\s\S]*?)<\/pre>/i);
  if (modernPre && modernPre[1]) pre = modernPre[1];
  else if (cnt && cnt[1]) pre = cnt[1];
  else {
    for (const m of html.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/gi)) {
      if (m[1] && m[1].length > (pre ? pre.length : 0)) pre = m[1];
    }
  }
  if (!pre) return null;
  const withoutGuitarTabs = pre
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/<div[^>]*class="[^"]*\btabs\b[^"]*"[^>]*>[\s\S]*?<\/div>/gi, '\n')
    .replace(/<span[^>]*class="[^"]*\btab\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '\n');
  const cifra = ccDecodeEntities(
    withoutGuitarTabs
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<div[^>]*>/gi, '')
      .replace(/<\/?(?:b|strong|span|u|i|a)[^>]*>/gi, '')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/^\[Tab[^\]]*\]\s*$/gim, '')
    .replace(/^[EBGDAE]\s*\|[-0-9hpb/\\~x^|() \t]+$/gm, '')
    .replace(/([^\n])(\[(?:Primeira|Segunda|Terceira|Quarta|Pré-Refrão|Pre-Refrao|Refrão|Refrao|Ponte|Final|Solo|Intro|Parte|Estrofe|Verso|Base|Interlúdio|Interludio)[^\]]*\])/gi, '$1\n\n$2')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cifra || cifra.length < 20) return null;
  const chordToneBtn = html.match(/data-anchor="--chord-tone"[^>]*>([^<]+)<\/button>/i);
  const tomMatch = html.match(/id="cifra_tom"[\s\S]*?<a[^>]*>([^<]+)<\/a>/i);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const artistH2 = [...html.matchAll(/<h2([^>]*)>([\s\S]*?)<\/h2>/gi)].find((m) => !/u-srOnly/i.test(m[1] || ''));
  const stripSr = (raw) =>
    ccDecodeEntities(
      raw.replace(/<span[^>]*class="[^"]*u-srOnly[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '')
    ).replace(/\s+/g, ' ').trim();
  return {
    cifra,
    originalKey: chordToneBtn?.[1]
      ? ccNormalizeKey(ccDecodeEntities(chordToneBtn[1]))
      : tomMatch?.[1]
      ? ccNormalizeKey(ccDecodeEntities(tomMatch[1]))
      : null,
    title: h1?.[1] ? stripSr(h1[1]) : null,
    artist: artistH2?.[2] ? stripSr(artistH2[2]) : null,
  };
}

async function ccFetchViaHiddenWindow(url) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 700,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const timer = setTimeout(() => {
      try { win.destroy(); } catch { /* ignore */ }
      resolve(null);
    }, 9000);
    win.webContents.on('did-finish-load', async () => {
      try {
        const res = await win.webContents.executeJavaScript(`(() => {
          const pre = document.querySelector('pre[data-chord-content="true"]') || document.querySelector('.cifra_cnt pre') || document.querySelector('pre');
          const tom = document.querySelector('[data-anchor="--chord-tone"]') || document.querySelector('#cifra_tom a');
          const h1 = document.querySelector('h1');
          const h2 = [...document.querySelectorAll('h2')].find((el) => !el.classList.contains('u-srOnly'));
          return pre ? {
            cifra: (pre.innerText || '').replace(/[\\u200B-\\u200D\\uFEFF]/g, ''),
            originalKey: tom ? tom.textContent.trim() : null,
            title: h1 ? h1.textContent.replace(/\\(Cifra verificada\\)/gi, '').trim() : null,
            artist: h2 ? h2.textContent.trim() : null,
          } : null;
        })()`);
        clearTimeout(timer);
        try { win.destroy(); } catch { /* ignore */ }
        resolve(res && res.cifra && res.cifra.length >= 20 ? res : null);
      } catch {
        clearTimeout(timer);
        try { win.destroy(); } catch { /* ignore */ }
        resolve(null);
      }
    });
    win.webContents.on('did-fail-load', () => {
      clearTimeout(timer);
      try { win.destroy(); } catch { /* ignore */ }
      resolve(null);
    });
    void win.loadURL(url);
  });
}

ipcMain.handle('cifraclub-fetch', async (_event, req) => {
  const title = String(req?.title || '').trim();
  const artist = String(req?.artist || '').trim();
  const targetKey = ccNormalizeKey(String(req?.key || 'C'));
  const aSlug = ccSlugify(ccStripParens(artist));
  const tSlug = ccSlugify(ccStripParens(title));
  const directUrl = aSlug && tSlug
    ? `https://www.cifraclub.com.br/${aSlug}/${tSlug}/?instrument=keyboard#tom=${encodeURIComponent(targetKey)}`
    : `https://www.cifraclub.com.br/?q=${encodeURIComponent(`${title} ${artist}`.trim())}&instrument=keyboard`;
  const searchUrl = `https://www.cifraclub.com.br/?q=${encodeURIComponent(`${title} ${artist}`.trim())}&instrument=keyboard`;

  if (!title) {
    return { ok: false, directUrl, searchUrl, message: 'Informe o nome da música.' };
  }

  const candidates = [];
  for (const a of new Set([ccSlugify(artist), aSlug].filter(Boolean))) {
    for (const t of new Set([ccSlugify(title), tSlug].filter(Boolean))) {
      candidates.push(`https://www.cifraclub.com.br/${a}/${t}/?instrument=keyboard`);
    }
  }

  try {
    const q = `site:cifraclub.com.br ${title} ${artist}`.trim();
    const ddg = await net.fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`);
    if (ddg.ok) {
      const ddgHtml = await ddg.text();
      const found = ddgHtml.match(/https?:\/\/(?:www\.)?cifraclub\.com\.br\/[a-z0-9-]+\/[a-z0-9-]+\/?/gi) || [];
      for (const u of found.slice(0, 4)) {
        const clean = `${u.replace(/^http:/i, 'https:').replace(/\/?$/, '/')}?instrument=keyboard`;
        if (!/\/(?:musicas|estilos|artistas|videoaulas|enviar)\//i.test(clean)) candidates.push(clean);
      }
    }
  } catch {
    // ignore search failure
  }

  for (const url of Array.from(new Set(candidates)).slice(0, 5)) {
    try {
      const resp = await net.fetch(url);
      if (resp.ok) {
        const html = await resp.text();
        const parsed = ccParseHtml(html);
        if (parsed) {
          const origKey = parsed.originalKey || targetKey;
          return {
            ok: true,
            cifra: ccTransposeCifra(parsed.cifra, origKey, targetKey),
            originalKey: origKey,
            targetKey,
            title: parsed.title || title,
            artist: parsed.artist || artist,
            sourceUrl: `${url}#tom=${encodeURIComponent(targetKey)}`,
            directUrl: `${url}#tom=${encodeURIComponent(targetKey)}`,
            searchUrl,
          };
        }
      }
    } catch {
      // try proxy / Chromium fallback
    }
    try {
      const jina = await net.fetch(`https://r.jina.ai/${url}`, { headers: { 'X-Return-Format': 'html' } });
      if (jina.ok) {
        const parsed = ccParseHtml(await jina.text());
        if (parsed) {
          const origKey = parsed.originalKey || targetKey;
          return {
            ok: true,
            cifra: ccTransposeCifra(parsed.cifra, origKey, targetKey),
            originalKey: origKey,
            targetKey,
            title: parsed.title || title,
            artist: parsed.artist || artist,
            sourceUrl: `${url}#tom=${encodeURIComponent(targetKey)}`,
            directUrl: `${url}#tom=${encodeURIComponent(targetKey)}`,
            searchUrl,
          };
        }
      }
    } catch {
      // try Chromium window fallback
    }
    const winRes = await ccFetchViaHiddenWindow(`${url}#tom=${encodeURIComponent(targetKey)}`);
    if (winRes) {
      const origKey = winRes.originalKey ? ccNormalizeKey(winRes.originalKey) : targetKey;
      return {
        ok: true,
        cifra: ccTransposeCifra(winRes.cifra, origKey, targetKey),
        originalKey: origKey,
        targetKey,
        title: winRes.title || title,
        artist: winRes.artist || artist,
        sourceUrl: `${url}#tom=${encodeURIComponent(targetKey)}`,
        directUrl: `${url}#tom=${encodeURIComponent(targetKey)}`,
        searchUrl,
      };
    }
  }

  return {
    ok: false,
    directUrl,
    searchUrl,
    message: 'Não foi possível localizar essa versão no Cifra Club. Confira nome/autor ou abra pelo link.',
  };
});

function configureDesktopPermissionsAndPower() {
  if (powerSaveId === null) {
    powerSaveId = powerSaveBlocker.start('prevent-app-suspension');
  }
  const ses = session.defaultSession;
  if (ses) {
    ses.setPermissionCheckHandler((_webContents, permission) => {
      if (permission === 'midi' || permission === 'midiSysex' || permission === 'audioOutput') {
        return true;
      }
      if (permission === 'media' || permission === 'audioCapture' || permission === 'microphone') {
        return false;
      }
      return true;
    });
    ses.setPermissionRequestHandler((_webContents, permission, callback) => {
      if (permission === 'midi' || permission === 'midiSysex' || permission === 'audioOutput') {
        callback(true);
        return;
      }
      if (permission === 'media' || permission === 'audioCapture' || permission === 'microphone') {
        callback(false);
        return;
      }
      callback(true);
    });
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    show: false,
    backgroundColor: '#111419',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  // Carrega o bundle 100% offline gerado em dist/index.html
  mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  configureDesktopPermissionsAndPower();
  createWindow();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

app.on('window-all-closed', () => {
  if (telemetryTimer) {
    clearInterval(telemetryTimer);
    telemetryTimer = null;
  }
  if (powerSaveId !== null && powerSaveBlocker.isStarted(powerSaveId)) {
    powerSaveBlocker.stop(powerSaveId);
    powerSaveId = null;
  }
  stopActivePadNotes();
  stopAllDrumLoopTimers();
  if (fluidProc) {
    try {
      fluidProc.kill();
    } catch {
      // ignore
    }
  }
  if (process.platform !== 'darwin') app.quit();
});
