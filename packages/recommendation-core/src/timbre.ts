import { ANALYSIS_SAMPLE_RATE, type DspAudioFeatures } from './audioTypes'
import { FRAME_SIZE } from './spectrum'

const MEL_BANDS = 26
const MFCC_COUNT = 13
const MEL_MAX = Math.log1p(ANALYSIS_SAMPLE_RATE / 2 / 700)
const MEL_FILTERS = Array.from({ length: FRAME_SIZE / 2 + 1 }, (_, bin) => {
  const hz = (bin * ANALYSIS_SAMPLE_RATE) / FRAME_SIZE
  const position = (Math.log1p(hz / 700) / MEL_MAX) * (MEL_BANDS + 1) - 1
  const left = Math.floor(position)
  return { left, fraction: position - left }
})
// C0 primarily tracks overall level. Keep C1–C13 for the shape of the spectrum.
const DCT = Array.from({ length: MFCC_COUNT }, (_, order) =>
  Float64Array.from(
    { length: MEL_BANDS },
    (_, band) =>
      Math.sqrt(2 / MEL_BANDS) * Math.cos((Math.PI * (order + 1) * (band + 0.5)) / MEL_BANDS)
  )
)

export function createTimbreAnalysis(): {
  add(power: Float64Array, total: number, firstMoment: number, secondMoment: number): void
  finish(): NonNullable<DspAudioFeatures['timbre']>
} {
  const mel = new Float64Array(MEL_BANDS)
  const mfccSum = new Float64Array(MFCC_COUNT)
  const mfccSquares = new Float64Array(MFCC_COUNT)
  let frames = 0
  let weightedRolloff = 0
  let weightedBandwidth = 0
  let trackPower = 0
  const binHz = ANALYSIS_SAMPLE_RATE / FRAME_SIZE

  return {
    add(power, total, firstMoment, secondMoment) {
      if (total <= 0) return
      frames++
      trackPower += total
      const centroid = firstMoment / total
      const bandwidth = Math.sqrt(Math.max(0, secondMoment / total - centroid * centroid))
      weightedBandwidth += bandwidth * total * binHz
      mel.fill(0)
      let cumulative = 0
      let rolloffBin = 0
      const threshold = total * 0.85
      for (let bin = 1; bin < power.length; bin++) {
        const value = power[bin]
        if (cumulative < threshold && cumulative + value >= threshold) rolloffBin = bin
        cumulative += value
        const { left, fraction } = MEL_FILTERS[bin]
        if (left >= 0 && left < MEL_BANDS) mel[left] += value * (1 - fraction)
        if (left + 1 < MEL_BANDS) mel[left + 1] += value * fraction
      }
      weightedRolloff += rolloffBin * total * binHz
      for (let band = 0; band < MEL_BANDS; band++) {
        mel[band] = Math.log(Math.max(1e-8, mel[band] / total))
      }
      for (let order = 0; order < MFCC_COUNT; order++) {
        let coefficient = 0
        for (let band = 0; band < MEL_BANDS; band++) coefficient += DCT[order][band] * mel[band]
        mfccSum[order] += coefficient
        mfccSquares[order] += coefficient * coefficient
      }
    },
    finish() {
      const mfccMean = Array.from(mfccSum, (value) => value / frames)
      return {
        mfccMean,
        mfccStdDev: Array.from(mfccSquares, (value, index) =>
          Math.sqrt(Math.max(0, value / frames - mfccMean[index] ** 2))
        ),
        rolloffHz: weightedRolloff / trackPower,
        bandwidthHz: weightedBandwidth / trackPower
      }
    }
  }
}
