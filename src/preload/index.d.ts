import type { RemoteConnection } from '../shared/remoteSources'
import type {
  ApplyAudioProcessingProfileResult,
  AudioSettingsResult,
  RestartAudioEngineResult
} from '../shared/audioProcessingProfiles'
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
import { ElectronAPI } from '@electron-toolkit/preload'
import type { LogEntry } from '../main/service/loggerService'
import type {
  AudioChainStatus,
  CompressorConfig,
  CrossfeedConfig,
  DelayConfig,
  DeviceInfo,
  DspNodeConfig,
  EqBand,
  ImpulseResponseConfig,
  PlaybackStatus,
  ResamplerConfig,
  StereoFieldConfig,
  TransitionConfig
} from '../renderer/src/types/audio'
import type { DatabaseAction, DatabaseResponse } from '../main/ipc/databaseIpcHandlers'
import type {
  LocalMusicImportResult,
  ScanLocalMusicResult,
  ScanProgress
} from '../main/ipc/scanIpcHandlers'

declare global {
  interface Window {
    electron: ElectronAPI
    api: {
      plugins: {
        getProxy(): Promise<
          import('../shared/networkSources').NetworkSourceResult<
            import('../shared/pluginProxy').PluginProxySettings
          >
        >
        setProxy(settings: import('../shared/pluginProxy').PluginProxySettings): Promise<{
          success: boolean
          error?: string
        }>
        logs(): Promise<
          import('../shared/networkSources').NetworkSourceResult<
            import('../shared/pluginLogs').PluginLogEntry[]
          >
        >
        reportThemeFailure(pluginId: string, revision: string, code: string, detail: string): void
        themes(): Promise<
          import('../shared/networkSources').NetworkSourceResult<
            import('../shared/themePlugins').InstalledPluginTheme[]
          >
        >
        catalog(
          refresh?: boolean
        ): Promise<
          import('../shared/networkSources').NetworkSourceResult<
            import('../shared/plugins').OfficialPluginEntry[]
          >
        >
        install(pluginId: string): Promise<{ success: boolean; error?: string }>
        uninstall(pluginId: string): Promise<{ success: boolean; error?: string }>
        importPackage(
          filePath?: string
        ): Promise<{ success: boolean; cancelled?: boolean; error?: string }>
        list(): Promise<
          import('../shared/networkSources').NetworkSourceResult<
            import('../shared/plugins').PluginInfo[]
          >
        >
        setEnabled(
          pluginId: string,
          enabled: boolean
        ): Promise<{ success: boolean; error?: string }>
        onChanged(callback: () => void): () => void
      }
      networkSources: {
        request<T>(
          request: import('../shared/networkSources').SourceRequest,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<import('../shared/networkSources').NetworkSourceResult<T>>
        cancelRequest(requestId: string): Promise<{ success: boolean; cancelled: boolean }>
        list(): Promise<
          import('../shared/networkSources').NetworkSourceResult<
            import('../shared/networkSources').NetworkSourceInfo[]
          >
        >
        setEnabled(
          sourceId: string,
          enabled: boolean
        ): Promise<{ success: boolean; error?: string }>
        onChanged(callback: () => void): () => void
      }
      log: {
        getLevel(): Promise<LogEntry['level']>
        setLevel(level: LogEntry['level']): Promise<{
          success: boolean
          level?: LogEntry['level']
          error?: string
        }>
        write(level: LogEntry['level'], message: string): void
        recent(): Promise<LogEntry[]>
        openDirectory(): Promise<{ success: boolean; error?: string }>
        onEntry(callback: (entry: LogEntry) => void): () => void
      }
      audio: {
        getStemRuntimeStatus(): Promise<AutoMixRuntimeStatus>
        downloadStemRuntime(): Promise<AutoMixRuntimeStatus>
        cancelStemRuntimeDownload(): Promise<AutoMixRuntimeStatus>
        uninstallStemRuntime(): Promise<AutoMixRuntimeStatus>
        getStemCacheInfo(): Promise<AutoMixStemCacheInfo>
        clearStemCache(): Promise<AutoMixStemCacheResult>
        getFilePath(file: File): string
        open(filePath: string): Promise<{ success: boolean; data?: unknown; error?: string }>
        play(startPosition?: number): Promise<{ success: boolean }>
        pause(): Promise<{ success: boolean }>
        stop(): Promise<{ success: boolean }>
        seek(positionMs: number): Promise<{ success: boolean }>
        setVolume(volume: number): Promise<{ success: boolean }>
        setPreamp(db: number, enabled: boolean): Promise<{ success: boolean }>
        resetAudioProcessingSettings(): Promise<{ success: boolean; error?: string }>
        listAudioProcessingProfiles(): Promise<AudioSettingsResult & { data?: string[] }>
        saveAudioProcessingProfile(name: string): Promise<AudioSettingsResult>
        applyAudioProcessingProfile(name: string): Promise<ApplyAudioProcessingProfileResult>
        deleteAudioProcessingProfile(name: string): Promise<AudioSettingsResult>
        restartAudioEngine(): Promise<RestartAudioEngineResult>
        setReplayGain(config: {
          mode: 'off' | 'track' | 'album'
          preventClipping: boolean
        }): Promise<{ success: boolean }>
        getReplayGain(): Promise<{
          success: boolean
          data?: {
            mode: 'off' | 'track' | 'album'
            preventClipping: boolean
            active: boolean
            appliedGainDb: number
          }
          error?: string
        }>
        setPlaybackSpeed(config: { enabled: boolean; speed: number }): Promise<{ success: boolean }>
        getPlaybackSpeed(): Promise<{
          success: boolean
          data?: { enabled: boolean; speed: number }
          error?: string
        }>
        setEqBands(bands: EqBand[]): Promise<{ success: boolean }>
        getEqBands(): Promise<{ success: boolean; data?: EqBand[]; error?: string }>
        setResamplerConfig(config: ResamplerConfig): Promise<{ success: boolean }>
        getResamplerConfig(): Promise<{ success: boolean; data?: ResamplerConfig; error?: string }>
        setDopEnabled(enabled: boolean): Promise<{ success: boolean }>
        getDopEnabled(): Promise<{ success: boolean; data?: boolean; error?: string }>
        setTransitionConfig(config: TransitionConfig): Promise<{ success: boolean }>
        setNextTrack(filePath: string, sourceFile?: string): Promise<{ success: boolean }>
        getTransitionConfig(): Promise<{
          success: boolean
          data?: TransitionConfig
          error?: string
        }>
        setDspNodes(nodes: DspNodeConfig[]): Promise<{ success: boolean }>
        getDspNodes(): Promise<{ success: boolean; data?: DspNodeConfig[]; error?: string }>
        setCompressorConfig(config: CompressorConfig): Promise<{ success: boolean }>
        getCompressorConfig(): Promise<{
          success: boolean
          data?: CompressorConfig
          error?: string
        }>
        setDelayConfig(config: DelayConfig): Promise<{ success: boolean }>
        getDelayConfig(): Promise<{ success: boolean; data?: DelayConfig; error?: string }>
        setReverbConfig(config: {
          roomSize: number
          decay: number
          mix: number
        }): Promise<{ success: boolean }>
        getReverbConfig(): Promise<{
          success: boolean
          data?: { roomSize: number; decay: number; mix: number }
          error?: string
        }>
        setChorusConfig(config: {
          rateHz: number
          depthMs: number
          mix: number
        }): Promise<{ success: boolean }>
        getChorusConfig(): Promise<{
          success: boolean
          data?: { rateHz: number; depthMs: number; mix: number }
          error?: string
        }>
        setNoiseGateConfig(config: {
          thresholdDb: number
          attackMs: number
          holdMs: number
          releaseMs: number
          rangeDb: number
        }): Promise<{ success: boolean }>
        getNoiseGateConfig(): Promise<{
          success: boolean
          data?: {
            thresholdDb: number
            attackMs: number
            holdMs: number
            releaseMs: number
            rangeDb: number
          }
          error?: string
        }>
        setPhaserConfig(config: {
          rateHz: number
          depth: number
          centerHz: number
          feedback: number
          mix: number
        }): Promise<{ success: boolean }>
        getPhaserConfig(): Promise<{
          success: boolean
          data?: { rateHz: number; depth: number; centerHz: number; feedback: number; mix: number }
          error?: string
        }>
        setChannelMatrixConfig(config: {
          enabled: boolean
          balance: number
          swapStereo: boolean
          monoDownmix: boolean
          outputGains: number[]
        }): Promise<{ success: boolean }>
        getChannelMatrixConfig(): Promise<{
          success: boolean
          data?: {
            enabled: boolean
            balance: number
            swapStereo: boolean
            monoDownmix: boolean
            outputGains: number[]
          }
          error?: string
        }>
        setStereoFieldConfig(config: StereoFieldConfig): Promise<{ success: boolean }>
        getStereoFieldConfig(): Promise<{ success: boolean; data?: StereoFieldConfig }>
        setCrossfeedConfig(config: CrossfeedConfig): Promise<{ success: boolean }>
        getCrossfeedConfig(): Promise<{ success: boolean; data?: CrossfeedConfig }>
        setImpulseResponseConfig(
          config: ImpulseResponseConfig
        ): Promise<{ success: boolean; error?: string }>
        getImpulseResponseConfig(): Promise<{ success: boolean; data?: ImpulseResponseConfig }>
        setLimiter(config: {
          enabled: boolean
          ceilingDb: number
          releaseMs: number
        }): Promise<{ success: boolean }>
        getLimiter(): Promise<{
          success: boolean
          data?: { enabled: boolean; ceilingDb: number; releaseMs: number }
          error?: string
        }>
        enumerateDevices(): Promise<{ success: boolean; data?: DeviceInfo[]; error?: string }>
        setDevice(deviceId: string): Promise<{ success: boolean }>
        setBackend(backend: string): Promise<{ success: boolean }>
        selectOutputDevice(backend: string, deviceId: string): Promise<{ success: boolean }>
        getOutputDeviceSettings(): Promise<{
          success: boolean
          data?: { backend: string; deviceId: string }
          error?: string
        }>
        getEngineInfo(): Promise<{
          success: boolean
          data?: { version: string; outputDevice: { backend: string; deviceId: string } }
          error?: string
        }>
        getStatus(): Promise<{ success: boolean; data?: PlaybackStatus; error?: string }>
        getAudioChain(): Promise<{ success: boolean; data?: AudioChainStatus; error?: string }>
        getAudioAnalysis(
          includeSpectrum?: boolean,
          includeEqSpectrum?: boolean
        ): Promise<{
          success: boolean
          data?: {
            outputTimeMs: number
            analysisTimeMs: number
            analysisLatencyMs: number
            rms: number
            lowEnergy: number
            onsetStrength: number
            droppedFrames: number
            glitchCount?: number
            clipGuardLimitedFrames: number
            clipGuardReductionDb: number
            beatSequence: number
            bpm: number
            momentaryLufs: number
            shortTermLufs: number
            integratedLufs: number
            spectrum?: number[]
            eqSpectrum?: number[]
          }
          error?: string
        }>
        setAnalysisEnabled(enabled: boolean): Promise<{ success: boolean; error?: string }>
        setEqSpectrumAnalysisEnabled(
          enabled: boolean
        ): Promise<{ success: boolean; error?: string }>
        attachRenderer(): Promise<{
          success: boolean
          data?: Array<{ reason: string; filePath: string; nextFilePath?: string }>
        }>
        switchPlaybackView(enabled: boolean): Promise<{ success: boolean; error?: string }>
        setExtremePlayback(enabled: boolean): Promise<{ success: boolean; error?: string }>
        setLoudnessAnalysisEnabled(enabled: boolean): Promise<{ success: boolean; error?: string }>
        setSpectrumAnalysisEnabled(enabled: boolean): Promise<{ success: boolean; error?: string }>

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        onEvent(type: string, callback: (data: any) => void): () => void
        onStateChanged(callback: (data: { state: string; trackInfo: unknown }) => void): () => void
        onPositionChanged(
          callback: (data: { positionMs: number; durationMs: number }) => void
        ): () => void
        onTrackEnded(
          callback: (data: { reason: string; filePath: string; nextFilePath?: string }) => void
        ): () => void
        onAudioChainChanged(callback: (data: AudioChainStatus) => void): () => void
        onError(
          callback: (data: { code: number; message: string; recoverable: boolean }) => void
        ): () => void
      }
      database: {
        getSearchIndexStatus(): Promise<import('../shared/searchIndex').SearchIndexStatus | null>
        onSearchIndexStatusChanged(
          callback: (status: import('../shared/searchIndex').SearchIndexStatus) => void
        ): () => void
        onSearchIndexChanged(callback: () => void): () => void
        command(action: DatabaseAction, params?: unknown): Promise<DatabaseResponse>
        savePlaybackSession(
          input: import('../shared/playbackSession').PlaybackSessionWrite
        ): Promise<DatabaseResponse<boolean>>
        savePlaybackSessionSync(
          input: import('../shared/playbackSession').PlaybackSessionWrite
        ): DatabaseResponse<boolean>
        saveSync(key: string, value: unknown): { success: boolean; error?: string }
        getSync(key: string): { success: boolean; data?: unknown; error?: string }
        recordPlayEventSync(input: {
          statisticsGeneration: string
          songId: number
          startedAt: number
          playedMs: number
          durationMs: number
          endReason: 'closed'
          startOrigin: 'automatic' | 'manual' | 'search' | 'return' | 'recommendation'
          context?: { sessionId: string; queueKind: 'ordered' | 'shuffle' | 'recommendation' }
        }): { success: boolean; error?: string }
      }
      downloads: {
        chooseDirectory(): Promise<string | null>
        history(): Promise<
          Array<{
            id: number
            platform: string
            resourceId: string
            title: string | null
            filePath: string | null
            quality: string | null
            status: 'downloading' | 'done' | 'error'
            progress: number
            createdAt: string
          }>
        >
        thumbnail(url: string): Promise<string>
        showInFolder(filePath: string): Promise<{ success: boolean; error?: string }>
        search(
          platform: string,
          query: string,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<
          Array<{
            platform: string
            selected?: boolean
            id: string
            title: string
            url: string
            thumbnail: string | null
            thumbnailUrl?: string | null
            duration: number | null
            uploader: string | null
          }>
        >
        parse(
          url: string,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<
          Array<{
            platform: string
            selected?: boolean
            id: string
            title: string
            url: string
            thumbnail: string | null
            thumbnailUrl?: string | null
            duration: number | null
            uploader: string | null
          }>
        >
        start(request: {
          platform: string
          url: string
          title: string
          resourceId: string
          directory: string
          downloadType: 'audio' | 'video'
          quality: 'best' | 'high' | 'standard' | 'compact'
          locale?: string
        }): Promise<{ taskId: string }>
        onProgress(
          callback: (progress: {
            taskId: string
            status: 'downloading' | 'done' | 'error'
            progress: number
            filePath?: string
            title?: string
            error?: string
          }) => void
        ): () => void
      }
      library: {
        getDuplicateTaskState(): Promise<DuplicateTaskState | null>
        getDuplicateTaskDetails(): Promise<DuplicateTaskDetails>
        startDuplicateTask(
          options?: DuplicateScanOptions
        ): Promise<DuplicateFileResponse<DuplicateTaskState>>
        resumeDuplicateTask(): Promise<DuplicateFileResponse<DuplicateTaskState>>
        pauseDuplicateTask(): Promise<DuplicateFileResponse<boolean>>
        saveDuplicateSelection(
          reportId: string,
          retainedIds: number[]
        ): Promise<DuplicateFileResponse<boolean>>
        onDuplicateTask(callback: (state: DuplicateTaskState | null) => void): () => void
        detectDuplicateFiles(
          options?: DuplicateScanOptions
        ): Promise<DuplicateFileResponse<DuplicateFileReport>>
        clearDuplicateCache(): Promise<DuplicateFileResponse<boolean>>
        cancelDuplicateScan(): Promise<void>
        exportDuplicateReport(
          reportId: string,
          language?: 'zh' | 'en'
        ): Promise<DuplicateFileResponse<boolean>>
        cleanDuplicateFiles(
          request: DuplicateCleanupRequest
        ): Promise<DuplicateFileResponse<DuplicateCleanupResult>>
        onDuplicateProgress(callback: (progress: DuplicateFileProgress) => void): () => void
        configureAutoImport(enabled: boolean, ignoreShortSongs: boolean): Promise<void>
        getWatchedFolders(): Promise<LibraryWatchDirectory[]>
        setWatchedFolders(folders: LibraryWatchDirectory[]): Promise<LibraryWatchDirectory[]>
        onAutoImported(callback: (event: LibraryAutoImportEvent) => void): () => void
        importLocalMusicFile(ignoreShortSongs?: boolean): Promise<ScanLocalMusicResult | null>
        importLocalMusicFiles(
          files: string[],
          ignoreShortSongs?: boolean,
          includeSongs?: boolean
        ): Promise<LocalMusicImportResult>
        selectLocalMusicFolder(): Promise<string | null>
        scanLocalMusicFolder(
          directory: string,
          ignoreShortSongs?: boolean,
          includeSongs?: boolean
        ): Promise<ScanLocalMusicResult>
        showSongInFolder(songId: number): Promise<{ success: boolean; error?: string }>
        onScanProgress(callback: (progress: ScanProgress) => void): () => void
      }
      files: {
        removeBackgroundMedia(url: string): Promise<{ success: boolean }>
        importBackgroundMedia(path: string): Promise<{
          success: boolean
          data?: { url: string }
          error?: string
        }>
        exportLibrary(parts: Array<'songs' | 'playlists' | 'tags' | 'settings'>): Promise<{
          success: boolean
          cancelled?: boolean
          data?: { filePath: string }
          error?: string
        }>
        importLibrary(filePath?: string): Promise<{
          success: boolean
          cancelled?: boolean
          data?: { added: number; skipped: number }
          error?: string
        }>
        recoverMovedSongs(): Promise<{
          success: boolean
          cancelled?: boolean
          data?: { total: number; recovered: number }
          error?: string
        }>
        onImportProgress(
          callback: (progress: { current: number; total: number }) => void
        ): () => void
      }
      lyrics: {
        openInEditor(request: {
          songId: number
          lyrics: string
          lyricFormat?: string
        }): Promise<{ success: boolean; error?: string }>
        loadSource(
          audioPath: string,
          source: 'embedded' | 'local' | 'network'
        ): Promise<{
          success: boolean
          data?: {
            content: string
            format: 'lrc' | 'elrc' | 'yrc' | 'krc' | 'ttml' | 'plain'
            path?: string
          } | null
          error?: string
        }>
        searchNetwork(
          request: import('../shared/networkSources').LyricSearchRequest,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<{
          success: boolean
          data?: import('../shared/networkSources').NetworkLyricCandidate[]
          error?: string
          failure?: import('../shared/networkSources').SourceFailure
        }>
      }
      fonts: {
        list(): Promise<{
          success: boolean
          data?: Array<{ family: string; file: string; url: string }>
        }>
        openDirectory(): Promise<{ success: boolean; error?: string }>
      }
      themes: {
        removePackage(id: string): Promise<{ success: boolean; error?: string }>
      }
      metadata: {
        listSources(): Promise<
          import('../shared/sourceMetadata').SourceApiResult<{ id: string; displayName: string }[]>
        >
        searchTracks(
          sourceId: string,
          query: string,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<
          import('../shared/sourceMetadata').SourceApiResult<
            import('../shared/sourceMetadata').SourceTrackSummary[]
          >
        >
        getTrack(
          resource: import('../shared/networkSources').SourceResourceRef,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<
          import('../shared/sourceMetadata').SourceApiResult<
            import('../shared/sourceMetadata').SourceTrackDetail
          >
        >
        getTrackLyrics(
          resource: import('../shared/networkSources').SourceResourceRef,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<
          import('../shared/sourceMetadata').SourceApiResult<
            import('../shared/networkSources').NetworkLyricCandidate | null
          >
        >
        sourceSnapshot(
          songId: number
        ): Promise<
          import('../shared/sourceMetadata').SourceApiResult<
            import('../shared/sourceMetadata').SourceMetadataSnapshot
          >
        >
        applySource(
          request: import('../shared/sourceMetadata').ApplySourceMetadataRequest
        ): Promise<{ success: boolean; error?: string }>
        read(songId: number): Promise<{ success: boolean; data?: unknown; error?: string }>
        write(songId: number, metadata: unknown): Promise<{ success: boolean; error?: string }>
        reload(songIds: number[]): Promise<{
          success: boolean
          data?: { reloaded: number; failed: number }
          error?: string
        }>
        chooseCover(): Promise<{
          success: boolean
          data?: { filePath: string; dataUrl: string }
          error?: string
        }>
        searchCovers(
          request: {
            title: string
            artist?: string | null
            album?: string | null
          },
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<{
          success: boolean
          data?: Array<{
            id: string
            title: string
            artist: string
            album: string
            imageUrl: string
            previewUrl: string
          }>
          error?: string
          failure?: import('../shared/networkSources').SourceFailure
        }>
        clearArtistArtworkCache(): Promise<SourceApiResult<{ files: number }>>
        onArtistArtworkCacheCleared(callback: () => void): () => void
        resolveArtistArtwork(
          name: string,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<SourceApiResult<{ path: string | null }>>
        downloadCover(
          imageUrl: string,
          options?: import('../shared/networkSources').SourceRequestOptions
        ): Promise<{
          success: boolean
          data?: { dataUrl: string }
          error?: string
          failure?: import('../shared/networkSources').SourceFailure
        }>
      }
      shortcuts: {
        registerGlobal(shortcuts: Record<string, string>): Promise<{
          success: boolean
          data?: { failed: string[] }
          error?: string
        }>
        unregisterGlobal(): Promise<{ success: boolean }>
        onAction(callback: (action: string) => void): () => void
      }
      system: {
        hasPendingAudioFiles(): Promise<boolean>
        openDefaultApps(): Promise<{ success: boolean; error?: string }>
        audioFilesReady(ready: boolean): void
        onOpenAudioFiles(
          callback: (songs: import('../renderer/src/types/library').LibrarySong[]) => void
        ): () => void
        onOpenFilesError(callback: () => void): () => void
        setLocale(locale: 'zh' | 'en'): void
        getSystemMediaControls(): Promise<{
          success: boolean
          data?: import('../shared/systemMediaControls').SystemMediaControlsState
          error?: string
        }>
        setSystemMediaControls(enabled: boolean): Promise<{
          success: boolean
          data?: import('../shared/systemMediaControls').SystemMediaControlsState
          error?: string
        }>
        onSystemMediaAction(
          callback: (
            action: import('../shared/systemMediaControls').SystemMediaAction
          ) => boolean | Promise<boolean>
        ): () => void
        getTaskbarControls(): Promise<{
          success: boolean
          data?: { available: boolean; enabled: boolean }
        }>
        setTaskbarControls(enabled: boolean): Promise<{
          success: boolean
          error?: string
          data?: { available: boolean; enabled: boolean }
        }>
        setCloseToTray(enabled: boolean): Promise<{ success: boolean }>
        setAutoStart(enabled: boolean): Promise<{ success: boolean }>
        getMicaState(): Promise<{
          success: boolean
          data?: { available: boolean; enabled: boolean }
        }>
        getWindowMaterialState(): Promise<{
          success: boolean
          data?: import('../shared/windowMaterial').WindowMaterialState
        }>
        setWindowMaterial(material: import('../shared/windowMaterial').WindowMaterial): Promise<{
          success: boolean
          error?: string
          data?: import('../shared/windowMaterial').WindowMaterialState
        }>
        setMicaEnabled(enabled: boolean): Promise<{
          success: boolean
          data?: { available: boolean; enabled: boolean }
        }>
        updateTray(data: {
          canPrevious?: boolean
          canNext?: boolean
          filePath?: string
          playbackState?: import('../shared/systemMediaControls').SystemMediaPlaybackState
          cover?: string
          title: string
          artist: string
          isPlaying: boolean
          hasTrack?: boolean
          album?: string
        }): void
        onTrayAction(callback: (action: 'previous' | 'toggle' | 'next') => void): () => void
      }
      miniPlayer: {
        enter(): Promise<{ success: boolean }>
        restore(): Promise<{ success: boolean }>
        ready(): void
        update(data: unknown): void
        action(action: 'previous' | 'toggle' | 'next'): void
        onUpdate(callback: (data: unknown) => void): () => void
        onAction(callback: (action: 'previous' | 'toggle' | 'next') => void): () => void
        onRequestState(callback: () => void): () => void
      }
      desktopLyrics: {
        open(): Promise<{ success: boolean }>
        close(): Promise<{ success: boolean }>
        ready(): void
        update(data: unknown): void
        action(action: 'previous' | 'toggle' | 'next'): void
        setLocked(locked: boolean): void
        syncFontSize(fontSize: number): void
        resizeForFont(fontSize: number, preserveSavedBounds?: boolean): void
        onUpdate(callback: (data: unknown) => void): () => void
        onAction(callback: (action: 'previous' | 'toggle' | 'next') => void): () => void
        onRequestState(callback: () => void): () => void
        onClosed(callback: () => void): () => void
        onFontSizeChanged(callback: (fontSize: number) => void): () => void
        onBounds(
          callback: (bounds: { width: number; height: number; syncFontSize?: boolean }) => void
        ): () => void
      }
      remoteSource: {
        test(
          config: RemoteConnection
        ): Promise<{ success: boolean; data?: { version: string }; error?: string }>
        chooseCacheDirectory(): Promise<{ success: boolean; data?: string }>
        defaultCacheDirectory(): Promise<{ success: boolean; data?: string }>
        cacheSize(directory: string): Promise<{ success: boolean; data?: number }>
        sync(
          sourceId: number
        ): Promise<{ success: boolean; data?: { imported: number; total: number }; error?: string }>
        cacheSong(songId: number): Promise<{ success: boolean; data?: string; error?: string }>
      }
      appUpdate: {
        status(): Promise<{ success: boolean; data?: unknown }>
        check(): Promise<{ success: boolean; data?: unknown; error?: string }>
        download(): Promise<{ success: boolean; data?: unknown; error?: string }>
        install(): Promise<{ success: boolean; error?: string }>
        onStatus(callback: (status: unknown) => void): () => void
      }
      window: {
        startupReady: () => Promise<boolean>
        ready(): void
        command(command: 'minimize' | 'toggle-maximize' | 'close'): Promise<{ maximized: boolean }>
        setTrafficLightVisible(visible: boolean): void
        onState(callback: (state: { maximized: boolean }) => void): () => void
      }
    }
  }
}
