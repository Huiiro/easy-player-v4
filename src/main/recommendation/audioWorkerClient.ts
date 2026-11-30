import { Worker } from 'node:worker_threads'
import type {
  AudioAnalysisInput,
  AudioFeatureResult,
  TempoRescanAnalysis
} from '../../../packages/recommendation-core/src'

export type AudioWorkerRequest =
  | { kind: 'features'; input: AudioAnalysisInput }
  | { kind: 'tempo'; input: AudioAnalysisInput; referenceBpm: number | null }

interface AudioWorkerReply {
  features?: AudioFeatureResult
  tempo?: TempoRescanAnalysis
  error?: string
}

export function createAudioWorker(workerPath: string): {
  analyze: (input: AudioAnalysisInput, signal: AbortSignal) => Promise<AudioFeatureResult>
  rescanTempo: (
    input: AudioAnalysisInput,
    signal: AbortSignal,
    referenceBpm: number | null
  ) => Promise<TempoRescanAnalysis>
  release: () => Promise<void>
} {
  let worker: Worker | undefined
  let busy = false

  async function release(): Promise<void> {
    const previous = worker
    worker = undefined
    await previous?.terminate()
  }

  async function analyze<T>(
    request: AudioWorkerRequest,
    signal: AbortSignal,
    read: (message: AudioWorkerReply) => T | undefined
  ): Promise<T> {
    signal.throwIfAborted()
    if (busy) throw new Error('Audio feature worker is busy')
    if (!worker) {
      const created = new Worker(workerPath)
      const forget = (): void => {
        if (worker === created) worker = undefined
      }
      created.on('error', forget)
      created.once('exit', forget)
      worker = created
    }
    const active = worker
    busy = true

    try {
      return await new Promise<T>((resolve, reject) => {
        function finish(error?: Error, result?: T): void {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          active.off('message', onMessage)
          active.off('exit', onExit)
          active.off('error', onError)
          if (result !== undefined) resolve(result)
          else reject(error)
        }
        function abort(): void {
          finish(signal.reason ?? new Error('Audio analysis cancelled'))
        }
        function onMessage(message: AudioWorkerReply): void {
          const result = read(message)
          finish(result === undefined ? new Error(message.error) : undefined, result)
        }
        function onExit(code: number): void {
          finish(new Error(`Audio feature worker exited (${code})`))
        }
        function onError(error: Error): void {
          finish(error)
        }
        const timer = setTimeout(() => finish(new Error('Audio feature worker timed out')), 15_000)
        signal.addEventListener('abort', abort, { once: true })
        active.once('message', onMessage)
        active.once('exit', onExit)
        active.once('error', onError)
        try {
          active.postMessage(
            request,
            request.input.segments.map((segment) => segment.buffer as ArrayBuffer)
          )
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)))
        }
      })
    } catch (error) {
      await release()
      throw error
    } finally {
      busy = false
    }
  }

  return {
    analyze: (input, signal) =>
      analyze({ kind: 'features', input }, signal, (message) => message.features),
    rescanTempo: (input, signal, referenceBpm) =>
      analyze({ kind: 'tempo', input, referenceBpm }, signal, (message) => message.tempo),
    release
  }
}
