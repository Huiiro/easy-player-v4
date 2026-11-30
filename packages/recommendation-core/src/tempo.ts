import {
  ANALYSIS_SAMPLE_RATE,
  TEMPO_RESCAN_SEGMENTS,
  TEMPO_RESCAN_SEGMENT_SECONDS,
  type AudioAnalysisInput,
  type AudioTempo,
  type TempoRescanAnalysis
} from './audioTypes'
import { createRhythmEnvelope, SILENT_POWER, type OnsetEnvelope } from './rhythmEnvelope'
import { FRAME_SIZE, HOP_SIZE } from './spectrum'
import {
  isRecommendationBpm,
  MIN_RECOMMENDATION_BPM,
  MAX_RECOMMENDATION_BPM
} from './tempoMatching'

interface Onset {
  time: number
  strength: number
}

export function analyzeOnsets(
  flux: readonly number[],
  hopSeconds: number
): { count: number; strength: number } {
  let maximum = 0
  let sum = 0
  let squares = 0
  for (const value of flux) {
    maximum = Math.max(maximum, value)
    sum += value
    squares += value * value
  }
  if (!flux.length || maximum < 0.005) return { count: 0, strength: 0 }
  const mean = sum / flux.length
  const deviation = Math.sqrt(Math.max(0, squares / flux.length - mean * mean))
  const threshold = Math.max(maximum * 0.09, mean + 0.75 * deviation)
  let count = 0
  let strength = 0
  let previous: Onset | undefined
  for (let index = 1; index < flux.length - 1; index++) {
    const value = flux[index]
    if (value < threshold || value <= flux[index - 1] || value < flux[index + 1]) continue
    const time = index * hopSeconds
    if (!previous || time - previous.time >= 0.12) {
      previous = { time, strength: value }
      count++
      strength += value
    } else if (value > previous.strength) {
      strength += value - previous.strength
      previous = { time, strength: value }
    }
  }
  const baseline = Math.sqrt(squares / flux.length)
  return { count, strength: count ? strength / (strength + 4 * baseline * count) : 0 }
}

interface TempoLevel {
  bpm: number
  beatStrength: number
  coarseSupport: number
  score: number
}

type SegmentTempo = readonly TempoLevel[]

interface TempoPeak {
  frame: number
  strength: number
}

function normalizeEnvelope(flux: readonly number[]): Float64Array | null {
  const count = flux.length
  if (!count) return null
  const smooth = Float64Array.from(
    flux,
    (value, index) => (value * 2 + (flux[index - 1] ?? value) + (flux[index + 1] ?? value)) / 4
  )
  const power = smooth.reduce((sum, value) => sum + value * value, 0) / count
  const mean = smooth.reduce((sum, value) => sum + value, 0) / count
  const deviation = Math.sqrt(Math.max(0, power - mean * mean))
  if (deviation < 0.0004) return null
  const ceiling = mean + deviation * 3
  const clipped = smooth.map((value) => Math.min(ceiling, value))
  const baseline = clipped.reduce((sum, value) => sum + value, 0) / count
  return clipped.map((value) => (value - baseline) / deviation)
}

function correlation(
  envelope: Float64Array,
  lag: number,
  start = 0,
  end = envelope.length
): number {
  let product = 0
  let leftPower = 0
  let rightPower = 0
  for (let index = start; index + lag < end; index++) {
    const left = envelope[index]
    const right = envelope[index + lag]
    leftPower += left * left
    rightPower += right * right
    product += left * right
  }
  const normalization = Math.sqrt(leftPower * rightPower)
  return normalization ? product / normalization : 0
}

function onsetCorrelation(
  broadband: Float64Array | null,
  bass: Float64Array | null,
  lag: number,
  start?: number,
  end?: number
): number {
  if (broadband && bass)
    return (
      0.65 * correlation(broadband, lag, start, end) + 0.35 * correlation(bass, lag, start, end)
    )
  const envelope = broadband ?? bass
  return envelope ? correlation(envelope, lag, start, end) : 0
}

