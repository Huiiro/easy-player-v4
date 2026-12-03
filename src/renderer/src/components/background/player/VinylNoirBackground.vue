<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fullscreenTriangle } from '../shaders/fullscreenTriangle'
import { vinylNoirFragment } from '../shaders/vinylNoirShader'

const props = defineProps<{ active: boolean; playing: boolean; reducedMotion: boolean }>()
const emit = defineEmits<{ ready: [] }>()

const TURN_DURATION = 36_000
const FRAME_INTERVAL = 1000 / 30
const PIXEL_BUDGET = 1_100_000

const canvas = ref<HTMLCanvasElement>()
const webglReady = ref(false)
const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
let gl: WebGL2RenderingContext | null = null
let program: WebGLProgram | null = null
let aspectLocation: WebGLUniformLocation | null = null
let turnLocation: WebGLUniformLocation | null = null
let driftLocation: WebGLUniformLocation | null = null
let observer: ResizeObserver | undefined
let aspect = 1
let frame = 0
let previousFrame = 0
let turn = 0
let driftTime = 0

function draw(): void {
  if (!gl || gl.isContextLost()) return
  gl.uniform1f(aspectLocation, aspect)
  gl.uniform1f(turnLocation, turn)
  gl.uniform1f(driftLocation, driftTime)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

function resize(): void {
  const element = canvas.value
  if (!element || !gl) return
  const { width, height } = element.getBoundingClientRect()
  if (!width || !height) return
  const scale = Math.min(window.devicePixelRatio, Math.sqrt(PIXEL_BUDGET / (width * height)), 1.25)
  aspect = width / height
  element.width = Math.max(1, Math.round(width * scale))
  element.height = Math.max(1, Math.round(height * scale))
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
  draw()
}

function tick(now: number): void {
  const elapsed = now - previousFrame
  if (elapsed >= FRAME_INTERVAL - 1) {
    const delta = Math.min(elapsed, 100)
    if (props.playing) turn = (turn + delta / TURN_DURATION) % 1
    driftTime += delta / 1000
    previousFrame = now
    draw()
  }
  frame = requestAnimationFrame(tick)
}

function syncActivity(): void {
  if (webglReady.value && props.active && !props.reducedMotion && !motion.matches) {
    if (!frame) {
      previousFrame = performance.now()
      frame = requestAnimationFrame(tick)
    }
  } else {
    cancelAnimationFrame(frame)
    frame = 0
  }
}

function release(): void {
  webglReady.value = false
  syncActivity()
  observer?.disconnect()
  if (!gl) return
  gl.deleteProgram(program)
  if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
  gl = null
  program = null
}

onMounted(() => {
  const element = canvas.value
  if (element) {
    try {
      gl = element.getContext('webgl2', { alpha: false, antialias: false, depth: false })
      program = gl?.createProgram() ?? null
      if (!gl || !program) throw new Error('Unable to initialize the vinyl background')
      const sources = [
        [gl.VERTEX_SHADER, fullscreenTriangle],
        [gl.FRAGMENT_SHADER, vinylNoirFragment]
      ] as const
      for (const [type, source] of sources) {
        const shader = gl.createShader(type)
        if (!shader) throw new Error('Unable to create the vinyl shader')
        try {
          gl.shaderSource(shader, source)
          gl.compileShader(shader)
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
            throw new Error(gl.getShaderInfoLog(shader) || 'Vinyl shader compilation failed')
          gl.attachShader(program, shader)
        } finally {
          gl.deleteShader(shader)
        }
      }
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(program) || 'Vinyl shader linking failed')
      gl.useProgram(program)
      aspectLocation = gl.getUniformLocation(program, 'u_aspect')
      turnLocation = gl.getUniformLocation(program, 'u_turn')
      driftLocation = gl.getUniformLocation(program, 'u_driftTime')
      resize()
      observer = new ResizeObserver(resize)
      observer.observe(element)
      element.addEventListener('webglcontextlost', release, { once: true })
      motion.addEventListener('change', syncActivity)
      webglReady.value = true
      syncActivity()
    } catch {
      release()
    }
  }
  emit('ready')
})

watch([() => props.active, () => props.reducedMotion], syncActivity)
onBeforeUnmount(() => {
  canvas.value?.removeEventListener('webglcontextlost', release)
  motion.removeEventListener('change', syncActivity)
  release()
})
</script>

<template>
  <div class="vinyl-noir-background" aria-hidden="true">
    <div v-show="!webglReady" class="vinyl-noir-fallback" />
    <canvas ref="canvas" class="vinyl-noir-canvas" :class="{ 'is-rendered': webglReady }" />
  </div>
</template>

<style scoped>
.vinyl-noir-background,
.vinyl-noir-fallback,
.vinyl-noir-canvas {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.vinyl-noir-background {
  container-type: size;
}
.vinyl-noir-canvas {
  width: 100%;
  height: 100%;
  visibility: hidden;
}
.vinyl-noir-canvas.is-rendered {
  visibility: visible;
}
.vinyl-noir-fallback {
  background: radial-gradient(ellipse at 22% 106%, #51331b, transparent 57%), #110c09;
}
.vinyl-noir-fallback::after {
  --radius: clamp(58cqh, 56cqw, 150cqh);

  position: absolute;
  top: 25%;
  left: 89%;
  width: calc(var(--radius) * 2);
  height: calc(var(--radius) * 1.26);
  border: 1px solid #3b2a1d;
  border-radius: 50%;
  background:
    radial-gradient(ellipse closest-side, #0e0a08 0 1%, transparent 1.3%),
    radial-gradient(
      ellipse closest-side,
      #624120 0 29%,
      #805b32 30%,
      #130e0a 31% 35%,
      transparent 36%
    ),
    repeating-radial-gradient(ellipse closest-side, transparent 0 0.7%, #09070555 0.8% 1%),
    conic-gradient(#100c0a 0 52%, #6d4b2e 59%, #120e0b 70%, #22190f 78%, #100c0a 92%);
  box-shadow: 0 0 24px #09060388;
  content: '';
  transform: translate(-50%, -50%) rotate(-17deg);
}
</style>
