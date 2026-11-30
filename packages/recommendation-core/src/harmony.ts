import { ANALYSIS_SAMPLE_RATE, type AudioKey, type DspAudioFeatures } from './audioTypes'
import { createSpectrum, HARMONY_FRAME_SIZE } from './spectrum'

// Krumhansl–Kessler profiles, also used by the native Auto Mix analyzer.
const KEY_PROFILES = [
  {
    mode: 'major',
    notes: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
  },
  { mode: 'minor', notes: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] }
] as const
const KEY_TEMPLATES = KEY_PROFILES.map(({ mode, notes }) => {
  const average = notes.reduce((sum, value) => sum + value, 0) / 12
  const centered = notes.map((value) => value - average)
  const norm = Math.hypot(...centered)
  return { mode, normalized: centered.map((value) => value / norm) }
})
const BIN_HZ = ANALYSIS_SAMPLE_RATE / HARMONY_FRAME_SIZE
const FIRST_BIN = Math.floor(65 / BIN_HZ)
const LAST_BIN = Math.ceil(2_000 / BIN_HZ)

function detectKey(chroma: number[]): AudioKey | null {
  const peak = Math.max(...chroma)
  if (chroma.filter((value) => value > peak * 0.18).length < 3) return null
  const centered = chroma.map((value) => value - 1 / 12)
  const norm = Math.hypot(...centered)
  if (norm < 0.05) return null
  let best = -1
  let next = -1
  let tonic = 0
  let mode: AudioKey['mode'] = 'major'
  for (const template of KEY_TEMPLATES) {
    for (let root = 0; root < 12; root++) {
      const correlation =
        template.normalized.reduce(
          (sum, value, note) => sum + centered[(root + note) % 12] * value,
          0
        ) / norm
      if (correlation > best) {
        next = best
        best = correlation
        tonic = root
        mode = template.mode
      } else next = Math.max(next, correlation)
    }
  }
  const confidence = Math.min(1, (best - 0.45) / 0.35, (best - next) / 0.1)
  return confidence >= 0.6 ? { tonic, mode, confidence } : null
}

export function analyzeHarmony(
  segments: readonly Float32Array[],
  signal?: AbortSignal
): NonNullable<DspAudioFeatures['harmony']> {
  const spectrum = createSpectrum(HARMONY_FRAME_SIZE)
  const chroma = new Array<number>(12).fill(0)
  for (const pcm of segments) {
    for (let offset = 0; offset + HARMONY_FRAME_SIZE <= pcm.length; offset += HARMONY_FRAME_SIZE) {
      signal?.throwIfAborted()
      const power = spectrum(pcm, offset)
      let total = 0
      let peak = 0
      for (let bin = 1; bin < power.length; bin++) {
        const value = power[bin]
        total += value
        if (bin >= FIRST_BIN && bin <= LAST_BIN) peak = Math.max(peak, value)
      }
      // Suppress silence and broadband transients before assigning pitch classes.
      if (total < HARMONY_FRAME_SIZE ** 2 * 1e-8 || peak < 0.04 * total) continue
      for (let bin = FIRST_BIN; bin <= LAST_BIN; bin++) {
        const center = power[bin]
        const left = power[bin - 1]
        const right = power[bin + 1]
        if (center < peak * 0.025 || center <= left || center < right) continue
        const shift = (0.5 * (left - right)) / (left + right - 2 * center)
        const midi = 69 + 12 * Math.log2(((bin + shift) * BIN_HZ) / 440)
        const note = Math.round(midi)
        if (Math.abs(midi - note) < 0.45) chroma[note % 12] += Math.sqrt(center / total)
      }
    }
  }
  const total = chroma.reduce((sum, value) => sum + value, 0)
  if (!total) return { chroma: null, key: null }
  const normalized = chroma.map((value) => value / total)
  return { chroma: normalized, key: detectKey(normalized) }
}
