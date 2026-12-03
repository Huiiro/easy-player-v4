import {
  ANALYSIS_SAMPLE_RATE,
  analyzeDsp,
  explainDspAudio,
  type AudioTempo,
  type DspAudioFeatures,
  type DspAudioMatch
} from '../../recommendation-core/src/index'
import { createRhythmEnvelope, SILENT_POWER } from '../../recommendation-core/src/rhythmEnvelope'

const STEP = 0.05
const RATE = ANALYSIS_SAMPLE_RATE
const FLOOR = 1e-8
const CONTEXT_SECONDS = 6
const clamp = (n: number): number => Math.max(0, Math.min(1, n))
const db = (power: number): number => 10 * Math.log10(Math.max(FLOOR, power))

export interface VoiceSpan {
  start: number
  end: number
  confidence: number
}

export interface TrackBoundaryInput {
  pcm: Float32Array
  offset: number
  features?: DspAudioFeatures | null
  // Intervals use absolute track seconds. An omitted timeline means unknown.
  vocals?: readonly VoiceSpan[]
}

interface Window {
  power: number
  bassPower: number
  peak: number
  onset: number
  vocal: number | null
}

export interface BeatGrid {
  bpm: number
  period: number
  phase: number
  confidence: number
}

export interface BoundarySummary {
  offset: number
  leading: number
  trailing: number
  boundary: DspAudioFeatures | null
  beat: BeatGrid | null
}

interface Boundary extends BoundarySummary {
  windows: Window[]
  seconds: number
  active: boolean
  edgeSamples: readonly [first: number, last: number]
  track: DspAudioFeatures | null
}

export type Strategy = 'gapless' | 'preserve-tail' | 'crossfade' | 'beat-aligned' | 'short'
type Gains = [outgoing: number, incoming: number, outgoingBass: number, incomingBass: number]

export interface TransitionPlan {
  strategy: Strategy
  overlap: number
  outgoingTrim: number
  incomingStart: number
  bassReduction: boolean
  // Uniformly spaced gains. Bass entries are multipliers on the respective full-band gains.
  gains: Gains[]
}

export interface TransitionRisk {
  loudness: number
  continuity: number
  peak: number
  rhythm: number
  harmony: number | null
  lowFrequency: number
  vocals: number | null
  intervention: number
}

export interface CandidateEvaluation {
  plan: TransitionPlan
  score: number
  risk: TransitionRisk
  breakdown: ScoreComponent[]
  reasons: string[]
}

export interface ScoreComponent {
  factor: keyof TransitionRisk
  risk: number | null
  maxDeduction: number
  deduction: number | null
}

export interface TransitionEvaluation {
  trackCompatibility: DspAudioMatch | null
  boundaryCompatibility: DspAudioMatch | null
  outgoing: BoundarySummary
  incoming: BoundarySummary
  selected: CandidateEvaluation
  ranked: CandidateEvaluation[]
  decision: {
    reason: 'only-candidate' | 'lower-weighted-risk' | 'less-processing-in-near-tie'
    improvedRisks: (keyof TransitionRisk)[]
  }
}

const describeRisk = {
  loudness: 'level jump or dip',
  continuity: 'sustained drop in energy around the handoff',
  peak: 'peak above full scale',
  rhythm: 'overlapping transients',
  harmony: 'harmonic overlap',
  lowFrequency: 'competing low end',
  vocals: 'overlapping vocals',
  intervention: 'processing or overlap length'
} satisfies Record<keyof TransitionRisk, string>

const riskWeights: Record<keyof TransitionRisk, number> = {
  loudness: 0.21,
  continuity: 0.23,
  peak: 0.15,
  rhythm: 0.12,
  harmony: 0.06,
  lowFrequency: 0.085,
  vocals: 0.1,
  intervention: 0.045
}
const riskFactors = Object.keys(riskWeights) as (keyof TransitionRisk)[]