const nearTempo = (a: number, b: number): boolean => Math.abs(Math.log2(a / b)) <= Math.log2(1.045)
const octaveApart = (a: number, b: number): boolean => nearTempo(Math.max(a, b), 2 * Math.min(a, b))
const clamp = (value: number): number => Math.max(0, Math.min(1, value))

function tempoFamily(bpm: number, [min, max]: readonly [number, number]): number[] {
  return [bpm / 2, bpm, bpm * 2].filter((level) => level >= min && level <= max)
}

function onsetPeaks(
  broadband: Float64Array | null,
  bass: Float64Array | null,
  size: number,
  hopSeconds: number
): TempoPeak[] {
  const accent = Float64Array.from({ length: size }, (_, index) => {
    const full = Math.max(0, broadband?.[index] ?? 0)
    const low = Math.max(0, bass?.[index] ?? 0)
    return broadband && bass ? 0.65 * full + 0.35 * low : full + low
  })
  const threshold = Math.max(0.55, 0.3 * Math.max(...accent))
  const peaks: TempoPeak[] = []
  for (let index = 1; index < accent.length - 1; index++) {
    const value = accent[index]
    const left = accent[index - 1]
    const right = accent[index + 1]
    if (value < threshold || value <= left || value < right) continue
    const shift = (left - right) / (2 * (left + right - 2 * value))
    const frame = index + shift
    const strength = value ** 1.5
    const last = peaks[peaks.length - 1]
    if (last && (frame - last.frame) * hopSeconds < 0.05) {
      if (strength > last.strength) peaks[peaks.length - 1] = { frame, strength }
    } else peaks.push({ frame, strength })
  }
  return peaks
}

function gridScore(peaks: readonly TempoPeak[], period: number): number {
  if (peaks.length < 3) return 0
  const start = peaks[0].frame
  const end = peaks[peaks.length - 1].frame
  const totalStrength = peaks.reduce((sum, peak) => sum + peak.strength, 0)
  const tolerance = Math.max(1.5, 0.13 * period)
  const slots = new Float64Array(Math.ceil((end - start) / period) + 3)
  let best = 0
  for (let step = 0; step < 16; step++) {
    slots.fill(0)
    const phase = (step * period) / 16
    const first = Math.ceil((start - phase - tolerance) / period)
    const last = Math.floor((end - phase + tolerance) / period)
    const count = last - first + 1
    if (count < 2) continue
    let captured = 0
    for (const { frame, strength } of peaks) {
      const position = (frame - phase) / period
      const beat = Math.round(position)
      const error = Math.abs(position - beat) * period
      if (error > tolerance || beat < first || beat > last) continue
      const match = strength * (1 - 0.4 * (error / tolerance) ** 2)
      captured += match
      slots[beat - first] = Math.max(slots[beat - first], match)
    }
    let even = 0
    let odd = 0
    let squares = 0
    for (let index = 0; index < count; index++) {
      const value = slots[index]
      if (index % 2) odd += value
      else even += value
      squares += value * value
    }
    if (squares === 0) continue
    const total = even + odd
    const balance = (total * total) / (count * squares)
    const alternation =
      Math.abs(even / Math.ceil(count / 2) - odd / Math.floor(count / 2)) /
      (even / Math.ceil(count / 2) + odd / Math.floor(count / 2))
    // A slow grid misses genuine intervening beats. A fast grid leaves weak or empty slots.
    best = Math.max(best, 0.56 * (captured / totalStrength) + 0.44 * balance - 0.16 * alternation)
  }
  return best
}

function splitPeaks(peaks: readonly TempoPeak[], frames: number, count: number): TempoPeak[][] {
  return Array.from({ length: count }, (_, index) => {
    const start = (index * frames) / count
    const end = ((index + 1) * frames) / count
    return peaks.filter((peak) => peak.frame >= start && peak.frame < end)
  }).filter((block) => block.length >= 3)
}

