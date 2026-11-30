import type { RemoteConnection } from '../shared/remoteSources'
import type { LibraryAutoImportEvent, LibraryWatchDirectory } from '../shared/libraryAutoImport'
import type {
  DuplicateFileReport,
  DuplicateScanOptions,
  DuplicateFileProgress,
  DuplicateFileResponse,
  DuplicateCleanupRequest,
  DuplicateCleanupResult,
  DuplicateTaskState,
  DuplicateTaskDetails
} from '../shared/duplicateFiles'
import type {
  AutoMixRuntimeStatus,
  AutoMixStemCacheInfo,
  AutoMixStemCacheResult
} from '../shared/autoMixRuntime'
import type { SourceResourceRef } from '../shared/networkSources'
import type {
  SourceTrackSummary,
  SourceTrackDetail,
  SourceApiResult,
  SourceMetadataSnapshot,
  ApplySourceMetadataRequest
} from '../shared/sourceMetadata'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { LyricSearchRequest } from '../shared/networkSources'
import type { LocalMusicImportResult, ScanLocalMusicResult } from '../main/ipc/scanIpcHandlers'

// ── Audio API exposed to renderer ──
const audioAPI = {
  getStemRuntimeStatus: (): Promise<AutoMixRuntimeStatus> =>
    ipcRenderer.invoke('audio:stem-runtime-status'),
  downloadStemRuntime: (): Promise<AutoMixRuntimeStatus> =>
    ipcRenderer.invoke('audio:stem-runtime-download'),
  cancelStemRuntimeDownload: (): Promise<AutoMixRuntimeStatus> =>
    ipcRenderer.invoke('audio:stem-runtime-cancel'),
  uninstallStemRuntime: (): Promise<AutoMixRuntimeStatus> =>
    ipcRenderer.invoke('audio:stem-runtime-uninstall'),
  getStemCacheInfo: (): Promise<AutoMixStemCacheInfo> =>
    ipcRenderer.invoke('audio:stem-cache-info'),
  clearStemCache: (): Promise<AutoMixStemCacheResult> =>
    ipcRenderer.invoke('audio:stem-cache-clear'),
  // Get the full filesystem path from a File object (drag-and-drop)
  getFilePath: (file: File): string => {
    try {
      // Electron 29+: use webUtils for reliable path resolution
      return webUtils.getPathForFile(file)
    } catch {
      // Fallback for older Electron or non-file drops
      return (file as { path?: string }).path ?? file.name
    }
  },
  // Commands
  open: (filePath: string) =>
    ipcRenderer.invoke('audio:command', { action: 'open', params: { filePath } }),
  play: (startPosition?: number) =>
    ipcRenderer.invoke('audio:command', { action: 'play', params: { startPosition } }),
  pause: () => ipcRenderer.invoke('audio:command', { action: 'pause', params: {} }),
  stop: () => ipcRenderer.invoke('audio:command', { action: 'stop', params: {} }),
  seek: (positionMs: number) =>
    ipcRenderer.invoke('audio:command', { action: 'seek', params: { positionMs } }),
  setVolume: (volume: number) =>
    ipcRenderer.invoke('audio:command', { action: 'setVolume', params: { volume } }),
  setPreamp: (db: number, enabled: boolean) =>
    ipcRenderer.invoke('audio:command', { action: 'setPreamp', params: { db, enabled } }),
  resetAudioProcessingSettings: () =>
    ipcRenderer.invoke('audio:command', { action: 'resetAudioProcessingSettings', params: {} }),
  listAudioProcessingProfiles: () =>
    ipcRenderer.invoke('audio:command', { action: 'listAudioProcessingProfiles', params: {} }),
  saveAudioProcessingProfile: (name: string) =>
    ipcRenderer.invoke('audio:command', { action: 'saveAudioProcessingProfile', params: { name } }),
  deleteAudioProcessingProfile: (name: string) =>
    ipcRenderer.invoke('audio:command', {
      action: 'deleteAudioProcessingProfile',
      params: { name }
    }),
  applyAudioProcessingProfile: (name: string) =>
    ipcRenderer.invoke('audio:command', {
      action: 'applyAudioProcessingProfile',
      params: { name }
    }),
  restartAudioEngine: () =>
    ipcRenderer.invoke('audio:command', { action: 'restartAudioEngine', params: {} }),
  setReplayGain: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setReplayGain', params: { config } }),
  getReplayGain: () => ipcRenderer.invoke('audio:command', { action: 'getReplayGain', params: {} }),
  setPlaybackSpeed: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setPlaybackSpeed', params: { config } }),
  getPlaybackSpeed: () =>
    ipcRenderer.invoke('audio:command', { action: 'getPlaybackSpeed', params: {} }),
  setEqBands: (bands: unknown[]) =>
    ipcRenderer.invoke('audio:command', { action: 'setEqBands', params: { bands } }),
  getEqBands: () => ipcRenderer.invoke('audio:command', { action: 'getEqBands', params: {} }),
  setResamplerConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setResamplerConfig', params: { config } }),
  getResamplerConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getResamplerConfig', params: {} }),
  setDopEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('audio:command', { action: 'setDopEnabled', params: { enabled } }),
  getDopEnabled: () => ipcRenderer.invoke('audio:command', { action: 'getDopEnabled', params: {} }),
  setNextTrack: (filePath: string, sourceFile?: string) =>
    ipcRenderer.invoke('audio:command', {
      action: 'setNextTrack',
      params: { filePath, sourceFile }
    }),
  setTransitionConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setTransitionConfig', params: { config } }),
  getTransitionConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getTransitionConfig', params: {} }),
  setDspNodes: (nodes: unknown[]) =>
    ipcRenderer.invoke('audio:command', { action: 'setDspNodes', params: { nodes } }),
  getDspNodes: () => ipcRenderer.invoke('audio:command', { action: 'getDspNodes', params: {} }),
  setCompressorConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setCompressorConfig', params: { config } }),
  getCompressorConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getCompressorConfig', params: {} }),
  setDelayConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setDelayConfig', params: { config } }),
  getDelayConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getDelayConfig', params: {} }),
  setReverbConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setReverbConfig', params: { config } }),
  getReverbConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getReverbConfig', params: {} }),
  setChorusConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setChorusConfig', params: { config } }),
  getChorusConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getChorusConfig', params: {} }),
  setNoiseGateConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setNoiseGateConfig', params: { config } }),
  getNoiseGateConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getNoiseGateConfig', params: {} }),
  setPhaserConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setPhaserConfig', params: { config } }),
  getPhaserConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getPhaserConfig', params: {} }),
  setChannelMatrixConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setChannelMatrixConfig', params: { config } }),
  getChannelMatrixConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getChannelMatrixConfig', params: {} }),
  setStereoFieldConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setStereoFieldConfig', params: { config } }),
  getStereoFieldConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getStereoFieldConfig', params: {} }),
  setCrossfeedConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setCrossfeedConfig', params: { config } }),
  getCrossfeedConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getCrossfeedConfig', params: {} }),
  setImpulseResponseConfig: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setImpulseResponseConfig', params: { config } }),
  getImpulseResponseConfig: () =>
    ipcRenderer.invoke('audio:command', { action: 'getImpulseResponseConfig', params: {} }),
  setLimiter: (config: unknown) =>
    ipcRenderer.invoke('audio:command', { action: 'setLimiter', params: { config } }),
  getLimiter: () => ipcRenderer.invoke('audio:command', { action: 'getLimiter', params: {} }),
  enumerateDevices: () =>
    ipcRenderer.invoke('audio:command', { action: 'enumerateDevices', params: {} }),
  setDevice: (deviceId: string) =>
    ipcRenderer.invoke('audio:command', { action: 'setDevice', params: { deviceId } }),
  setBackend: (backend: string) =>
    ipcRenderer.invoke('audio:command', { action: 'setBackend', params: { backend } }),
  selectOutputDevice: (backend: string, deviceId: string) =>
    ipcRenderer.invoke('audio:command', {
      action: 'selectOutputDevice',
      params: { backend, deviceId }
    }),
  getOutputDeviceSettings: () =>
    ipcRenderer.invoke('audio:command', { action: 'getOutputDeviceSettings', params: {} }),
  getEngineInfo: () => ipcRenderer.invoke('audio:command', { action: 'getEngineInfo', params: {} }),
  getStatus: () => ipcRenderer.invoke('audio:command', { action: 'getStatus', params: {} }),
  getAudioChain: () => ipcRenderer.invoke('audio:command', { action: 'getAudioChain', params: {} }),
  getAudioAnalysis: (includeSpectrum = true, includeEqSpectrum = false) =>
    ipcRenderer.invoke('audio:command', {
      action: 'getAudioAnalysis',
      params: { includeSpectrum, includeEqSpectrum }
    }),
  setAnalysisEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('audio:command', { action: 'setAnalysisEnabled', params: { enabled } }),
  setEqSpectrumAnalysisEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('audio:command', {
      action: 'setEqSpectrumAnalysisEnabled',
      params: { enabled }
    }),
  attachRenderer: () =>
    ipcRenderer.invoke('audio:command', { action: 'attachRenderer', params: {} }),
  switchPlaybackView: (enabled: boolean) => ipcRenderer.invoke('audio:switch-view', enabled),
  setExtremePlayback: (enabled: boolean) =>
    ipcRenderer.invoke('audio:command', { action: 'setExtremePlayback', params: { enabled } }),
  setLoudnessAnalysisEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('audio:command', {
      action: 'setLoudnessAnalysisEnabled',
      params: { enabled }
    }),
  setSpectrumAnalysisEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('audio:command', {
      action: 'setSpectrumAnalysisEnabled',
      params: { enabled }
    }),

  // Events (returns unsubscribe function)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onEvent: (type: string, callback: (data: any) => void): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { type: string; data: unknown }
    ): void => {
      if (payload.type === type) {
        callback(payload.data)
      }
    }
    ipcRenderer.on('audio:event', handler)
    return () => ipcRenderer.removeListener('audio:event', handler)
  },

  onStateChanged: function (
    callback: (data: { state: string; trackInfo: unknown }) => void
  ): () => void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this as any).onEvent('stateChanged', callback)
  },
  onPositionChanged: function (
    callback: (data: { positionMs: number; durationMs: number }) => void
  ): () => void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this as any).onEvent('positionChanged', callback)
  },
  onTrackEnded: function (
    callback: (data: { reason: string; filePath: string; nextFilePath?: string }) => void
  ): () => void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this as any).onEvent('trackEnded', callback)
  },
  onAudioChainChanged: function (callback: (data: unknown) => void): () => void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this as any).onEvent('audioChainChanged', callback)
  },
  onError: function (
    callback: (data: { code: number; message: string; recoverable: boolean }) => void
  ): () => void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this as any).onEvent('error', callback)
  }
}

