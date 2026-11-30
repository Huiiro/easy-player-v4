import type { AudioTempo, DspAudioFeatures } from './audioTypes'

export const MIN_RECOMMENDATION_BPM = 35
export const MAX_RECOMMENDATION_BPM = 300
export const SLOW_TEMPO_LIMIT = 95
export const FAST_TEMPO_START = 135
export type TempoBand = 'slow' | 'medium' | 'fast'

export function isRecommendationBpm(bpm: unknown): bpm is number {
  return (
    typeof bpm === 'number' &&
    Number.isFinite(bpm) &&
    bpm >= MIN_RECOMMENDATION_BPM &&
    bpm <= MAX_RECOMMENDATION_BPM
  )
}

export function tempoBand(bpm: number | null | undefined): TempoBand | null {
  if (!isRecommendationBpm(bpm)) return null
  if (bpm < SLOW_TEMPO_LIMIT) return 'slow'
  return bpm >= FAST_TEMPO_START ? 'fast' : 'medium'
}

export function withTempoOverride(
  features: DspAudioFeatures,
  bpmOverride: number | null
): DspAudioFeatures {
  if (isRecommendationBpm(bpmOverride))
    return { ...features, tempo: { bpm: bpmOverride, confidence: 1 } }
  return features.priorTempo ? { ...features, tempo: features.priorTempo } : features
}

function tempoRatio(a: AudioTempo | null, b: AudioTempo | null): number | null {
  if (!isRecommendationBpm(a?.bpm) || !isRecommendationBpm(b?.bpm)) return null
  return Math.max(a.bpm, b.bpm) / Math.min(a.bpm, b.bpm)
}

export function hasDspTempoOctaveDisagreement(a: AudioTempo, b: AudioTempo | null): boolean {
  const ratio = tempoRatio(a, b)
  return ratio !== null && ratio >= 1.9 && ratio <= 2.1
}

export function hasReliableTempoLevel(tempo: AudioTempo): boolean {
  return tempo.confidence >= 0.8 && (tempo.octaveConfidence ?? 0) >= 0.7
}

export function hasDspTempoConflict(a: AudioTempo | null, b: AudioTempo | null): boolean {
  if (!isRecommendationBpm(a?.bpm) || !isRecommendationBpm(b?.bpm)) return false
  const slower = Math.min(a.bpm, b.bpm)
  const faster = Math.max(a.bpm, b.bpm)
  return faster / slower >= 1.5 || (slower < SLOW_TEMPO_LIMIT && faster >= FAST_TEMPO_START)
}
