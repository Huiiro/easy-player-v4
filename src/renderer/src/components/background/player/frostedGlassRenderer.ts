import type { PlayerFrostedGlassSettings } from '@/constants'
import { frostedGlassFragment } from '../shaders/frostedGlassShaders'
import { fullscreenTriangle } from '../shaders/fullscreenTriangle'

const ARTWORK_SIZE = 384
const FRAME_INTERVAL = 1000 / 30
const ARTWORK_FADE_SECONDS = 0.65
const PIXEL_BUDGET = 1_100_000

interface Scene {
  artwork: HTMLImageElement | null
  colors: readonly [string, string, string]
}

interface ArtworkTexture {
  texture: WebGLTexture
  aspect: number
  unit: number
}

const uniforms = [
  'u_size',
  'u_current',
  'u_previous',
  'u_currentAspect',
  'u_previousAspect',
  'u_mix',
  'u_time',
  'u_waveTime',
  'u_brightness',
  'u_frost',
  'u_emboss',
  'u_wire',
  'u_disturbance',
  'u_energy'
] as const

export class FrostedGlassRenderer {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram | null = null
  private locations!: Record<(typeof uniforms)[number], WebGLUniformLocation | null>
  private textures: WebGLTexture[] = []
  private current!: ArtworkTexture
  private previous!: ArtworkTexture
  private pending: Scene | null = null
  private width = 1
  private height = 1
  private frame = 0
  private lastFrame = 0
  private time = 0
  private waveTime = 0
  private mix = 1
  private energy = 0
  private pulse = 0
  private active = false

