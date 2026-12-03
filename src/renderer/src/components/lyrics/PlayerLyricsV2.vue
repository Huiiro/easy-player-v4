<script setup lang="ts">
import InstrumentalNotice from './InstrumentalNotice.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, toValue, watch } from 'vue'
import { LyricLine, LyricSource, resolveLyrics } from '@/services/lyrics'
import { createSourceRequestScope } from '@/services/sourceRequests'
import { useUIStore } from '@/stores/ui/uiStore'
import { LyricSpring } from './lyricSpring'
import { LyricClock } from './lyricClock'
import { withLyricInterludes } from './lyricInterlude'
import {
  createLyricWaveTimeline,
  lyricWaveLift,
  LYRIC_WAVE_TAIL_MS,
  sampleLyricWave,
  type LyricWaveTimeline
} from './lyricWave'

const props = withDefaults(
  defineProps<{
    song: {
      id: number
      audio: string
      title?: string
      artist?: string | null
      album?: string | null
    } | null
    sourceOrder: LyricSource[]
    currentTime: number | (() => number)
    isPlaying?: boolean
    forcedSource?: LyricSource | 'auto'
    autoSearchNetwork?: boolean
    reloadToken?: number
    layoutToken?: number
    alignMode?: 'left' | 'center' | 'right'
    allowTransform?: boolean
    darkText?: boolean
  }>(),
  {
    alignMode: 'left',
    allowTransform: true,
    forcedSource: 'auto',
    autoSearchNetwork: true,
    reloadToken: 0,
    layoutToken: 0,
    darkText: false,
    isPlaying: false
  }
)
const emit = defineEmits<{ seek: [positionMs: number] }>()

function groupCharacters<T>(characters: T[], valueOf: (character: T) => string): T[][] {
  const groups: T[][] = []
  let current: T[] = []
  for (const character of characters) {
    current.push(character)
    if (/\s/u.test(valueOf(character))) {
      groups.push(current)
      current = []
    }
  }
  if (current.length) groups.push(current)
  return groups
}

const groupTimedCharacters = (characters: LyricLine['chars']): NonNullable<LyricLine['chars']>[] =>
  groupCharacters(characters ?? [], (character) => character.char)

const groupTextCharacters = (text: string): string[][] =>
  groupCharacters(Array.from(text), (character) => character)

const ui = useUIStore()
// The player uses 2.4rem as 1×; scale pixel-based effects without changing their timing.
const lyricMotionScale = computed(() => ui.lyricsFontSize / 2.4)
const sourceRequests = createSourceRequestScope()
const lyrics = shallowRef<LyricLine[]>([])
const source = ref<LyricSource | null>(null)
const instrumental = ref(false)
const viewportRef = ref<HTMLElement>()
const lineRefs = ref<HTMLElement[]>([])
const isUserScrolling = ref(false)
const scrollSpring = new LyricSpring()
const rowSprings = new Map<number, LyricSpring>()
const rowOffsets = new Map<HTMLElement, number>()
let rowMotionStartedAt = 0
let rowTarget = Number.NaN
let rowFocus = -1
let motionRaf = 0
let motionTime = 0
let expectedScroll = 0
let visualScroll = 0
let trackOffset = 0
let scrollLimit = 0
let scrollRebaseDistance = 0
let paddedViewportHeight = 0
let paddedAnchor = -1
let resizeObserver: ResizeObserver | undefined
let lineVisibilityObserver: IntersectionObserver | undefined
const visibleLineIndices = shallowRef(new Set<number>())

function observeVisibleLines(): void {
  lineVisibilityObserver?.disconnect()
  visibleLineIndices.value = new Set()
  const viewport = viewportRef.value
  if (!viewport || isUnmounted) return
  const indices = new WeakMap<Element, number>()
  // Keep the real row heights for seeking and scrolling, but only allocate
  // filtered/transformed surfaces near the viewport. Include a trailing margin
  // so spring offsets and fast manual scrolling do not reveal unstyled rows.
  lineVisibilityObserver = new IntersectionObserver(
    (entries) => {
      const visible = new Set(visibleLineIndices.value)
      let changed = false
      for (const entry of entries) {
        const index = indices.get(entry.target)
        if (index === undefined || entry.isIntersecting === visible.has(index)) continue
        changed = true
        const element = entry.target as HTMLElement
        if (entry.isIntersecting) {
          visible.add(index)
          const spring = rowSprings.get(index)
          const offset = motionRaf && spring ? visualScroll - spring.position : 0
          setRowOffset(element, offset)
        } else {
          visible.delete(index)
          rowSprings.delete(index)
          setRowOffset(element, 0)
        }
      }
      if (changed) visibleLineIndices.value = visible
    },
    { root: viewport, rootMargin: '300px 0px' }
  )
  lineRefs.value.forEach((element, index) => {
    indices.set(element, index)
    lineVisibilityObserver!.observe(element)
  })
}
const trackRef = ref<HTMLElement>()
const enableAutoScroll = computed(() => {
  return !isUserScrolling.value
})
let scrollTimer: ReturnType<typeof setTimeout> | null = null
let snapTimer: ReturnType<typeof setTimeout> | null = null
let snapRaf = 0
let lyricLoadId = 0
let isUnmounted = false
const currentIndex = ref(0)
const activeIndices = ref<number[]>([0])
const activeIndexSet = computed(() => new Set(activeIndices.value))
const sweepIndices = ref<number[]>([0])
const sweepIndexSet = computed(() => new Set(sweepIndices.value))
const hasUntimedLyrics = computed(
  () => lyrics.value.length > 0 && lyrics.value.every((line) => line.untimed)
)
const clock = new LyricClock()
let sweepRaf = 0
let lastSweepPaint = -Infinity
interface SweepElement {
  element: HTMLElement
  width: number
  start?: number
  duration: number
  emphasisStart?: number
  emphasisDuration: number
  settleDuration: number
  previous: number
  previousEmphasis: number
  previousLift: number
}
interface SweepLine {
  elements: SweepElement[]
  interludeElement: HTMLElement | null
  wave: LyricWaveTimeline
  waveCenters: Float64Array
}
const MAX_CHARACTER_BLEND_MS = 120
const MAX_BLENDABLE_GAP_MS = 80
const MIN_CHARACTER_OVERLAP_MS = 40
const DISTRIBUTED_CHARACTER_SPAN = 1.65
let sweepLines = new Map<number, SweepLine>()
function updateAutomaticLyricsMetrics(): void {
  if (ui.autoAdjustLyricsDisplay) ui.adjustLyricsDisplay()
}

