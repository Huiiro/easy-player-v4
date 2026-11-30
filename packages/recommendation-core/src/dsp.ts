import {
  ANALYSIS_SAMPLE_RATE,
  MAX_SEGMENTS,
  MAX_SEGMENT_SECONDS,
  type AudioAnalysisInput,
  type DspAudioFeatures
} from './audioTypes'
import { analyzeHarmony } from './harmony'
import { analyzeLoudness } from './loudness'
import { createOnsetFlux, createRhythmEnvelope, SILENT_POWER } from './rhythmEnvelope'
import {
  createSpectrum,
  FRAME_SIZE,
  HARMONY_FRAME_SIZE,
  HOP_SIZE,
  RHYTHM_FRAME_SIZE,
  RHYTHM_HOP_SIZE
} from './spectrum'
import { analyzeOnsets, combineTempo, estimateTempo } from './tempo'
import { createTimbreAnalysis } from './timbre'

const BAND_LIMITS = [120, 500, 2_000, 4_000]
const BIN_HZ = ANALYSIS_SAMPLE_RATE / FRAME_SIZE
const BAND_BY_BIN = Uint8Array.from({ length: FRAME_SIZE / 2 + 1 }, (_, bin) => {
  const frequency = bin * BIN_HZ
  const band = BAND_LIMITS.findIndex((limit) => frequency < limit)
  return band === -1 ? BAND_LIMITS.length : band
})
const HOP_SECONDS = HOP_SIZE / ANALYSIS_SAMPLE_RATE

function quantile(sorted: readonly number[], ratio: number): number {
  return sorted[Math.round((sorted.length - 1) * ratio)]
}

export function analyzeDsp(
  input: AudioAnalysisInput,
  signal?: AbortSignal
): DspAudioFeatures | null {
  if (input.sampleRate !== ANALYSIS_SAMPLE_RATE) throw new Error('Unsupported analysis sample rate')
  if (
    input.segments.length > MAX_SEGMENTS ||
    input.segments.some((pcm) => pcm.length > MAX_SEGMENT_SECONDS * input.sampleRate)
  ) {
    throw new Error('Audio analysis exceeds the sample budget')
  }

  const rmsLevels: number[] = []
  const bandPower: DspAudioFeatures['bandEnergy'] = [0, 0, 0, 0, 0]
  const spectrum = createSpectrum()
  const timbre = createTimbreAnalysis()
  const rhythmEnvelope = createRhythmEnvelope(SILENT_POWER)
  const tempos: ReturnType<typeof estimateTempo>[] = []
  let sampled = 0
  let frames = 0
  let onsets = 0
  let onsetStrength = 0
  let frequencyPower = 0
  let totalPower = 0

  for (const pcm of input.segments) {
    signal?.throwIfAborted()
    sampled += pcm.length
    const coarse = createOnsetFlux(FRAME_SIZE, HOP_SIZE)
    let activeFrames = 0
    for (let offset = 0; offset + FRAME_SIZE <= pcm.length; offset += HOP_SIZE) {
      if (frames % 128 === 0) signal?.throwIfAborted()
      frames++
      let sum = 0
      for (let index = offset; index < offset + FRAME_SIZE; index++) {
        const sample = pcm[index]
        if (Number.isFinite(sample)) sum += sample * sample
      }
      const meanSquare = sum / FRAME_SIZE
      if (meanSquare < SILENT_POWER) {
        coarse.add(null)
        continue
      }
      activeFrames++
      rmsLevels.push(10 * Math.log10(meanSquare))
      const power = spectrum(pcm, offset)
      coarse.add(power)
      let framePower = 0
      let firstMoment = 0
      let secondMoment = 0
      for (let bin = 1; bin < power.length; bin++) {
        const value = power[bin]
        bandPower[BAND_BY_BIN[bin]] += value
        framePower += value
        firstMoment += bin * value
        secondMoment += bin * bin * value
      }
      timbre.add(power, framePower, firstMoment, secondMoment)
      totalPower += framePower
      frequencyPower += firstMoment
    }
    if (!activeFrames) {
      if (pcm.length >= input.sampleRate * 6) tempos.push(null)
      continue
    }
    const fine = rhythmEnvelope(pcm, signal)
    const onset = analyzeOnsets(fine.flux, fine.hopSeconds)
    onsets += onset.count
    onsetStrength += onset.count * onset.strength
    if (pcm.length >= input.sampleRate * 6) tempos.push(estimateTempo(fine, coarse))
  }

  const activeSeconds = rmsLevels.length * HOP_SECONDS
  if (activeSeconds < 0.25 || totalPower <= 0) return null
  rmsLevels.sort((a, b) => a - b)
  const rmsDbfs = quantile(rmsLevels, 0.5)
  const onsetDensity = onsets / activeSeconds
  const level = Math.max(0, Math.min(1, (rmsDbfs + 50) / 38))
  const activity = Math.min(1, onsetDensity / 5)
  const detected = combineTempo(tempos)
  return {
    sampleSeconds: sampled / input.sampleRate,
    activeRatio: rmsLevels.length / frames,
    tempo: detected?.tempo ?? null,
    energy: 0.75 * level + 0.25 * activity,
    rmsDbfs,
    dynamicRangeDb: quantile(rmsLevels, 0.9) - quantile(rmsLevels, 0.1),
    onsetDensity,
    spectralCentroidHz: (frequencyPower / totalPower) * BIN_HZ,
    bandEnergy: bandPower.map((power) => power / totalPower) as DspAudioFeatures['bandEnergy'],
    rhythm: {
      beatStrength: detected?.beatStrength ?? null,
      onsetStrength: onsets ? onsetStrength / onsets : 0
    },
    timbre: timbre.finish(),
    harmony: analyzeHarmony(input.segments, signal),
    loudness: analyzeLoudness(input.segments, signal),
    spectrum: {
      frameSize: FRAME_SIZE,
      hopSize: HOP_SIZE,
      chromaFrameSize: HARMONY_FRAME_SIZE,
      rhythmFrameSize: RHYTHM_FRAME_SIZE,
      rhythmHopSize: RHYTHM_HOP_SIZE
    }
  }
}
