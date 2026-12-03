import { createSpectrum, HARMONY_FRAME_SIZE } from '../../recommendation-core/src/spectrum'

interface Waveform {
  low: Float32Array
  high: Float32Array
}

interface Spectrogram {
  columns: number
  rows: number
  minHz: number
  maxHz: number
  minDb: number
  maxDb: number
  levels: Uint8Array
}

export interface PreviewAnalysis {
  seconds: number
  waveform: Waveform[]
  spectrogram: Spectrogram
  measurements: {
    peakDbfs: number | null
    handoffRmsDbfs: number | null
    quietSeconds: number | null
  }
}

function decodePreview(bytes: Uint8Array): { rate: number; channels: Float32Array[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.byteLength < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645)
    throw new Error('Invalid preview WAV')
  let rate = 0
  let channelCount = 0
  let pcmOffset = 0
  let pcmBytes = 0
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const chunk = view.getUint32(offset)
    const length = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + length > view.byteLength) throw new Error('Truncated preview WAV')
    if (chunk === 0x666d7420) {
      if (
        length < 16 ||
        view.getUint16(start, true) !== 1 ||
        view.getUint16(start + 14, true) !== 16
      )
        throw new Error('Expected a 16-bit PCM preview WAV')
      channelCount = view.getUint16(start + 2, true)
      rate = view.getUint32(start + 4, true)
    } else if (chunk === 0x64617461) {
      pcmOffset = start
      pcmBytes = length
    }
    offset = start + length + (length % 2)
  }
  if (
    rate < 8000 ||
    channelCount < 1 ||
    channelCount > 2 ||
    !pcmBytes ||
    pcmBytes % (2 * channelCount)
  )
    throw new Error('Invalid preview WAV format')
  const frames = pcmBytes / (2 * channelCount)
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames))
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channelCount; channel++)
      channels[channel][frame] =
        view.getInt16(pcmOffset + 2 * (frame * channelCount + channel), true) / 32768
  }
  return { rate, channels }
}

function waveform(pcm: Float32Array): Waveform {
  const columns = Math.min(960, pcm.length)
  const low = new Float32Array(columns)
  const high = new Float32Array(columns)
  for (let column = 0; column < columns; column++) {
    const start = Math.floor((column * pcm.length) / columns)
    const end = Math.floor(((column + 1) * pcm.length) / columns)
    let min = pcm[start]
    let max = min
    for (let frame = start + 1; frame < end; frame++) {
      min = Math.min(min, pcm[frame])
      max = Math.max(max, pcm[frame])
    }
    low[column] = min
    high[column] = max
  }
  return { low, high }
}

function spectrogram(channels: Float32Array[], rate: number): Spectrogram {
  const size = HARMONY_FRAME_SIZE
  const columns = Math.min(256, Math.max(1, Math.ceil(channels[0].length / (rate * 0.04))))
  const rows = 128
  const minHz = 40
  const maxHz = Math.min(16000, rate / 2)
  const minDb = -80
  const maxDb = 0
  const levels = new Uint8Array(columns * rows)
  const bands = Array.from({ length: rows }, (_, row) => {
    const bin = (edge: number): number => (minHz * (maxHz / minHz) ** (edge / rows) * size) / rate
    const low = Math.max(1, Math.round(bin(row)))
    return { low, high: Math.max(low, Math.round(bin(row + 1)) - 1) }
  })
  const transforms = channels.map(() => createSpectrum(size))
  // A full-scale sine centered on a Hann FFT bin has magnitude size/4.
  const powerScale = 16 / (size * size * channels.length)
  for (let column = 0; column < columns; column++) {
    const center = ((column + 0.5) * channels[0].length) / columns
    const start = Math.max(0, Math.min(channels[0].length - size, Math.round(center - size / 2)))
    const spectra = transforms.map((fft, channel) => fft(channels[channel], start))
    for (const [row, band] of bands.entries()) {
      let strongest = 0
      for (let bin = band.low; bin <= band.high; bin++) {
        let power = 0
        for (const spectrum of spectra) power += spectrum[bin]
        strongest = Math.max(strongest, power)
      }
      const level = 10 * Math.log10(Math.max(1e-12, powerScale * strongest))
      levels[row * columns + column] = Math.round(
        255 * Math.max(0, Math.min(1, (level - minDb) / (maxDb - minDb)))
      )
    }
  }
  return { columns, rows, minHz, maxHz, minDb, maxDb, levels }
}

function measure(
  channels: Float32Array[],
  rate: number,
  handoffSeconds?: number
): PreviewAnalysis['measurements'] {
  const frames = channels[0].length
  let peak = 0
  for (const pcm of channels) for (const sample of pcm) peak = Math.max(peak, Math.abs(sample))
  const peakDbfs = peak > 0 ? 20 * Math.log10(peak) : null
  if (handoffSeconds === undefined || !Number.isFinite(handoffSeconds))
    return { peakDbfs, handoffRmsDbfs: null, quietSeconds: null }

  const center = Math.round(handoffSeconds * rate)
  const from = Math.max(0, center - rate * 3)
  const to = Math.min(frames, center + rate * 3)
  const hop = Math.round(rate * 0.05)
  let sum = 0
  let quiet = 0
  let longestQuiet = 0
  for (let start = from; start < to; start += hop) {
    const end = Math.min(to, start + hop)
    let energy = 0
    for (const pcm of channels)
      for (let frame = start; frame < end; frame++) energy += pcm[frame] ** 2
    sum += energy
    quiet = energy / ((end - start) * channels.length) < 1e-5 ? quiet + end - start : 0
    longestQuiet = Math.max(longestQuiet, quiet)
  }
  return {
    peakDbfs,
    handoffRmsDbfs: sum > 0 ? 10 * Math.log10(sum / ((to - from) * channels.length)) : null,
    quietSeconds: longestQuiet / rate
  }
}

export function analyzePreview(bytes: Uint8Array, handoffSeconds?: number): PreviewAnalysis {
  const { rate, channels } = decodePreview(bytes)
  return {
    seconds: channels[0].length / rate,
    waveform: channels.map(waveform),
    spectrogram: spectrogram(channels, rate),
    measurements: measure(channels, rate, handoffSeconds)
  }
}
