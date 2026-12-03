/* eslint-disable @typescript-eslint/explicit-function-return-type -- Browser JavaScript entry point. */
/* global PreviewCharts: readonly */
const find = (selector) => document.querySelector(selector)
const setup = find('#setup')
const dropArea = find('#drop-area')
const picker = find('#audio-files')
const slots = [...document.querySelectorAll('.track-slot')]
const chooseBoth = find('#choose-both')
const swap = find('#swap')
const overlap = find('#max-overlap')
const compareVocals = find('#compare-vocals')
const generate = find('#generate')
const status = find('#status')
const results = find('#results')
const list = find('#candidate-list')
const originalList = find('#original-list')
const current = find('#candidate-audio')
const baseline = find('#baseline-audio')
const comparisonTarget = find('#comparison-target')
const players = [current, baseline]
const charts = new PreviewCharts(find('#signal-chart'), current)
const media = new Map(players.map((player) => [player, { request: 0, url: null }]))
const strategyNames = {
  gapless: '原样无缝接续',
  'preserve-tail': '保留尾奏',
  crossfade: '平滑交叉淡化',
  'beat-aligned': '对拍混合',
  short: '短过渡',
  native: '播放器原生 Auto Mix',
  'native-vocals': '原生 Auto Mix · 人声分轨'
}
const riskNames = {
  loudness: '响度突变',
  continuity: '交接处持续偏静',
  peak: '峰值过高',
  rhythm: '起音冲突',
  harmony: '和声冲突',
  lowFrequency: '低频冲突',
  vocals: '人声重叠',
  intervention: '处理幅度'
}

let tracks = [null, null]
let pickerSlot = null
let busy = false
let report
let activeIndex = -1
let baselineIndex = -1
let comparisonIndex = -1
let loadedComparison = -1

function showStatus(message, failed = false) {
  status.textContent = message
  status.classList.toggle('error', failed)
}

function errorText(error) {
  return String(error?.message ?? error).replace(
    /^Error invoking remote method '[^']+': Error: /,
    ''
  )
}

function clearPlayer(player) {
  const state = media.get(player)
  state.request++
  player.pause()
  player.removeAttribute('src')
  player.load()
  if (state.url) URL.revokeObjectURL(state.url)
  state.url = null
}

async function loadPlayer(player, index) {
  clearPlayer(player)
  const state = media.get(player)
  const request = state.request
  try {
    const { bytes, signal } = await window.mixLab.preview(index, player === current)
    if (request !== state.request) return
    state.url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
    player.src = state.url
    if (player === current) {
      if (signal) {
        charts.show(signal, report.candidates[index])
        showMeasurements(signal.measurements)
      } else charts.reset('无法分析这段 WAV。')
    }
  } catch (error) {
    if (request === state.request) {
      if (player === current) charts.reset('无法加载这段 WAV。')
      showStatus(`无法加载试听。 ${errorText(error)}`, true)
    }
  }
}

function clearResults() {
  report = undefined
  activeIndex = -1
  baselineIndex = -1
  comparisonIndex = -1
  loadedComparison = -1
  results.hidden = true
  players.forEach(clearPlayer)
  charts.reset()
}

function updateInputs() {
  slots.forEach((slot, index) => {
    const track = tracks[index]
    slot.querySelector('strong').textContent = track?.name ?? '拖入或选择音频'
    slot.title = track?.path ?? ''
    slot.disabled = busy
    slot.classList.toggle('has-track', Boolean(track))
  })
  chooseBoth.disabled = overlap.disabled = compareVocals.disabled = busy
  swap.disabled = busy || !tracks.every(Boolean)
  generate.disabled = busy || !tracks.every(Boolean) || !overlap.validity.valid
  generate.textContent = busy ? '正在生成…' : '生成试听'
  setup.setAttribute('aria-busy', String(busy))
}

function setFiles(files, slot = null) {
  if (busy || !files.length) return
  if (files.length > 2) {
    showStatus('一次请选择两首歌。', true)
    return
  }
  let added
  try {
    added = Array.from(files, (file) => ({
      name: file.name,
      path: window.mixLab.pathForFile(file)
    }))
  } catch {
    showStatus('无法读取文件路径，请从文件管理器拖入本地音频。', true)
    return
  }
  if (added.some(({ path }) => !path)) {
    showStatus('请从文件管理器拖入本地音频。', true)
    return
  }
  if (added.length === 2) tracks = added
  else tracks[slot ?? (tracks[0] && !tracks[1] ? 1 : 0)] = added[0]
  clearResults()
  showStatus('')
  updateInputs()
}

function chooseFiles(slot) {
  pickerSlot = slot
  picker.multiple = slot === null
  picker.click()
}

function candidateName(candidate) {
  const name = strategyNames[candidate.strategy] ?? candidate.strategy
  if (candidate.fixedTiming) return `${name} · 同点`
  return candidate.bassReduction ? `${name} · 低频缓和` : name
}