const databaseAPI = {
  getSearchIndexStatus: () => ipcRenderer.invoke('database:search-index-status'),
  onSearchIndexStatusChanged: (
    callback: (status: import('../shared/searchIndex').SearchIndexStatus) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      status: import('../shared/searchIndex').SearchIndexStatus
    ): void => callback(status)
    ipcRenderer.on('database:search-index-status-changed', listener)
    return () => ipcRenderer.removeListener('database:search-index-status-changed', listener)
  },
  onSearchIndexChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('database:search-index-changed', listener)
    return () => ipcRenderer.removeListener('database:search-index-changed', listener)
  },
  command: (action: string, params?: unknown) =>
    ipcRenderer.invoke('database:command', { action, params }),
  savePlaybackSession: (input: import('../shared/playbackSession').PlaybackSessionWrite) =>
    ipcRenderer.invoke('database:save-playback-session', input),
  savePlaybackSessionSync: (input: import('../shared/playbackSession').PlaybackSessionWrite) =>
    ipcRenderer.sendSync('database:save-playback-session-sync', input),
  saveSync: (key: string, value: unknown) =>
    ipcRenderer.sendSync('database:save-setting-sync', { key, value }) as {
      success: boolean
      error?: string
    },
  getSync: (key: string) =>
    ipcRenderer.sendSync('database:get-setting-sync', key) as {
      success: boolean
      data?: unknown
      error?: string
    },
  recordPlayEventSync: (input: {
    statisticsGeneration: string
    songId: number
    startedAt: number
    playedMs: number
    durationMs: number
    endReason: 'closed'
    startOrigin: 'automatic' | 'manual' | 'search' | 'return' | 'recommendation'
    context?: { sessionId: string; queueKind: 'ordered' | 'shuffle' | 'recommendation' }
  }) =>
    ipcRenderer.sendSync('database:record-play-event-sync', input) as {
      success: boolean
      error?: string
    }
}

