import type {
  DspAudioFeatures,
  DspAudioMatch,
  TempoRescanAnalysis
} from '../../packages/recommendation-core/src/audioTypes'

import type { TempoBand } from '../../packages/recommendation-core/src/tempoMatching'

export type { TempoBand }
export {
  isRecommendationBpm,
  tempoBand,
  MIN_RECOMMENDATION_BPM,
  MAX_RECOMMENDATION_BPM
} from '../../packages/recommendation-core/src/tempoMatching'

export type AudioLabFilter = 'ready' | 'all' | 'pending' | 'tempo'
export type AudioAnalysisStatus = 'ready' | 'pending' | 'unavailable'
export type TempoRescanResult =
  | ({ status: 'analyzed' } & TempoRescanAnalysis)
  | { status: 'unavailable' | 'busy' | 'cancelled' | 'changed' | 'failed' }

export interface AudioLabTrack {
  id: number
  title: string
  artist: string | null
  album: string | null
  cover: string | null
  status: AudioAnalysisStatus
  featureVersion: number | null
  bpm: number | null
  tempoOverride: number | null
}

export interface AudioLabCatalog {
  items: AudioLabTrack[]
  total: number
  coverage: { local: number; ready: number; tempo: number; current: number }
  featureVersion: number
}

export interface AudioLabCatalogQuery {
  search?: string
  filter?: AudioLabFilter
  tempoBand?: TempoBand
  offset?: number
}

export interface AudioLabMatch {
  track: AudioLabTrack
  features: DspAudioFeatures
  match: DspAudioMatch
  score: number
}

export interface AudioLabResult {
  status: AudioAnalysisStatus
  featureVersion: number
  seed: AudioLabTrack | null
  seedFeatures: DspAudioFeatures | null
  items: AudioLabMatch[]
}
