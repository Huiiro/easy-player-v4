import { ANALYSIS_SAMPLE_RATE } from './audioTypes'
import { createSpectrum, FRAME_SIZE, RHYTHM_FRAME_SIZE, RHYTHM_HOP_SIZE } from './spectrum'

export const SILENT_POWER = 10 ** (-65 / 10)

export interface OnsetEnvelope {
  flux: number[]
  bassFlux: number[]
  hopSeconds: number
  beatBands?: { low: number[]; mid: number[] }
}

export function createOnsetFlux(
  frameSize: number,
  hopSize: number,
  collectBeatBands = false
): OnsetEnvelope & { add(power: Float64Array | null): void } {
  const bassMaxBin = Math.floor((500 * frameSize) / ANALYSIS_SAMPLE_RATE)
  const lowMaxBin = Math.floor((180 * frameSize) / ANALYSIS_SAMPLE_RATE)
  const midMaxBin = Math.floor((2_000 * frameSize) / ANALYSIS_SAMPLE_RATE)
  const scale = Math.sqrt(RHYTHM_FRAME_SIZE / frameSize)
  const previous = new Float64Array(frameSize / 2 + 1)
  const flux: number[] = []
  const bassFlux: number[] = []
  const beatBands: OnsetEnvelope['beatBands'] = collectBeatBands ? { low: [], mid: [] } : undefined
  return {
    flux,
    bassFlux,
    hopSeconds: hopSize / ANALYSIS_SAMPLE_RATE,
    beatBands,
    add(power) {
      if (!power) {
        flux.push(0)
        bassFlux.push(0)
        beatBands?.low.push(0)
        beatBands?.mid.push(0)
        previous.fill(0)
        return
      }
      let change = 0
      let bassChange = 0
      let lowChange = 0
      let midChange = 0
      for (let bin = 1; bin < power.length; bin++) {
        const magnitude = Math.sqrt(Math.sqrt(power[bin])) * scale
        const increase = Math.max(0, magnitude - previous[bin])
        change += increase
        if (bin <= bassMaxBin) bassChange += increase
        if (beatBands && bin <= midMaxBin) {
          if (bin <= lowMaxBin) lowChange += increase
          else midChange += increase
        }
        previous[bin] = magnitude
      }
      flux.push(change / (power.length - 1))
      bassFlux.push(bassChange / bassMaxBin)
      beatBands?.low.push(lowChange / lowMaxBin)
      beatBands?.mid.push(midChange / (midMaxBin - lowMaxBin))
    }
  }
}

export function createRhythmEnvelope(
  silentPower: number,
  {
    frameSize = RHYTHM_FRAME_SIZE,
    hopSize = RHYTHM_HOP_SIZE,
    collectBeatBands = false
  }: {
    frameSize?: typeof RHYTHM_FRAME_SIZE | typeof FRAME_SIZE
    hopSize?: number
    collectBeatBands?: boolean
  } = {}
): (pcm: Float32Array, signal?: AbortSignal) => OnsetEnvelope {
  const spectrum = createSpectrum(frameSize)
  // The Hann window has mean-square gain 3/8. The FFT stores one side of the spectrum.
  const silenceThreshold = silentPower * frameSize ** 2 * (3 / 16)
  return (pcm, signal) => {
    const envelope = createOnsetFlux(frameSize, hopSize, collectBeatBands)
    for (let offset = 0; offset + frameSize <= pcm.length; offset += hopSize) {
      if (envelope.flux.length % 128 === 0) signal?.throwIfAborted()
      const power = spectrum(pcm, offset)
      let sum = 0
      for (let bin = 1; bin < power.length; bin++) sum += power[bin]
      envelope.add(sum < silenceThreshold ? null : power)
    }
    return envelope
  }
}
