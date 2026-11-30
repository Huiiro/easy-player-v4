import { ANALYSIS_SAMPLE_RATE, type DspAudioFeatures } from './audioTypes'

const STEP = ANALYSIS_SAMPLE_RATE / 10
const WINDOW_STEPS = 4
const LUFS_OFFSET = -0.691
const ABSOLUTE_GATE = 10 ** ((-70 - LUFS_OFFSET) / 10)

// BS.1770 K-weighting coefficients warped to the mono analysis sample rate.
function denominator(frequency: number, quality: number): { k: number; q: number; a0: number } {
  const k = Math.tan((Math.PI * frequency) / ANALYSIS_SAMPLE_RATE)
  const q = k / quality
  return { k, q, a0: 1 + q + k * k }
}

function createBiquad(
  { k, q, a0 }: ReturnType<typeof denominator>,
  [b0, b1, b2]: readonly [number, number, number]
): (sample: number) => number {
  const a1 = (2 * (k * k - 1)) / a0
  const a2 = (1 - q + k * k) / a0
  let z1 = 0
  let z2 = 0
  return (sample) => {
    const value = b0 * sample + z1
    z1 = b1 * sample - a1 * value + z2
    z2 = b2 * sample - a2 * value
    return value
  }
}

export function analyzeLoudness(
  segments: readonly Float32Array[],
  signal?: AbortSignal
): NonNullable<DspAudioFeatures['loudness']> {
  const blocks: number[] = []
  let rawSquares = 0
  let samples = 0
  const shelf = denominator(1681.974450955533, 0.7071752369554196)
  const { k, q, a0 } = shelf
  const highGain = 10 ** (3.999843853973347 / 20)
  const midGain = highGain ** 0.4996667741545416
  const shelfNumerator = [
    (highGain + midGain * q + k * k) / a0,
    (2 * (k * k - highGain)) / a0,
    (highGain - midGain * q + k * k) / a0
  ] as const
  const highPass = denominator(38.13547087602444, 0.5003270373238773)
  for (const pcm of segments) {
    // Excerpt boundaries reset the filters and 400 ms blocks.
    const preFilter = createBiquad(shelf, shelfNumerator)
    const rumbleFilter = createBiquad(highPass, [1, -2, 1])
    const window = new Float64Array(WINDOW_STEPS)
    let rolling = 0
    let stepPower = 0
    samples += pcm.length
    for (let index = 0; index < pcm.length; index++) {
      if (index % STEP === 0) signal?.throwIfAborted()
      const sample = Number.isFinite(pcm[index]) ? pcm[index] : 0
      rawSquares += sample * sample
      const weighted = rumbleFilter(preFilter(sample))
      stepPower += weighted * weighted
      if ((index + 1) % STEP !== 0) continue
      const step = (index + 1) / STEP
      const oldest = (step - 1) % WINDOW_STEPS
      rolling += stepPower - window[oldest]
      window[oldest] = stepPower
      stepPower = 0
      if (step < WINDOW_STEPS) continue
      const power = rolling / (STEP * WINDOW_STEPS)
      if (power >= ABSOLUTE_GATE) blocks.push(power)
    }
  }
  const relativeGate = (0.1 * blocks.reduce((sum, power) => sum + power, 0)) / blocks.length
  const gated = blocks.filter((power) => power >= relativeGate)
  const mean = gated.reduce((sum, power) => sum + power, 0) / gated.length
  return {
    integratedLufs: gated.length ? LUFS_OFFSET + 10 * Math.log10(mean) : null,
    energyDbfs: 10 * Math.log10(rawSquares / samples)
  }
}
