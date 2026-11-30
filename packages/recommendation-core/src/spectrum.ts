export const FRAME_SIZE = 2048
export const HOP_SIZE = 512

function createPlan(frameSize: number) {
  const bits = Math.log2(frameSize)
  const HANN = Float64Array.from(
    { length: frameSize },
    (_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (frameSize - 1))
  )
  const REVERSED = Uint16Array.from({ length: frameSize }, (_, index) => {
    let reversed = 0
    for (let bit = 0; bit < bits; bit++) {
      reversed = (reversed << 1) | ((index >> bit) & 1)
    }
    return reversed
  })
  const COSINE = Float64Array.from({ length: frameSize / 2 }, (_, index) =>
    Math.cos((-2 * Math.PI * index) / frameSize)
  )
  const SINE = Float64Array.from({ length: frameSize / 2 }, (_, index) =>
    Math.sin((-2 * Math.PI * index) / frameSize)
  )
  return { HANN, REVERSED, COSINE, SINE }
}

export const HARMONY_FRAME_SIZE = 4096
export const RHYTHM_FRAME_SIZE = 512
export const RHYTHM_HOP_SIZE = 128
const timbrePlan = createPlan(FRAME_SIZE)
const harmonyPlan = createPlan(HARMONY_FRAME_SIZE)
const rhythmPlan = createPlan(RHYTHM_FRAME_SIZE)

export function createSpectrum(
  frameSize: typeof FRAME_SIZE | typeof HARMONY_FRAME_SIZE | typeof RHYTHM_FRAME_SIZE = FRAME_SIZE
): (pcm: Float32Array, offset: number) => Float64Array {
  const { HANN, REVERSED, COSINE, SINE } =
    frameSize === RHYTHM_FRAME_SIZE
      ? rhythmPlan
      : frameSize === FRAME_SIZE
        ? timbrePlan
        : harmonyPlan
  const real = new Float64Array(frameSize)
  const imag = new Float64Array(frameSize)
  const power = new Float64Array(frameSize / 2 + 1)
  return (pcm, offset) => {
    for (let index = 0; index < frameSize; index++) {
      const value = pcm[offset + index]
      real[REVERSED[index]] = Number.isFinite(value) ? value * HANN[index] : 0
    }
    imag.fill(0)
    for (let length = 2; length <= frameSize; length *= 2) {
      const half = length / 2
      const stride = frameSize / length
      for (let offset = 0; offset < frameSize; offset += length) {
        for (let index = 0; index < half; index++) {
          const even = offset + index
          const odd = even + half
          const cos = COSINE[index * stride]
          const sin = SINE[index * stride]
          const x = real[odd] * cos - imag[odd] * sin
          const y = real[odd] * sin + imag[odd] * cos
          real[odd] = real[even] - x
          imag[odd] = imag[even] - y
          real[even] += x
          imag[even] += y
        }
      }
    }
    for (let bin = 1; bin < power.length; bin++) {
      power[bin] = real[bin] * real[bin] + imag[bin] * imag[bin]
    }
    return power
  }
}