function handleWindowResize(): void {
  updateAutomaticLyricsMetrics()
  requestSnapToCurrent()
}

// Active rows (including overlapping voices and outgoing waves) only change at
// a start, end or wave-tail boundary. Re-evaluate immediately on backward seeks.
let lastSelectionTime = Infinity
let nextSelectionTime = -Infinity
let previousShowTails = false
function updateLineSelection(time: number): void {
  const showTails = ui.karaokeAnimation !== 'float' && !ui.reduceMotion && props.allowTransform
  if (time >= lastSelectionTime && time < nextSelectionTime && showTails === previousShowTails)
    return
  lastSelectionTime = time
  nextSelectionTime = Infinity
  previousShowTails = showTails
  const active: number[] = []
  const tails: number[] = []
  let fallback = 0
  const lines = lyrics.value
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.timeMs > time) {
      nextSelectionTime = Math.min(nextSelectionTime, line.timeMs)
      continue
    }
    fallback = i
    if (line.untimed) continue
    const end = line.endMs ?? lines[i + 1]?.timeMs ?? line.timeMs + 5000
    if (time < end) {
      active.push(i)
      nextSelectionTime = Math.min(nextSelectionTime, end)
    } else if (showTails && time < end + LYRIC_WAVE_TAIL_MS && line.text.trim()) {
      tails.push(i)
      nextSelectionTime = Math.min(nextSelectionTime, end + LYRIC_WAVE_TAIL_MS)
    }
  }
  if (!active.length) active.push(fallback)
  if (!sameIndices(active, activeIndices.value)) activeIndices.value = active
  const sweep = active.concat(tails.filter((index) => !active.includes(index)))
  if (!sameIndices(sweep, sweepIndices.value)) sweepIndices.value = sweep
  currentIndex.value = active[0]
}

