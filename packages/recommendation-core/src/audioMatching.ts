import type { AudioKey, DspAudioFeatures, DspAudioMatch } from './audioTypes'

const proximity = (delta: number, tolerance: number): number =>
  Math.exp(-0.5 * (delta / tolerance) ** 2)
const frequencyMatch = (a: number, b: number, tolerance: number): number =>
  proximity(Math.log2(Math.max(1, a) / Math.max(1, b)), tolerance)
const distributionMatch = (a: readonly number[], b: readonly number[]): number =>
  Math.min(
    1,
    a.reduce((sum, value, index) => sum + Math.sqrt(value * b[index]), 0)
  )

function mfccMatch(a: number[], b: number[], tolerance: number): number {
  const meanSquare = a.reduce((sum, value, index) => sum + (value - b[index]) ** 2, 0) / a.length
  return proximity(Math.sqrt(meanSquare), tolerance)
}

function matchTimbre(a: DspAudioFeatures, b: DspAudioFeatures): number {
  const band = distributionMatch(a.bandEnergy, b.bandEnergy)
  const centroid = frequencyMatch(a.spectralCentroidHz, b.spectralCentroidHz, 0.8)
  if (
    !a.timbre ||
    !b.timbre ||
    a.spectrum?.frameSize !== b.spectrum?.frameSize ||
    a.spectrum?.hopSize !== b.spectrum?.hopSize
  ) {
    return 0.7 * band + 0.3 * centroid
  }
  return (
    0.35 * mfccMatch(a.timbre.mfccMean, b.timbre.mfccMean, 2.5) +
    0.15 * mfccMatch(a.timbre.mfccStdDev, b.timbre.mfccStdDev, 1.5) +
    0.15 * centroid +
    0.15 * frequencyMatch(a.timbre.rolloffHz, b.timbre.rolloffHz, 0.85) +
    0.1 * frequencyMatch(a.timbre.bandwidthHz, b.timbre.bandwidthHz, 1.2) +
    0.1 * band
  )
}

function matchLoudness(a: DspAudioFeatures, b: DspAudioFeatures): number {
  const dynamics = proximity(a.dynamicRangeDb - b.dynamicRangeDb, 12)
  if (!a.loudness || !b.loudness)
    return 0.85 * proximity(a.energy - b.energy, 0.22) + 0.15 * dynamics
  const energy = proximity(a.loudness.energyDbfs - b.loudness.energyDbfs, 8)
  const al = a.loudness.integratedLufs
  const bl = b.loudness.integratedLufs
  return al === null || bl === null
    ? (0.35 * energy + 0.2 * dynamics) / 0.55
    : 0.45 * proximity(al - bl, 8) + 0.35 * energy + 0.2 * dynamics
}

function matchRhythm(a: DspAudioFeatures, b: DspAudioFeatures): number {
  const tempo =
    a.tempo && b.tempo
      ? 0.5 +
        Math.min(a.tempo.confidence, b.tempo.confidence) *
          (frequencyMatch(a.tempo.bpm, b.tempo.bpm, 0.24) - 0.5)
      : 0.5
  if (!a.rhythm || !b.rhythm) return tempo
  const onset =
    0.6 * proximity(a.onsetDensity - b.onsetDensity, 1.6) +
    0.4 * proximity(a.rhythm.onsetStrength - b.rhythm.onsetStrength, 0.22)
  const sa = a.rhythm.beatStrength
  const sb = b.rhythm.beatStrength
  const strength = sa === null || sb === null ? null : proximity(sa - sb, 0.27)
  return strength === null
    ? 0.8 * tempo + 0.2 * onset
    : 0.72 * tempo + 0.18 * onset + 0.1 * strength
}

function matchKey(a: AudioKey, b: AudioKey): number {
  if (a.tonic === b.tonic && a.mode === b.mode) return 1
  if (a.mode === b.mode) {
    const interval = (a.tonic - b.tonic + 12) % 12
    return interval === 5 || interval === 7 ? 0.8 : 0.45
  }
  const major = a.mode === 'major' ? a : b
  const minor = a.mode === 'minor' ? a : b
  return (major.tonic + 9) % 12 === minor.tonic ? 0.85 : 0.45
}

function matchHarmony(a: DspAudioFeatures, b: DspAudioFeatures): number | null {
  if (!a.harmony?.chroma || !b.harmony?.chroma) return null
  const chroma = distributionMatch(a.harmony.chroma, b.harmony.chroma)
  const ka = a.harmony.key
  const kb = b.harmony.key
  if (!ka || !kb) return chroma
  const weight = 0.2 * Math.min(ka.confidence, kb.confidence)
  return (1 - weight) * chroma + weight * matchKey(ka, kb)
}

export function explainDspAudio(a: DspAudioFeatures, b: DspAudioFeatures): DspAudioMatch {
  const timbre = matchTimbre(a, b)
  const loudness = matchLoudness(a, b)
  const rhythm = matchRhythm(a, b)
  const harmony = matchHarmony(a, b)
  const shared = 0.35 * timbre + 0.2 * loudness + 0.35 * rhythm
  return {
    score: Math.min(1, harmony === null ? shared / 0.9 : shared + 0.1 * harmony),
    timbre,
    loudness,
    rhythm,
    harmony,
    tempoCompared: Boolean(a.tempo && b.tempo)
  }
}

export function compareDspAudio(a: DspAudioFeatures, b: DspAudioFeatures): number {
  return explainDspAudio(a, b).score
}