const downloadsAPI = {
  chooseDirectory: () =>
    ipcRenderer.invoke('media-download:choose-directory') as Promise<string | null>,
  history: () => ipcRenderer.invoke('media-download:history'),
  thumbnail: (url: string) =>
    ipcRenderer.invoke('media-download:thumbnail', url) as Promise<string>,
  showInFolder: (filePath: string) =>
    ipcRenderer.invoke('media-download:show-in-folder', filePath) as Promise<{
      success: boolean
      error?: string
    }>,
  search: (
    platform: string,
    query: string,
    options?: import('../shared/networkSources').SourceRequestOptions
  ) =>
    sourceValue<import('../shared/networkSources').MediaSearchItem[]>(
      { operation: 'download.search', sourceId: platform, query },
      options
    ),
  parse: (url: string, options?: import('../shared/networkSources').SourceRequestOptions) =>
    sourceValue<import('../shared/networkSources').MediaSearchItem[]>(
      { operation: 'download.parse', url },
      options
    ),
  start: (request: {
    platform: string
    url: string
    title: string
    resourceId: string
    directory: string
    downloadType: 'audio' | 'video'
    quality: 'best' | 'high' | 'standard' | 'compact'
    locale?: string
  }) => ipcRenderer.invoke('media-download:start', request) as Promise<{ taskId: string }>,
  onProgress: (
    callback: (progress: {
      taskId: string
      status: 'downloading' | 'done' | 'error'
      progress: number
      filePath?: string
      title?: string
      error?: string
    }) => void
  ) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: Parameters<typeof callback>[0]
    ): void => callback(progress)
    ipcRenderer.on('media-download:progress', handler)
    return () => ipcRenderer.removeListener('media-download:progress', handler)
  }
}