function sameIndices(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

async function load(): Promise<void> {
  sourceRequests.cancelAll()
  const loadId = ++lyricLoadId
  stopMotion()
  cancelAnimationFrame(sweepRaf)
  sweepRaf = 0
  lastSelectionTime = Infinity
  sweepLines.clear()
  lineVisibilityObserver?.disconnect()
  visibleLineIndices.value = new Set()
  writeScroll(0)
  if (scrollTimer) clearTimeout(scrollTimer)
  isUserScrolling.value = false
  currentIndex.value = 0
  activeIndices.value = [0]
  sweepIndices.value = [0]
  clearRowMotion()
  rowTarget = Number.NaN
  lyrics.value = []
  source.value = null
  instrumental.value = false
  lineRefs.value = []
  const song = props.song
  if (!song) return
  const call = sourceRequests.start('lyrics')
  let result: Awaited<ReturnType<typeof resolveLyrics>>
  try {
    result = await resolveLyrics(
      song,
      props.sourceOrder,
      props.forcedSource,
      props.autoSearchNetwork,
      ui.preferWordTimedNetworkLyrics,
      { ...call.options, isCurrent: call.isCurrent }
    ).finally(call.finish)
  } catch (error) {
    if (!isUnmounted && loadId === lyricLoadId) console.warn('Unable to load lyrics', error)
    return
  }
  if (isUnmounted || loadId !== lyricLoadId) return
  lyrics.value = withLyricInterludes(result.lines)
  source.value = result.source
  instrumental.value = result.instrumental === true
}

const scheduleSnapToCurrent = (): void => {
  if (snapTimer) clearTimeout(snapTimer)
  snapTimer = setTimeout(() => {
    snapTimer = null
    requestSnapToCurrent()
  }, 120)
}

const requestSnapToCurrent = (): void => {
  if (snapRaf) cancelAnimationFrame(snapRaf)
  snapRaf = requestAnimationFrame(() => {
    snapRaf = 0
    if (!isUnmounted && !document.hidden) snapToCurrent()
  })
}

// AMLL-inspired separation of layout targets, per-line springs and manual scrolling.
// Commit the visual position before native wheel, keyboard or touch scrolling takes over.
function stopMotion(commit = false): void {
  if (commit && motionRaf) writeScroll(visualScroll)
  cancelAnimationFrame(motionRaf)
  motionRaf = 0
  setTrackOffset(0)
}

function setTrackOffset(offset: number): void {
  if (offset === trackOffset) return
  trackOffset = offset
  const track = trackRef.value
  if (track) track.style.transform = offset ? `translateY(${offset}px)` : ''
}

function setRowOffset(element: HTMLElement, offset: number): void {
  const rounded = Math.round(offset * 8) / 8
  if (rounded === (rowOffsets.get(element) ?? 0)) return
  if (rounded === 0) {
    element.style.removeProperty('--scroll-y')
    rowOffsets.delete(element)
  } else {
    element.style.setProperty('--scroll-y', `${rounded}px`)
    rowOffsets.set(element, rounded)
  }
}

function clearRowMotion(): void {
  rowSprings.clear()
  for (const element of rowOffsets.keys()) element.style.removeProperty('--scroll-y')
  rowOffsets.clear()
}

function writeScroll(value: number): void {
  const viewport = viewportRef.value
  if (!viewport) return
  viewport.scrollTop = value
  expectedScroll = viewport.scrollTop
}

function animateScroll(now: number): void {
  const viewport = viewportRef.value
  if (!viewport) return
  const dt = (now - motionTime) / 1000
  motionTime = now
  let moving = scrollSpring.step(dt, 9)
  visualScroll = Math.max(0, Math.min(scrollLimit, scrollSpring.position))
  // A single continuous transform drives the track. Rebase only on long jumps or at rest.
  if (Math.abs(visualScroll - expectedScroll) >= scrollRebaseDistance) writeScroll(visualScroll)
  setTrackOffset(expectedScroll - visualScroll)
  visibleLineIndices.value.forEach((idx) => {
    let spring = rowSprings.get(idx)
    if (!spring) {
      spring = new LyricSpring(visualScroll)
      rowSprings.set(idx, spring)
    }
    const distance = Math.max(0, idx - currentIndex.value)
    const frequency = Math.max(6.5, 10 - distance * 0.5)
    if (now < rowMotionStartedAt + Math.min(260, distance * 60)) {
      spring.step(dt, frequency, 0.82)
      moving = true
    } else {
      spring.target = rowTarget
      moving = spring.step(dt, frequency, 0.82) || moving
    }
    const element = lineRefs.value[idx]
    if (element) setRowOffset(element, visualScroll - spring.position)
  })
  if (!moving) {
    writeScroll(visualScroll)
    setTrackOffset(0)
    clearRowMotion()
  }
  motionRaf = moving ? requestAnimationFrame(animateScroll) : 0
}

const snapToCurrent = (): void => {
  const viewport = viewportRef.value
  const track = trackRef.value
  const el = lineRefs.value[currentIndex.value]
  const viewportHeight = viewport?.clientHeight
  if (!viewport || !viewportHeight) return
  const anchor = viewportHeight * (hasUntimedLyrics.value ? 0.5 : ui.playerLyricPosition / 100)
  if (paddedViewportHeight !== viewportHeight || paddedAnchor !== anchor) {
    paddedViewportHeight = viewportHeight
    paddedAnchor = anchor
    viewport.style.setProperty('--viewport-padding-top', `${anchor}px`)
    viewport.style.setProperty('--viewport-padding-bottom', `${viewportHeight - anchor}px`)
  }
  if (!el || !track || isUserScrolling.value || hasUntimedLyrics.value) return
  // Native scrollHeight can include overflow from the transformed track.
  scrollLimit = Math.max(0, track.offsetHeight - viewportHeight)
  scrollRebaseDistance = Math.max(120, viewportHeight * 0.6)
  const target = Math.max(0, Math.min(el.offsetTop - anchor + el.offsetHeight / 2, scrollLimit))
  if (ui.reduceMotion || !props.allowTransform) {
    stopMotion()
    writeScroll(target)
    scrollSpring.reset(target)
    clearRowMotion()
    return
  }
  if (!motionRaf) {
    expectedScroll = viewport.scrollTop
    visualScroll = expectedScroll
    scrollSpring.reset(visualScroll)
    if (Math.abs(target - expectedScroll) < 0.5 && !rowSprings.size) return
  }
  scrollSpring.target = target
  if (
    Math.abs(rowTarget - target) > 0.5 ||
    !Number.isFinite(rowTarget) ||
    rowFocus !== currentIndex.value
  ) {
    rowTarget = target
    rowFocus = currentIndex.value
    rowMotionStartedAt = performance.now()
  }
  if (!motionRaf) {
    motionTime = performance.now()
    motionRaf = requestAnimationFrame(animateScroll)
  }
}

const handleInteraction = (): void => {
  if (hasUntimedLyrics.value) return
  if (!isUserScrolling.value) {
    stopMotion(true)
    isUserScrolling.value = true
    clearRowMotion()
  }
  if (scrollTimer) clearTimeout(scrollTimer)
  scrollTimer = setTimeout(() => {
    scrollTimer = null
    isUserScrolling.value = false
    requestSnapToCurrent()
  }, 1500)
}

const handleScroll = (): void => {
  const viewport = viewportRef.value
  // Also accept native scrolling initiated by focus or accessibility tools.
  if (!viewport) return
  const position = viewport.scrollTop
  if (Math.abs(position - expectedScroll) < 1) return
  if (motionRaf) {
    visualScroll = Math.max(0, Math.min(scrollLimit, position - trackOffset))
    stopMotion(true)
  } else {
    expectedScroll = position
  }
  handleInteraction()
}

function handleKeydown(event: KeyboardEvent): void {
  if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
    handleInteraction()
  }
}