function beatGrid(
  envelope: ReturnType<ReturnType<typeof createRhythmEnvelope>>,
  tempo: AudioTempo | null | undefined
): BeatGrid | null {
  if (!tempo || tempo.confidence < 0.72 || !Number.isFinite(tempo.bpm) || tempo.bpm <= 0)
    return null
  const { flux, hopSeconds } = envelope
  const period = 60 / tempo.bpm
  const threshold = Math.max(0.005, Math.max(0, ...flux) * 0.25)
  const sections = [
    { x: 0, y: 0, weight: 0, count: 0 },
    { x: 0, y: 0, weight: 0, count: 0 }
  ]
  for (let i = 1; i + 1 < flux.length; i++) {
    if (flux[i] < threshold || flux[i] <= flux[i - 1] || flux[i] < flux[i + 1]) continue
    const angle = (2 * Math.PI * i * hopSeconds) / period
    const section = sections[Number(i * 2 >= flux.length)]
    section.x += Math.cos(angle) * flux[i]
    section.y += Math.sin(angle) * flux[i]
    section.weight += flux[i]
    section.count++
  }
  const [first, last] = sections
  const support = Math.min(
    ...sections.map(({ x, y, weight }) => (weight ? Math.hypot(x, y) / weight : 0))
  )
  const phaseAgreement = Math.cos(Math.atan2(first.y, first.x) - Math.atan2(last.y, last.x))
  if (first.count < 4 || last.count < 4 || support < 0.75 || phaseAgreement < 0.9) return null
  const phase = (Math.atan2(first.y + last.y, first.x + last.x) / (2 * Math.PI) + 1) % 1
  return {
    bpm: tempo.bpm,
    period,
    phase: phase * period,
    confidence: Math.min(support, tempo.confidence)
  }
}

function analyze({ pcm, offset, features, vocals }: TrackBoundaryInput): Boundary {
  const local = analyzeDsp({ sampleRate: RATE, segments: [pcm] })
  const onsets = createRhythmEnvelope(SILENT_POWER)(pcm)
  const windows: Window[] = []
  const hop = RATE * STEP
  const lowAlpha = 1 - Math.exp((-2 * Math.PI * 110) / RATE)
  let low = 0
  for (let start = 0; start < pcm.length; start += hop) {
    const end = Math.min(pcm.length, start + hop)
    let power = 0
    let bassPower = 0
    let peak = 0
    for (let i = start; i < end; i++) {
      const sample = pcm[i]
      low += lowAlpha * (sample - low)
      power += sample * sample
      bassPower += low * low
      peak = Math.max(peak, Math.abs(sample))
    }
    const startSeconds = start / RATE
    const endSeconds = end / RATE
    const onset = Math.max(
      0,
      ...onsets.flux.slice(
        Math.floor(startSeconds / onsets.hopSeconds),
        Math.ceil(endSeconds / onsets.hopSeconds)
      )
    )
    const vocal =
      vocals?.reduce((likelihood, span) => {
        if (span.start >= offset + endSeconds || span.end <= offset + startSeconds)
          return likelihood
        return Math.max(likelihood, clamp(span.confidence))
      }, 0) ?? null
    windows.push({
      power: power / (end - start),
      bassPower: bassPower / (end - start),
      peak,
      onset,
      vocal
    })
  }
  const peakPower = Math.max(0, ...windows.map((window) => window.power))
  const silence = Math.max(1e-7, peakPower * 1e-5)
  const first = windows.findIndex((window) => window.power > silence)
  const last = windows.findLastIndex((window) => window.power > silence)
  const seconds = pcm.length / RATE
  return {
    windows,
    seconds,
    offset,
    active: first >= 0,
    edgeSamples: [pcm[0], pcm[pcm.length - 1]],
    leading: first >= 2 ? (first - 1) * STEP : 0,
    trailing: last >= 0 ? Math.max(0, seconds - (last + 4) * STEP) : 0,
    boundary: local,
    track: features ?? null,
    beat: beatGrid(onsets, local?.tempo) ?? beatGrid(onsets, features?.tempo)
  }
}

