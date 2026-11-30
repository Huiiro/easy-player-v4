export const DSP_FEATURE_VERSION = 5
export const MIN_READABLE_DSP_FEATURE_VERSION = 1
export const ANALYSIS_SAMPLE_RATE = 16_000
export const MAX_SEGMENTS = 3
export const MAX_SEGMENT_SECONDS = 20
export const TEMPO_RESCAN_SEGMENTS = 5
export const TEMPO_RESCAN_SEGMENT_SECONDS = 30

export interface AudioAnalysisInput {
  sampleRate: typeof ANALYSIS_SAMPLE_RATE
  segments: readonly Float32Array[]
}

export interface AudioTempo {
  bpm: number
  confidence: number
  alternateBpm?: number
  octaveConfidence?: number
}

export interface TempoRescanAnalysis {
  tempo: AudioTempo | null
  referenceBpm: number | null
  sampleSeconds: number
  segmentCount: number
}

export interface AudioKey {
  tonic: number
  mode: 'major' | 'minor'
  confidence: number
}

export interface DspAudioFeatures {
  sampleSeconds: number
  activeRatio: number
  tempo: AudioTempo | null
  energy: number
  rmsDbfs: number
  dynamicRangeDb: number
  onsetDensity: number
  spectralCentroidHz: number
  bandEnergy: [number, number, number, number, number]
  // V1/V2 cache records only contain the fields above.
  rhythm?: { beatStrength: number | null; onsetStrength: number }
  timbre?: {
    mfccMean: number[]
    mfccStdDev: number[]
    rolloffHz: number
    bandwidthHz: number
  }
  harmony?: { chroma: number[] | null; key: AudioKey | null }
  loudness?: { integratedLufs: number | null; energyDbfs: number }
  spectrum?: {
    frameSize: number
    hopSize: number
    chromaFrameSize: number
    rhythmFrameSize?: number
    rhythmHopSize?: number
  }
  priorTempo?: AudioTempo
}

export interface DspAudioMatch {
  score: number
  timbre: number
  loudness: number
  rhythm: number
  harmony: number | null
  tempoCompared: boolean
}

export interface ModelAudioFeatures {
  embedding: Float32Array
  valence?: { value: number; confidence: number }
}

export interface AudioModelEncoder {
  readonly version: string
  encode(input: AudioAnalysisInput, signal?: AbortSignal): Promise<ModelAudioFeatures>
}

export type AudioModelResult =
  | { status: 'disabled' }
  | { status: 'failed'; version: string }
  | { status: 'ready'; version: string; features: ModelAudioFeatures }

export interface AudioFeatureResult {
  version: typeof DSP_FEATURE_VERSION
  dsp: DspAudioFeatures | null
  model: AudioModelResult
}
