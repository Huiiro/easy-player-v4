/* eslint-disable @typescript-eslint/explicit-function-return-type -- Browser JavaScript helper. */
const plotInset = { left: 46, right: 12, top: 8, bottom: 23 }
const spectrumStops = [
  [11, 16, 25],
  [43, 29, 89],
  [44, 91, 155],
  [79, 188, 160],
  [255, 224, 143]
]

function spectrumImage(spectrum) {
  const image = document.createElement('canvas')
  image.width = spectrum.columns
  image.height = spectrum.rows
  const context = image.getContext('2d')
  const pixels = context.createImageData(image.width, image.height)
  for (let row = 0; row < spectrum.rows; row++) {
    for (let column = 0; column < spectrum.columns; column++) {
      const value = spectrum.levels[row * spectrum.columns + column] / 255
      const stop = value * (spectrumStops.length - 1)
      const left = Math.min(spectrumStops.length - 2, Math.floor(stop))
      const mix = stop - left
      const pixel = 4 * ((spectrum.rows - row - 1) * spectrum.columns + column)
      for (let channel = 0; channel < 3; channel++)
        pixels.data[pixel + channel] =
          spectrumStops[left][channel] * (1 - mix) + spectrumStops[left + 1][channel] * mix
      pixels.data[pixel + 3] = 255
    }
  }
  context.putImageData(pixels, 0, 0)
  return image
}

function plotCanvas(canvas) {
  const ratio = window.devicePixelRatio || 1
  const { width, height } = canvas.getBoundingClientRect()
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  const context = canvas.getContext('2d')
  context.scale(ratio, ratio)
  const { left, right, top, bottom } = plotInset
  return { context, left, top, width: width - left - right, height: height - top - bottom }
}

function axisAndMarkers(plot, seconds, markers) {
  const { context, left, top, width, height } = plot
  const bottom = top + height
  context.font = '10px system-ui'
  context.textBaseline = 'top'
  context.fillStyle = '#aab9b7'
  const step = seconds <= 5 ? 1 : seconds <= 12 ? 2 : 5
  for (let time = 0; time <= seconds; time += step) {
    const x = left + (time / seconds) * width
    context.fillStyle = '#849b9b40'
    context.fillRect(x, top, 1, height)
    context.fillStyle = '#aab9b7'
    context.textAlign = time === 0 ? 'left' : x > left + width - 12 ? 'right' : 'center'
    context.fillText(`${time} s`, x, bottom + 5)
  }
  if (!Number.isFinite(markers.handoffSeconds)) return
  const end = left + Math.min(1, markers.handoffSeconds / seconds) * width
  const start = Number.isFinite(markers.transitionStartSeconds)
    ? left + Math.max(0, markers.transitionStartSeconds / seconds) * width
    : end
  if (end > start) {
    context.fillStyle = '#79ddae27'
    context.fillRect(start, top, end - start, height)
    context.fillStyle = '#8fe6bf'
    context.fillRect(start, top, 1, height)
  }
  context.fillStyle = '#ffdd9c'
  context.fillRect(end, top, 1.5, height)
}

function paintWave(canvas, signal, markers) {
  const plot = plotCanvas(canvas)
  const { context, top, left, width, height } = plot
  context.fillStyle = '#11191e'
  context.fillRect(left, top, width, height)
  const channelHeight = height / signal.waveform.length
  for (const [index, { low, high }] of signal.waveform.entries()) {
    const center = top + channelHeight * (index + 0.5)
    const amplitude = channelHeight * 0.46
    context.fillStyle = '#395052'
    context.fillRect(left, center, width, 1)
    context.fillStyle = '#aab9b7'
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    context.font = '10px system-ui'
    context.fillText(
      signal.waveform.length === 1 ? '单声道' : index === 0 ? '左' : '右',
      left - 7,
      center
    )
    context.beginPath()
    for (let column = 0; column < high.length; column++) {
      const x = left + ((column + 0.5) * width) / high.length
      const y = center - amplitude * high[column]
      if (column === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    }
    for (let column = low.length - 1; column >= 0; column--)
      context.lineTo(left + ((column + 0.5) * width) / low.length, center - amplitude * low[column])
    context.closePath()
    context.fillStyle = index === 0 ? '#a9efce' : '#72bfd2'
    context.fill()
  }
  axisAndMarkers(plot, signal.seconds, markers)
}

function paintSpectrum(canvas, signal, image, markers) {
  const plot = plotCanvas(canvas)
  const { context, top, left, width, height } = plot
  const { minHz, maxHz } = signal.spectrogram
  context.drawImage(image, left, top, width, height)
  for (const frequency of [50, 100, 250, 500, 1000, 2500, 5000, 10000]) {
    if (frequency < minHz || frequency > maxHz) continue
    const y = top + height * (1 - Math.log(frequency / minHz) / Math.log(maxHz / minHz))
    context.fillStyle = '#849b9b40'
    context.fillRect(left, y, width, 1)
    context.font = '10px system-ui'
    context.textBaseline = 'middle'
    context.textAlign = 'right'
    context.fillStyle = '#aab9b7'
    context.fillText(frequency >= 1000 ? `${frequency / 1000}k` : String(frequency), left - 7, y)
  }
  axisAndMarkers(plot, signal.seconds, markers)
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Used by the next classic browser script.
class PreviewCharts {
  constructor(section, audio) {
    this.section = section
    this.audio = audio
    this.status = section.querySelector('#signal-status')
    this.wave = section.querySelector('#waveform')
    this.spectrum = section.querySelector('#spectrogram')
    this.cursors = section.querySelectorAll('.plot-cursor')
    new ResizeObserver(() => this.draw()).observe(section)
    for (const canvas of [this.wave, this.spectrum]) {
      canvas.title = '点击定位试听'
      canvas.addEventListener('click', (event) => {
        if (!this.signal || !this.audio.readyState) return
        const rect = canvas.getBoundingClientRect()
        const position =
          (event.clientX - rect.left - plotInset.left) /
          (rect.width - plotInset.left - plotInset.right)
        if (position >= 0 && position <= 1) this.audio.currentTime = position * this.signal.seconds
      })
    }
    const update = () => {
      const progress = this.signal ? Math.min(1, audio.currentTime / this.signal.seconds) : 0
      this.cursors.forEach((cursor) => {
        cursor.style.left = `${progress * 100}%`
      })
      cancelAnimationFrame(this.animation)
      if (!audio.paused && !audio.ended) this.animation = requestAnimationFrame(update)
    }
    for (const event of ['play', 'pause', 'seeked', 'timeupdate', 'ended', 'emptied'])
      audio.addEventListener(event, update)
  }

  reset(message = '正在生成图表…') {
    this.signal = null
    this.image = null
    this.section.dataset.ready = 'false'
    this.status.textContent = message
  }

  show(signal, markers) {
    this.signal = signal
    this.markers = markers
    this.image = spectrumImage(signal.spectrogram)
    this.section.dataset.ready = 'true'
    this.cursors.forEach((cursor) => {
      cursor.style.left = '0%'
    })
    this.draw()
  }

  draw() {
    if (!this.signal || !this.wave.clientWidth) return
    paintWave(this.wave, this.signal, this.markers)
    paintSpectrum(this.spectrum, this.signal, this.image, this.markers)
  }
}
