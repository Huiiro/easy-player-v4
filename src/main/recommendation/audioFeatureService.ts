import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { isAbsolute } from 'node:path'
import { performance } from 'node:perf_hooks'
import type Database from 'better-sqlite3'
import type { TempoRescanResult } from '../../shared/recommendationAudio'
import {
  DSP_FEATURE_VERSION,
  type DspAudioFeatures
} from '../../../packages/recommendation-core/src'
import { isPlaybackOnly, onPlaybackModeChanged } from '../service/playbackMode'
import { decodeAnalysisAudio } from './audioDecode'
import { getAudioLabReferenceBpm } from './audioLab'
import { createAudioFeatureStore, type AudioLibraryRow } from './audioStore'
import { createAudioWorker } from './audioWorkerClient'

const MAX_WORKERS = 4
const MAX_REQUESTED_SONGS = 32
const BATCH_DELAY_MS = 100
const PROGRESS_INTERVAL_MS = 5000
const RETRY_DELAY_MS = 24 * 60 * 60_000
const FAILURE_LOG_LIMIT = 3

type ScanOutcome = 'ready' | 'noSignal' | 'failed' | 'cached' | 'missing' | 'changed'
type AudioWorker = ReturnType<typeof createAudioWorker>

function newScanCounts(): Record<ScanOutcome, number> {
  return { ready: 0, noSignal: 0, failed: 0, cached: 0, missing: 0, changed: 0 }
}

async function fileVersion(file: string, duration: number | null): Promise<string | null> {
  if (!isAbsolute(file)) return null
  try {
    const info = await stat(file)
    return info.isFile() ? `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${duration ?? ''}` : null
  } catch {
    return null
  }
}

