declare const __APP_BUILD__: string

import { setMainLocale, t } from './i18n'
import { SHORTCUT_ACTIONS, type ShortcutAction } from '../shared/shortcuts'
import { logError, logOperation, logParams, logUrl } from './service/operationLogger'
import { performance } from 'node:perf_hooks'
import { isPlaybackOnly, onPlaybackModeChanged } from './service/playbackMode'
import {
  app,
  shell,
  BrowserWindow,
  globalShortcut,
  Menu,
  ipcMain,
  net,
  nativeImage,
  protocol,
  screen,
  Tray
} from 'electron'
import { createReadStream, existsSync, promises as fs } from 'node:fs'
import { Readable } from 'node:stream'
import { release as osRelease } from 'node:os'
import { randomUUID } from 'node:crypto'
import { basename, extname, isAbsolute, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AudioEngineManager } from './audioEngine'
import { registerIpcHandlers } from './ipc/audioIpcHandlers'
import { closeDatabase, initDatabase } from './database'
import { startSearchIndexService } from './search/searchIndexService'
import { startAudioFeatureService } from './recommendation/audioFeatureService'
import { registerDatabaseIpcHandlers } from './ipc/databaseIpcHandlers'
import { getAppSetting, getSong, migrateSourceSecrets, setAppSetting } from './database/repository'
import {
  flushCompatiblePlaybackSession,
  prepareCompatiblePlaybackSession
} from './database/repository/settings'
import { registerScanIpcHandlers } from './ipc/scanIpcHandlers'
import {
  registerDuplicateFileIpcHandlers,
  stopDuplicateScans,
  restoreDuplicateScanTask
} from './ipc/duplicateFileIpcHandlers'
import { stopLibraryAutoImport } from './service/libraryAutoImport'
import { registerLyricsIpcHandlers } from './ipc/lyricsIpcHandlers'
import { registerFontIpcHandlers } from './ipc/fontIpcHandlers'
import { registerThemeIpcHandlers } from './ipc/themeIpcHandlers'
import { resolveThemeResource } from './service/themePackageService'
import { themeResourceResponse } from './plugins/themeProtocol'
import { registerSourceCallIpcHandlers } from './ipc/sourceCallIpcHandlers'
import { registerPluginIpcHandlers } from './ipc/pluginIpcHandlers'
import { initializePluginProxy } from './plugins/proxy'
import { shutdownPlugins } from './plugins/runtime'
import { registerNetworkSourceIpcHandlers } from './ipc/networkSourceIpcHandlers'
import { registerMetadataIpcHandlers } from './ipc/metadataIpcHandlers'
import { registerFileIpcHandlers } from './ipc/fileIpcHandlers'
import {
  backgroundImageType,
  pruneBackgroundMedia,
  restoreBackgroundCompatibility,
  resolveBackgroundMedia
} from './service/backgroundMedia'
import { registerDownloadIpcHandlers } from './ipc/downloadIpcHandlers'
import { cacheRemoteSong } from './service/remoteSourceService'
import { registerRemoteSourceIpcHandlers } from './ipc/remoteSourceIpcHandlers'
import {
  checkForUpdates,
  downloadUpdate,
  getUpdateStatus,
  initializeUpdater,
  quitAndInstallUpdate
} from './service/updateService'
import {
  getBaseDir,
  setMainDirectory,
  createDir,
  getCoverPath,
  getFontPath,
  getIconPath,
  getTrayIconPath,
  getTaskbarHelperPath,
  getResourcePath,
  getDockIconPath,
  getPreloadPath,
  getRendererPath,
  getLyricTimelinePath,
  getBundledFfmpegPath,
  getRecommendationAudioWorkerPath
} from './utils/pathUtils'
import { createTaskbarPlaybackControls } from './service/taskbarPlaybackService'
import { createThumbnailPlaybackControls } from './service/thumbnailPlaybackService'
import { createTaskbarWindowPreview } from './service/taskbarWindowPreview'
import { createSystemMediaControls } from './service/systemMediaControlsService'
import { createPlaybackCommandService } from './service/playbackCommandService'
import { beginApplicationShutdown, onApplicationShutdown } from './service/applicationShutdown'
import type { SystemMediaPlaybackState } from '../shared/systemMediaControls'
import { createWindowMaterialManager } from './service/windowMaterialService'
import { createWindowPresentation, revealPaintedWindow } from './service/windowPresentation'
import { Logger } from './service/loggerService'
import sharp from 'sharp'
import {
  queueAudioFiles,
  queueSecondInstanceAudioFiles,
  registerFileAssociationHandlers,
  resetAudioFileDelivery
} from './service/fileAssociationService'

// Set this before Electron creates the macOS application menu. In development
// the executable is Electron.app, but the visible app/menu name is ours.
setMainDirectory(__dirname)
if (!createDir()) throw new Error('Unable to initialize EasyPlayer data directory')
app.setPath('userData', getBaseDir())
app.setName('EasyPlayer')
process.title = 'EasyPlayer'

/**
 * macOS cannot create a tray image from Windows `.ico` files, and Electron's
 * Tray API does not reliably decode SVG paths. Keep ICO for Windows and use
 * the PNG generated from the project SVG for macOS.
 */
const icon = getIconPath(app.isPackaged)
const trayIcon = getTrayIconPath(app.isPackaged)
const dockIcon = getDockIconPath(app.isPackaged)

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'easy-player-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
])

let mainWindow: BrowserWindow | null = null
let searchIndexService: ReturnType<typeof startSearchIndexService> | undefined
let audioFeatureService: ReturnType<typeof startAudioFeatureService> | undefined
let normalRouteHash = ''
let miniWindow: BrowserWindow | null = null
let desktopLyricsWindow: BrowserWindow | null = null
let desktopLyricsBoundsTimer: ReturnType<typeof setTimeout> | undefined
onPlaybackModeChanged((enabled) => {
  // Drop cached libvips operations when leaving the artwork-heavy renderer.
  sharp.cache(!enabled)
  if (!enabled) return
  miniWindow?.destroy()
  desktopLyricsWindow?.destroy()
})
let audioEngine: AudioEngineManager | null = null
let flushPlaybackCheckpoint: (() => void) | undefined
let tray: Tray | null = null
let trayMenu: Menu | null = null
let trayTrack = { title: '', artist: '', album: '', isPlaying: false }
let isQuitting = false
let configuredGlobalShortcuts: Partial<Record<ShortcutAction, string>> = {}
let trafficLightPositionTimer: ReturnType<typeof setTimeout> | undefined

const taskbarPlayback = createTaskbarPlaybackControls({
  platform: process.platform,
  command: getTaskbarHelperPath(app.isPackaged),
  onAction: sendTrayAction
})

const thumbnailPlayback = createThumbnailPlaybackControls({
  platform: process.platform,
  window: () => mainWindow,
  iconsDirectory: getResourcePath(app.isPackaged, 'icons', 'thumbnail'),
  onAction: sendTrayAction
})
const taskbarPreview = createTaskbarWindowPreview({
  platform: process.platform,
  fallbackCover: getResourcePath(app.isPackaged, 'icons', 'easy-player.png')
})