function paintLineSweep(index: number, sweepLine: SweepLine, now: number): void {
  const time = clock.read(now)
  const line = lyrics.value[index]
  if (!line || line.untimed) return
  const next = lyrics.value[index + 1]
  const sweepElements = sweepLine.elements
  const duration = Math.max(1, (line.endMs ?? next?.timeMs ?? line.timeMs + 5000) - line.timeMs)
  const lineFill = Math.max(0, Math.min(1, (time - line.timeMs) / duration))
  if (sweepLine.interludeElement) {
    const exit = Math.max(0, Math.min(1, (line.timeMs + duration - time) / 400))
    sweepLine.interludeElement.style.setProperty('--interlude-exit', String(exit))
    sweepElements.forEach(({ element }, index) => {
      const progress = Math.max(0, Math.min(1, lineFill * 3 - index))
      const pulse =
        ui.reduceMotion || !props.allowTransform
          ? 0
          : Math.sin((time - line.timeMs) / 280 - index * 0.8) * 0.07
      element.style.opacity = String(0.3 + progress * 0.7)
      element.style.transform = `scale(${0.75 + progress * 0.25 + pulse})`
    })
    return
  }
  const canLift = props.allowTransform && !ui.reduceMotion
  const float = ui.karaokeAnimation === 'float'
  if (canLift && !float) sampleLyricWave(time, sweepLine.wave, sweepLine.waveCenters)
  sweepElements.forEach((entry, index) => {
    const distributedEmphasisProgress =
      (lineFill *
        Math.max(
          DISTRIBUTED_CHARACTER_SPAN,
          sweepElements.length - 1 + DISTRIBUTED_CHARACTER_SPAN
        ) -
        index) /
      DISTRIBUTED_CHARACTER_SPAN
    const progress =
      entry.start !== undefined
        ? Math.max(0, Math.min(1, (time - entry.start) / entry.duration))
        : Math.max(0, Math.min(1, lineFill * sweepElements.length - index))
    const emphasisProgress =
      entry.emphasisStart !== undefined
        ? Math.max(0, Math.min(1, (time - entry.emphasisStart) / entry.emphasisDuration))
        : Math.max(0, Math.min(1, distributedEmphasisProgress))
    if (entry.start === undefined && ui.lyricsStyle !== 'follow') return
    // Precisely timed lyrics use a two-stage sweep. The leading color lifts
    // the glyph group first, then the final highlight catches up.
    let emphasis: number
    if (entry.start !== undefined) {
      const riseDuration = Math.max(1, entry.emphasisDuration - entry.settleDuration)
      emphasis = Math.max(
        0,
        Math.min(1, (time - (entry.emphasisStart ?? entry.start)) / riseDuration)
      )
    } else {
      emphasis = emphasisProgress + 2.2 * emphasisProgress ** 3 * (1 - emphasisProgress)
    }
    // A shared, time-smoothed crest raises neighboring glyphs together.
    // Highlighting keeps its original exact source timing.
    let lift: number
    if (!canLift) {
      lift = 0
    } else if (float) {
      const floatProgress =
        entry.emphasisStart === undefined
          ? emphasisProgress
          : Math.max(
              0,
              Math.min(1, (time - entry.emphasisStart + 80) / Math.max(800, entry.emphasisDuration))
            )
      lift = floatProgress * floatProgress * (3 - 2 * floatProgress)
    } else {
      lift = lyricWaveLift(time, index, sweepLine.waveCenters, sweepLine.wave)
    }
    if (entry.previousLift !== lift) {
      entry.previousLift = lift
      entry.element.style.setProperty('--lift', String(lift))
    }
    if (entry.previousEmphasis !== emphasis) {
      entry.previousEmphasis = emphasis
      entry.element.style.setProperty('--emphasis', String(emphasis))
    }
    if (entry.previous === progress) return
    const wasSolid = entry.previous <= 0 || entry.previous >= 1
    entry.previous = progress
    entry.element.style.setProperty('--progress', String(progress))
    if (progress === 0 || progress === 1) {
      entry.element.dataset.fill = progress ? 'complete' : 'pending'
      return
    }
    if (wasSolid) delete entry.element.dataset.fill
    const edgeEnvelope = Math.max(0, Math.min(1, progress / 0.18, (1 - progress) / 0.18))
    const edgeWidth =
      Math.min(entry.width, Math.max(6 * lyricMotionScale.value, entry.width * 0.34)) * edgeEnvelope
    const sweepPosition = progress * entry.width
    const seamOverlap = edgeWidth > 0 ? 1.5 * lyricMotionScale.value : 0
    entry.element.style.setProperty(
      '--fill-size',
      `${Math.min(entry.width, Math.max(0, sweepPosition - edgeWidth / 2 + seamOverlap))}px`
    )
    entry.element.style.setProperty('--edge-size', `${edgeWidth}px`)
    entry.element.style.setProperty('--edge-position', `${sweepPosition - edgeWidth / 2}px`)
  })
}

function paintSweep(now: number): void {
  sweepLines.forEach((sweepLine, index) => paintLineSweep(index, sweepLine, now))
}

function animateSweep(now: number): void {
  sweepRaf = 0
  if (document.hidden || !lyrics.value.length || hasUntimedLyrics.value || isUnmounted) return
  updateLineSelection(clock.read(now))
  const moving = clock.isMoving(now)
  if (!moving || now - lastSweepPaint >= 1000 / 30 - 1) {
    paintSweep(now)
    lastSweepPaint = now
  }
  if (sweepLines.size && moving) sweepRaf = requestAnimationFrame(animateSweep)
}