function showScore(candidate) {
  const estimate = find('#score-estimate')
  estimate.hidden = !candidate.breakdown
  if (estimate.hidden) return
  find('#score-total').textContent = `${candidate.score.toFixed(2)} / 100`
  const baselineScore = report.candidates[baselineIndex]?.score
  const difference = candidate.score - baselineScore
  const compared =
    activeIndex !== baselineIndex && Number.isFinite(difference)
      ? ` · 较原样接续 ${difference >= 0 ? '+' : '−'}${Math.abs(difference).toFixed(2)}`
      : ''
  find('#score-summary').textContent = `合计扣分 ${(100 - candidate.score).toFixed(2)}${compared}`
  find('#score-breakdown').replaceChildren(
    ...candidate.breakdown.map(({ factor, risk, deduction, maxDeduction }) => {
      const row = document.createElement('tr')
      const heading = document.createElement('th')
      heading.scope = 'row'
      heading.textContent =
        factor === 'rhythm' && candidate.strategy === 'gapless' ? '切点突变' : riskNames[factor]
      const riskCell = document.createElement('td')
      riskCell.textContent = risk === null ? '无数据' : `${(risk * 100).toFixed(1)}%`
      const points = document.createElement('td')
      points.textContent = `${deduction === null ? '—' : deduction.toFixed(2)} / ${maxDeduction.toFixed(1)}`
      if (risk === null) row.classList.add('unknown-risk')
      row.append(heading, riskCell, points)
      return row
    })
  )
}

function showMeasurements(measurements) {
  const candidate = report?.candidates[activeIndex]
  const toDb = (value) => (value == null ? '—' : `${value.toFixed(2)} dBFS`)
  find('#measurement-peak').textContent = toDb(measurements?.peakDbfs)
  find('#measurement-rms').textContent = toDb(measurements?.handoffRmsDbfs)
  find('#measurement-quiet').textContent =
    measurements?.quietSeconds == null ? '—' : `${measurements.quietSeconds.toFixed(2)} 秒`
  find('#measurement-guard').textContent = candidate?.guardedFrames
    ? `${candidate.guardedFrames} 帧 · ${candidate.maxReductionDb.toFixed(2)} dB`
    : candidate
      ? '0 帧'
      : '—'
}

function updateComparison() {
  const choices = report.candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ index }) => index !== activeIndex)
  find('#baseline-card').hidden = !choices.length
  if (!choices.length) {
    clearPlayer(baseline)
    loadedComparison = -1
    return
  }
  if (!choices.some(({ index }) => index === comparisonIndex))
    comparisonIndex =
      choices.find(({ index }) => index === baselineIndex)?.index ?? choices[0].index
  comparisonTarget.replaceChildren(
    ...choices.map(({ candidate, index }) => new Option(candidateName(candidate), String(index)))
  )
  comparisonTarget.value = String(comparisonIndex)
  baseline.pause()
  if (loadedComparison !== comparisonIndex) {
    loadedComparison = comparisonIndex
    void loadPlayer(baseline, comparisonIndex)
  }
}

function selectCandidate(index) {
  if (!report?.candidates[index] || index === activeIndex) return
  activeIndex = index
  const candidate = report.candidates[index]
  const details = [
    candidate.overlap ? `重叠 ${candidate.overlap.toFixed(2)} 秒` : '无重叠',
    `时长 ${candidate.seconds.toFixed(1)} 秒`
  ]
  if (candidate.incomingStart) details.push(`从新歌 ${candidate.incomingStart.toFixed(2)} 秒接入`)
  if (candidate.fixedTiming) details.push('切入点和重叠时长与原版相同')
  if (candidate.outgoingTrim) details.push(`略过尾部 ${candidate.outgoingTrim.toFixed(2)} 秒`)
  if (candidate.guardedFrames) {
    const reduction =
      candidate.maxReductionDb > 0 ? `（最多 ${candidate.maxReductionDb.toFixed(2)} dB）` : ''
    details.push(`峰值保护 ${candidate.guardedFrames} 帧${reduction}`)
  } else if (candidate.risk?.peak > 0.1) details.push('预估峰值偏高')
  if (candidate.risk?.continuity >= 0.25) details.push('交接处有明显低能量段')
  if (candidate.nativeMode === 'fixed') details.push('原生回退至固定淡化')
  if (candidate.nativeMode === 'gapless') details.push('原生回退至无缝接续')
  find('#active-label').textContent =
    index === report.selectedIndex ? '推荐试听' : candidate.nativeMode ? '原生对照' : '当前试听'
  find('#active-title').textContent = candidateName(candidate)
  find('#active-details').textContent = details.join(' · ')
  showScore(candidate)
  showMeasurements()
  charts.reset()
  for (const button of document.querySelectorAll('.candidates button[data-index]')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.index) === index))
  }
  updateComparison()
  void loadPlayer(current, index)
}