const systemMediaCommands = createPlaybackCommandService(() => mainWindow)
const systemMedia = createSystemMediaControls({
  platform: process.platform,
  fallbackCover: getResourcePath(app.isPackaged, 'icons', 'easy-player.png'),
  readEnabled: () => getAppSetting('system.smtc-enabled'),
  writeEnabled: (value) => setAppSetting('system.smtc-enabled', value),
  onAction: (action) => {
    void systemMediaCommands.execute(action).then((success) => {
      if (!success) Logger.debug('[SMTC] Playback command was not applied', { action })
    })
  }
})

const TRAFFIC_LIGHT_POSITION = { x: 16, y: 14 }

const windowMaterials = createWindowMaterialManager({
  platform: process.platform,
  release: osRelease(),
  read: getAppSetting,
  write: setAppSetting,
  window: () => mainWindow
})

function setPlayerWindowControlsVisible(visible: boolean): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (process.platform !== 'darwin') return

  if (trafficLightPositionTimer) {
    clearTimeout(trafficLightPositionTimer)
    trafficLightPositionTimer = undefined
  }

  mainWindow.setWindowButtonVisibility(visible)
  if (!visible) return

  // AppKit can recalculate the traffic-light origin while the player panel is
  // still finishing its leave transition. Reapply the intended position now
  // and once more after that transition settles.
  mainWindow.setWindowButtonPosition(TRAFFIC_LIGHT_POSITION)
  trafficLightPositionTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.setWindowButtonPosition(TRAFFIC_LIGHT_POSITION)
    trafficLightPositionTimer = undefined
  }, 300)
}

const windowPresentations = new WeakMap<
  BrowserWindow,
  ReturnType<typeof createWindowPresentation>
>()

function prepareWindow(
  window: BrowserWindow,
  present: () => void | Promise<void>,
  showStartupScreen = false
): ReturnType<typeof createWindowPresentation> {
  const presentation = createWindowPresentation(window, present, true, showStartupScreen)
  windowPresentations.set(window, presentation)
  return presentation
}

ipcMain.on('window:ready', (event) => {
  if (event.senderFrame !== event.sender.mainFrame) return
  const window = BrowserWindow.fromWebContents(event.sender)
  if (window) windowPresentations.get(window)?.rendererReady()
})

ipcMain.handle('window:startup-ready', (event) => {
  if (event.senderFrame !== event.sender.mainFrame) return false
  const window = BrowserWindow.fromWebContents(event.sender)
  return window ? (windowPresentations.get(window)?.startupReady() ?? false) : false
})

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  windowPresentations.get(mainWindow)?.show()
}

async function quitApplication(): Promise<void> {
  if (isQuitting) return
  Logger.info('[Main] quit requested', { audioLoaded: audioEngine?.loaded === true })
  isQuitting = true
  beginApplicationShutdown()
  flushPlaybackCheckpoint?.()
  // Explicit app.exit bypasses will-quit. Stop DB users before async native cleanup
  // can yield to a pending search worker result or a library watcher callback.
  searchIndexService?.stop()
  const audioFeatureCleanup = audioFeatureService?.stop().catch((reason) => {
    Logger.warn('[Recommendations] Audio feature cleanup failed', reason)
  })
  stopLibraryAutoImport()
  stopDuplicateScans()
  shutdownPlugins()
  audioEngine?.stop()
  audioEngine?.flushDspSettings()
  saveDesktopLyricsWindowState()
  if (mainWindow && !mainWindow.isDestroyed()) saveWindowState(mainWindow)
  clearTimeout(desktopLyricsBoundsTimer)
  desktopLyricsBoundsTimer = undefined
  globalShortcut.unregisterAll()
  taskbarPlayback.dispose()
  thumbnailPlayback.dispose()
  taskbarPreview.dispose()
  systemMediaCommands.dispose()
  await Promise.all([
    audioFeatureCleanup,
    systemMedia.dispose().catch((reason) => Logger.warn('[SMTC] Cleanup failed', reason)),
    audioEngine?.shutdown().catch((reason) => Logger.warn('[Audio] Cleanup failed', reason))
  ])
  tray?.destroy()
  tray = null
  await pruneBackgroundMedia().catch(() => {
    Logger.warn('[Appearance] could not clean up unused background files')
  })
  try {
    flushCompatiblePlaybackSession()
  } catch (error) {
    Logger.warn('[Playback] could not flush the compatible session', logError(error))
  }
  closeDatabase()
  // Do not let a hidden close-to-tray window intercept this explicit user
  // request. `app.exit` is intentional here; cleanup was completed above.
  app.exit(0)
}

function sendTrayAction(action: 'previous' | 'toggle' | 'next'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('tray:action', action)
}

// Forward file launches to the existing player, including while it is still starting.
const audioLaunchRequest = {
  args: process.argv.slice(app.isPackaged ? 1 : 2),
  workingDirectory: process.cwd()
}
if (!app.requestSingleInstanceLock(audioLaunchRequest)) {
  app.quit()
} else {
  queueAudioFiles(audioLaunchRequest.args, audioLaunchRequest.workingDirectory)
  app.on('second-instance', (_event, argv, workingDirectory, additionalData) => {
    queueSecondInstanceAudioFiles(argv, workingDirectory, additionalData)
    showMainWindow()
  })
}

function updateTrayMenu(): void {
  if (!tray) return
  const trackLabel = trayTrack.title || t('trayNoTrack')
  const artistLabel = trayTrack.artist || 'EasyPlayer'
  const tooltip = trayTrack.title
    ? `${trayTrack.title}${trayTrack.artist ? ` — ${trayTrack.artist}` : ''}`
    : `EasyPlayer — ${t('trayNoTrack')}`
  tray.setToolTip(tooltip)
  if (process.platform === 'darwin') {
    // Keep the macOS menu-bar item compact; track details remain available in
    // the tooltip and context menu.
    tray.setTitle('')
  }
  trayMenu = Menu.buildFromTemplate([
    { label: trackLabel, enabled: false },
    { label: artistLabel, enabled: false },
    { type: 'separator' },
    { label: t('trayPrevious'), click: () => sendTrayAction('previous') },
    {
      label: trayTrack.isPlaying ? t('trayPause') : t('trayPlay'),
      click: () => sendTrayAction('toggle')
    },
    { label: t('trayNext'), click: () => sendTrayAction('next') },
    { type: 'separator' },
    {
      label: t('trayShowWindow'),
      click: showMainWindow
    },
    { type: 'separator' },
    {
      label: t('trayQuit'),
      click: quitApplication
    }
  ])
  // macOS menu-bar items use their assigned menu for both normal and
  // secondary clicks. This avoids Electron's fallback status-item menu.
  tray.setContextMenu(trayMenu)
}
function createTray(): void {
  if (tray) return
  if (!existsSync(trayIcon)) {
    Logger.warn(`[Tray] Icon not found; tray is disabled: ${trayIcon}`)
    return
  }
  tray = new Tray(trayIcon)
  // macOS uses the assigned custom menu for normal and secondary clicks.
  if (process.platform !== 'darwin') {
    tray.on('double-click', showMainWindow)
  }
  updateTrayMenu()
}