const libraryAPI = {
  getDuplicateTaskState: (): Promise<DuplicateTaskState | null> =>
    ipcRenderer.invoke('library:duplicate-task-state'),
  getDuplicateTaskDetails: (): Promise<DuplicateTaskDetails> =>
    ipcRenderer.invoke('library:duplicate-task-details'),
  startDuplicateTask: (
    options?: DuplicateScanOptions
  ): Promise<DuplicateFileResponse<DuplicateTaskState>> =>
    ipcRenderer.invoke('library:start-duplicate-task', options),
  resumeDuplicateTask: (): Promise<DuplicateFileResponse<DuplicateTaskState>> =>
    ipcRenderer.invoke('library:resume-duplicate-task'),
  pauseDuplicateTask: (): Promise<DuplicateFileResponse<boolean>> =>
    ipcRenderer.invoke('library:pause-duplicate-task'),
  saveDuplicateSelection: (
    reportId: string,
    retainedIds: number[]
  ): Promise<DuplicateFileResponse<boolean>> =>
    ipcRenderer.invoke('library:save-duplicate-selection', reportId, retainedIds),
  onDuplicateTask: (callback: (state: DuplicateTaskState | null) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DuplicateTaskState | null): void =>
      callback(state)
    ipcRenderer.on('library:duplicate-task', handler)
    return () => ipcRenderer.removeListener('library:duplicate-task', handler)
  },
  detectDuplicateFiles: (
    options?: DuplicateScanOptions
  ): Promise<DuplicateFileResponse<DuplicateFileReport>> =>
    ipcRenderer.invoke('library:detect-duplicates', options),
  clearDuplicateCache: (): Promise<DuplicateFileResponse<boolean>> =>
    ipcRenderer.invoke('library:clear-duplicate-cache'),
  cancelDuplicateScan: (): Promise<void> => ipcRenderer.invoke('library:cancel-duplicate-scan'),
  exportDuplicateReport: (
    reportId: string,
    language?: 'zh' | 'en'
  ): Promise<DuplicateFileResponse<boolean>> =>
    ipcRenderer.invoke('library:export-duplicate-report', reportId, language),
  cleanDuplicateFiles: (
    request: DuplicateCleanupRequest
  ): Promise<DuplicateFileResponse<DuplicateCleanupResult>> =>
    ipcRenderer.invoke('library:clean-duplicates', request),
  onDuplicateProgress: (callback: (progress: DuplicateFileProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: DuplicateFileProgress): void =>
      callback(progress)
    ipcRenderer.on('library:duplicate-progress', handler)
    return () => ipcRenderer.removeListener('library:duplicate-progress', handler)
  },
  configureAutoImport: (enabled: boolean, ignoreShortSongs: boolean): Promise<void> =>
    ipcRenderer.invoke('library:configure-auto-import', { enabled, ignoreShortSongs }),
  getWatchedFolders: (): Promise<LibraryWatchDirectory[]> =>
    ipcRenderer.invoke('library:get-watched-folders'),
  setWatchedFolders: (folders: LibraryWatchDirectory[]): Promise<LibraryWatchDirectory[]> =>
    ipcRenderer.invoke('library:set-watched-folders', folders),
  onAutoImported: (callback: (event: LibraryAutoImportEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, result: LibraryAutoImportEvent): void =>
      callback(result)
    ipcRenderer.on('library:auto-imported', handler)
    return () => ipcRenderer.removeListener('library:auto-imported', handler)
  },
  importLocalMusicFile: (ignoreShortSongs = true) =>
    ipcRenderer.invoke(
      'library:import-local-file',
      ignoreShortSongs
    ) as Promise<ScanLocalMusicResult | null>,
  importLocalMusicFiles: (files: string[], ignoreShortSongs = true, includeSongs = false) =>
    ipcRenderer.invoke(
      'library:import-local-files',
      files,
      ignoreShortSongs,
      includeSongs
    ) as Promise<LocalMusicImportResult>,
  selectLocalMusicFolder: () =>
    ipcRenderer.invoke('library:select-local-folder') as Promise<string | null>,
  scanLocalMusicFolder: (directory: string, ignoreShortSongs = true, includeSongs = false) =>
    ipcRenderer.invoke(
      'library:scan-local-folder',
      directory,
      ignoreShortSongs,
      includeSongs
    ) as Promise<ScanLocalMusicResult>,
  showSongInFolder: (songId: number) =>
    ipcRenderer.invoke('library:show-song-in-folder', songId) as Promise<{
      success: boolean
      error?: string
    }>,
  onScanProgress: (
    callback: (progress: {
      current: number
      total: number
      added: number
      duplicates: number
    }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: Parameters<typeof callback>[0]
    ): void => {
      callback(progress)
    }
    ipcRenderer.on('library:scan-progress', handler)
    return () => ipcRenderer.removeListener('library:scan-progress', handler)
  }
}

const filesAPI = {
  removeBackgroundMedia: (url: string) => ipcRenderer.invoke('files:remove-background-media', url),
  importBackgroundMedia: (path: string) =>
    ipcRenderer.invoke('files:import-background-media', path),
  exportLibrary: (parts: Array<'songs' | 'playlists' | 'tags' | 'settings'>) =>
    ipcRenderer.invoke('files:export-library', parts),
  importLibrary: (filePath?: string) => ipcRenderer.invoke('files:import-library', filePath),
  recoverMovedSongs: () => ipcRenderer.invoke('files:recover-moved-songs'),
  onImportProgress: (
    callback: (progress: { current: number; total: number }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: { current: number; total: number }
    ): void => callback(progress)
    ipcRenderer.on('files:import-progress', handler)
    return () => ipcRenderer.removeListener('files:import-progress', handler)
  }
}

