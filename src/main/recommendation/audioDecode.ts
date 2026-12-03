import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  ANALYSIS_SAMPLE_RATE,
  MAX_SEGMENTS,
  MAX_SEGMENT_SECONDS,
  TEMPO_RESCAN_SEGMENTS,
  TEMPO_RESCAN_SEGMENT_SECONDS,
  type AudioAnalysisInput
} from '../../../packages/recommendation-core/src'

export async function audioFileVersion(
  file: string,
  duration: number | null
): Promise<string | null> {
  if (!isAbsolute(file)) return null
  try {
    const info = await stat(file)
    return info.isFile() ? `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${duration ?? ''}` : null
  } catch {
    return null
  }
}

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
  const rescan = mode === 'tempo'
  const lengthLimit = rescan ? TEMPO_RESCAN_SEGMENT_SECONDS : MAX_SEGMENT_SECONDS
  const segments: Float32Array[] = []
  for (const window of rescan ? tempoWindows(duration) : sampleWindows(duration)) {
    const pcm = await decodeAudioWindow(ffmpeg, file, window, signal)
    if (!pcm.length) {
      if (rescan) break
      continue
    }
    segments.push(pcm.subarray(0, lengthLimit * ANALYSIS_SAMPLE_RATE))
  }
  return { sampleRate: ANALYSIS_SAMPLE_RATE, segments }
}

export async function decodeAudioWindow(
  ffmpeg: string,
  file: string,
  { offset, length }: { offset: number; length: number },
  signal: AbortSignal
): Promise<Float32Array> {
  if (
    !Number.isFinite(offset) ||
    offset < 0 ||
    !Number.isFinite(length) ||
    length <= 0 ||
    length > TEMPO_RESCAN_SEGMENT_SECONDS
  )
    throw new Error('Invalid audio analysis window')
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
    Math.round(length * ANALYSIS_SAMPLE_RATE)
  )
  const pcm = new Float32Array(samples)
  new Uint8Array(pcm.buffer).set(bytes.subarray(0, pcm.byteLength))
  return pcm
}