function registerGlobalShortcuts(shortcuts: Partial<Record<ShortcutAction, string>>): string[] {
  configuredGlobalShortcuts = { ...shortcuts }
  globalShortcut.unregisterAll()
  const failed: string[] = []
  const registeredAccelerators = new Set<string>()
  for (const action of SHORTCUT_ACTIONS) {
    const accelerator = shortcuts[action]?.trim()
    if (!accelerator) continue
    const media = /^(MediaPlayPause|MediaNextTrack|MediaPreviousTrack|MediaStop)$/i.test(
      accelerator
    )
    if (
      process.platform === 'win32' &&
      media &&
      systemMedia.state().available &&
      systemMedia.state().enabled
    ) {
      failed.push(accelerator)
      continue
    }
    const electronAccelerator = accelerator.replace(
      /(^|\+)meta(?=\+|$)/i,
      `$1${process.platform === 'darwin' ? 'Command' : 'Super'}`
    )
    const normalizedAccelerator = electronAccelerator.toLowerCase()
    if (registeredAccelerators.has(normalizedAccelerator)) {
      failed.push(accelerator)
      continue
    }
    const registered = globalShortcut.register(electronAccelerator, () => {
      if (action === 'openSearch') showMainWindow()
      mainWindow?.webContents.send('shortcuts:action', action)
    })
    if (!registered) failed.push(accelerator)
    else registeredAccelerators.add(normalizedAccelerator)
  }
  if (failed.length)
    Logger.warn('[Shortcuts] failed to register shortcuts', { accelerators: failed })
  Logger.debug('[Shortcuts] registration completed', {
    registeredCount: registeredAccelerators.size,
    failedCount: failed.length
  })
  return failed
}

interface WindowState {
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

interface DesktopLyricsWindowState {
  x: number
  y: number
  width: number
  height: number
}

const DESKTOP_LYRICS_MIN_FONT_SIZE = 24
const DESKTOP_LYRICS_MIN_HEIGHT = Math.ceil(DESKTOP_LYRICS_MIN_FONT_SIZE * 2.6 + 74.4)

const defaultWindowState: WindowState = { x: 80, y: 80, width: 1280, height: 780, maximized: false }

function loadWindowState(): WindowState {
  const saved = getAppSetting('window.main')
  if (!saved || typeof saved !== 'object') return defaultWindowState
  const state = saved as Partial<WindowState>
  const width =
    typeof state.width === 'number' ? Math.max(760, state.width) : defaultWindowState.width
  const height =
    typeof state.height === 'number' ? Math.max(520, state.height) : defaultWindowState.height
  const x = typeof state.x === 'number' ? state.x : defaultWindowState.x
  const y = typeof state.y === 'number' ? state.y : defaultWindowState.y
  const visible = screen.getAllDisplays().some((display) => {
    const bounds = display.workArea
    return (
      x + width > bounds.x &&
      x < bounds.x + bounds.width &&
      y + height > bounds.y &&
      y < bounds.y + bounds.height
    )
  })
  return {
    x: visible ? x : defaultWindowState.x,
    y: visible ? y : defaultWindowState.y,
    width,
    height,
    maximized: state.maximized === true
  }
}

function saveWindowState(window: BrowserWindow): void {
  const bounds = window.isMaximized() ? window.getNormalBounds() : window.getBounds()
  setAppSetting('window.main', { ...bounds, maximized: window.isMaximized() })
}

function defaultDesktopLyricsWindowState(): DesktopLyricsWindowState {
  const bounds = screen.getPrimaryDisplay().workArea
  const width = 760
  const height = 170
  return {
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: Math.max(bounds.y, bounds.y + bounds.height - 220),
    width,
    height
  }
}

function loadDesktopLyricsWindowState(): DesktopLyricsWindowState {
  const fallback = defaultDesktopLyricsWindowState()
  const saved = getAppSetting('window.desktop-lyrics')
  if (!saved || typeof saved !== 'object') return fallback

  const state = saved as Partial<DesktopLyricsWindowState>
  if (
    !Number.isFinite(state.x) ||
    !Number.isFinite(state.y) ||
    !Number.isFinite(state.width) ||
    !Number.isFinite(state.height)
  )
    return fallback

  const restored = {
    x: Math.round(state.x as number),
    y: Math.round(state.y as number),
    width: Math.max(420, Math.round(state.width as number)),
    height: Math.max(DESKTOP_LYRICS_MIN_HEIGHT, Math.min(360, Math.round(state.height as number)))
  }
  const visible = screen.getAllDisplays().some((display) => {
    const bounds = display.workArea
    return (
      restored.x + restored.width > bounds.x &&
      restored.x < bounds.x + bounds.width &&
      restored.y + restored.height > bounds.y &&
      restored.y < bounds.y + bounds.height
    )
  })
  return visible ? restored : fallback
}

function saveDesktopLyricsWindowState(): void {
  if (!desktopLyricsWindow || desktopLyricsWindow.isDestroyed()) return
  setAppSetting('window.desktop-lyrics', desktopLyricsWindow.getBounds())
}

function scheduleDesktopLyricsWindowStateSave(): void {
  if (isQuitting) return
  if (desktopLyricsBoundsTimer) clearTimeout(desktopLyricsBoundsTimer)
  desktopLyricsBoundsTimer = setTimeout(() => {
    if (!isQuitting) saveDesktopLyricsWindowState()
    desktopLyricsBoundsTimer = undefined
  }, 200)
}

function registerMediaProtocol(): void {
  protocol.handle('easy-player-media', async (request) => {
    const url = new URL(request.url)
    if (url.hostname === 'plugin-theme') {
      try {
        const { getOfficialPluginPackages } = await import('./plugins/management')
        return themeResourceResponse(url, (id, hash, path) =>
          getOfficialPluginPackages().themeResource(id, hash, path)
        )
      } catch {
        return new Response('Not Found', { status: 404 })
      }
    }
    if (url.hostname === 'theme') {
      try {
        const [, id, ...parts] = url.pathname.split('/')
        const file = await resolveThemeResource(id, parts.join('/'))
        const response = await net.fetch(pathToFileURL(file).toString())
        const headers = new Headers(response.headers)
        headers.set('Access-Control-Allow-Origin', '*')
        return new Response(response.body, { status: response.status, headers })
      } catch {
        return new Response('Not Found', { status: 404 })
      }
    }
    const requestedPath =
      url.hostname === 'background'
        ? resolveBackgroundMedia(url)
        : ['cover', 'cover-thumb', 'font'].includes(url.hostname)
          ? url.searchParams.get('path')
          : null
    if (!requestedPath) return new Response('Not Found', { status: 404 })

    const coverDirectory = url.hostname === 'font' ? getFontPath() : getCoverPath()
    const coverPath = resolve(requestedPath)
    const pathRelativeToCovers = relative(coverDirectory, coverPath)
    if (
      (url.hostname !== 'background' &&
        (pathRelativeToCovers.startsWith('..') || isAbsolute(pathRelativeToCovers))) ||
      !existsSync(coverPath)
    ) {
      return new Response('Not Found', { status: 404 })
    }

    if (url.hostname === 'background') {
      const imageType = backgroundImageType(coverPath)
      if (imageType) {
        const response = await net.fetch(pathToFileURL(coverPath).toString())
        return new Response(response.body, {
          status: response.status,
          headers: {
            'Content-Type': imageType,
            'Access-Control-Allow-Origin': '*',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox; default-src 'none'"
          }
        })
      }
      const { size } = await fs.stat(coverPath)
      const range = request.headers.get('range')
      const match = range?.match(/^bytes=(\d*)-(\d*)$/)
      if (range && !match)
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
      let start = match?.[1] ? Number(match[1]) : 0
      let end = match?.[2] ? Number(match[2]) : size - 1
      if (match && !match[1] && match[2]) {
        start = Math.max(0, size - Number(match[2]))
        end = size - 1
      }
      if (
        start >= size ||
        end < start ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end)
      )
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
      end = Math.min(end, size - 1)
      const headers = {
        'Content-Type': 'video/mp4',
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        ...(match ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {})
      }
      const stream = Readable.toWeb(createReadStream(coverPath, { start, end }))
      return new Response(stream as unknown as ReadableStream<Uint8Array>, {
        status: match ? 206 : 200,
        headers
      })
    }

    const size = Math.min(1024, Math.max(64, Number(url.searchParams.get('size')) || 0))
    if (url.hostname === 'cover-thumb' && size) {
      try {
        const thumbnail = await sharp(coverPath)
          .resize(size, size, { fit: 'cover', withoutEnlargement: true })
          .jpeg({ quality: 78, progressive: true })
          .toBuffer()
        return new Response(thumbnail, {
          headers: {
            'Content-Type': 'image/jpeg',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'Access-Control-Allow-Origin': '*'
          }
        })
      } catch (error) {
        Logger.debug(
          '[Media] thumbnail generation failed; serving original cover',
          { coverPath, size },
          logError(error)
        )
        // Fall back to the original image for uncommon formats or corrupt cache entries.
      }
    }
    const response = await net.fetch(pathToFileURL(coverPath).toString())
    const headers = new Headers(response.headers)
    // The renderer samples cover pixels with Canvas for player-panel colors.
    // `easy-player-media` is a separate origin from the Vite renderer, so the
    // response must opt in to anonymous CORS reads.
    headers.set('Access-Control-Allow-Origin', '*')
    if (url.searchParams.get('full') === '1') headers.set('Cache-Control', 'no-store')
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    })
  })
}

