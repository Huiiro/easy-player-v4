import { execFile } from 'node:child_process'
import {
  ANALYSIS_SAMPLE_RATE,
  MAX_SEGMENTS,
  MAX_SEGMENT_SECONDS,
  TEMPO_RESCAN_SEGMENTS,
  TEMPO_RESCAN_SEGMENT_SECONDS,
  type AudioAnalysisInput
} from '../../../packages/recommendation-core/src'

function sampleWindows(duration: number | null): Array<{ offset: number; length: number }> {
  if (duration === null || !Number.isFinite(duration) || duration <= 0) {
    return [{ offset: 0, length: MAX_SEGMENT_SECONDS }]
  }
  const length = Math.min(MAX_SEGMENT_SECONDS, duration / MAX_SEGMENTS)
  if (duration <= MAX_SEGMENT_SECONDS) return [{ offset: 0, length: duration }]
  return [0, (duration - length) / 2, duration - length].map((offset) => ({ offset, length }))
}

function tempoWindows(duration: number | null): Array<{ offset: number; length: number }> {
  const lengthLimit = TEMPO_RESCAN_SEGMENT_SECONDS
  if (duration === null || !Number.isFinite(duration) || duration <= 0) {
    return Array.from({ length: TEMPO_RESCAN_SEGMENTS }, (_, index) => ({
      offset: index * lengthLimit,
      length: lengthLimit
    }))
  }
  if (duration <= lengthLimit) return [{ offset: 0, length: duration }]
  const count = Math.min(TEMPO_RESCAN_SEGMENTS, Math.ceil(duration / lengthLimit))
  const length = Math.min(lengthLimit, duration / count)
  return Array.from({ length: count }, (_, index) => ({
    offset: (index * (duration - length)) / (count - 1),
    length
  }))
}

export async function decodeAnalysisAudio(
  ffmpeg: string,
  file: string,
  duration: number | null,
  signal: AbortSignal,
  mode: 'features' | 'tempo' = 'features'
): Promise<AudioAnalysisInput> {
  const segments: Float32Array[] = []
  const rescan = mode === 'tempo'
  const lengthLimit = rescan ? TEMPO_RESCAN_SEGMENT_SECONDS : MAX_SEGMENT_SECONDS
  for (const { offset, length } of rescan ? tempoWindows(duration) : sampleWindows(duration)) {
    signal.throwIfAborted()
    const bytes = await new Promise<Buffer>((resolve, reject) => {
      execFile(
        ffmpeg,
        [
          '-nostdin',
          '-hide_banner',
          '-v',
          'error',
          '-protocol_whitelist',
          'file,pipe',
          '-threads',
          '1',
          '-filter_threads',
          '1',
          '-ss',
          offset.toFixed(3),
          '-i',
          file,
          '-map',
          '0:a:0',
          '-vn',
          '-sn',
          '-dn',
          '-t',
          length.toFixed(3),
          '-ar',
          String(ANALYSIS_SAMPLE_RATE),
          '-ac',
          '1',
          '-c:a',
          'pcm_f32le',
          '-f',
          'f32le',
          'pipe:1'
        ],
        {
          encoding: 'buffer',
          windowsHide: true,
          timeout: 15_000,
          maxBuffer: 2 * 1024 * 1024,
          signal
        },
        (error, stdout) => {
          if (error) reject(error)
          else resolve(stdout)
        }
      )
    })
    const samples = Math.min(
      Math.floor(bytes.length / Float32Array.BYTES_PER_ELEMENT),
      lengthLimit * ANALYSIS_SAMPLE_RATE
    )
    if (samples === 0) {
      if (rescan) break
      continue
    }
    const pcm = new Float32Array(samples)
    new Uint8Array(pcm.buffer).set(bytes.subarray(0, pcm.byteLength))
    segments.push(pcm)
  }
  return { sampleRate: ANALYSIS_SAMPLE_RATE, segments }
}
