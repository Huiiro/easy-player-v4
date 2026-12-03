/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- Electron CommonJS development tool. */
const { app, BrowserWindow, ipcMain, shell } = require('electron')
const { execFile } = require('node:child_process')
const { readFile, stat } = require('node:fs/promises')
const { dirname, isAbsolute, join, relative, resolve } = require('node:path')
const { promisify } = require('node:util')
const { build } = require('esbuild')

const execute = promisify(execFile)
const root = resolve(__dirname, '../../..')
const previewRoot = join(root, 'build', 'mix-previews')
let window
let activeJob
let previews = []
let previewAnalyzer
const signalCache = new WeakMap()

function loadAnalyzer() {
  previewAnalyzer ??= build({
    absWorkingDir: root,
    entryPoints: ['packages/auto-mix-core/src/previewAnalysis.ts'],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm'
  }).then(
    ({ outputFiles }) =>
      import(
        'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
      )
  )
  return previewAnalyzer
}

function requireWindow(event) {
  if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('试听窗口不可用。')
  }
}

function previewFile(path) {
  const within = relative(previewRoot, path)
  return Boolean(within) && !isAbsolute(within) && within.split(/[\\/]/)[0] !== '..'
}

ipcMain.handle('mix-lab:evaluate', async (event, paths, maxOverlap, vocalTiming) => {
  requireWindow(event)
  if (activeJob) throw new Error('正在生成，请稍候。')
  if (
    !Array.isArray(paths) ||
    paths.length !== 2 ||
    paths.some((path) => typeof path !== 'string' || !isAbsolute(path) || /[\r\n\0]/.test(path)) ||
    !Number.isFinite(maxOverlap) ||
    maxOverlap < 0 ||
    maxOverlap > 12 ||
    !['fixed', 'automatic', 'off'].includes(vocalTiming)
  ) {
    throw new Error('请选择两首本地音频，重叠上限可设为 0 至 12 秒。')
  }

  const job = new AbortController()
  activeJob = job
  previews = []
  try {
    const files = await Promise.all(paths.map((path) => stat(path).catch(() => null)))
    if (files.some((file) => !file?.isFile())) throw new Error('找不到所选音频文件。')
    const { stdout } = await execute(
      process.execPath,
      [
        join(root, 'scripts', 'dev', 'auto-mix-evaluate.mjs'),
        ...paths,
        '--max-overlap',
        String(maxOverlap),
        '--preview-dir',
        previewRoot,
        '--compare-original',
        ...(vocalTiming !== 'off' ? ['--compare-vocals'] : []),
        ...(vocalTiming === 'fixed' ? ['--fixed-vocal-timing'] : []),
        '--json'
      ],
      {
        cwd: root,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        signal: job.signal,
        maxBuffer: 2 * 1024 * 1024,
        timeout: vocalTiming === 'off' ? 90_000 : 300_000,
        windowsHide: true
      }
    ).catch((error) => {
      const details = error.stderr?.trim().split(/\r?\n/).at(-1)
      if (details?.includes('Build auto_mix_test')) {
        throw new Error('找不到原生试听组件。请先构建 auto_mix_test，再重新生成。')
      }
      if (error.killed) throw new Error('生成超时。请尝试其他音频文件。')
      throw new Error(details ? `生成失败。\n${details}` : '生成失败，请检查音频能否正常播放。')
    })
    const report = JSON.parse(stdout)
    const comparisons = report.comparisons ?? []
    const comparisonAudio = comparisons.flatMap((item) => (item.preview ? [item.preview] : []))
    if (
      !Array.isArray(report.previews) ||
      report.previews.length !== report.ranked.length ||
      ![...report.previews, ...comparisonAudio].every(
        (preview) => isAbsolute(preview.path) && previewFile(preview.path)
      )
    ) {
      throw new Error('原生引擎未返回完整的试听结果。')
    }
    previews = [...report.previews]
    const candidates = report.ranked.map(({ plan, score, risk, breakdown }, index) => ({
      strategy: plan.strategy,
      bassReduction: plan.bassReduction,
      overlap: plan.overlap,
      incomingStart: plan.incomingStart,
      outgoingTrim: plan.outgoingTrim,
      score,
      risk,
      breakdown,
      seconds: previews[index].seconds,
      guardedFrames: previews[index].guardedFrames,
      maxReductionDb: previews[index].maxReductionDb,
      transitionStartSeconds: previews[index].transitionStartSeconds,
      handoffSeconds: previews[index].handoffSeconds
    }))
    const original = comparisons.map(({ variant, preview, fixedTiming, unavailable, detail }) => {
      if (!preview) return { variant, fixedTiming, unavailable, detail }
      const index = previews.length
      previews.push(preview)
      candidates.push({
        strategy: variant,
        fixedTiming,
        overlap: preview.handoffSeconds - preview.transitionStartSeconds,
        incomingStart: preview.incomingStart,
        outgoingTrim: preview.outgoingTrim,
        nativeMode: preview.mode,
        seconds: preview.seconds,
        guardedFrames: preview.guardedFrames,
        maxReductionDb: preview.maxReductionDb,
        transitionStartSeconds: preview.transitionStartSeconds,
        handoffSeconds: preview.handoffSeconds
      })
      return { variant, fixedTiming, index }
    })
    return {
      selectedIndex: report.selectedIndex,
      trackCompatibility: report.trackCompatibility,
      boundaryCompatibility: report.boundaryCompatibility,
      decision: report.decision,
      candidates,
      original
    }
  } finally {
    activeJob = undefined
  }
})

ipcMain.handle('mix-lab:preview', async (event, index, withSignal) => {
  requireWindow(event)
  if (!Number.isInteger(index) || !previews[index]) throw new Error('试听结果已失效，请重新生成。')
  const preview = previews[index]
  const bytes = new Uint8Array(await readFile(preview.path))
  if (withSignal !== true) return { bytes }
  let signal = signalCache.get(preview)
  if (!signal) {
    try {
      signal = (await loadAnalyzer()).analyzePreview(bytes, preview.handoffSeconds)
      signalCache.set(preview, signal)
    } catch {
      return { bytes }
    }
  }
  return { bytes, signal }
})

ipcMain.handle('mix-lab:show-output', async (event) => {
  requireWindow(event)
  if (!previews.length) return
  const error = await shell.openPath(dirname(previews[0].path))
  if (error) throw new Error(error)
})

app.whenReady().then(() => {
  window = new BrowserWindow({
    title: 'Auto Mix 试听评估',
    width: 1010,
    height: 790,
    minWidth: 640,
    minHeight: 520,
    backgroundColor: '#14191c',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.on('closed', () => {
    window = undefined
    activeJob?.abort()
  })
  void window.loadFile(join(__dirname, 'index.html'))
})
app.on('window-all-closed', () => app.quit())