const windowAPI = {
  ready: (): void => ipcRenderer.send('window:ready'),
  startupReady: (): Promise<boolean> => ipcRenderer.invoke('window:startup-ready'),
  command: (command: 'minimize' | 'toggle-maximize' | 'close') =>
    ipcRenderer.invoke('window:command', command) as Promise<{ maximized: boolean }>,
  setTrafficLightVisible: (visible: boolean): void =>
    ipcRenderer.send('window:set-traffic-light-visible', visible),
  onState: (callback: (state: { maximized: boolean }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: { maximized: boolean }): void =>
      callback(state)
    ipcRenderer.on('window:state', handler)
    return () => ipcRenderer.removeListener('window:state', handler)
  }
}

const miniPlayerAPI = {
  enter: () => ipcRenderer.invoke('mini-player:enter') as Promise<{ success: boolean }>,
  restore: () => ipcRenderer.invoke('mini-player:restore') as Promise<{ success: boolean }>,
  ready: () => ipcRenderer.send('mini-player:ready'),
  update: (data: unknown) => ipcRenderer.send('mini-player:update', data),
  action: (action: 'previous' | 'toggle' | 'next') =>
    ipcRenderer.send('mini-player:action', action),
  onUpdate: (callback: (data: unknown) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: unknown): void => callback(data)
    ipcRenderer.on('mini-player:update', handler)
    return () => ipcRenderer.removeListener('mini-player:update', handler)
  },
  onAction: (callback: (action: 'previous' | 'toggle' | 'next') => void): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      action: 'previous' | 'toggle' | 'next'
    ): void => callback(action)
    ipcRenderer.on('mini-player:action', handler)
    return () => ipcRenderer.removeListener('mini-player:action', handler)
  },
  onRequestState: (callback: () => void): (() => void) => {
    const handler = (): void => callback()
    ipcRenderer.on('mini-player:request-state', handler)
    return () => ipcRenderer.removeListener('mini-player:request-state', handler)
  }
}

const desktopLyricsAPI = {
  open: () => ipcRenderer.invoke('desktop-lyrics:open') as Promise<{ success: boolean }>,
  close: () => ipcRenderer.invoke('desktop-lyrics:close') as Promise<{ success: boolean }>,
  ready: () => ipcRenderer.send('desktop-lyrics:ready'),
  update: (data: unknown) => ipcRenderer.send('desktop-lyrics:update', data),
  action: (action: 'previous' | 'toggle' | 'next') =>
    ipcRenderer.send('desktop-lyrics:action', action),
  setLocked: (locked: boolean) => ipcRenderer.send('desktop-lyrics:set-locked', locked),
  syncFontSize: (fontSize: number) => ipcRenderer.send('desktop-lyrics:sync-font-size', fontSize),
  resizeForFont: (fontSize: number, preserveSavedBounds = false) =>
    ipcRenderer.send('desktop-lyrics:resize-for-font', fontSize, preserveSavedBounds),
  onUpdate: (callback: (data: unknown) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: unknown): void => callback(data)
    ipcRenderer.on('desktop-lyrics:update', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:update', handler)
  },
  onAction: (callback: (action: 'previous' | 'toggle' | 'next') => void): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      action: 'previous' | 'toggle' | 'next'
    ): void => callback(action)
    ipcRenderer.on('desktop-lyrics:action', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:action', handler)
  },
  onRequestState: (callback: () => void): (() => void) => {
    const handler = (): void => callback()
    ipcRenderer.on('desktop-lyrics:request-state', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:request-state', handler)
  },
  onClosed: (callback: () => void): (() => void) => {
    const handler = (): void => callback()
    ipcRenderer.on('desktop-lyrics:closed', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:closed', handler)
  },
  onFontSizeChanged: (callback: (fontSize: number) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, fontSize: number): void =>
      callback(fontSize)
    ipcRenderer.on('desktop-lyrics:font-size-changed', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:font-size-changed', handler)
  },
  onBounds: (
    callback: (bounds: { width: number; height: number; syncFontSize?: boolean }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      bounds: { width: number; height: number; syncFontSize?: boolean }
    ): void => callback(bounds)
    ipcRenderer.on('desktop-lyrics:bounds', handler)
    return () => ipcRenderer.removeListener('desktop-lyrics:bounds', handler)
  }
}

const remoteSourceAPI = {
  test: (config: RemoteConnection) =>
    ipcRenderer.invoke('remote-source:test', config) as Promise<{
      success: boolean
      data?: { version: string }
      error?: string
    }>,
  chooseCacheDirectory: () =>
    ipcRenderer.invoke('remote-source:choose-cache-directory') as Promise<{
      success: boolean
      data?: string
    }>,
  defaultCacheDirectory: () =>
    ipcRenderer.invoke('remote-source:default-cache-directory') as Promise<{
      success: boolean
      data?: string
    }>,
  cacheSize: (directory: string) =>
    ipcRenderer.invoke('remote-source:cache-size', directory) as Promise<{
      success: boolean
      data?: number
    }>,
  sync: (sourceId: number) =>
    ipcRenderer.invoke('remote-source:sync', sourceId) as Promise<{
      success: boolean
      data?: { imported: number; total: number }
      error?: string
    }>,
  cacheSong: (songId: number) =>
    ipcRenderer.invoke('remote-source:cache-song', songId) as Promise<{
      success: boolean
      data?: string
      error?: string
    }>
}

const appUpdateAPI = {
  status: () => ipcRenderer.invoke('app-update:status'),
  check: () => ipcRenderer.invoke('app-update:check'),
  download: () => ipcRenderer.invoke('app-update:download'),
  install: () => ipcRenderer.invoke('app-update:install'),
  onStatus: (callback: (status: unknown) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: unknown): void => callback(status)
    ipcRenderer.on('app-update:status', handler)
    return () => ipcRenderer.removeListener('app-update:status', handler)
  }
}