function refreshSweepElements(): void {
  sweepLines.clear()
  for (const lineIndex of sweepIndices.value) {
    const line = lineRefs.value[lineIndex]
    const lyric = lyrics.value[lineIndex]
    if (!lyric) continue
    const selector =
      ui.lyricsStyle === 'follow'
        ? '.lyric-karaoke-char, .lyric-char, .interlude-dot'
        : '.lyric-karaoke-char, .interlude-dot'
    const elements = Array.from(line?.querySelectorAll<HTMLElement>(selector) ?? [])
    if (!elements.length) continue
    const sweepElements = elements.map((element, index) => {
      const start = element.dataset.start === undefined ? undefined : Number(element.dataset.start)
      const sourceDuration = Math.max(1, Number(element.dataset.duration) || 1)
      const previous = elements[index - 1]
      const previousStart = Number(previous?.dataset.start)
      const previousDuration = Math.max(1, Number(previous?.dataset.duration) || 1)
      const gap =
        start === undefined || !Number.isFinite(previousStart)
          ? Number.POSITIVE_INFINITY
          : start - (previousStart + previousDuration)
      // Run adjacent glyphs as a continuous wave instead of isolated pops. A
      // following glyph becomes visible while its predecessor is still settling;
      // explicit pauses in the timed source remain untouched.
      const blend =
        index > 0 && start !== undefined && gap <= MAX_BLENDABLE_GAP_MS
          ? Math.min(
              MAX_CHARACTER_BLEND_MS,
              Math.max(sourceDuration * 0.55, gap + MIN_CHARACTER_OVERLAP_MS)
            )
          : 0
      const settleDuration =
        start === undefined ? 0 : Math.min(280, Math.max(160, sourceDuration * 1.2))
      return {
        element,
        width: element.offsetWidth,
        start,
        duration: sourceDuration,
        emphasisStart: start === undefined ? undefined : start - blend,
        emphasisDuration: sourceDuration + blend + settleDuration,
        settleDuration,
        previous: -1,
        previousEmphasis: -1,
        previousLift: -1
      }
    })
    const distributedDuration =
      Math.max(
        1,
        (lyric.endMs ?? lyrics.value[lineIndex + 1]?.timeMs ?? lyric.timeMs + 5000) - lyric.timeMs
      ) / Math.max(1, elements.length)
    const wave = createLyricWaveTimeline(
      sweepElements.map((entry, index) => ({
        start: entry.start ?? lyric.timeMs + index * distributedDuration,
        duration: entry.start === undefined ? distributedDuration : entry.duration
      }))
    )
    sweepLines.set(lineIndex, {
      elements: sweepElements,
      wave,
      waveCenters: new Float64Array(wave.length),
      interludeElement: line?.querySelector<HTMLElement>('.lyric-interlude') ?? null
    })
  }
  const now = performance.now()
  paintSweep(now)
  if (!sweepRaf && !document.hidden && sweepLines.size && clock.isMoving(now))
    sweepRaf = requestAnimationFrame(animateSweep)
}

const updatePlayback = (): void => {
  const time = toValue(props.currentTime)
  clock.sample(Number.isFinite(time) ? time : 0, performance.now(), props.isPlaying)
  if (!document.hidden && !sweepRaf && lyrics.value.length && !hasUntimedLyrics.value)
    sweepRaf = requestAnimationFrame(animateSweep)
}

// Share the six possible depth styles. Stable identities let v-memo skip rows
// whose appearance is unchanged when a line starts or enters the viewport.
const flatLine = { transform: 'none', filter: 'none', opacity: 1 }
const scrollingLine = { ...flatLine, opacity: 0.6 }
const offscreenStyles = Array.from({ length: 6 }, (_, depth) => ({
  ...flatLine,
  opacity: 1 - Math.min(depth * 0.22, 0.75)
}))
const depthStyles = computed(() => {
  const transform =
    props.allowTransform && !ui.reduceMotion ? 'translateY(var(--scroll-y, 0px))' : 'none'
  return offscreenStyles.map(({ opacity }, depth) => ({
    transform,
    opacity,
    filter: depth ? `blur(${depth * 1.2 * lyricMotionScale.value}px)` : 'none',
    zIndex: depth ? undefined : 10
  }))
})
const nearbyDepths = computed(() => {
  const depths = new Map<number, number>()
  for (const index of activeIndices.value) {
    for (let offset = -4; offset <= 4; offset++) {
      const row = index + offset
      depths.set(row, Math.min(depths.get(row) ?? 5, Math.abs(offset)))
    }
  }
  return depths
})
function lineStyle(idx: number): typeof flatLine {
  if (lyrics.value[idx].untimed) return flatLine
  const depth = nearbyDepths.value.get(idx) ?? 5
  if (!visibleLineIndices.value.has(idx)) return offscreenStyles[depth]
  if (isUserScrolling.value) return depth === 0 ? flatLine : scrollingLine
  return depthStyles.value[depth]
}

function getLineAlignment(line: LyricLine): 'left' | 'center' | 'right' {
  return line.vocalPosition ?? props.alignMode
}

function canSeekLine(line: LyricLine): boolean {
  return !line.untimed && !!line.text.trim() && Number.isFinite(line.timeMs)
}

function onClickLyric(line: LyricLine): void {
  if (!canSeekLine(line)) return
  if (scrollTimer) clearTimeout(scrollTimer)
  scrollTimer = null
  isUserScrolling.value = false
  emit('seek', line.timeMs)
  void nextTick(requestSnapToCurrent)
}

watch(
  [
    () => props.song?.id,
    () => props.song?.audio,
    () => props.sourceOrder.join('|'),
    () => props.forcedSource,
    () => props.autoSearchNetwork,
    () => ui.preferWordTimedNetworkLyrics,
    () => props.reloadToken
  ],
  () => void load(),
  { immediate: true }
)

