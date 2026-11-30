import { app, nativeImage, type BrowserWindow, type NativeImage } from 'electron'
import sharp from 'sharp'
import { getWindowPreviewAddonPath } from '../utils/pathUtils'
import { Logger } from './loggerService'

const THUMBNAIL = 0x0323
const LIVE_PREVIEW = 0x0326
const MAX_DIMENSION = 4096

interface PreviewBinding {
  configureWindowPreview(window: Buffer, enabled: boolean): boolean
  drawWindowPreview(
    window: Buffer,
    pixels: Buffer,
    width: number,
    height: number,
    live: boolean
  ): boolean
}

export function createTaskbarWindowPreview(options: { platform: string; fallbackCover: string }): {
  attach(window: BrowserWindow): void
  updateCover(path?: string): void
  dispose(): void
} {
  let binding: PreviewBinding | undefined
  let disposed = false
  let cover: NativeImage | undefined
  let coverPath: string | undefined
  let coverRevision = 0
  const windows = new Map<BrowserWindow, () => void>()

  function configure(window: BrowserWindow): void {
    if (cover && !window.isDestroyed())
      binding?.configureWindowPreview(window.getNativeWindowHandle(), true)
  }

  async function readCover(path: string): Promise<NativeImage> {
    const png = await sharp(path, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize(512, 512, { fit: 'contain', background: '#111614' })
      .flatten({ background: '#111614' })
      .png()
      .toBuffer()
    return nativeImage.createFromBuffer(png)
  }

  async function loadCover(path?: string): Promise<void> {
    const requested = ++coverRevision
    try {
      const image = path
        ? await readCover(path).catch(() => readCover(options.fallbackCover))
        : await readCover(options.fallbackCover)
      if (disposed || requested !== coverRevision || image.isEmpty()) return
      cover = image
      for (const window of windows.keys()) configure(window)
    } catch (error) {
      if (!disposed && requested === coverRevision)
        Logger.warn('[Taskbar thumbnail] Could not load preview artwork', error)
    }
  }

  return {
    attach(window) {
      if (options.platform !== 'win32' || disposed || windows.has(window)) return
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        binding ??= require(getWindowPreviewAddonPath(app.isPackaged)) as PreviewBinding
        if (!binding.configureWindowPreview || !binding.drawWindowPreview)
          throw new Error('Rebuild the Windows preview addon')
      } catch (error) {
        Logger.warn('[Taskbar thumbnail] Windows preview unavailable', error)
        return
      }
      const preview = binding
      let frame: NativeImage | undefined
      let revision = 0
      let inFlight: Promise<NativeImage | undefined> | undefined
      let timer: ReturnType<typeof setTimeout> | undefined

      function invalidateFrame(): void {
        revision++
        clearTimeout(timer)
        timer = undefined
        inFlight = undefined
      }

      function captureFrame(): Promise<NativeImage | undefined> {
        if (inFlight) return inFlight
        const requested = revision
        const capture = (async () => {
          try {
            const image = await window.webContents.capturePage(undefined, {
              stayHidden: true,
              stayAwake: true
            })
            if (requested !== revision || window.isDestroyed() || image.isEmpty()) return
            frame = image
            return image
          } catch (error) {
            if (requested === revision)
              Logger.debug('[Taskbar thumbnail] Could not capture the player window', error)
            return undefined
          }
        })()
        inFlight = capture
        void capture.then(() => {
          if (inFlight === capture) inFlight = undefined
        })
        return capture
      }

      function minimize(): void {
        invalidateFrame()
        // Refresh the Peek snapshot after the compositor enters the minimized state.
        timer = setTimeout(() => {
          timer = undefined
          if (!window.isDestroyed() && window.isMinimized()) void captureFrame()
        }, 120)
      }

      function restore(): void {
        invalidateFrame()
        frame = undefined
      }

      function draw(source: NativeImage, live: boolean, maxWidth: number, maxHeight: number): void {
        if (window.isDestroyed() || !maxWidth || !maxHeight) return
        const { width, height } = source.getSize()
        const scale = Math.min(
          1,
          Math.min(maxWidth, MAX_DIMENSION) / width,
          Math.min(maxHeight, MAX_DIMENSION) / height
        )
        const image =
          scale === 1
            ? source
            : source.resize({
                width: Math.max(1, Math.floor(width * scale)),
                height: Math.max(1, Math.floor(height * scale))
              })
        const size = image.getSize()
        preview.drawWindowPreview(
          window.getNativeWindowHandle(),
          image.toBitmap(),
          size.width,
          size.height,
          live
        )
      }

      window.hookWindowMessage(THUMBNAIL, (_wp, bounds) => {
        if (!cover) return
        const size = bounds.readUInt32LE(0)
        draw(cover, false, size >>> 16, size & 0xffff)
      })
      window.hookWindowMessage(LIVE_PREVIEW, () => {
        if (window.isDestroyed()) return
        if (window.isMinimized() && frame && !timer && !inFlight) {
          draw(frame, true, MAX_DIMENSION, MAX_DIMENSION)
          return
        }
        const requested = revision
        void captureFrame().then((image) => {
          const snapshot = image ?? frame
          if (requested === revision && snapshot) draw(snapshot, true, MAX_DIMENSION, MAX_DIMENSION)
        })
      })
      window.on('minimize', minimize)
      window.on('restore', restore)
      window.once('closed', () => windows.get(window)?.())
      windows.set(window, () => {
        restore()
        windows.delete(window)
        if (window.isDestroyed()) return
        preview.configureWindowPreview(window.getNativeWindowHandle(), false)
        window.removeListener('minimize', minimize)
        window.removeListener('restore', restore)
        window.unhookWindowMessage(THUMBNAIL)
        window.unhookWindowMessage(LIVE_PREVIEW)
      })
      if (cover) configure(window)
      else if (windows.size === 1) void loadCover(coverPath)
    },
    updateCover(path) {
      if (options.platform !== 'win32' || disposed || path === coverPath) return
      coverPath = path
      if (windows.size) void loadCover(path)
    },
    dispose() {
      disposed = true
      windows.forEach((detach) => detach())
      cover = undefined
    }
  }
}