function sourceRequest<T>(
  request: import('../shared/networkSources').SourceRequest,
  options?: import('../shared/networkSources').SourceRequestOptions
): Promise<import('../shared/networkSources').NetworkSourceResult<T>> {
  return ipcRenderer.invoke('network-sources:invoke', {
    ...request,
    requestId: options?.requestId ?? request.requestId
  })
}
async function sourceValue<T>(
  request: import('../shared/networkSources').SourceRequest,
  options?: import('../shared/networkSources').SourceRequestOptions
): Promise<T> {
  const result = await sourceRequest<T>(request, options)
  if (!result.success) throw Object.assign(new Error(result.error), { failure: result.failure })
  return result.data as T
}

const lyricsAPI = {
  openInEditor: (request: { songId: number; lyrics: string; lyricFormat?: string }) =>
    ipcRenderer.invoke('lyrics:open-in-editor', request) as Promise<{
      success: boolean
      error?: string
    }>,
  loadSource: (audioPath: string, source: 'embedded' | 'local' | 'network') =>
    ipcRenderer.invoke('lyrics:load-source', { audioPath, source }),
  searchNetwork: (
    { title, artist, album, preferWordTimed, songId, searchMode }: LyricSearchRequest,
    options?: import('../shared/networkSources').SourceRequestOptions
  ) =>
    sourceRequest<import('../shared/networkSources').NetworkLyricCandidate[]>(
      {
        operation: 'lyrics.search',
        query: {
          title,
          artist,
          album,
          preferWordTimed,
          ...(songId === undefined ? {} : { songId }),
          ...(searchMode === undefined ? {} : { searchMode })
        }
      },
      options
    )
}
const fontsAPI = {
  list: () => ipcRenderer.invoke('fonts:list'),
  openDirectory: () => ipcRenderer.invoke('fonts:open-directory')
}