watch(
  currentIndex,
  (index, oldIndex) => {
    const collapsedHeight =
      oldIndex !== undefined &&
      index > oldIndex &&
      !lyrics.value[oldIndex]?.untimed &&
      !lyrics.value[oldIndex]?.text.trim()
        ? (lineRefs.value[oldIndex]?.offsetHeight ?? 0)
        : 0
    void nextTick(() => {
      if (collapsedHeight > 0 && viewportRef.value) {
        stopMotion(true)
        writeScroll(Math.max(0, expectedScroll - collapsedHeight))
        scrollSpring.reset(expectedScroll)
        clearRowMotion()
        rowTarget = Number.NaN
        rowFocus = -1
      }
      if (enableAutoScroll.value) requestSnapToCurrent()
    })
  },
  {
    immediate: true
  }
)

watch(sweepIndices, () => void nextTick(refreshSweepElements), { flush: 'post' })
watch(lyrics, () => void nextTick(observeVisibleLines), { flush: 'post' })

watch(
  [lyrics, source],
  () => {
    updatePlayback()
    void nextTick(refreshSweepElements)
    requestSnapToCurrent()
  },
  { flush: 'post' }
)

watch(
  [
    () => ui.lyricsFontSize,
    () => ui.lyricsFontPadding,
    () => ui.showLyricsTranslation,
    () => ui.showLyricsRomanization
  ],
  () => {
    void nextTick(refreshSweepElements)
    scheduleSnapToCurrent()
  }
)

watch(
  () => ui.autoAdjustLyricsDisplay,
  (enabled) => {
    if (enabled) updateAutomaticLyricsMetrics()
    scheduleSnapToCurrent()
  }
)

watch(
  () => props.alignMode,
  () => scheduleSnapToCurrent()
)
watch(
  () => props.layoutToken,
  () => scheduleSnapToCurrent()
)
watch(() => ui.playerLyricPosition, requestSnapToCurrent)

watch(
  [
    () => ui.showLyricsRomanization,
    () => ui.lyricsStyle,
    () => ui.karaokeAnimation,
    () => ui.reduceMotion,
    () => props.allowTransform
  ],
  refreshSweepElements,
  { flush: 'post' }
)

function refreshFontLayout(): void {
  if (isUnmounted) return
  refreshSweepElements()
  scheduleSnapToCurrent()
}
function handleVisibilityChange(): void {
  if (document.hidden) {
    stopMotion(true)
    clearRowMotion()
    cancelAnimationFrame(sweepRaf)
    sweepRaf = 0
  } else {
    updatePlayback()
    requestSnapToCurrent()
  }
}
watch(
  [() => ui.playerLyricsFontFamily, () => ui.customFontFamily, () => ui.playerLyricsFontWeight],
  () => void nextTick(refreshFontLayout),
  { flush: 'post' }
)
watch([() => ui.reduceMotion, () => props.allowTransform], () => requestSnapToCurrent())
watch([() => toValue(props.currentTime), () => props.isPlaying], updatePlayback, {
  immediate: true
})

onMounted(() => {
  updateAutomaticLyricsMetrics()
  observeVisibleLines()
  snapToCurrent()
  const viewport = viewportRef.value
  viewport?.addEventListener('scroll', handleScroll, {
    passive: true
  })
  window.addEventListener('resize', handleWindowResize)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  document.fonts.addEventListener('loadingdone', refreshFontLayout)
  resizeObserver = new ResizeObserver(() => requestSnapToCurrent())
  if (viewport) resizeObserver.observe(viewport)
  if (trackRef.value) resizeObserver.observe(trackRef.value)
})

onUnmounted(() => {
  sourceRequests.cancelAll()
  isUnmounted = true
  lyricLoadId += 1
  const viewport = viewportRef.value
  viewport?.removeEventListener('scroll', handleScroll)
  window.removeEventListener('resize', handleWindowResize)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  document.fonts.removeEventListener('loadingdone', refreshFontLayout)
  if (snapRaf) cancelAnimationFrame(snapRaf)
  if (scrollTimer) clearTimeout(scrollTimer)
  if (snapTimer) clearTimeout(snapTimer)
  stopMotion()
  clearRowMotion()
  cancelAnimationFrame(sweepRaf)
  sweepLines.clear()
  resizeObserver?.disconnect()
  lineVisibilityObserver?.disconnect()
  lineRefs.value = []
})
</script>