  constructor(
    private canvas: HTMLCanvasElement,
    scene: Scene,
    private settings: Readonly<PlayerFrostedGlassSettings>
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: 'low-power'
    })
    if (!gl) throw new Error('WebGL 2 unavailable')
    this.gl = gl
    try {
      const program = gl.createProgram()
      if (!program) throw new Error('Unable to create frosted glass program')
      this.program = program
      this.attachShader(program, gl.VERTEX_SHADER, fullscreenTriangle)
      this.attachShader(program, gl.FRAGMENT_SHADER, frostedGlassFragment)
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(program) || 'Frosted glass shader link failed')

      this.locations = Object.fromEntries(
        uniforms.map((name) => [name, gl.getUniformLocation(program, name)])
      ) as typeof this.locations
      this.current = this.createTexture(0)
      this.previous = this.createTexture(1)
      this.upload(this.current, scene)
      this.resize()
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  private attachShader(program: WebGLProgram, type: number, source: string): void {
    const gl = this.gl
    const shader = gl.createShader(type)
    if (!shader) throw new Error('Unable to create frosted glass shader')
    try {
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(shader) || 'Frosted glass shader compilation failed')
      gl.attachShader(program, shader)
    } finally {
      gl.deleteShader(shader)
    }
  }

  private createTexture(unit: number): ArtworkTexture {
    const gl = this.gl
    const texture = gl.createTexture()
    if (!texture) throw new Error('Unable to create frosted glass texture')
    this.textures.push(texture)
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    return { texture, aspect: 1, unit }
  }

  private upload(target: ArtworkTexture, { artwork, colors }: Scene): void {
    const gl = this.gl
    const sourceWidth = artwork?.naturalWidth || ARTWORK_SIZE
    const sourceHeight = artwork?.naturalHeight || ARTWORK_SIZE
    const scale = Math.min(1, ARTWORK_SIZE / Math.max(sourceWidth, sourceHeight))
    const pixels = document.createElement('canvas')
    pixels.width = Math.max(1, Math.round(sourceWidth * scale))
    pixels.height = Math.max(1, Math.round(sourceHeight * scale))
    const context = pixels.getContext('2d')
    if (!context) throw new Error('Unable to prepare frosted glass artwork')
    const gradient = context.createLinearGradient(0, 0, pixels.width, pixels.height)
    colors.forEach((color, index) => gradient.addColorStop(index / 2, `rgb(${color})`))
    context.fillStyle = gradient
    context.fillRect(0, 0, pixels.width, pixels.height)
    if (artwork) {
      context.imageSmoothingQuality = 'high'
      context.drawImage(artwork, 0, 0, pixels.width, pixels.height)
    }
    gl.activeTexture(gl.TEXTURE0 + target.unit)
    gl.bindTexture(gl.TEXTURE_2D, target.texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    gl.generateMipmap(gl.TEXTURE_2D)
    target.aspect = sourceWidth / sourceHeight
  }

  setArtwork(scene: Scene): void {
    // Finish the current fade before accepting the latest cover, even during rapid track skips.
    if (this.active && this.mix < 1) this.pending = scene
    else {
      this.pending = null
      this.replaceArtwork(scene)
      this.draw()
    }
  }

  private replaceArtwork(scene: Scene): void {
    this.upload(this.previous, scene)
    const previous = this.current
    this.current = this.previous
    this.previous = previous
    this.mix = this.active ? 0 : 1
  }

  setEnergy(energy: number): void {
    this.energy = Math.max(0, Math.min(1, energy))
  }

  setSettings(settings: Readonly<PlayerFrostedGlassSettings>): void {
    this.settings = settings
    if (!this.active) this.draw()
  }

  setActivity(active: boolean, reducedMotion: boolean): void {
    this.active = active && !reducedMotion
    if (this.active) {
      if (!this.frame) {
        this.lastFrame = performance.now()
        this.frame = requestAnimationFrame(this.tick)
      }
      return
    }
    cancelAnimationFrame(this.frame)
    this.frame = 0
    if (reducedMotion) {
      this.time = this.waveTime = this.pulse = 0
      this.mix = 1
      if (this.pending) this.replaceArtwork(this.pending)
      this.pending = null
      this.draw()
    }
  }

  resize(): void {
    const { width, height } = this.canvas.getBoundingClientRect()
    if (!width || !height) return
    this.width = width
    this.height = height
    const scale = Math.min(
      1.25,
      window.devicePixelRatio,
      Math.sqrt(PIXEL_BUDGET / (width * height))
    )
    const nextWidth = Math.max(1, Math.floor(width * scale))
    const nextHeight = Math.max(1, Math.floor(height * scale))
    if (this.canvas.width !== nextWidth) this.canvas.width = nextWidth
    if (this.canvas.height !== nextHeight) this.canvas.height = nextHeight
    this.draw()
  }

  private tick = (now: number): void => {
    const elapsed = now - this.lastFrame
    if (elapsed + 0.5 >= FRAME_INTERVAL) {
      const delta = Math.min(0.1, elapsed / 1000)
      this.lastFrame = now
      this.time += delta
      this.waveTime += (delta * this.settings.speed) / 100
      this.pulse += (this.energy - this.pulse) * (1 - Math.exp(-delta * 5))
      this.mix = Math.min(1, this.mix + delta / ARTWORK_FADE_SECONDS)
      if (this.mix === 1 && this.pending) {
        this.replaceArtwork(this.pending)
        this.pending = null
      }
      this.draw()
    }
    this.frame = requestAnimationFrame(this.tick)
  }

  private draw(): void {
    const gl = this.gl
    const u = this.locations
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.useProgram(this.program)
    gl.uniform2f(u.u_size, this.width, this.height)
    gl.uniform1i(u.u_current, this.current.unit)
    gl.uniform1i(u.u_previous, this.previous.unit)
    gl.uniform1f(u.u_currentAspect, this.current.aspect)
    gl.uniform1f(u.u_previousAspect, this.previous.aspect)
    gl.uniform1f(u.u_mix, this.mix * this.mix * (3 - 2 * this.mix))
    gl.uniform1f(u.u_time, this.time)
    gl.uniform1f(u.u_waveTime, this.waveTime)
    gl.uniform1f(u.u_energy, this.pulse)
    gl.uniform1f(u.u_brightness, this.settings.brightness / 100)
    gl.uniform1f(u.u_frost, this.settings.frost / 100)
    gl.uniform1f(u.u_emboss, this.settings.emboss / 100)
    gl.uniform1f(u.u_wire, this.settings.wire / 100)
    gl.uniform1f(u.u_disturbance, this.settings.disturbance / 100)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  dispose(): void {
    cancelAnimationFrame(this.frame)
    this.pending = null
    for (const texture of this.textures) this.gl.deleteTexture(texture)
    this.gl.deleteProgram(this.program)
    if (!this.gl.isContextLost()) this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