function observeWindow(window: BrowserWindow, kind: string): void {
  const windowId = window.id
  Logger.debug('[Window] created', { kind, windowId, bounds: window.getBounds() })
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt) return
    // Block browser reload accelerators before Chromium or the application menu handles them.
    if (input.key === 'F5' || ((input.control || input.meta) && input.key.toLowerCase() === 'r')) {
      event.preventDefault()
    }
  })
  window.webContents.on('did-finish-load', () =>
    Logger.debug('[Window] renderer loaded', { kind, windowId })
  )
  window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (code === -3) return // A cancelled navigation is expected during replacement loads.
    Logger.error('[Window] renderer load failed', {
      kind,
      windowId,
      code,
      description,
      url: logUrl(url),
      isMainFrame
    })
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    Logger.error('[Window] renderer process gone', {
      kind,
      windowId,
      reason: details.reason,
      exitCode: details.exitCode
    })
  })
  window.on('unresponsive', () => Logger.warn('[Window] renderer unresponsive', { kind, windowId }))
  window.on('closed', () => Logger.debug('[Window] closed', { kind, windowId }))
}

function savedExtremeView(): boolean {
  try {
    const saved = getAppSetting('pinia.ui.preferences.v1')
    return typeof saved === 'string' && JSON.parse(saved).extremePlayback === true
  } catch {
    return false
  }
}

function createWindow(
  extremeView = savedExtremeView(),
  restoredState = loadWindowState(),
  onShown?: () => void
): void {
  const guardStartup = process.platform === 'win32' && !onShown
  // Create the browser window.
  mainWindow = new BrowserWindow({
    x: restoredState.x,
    y: restoredState.y,
    width: restoredState.width,
    height: restoredState.height,
    minWidth: 1280,
    minHeight: 780,
    show: false,
    // Hide the native first-show/maximize surfaces as well as the web contents.
    ...(guardStartup ? { opacity: 0 } : {}),
    // Use renderer-owned caption buttons. Window Controls Overlay retains
    // native hit targets even when hidden, which conflicts with player UI.
    // Both macOS views use hiddenInset and renderer drag regions. Changing the
    // native frame between views changes the content/titlebar bounds on macOS.
    frame: process.platform === 'darwin' ? false : extremeView,
    // Extend the renderer into the native title bar while retaining macOS
    // traffic-light controls. The renderer reserves this area in Header.
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: TRAFFIC_LIGHT_POSITION
        }
      : {}),
    backgroundColor: extremeView ? '#151515' : '#111614',
    ...windowMaterials.creationOptions(extremeView),
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: getPreloadPath(),
      backgroundThrottling: false,
      spellcheck: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  const createdWindow = mainWindow
  thumbnailPlayback.attach(createdWindow)
  taskbarPreview.attach(createdWindow)
  void systemMedia
    .attach(createdWindow)
    .then(() => registerGlobalShortcuts(configuredGlobalShortcuts))
  observeWindow(mainWindow, 'main')
  mainWindow.webContents.on('did-start-navigation', (details) => {
    resetAudioFileDelivery(details.isSameDocument, details.isMainFrame)
  })
  windowMaterials.apply(
    extremeView ? 'none' : windowMaterials.state().material,
    extremeView ? '#151515' : '#111614'
  )

  let firstPresentation = true
  const presentation = prepareWindow(
    createdWindow,
    async () => {
      // On macOS show() can return before the native window emits "show".
      // Keep the outgoing renderer alive until that event, including maximize().
      const revealStartup = firstPresentation && guardStartup
      if (firstPresentation) {
        firstPresentation = false
        if (onShown) createdWindow.once('show', onShown)
        if (restoredState.maximized) createdWindow.maximize()
      }
      createdWindow.show()
      if (revealStartup) {
        await revealPaintedWindow(createdWindow).catch((error) => {
          Logger.warn('[Window] startup repaint failed', { error: String(error) })
        })
      }
      if (!createdWindow.isDestroyed()) createdWindow.focus()
    },
    !onShown
  )
  presentation.show()

  let saveWindowStateTimer: ReturnType<typeof setTimeout> | undefined
  const offWindowShutdown = onApplicationShutdown(() => clearTimeout(saveWindowStateTimer))
  const scheduleWindowStateSave = (): void => {
    if (isQuitting) return
    if (saveWindowStateTimer) clearTimeout(saveWindowStateTimer)
    saveWindowStateTimer = setTimeout(() => {
      saveWindowStateTimer = undefined
      if (!isQuitting && !createdWindow.isDestroyed()) saveWindowState(createdWindow)
    }, 300)
  }
  mainWindow.on('resize', scheduleWindowStateSave)
  mainWindow.on('move', scheduleWindowStateSave)
  mainWindow.on('closed', () => {
    offWindowShutdown()
    if (saveWindowStateTimer) clearTimeout(saveWindowStateTimer)
  })
  mainWindow.on('close', (event) => {
    if (isQuitting) return
    if (!isQuitting && getAppSetting('system.close-to-tray') === true) {
      event.preventDefault()
      mainWindow?.hide()
      updateTrayMenu()
      return
    }
    if (saveWindowStateTimer) clearTimeout(saveWindowStateTimer)
    saveWindowState(createdWindow)
    // The desktop lyric window is independent, so it would otherwise keep
    // the app alive (and leave audio playing) after its owner is closed.
    if (desktopLyricsWindow && !desktopLyricsWindow.isDestroyed()) {
      desktopLyricsWindow.close()
    }
    audioEngine?.stop()
  })

  const sendWindowState = (): void => {
    mainWindow?.webContents.send('window:state', { maximized: mainWindow.isMaximized() })
  }
  mainWindow.on('maximize', sendWindowState)
  mainWindow.on('unmaximize', sendWindowState)

  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      const url = new URL(details.url)
      if (url.protocol === 'https:' || url.protocol === 'http:') void shell.openExternal(url.href)
    } catch {
      // Ignore malformed external navigation requests.
    }
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'F12') return

    event.preventDefault()
    if (mainWindow?.webContents.isDevToolsOpened()) {
      mainWindow.webContents.closeDevTools()
    } else {
      mainWindow?.webContents.openDevTools({ mode: 'detach' })
    }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(
      `${process.env['ELECTRON_RENDERER_URL']}${extremeView ? '/extreme.html' : normalRouteHash}`
    )
  } else {
    mainWindow.loadFile(
      getRendererPath(extremeView),
      !extremeView && normalRouteHash ? { hash: normalRouteHash.slice(1) } : undefined
    )
  }
}