const metadataAPI = {
  listSources: () =>
    ipcRenderer.invoke('metadata:source-list') as Promise<
      SourceApiResult<{ id: string; displayName: string }[]>
    >,
  searchTracks: (
    sourceId: string,
    query: string,
    options?: import('../shared/networkSources').SourceRequestOptions
  ) =>
    sourceRequest<SourceTrackSummary[]>({ operation: 'metadata.search', sourceId, query }, options),
  getTrack: (
    resource: SourceResourceRef,
    options?: import('../shared/networkSources').SourceRequestOptions
  ) => sourceRequest<SourceTrackDetail>({ operation: 'metadata.get', resource }, options),
  getTrackLyrics: (
    resource: SourceResourceRef,
    options?: import('../shared/networkSources').SourceRequestOptions
  ) =>
    sourceRequest<import('../shared/networkSources').NetworkLyricCandidate | null>(
      { operation: 'lyrics.get', resource },
      options
    ),
  sourceSnapshot: (songId: number) =>
    ipcRenderer.invoke('metadata:source-snapshot', { songId }) as Promise<
      SourceApiResult<SourceMetadataSnapshot>
    >,
  applySource: (request: ApplySourceMetadataRequest) =>
    ipcRenderer.invoke('metadata:source-apply', request) as Promise<{
      success: boolean
      error?: string
    }>,
  read: (songId: number) =>
    ipcRenderer.invoke('metadata:read', songId) as Promise<{
      success: boolean
      data?: unknown
      error?: string
    }>,
  write: (songId: number, metadata: unknown) =>
    ipcRenderer.invoke('metadata:write', { songId, metadata }) as Promise<{
      success: boolean
      error?: string
    }>,
  reload: (songIds: number[]) =>
    ipcRenderer.invoke('metadata:reload', songIds) as Promise<{
      success: boolean
      data?: { reloaded: number; failed: number }
      error?: string
    }>,
  chooseCover: () =>
    ipcRenderer.invoke('metadata:choose-cover') as Promise<{
      success: boolean
      data?: { filePath: string; dataUrl: string }
      error?: string
    }>,
  searchCovers: (
    query: { title: string; artist?: string | null; album?: string | null },
    options?: import('../shared/networkSources').SourceRequestOptions
  ) =>
    sourceRequest<
      Array<import('../shared/networkSources').ArtworkCandidate & { previewUrl: string }>
    >({ operation: 'artwork.search', query, previews: true }, options),
  clearArtistArtworkCache: () =>
    ipcRenderer.invoke('artist-artwork:clear-cache') as Promise<{
      success: boolean
      data?: { files: number }
      error?: string
    }>,
  onArtistArtworkCacheCleared: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('artist-artwork:cache-cleared', listener)
    return () => ipcRenderer.removeListener('artist-artwork:cache-cleared', listener)
  },
  resolveArtistArtwork: (
    name: string,
    options?: import('../shared/networkSources').SourceRequestOptions
  ) =>
    sourceRequest<{ path: string | null }>({ operation: 'artistArtwork.resolve', name }, options),
  downloadCover: (
    imageUrl: string,
    options?: import('../shared/networkSources').SourceRequestOptions
  ) => sourceRequest<{ dataUrl: string }>({ operation: 'artwork.fetch', imageUrl }, options)
}
const shortcutsAPI = {
  registerGlobal: (shortcuts: Record<string, string>) =>
    ipcRenderer.invoke('shortcuts:register-global', shortcuts) as Promise<{
      success: boolean
      data?: { failed: string[] }
      error?: string
    }>,
  unregisterGlobal: () =>
    ipcRenderer.invoke('shortcuts:unregister-global') as Promise<{ success: boolean }>,
  onAction: (callback: (action: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: string): void => callback(action)
    ipcRenderer.on('shortcuts:action', listener)
    return () => ipcRenderer.removeListener('shortcuts:action', listener)
  }
}
const systemAPI = {
  hasPendingAudioFiles: () =>
    ipcRenderer.invoke('system:has-pending-audio-files') as Promise<boolean>,
  openDefaultApps: () =>
    ipcRenderer.invoke('system:open-default-apps') as Promise<{ success: boolean; error?: string }>,
  audioFilesReady: (ready: boolean): void => ipcRenderer.send('system:audio-files-ready', ready),
  onOpenAudioFiles: (
    callback: (songs: import('../renderer/src/types/library').LibrarySong[]) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      songs: import('../renderer/src/types/library').LibrarySong[]
    ): void => callback(songs)
    ipcRenderer.on('system:open-audio-files', listener)
    return () => ipcRenderer.removeListener('system:open-audio-files', listener)
  },
  onOpenFilesError: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('system:open-files-error', listener)
    return () => ipcRenderer.removeListener('system:open-files-error', listener)
  },
  setLocale: (locale: 'zh' | 'en'): void => ipcRenderer.send('system:set-locale', locale),
  getTaskbarControls: () => ipcRenderer.invoke('system:get-taskbar-controls'),
  getSystemMediaControls: () => ipcRenderer.invoke('system:get-media-controls'),
  setSystemMediaControls: (enabled: boolean) =>
    ipcRenderer.invoke('system:set-media-controls', enabled),
  onSystemMediaAction: (
    callback: (
      action: import('../shared/systemMediaControls').SystemMediaAction
    ) => boolean | Promise<boolean>
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: { id: string; action: import('../shared/systemMediaControls').SystemMediaAction }
    ): void => {
      if (
        !request ||
        typeof request.id !== 'string' ||
        !['play', 'pause', 'previous', 'next'].includes(request.action)
      )
        return
      void Promise.resolve()
        .then(() => callback(request.action))
        .then(
          (success) =>
            ipcRenderer.send('system:media-action-result', {
              id: request.id,
              success: success === true
            }),
          () => ipcRenderer.send('system:media-action-result', { id: request.id, success: false })
        )
    }
    ipcRenderer.on('system:media-action', listener)
    return () => ipcRenderer.removeListener('system:media-action', listener)
  },
  setTaskbarControls: (enabled: boolean) =>
    ipcRenderer.invoke('system:set-taskbar-controls', enabled),
  setCloseToTray: (enabled: boolean) => ipcRenderer.invoke('system:set-close-to-tray', enabled),
  setAutoStart: (enabled: boolean) => ipcRenderer.invoke('system:set-auto-start', enabled),
  getMicaState: () => ipcRenderer.invoke('system:get-mica-state'),
  getWindowMaterialState: () => ipcRenderer.invoke('system:get-window-material'),
  setWindowMaterial: (material: import('../shared/windowMaterial').WindowMaterial) =>
    ipcRenderer.invoke('system:set-window-material', material),
  setMicaEnabled: (enabled: boolean) => ipcRenderer.invoke('system:set-mica-enabled', enabled),
  updateTray: (data: {
    canPrevious?: boolean
    canNext?: boolean
    filePath?: string
    playbackState?: import('../shared/systemMediaControls').SystemMediaPlaybackState
    cover?: string
    title: string
    artist: string
    album?: string
    isPlaying: boolean
    hasTrack?: boolean
  }) => ipcRenderer.send('tray:update', data),
  onTrayAction: (callback: (action: 'previous' | 'toggle' | 'next') => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      action: 'previous' | 'toggle' | 'next'
    ): void => callback(action)
    ipcRenderer.on('tray:action', listener)
    return () => ipcRenderer.removeListener('tray:action', listener)
  }
}

