/* eslint-disable @typescript-eslint/no-require-imports -- Electron CommonJS preload. */
const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('mixLab', {
  pathForFile: (file) => webUtils.getPathForFile(file),
  evaluate: (paths, maxOverlap, vocalTiming) =>
    ipcRenderer.invoke('mix-lab:evaluate', paths, maxOverlap, vocalTiming),
  preview: (index, withSignal) => ipcRenderer.invoke('mix-lab:preview', index, withSignal),
  showOutput: () => ipcRenderer.invoke('mix-lab:show-output')
})