function createMiniPlayerWindow(): BrowserWindow {
  if (miniWindow && !miniWindow.isDestroyed()) return miniWindow
  miniWindow = new BrowserWindow({
    width: 360,
    height: 84,
    minWidth: 360,
    minHeight: 84,
    maxWidth: 360,
    maxHeight: 84,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#111614',
    webPreferences: {
      preload: getPreloadPath(),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  observeWindow(miniWindow, 'mini-player')
  miniWindow.setAlwaysOnTop(true, 'floating')
  const createdWindow = miniWindow
  prepareWindow(createdWindow, () => {
    const hideMainWindow = (): void => mainWindow?.hide()
    if (createdWindow.isVisible()) hideMainWindow()
    else createdWindow.once('show', hideMainWindow)
    createdWindow.show()
    createdWindow.focus()
  })
  miniWindow.on('closed', () => {
    miniWindow = null
    if (!isQuitting && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      showMainWindow()
    }
  })
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void miniWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/#/mini`)
  } else {
    void miniWindow.loadFile(getRendererPath(), { hash: '/mini' })
  }
  return miniWindow
}

function createDesktopLyricsWindow(): BrowserWindow {
  if (desktopLyricsWindow && !desktopLyricsWindow.isDestroyed()) return desktopLyricsWindow
  const savedBounds = loadDesktopLyricsWindowState()
  desktopLyricsWindow = new BrowserWindow({
    ...savedBounds,
    minWidth: 420,
    minHeight: DESKTOP_LYRICS_MIN_HEIGHT,
    maxHeight: 360,
    show: false,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    hasShadow: false,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: getPreloadPath(),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  // `floating` sits below many exclusive/full-screen games. Keep lyrics above
  // that layer; the renderer makes the window click-through by default so it
  // does not steal focus or input from the game.
  observeWindow(desktopLyricsWindow, 'desktop-lyrics')
  desktopLyricsWindow.setAlwaysOnTop(true, 'screen-saver')
  desktopLyricsWindow.setIgnoreMouseEvents(true, { forward: true })
  const createdWindow = desktopLyricsWindow
  prepareWindow(createdWindow, () => createdWindow.showInactive())
  desktopLyricsWindow.on('move', scheduleDesktopLyricsWindowStateSave)
  desktopLyricsWindow.on('close', () => {
    if (desktopLyricsBoundsTimer) {
      clearTimeout(desktopLyricsBoundsTimer)
      desktopLyricsBoundsTimer = undefined
    }
    if (!isQuitting) saveDesktopLyricsWindowState()
  })
  desktopLyricsWindow.on('closed', () => {
    desktopLyricsWindow = null
    if (
      !isQuitting &&
      !isPlaybackOnly() &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()
    )
      mainWindow.webContents.send('desktop-lyrics:closed')
  })
  desktopLyricsWindow.on('resize', () => {
    const bounds = desktopLyricsWindow?.getBounds()
    if (bounds) desktopLyricsWindow?.webContents.send('desktop-lyrics:bounds', bounds)
    scheduleDesktopLyricsWindowStateSave()
  })
  // `resize` fires continuously while the user is dragging. Syncing the font
  // setting on every frame makes the settings update resize the native window
  // in the opposite direction. `resized` fires once after the gesture ends.
  desktopLyricsWindow.on('resized', () => {
    const bounds = desktopLyricsWindow?.getBounds()
    if (bounds)
      desktopLyricsWindow?.webContents.send('desktop-lyrics:bounds', {
        ...bounds,
        syncFontSize: true
      })
  })
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void desktopLyricsWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/#/lyric`)
  } else {
    void desktopLyricsWindow.loadFile(getRendererPath(), { hash: '/lyric' })
  }
  return desktopLyricsWindow
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() =>
  logOperation(
    '[Main] initialize',
    { platform: process.platform, packaged: app.isPackaged },
    async () => {
      const startupStarted = performance.now()
      // Keep Windows notifications and taskbar identity aligned with the packaged app.
      app.setAppUserModelId('com.huiiro.easyplayer')
      // The player is controlled from its right-side status item on macOS. Avoid
      // Electron's empty/default application menu occupying the rest of the bar.
      if (process.platform === 'darwin') Menu.setApplicationMenu(null)
      // `app.dock.setIcon` accepts a NativeImage reliably; passing an ICNS path
      // string makes Electron try its PNG path loader and can reject at startup.
      if (process.platform === 'darwin') {
        const dockImage = nativeImage.createFromPath(dockIcon)
        const fallbackDockImage = nativeImage.createFromPath(icon)
        if (!dockImage.isEmpty()) app.dock?.setIcon(dockImage)
        else if (!fallbackDockImage.isEmpty()) app.dock?.setIcon(fallbackDockImage)
      }
      const libraryDatabase = initDatabase()
      try {
        prepareCompatiblePlaybackSession()
      } catch (error) {
        Logger.warn('[Playback] could not prepare the compatible session', logError(error))
      }
      searchIndexService = startSearchIndexService(
        libraryDatabase,
        () => {
          for (const window of BrowserWindow.getAllWindows())
            window.webContents.send('database:search-index-changed')
        },
        (status) => {
          for (const window of BrowserWindow.getAllWindows())
            window.webContents.send('database:search-index-status-changed', status)
        }
      )
      ipcMain.handle('database:search-index-status', () => searchIndexService?.getStatus() ?? null)
      setMainLocale(getAppSetting('system.locale'))
      ipcMain.on('system:set-locale', (_event, locale: unknown) => {
        if (locale !== 'zh' && locale !== 'en') return
        setAppSetting('system.locale', locale)
        setMainLocale(locale)
        updateTrayMenu()
        taskbarPlayback.update()
        thumbnailPlayback.update()
      })
      Logger.registerIpc()
      Logger.info('[Main] starting application', {
        version: app.getVersion(),
        build: __APP_BUILD__,
        platform: process.platform,
        arch: process.arch,
        packaged: app.isPackaged
      })
      await restoreBackgroundCompatibility()
        .then(pruneBackgroundMedia)
        .catch(() => {
          Logger.warn('[Appearance] could not prepare background files')
        })
      await migrateSourceSecrets().catch(() => {
        Logger.warn('[Remote source] could not encrypt legacy credentials')
      })
      registerDatabaseIpcHandlers(
        () => mainWindow?.webContents,
        (songId) => audioFeatureService?.request(songId),
        (songId) => audioFeatureService?.rescanTempo(songId)
      )
      registerScanIpcHandlers()
      registerDuplicateFileIpcHandlers()
      await initializePluginProxy()
      registerPluginIpcHandlers()
      registerNetworkSourceIpcHandlers()
      registerSourceCallIpcHandlers()
      registerLyricsIpcHandlers()
      registerFontIpcHandlers()
      registerThemeIpcHandlers()
      registerMetadataIpcHandlers(() => audioEngine?.getStatus())
      registerFileIpcHandlers()
      registerFileAssociationHandlers(() => mainWindow)
      registerDownloadIpcHandlers()
      createTray()
      if (taskbarPlayback.state().available)
        taskbarPlayback.setEnabled(getAppSetting('system.taskbar-controls') === true)
      ipcMain.handle('system:get-taskbar-controls', () => ({
        success: true,
        data: taskbarPlayback.state()
      }))
      ipcMain.handle('system:get-media-controls', async () => {
        // A settings page can mount while the native apartment is still initializing.
        if (mainWindow) await systemMedia.attach(mainWindow)
        return { success: true, data: systemMedia.state() }
      })
      ipcMain.handle('system:set-media-controls', async (event, enabled: unknown) => {
        if (event.sender !== mainWindow?.webContents || typeof enabled !== 'boolean')
          return { success: false }
        try {
          const data = await systemMedia.setEnabled(enabled)
          registerGlobalShortcuts(configuredGlobalShortcuts)
          return { success: true, data }
        } catch {
          return { success: false, error: t('smtcUnavailable') }
        }
      })
      ipcMain.handle('system:set-taskbar-controls', (event, enabled: unknown) => {
        if (event.sender !== mainWindow?.webContents || typeof enabled !== 'boolean')
          return { success: false }
        try {
          taskbarPlayback.setEnabled(enabled)
          setAppSetting('system.taskbar-controls', enabled)
          return { success: true, data: taskbarPlayback.state() }
        } catch {
          return { success: false, error: t('taskbarControlsUnavailable') }
        }
      })
      ipcMain.handle('system:set-close-to-tray', (_event, enabled: boolean) => {
        return logOperation('[IPC] system:set-close-to-tray', { enabled }, () => {
          setAppSetting('system.close-to-tray', enabled === true)
          return { success: true }
        })
      })
      ipcMain.on('window:set-traffic-light-visible', (_event, visible: boolean) =>
        setPlayerWindowControlsVisible(visible)
      )
      ipcMain.handle('system:set-auto-start', (_event, enabled: boolean) => {
        return logOperation('[IPC] system:set-auto-start', { enabled }, () => {
          app.setLoginItemSettings({ openAtLogin: enabled === true })
          setAppSetting('system.auto-start', enabled === true)
          return { success: true }
        })
      })
      ipcMain.handle('system:get-mica-state', () => {
        const state = windowMaterials.state()
        return {
          success: true,
          data: { available: state.available.includes('mica'), enabled: state.enabled }
        }
      })
      ipcMain.handle('system:set-mica-enabled', (_event, enabled: boolean) => {
        return logOperation('[IPC] system:set-mica-enabled', { enabled }, () => {
          const state = windowMaterials.select(enabled === true ? 'mica' : 'none')
          return {
            success: true,
            data: { available: state.available.includes('mica'), enabled: state.enabled }
          }
        })
      })
      ipcMain.handle('system:get-window-material', () => ({
        success: true,
        data: windowMaterials.state()
      }))
      ipcMain.handle('system:set-window-material', (_event, material: unknown) => {
        try {
          return { success: true, data: windowMaterials.select(material) }
        } catch (error) {
          return { success: false, error: logError(error) }
        }
      })
      ipcMain.on(
        'tray:update',
        (
          event,
          data: {
            title?: string
            artist?: string
            album?: string
            isPlaying?: boolean
            hasTrack?: boolean
            cover?: string
            filePath?: string
            playbackState?: SystemMediaPlaybackState
            canPrevious?: boolean
            canNext?: boolean
          }
        ) => {
          if (event.sender !== mainWindow?.webContents) return
          trayTrack = {
            title: data.title || '',
            artist: data.artist || '',
            album: data.album || '',
            isPlaying: data.isPlaying === true
          }
          updateTrayMenu()
          taskbarPlayback.update({ ...trayTrack, hasTrack: data.hasTrack === true })
          taskbarPreview.updateCover(
            data.hasTrack === true && typeof data.cover === 'string' ? data.cover : undefined
          )
          thumbnailPlayback.update({
            isPlaying: trayTrack.isPlaying,
            hasTrack: data.hasTrack === true,
            title:
              (typeof data.title === 'string' ? data.title.trim() : '') ||
              (typeof data.filePath === 'string'
                ? basename(data.filePath, extname(data.filePath))
                : '')
          })
          const playback = ['idle', 'loading', 'ready', 'playing', 'paused', 'stopped'].includes(
            data.playbackState || ''
          )
            ? data.playbackState!
            : data.isPlaying === true
              ? 'playing'
              : 'paused'
          systemMedia.updateTrack(
            data.hasTrack === true && typeof data.filePath === 'string' && data.filePath
              ? {
                  filePath: data.filePath,
                  canPrevious: data.canPrevious === true,
                  canNext: data.canNext === true,
                  title: String(data.title || ''),
                  artist: String(data.artist || ''),
                  album: String(data.album || ''),
                  cover: typeof data.cover === 'string' ? data.cover : undefined
                }
              : null,
            playback
          )
        }
      )
      ipcMain.handle('shortcuts:register-global', (_event, shortcuts) => {
        return logOperation(
          '[IPC] shortcuts:register-global',
          { actions: shortcuts && typeof shortcuts === 'object' ? Object.keys(shortcuts) : [] },
          () => {
            try {
              const failed = registerGlobalShortcuts(
                shortcuts && typeof shortcuts === 'object'
                  ? (shortcuts as Partial<Record<ShortcutAction, string>>)
                  : {}
              )
              return { success: true, data: { failed } }
            } catch (error) {
              return {
                success: false,
                error: error instanceof Error ? error.message : String(error)
              }
            }
          }
        )
      })
      ipcMain.handle('shortcuts:unregister-global', () => {
        return logOperation('[IPC] shortcuts:unregister-global', {}, () => {
          globalShortcut.unregisterAll()
          return { success: true }
        })
      })
      registerMediaProtocol()
      initializeUpdater()
      ipcMain.handle('app-update:status', () => ({ success: true, data: getUpdateStatus() }))
      ipcMain.handle('app-update:check', async () => {
        return logOperation('[IPC] app-update:check', {}, async () => {
          try {
            return { success: true, data: await checkForUpdates() }
          } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) }
          }
        })
      })
      ipcMain.handle('app-update:download', async () => {
        return logOperation('[IPC] app-update:download', {}, async () => {
          try {
            return { success: true, data: await downloadUpdate() }
          } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) }
          }
        })
      })
      ipcMain.handle('app-update:install', () => {
        return logOperation('[IPC] app-update:install', {}, () => {
          try {
            quitAndInstallUpdate()
            return { success: true }
          } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) }
          }
        })
      })

      // IPC test
      ipcMain.on('ping', () => Logger.debug('pong'))
      const isPersistedRendererSettingKey = (key: unknown): key is string =>
        typeof key === 'string' &&
        (key.startsWith('pinia.') || key.startsWith('player.') || key.startsWith('ui.'))
      ipcMain.on(
        'database:save-setting-sync',
        (event, request: { key?: unknown; value?: unknown }) => {
          if (!isPersistedRendererSettingKey(request?.key)) {
            event.returnValue = { success: false, error: t('invalidSettingKey') }
            return
          }
          try {
            setAppSetting(request.key, request.value)
            event.returnValue = { success: true }
          } catch (error) {
            Logger.error(
              '[Settings] synchronous save failed',
              { key: request.key },
              logError(error)
            )
            event.returnValue = {
              success: false,
              error: error instanceof Error ? error.message : String(error)
            }
          }
        }
      )
      ipcMain.on('database:get-setting-sync', (event, key: unknown) => {
        if (!isPersistedRendererSettingKey(key)) {
          event.returnValue = { success: false, error: t('invalidSettingKey') }
          return
        }
        try {
          event.returnValue = { success: true, data: getAppSetting(key) }
        } catch (error) {
          Logger.error('[Settings] synchronous read failed', { key }, logError(error))
          event.returnValue = {
            success: false,
            error: error instanceof Error ? error.message : String(error)
          }
        }
      })
      ipcMain.handle('window:command', (event, command: string) => {
        return logOperation('[IPC] window:command', { command, windowId: event.sender.id }, () => {
          const window = BrowserWindow.fromWebContents(event.sender)
          if (!window) return { maximized: false }

          if (command === 'minimize') window.minimize()
          if (command === 'toggle-maximize') {
            if (window.isMaximized()) window.unmaximize()
            else window.maximize()
          }
          if (command === 'close') window.close()

          return { maximized: window.isMaximized() }
        })
      })
      ipcMain.handle('library:show-song-in-folder', async (_event, songId: unknown) => {
        return logOperation('[IPC] library:show-song-in-folder', { songId }, async () => {
          if (!Number.isInteger(songId)) return { success: false, error: t('invalidSongId') }
          const audioPath = getSong(songId as number)?.audio
          if (!audioPath || !existsSync(audioPath)) {
            return { success: false, error: t('songFileRemoved') }
          }
          shell.showItemInFolder(audioPath)
          return { success: true }
        })
      })
      ipcMain.handle('lyrics:open-in-editor', async (_event, request: unknown) => {
        return logOperation('[IPC] lyrics:open-in-editor', logParams(request), async () => {
          const value = request as { songId?: unknown; lyrics?: unknown; lyricFormat?: unknown }
          if (!Number.isInteger(value?.songId)) return { success: false, error: t('invalidSongId') }
          if (typeof value.lyrics !== 'string' || value.lyrics.length > 1_000_000)
            return { success: false, error: t('invalidLyrics') }
          const song = getSong(value.songId as number)
          if (!song) return { success: false, error: t('songNotFound') }

          let audioPath = song.audio
          if (!existsSync(audioPath) && song.sourceId) {
            try {
              audioPath = await cacheRemoteSong(song.id)
            } catch (error) {
              return {
                success: false,
                error: error instanceof Error ? error.message : String(error)
              }
            }
          }
          if (!existsSync(audioPath)) return { success: false, error: t('songFileUnavailable') }

          const payloadPath = getLyricTimelinePath(randomUUID())
          const payload = {
            version: 1,
            audioPath,
            title: song.title,
            artist: song.artist || '',
            album: song.album || '',
            lyrics: value.lyrics,
            ...(typeof value.lyricFormat === 'string' ? { lyricFormat: value.lyricFormat } : {})
          }
          try {
            await fs.writeFile(payloadPath, JSON.stringify(payload), {
              encoding: 'utf8',
              flag: 'wx'
            })
            await shell.openExternal(
              `lyric-timeline://open?payload=${encodeURIComponent(payloadPath)}`
            )
            setTimeout(() => void fs.unlink(payloadPath).catch(() => undefined), 60_000)
            return { success: true }
          } catch (error) {
            await fs.unlink(payloadPath).catch(() => undefined)
            Logger.error(
              '[Lyrics IPC] open editor failed',
              { songId: song.id, audioPath, payloadPath },
              logError(error)
            )
            return { success: false, error: error instanceof Error ? error.message : String(error) }
          }
        })
      })
      registerRemoteSourceIpcHandlers()
      ipcMain.handle('mini-player:enter', () => {
        if (isPlaybackOnly()) return { success: false }
        return logOperation('[IPC] mini-player:enter', {}, () => {
          const mini = createMiniPlayerWindow()
          windowPresentations.get(mini)?.show()
          if (!mini.webContents.isLoading())
            mainWindow?.webContents.send('mini-player:request-state')
          return { success: true }
        })
      })
      ipcMain.handle('mini-player:restore', () => {
        return logOperation('[IPC] mini-player:restore', {}, () => {
          if (miniWindow) windowPresentations.get(miniWindow)?.cancel()
          miniWindow?.hide()
          showMainWindow()
          return { success: true }
        })
      })
      ipcMain.on('mini-player:ready', () =>
        mainWindow?.webContents.send('mini-player:request-state')
      )
      ipcMain.on('mini-player:update', (_event, data: unknown) => {
        miniWindow?.webContents.send('mini-player:update', data)
      })
      ipcMain.on('mini-player:action', (_event, action: 'previous' | 'toggle' | 'next') => {
        mainWindow?.webContents.send('mini-player:action', action)
      })
      ipcMain.handle('desktop-lyrics:open', () => {
        if (isPlaybackOnly()) return { success: false }
        return logOperation('[IPC] desktop-lyrics:open', {}, () => {
          const window = createDesktopLyricsWindow()
          windowPresentations.get(window)?.show()
          return { success: true }
        })
      })
      ipcMain.handle('desktop-lyrics:close', () => {
        return logOperation('[IPC] desktop-lyrics:close', {}, () => {
          desktopLyricsWindow?.close()
          return { success: true }
        })
      })
      ipcMain.on('desktop-lyrics:ready', () =>
        mainWindow?.webContents.send('desktop-lyrics:request-state')
      )
      ipcMain.on('desktop-lyrics:update', (_event, data: unknown) =>
        desktopLyricsWindow?.webContents.send('desktop-lyrics:update', data)
      )
      ipcMain.on('desktop-lyrics:sync-font-size', (_event, fontSize: unknown) => {
        if (typeof fontSize !== 'number' || !Number.isFinite(fontSize)) return
        mainWindow?.webContents.send(
          'desktop-lyrics:font-size-changed',
          Math.max(24, Math.min(64, Math.round(fontSize)))
        )
      })
      ipcMain.on('desktop-lyrics:action', (_event, action: 'previous' | 'toggle' | 'next') =>
        mainWindow?.webContents.send('desktop-lyrics:action', action)
      )
      ipcMain.on('desktop-lyrics:set-locked', (_event, locked: unknown) => {
        if (!desktopLyricsWindow) return
        desktopLyricsWindow.setIgnoreMouseEvents(locked === true, { forward: true })
      })
      ipcMain.on(
        'desktop-lyrics:resize-for-font',
        (_event, fontSize: unknown, preserveSavedBounds: unknown) => {
          if (!desktopLyricsWindow || typeof fontSize !== 'number') return
          if (preserveSavedBounds === true && getAppSetting('window.desktop-lyrics')) {
            desktopLyricsWindow.webContents.send('desktop-lyrics:bounds', {
              ...desktopLyricsWindow.getBounds(),
              syncFontSize: true
            })
            return
          }
          const bounds = desktopLyricsWindow.getBounds()
          const width = Math.max(420, Math.min(1120, Math.round(760 + (fontSize - 34) * 11)))
          const height = Math.max(
            DESKTOP_LYRICS_MIN_HEIGHT,
            Math.min(360, Math.ceil(Math.max(fontSize * 3.75 + 34, fontSize * 2.6 + 74.4)))
          )
          desktopLyricsWindow.setBounds({
            x: Math.round(bounds.x - (width - bounds.width) / 2),
            y: bounds.y,
            width,
            height
          })
        }
      )

      let switchingView = false
      ipcMain.handle('audio:switch-view', (event, enabled: unknown) => {
        if (
          event.sender !== mainWindow?.webContents ||
          typeof enabled !== 'boolean' ||
          switchingView
        )
          return { success: false, error: 'Playback view switch unavailable' }
        switchingView = true
        setTimeout(() => {
          const previous = mainWindow
          let windowState: WindowState | undefined
          if (previous && !previous.isDestroyed()) {
            windowState = {
              ...previous.getNormalBounds(),
              maximized: previous.isMaximized()
            }
            saveWindowState(previous)
            if (enabled) normalRouteHash = new URL(previous.webContents.getURL()).hash
          }
          createWindow(enabled, windowState, () => {
            if (previous && !previous.isDestroyed()) previous.destroy()
            switchingView = false
          })
          const replacement = mainWindow!
          replacement.webContents.once('did-fail-load', (_event, code) => {
            if (code === -3) return
            if (previous && !previous.isDestroyed()) {
              mainWindow = previous
              taskbarPlayback.update()
              thumbnailPlayback.update()
              void systemMedia.attach(previous)
              previous.show()
            }
            replacement.destroy()
            switchingView = false
          })
        }, 0)
        return { success: true }
      })
      createWindow()
      restoreDuplicateScanTask()

      // Initialize audio engine after window is created
      audioEngine = new AudioEngineManager()
      audioFeatureService = startAudioFeatureService(libraryDatabase, {
        ffmpegPath: getBundledFfmpegPath(app.isPackaged),
        workerPath: getRecommendationAudioWorkerPath(),
        onError: (reason) => Logger.warn('[Recommendations] Audio indexing failed', reason),
        log: (level, message, details) => Logger[level](`[Recommendations] ${message}`, details)
      })
      if (mainWindow && audioEngine.loaded) {
        flushPlaybackCheckpoint = registerIpcHandlers(
          audioEngine,
          () => mainWindow,
          (state) => {
            audioFeatureService?.setPlaybackActive(state === 'loading' || state === 'playing')
            systemMedia.updatePlayback(state)
          }
        )
        Logger.debug('[Main] audio IPC handlers registered')
      } else if (mainWindow) {
        Logger.warn('[Main] Audio engine failed to load — running without audio')
      }

      Logger.info('[Main] application ready', {
        audioLoaded: audioEngine.loaded,
        elapsedMs: Math.round(performance.now() - startupStarted)
      })
      app.on('activate', () => {
        // A hidden close-to-tray window must be restored when the Dock icon is
        // activated; only create a replacement when no window exists at all.
        if (BrowserWindow.getAllWindows().length === 0) {
          createWindow()
          restoreDuplicateScanTask()
          // Audio IPC uses a window getter and survives renderer replacement.
        } else {
          showMainWindow()
        }
      })
    }
  )
)

// The close-to-tray option is handled by the window's `close` event above.
// If it is disabled, closing the final window must terminate the app on every
// platform; otherwise macOS would leave a background/tray process behind.
app.on('window-all-closed', () => {
  if (isQuitting) return
  flushPlaybackCheckpoint?.()
  if (audioEngine) {
    audioEngine.stop()
  }
  app.quit()
})

app.on('before-quit', (event) => {
  // Electron does not await event handlers; route normal exits through the
  // same awaited cleanup as tray exits. app.exit follows completed cleanup.
  event.preventDefault()
  void quitApplication().catch((reason) => {
    Logger.error('[Main] Shutdown failed', reason)
    app.exit(1)
  })
})