function candidateRow(candidate, index) {
  const item = document.createElement('li')
  const button = document.createElement('button')
  const name = document.createElement('span')
  const value = document.createElement('span')
  button.type = 'button'
  button.dataset.index = String(index)
  name.textContent = candidateName(candidate)
  if (index === report.selectedIndex) {
    const recommended = document.createElement('small')
    recommended.textContent = '推荐'
    name.append(recommended)
  }
  value.className = 'candidate-score'
  value.textContent = candidate.score === undefined ? '实测' : candidate.score.toFixed(1)
  button.append(name, value)
  button.addEventListener('click', () => selectCandidate(index))
  item.append(button)
  return item
}

function showResults(evaluation) {
  report = evaluation
  baselineIndex = report.candidates.findIndex((candidate) => candidate.strategy === 'gapless')
  const score = (value) => (value ? `${Math.round(value.score * 100)} / 100` : '暂无数据')
  find('#compatibility').textContent =
    `整曲兼容性 ${score(report.trackCompatibility)} · 过渡段兼容性 ${score(report.boundaryCompatibility)}`
  const { reason, improvedRisks } = report.decision
  const reasonText = {
    'only-candidate': '当前条件只生成了原样接续。',
    'less-processing-in-near-tie': '候选得分接近，推荐处理幅度较小的方案。',
    'lower-weighted-risk': '推荐综合风险较低的方案。'
  }
  find('#decision').textContent =
    (reasonText[reason] ?? '') +
    (improvedRisks.length
      ? `主要改善 ${improvedRisks.map((risk) => riskNames[risk]).join('、')}。`
      : '')
  list.replaceChildren(
    ...report.candidates.flatMap((candidate, index) =>
      candidate.nativeMode ? [] : [candidateRow(candidate, index)]
    )
  )
  const unavailableText = {
    'missing-runtime': '请在播放器安装 Auto Mix 人声分轨组件',
    'no-stem-region': '原生路线未提供可用的人声分轨区间',
    failed: '渲染失败，可悬停查看原因'
  }
  find('#original-comparisons').hidden = !report.original.length
  originalList.replaceChildren(
    ...report.original.map(({ variant, fixedTiming, index, unavailable, detail }) => {
      if (index !== undefined) return candidateRow(report.candidates[index], index)
      const item = document.createElement('li')
      item.className = 'unavailable-candidate'
      const explanation = document.createElement('p')
      explanation.textContent = unavailableText[unavailable] ?? '暂无试听'
      item.append(candidateName({ strategy: variant, fixedTiming }), explanation)
      if (detail) item.title = detail
      return item
    })
  )
  results.hidden = false
  selectCandidate(report.selectedIndex)
}

chooseBoth.addEventListener('click', () => chooseFiles(null))
slots.forEach((slot, index) => slot.addEventListener('click', () => chooseFiles(index)))
picker.addEventListener('change', () => {
  setFiles(picker.files, pickerSlot)
  picker.value = ''
  pickerSlot = null
})
swap.addEventListener('click', () => {
  tracks.reverse()
  clearResults()
  showStatus('')
  updateInputs()
})
overlap.addEventListener('input', updateInputs)
comparisonTarget.addEventListener('change', () => {
  comparisonIndex = Number(comparisonTarget.value)
  updateComparison()
})
setup.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (busy || !tracks.every(Boolean) || !overlap.reportValidity()) return
  busy = true
  clearResults()
  showStatus(
    compareVocals.value !== 'off'
      ? '正在生成候选和原生对照。首次本地分轨可能需要较长时间…'
      : '正在分析两首歌，并用原生引擎生成试听…'
  )
  updateInputs()
  try {
    const evaluation = await window.mixLab.evaluate(
      tracks.map(({ path }) => path),
      overlap.valueAsNumber,
      compareVocals.value
    )
    showResults(evaluation)
    showStatus('')
  } catch (error) {
    showStatus(errorText(error), true)
  } finally {
    busy = false
    updateInputs()
  }
})

window.addEventListener('dragover', (event) => {
  if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
  dropArea.classList.toggle('dragging', !busy)
})
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) dropArea.classList.remove('dragging')
})
window.addEventListener('drop', (event) => {
  event.preventDefault()
  dropArea.classList.remove('dragging')
  const slot = event.target.closest?.('[data-slot]')
  setFiles(event.dataTransfer?.files ?? [], slot ? Number(slot.dataset.slot) : null)
})

for (const player of players) {
  player.addEventListener('play', () =>
    players.filter((other) => other !== player).forEach((other) => other.pause())
  )
  player.addEventListener('error', () => showStatus('无法播放这段 WAV，请重新生成。', true))
}
find('#show-output').addEventListener('click', async () => {
  try {
    await window.mixLab.showOutput()
  } catch (error) {
    showStatus(errorText(error), true)
  }
})
find('#show-analysis').addEventListener('click', (event) => {
  const analysis = find('#analysis')
  analysis.scrollIntoView({ block: 'start' })
  if (event.detail === 0) analysis.focus({ preventScroll: true })
})
window.addEventListener('pagehide', () => players.forEach(clearPlayer))
updateInputs()