function refineTempoLevel(
  best: TempoLevel,
  candidates: readonly TempoLevel[],
  { beatBands, flux, hopSeconds }: OnsetEnvelope,
  curve: Float64Array,
  coarseSupportForPeriod: (period: number) => number,
  blockCount: number,
  targets: readonly number[],
  preserveBpm: boolean
): SegmentTempo | null {
  if (!beatBands) return null
  const low = normalizeEnvelope(beatBands.low)
  const mid = normalizeEnvelope(beatBands.mid)
  if (!low && !mid) return null
  // Independent gains let a quieter backbeat fill the same grid as the kick.
  const attack = Float64Array.from(
    flux,
    (_, index) => Math.max(0, low?.[index] ?? 0) + Math.max(0, mid?.[index] ?? 0)
  )
  const peaks = onsetPeaks(attack, null, attack.length, hopSeconds)
  const blocks = splitPeaks(peaks, flux.length, blockCount)
  if (blocks.length <= blockCount / 2) return null

  // A strong alternating pattern can erase the autocorrelation peak at the faster tempo.
  const levels = targets.flatMap((bpm) => {
    const measured = candidates.find((candidate) => nearTempo(candidate.bpm, bpm))
    const period = 60 / ((measured?.bpm ?? bpm) * hopSeconds)
    const grid = blocks.reduce((sum, block) => sum + gridScore(block, period), 0) / blocks.length
    if (!measured && grid < 0.76) return []
    const lag = Math.round(period)
    return [
      {
        bpm: preserveBpm ? bpm : (measured?.bpm ?? bpm),
        coarseSupport: measured?.coarseSupport ?? coarseSupportForPeriod(period),
        beatStrength:
          measured?.beatStrength ?? Math.max(0, curve[lag - 1], curve[lag], curve[lag + 1]),
        baseline: measured?.score ?? best.score * 0.78,
        grid
      }
    ]
  })
  if (Math.max(...levels.map((level) => level.grid)) < 0.55) return null
  const coverage = 0.8 + (0.2 * blocks.length) / blockCount
  return levels
    .map(({ grid, baseline, ...level }) => ({
      ...level,
      score: 0.3 * baseline + 0.7 * grid * coverage
    }))
    .sort((a, b) => b.score - a.score)
}