// Custom APIs for renderer
const api = {
  plugins: {
    getProxy: () => ipcRenderer.invoke('plugins:proxy:get'),
    setProxy: (settings: import('../shared/pluginProxy').PluginProxySettings) =>
      ipcRenderer.invoke('plugins:proxy:set', settings),
    logs: () => ipcRenderer.invoke('plugins:logs'),
    reportThemeFailure: (pluginId: string, revision: string, code: string, detail: string) =>
      ipcRenderer.send('plugins:theme-failure', { pluginId, revision, code, detail }),
    themes: () =>
      ipcRenderer.invoke('plugins:themes') as Promise<
        import('../shared/networkSources').NetworkSourceResult<
          import('../shared/themePlugins').InstalledPluginTheme[]
        >
      >,
    catalog: (refresh = false) =>
      ipcRenderer.invoke('plugins:catalog', refresh) as Promise<
        import('../shared/networkSources').NetworkSourceResult<
          import('../shared/plugins').OfficialPluginEntry[]
        >
      >,
    install: (pluginId: string) =>
      ipcRenderer.invoke('plugins:install', pluginId) as Promise<{
        success: boolean
        error?: string
      }>,
    uninstall: (pluginId: string) =>
      ipcRenderer.invoke('plugins:uninstall', pluginId) as Promise<{
        success: boolean
        error?: string
      }>,
    importPackage: (filePath?: string) =>
      ipcRenderer.invoke('plugins:import', filePath) as Promise<{
        success: boolean
        cancelled?: boolean
        error?: string
      }>,
    list: () =>
      ipcRenderer.invoke('plugins:list') as Promise<
        import('../shared/networkSources').NetworkSourceResult<
          import('../shared/plugins').PluginInfo[]
        >
      >,
    setEnabled: (pluginId: string, enabled: boolean) =>
      ipcRenderer.invoke('plugins:set-enabled', { pluginId, enabled }) as Promise<{
        success: boolean
        error?: string
      }>,
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('plugins:changed', listener)
      return () => ipcRenderer.removeListener('plugins:changed', listener)
    }
  },
  networkSources: {
    request: sourceRequest,
    cancelRequest: (requestId: string) =>
      ipcRenderer.invoke('network-sources:cancel', requestId) as Promise<{
        success: boolean
        cancelled: boolean
      }>,
    list: () =>
      ipcRenderer.invoke('network-sources:list') as Promise<
        import('../shared/networkSources').NetworkSourceResult<
          import('../shared/networkSources').NetworkSourceInfo[]
        >
      >,
    setEnabled: (sourceId: string, enabled: boolean) =>
      ipcRenderer.invoke('network-sources:set-enabled', { sourceId, enabled }) as Promise<{
        success: boolean
        error?: string
      }>,
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('network-sources:changed', listener)
      return () => ipcRenderer.removeListener('network-sources:changed', listener)
    }
  },
  log: {
    getLevel: () => ipcRenderer.invoke('log:get-level'),
    setLevel: (level: 'debug' | 'info' | 'warn' | 'error') =>
      ipcRenderer.invoke('log:set-level', level),
    write: (level: 'debug' | 'info' | 'warn' | 'error', message: string) =>
      ipcRenderer.send('log:write', { level, message }),
    recent: () => ipcRenderer.invoke('log:recent'),
    openDirectory: () => ipcRenderer.invoke('log:open-directory'),
    onEntry: (callback: (entry: unknown) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, entry: unknown): void => callback(entry)
      ipcRenderer.on('log:entry', listener)
      return () => ipcRenderer.removeListener('log:entry', listener)
    }
  },
  audio: audioAPI,
  database: databaseAPI,
  downloads: downloadsAPI,
  library: libraryAPI,
  files: filesAPI,
  lyrics: lyricsAPI,
  fonts: fontsAPI,
  themes: {
    removePackage: (id: string) => ipcRenderer.invoke('themes:remove', id)
  },
  metadata: metadataAPI,
  shortcuts: shortcutsAPI,
  system: systemAPI,
  miniPlayer: miniPlayerAPI,
  desktopLyrics: desktopLyricsAPI,
  remoteSource: remoteSourceAPI,
  appUpdate: appUpdateAPI,
  window: windowAPI
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    ipcRenderer.send(
      'log:preload',
      error instanceof Error ? error.stack || error.message : String(error)
    )
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
