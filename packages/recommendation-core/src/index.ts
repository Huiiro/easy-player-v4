import { analyzeDsp } from './dsp'
import {
  DSP_FEATURE_VERSION,
  type AudioAnalysisInput,
  type AudioFeatureResult,
  type AudioModelEncoder
} from './audioTypes'

export * from './audioTypes'
export * from './tempoMatching'
export * from './content'
export * from './listening'
export * from './queueMatching'
export { analyzeDsp } from './dsp'
export { analyzeTempoRescan } from './tempo'
export { compareDspAudio, explainDspAudio } from './audioMatching'

export async function extractAudioFeatures(
  input: AudioAnalysisInput,
  encoder?: AudioModelEncoder,
  signal?: AbortSignal
): Promise<AudioFeatureResult> {
  signal?.throwIfAborted()
  const dsp = analyzeDsp(input, signal)
  if (!encoder || !dsp) return { version: DSP_FEATURE_VERSION, dsp, model: { status: 'disabled' } }

  try {
    const features = await encoder.encode(input, signal)
    signal?.throwIfAborted()
    if (
      !features.embedding.length ||
      !features.embedding.every(Number.isFinite) ||
      !features.embedding.some((value) => value !== 0) ||
      (features.valence &&
        (![features.valence.value, features.valence.confidence].every(Number.isFinite) ||
          features.valence.value < 0 ||
          features.valence.value > 1 ||
          features.valence.confidence < 0 ||
          features.valence.confidence > 1))
    ) {
      throw new Error('Invalid model audio features')
    }
    return {
      version: DSP_FEATURE_VERSION,
      dsp,
      model: { status: 'ready', version: encoder.version, features }
    }
  } catch {
    signal?.throwIfAborted()
    return {
      version: DSP_FEATURE_VERSION,
      dsp,
      model: { status: 'failed', version: encoder.version }
    }
  }
}