export function estimateTempo(
  fine: OnsetEnvelope,
  coarse: OnsetEnvelope,
  range: readonly [number, number] = [55, 205],
  targets?: readonly number[]
): SegmentTempo | null {
  const { flux, bassFlux, hopSeconds } = fine
  const [minBpm, maxBpm] = range
  if (flux.length * hopSeconds < 5.9) return null
  const broadband = normalizeEnvelope(flux)
  const bass = normalizeEnvelope(bassFlux)
  if (!broadband && !bass) return null

  const minLag = Math.floor(60 / (maxBpm * hopSeconds))
  const maxLag = Math.ceil(60 / (minBpm * hopSeconds))
  const combined = (lag: number, start?: number, end?: number): number =>
    onsetCorrelation(broadband, bass, lag, start, end)
  const coarseBroadband = normalizeEnvelope(coarse.flux)
  const coarseBass = normalizeEnvelope(coarse.bassFlux)
  const coarseCurve = new Float64Array(Math.ceil(120 / (minBpm * coarse.hopSeconds)) + 3)
  for (let lag = 1; lag < coarseCurve.length; lag++)
    coarseCurve[lag] = onsetCorrelation(coarseBroadband, coarseBass, lag)
  const coarsePeak = (lag: number): number =>
    Math.max(0, coarseCurve[lag - 1], coarseCurve[lag], coarseCurve[lag + 1])
  const coarseSupportForPeriod = (period: number): number => {
    const lag = Math.round((period * hopSeconds) / coarse.hopSeconds)
    return 0.72 * coarsePeak(lag) + 0.28 * coarsePeak(lag * 2)
  }
  const curve = new Float64Array(maxLag * 3 + 3)
  for (let lag = minLag - 1; lag < curve.length; lag++) curve[lag] = combined(lag)

  const midpoint = Math.floor(flux.length / 2)
  const peaks = onsetPeaks(broadband, bass, flux.length, hopSeconds)
  const blockCount = Math.max(1, Math.floor((flux.length * hopSeconds) / 4.8))
  const blocks = splitPeaks(peaks, flux.length, blockCount)
  const blockCoverage = 0.8 + (0.2 * blocks.length) / blockCount
  const candidates: TempoLevel[] = []
  for (let lag = minLag; lag <= maxLag; lag++) {
    const left = curve[lag - 1]
    const primary = curve[lag]
    const right = curve[lag + 1]
    if (primary < 0.15 || primary <= left || primary < right) continue
    const refinedLag = lag + (left - right) / (2 * (left + right - 2 * primary))
    const bpm = 60 / (refinedLag * hopSeconds)
    if (
      bpm < minBpm ||
      bpm > maxBpm ||
      (targets && !targets.some((target) => nearTempo(bpm, target)))
    )
      continue
    const repeatLag = Math.round(refinedLag * 2)
    const repeated = Math.max(curve[repeatLag - 1], curve[repeatLag], curve[repeatLag + 1])
    if (repeated < 0.1) continue
    const thirdLag = Math.round(refinedLag * 3)
    const third = Math.max(curve[thirdLag], 0)
    const local = Math.min(combined(lag, 0, midpoint), combined(lag, midpoint, flux.length))
    if (local < 0.07) continue
    const periodicity = 0.5 * primary + 0.2 * repeated + 0.1 * third + 0.2 * local
    const grid = blocks.length
      ? (blocks.reduce((sum, block) => sum + gridScore(block, refinedLag), 0) / blocks.length) *
        blockCoverage
      : 0
    // An unrelated rhythm can correlate at every third beat without filling the proposed grid.
    if (targets && grid < 0.66) continue
    const coarseSupport = coarseSupportForPeriod(refinedLag)
    const score = 0.4 * periodicity + 0.48 * grid + 0.12 * coarseSupport
    candidates.push({ bpm, beatStrength: primary, coarseSupport, score })
  }

  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  if (!best || best.score < 0.29) return null
  const refined = refineTempoLevel(
    best,
    candidates,
    fine,
    curve,
    coarseSupportForPeriod,
    blockCount,
    targets ?? tempoFamily(best.bpm, range),
    targets !== undefined
  )
  if (refined) return refined
  if (targets)
    return targets
      .flatMap((bpm) => {
        const candidate = candidates.find((level) => nearTempo(level.bpm, bpm))
        return candidate && candidate.score >= Math.max(0.27, best.score - 0.32)
          ? [{ ...candidate, bpm }]
          : []
      })
      .sort((a, b) => b.score - a.score)
  return [
    best,
    ...candidates.filter(
      (level) =>
        octaveApart(level.bpm, best.bpm) && level.score >= Math.max(0.27, best.score - 0.32)
    )
  ]
}