<template>
  <div
    ref="viewportRef"
    class="lyric-viewport"
    :style="[ui.getPlayerLyricsFontStyle, { '--lyric-motion-scale': lyricMotionScale }]"
    :class="[
      props.darkText && 'player-lyrics--dark-text',
      ui.karaokeAnimation === 'float' && 'lyric-viewport--float',
      ui.reduceMotion && 'reduce-motion',
      !props.allowTransform && 'no-transform'
    ]"
    tabindex="0"
    @wheel.passive="handleInteraction"
    @touchmove.passive="handleInteraction"
    @keydown="handleKeydown"
  >
    <InstrumentalNotice v-if="instrumental" />
    <div v-else ref="trackRef" class="lyric-track">
      <div
        v-for="(line, idx) in lyrics"
        :key="idx"
        ref="lineRefs"
        v-memo="[
          line,
          lineStyle(idx),
          visibleLineIndices.has(idx),
          activeIndexSet.has(idx),
          sweepIndexSet.has(idx),
          ui.showLyricsTranslation,
          ui.showLyricsRomanization,
          ui.lyricsStyle,
          alignMode
        ]"
        class="lyric-line"
        :class="{
          'lyric-line--seekable': canSeekLine(line),
          'lyric-line--offscreen': !visibleLineIndices.has(idx),
          'lyric-line--interlude': !line.untimed && !line.text.trim(),
          'lyric-line--pending-interlude':
            !line.untimed && !line.text.trim() && !activeIndexSet.has(idx),
          'lyric-line--voice-left': line.vocalPosition === 'left',
          'lyric-line--voice-right': line.vocalPosition === 'right',
          'lyric-line--chorus': line.isChorus,
          'lyric-line--background': line.isBackground
        }"
        :style="lineStyle(idx)"
        :role="canSeekLine(line) ? 'button' : undefined"
        :tabindex="canSeekLine(line) ? 0 : undefined"
        :aria-label="canSeekLine(line) ? line.text : undefined"
        @click="onClickLyric(line)"
        @keydown.enter.stop.prevent="onClickLyric(line)"
        @keydown.space.stop.prevent="onClickLyric(line)"
      >
        <div
          v-if="!line.untimed && !line.text.trim()"
          class="lyric-interlude"
          :class="{ 'is-active': activeIndexSet.has(idx) }"
          :style="{
            justifyContent:
              getLineAlignment(line) === 'left'
                ? 'flex-start'
                : getLineAlignment(line) === 'right'
                  ? 'flex-end'
                  : 'center'
          }"
          role="status"
          aria-label="间奏"
        >
          <span v-for="dot in 3" :key="dot" class="interlude-dot" aria-hidden="true" />
        </div>
        <!-- 主歌词 -->
        <div v-else class="lyric-main" :style="{ textAlign: getLineAlignment(line) }">
          <template v-if="ui.showLyricsRomanization && line.rubySegments?.length">
            <ruby
              v-for="(segment, segmentIndex) in line.rubySegments"
              :key="segmentIndex"
              class="lyric-ruby"
            >
              <template v-if="sweepIndexSet.has(idx)">
                <span
                  v-for="(char, charIdx) in segment.chars"
                  :key="charIdx"
                  class="lyric-karaoke-char"
                  :data-start="char.start"
                  :data-duration="char.duration"
                >
                  {{ char.char }}
                </span>
              </template>
              <span v-else>{{ segment.text }}</span>
              <rt>{{ segment.romanization }}</rt>
            </ruby>
          </template>
          <template v-else>
            <div v-if="line.untimed" class="lyric-plain">
              {{ line.text }}
            </div>
            <div v-else-if="sweepIndexSet.has(idx)">
              <!-- 逐字歌词 -->
              <template v-if="line.chars?.length">
                <span
                  v-for="(group, groupIndex) in groupTimedCharacters(line.chars)"
                  :key="groupIndex"
                  class="lyric-word"
                >
                  <span
                    v-for="(char, charIdx) in group"
                    :key="charIdx"
                    class="lyric-karaoke-char"
                    :data-start="char.start"
                    :data-duration="char.duration"
                  >
                    {{ char.char }}
                  </span>
                </span>
              </template>
              <span
                v-else-if="ui.lyricsStyle !== 'follow'"
                class="lyric-highlight"
                :class="ui.lyricsStyle === 'glow' && 'lyric-glow'"
                >{{ line.text }}</span
              >
              <template v-else>
                <span
                  v-for="(group, groupIndex) in groupTextCharacters(line.text)"
                  :key="groupIndex"
                  class="lyric-word"
                >
                  <span v-for="(char, charIdx) in group" :key="charIdx" class="lyric-char">
                    {{ char }}
                  </span>
                </span>
              </template>
            </div>
            <div v-else>
              {{ line.text }}
            </div>
          </template>
          <div
            v-if="ui.showLyricsRomanization && line.romanization && !line.rubySegments?.length"
            class="lyric-romanization"
          >
            {{ line.romanization }}
          </div>
          <!-- 翻译 -->
          <div v-if="ui.showLyricsTranslation && line.translation" class="lyric-translation">
            {{ line.translation }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* A row's spring moves its box without invalidating the styles of every glyph inside it. */
@property --scroll-y {
  syntax: '<length>';
  inherits: false;
  initial-value: 0px;
}

.lyric-viewport {
  position: relative;
  min-height: 0;
  min-width: 0;
  overflow-anchor: none;
  box-sizing: border-box;
  overflow: auto;
  overflow-x: hidden;
  overflow-wrap: break-word;
  word-break: keep-all;
  word-wrap: break-word;
  scroll-behavior: auto;
  scrollbar-width: none;
  height: 100%;
  user-select: none;
  mask-image: linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%);
}

.lyric-viewport::-webkit-scrollbar {
  display: none;
}

.lyric-track {
  /* Keep lyric length and viewport padding out of the parent's intrinsic size. */
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  padding-inline: 0;
  padding-top: var(--viewport-padding-top, 25vh);
  padding-bottom: var(--viewport-padding-bottom, 75vh);
}

.lyric-line {
  min-height: calc(var(--lrc-size) * 2.8);
  display: flex;
  flex-direction: column;
  justify-content: center;
  position: relative;
  padding: var(--lrc-padding) 40px;
  transition: opacity 350ms ease;
  transform-origin: center center;
}

.lyric-line--interlude {
  max-height: calc(var(--lrc-size) * 2.8 + var(--lrc-padding) * 2);
  overflow: hidden;
}

.lyric-line--offscreen {
  /* Release old filter surfaces immediately instead of animating them away. */
  transition: none;
}

.lyric-line--background {
  min-height: calc(var(--lrc-size) * 2.15);
}

.lyric-line--background .lyric-main {
  padding-inline: calc(var(--lrc-padding) + 72px);
  font-size: calc(var(--lrc-size) * 0.72);
  font-weight: max(100, calc(var(--player-lyrics-font-weight, 700) - 100));
  opacity: 0.82;
}

.lyric-line--chorus .lyric-main {
  letter-spacing: 0.02em;
}

.lyric-line--pending-interlude {
  min-height: 0;
  max-height: 0;
  padding-block: 0;
  opacity: 0 !important;
  pointer-events: none;
}