function createPlan(
  strategy: Strategy,
  overlap: number,
  outgoingTrim: number,
  incomingStart: number,
  bass: boolean
): TransitionPlan {
  const gains = Array.from({ length: 65 }, (_, index): Gains => {
    const t = index / 64
    const eased = t * t * (3 - 2 * t)
    const progress = strategy === 'preserve-tail' ? eased * eased : eased
    const reduction = bass ? 0.22 * Math.sin(Math.PI * t) ** 2 : 0
    return [
      Math.cos((Math.PI * progress) / 2),
      Math.sin((Math.PI * progress) / 2),
      1 - reduction * t,
      1 - reduction * (1 - t)
    ]
  })
  return { strategy, overlap, outgoingTrim, incomingStart, bassReduction: bass, gains }
}

function candidates(outgoing: Boundary, incoming: Boundary, maxOverlap: number): TransitionPlan[] {
  const plans = [createPlan('gapless', 0, 0, 0, false)]
  if (!outgoing.active || !incoming.active) return plans
  const end = outgoing.seconds - outgoing.trailing
  const start = incoming.leading
  const limit = Math.min(maxOverlap, end, (incoming.seconds - start) / 2)
  if (limit < 0.05) return plans
  const add = (strategy: Strategy, overlap: number, bass = false): void => {
    plans.push(createPlan(strategy, overlap, outgoing.trailing, start, bass))
  }
  add('short', Math.min(limit, 0.65))
  if (limit >= 1) {
    add('crossfade', Math.min(limit, 3.5))
    add('crossfade', Math.min(limit, 3.5), true)
    add('preserve-tail', Math.min(limit, 4))
  }
  const a = outgoing.beat
  const b = incoming.beat
  if (a && b && Math.abs(a.bpm / b.bpm - 1) <= 0.01) {
    const phase = a.phase - (b.phase - start)
    const overlap = end - phase - Math.ceil((end - limit - phase) / a.period) * a.period
    if (overlap >= 4 * a.period && overlap * Math.abs(a.bpm / b.bpm - 1) <= 0.035)
      add('beat-aligned', overlap, true)
  }
  return plans
}

function at(boundary: Boundary, time: number): Window {
  return boundary.windows[
    Math.max(0, Math.min(boundary.windows.length - 1, Math.floor(time / STEP)))
  ]
}

function mixedPower(left: Window, right: Window, [a, b, lowA, lowB]: Gains): number {
  const leftBass = Math.min(left.power, left.bassPower)
  const rightBass = Math.min(right.power, right.bassPower)
  return (
    a * a * (left.power - (1 - lowA * lowA) * leftBass) +
    b * b * (right.power - (1 - lowB * lowB) * rightBass)
  )
}

function continuityFloor(outgoing: Boundary, incoming: Boundary): number {
  const contextWindows = Math.round(CONTEXT_SECONDS / STEP)
  const reference = (windows: Window[]): number => {
    const powers = windows.map(({ power }) => power).sort((a, b) => a - b)
    return db(powers[Math.floor((powers.length - 1) * 0.75)])
  }
  // Fix the reference across candidates. Use the quieter side so a quiet
  // intro or an instrumental outro of similar local level is not itself a gap.
  return (
    Math.min(
      reference(outgoing.windows.slice(-contextWindows)),
      reference(incoming.windows.slice(0, contextWindows))
    ) - 12
  )
}

