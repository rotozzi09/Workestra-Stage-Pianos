// @ts-nocheck
const { contextBridge, ipcRenderer } = require('electron');

/**
 * Exposes window.workestraDesktop expected by src/audio/NativeAudioBridge.ts
 */
contextBridge.exposeInMainWorld('workestraDesktop', {
  sendAudioCommand: (cmd) => ipcRenderer.send('native-audio-cmd', cmd),
  onAudioTelemetry: (cb) => {
    const handler = (_event, payload) => cb(payload);
    ipcRenderer.on('native-audio-telemetry', handler);
    return () => ipcRenderer.removeListener('native-audio-telemetry', handler);
  },
  getAudioStatus: () => ipcRenderer.invoke('native-audio-status'),
  fetchCifraClub: (req) => ipcRenderer.invoke('cifraclub-fetch', req),
});