.reduce-motion .lyric-line,
.reduce-motion .lyric-karaoke-char {
  transition: none;
}

.lyric-main {
  min-width: 0;
  max-width: 100%;
  padding: 0 calc(var(--lrc-padding) + 40px);
  color: var(--lrc-default);
  font-size: var(--lrc-size);
  line-height: var(--lrc-height);
  font-weight: var(--player-lyrics-font-weight, 700);
  letter-spacing: 0.025em;
  overflow-wrap: anywhere;
  word-break: normal;
  white-space: pre-line;
}

.lyric-plain {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  word-break: break-word;
}

.lyric-translation {
  margin-top: 10px;
  font-size: var(--lrc-translate-size);
  color: var(--lrc-translate);
}

.lyric-romanization {
  margin-top: 0.3rem;
  color: color-mix(in srgb, var(--lrc-translate) 88%, var(--lrc-default));
  font-size: calc(var(--lrc-translate-size) * 0.92);
  letter-spacing: 0.025em;
}

.lyric-ruby {
  ruby-position: over;
  ruby-align: center;
  white-space: pre;
}

.lyric-ruby rt {
  color: color-mix(in srgb, var(--lrc-translate) 88%, var(--lrc-default));
  font-size: 0.42em;
  font-weight: max(100, calc(var(--player-lyrics-font-weight, 700) - 100));
  letter-spacing: 0.025em;
  user-select: text;
}

.lyric-highlight {
  color: var(--lrc-highlight);
}
.lyric-glow {
  text-shadow:
    0 0 calc(4px * var(--lyric-motion-scale))
      color-mix(in srgb, var(--lrc-highlight) 80%, transparent),
    0 0 calc(4px * var(--lyric-motion-scale))
      color-mix(in srgb, var(--lrc-highlight) 60%, transparent),
    0 0 calc(8px * var(--lyric-motion-scale))
      color-mix(in srgb, var(--lrc-highlight) 40%, transparent);
}

.lyric-interlude {
  display: flex;
  align-items: center;
  gap: 0.38em;
  min-height: calc(var(--lrc-size) * 1.5);
  padding: 0 calc(var(--lrc-padding) + 40px);
  font-size: var(--lrc-size);
  opacity: 0.3;
}
.lyric-interlude.is-active {
  opacity: var(--interlude-exit, 1);
}
.interlude-dot {
  width: 0.32em;
  height: 0.32em;
  border-radius: 50%;
  background: var(--lrc-highlight);
  opacity: 0.3;
  will-change: transform, opacity;
}
.lyric-char,
.lyric-karaoke-char {
  display: inline-block;
  white-space: pre;
  color: transparent;
  background-image:
    linear-gradient(
      to right,
      var(--lrc-highlight) 0%,
      var(--lrc-highlight) 12%,
      color-mix(in srgb, var(--lrc-highlight) 72%, var(--lrc-default)) 38%,
      color-mix(in srgb, var(--lrc-highlight) 32%, var(--lrc-default)) 72%,
      var(--lrc-default) 100%
    ),
    linear-gradient(to right, var(--lrc-highlight), var(--lrc-highlight)),
    linear-gradient(to right, var(--lrc-default), var(--lrc-default));
  background-size:
    var(--edge-size, 0px) 100%,
    var(--fill-size, 0px) 100%,
    100% 100%;
  background-position:
    var(--edge-position, 0px) center,
    left center,
    left center;
  background-repeat: no-repeat;
  background-clip: text;
  -webkit-background-clip: text;
}
.lyric-viewport [data-fill='pending'] {
  background-image: none;
  color: var(--lrc-default);
}
.lyric-viewport [data-fill='complete'] {
  background-image: none;
  color: var(--lrc-highlight);
}
.lyric-word {
  display: inline-block;
  max-width: 100%;
  white-space: normal;
  vertical-align: bottom;
}
.lyric-karaoke-char {
  font-size: inherit;
  transform: translateY(calc(var(--lift, 0) * -3px * var(--lyric-motion-scale)))
    scale(calc(1.01 + var(--lift, 0) * 0.02));
  opacity: clamp(0.25, calc(0.25 + var(--emphasis, 0) * 0.75), 1);
  transform-origin: center bottom;
  will-change: transform, opacity;
  scale: 1.01;
}
.lyric-viewport--float .lyric-karaoke-char {
  transform: translateY(calc(var(--lift, 0) * -5px * var(--lyric-motion-scale)))
    scale(calc(1.01 + var(--lift, 0) * 0.02));
}
.reduce-motion .lyric-karaoke-char,
.no-transform .lyric-karaoke-char {
  transform: none;
  scale: none;
}

/* Restore the whole sentence while inspecting a row, including timed glyphs. */
.lyric-line--seekable {
  cursor: pointer;
}
.lyric-line:is(:hover, :focus-visible) {
  opacity: 1 !important;
  filter: none !important;
  border-radius: 0.75rem;
  background-color: color-mix(in srgb, var(--lrc-highlight) 2%, transparent);
  transition: none;
}
.lyric-line:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--lrc-highlight) 40%, transparent);
  outline-offset: -2px;
}
.lyric-line:is(:hover, :focus-visible)
  :is(
    .lyric-main,
    .lyric-char,
    .lyric-karaoke-char,
    .lyric-translation,
    .lyric-romanization,
    .lyric-ruby rt
  ) {
  color: var(--lrc-highlight) !important;
  opacity: 1 !important;
}
.lyric-line:is(:hover, :focus-visible) :is(.lyric-char, .lyric-karaoke-char) {
  background-image: none;
  transition: none;
}
</style>