function continuityRisk(
  plan: TransitionPlan,
  outgoing: Boundary,
  incoming: Boundary,
  quietBelow: number
): number {
  if (!outgoing.active || !incoming.active) return 0
  const startOut = outgoing.seconds - plan.outgoingTrim - plan.overlap
  const power: number[] = []
  for (let t = Math.max(0, outgoing.seconds - CONTEXT_SECONDS) + STEP / 2; t < startOut; t += STEP)
    power.push(at(outgoing, t).power)
  for (let elapsed = STEP / 2; elapsed < plan.overlap; elapsed += STEP) {
    const position = (elapsed / plan.overlap) * (plan.gains.length - 1)
    const point = Math.floor(position)
    const start = plan.gains[point]
    const end = plan.gains[point + 1]
    const gains: Gains = [0, 0, 0, 0]
    for (let band = 0; band < gains.length; band++)
      gains[band] = start[band] + (end[band] - start[band]) * (position - point)
    power.push(
      mixedPower(
        at(outgoing, startOut + elapsed),
        at(incoming, plan.incomingStart + elapsed),
        gains
      )
    )
  }
  for (
    let t = plan.incomingStart + plan.overlap + STEP / 2;
    t < Math.min(incoming.seconds, plan.incomingStart + Math.max(3, plan.overlap + 0.5));
    t += STEP
  ) {
    power.push(at(incoming, t).power)
  }

  // Smooth isolated drum gaps, then measure the longest sustained dip by depth
  // and duration. A few quiet frames at a phrase boundary are normal.
  let dip = 0
  let longest = 0
  for (let index = 0; index < power.length; index++) {
    const level = db(
      ((power[index - 1] ?? power[index]) + power[index] + (power[index + 1] ?? power[index])) / 3
    )
    const depth = clamp((quietBelow - level) / 12)
    dip = depth ? dip + STEP * depth : 0
    longest = Math.max(longest, dip)
  }
  return clamp((longest - 0.15) / 1.1)
}

function score(
  plan: TransitionPlan,
  outgoing: Boundary,
  incoming: Boundary,
  harmony: number | null,
  quietBelow: number
): CandidateEvaluation {
  const end = outgoing.seconds - plan.outgoingTrim
  const start = plan.incomingStart
  const length = plan.overlap
  const startOut = end - length
  const outRef = at(outgoing, startOut - STEP / 2)
  const inRef = at(incoming, start + length + STEP / 2)
  const levelJump = Math.abs(db(outRef.power) - db(inRef.power))
  const risk: TransitionRisk = {
    loudness: clamp((levelJump - 4) / 19) * (length > 0 ? 0.35 : 1),
    continuity: continuityRisk(plan, outgoing, incoming, quietBelow),
    peak: 0,
    rhythm: 0,
    harmony,
    lowFrequency: 0,
    vocals: outRef.vocal !== null && inRef.vocal !== null ? 0 : null,
    intervention: clamp(
      length / 8 + plan.outgoingTrim / 12 + start / 12 + (plan.bassReduction ? 0.12 : 0)
    )
  }
  if (length > 0) {
    let levelError = 0
    let harmonicOverlap = 0
    for (const [index, [a, b, lowA, lowB]] of plan.gains.entries()) {
      const progress = index / (plan.gains.length - 1)
      const left = at(outgoing, startOut + length * progress - 1e-6)
      const right = at(incoming, start + length * progress)
      const aPower = a * a * left.power
      const bPower = b * b * right.power
      const aBass = a * a * lowA * lowA * left.bassPower
      const bBass = b * b * lowB * lowB * right.bassPower
      const power = mixedPower(left, right, [a, b, lowA, lowB])
      const target = db(outRef.power) * (1 - progress) + db(inRef.power) * progress
      const both = (2 * Math.min(aPower, bPower)) / Math.max(FLOOR, aPower + bPower)
      const count = plan.gains.length
      levelError += clamp((Math.abs(db(power) - target) - 3) / 14) / count
      risk.peak = Math.max(risk.peak, clamp((a * left.peak + b * right.peak - 1) / 0.35))
      risk.rhythm += (both * clamp(Math.min(left.onset, right.onset) * 35)) / count
      harmonicOverlap += both / count
      risk.lowFrequency +=
        clamp((4 * Math.min(aBass, bBass)) / Math.max(FLOOR, aPower + bPower)) / count
      if (risk.vocals !== null)
        risk.vocals += ((left.vocal ?? 0) * (right.vocal ?? 0) * both) / count
    }
    risk.loudness += 0.65 * levelError
    risk.harmony = harmony === null ? null : harmony * harmonicOverlap
    if (plan.strategy === 'beat-aligned') risk.rhythm *= 0.45
    // A clash over four seconds is more intrusive than the same clash in a brief handoff.
    const exposure = Math.min(1, length / 2)
    risk.rhythm *= exposure
    risk.lowFrequency *= exposure
    if (risk.vocals !== null) risk.vocals *= exposure
    if (risk.harmony !== null) risk.harmony *= exposure
  } else {
    risk.harmony = harmony === null ? null : 0
    const left = at(outgoing, outgoing.seconds - 1e-6)
    const right = at(incoming, 0)
    const sustained = Math.min(left.peak, right.peak) * 1.8
    const sampleJump = Math.abs(outgoing.edgeSamples[1] - incoming.edgeSamples[0])
    risk.rhythm = clamp(Math.max(sustained, 1.5 * sampleJump)) * 0.8
  }
  const breakdown = riskFactors.map((factor) => {
    const maxDeduction = 100 * riskWeights[factor]
    const value = risk[factor]
    return {
      factor,
      risk: value,
      maxDeduction,
      deduction: value === null ? null : value * maxDeduction
    }
  })
  const reasons = breakdown
    .filter(({ deduction }) => (deduction ?? 0) >= 1)
    .sort((a, b) => (b.deduction ?? 0) - (a.deduction ?? 0))
    .slice(0, 3)
    .map(({ factor }) =>
      factor === 'rhythm' && !length ? 'abrupt boundary' : describeRisk[factor]
    )
  return {
    plan,
    risk,
    breakdown,
    reasons,
    score: 100 - breakdown.reduce((sum, item) => sum + (item.deduction ?? 0), 0)
  }
}

