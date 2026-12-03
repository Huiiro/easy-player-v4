<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PlayerFrostedGlassSettings } from '@/constants'
import { FrostedGlassRenderer } from './frostedGlassRenderer'

const props = defineProps<{
  coverSrc: string | null
  primary: string
  secondary: string
  tertiary: string
  active: boolean
  reducedMotion: boolean
  energy: number
  settings: Readonly<PlayerFrostedGlassSettings>
}>()
const emit = defineEmits<{ ready: [] }>()
const canvas = ref<HTMLCanvasElement>()
const image = ref<HTMLImageElement>()
const webglReady = ref(false)
const palette = computed(() => [props.primary, props.secondary, props.tertiary] as const)
const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
let renderer: FrostedGlassRenderer | undefined
let observer: ResizeObserver | undefined
let uploadedArtwork: HTMLImageElement | null = null

function getArtwork(): HTMLImageElement | null {
  return image.value?.complete && image.value.naturalWidth ? image.value : null
}

function syncArtwork(): void {
  if (!renderer || (props.coverSrc && !image.value?.complete)) return
  const artwork = getArtwork()
  if (artwork && artwork === uploadedArtwork) return
  uploadedArtwork = artwork
  renderer.setArtwork({ artwork, colors: palette.value })
}

function syncActivity(): void {
  renderer?.setActivity(props.active, props.reducedMotion || motion.matches)
}

function releaseRenderer(): void {
  webglReady.value = false
  observer?.disconnect()
  renderer?.dispose()
  renderer = undefined
  uploadedArtwork = null
}

onMounted(() => {
  const element = canvas.value
  if (element) {
    try {
      uploadedArtwork = getArtwork()
      renderer = new FrostedGlassRenderer(
        element,
        { artwork: uploadedArtwork, colors: palette.value },
        props.settings
      )
      renderer.setEnergy(props.energy)
      syncActivity()
      observer = new ResizeObserver(() => renderer?.resize())
      observer.observe(element)
      element.addEventListener('webglcontextlost', releaseRenderer, { once: true })
      motion.addEventListener('change', syncActivity)
      webglReady.value = true
    } catch {
      releaseRenderer()
    }
  }
  emit('ready')
})

watch([palette, () => props.coverSrc], syncArtwork, { flush: 'post' })
watch([() => props.active, () => props.reducedMotion], syncActivity)
watch(
  () => props.settings,
  (settings) => renderer?.setSettings(settings)
)
watch(
  () => props.energy,
  (energy) => renderer?.setEnergy(energy)
)
onBeforeUnmount(() => {
  if (canvas.value) canvas.value.style.visibility = 'hidden'
  canvas.value?.removeEventListener('webglcontextlost', releaseRenderer)
  motion.removeEventListener('change', syncActivity)
  releaseRenderer()
})
</script>

<template>
  <div class="frosted-glass-background" aria-hidden="true">
    <div
      v-show="!webglReady"
      class="frosted-glass-fallback"
      :style="{
        '--glass-primary': primary,
        '--glass-secondary': secondary,
        '--glass-tertiary': tertiary,
        '--glass-brightness': settings.brightness / 100,
        '--glass-frost-blur': `${(11 * settings.frost) / 100}px`,
        '--glass-wire-alpha': (31 / 255) * (settings.wire / 100)
      }"
    >
      <img
        v-if="coverSrc"
        :key="coverSrc"
        ref="image"
        :src="coverSrc"
        alt=""
        crossorigin="anonymous"
        @load="syncArtwork"
        @error="syncArtwork"
      />
    </div>
    <canvas ref="canvas" class="frosted-glass-canvas" :class="{ 'is-rendered': webglReady }" />
  </div>
</template>

<style scoped>
.frosted-glass-background,
.frosted-glass-fallback,
.frosted-glass-fallback::after,
.frosted-glass-canvas {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.frosted-glass-fallback {
  filter: brightness(var(--glass-brightness));
  background: linear-gradient(
    135deg,
    rgb(var(--glass-primary)),
    rgb(var(--glass-secondary)),
    rgb(var(--glass-tertiary))
  );
}
.frosted-glass-fallback img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scale(1.2);
  filter: blur(var(--glass-frost-blur));
}
.frosted-glass-fallback::after {
  content: '';
  background:
    repeating-linear-gradient(
      0deg,
      rgb(208 222 213 / var(--glass-wire-alpha)) 0 1px,
      transparent 1px 22px
    ),
    repeating-linear-gradient(
      90deg,
      rgb(208 222 213 / var(--glass-wire-alpha)) 0 1px,
      transparent 1px 22px
    ),
    radial-gradient(ellipse at 14% 19%, #d4e3dc45, transparent 55%),
    linear-gradient(150deg, #10202865, #07101aa8);
}
.frosted-glass-canvas {
  width: 100%;
  height: 100%;
  visibility: hidden;
}
.frosted-glass-canvas.is-rendered {
  visibility: visible;
}
</style>
