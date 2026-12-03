const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { app } = require('electron')

app.commandLine.appendSwitch('mute-audio')
// This smoke test stays independent of the optional installed Demucs runtime.
process.env.EASY_PLAYER_STEM_PYTHON = path.join(__dirname, 'missing-stem-runtime')

async function wave(file, frequency, quietTail) {
  const rate = 48000
  const frames = rate * 8
  const wav = Buffer.alloc(44 + frames * 4)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 4, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(frames * 4, 40)
  for (let frame = 0; frame < frames; frame++) {
    const volume = quietTail && frame > rate * 5 ? 1200 : 12500
    const sample = Math.round(Math.sin((2 * Math.PI * frame * frequency) / rate) * volume)
    wav.writeInt16LE(sample, 44 + frame * 4)
    wav.writeInt16LE(sample, 46 + frame * 4)
  }
  await fs.writeFile(file, wav)
}

async function verify(window) {
  const root = path.resolve(__dirname, '../../..')
  const scratch = await fs.mkdtemp(path.join(root, 'build', 'mix-listen-test-'))
  const tracks = [path.join(scratch, '旧歌 尾奏.wav'), path.join(scratch, '新歌 前奏.wav')]
  await Promise.all([wave(tracks[0], 220, true), wave(tracks[1], 660, false)])
  const web = window.webContents
  const evaluate = (code) => web.executeJavaScript(code, true)
  assert.equal(await evaluate("document.querySelector('#compare-vocals').value"), 'automatic')
  const waitFor = async (condition, message) => {
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline) {
      if (await evaluate(condition)) return
      await sleep(50)
    }
    assert.fail(message + ' ' + (await evaluate("document.querySelector('#status').textContent")))
  }

  web.debugger.attach('1.3')
  const send = (method, params) => web.debugger.sendCommand(method, params)
  const area = await evaluate(
    "document.querySelector('#drop-area').getBoundingClientRect().toJSON()"
  )
  const drop = {
    x: area.x + 30,
    y: area.y + 35,
    data: { items: [], files: tracks, dragOperationsMask: 1 }
  }
  for (const type of ['dragEnter', 'dragOver', 'drop'])
    await send('Input.dispatchDragEvent', { type, ...drop })
  await waitFor(
    "!document.querySelector('#generate').disabled",
    'Dropping both files should enable generation.'
  )
  assert.deepEqual(
    await evaluate(
      "[...document.querySelectorAll('.track-slot strong')].map((el) => el.textContent)"
    ),
    ['旧歌 尾奏.wav', '新歌 前奏.wav']
  )
  await evaluate("document.querySelector('#swap').click()")
  assert.equal(
    await evaluate("document.querySelector('.track-slot strong').textContent"),
    '新歌 前奏.wav'
  )
  await evaluate(
    "document.querySelector('#swap').click(); document.querySelector('#generate').click()"
  )
  await waitFor(
    "!document.querySelector('#results').hidden",
    'Generation should return candidates.'
  )
  assert.ok(
    await evaluate(
      "document.querySelector('#original-list button')?.textContent.includes('播放器原生 Auto Mix')"
    )
  )
  assert.ok(
    await evaluate(
      "document.querySelector('#original-list .unavailable-candidate')?.textContent.includes('安装')"
    )
  )
  assert.equal(await evaluate("report.original[1].fixedTiming"), false)
  assert.ok(await evaluate("document.querySelectorAll('#candidate-list button').length >= 4"))
  await waitFor(
    "document.querySelector('#candidate-audio').readyState >= 1",
    'The selected WAV should load.'
  )
  if (await evaluate("document.querySelector('#baseline-card').hidden")) {
    await evaluate("document.querySelector('#candidate-list button').click()")
    if (await evaluate("document.querySelector('#baseline-card').hidden"))
      await evaluate("document.querySelectorAll('#candidate-list button')[1].click()")
  }
  await waitFor(
    "document.querySelector('#baseline-audio').readyState >= 1",
    'The baseline WAV should load.'
  )
  await waitFor(
    "document.querySelector('#signal-chart').dataset.ready === 'true'",
    'Waveform and spectrum should be calculated from the selected WAV.'
  )
  assert.equal(await evaluate("document.querySelectorAll('#score-breakdown tr').length"), 8)
  assert.ok(
    await evaluate("document.querySelector('#score-breakdown').textContent.includes('无数据')")
  )
  const frequencies = await evaluate(`(async () => {
    const index = Number(document.querySelector('#candidate-list [aria-pressed="true"]').dataset.index)
    const { signal } = await window.mixLab.preview(index, true)
    const spec = signal.spectrogram
    const strongest = (column) => {
      let band = 0
      for (let row = 1; row < spec.rows; row++)
        if (spec.levels[row * spec.columns + column] > spec.levels[band * spec.columns + column]) band = row
      return spec.minHz * (spec.maxHz / spec.minHz) ** ((band + 0.5) / spec.rows)
    }
    return [strongest(0), strongest(spec.columns - 1)]
  })()`)
  assert.ok(Math.abs(frequencies[0] - 220) < 25 && Math.abs(frequencies[1] - 660) < 35)
  const markers = await evaluate('report.candidates[activeIndex]')
  assert.ok(markers.transitionStartSeconds >= 0 && markers.handoffSeconds <= markers.seconds)
  assert.ok(
    Math.abs(markers.handoffSeconds - markers.transitionStartSeconds - markers.overlap) < 0.001
  )
  await evaluate(`(() => {
    const chart = document.querySelector('#waveform')
    const rect = chart.getBoundingClientRect()
    chart.dispatchEvent(new MouseEvent('click', { clientX: rect.left + 46 + (rect.width - 58) / 2 }))
  })()`)
  await waitFor(
    "parseFloat(document.querySelector('.plot-cursor').style.left) > 45",
    'The playhead should follow chart seeking.'
  )
  await evaluate("document.querySelector('#candidate-audio').currentTime = 0")
  await evaluate("document.querySelector('#candidate-audio').play()")
  await waitFor(
    "document.querySelector('#candidate-audio').currentTime > 0.1",
    'The preview should play.'
  )
  await evaluate("document.querySelector('#baseline-audio').play()")
  await waitFor(
    "document.querySelector('#baseline-audio').currentTime > 0.1",
    'The baseline should play.'
  )
  assert.equal(await evaluate("document.querySelector('#candidate-audio').paused"), true)
  await evaluate(`(() => {
    const picker = document.querySelector('#comparison-target')
    picker.value = String(report.original[0].index)
    picker.dispatchEvent(new Event('change'))
  })()`)
  await waitFor(
    "document.querySelector('#baseline-audio').readyState >= 1 && Math.abs(document.querySelector('#baseline-audio').duration - report.candidates[report.original[0].index].seconds) < 0.002",
    'A native reference can be selected in the comparison player.'
  )
  await evaluate(
    "for (const audio of document.querySelectorAll('audio')) { audio.pause(); audio.currentTime = 0 }"
  )
  const original = await evaluate(
    "({ index: activeIndex, score: document.querySelector('#score-total').textContent, duration: document.querySelector('#candidate-audio').duration })"
  )
  await evaluate(
    "document.querySelector(`#candidate-list button[data-index='${baselineIndex}']`).click()"
  )
  await waitFor(
    "document.querySelector('#signal-chart').dataset.ready === 'true' && document.querySelector('#candidate-audio').readyState >= 1",
    'Changing candidates should load the corresponding waveform and spectrum.'
  )
  assert.notEqual(
    await evaluate("document.querySelector('#score-total').textContent"),
    original.score
  )
  assert.notEqual(
    await evaluate("document.querySelector('#candidate-audio').duration"),
    original.duration
  )
  await evaluate("document.querySelector('#original-list button').click()")
  await waitFor(
    "document.querySelector('#signal-chart').dataset.ready === 'true' && document.querySelector('#measurement-rms').textContent.includes('dBFS')",
    'The original engine preview should use the same WAV graphs and measurements.'
  )
  assert.equal(await evaluate("document.querySelector('#score-estimate').hidden"), true)
  await evaluate("document.querySelector('#candidate-audio').play()")
  await waitFor(
    "document.querySelector('#candidate-audio').currentTime > 0.1",
    'Original engine audio should play.'
  )
  await evaluate(
    `document.querySelector('#candidate-list button[data-index="${original.index}"]').click()`
  )
  await waitFor(
    "document.querySelector('#signal-chart').dataset.ready === 'true'",
    'Switching back should restore the charts.'
  )
  await evaluate(
    "document.querySelector('#show-analysis').dispatchEvent(new MouseEvent('click', { detail: 1 }))"
  )
  await sleep(50)
  const screenshot = path.join(scratch, 'auto-mix-listen.png')
  await fs.writeFile(screenshot, (await web.capturePage()).toPNG())
  console.log(
    'Auto Mix listening: drop, native comparison, optional runtime status, charts and A/B playback passed'
  )
  console.log(screenshot)
}

app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', () => {
    verify(window).then(
      () => app.exit(0),
      (error) => {
        console.error(error)
        app.exit(1)
      }
    )
  })
})

require('../../dev/auto-mix-listen/main.cjs')