export function evaluateTransition(
  outgoingInput: TrackBoundaryInput,
  incomingInput: TrackBoundaryInput,
  maxOverlap = 5
): TransitionEvaluation {
  if (!outgoingInput.pcm.length || !incomingInput.pcm.length)
    throw new Error('Both boundaries need PCM')
  if (!outgoingInput.pcm.every(Number.isFinite) || !incomingInput.pcm.every(Number.isFinite))
    throw new Error('Boundary samples must be finite')
  if (!Number.isFinite(maxOverlap) || maxOverlap < 0 || maxOverlap > 12)
    throw new Error('Maximum overlap must be between 0 and 12 seconds')
  const outgoing = analyze(outgoingInput)
  const incoming = analyze(incomingInput)
  const track =
    outgoing.track && incoming.track ? explainDspAudio(outgoing.track, incoming.track) : null
  const boundary =
    outgoing.boundary && incoming.boundary
      ? explainDspAudio(outgoing.boundary, incoming.boundary)
      : null
  const harmony = boundary?.harmony ?? track?.harmony ?? null
  const quietBelow = continuityFloor(outgoing, incoming)
  const ranked = candidates(outgoing, incoming, maxOverlap)
    .map((plan) =>
      score(plan, outgoing, incoming, harmony === null ? null : 1 - harmony, quietBelow)
    )
    .sort((a, b) => b.score - a.score)
  // For near ties, prefer the smallest intervention.
  const selected = ranked.reduce(
    (best, candidate) =>
      ranked[0].score - candidate.score <= 1 && candidate.risk.intervention < best.risk.intervention
        ? candidate
        : best,
    ranked[0]
  )
  const alternative = ranked.find((candidate) => candidate !== selected)
  const improvedRisks = alternative
    ? riskFactors
        .map((key) => ({
          key,
          difference: ((alternative.risk[key] ?? 0) - (selected.risk[key] ?? 0)) * riskWeights[key]
        }))
        .filter(({ difference }) => difference >= 0.005)
        .sort((a, b) => b.difference - a.difference)
        .map(({ key }) => key)
    : []
  return {
    trackCompatibility: track,
    boundaryCompatibility: boundary,
    outgoing: {
      offset: outgoing.offset,
      boundary: outgoing.boundary,
      beat: outgoing.beat,
      leading: outgoing.leading,
      trailing: outgoing.trailing
    },
    incoming: {
      offset: incoming.offset,
      boundary: incoming.boundary,
      beat: incoming.beat,
      leading: incoming.leading,
      trailing: incoming.trailing
    },
    selected,
    ranked,
    decision: {
      reason: !alternative
        ? 'only-candidate'
        : selected !== ranked[0]
          ? 'less-processing-in-near-tie'
          : 'lower-weighted-risk',
      improvedRisks
    }
  }
}
