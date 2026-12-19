# Desktop Offline Audio Bridge (`FluidSynth + Nord` · Windows / macOS)

This UI automatically routes MIDI, timbres, DSP parameters, and meters to a native C++/Rust backend whenever running inside **Tauri**, **Electron**, or connected to a local **WebSocket daemon** (`ws://127.0.0.1:48910`), while preserving browser Web Audio preview fallback when no desktop backend is attached.

---

## 1. Supported Native Transports

### A. Tauri (Rust + `libfluidsynth` / `nord-format` + ASIO / CoreAudio / WASAPI)
Expose two commands and an optional event emitter in your Tauri backend:
- Command `native_audio_cmd({ payload: NativeAudioCommand })`: receives all commands listed in Section 2.
- Event `native-audio-telemetry` (or fallback polling command `native_audio_poll() -> NativeTelemetryEvent`): emits engine status, ASIO/CoreAudio device list, active voice count, and per-bus meters.

### B. Electron (`preload.js` + Node C++ N-API Addon / `fluidsynth`)
Expose `window.workestraDesktop` via `contextBridge.exposeInMainWorld('workestraDesktop', ...)`:
```ts
window.workestraDesktop = {
  sendAudioCommand: (cmd: NativeAudioCommand) => ipcRenderer.send('native-audio-cmd', cmd),
  onAudioTelemetry: (cb: (ev: NativeTelemetryEvent) => void) => {
    const handler = (_e: unknown, ev: NativeTelemetryEvent) => cb(ev);
    ipcRenderer.on('native-audio-telemetry', handler);
    return () => ipcRenderer.removeListener('native-audio-telemetry', handler);
  },
  getAudioStatus: () => ipcRenderer.invoke('native-audio-status'),
};
```

### C. Standalone Local WebSocket Daemon (`ws://127.0.0.1:48910`)
Useful for running a native C++/Rust `FluidSynth + Nord` audio server locally on Windows or macOS without bundling Chromium/WebView IPC. Sends and receives JSON messages matching `NativeAudioCommand` and `NativeTelemetryEvent`.

---

## 2. Command Protocol (`UI -> Native Backend`)

All messages are JSON objects discriminated by `type`:

- `hello`: `{ type: 'hello', protocolVersion: 1, sampleRate: number, bufferFrames: number, deviceId: string }`
- `configureAudio`: `{ type: 'configureAudio', sampleRate, bufferFrames, deviceId, masterVolume, reverbMix, reverbDecay, reverbType, compressorEnabled }`
- `loadTimbre`: `{ type: 'loadTimbre', timbreId, name, format, folderId, presetIndex, binaryBase64 }`
  - `format`: `'sf2' | 'sf3' | 'nsmp3' | 'nsmp4' | 'npno' | 'wav' | 'organ-drawbar' | 'synth-preset' | 'drumkit'`
  - Route `.sf2`/`.sf3` directly into `libfluidsynth`; route `.nsmp3`, `.nsmp4`, `.npno`, and `.ns4` extracted assets into your native Nord sample/piano engine; route Organ drawbar states into a native B3/tonewheel Leslie DSP.
- `selectPreset`: `{ type: 'selectPreset', timbreId, presetIndex }`
- `unloadTimbre`: `{ type: 'unloadTimbre', timbreId }`
- `syncState`: `{ type: 'syncState', piano, synth, organ, strings, pads, drums, master }`
- `noteOn`: `{ type: 'noteOn', module, midi, velocity, midiChannel }`
  - `module`: `'pianoA' | 'pianoB' | 'organA' | 'organB' | 'synth' | 'strings' | 'pads' | 'drums'`
- `noteOff`: `{ type: 'noteOff', module, midi }`
- `sustain`: `{ type: 'sustain', down: boolean }`
- `pitchBend`: `{ type: 'pitchBend', semitones: number }`
- `modWheel`: `{ type: 'modWheel', value: number }`
- `triggerDrumPad`: `{ type: 'triggerDrumPad', padId, timbreId?, velocity, level, pitch, pan, loop, loopTempo }`
- `stopDrumLoops`: `{ type: 'stopDrumLoops' }`
- `panic`: `{ type: 'panic' }`

---

## 3. Telemetry Protocol (`Native Backend -> UI`)

- `status`: `{ type: 'status', backendEngine?, driverName?, sampleRate?, bufferFrames?, activeVoices?, loadedTimbres?, nativeDevices? }`
  - `nativeDevices`: `Array<{ id: string, name: string, driver: 'ASIO' | 'CoreAudio' | 'WASAPI' | 'ALSA' | string }>`
- `meters`: `{ type: 'meters', meters: Record<string, number>, activeVoices?: number }`
  - Keys: `'pianoA'`, `'pianoB'`, `'organA'`, `'organB'`, `'synth'`, `'strings'`, `'pads'`, `'drums'`, `'master'` (0..1 linear/RMS).
- `error`: `{ type: 'error', message: string }`