export function startAudioFeatureService(
  db: Database.Database,
  options: {
    ffmpegPath: string
    workerPath: string
    parallelism?: number
    onError: (error: unknown) => void
    log?: (level: 'info' | 'warn', message: string, details: Record<string, unknown>) => void
  }
): {
  stop: () => Promise<void>
  setPlaybackActive: (active: boolean) => void
  request: (songId: number) => void
  rescanTempo: (songId: number) => Promise<TempoRescanResult>
} {
  const ffmpegAvailable = existsSync(options.ffmpegPath)
  const workerAvailable = existsSync(options.workerPath)
  if (!ffmpegAvailable || !workerAvailable) {
    options.log?.('warn', 'DSP analysis unavailable', { ffmpegAvailable, workerAvailable })
    return {
      stop: async () => {},
      setPlaybackActive: () => {},
      request: () => {},
      rescanTempo: async () => ({ status: 'unavailable' })
    }
  }

  const automatic = Math.floor(availableParallelism() / 2)
  const parallelism = Math.min(
    MAX_WORKERS,
    Math.max(1, Math.floor(Number.isFinite(options.parallelism) ? options.parallelism! : automatic))
  )
  const store = createAudioFeatureStore(db)
  const workers = Array.from({ length: parallelism }, () => createAudioWorker(options.workerPath))
  const requested = new Set<number>()
  let cursor = 0
  let playbackActive = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined
  let active: AbortController | undefined
  let tempoJob: { controller: AbortController; task: Promise<TempoRescanResult> } | undefined
  let pauseCause: 'playback' | 'playbackOnly' | undefined

  let counts = newScanCounts()
  let sweepStartedAt = performance.now()
  let lastReportAt = sweepStartedAt
  let completedSweeps = 0
  let totalAnalysisMs = 0
  let activeAnalyses = 0
  let peakAnalyses = 0
  let failureLogs = 0

  const paused = (): boolean => stopped || playbackActive || isPlaybackOnly()
  const releaseWorkers = (): Promise<void[]> =>
    Promise.all(workers.map((worker) => worker.release()))

  function report(message: string): void {
    if (!options.log) return
    const now = performance.now()
    options.log('info', message, {
      workers: parallelism,
      featureVersion: DSP_FEATURE_VERSION,
      ...store.coverage(),
      outcomes: { ...counts },
      peakConcurrentAnalysis: peakAnalyses,
      analysisMs: Math.round(totalAnalysisMs),
      elapsedMs: Math.round(now - sweepStartedAt)
    })
    lastReportAt = now
    failureLogs = 0
  }

  function finishSweep(): void {
    if (completedSweeps === 0 || counts.ready || counts.noSignal || counts.failed)
      report('DSP sweep finished')
    completedSweeps++
    counts = newScanCounts()
    sweepStartedAt = lastReportAt = performance.now()
    totalAnalysisMs = 0
    peakAnalyses = 0
    failureLogs = 0
  }

  async function scan(
    row: AudioLibraryRow,
    signal: AbortSignal,
    worker: AudioWorker
  ): Promise<ScanOutcome> {
    const version = await fileVersion(row.file, row.duration)
    signal.throwIfAborted()
    if (!version) {
      if (row.fileVersion !== null) store.remove(row.id)
      return 'missing'
    }
    if (
      row.fileVersion === version &&
      ((row.retryAfter ?? 0) > Date.now() ||
        (row.featureVersion === DSP_FEATURE_VERSION && row.retryAfter === 0))
    ) {
      return 'cached'
    }
    if (row.fileVersion !== version && row.fileVersion !== null) store.remove(row.id)

    const started = performance.now()
    activeAnalyses++
    peakAnalyses = Math.max(peakAnalyses, activeAnalyses)
    let features: DspAudioFeatures | null = null
    let stage: 'decode' | 'dsp' = 'decode'
    let failure: { name: string; code?: string | number } | undefined
    try {
      const input = await decodeAnalysisAudio(options.ffmpegPath, row.file, row.duration, signal)
      stage = 'dsp'
      features = (await worker.analyze(input, signal)).dsp
    } catch (error) {
      signal.throwIfAborted()
      const { code } = (error ?? {}) as { code?: unknown }
      failure = {
        name: error instanceof Error ? error.name : 'UnknownError',
        ...(typeof code === 'string' || typeof code === 'number' ? { code } : {})
      }
    } finally {
      activeAnalyses--
      totalAnalysisMs += performance.now() - started
    }

    if ((await fileVersion(row.file, row.duration)) !== version) return 'changed'
    signal.throwIfAborted()
    const retryAt = failure ? Date.now() + RETRY_DELAY_MS : 0
    if (!store.save(row, version, features, retryAt)) return 'changed'
    if (failure) {
      if (options.log && failureLogs < FAILURE_LOG_LIMIT) {
        options.log('warn', 'DSP track failed', {
          songId: row.id,
          stage,
          ...failure,
          durationMs: Math.round(performance.now() - started),
          retryAt
        })
        failureLogs++
      }
      return 'failed'
    }
    return features ? 'ready' : 'noSignal'
  }

  async function performTempoRescan(
    row: AudioLibraryRow,
    controller: AbortController
  ): Promise<TempoRescanResult> {
    const started = performance.now()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)])
    const worker = createAudioWorker(options.workerPath)
    try {
      const version = await fileVersion(row.file, row.duration)
      if (!version) return { status: 'unavailable' }
      const referenceBpm = getAudioLabReferenceBpm(db, row.id, version)
      const input = await decodeAnalysisAudio(
        options.ffmpegPath,
        row.file,
        row.duration,
        signal,
        'tempo'
      )
      const analysis = await worker.rescanTempo(input, signal, referenceBpm)
      const latestVersion = await fileVersion(row.file, row.duration)
      signal.throwIfAborted()
      const current = store.get(row.id)
      if (
        current?.file !== row.file ||
        current.duration !== row.duration ||
        latestVersion !== version ||
        getAudioLabReferenceBpm(db, row.id, version) !== referenceBpm
      )
        return { status: 'changed' }
      options.log?.('info', 'BPM rescan finished', {
        songId: row.id,
        sampleSeconds: analysis.sampleSeconds,
        segments: analysis.segmentCount,
        referenceBpm,
        bpm: analysis.tempo?.bpm ?? null,
        elapsedMs: Math.round(performance.now() - started)
      })
      return { status: 'analyzed', ...analysis }
    } catch (error) {
      if (controller.signal.aborted) return { status: 'cancelled' }
      options.log?.('warn', 'BPM rescan failed', {
        songId: row.id,
        error: error instanceof Error ? error.name : 'UnknownError',
        elapsedMs: Math.round(performance.now() - started)
      })
      return { status: 'failed' }
    } finally {
      await worker.release()
    }
  }

  function schedule(delay: number): void {
    if (paused() || timer || running) return
    timer = setTimeout(() => {
      timer = undefined
      if (paused()) return
      running = run()
    }, delay)
    timer.unref()
  }

  async function run(): Promise<void> {
    // Yield before the first DB read so the caller has assigned the running task.
    await Promise.resolve()
    const controller = new AbortController()
    const signal = controller.signal
    active = controller
    let delay = BATCH_DELAY_MS
    try {
      if (paused()) return
      if (pauseCause) {
        options.log?.('info', 'DSP analysis resumed', { workers: parallelism, reason: pauseCause })
        pauseCause = undefined
      }
      const batch = store.nextBatch(cursor)
      if (!batch.length && !requested.size) {
        cursor = 0
        delay = 5 * 60_000
        finishSweep()
        await releaseWorkers()
        return
      }

      const taken = new Set<number>()
      let batchIndex = 0
      let priorityCount = 0
      function takeRow(): AudioLibraryRow | undefined {
        if (priorityCount < MAX_REQUESTED_SONGS) {
          for (const id of requested) {
            if (taken.has(id)) continue
            const row = store.get(id)
            if (!row) {
              requested.delete(id)
              continue
            }
            taken.add(id)
            priorityCount++
            return row
          }
        }
        while (batchIndex < batch.length) {
          const row = batch[batchIndex++]
          if (taken.has(row.id)) continue
          taken.add(row.id)
          return row
        }
        return undefined
      }

      // Workers take the priority queue between tracks without processing an ID twice.
      const lanes = workers.map(async (worker) => {
        while (!signal.aborted) {
          const row = takeRow()
          if (!row) return
          const outcome = await scan(row, signal, worker)
          signal.throwIfAborted()
          counts[outcome]++
          requested.delete(row.id)
        }
      })
      const results = await Promise.allSettled(lanes)
      signal.throwIfAborted()
      const rejected = results.find((result) => result.status === 'rejected')
      if (rejected) throw rejected.reason
      cursor = batch.at(-1)?.id ?? cursor
      if (performance.now() - lastReportAt >= PROGRESS_INTERVAL_MS) report('DSP analysis progress')
    } catch (error) {
      if (!signal.aborted && !stopped) {
        options.onError(error)
        delay = 60_000
      }
    } finally {
      if (paused()) await releaseWorkers()
      active = undefined
      running = undefined
      schedule(requested.size ? Math.min(delay, BATCH_DELAY_MS) : delay)
    }
  }

  function updatePause(): void {
    if (isPlaybackOnly()) tempoJob?.controller.abort()
    if (paused()) {
      clearTimeout(timer)
      timer = undefined
      if (!active?.signal.aborted && activeAnalyses > 0) {
        pauseCause = isPlaybackOnly() ? 'playbackOnly' : 'playback'
        options.log?.('info', 'DSP analysis paused', {
          reason: pauseCause,
          inFlight: activeAnalyses
        })
      }
      active?.abort()
      if (!running) void releaseWorkers()
    } else {
      schedule(1000)
    }
  }

  const offPlaybackMode = onPlaybackModeChanged(updatePause)
  report('DSP analysis started')
  schedule(2000)

  return {
    setPlaybackActive(active) {
      if (playbackActive === active) return
      playbackActive = active
      updatePause()
    },
    request(songId) {
      if (stopped || requested.has(songId) || requested.size >= MAX_REQUESTED_SONGS) return
      requested.add(songId)
      clearTimeout(timer)
      timer = undefined
      schedule(BATCH_DELAY_MS)
    },
    async rescanTempo(songId) {
      if (stopped || isPlaybackOnly() || !Number.isSafeInteger(songId) || songId <= 0)
        return { status: 'unavailable' }
      if (tempoJob) return { status: 'busy' }
      const row = store.get(songId)
      if (!row) return { status: 'unavailable' }
      const controller = new AbortController()
      const task = performTempoRescan(row, controller).finally(() => {
        tempoJob = undefined
      })
      tempoJob = { controller, task }
      return task
    },
    async stop() {
      if (stopped) {
        await Promise.all([running, tempoJob?.task])
        return
      }
      stopped = true
      offPlaybackMode()
      clearTimeout(timer)
      active?.abort()
      tempoJob?.controller.abort()
      await Promise.all([running, tempoJob?.task])
      await releaseWorkers()
      report('DSP analysis stopped')
    }
  }
}