export function combineTempo(
  tempos: readonly (SegmentTempo | null)[],
  referenceBpm: number | null = null
): { tempo: AudioTempo; beatStrength: number } | null {
  const known = tempos.filter((tempo): tempo is SegmentTempo => tempo !== null)
  const levels = known
    .flat()
    .map((anchor) => {
      const votes = known.flatMap((segment) => {
        const level = segment.find((candidate) => nearTempo(candidate.bpm, anchor.bpm))
        return level ? [level] : []
      })
      const weight = votes.reduce((sum, vote) => sum + vote.score, 0)
      const bpm =
        referenceBpm === null
          ? votes.reduce((sum, vote) => sum + vote.bpm * vote.score, 0) / weight
          : anchor.bpm
      return { votes, weight, bpm }
    })
    .sort((a, b) => b.weight - a.weight)

  const strongest = levels[0]
  if (!strongest || strongest.votes.length <= known.length / 2) return null
  const current = levels.find((level) => level.bpm === referenceBpm)
  // Keep the current rate when its evidence is nearly as strong as the winning octave.
  const best =
    current &&
    current.votes.length > known.length / 2 &&
    strongest.weight - current.weight < 0.025 * strongest.votes.length
      ? current
      : strongest
  if (referenceBpm !== null && best.bpm !== referenceBpm && best.votes.length <= tempos.length / 2)
    return null
  if (tempos.length > 1 && best.votes.length === 1 && best.weight < 0.68) return null
  const alternate = levels.find((level) => octaveApart(level.bpm, best.bpm))
  const coverage = best.votes.length / tempos.length
  const agreement =
    known.filter((segment) => nearTempo(segment[0].bpm, best.bpm)).length / known.length
  const quality = best.weight / best.votes.length
  const margin = (best.weight - (alternate?.weight ?? 0)) / best.votes.length
  const octaveConfidence =
    clamp(margin / (0.08 + 0.08 * quality)) * (0.65 + 0.35 * coverage) * (0.6 + 0.4 * agreement)
  const crossWindowSupport =
    best.votes.reduce((sum, vote) => sum + vote.coarseSupport, 0) / best.votes.length
  const fit = clamp((quality - 0.15) / 0.72)
  const coarseFit = clamp((crossWindowSupport - 0.1) / 0.65)
  const confidence =
    (0.44 * fit + 0.23 * coverage + 0.18 * agreement + 0.15 * coarseFit) *
    (0.78 + 0.22 * octaveConfidence)
  return {
    tempo: {
      bpm: best.bpm,
      confidence,
      octaveConfidence,
      ...(alternate && alternate.weight >= best.weight * 0.55
        ? { alternateBpm: alternate.bpm }
        : {})
    },
    beatStrength:
      best.votes.reduce((sum, vote) => sum + vote.beatStrength * vote.score, 0) / best.weight
  }
}

export function analyzeTempoRescan(
  input: AudioAnalysisInput,
  signal?: AbortSignal,
  reference?: number | null
): TempoRescanAnalysis {
  signal?.throwIfAborted()
  if (
    input.sampleRate !== ANALYSIS_SAMPLE_RATE ||
    input.segments.length > TEMPO_RESCAN_SEGMENTS ||
    input.segments.some((pcm) => pcm.length > TEMPO_RESCAN_SEGMENT_SECONDS * input.sampleRate)
  )
    throw new Error('Invalid tempo rescan input')

  const fine = createRhythmEnvelope(SILENT_POWER, { collectBeatBands: true })
  const coarse = createRhythmEnvelope(SILENT_POWER, { frameSize: FRAME_SIZE, hopSize: HOP_SIZE })
  const range = [MIN_RECOMMENDATION_BPM, MAX_RECOMMENDATION_BPM] as const
  const referenceBpm = isRecommendationBpm(reference) ? reference : null
  const targets = referenceBpm === null ? undefined : tempoFamily(referenceBpm, range)
  const estimates: Array<SegmentTempo | null> = []
  let samples = 0
  for (const pcm of input.segments) {
    signal?.throwIfAborted()
    samples += pcm.length
    if (pcm.length >= 6 * input.sampleRate)
      estimates.push(estimateTempo(fine(pcm, signal), coarse(pcm, signal), range, targets))
  }
  return {
    tempo: combineTempo(estimates, referenceBpm)?.tempo ?? null,
    referenceBpm,
    sampleSeconds: samples / input.sampleRate,
    segmentCount: input.segments.length
  }
}
