/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

if (process.platform !== 'win32') process.exit(0)
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-taskbar-preview-'))
  try {
    const result = spawnSync(require('electron'), [__filename], {
      env: { ...process.env, EASY_PLAYER_DATA_DIR: profile },
      timeout: 25000,
      stdio: 'inherit'
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  return
}

const { app, BrowserWindow } = require('electron')
const sharp = require('sharp')
const application = path.resolve('out/main/index.js')
assert.ok(
  fs.existsSync(application),
  'Run npm run build:nocheck before testing the taskbar preview'
)
assert.ok(process.env.EASY_PLAYER_DATA_DIR, 'The preview test requires an isolated app profile')
delete process.env.ELECTRON_RENDERER_URL

const native = require(path.resolve('build/native-addon/easy_player_window_preview.node'))
const configure = native.configureWindowPreview
const draw = native.drawWindowPreview
const updates = []
const images = []
const messages = new Map()
native.configureWindowPreview = (window, enabled) => {
  const result = configure(window, enabled)
  updates.push({ enabled, result })
  return result
}
native.drawWindowPreview = (window, pixels, width, height, live) => {
  const result = draw(window, pixels, width, height, live)
  const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
  images.push({ result, width, height, live, color: [...pixels.subarray(offset, offset + 4)] })
  return result
}
app.on('browser-window-created', (_event, window) => {
  const hook = window.hookWindowMessage.bind(window)
  window.hookWindowMessage = (message, callback) => {
    messages.set(message, callback)
    hook(message, callback)
  }
})
require(application)

async function until(read, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await read()
    if (result) return result
    await wait(100)
  }
  assert.fail('Timed out waiting for ' + description)
}

function thumbnail() {
  const bounds = Buffer.alloc(8)
  bounds.writeUInt32LE((320 << 16) | 180)
  messages.get(0x0323)(Buffer.alloc(8), bounds)
  const image = images.at(-1)
  assert.equal(image.live, false)
  assert.equal(image.width, 180)
  assert.equal(image.height, 180)
  return image
}

async function peek() {
  const previous = images.length
  messages.get(0x0326)()
  const image = await until(
    () => images.slice(previous).find((candidate) => candidate.live),
    'Peek bitmap'
  )
  assert.ok(image.result, 'DWM accepts the full-size Peek bitmap')
  assert.ok(image.width > 320 && image.height > 180)
  return image
}

async function paintWindow(window, color) {
  const rgb = 'rgb(' + color.join(',') + ')'
  await window.webContents.executeJavaScript(
    '(' +
      ((background) => {
        let probe = document.getElementById('taskbar-preview-test-color')
        if (!probe) {
          probe = document.createElement('div')
          probe.id = 'taskbar-preview-test-color'
          document.body.append(probe)
        }
        probe.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:' + background
        return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      }).toString() +
      ')(' +
      JSON.stringify(rgb) +
      ')'
  )
}

app.whenReady().then(async () => {
  try {
    const window = await until(
      () =>
        BrowserWindow.getAllWindows().find(
          (candidate) =>
            candidate.webContents.getURL().includes('index.html') &&
            candidate.isVisible() &&
            candidate.getOpacity() === 1
        ),
      'player window'
    )
    await until(() => updates.at(-1)?.result, 'default cover')
    await until(
      () =>
        window.webContents.executeJavaScript(
          "document.documentElement.dataset.windowReady === 'true'"
        ),
      'renderer startup'
    )

    const coverPath = path.join(process.env.EASY_PLAYER_DATA_DIR, 'preview-cover.png')
    await sharp({ create: { width: 200, height: 200, channels: 3, background: '#c74026' } })
      .png()
      .toFile(coverPath)
    const coverPixel = [38, 64, 199, 255]
    const previous = updates.length
    await window.webContents.executeJavaScript(`{
      const pinia = document.getElementById('app').__vue_app__.config.globalProperties.$pinia;
      const player = pinia._s.get('player');
      const cover = ${JSON.stringify(coverPath)};
      player.queue = [{ id: 1, title: 'Taskbar Preview Test', audio: cover, cover, songStatus: 1 }];
      player.currentQueueIndex = 0;
      player.currentFile = cover;
    }`)
    await until(() => window.getTitle() === 'Taskbar Preview Test', 'taskbar song title')
    await until(() => updates.length > previous && updates.at(-1)?.result, 'song cover')

    await paintWindow(window, [18, 213, 141])
    assert.deepEqual(thumbnail().color, coverPixel, 'the taskbar thumbnail shows the song cover')
    assert.deepEqual(
      (await peek()).color,
      [141, 213, 18, 255],
      'desktop Peek shows the current window'
    )
    await paintWindow(window, [29, 94, 220])
    assert.deepEqual(
      (await peek()).color,
      [220, 94, 29, 255],
      'visible Peek refreshes after the window changes'
    )

    await paintWindow(window, [31, 145, 67])
    window.minimize()
    await until(() => window.isMinimized(), 'minimized player window')
    await wait(350)
    assert.deepEqual(thumbnail().color, coverPixel, 'minimizing preserves the thumbnail artwork')
    assert.deepEqual(
      (await peek()).color,
      [67, 145, 31, 255],
      'minimized Peek shows a snapshot of the player window'
    )

    window.restore()
    await until(() => !window.isMinimized(), 'restored player window')
    await paintWindow(window, [104, 42, 82])
    assert.deepEqual(thumbnail().color, coverPixel, 'restoring preserves the thumbnail artwork')
    assert.deepEqual(
      (await peek()).color,
      [82, 42, 104, 255],
      'restored Peek shows the current window'
    )

    console.log(
      'Windows taskbar preview verified cover artwork and player content when visible, minimized and restored.'
    )
    app.quit()
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
