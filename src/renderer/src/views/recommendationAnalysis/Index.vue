<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSegmentedControl from '@/components/ui/BaseSegmentedControl.vue'
import SvgIcon from '@/components/svg/SvgIcon.vue'
import { useVisibleInterval } from '@/hooks/useVisibleInterval'
import { usePlayerStore } from '@/stores/player/playerStore'
import type { LibrarySong } from '@/types/library'
import TasteProfile from './TasteProfile.vue'
import {
  isRecommendationBpm,
  tempoBand,
  MIN_RECOMMENDATION_BPM,
  MAX_RECOMMENDATION_BPM,
  type AudioLabCatalog,
  type AudioLabFilter,
  type AudioLabMatch,
  type AudioLabResult,
  type AudioLabTrack,
  type TempoBand,
  type TempoRescanResult
} from '../../../../shared/recommendationAudio'

const { t, locale } = useI18n()
const player = usePlayerStore()
const activePanel = ref<'audio' | 'profile'>('audio')
const panelOptions = computed(() => [
  { value: 'audio' as const, label: t('recommendationAudio.audioTab') },
  { value: 'profile' as const, label: t('recommendationProfile.title') }
])
const filters: AudioLabFilter[] = ['ready', 'all', 'pending', 'tempo']
const bands = ['< 120', '120–500', '500–2k', '2–4k', '4–8k']
const pitchClasses = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
const pageSize = 16
const search = ref('')
const filter = ref<AudioLabFilter>('ready')
const selectedBand = ref<TempoBand | 'all'>('all')
const tempoDraft = ref('')
const savingTempo = ref(false)
const tempoError = ref('')
const tempoRescan = ref<TempoRescanResult>()
const rescanningSongId = ref<number>()
const offset = ref(0)
const catalog = ref<AudioLabCatalog>()
const selected = ref<AudioLabTrack>()
const result = ref<AudioLabResult>()
const pinned = ref<AudioLabMatch>()
const catalogLoading = ref(false)
const resultLoading = ref(false)
const playbackPending = ref(false)
const catalogError = ref('')
const resultError = ref('')
const playbackError = ref('')
let catalogRevision = 0
let resultRevision = 0
let tempoRescanRevision = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined

const filterOptions = computed(() =>
  filters.map((value) => ({ value, label: t(`recommendationAudio.filters.${value}`) }))
)
const seed = computed(() => result.value?.seed ?? selected.value)
const features = computed(() => result.value?.seedFeatures)
const seedBand = computed(() => tempoBand(seed.value?.bpm))
const bandOptions = computed(() =>
  (['all', 'slow', 'medium', 'fast'] as const).map((value) => ({
    value,
    label: t(`recommendationAudio.tempoBands.${value}`)
  }))
)
const shownItems = computed(() => result.value?.items ?? [])
const tempoFactors = [
  { factor: 0.5, key: 'halfTempo', symbol: '÷2' },
  { factor: 2, key: 'doubleTempo', symbol: '×2' }
] as const
const upgrading = computed(
  () => result.value?.status === 'pending' && result.value.seed?.featureVersion != null
)
const scoreNumber = computed(
  () => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 })
)
const coefficientNumber = computed(
  () => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 3 })
)
const wholeNumber = computed(() => new Intl.NumberFormat(locale.value))
const chromaChart = computed(() => {
  const values = features.value?.harmony?.chroma
  if (!values) return
  const comparison = pinned.value?.features.harmony?.chroma
  const ceiling = Math.max(1, Math.ceil(20 * Math.max(...values, ...(comparison ?? [])))) / 20
  return {
    ceiling,
    notes: pitchClasses.map((note, index) => {
      const value = values[index]
      const reference = comparison?.[index]
      const readings = [note, `${seed.value?.title ?? ''} ${score(value)}%`]
      if (reference !== undefined)
        readings.push(`${pinned.value?.track.title ?? ''} ${score(reference)}%`)
      return { note, value, reference, label: readings.join(' · ') }
    })
  }
})

function score(value: number): string {
  return scoreNumber.value.format(value * 100)
}

function bpm(value?: number | null): string {
  return value == null ? '—' : scoreNumber.value.format(value)
}

async function rescanSeedTempo(): Promise<void> {
  const songId = seed.value?.id
  if (!songId || rescanningSongId.value !== undefined) return
  const revision = ++tempoRescanRevision
  rescanningSongId.value = songId
  tempoRescan.value = undefined
  try {
    const response = await window.api.database.command('rescanRecommendationTempo', { songId })
    if (revision !== tempoRescanRevision) return
    tempoRescan.value = response.success
      ? (response.data as TempoRescanResult)
      : { status: 'failed' }
  } catch {
    if (revision === tempoRescanRevision) tempoRescan.value = { status: 'failed' }
  } finally {
    rescanningSongId.value = undefined
  }
}

async function saveTempo(value: number | null): Promise<void> {
  const songId = seed.value?.id
  if (!songId || savingTempo.value || (value !== null && !isRecommendationBpm(value))) return
  savingTempo.value = true
  tempoError.value = ''
  try {
    const response = await window.api.database.command('setRecommendationTempo', {
      songId,
      bpm: value
    })
    if (!response.success) throw new Error(response.error)
    await Promise.all([
      loadCatalog(),
      selected.value?.id === songId ? loadResult() : Promise.resolve()
    ])
  } catch {
    if (selected.value?.id === songId) tempoError.value = t('recommendationAudio.tempoSaveError')
  } finally {
    savingTempo.value = false
  }
}

function formatCount(value?: number): string {
  return value === undefined ? '—' : wholeNumber.value.format(value)
}

function cover(track: AudioLabTrack): string | undefined {
  return track.cover
    ? `easy-player-media://cover?path=${encodeURIComponent(track.cover)}`
    : undefined
}

function trackPlaying(track: AudioLabTrack): boolean {
  return player.currentQueueSong?.id === track.id && !!player.currentFile && player.isPlaying
}

async function play(track: AudioLabTrack, radio = false): Promise<void> {
  if (playbackPending.value) return
  playbackPending.value = true
  playbackError.value = ''
  try {
    if (!radio && player.currentQueueSong?.id === track.id && player.currentFile) {
      if (player.isPlaying) await player.pause()
      else await player.play()
    } else {
      const response = await window.api.database.command('getSong', { id: track.id })
      if (!response.success || !response.data) throw new Error(t('recommendationAudio.playFailed'))
      const song = response.data as LibrarySong
      if (radio) {
        if (!(await player.startRecommendationRadio(song)))
          throw new Error(t('recommendation.radioFailed'))
        return
      }
      await player.playCollection([song], track.id, null, 'manual')
      if (player.currentQueueSong?.id !== track.id || !player.currentFile)
        throw new Error(t('recommendationAudio.playFailed'))
    }
  } catch {
    playbackError.value = t(radio ? 'recommendation.radioFailed' : 'recommendationAudio.playFailed')
  } finally {
    playbackPending.value = false
  }
}

function select(track: AudioLabTrack): void {
  if (selected.value?.id !== track.id) {
    ++tempoRescanRevision
    tempoRescan.value = undefined
  }
  selected.value = track
  pinned.value = undefined
  playbackError.value = ''
  tempoError.value = ''
  result.value = undefined
  void loadResult()
}

async function loadCatalog(): Promise<void> {
  const revision = ++catalogRevision
  catalogLoading.value = true
  catalogError.value = ''
  try {
    const response = await window.api.database.command('getAudioLabCatalog', {
      search: search.value,
      filter: filter.value,
      tempoBand: selectedBand.value === 'all' ? undefined : selectedBand.value,
      offset: offset.value
    })
    if (revision !== catalogRevision) return
    if (!response.success) throw new Error(response.error)
    const page = response.data as AudioLabCatalog
    if (offset.value > 0 && offset.value >= page.total) {
      offset.value = Math.max(0, Math.floor((page.total - 1) / pageSize) * pageSize)
      void loadCatalog()
      return
    }
    const previous = catalog.value?.coverage
    catalog.value = page
    if (!selected.value && page.items[0]) select(page.items[0])
    else if (
      previous &&
      !resultLoading.value &&
      result.value?.status === 'ready' &&
      (previous.ready !== page.coverage.ready || previous.current !== page.coverage.current)
    )
      void loadResult()
  } catch {
    if (revision === catalogRevision) catalogError.value = t('recommendationAudio.catalogError')
  } finally {
    if (revision === catalogRevision) catalogLoading.value = false
  }
}

async function loadResult(): Promise<void> {
  const songId = selected.value?.id
  if (!songId) return
  const revision = ++resultRevision
  resultLoading.value = true
  resultError.value = ''
  try {
    const response = await window.api.database.command('getAudioLabResult', {
      seedSongId: songId
    })
    if (revision !== resultRevision) return
    if (!response.success) throw new Error(response.error)
    const data = response.data as AudioLabResult
    result.value = data
    if (pinned.value)
      pinned.value = data.items.find((item) => item.track.id === pinned.value?.track.id)
  } catch {
    if (revision === resultRevision) resultError.value = t('recommendationAudio.resultsError')
  } finally {
    if (revision === resultRevision) resultLoading.value = false
  }
}

function refresh(): void {
  clearTimeout(searchTimer)
  searchTimer = undefined
  void loadCatalog()
  if (selected.value) void loadResult()
}

function movePage(direction: number): void {
  offset.value += direction * pageSize
  void loadCatalog()
}

watch([() => seed.value?.id, () => seed.value?.bpm], ([, value]) => {
  tempoDraft.value = value == null ? '' : String(Math.round(value * 10) / 10)
})
watch([search, filter, selectedBand], () => {
  offset.value = 0
  ++catalogRevision
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = undefined
    void loadCatalog()
  }, 180)
})

onMounted(refresh)
onBeforeUnmount(() => {
  clearTimeout(searchTimer)
  ++catalogRevision
  ++resultRevision
  ++tempoRescanRevision
})

useVisibleInterval(() => {
  if (activePanel.value !== 'audio' || !catalog.value) return
  if (
    !searchTimer &&
    !catalogLoading.value &&
    catalog.value.coverage.current < catalog.value.coverage.local
  )
    void loadCatalog()
  if (!resultLoading.value && result.value?.status === 'pending') void loadResult()
}, 4000)
</script>

<template>
  <main class="audio-lab custom-scrollbar h-full overflow-y-auto text-text">
    <div class="lab-page mx-auto max-w-[1600px] px-5 py-6 lg:px-7">
      <header class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <RouterLink
            :to="{ name: 'Recommend' }"
            class="ep-focusable mb-2 inline-flex items-center gap-2 rounded text-sm text-text-l hover:text-primary"
          >
            <SvgIcon name="arrow-arrow-left-thin" class-name="size-4" />
            {{ t('recommendation.title') }}
          </RouterLink>
          <h1 class="text-2xl font-semibold tracking-tight">
            {{ t('recommendationAudio.title') }}
          </h1>
          <p class="mt-1 text-sm text-text-l">{{ t('recommendationAudio.description') }}</p>
        </div>
        <BaseButton
          v-if="activePanel === 'audio'"
          :disabled="catalogLoading || resultLoading"
          @click="refresh"
        >
          {{ t('recommendationAudio.refresh') }}
        </BaseButton>
      </header>

      <BaseSegmentedControl
        v-model="activePanel"
        :options="panelOptions"
        :aria-label="t('recommendationAudio.title')"
        class="mt-4 max-w-72"
      />
      <TasteProfile v-if="activePanel === 'profile'" />

      <dl v-show="activePanel === 'audio'" class="lab-coverage my-5 grid gap-2 sm:grid-cols-3">
        <div class="lab-metric">
          <dt>{{ t('recommendationAudio.analyzed') }}</dt>
          <dd data-test="audio-ready">
            {{ formatCount(catalog?.coverage.ready) }}
            <small>/ {{ formatCount(catalog?.coverage.local) }}</small>
          </dd>
        </div>
        <div class="lab-metric">
          <dt>{{ t('recommendationAudio.tempoAvailable') }}</dt>
          <dd>{{ formatCount(catalog?.coverage.tempo) }}</dd>
        </div>
        <div class="lab-metric">
          <dt>
            {{
              t('recommendationAudio.versionCoverage', { version: catalog?.featureVersion ?? '—' })
            }}
          </dt>
          <dd data-test="audio-current">{{ formatCount(catalog?.coverage.current) }}</dd>
        </div>
      </dl>

      <div v-show="activePanel === 'audio'" class="lab-workbench grid min-w-0 items-start gap-4">
        <section class="lab-panel min-w-0 p-3 sm:p-4" aria-labelledby="audio-lab-catalog">
          <h2 id="audio-lab-catalog" class="mb-3 text-base font-semibold">
            {{ t('recommendationAudio.selectSeed') }}
          </h2>
          <BaseInput
            v-model="search"
            :placeholder="t('recommendationAudio.search')"
            :aria-label="t('recommendationAudio.search')"
            clearable
            class="w-full"
          />
          <div class="mt-2"><BaseSegmentedControl v-model="filter" :options="filterOptions" /></div>
          <div v-if="filter === 'tempo'" class="mt-2" data-test="audio-tempo-bands">
            <BaseSegmentedControl v-model="selectedBand" :options="bandOptions" />
            <p class="mt-1 px-1 text-xs text-text-l">
              {{ t('recommendationAudio.tempoBandGuide') }}
            </p>
          </div>
          <p v-if="catalogError" role="alert" class="py-4 text-sm text-danger">
            {{ catalogError }}
          </p>
          <p v-else-if="!catalog?.items.length" class="py-5 text-sm text-text-l">
            {{ t(catalogLoading ? 'recommendationAudio.loading' : 'recommendationAudio.noSeeds') }}
          </p>
          <ul v-else class="lab-library custom-scrollbar mt-3 max-h-[27rem] overflow-y-auto">
            <li v-for="track in catalog.items" :key="track.id">
              <button
                type="button"
                class="lab-seed ep-focusable grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-2 py-2 text-left"
                :aria-pressed="selected?.id === track.id"
                @click="select(track)"
              >
                <img
                  v-if="track.cover"
                  :src="cover(track)"
                  alt=""
                  class="size-8 rounded-md object-cover"
                  loading="lazy"
                />
                <span v-else class="grid size-8 place-items-center rounded-md bg-hover text-text-l">
                  <SvgIcon name="menu-song" class-name="size-4" />
                </span>
                <span class="min-w-0">
                  <span class="block truncate text-sm font-medium" :title="track.title">{{
                    track.title
                  }}</span>
                  <span class="block truncate text-xs text-text-l">{{
                    track.artist || track.album || '—'
                  }}</span>
                </span>
                <span v-if="track.bpm !== null" class="text-xs tabular-nums text-text-l">{{
                  bpm(track.bpm)
                }}</span>
                <span v-else-if="track.status !== 'ready'" class="text-xs text-text-l">{{
                  t(`recommendationAudio.states.${track.status}`)
                }}</span>
              </button>
            </li>
          </ul>
          <div
            v-if="catalog && catalog.total > pageSize"
            class="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3"
          >
            <BaseButton
              size="sm"
              :disabled="offset === 0 || catalogLoading"
              @click="movePage(-1)"
              >{{ t('recommendationAudio.previous') }}</BaseButton
            >
            <span class="text-xs tabular-nums text-text-l"
              >{{ Math.floor(offset / pageSize) + 1 }} /
              {{ Math.ceil(catalog.total / pageSize) }}</span
            >
            <BaseButton
              size="sm"
              :disabled="offset + pageSize >= catalog.total || catalogLoading"
              @click="movePage(1)"
              >{{ t('recommendationAudio.next') }}</BaseButton
            >
          </div>
        </section>

        <div class="grid min-w-0 gap-4">
          <section
            v-if="seed"
            class="lab-panel lab-analysis min-w-0 p-3 sm:p-4"
            aria-labelledby="audio-lab-seed"
          >
            <div class="flex flex-wrap items-center gap-3">
              <img
                v-if="seed.cover"
                :src="cover(seed)"
                alt=""
                class="size-12 rounded-lg object-cover"
              />
              <span v-else class="grid size-12 place-items-center rounded-lg bg-hover text-text-l"
                ><SvgIcon name="menu-song" class-name="size-6"
              /></span>
              <div class="min-w-0 flex-1">
                <h2
                  id="audio-lab-seed"
                  data-test="audio-seed-title"
                  class="truncate text-base font-semibold"
                  :title="seed.title"
                >
                  {{ seed.title }}
                </h2>
                <p class="truncate text-xs text-text-l">
                  {{ [seed.artist, seed.album].filter(Boolean).join(' · ') || '—' }}
                </p>
              </div>
              <BaseButton
                size="sm"
                variant="secondary"
                :disabled="playbackPending"
                data-test="audio-start-radio"
                @click="play(seed, true)"
              >
                {{ t('recommendation.startRadio') }}
              </BaseButton>
              <BaseButton
                size="sm"
                variant="secondary"
                :disabled="playbackPending"
                data-test="audio-play-seed"
                @click="play(seed)"
              >
                <template #left
                  ><SvgIcon
                    :name="trackPlaying(seed) ? 'play-pause' : 'play-play'"
                    class-name="size-4"
                /></template>
                {{
                  t(trackPlaying(seed) ? 'recommendation.pause' : 'recommendationAudio.audition')
                }}
              </BaseButton>
            </div>
            <p v-if="playbackError" role="alert" class="mt-3 text-sm text-danger">
              {{ playbackError }}
            </p>
            <p v-if="resultError" role="alert" class="mt-3 text-sm text-danger">
              {{ resultError }}
            </p>
            <p
              v-else-if="!features"
              class="py-4 text-sm text-text-l"
              role="status"
              data-test="audio-state"
            >
              {{
                t(
                  !result
                    ? 'recommendationAudio.loading'
                    : result.status === 'pending'
                      ? player.isPlaying
                        ? 'recommendationAudio.pausedForPlayback'
                        : upgrading
                          ? 'recommendationAudio.upgrading'
                          : 'recommendationAudio.pending'
                      : 'recommendationAudio.unavailable'
                )
              }}
            </p>
            <div
              class="mt-4"
              :class="{ 'lab-dsp-groups': features }"
              :data-test="features ? 'audio-dsp-groups' : undefined"
            >
              <section class="lab-feature lab-feature--rhythm" aria-labelledby="seed-rhythm">
                <h3 id="seed-rhythm" class="lab-feature-title">
                  {{ t('recommendationAudio.rhythm') }}
                </h3>
                <div class="lab-feature-reading">
                  <span class="lab-feature-value" data-test="seed-bpm">{{ bpm(seed.bpm) }}</span>
                  <span v-if="seed.bpm !== null" class="lab-feature-unit">BPM</span>
                  <span v-if="seedBand" class="lab-feature-unit">
                    {{ t(`recommendationAudio.tempoBands.${seedBand}`) }}
                  </span>
                  <span
                    v-if="seed.tempoOverride !== null"
                    class="text-xs font-medium text-primary"
                    data-test="audio-tempo-corrected"
                  >
                    {{ t('recommendationAudio.tempoCorrected') }}
                  </span>
                </div>
                <template v-if="features">
                  <p
                    v-if="features.priorTempo && features.tempo"
                    class="mt-2 text-xs leading-relaxed text-warning"
                    data-test="audio-tempo-window-disagreement"
                  >
                    {{
                      t('recommendationAudio.tempoWindowDisagreement', {
                        previous: bpm(features.priorTempo.bpm),
                        current: bpm(features.tempo.bpm)
                      })
                    }}
                  </p>
                  <p
                    v-else-if="features.priorTempo && seed.tempoOverride === null"
                    class="mt-2 text-xs leading-relaxed text-warning"
                  >
                    {{ t('recommendationAudio.usingPriorTempo') }}
                  </p>
                  <p
                    v-else-if="seed.tempoOverride !== null && features.tempo"
                    class="mt-2 text-xs text-text-l"
                  >
                    {{ t('recommendationAudio.detectedTempo', { bpm: bpm(features.tempo.bpm) }) }}
                  </p>
                  <div class="lab-feature-details lab-rhythm-details">
                    <p v-if="features.tempo || !features.priorTempo || seed.tempoOverride !== null">
                      {{
                        features.tempo
                          ? t(
                              features.tempo.octaveConfidence == null
                                ? 'recommendationAudio.confidence'
                                : 'recommendationAudio.bpmConfidence',
                              { value: score(features.tempo.confidence) }
                            )
                          : t('recommendationAudio.noTempo')
                      }}
                    </p>
                    <p
                      v-if="features.tempo?.octaveConfidence != null"
                      data-test="tempo-octave-confidence"
                    >
                      {{
                        t('recommendationAudio.octaveConfidence', {
                          value: score(features.tempo.octaveConfidence)
                        })
                      }}
                    </p>
                    <p v-if="features.tempo?.alternateBpm">
                      {{
                        t('recommendationAudio.alternateBpm', {
                          bpm: bpm(features.tempo.alternateBpm)
                        })
                      }}
                    </p>
                    <p v-if="features.rhythm?.beatStrength != null">
                      {{
                        t('recommendationAudio.beatStrength', {
                          value: score(features.rhythm.beatStrength)
                        })
                      }}
                    </p>
                    <p>
                      {{
                        t('recommendationAudio.onsets', {
                          value: scoreNumber.format(features.onsetDensity)
                        })
                      }}
                    </p>
                    <p v-if="features.rhythm">
                      {{
                        t('recommendationAudio.onsetStrength', {
                          value: score(features.rhythm.onsetStrength)
                        })
                      }}
                    </p>
                  </div>
                </template>
                <form
                  class="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3"
                  :aria-label="t('recommendationAudio.tempoCorrection')"
                  @submit.prevent="saveTempo(Number(tempoDraft))"
                >
                  <label for="audio-lab-bpm" class="text-xs text-text-l">{{
                    t('recommendationAudio.tempoCorrection')
                  }}</label>
                  <div class="w-24 shrink-0">
                    <BaseInput
                      id="audio-lab-bpm"
                      v-model="tempoDraft"
                      type="number"
                      size="sm"
                      :clearable="false"
                      :min="MIN_RECOMMENDATION_BPM"
                      :max="MAX_RECOMMENDATION_BPM"
                      step="0.1"
                      :disabled="savingTempo"
                      class="w-full"
                    />
                  </div>
                  <BaseButton
                    size="sm"
                    variant="secondary"
                    type="submit"
                    :disabled="savingTempo || !isRecommendationBpm(Number(tempoDraft))"
                  >
                    {{ t('recommendationAudio.saveTempo') }}
                  </BaseButton>
                  <template v-if="seed.bpm !== null">
                    <BaseButton
                      v-for="option in tempoFactors"
                      :key="option.factor"
                      size="sm"
                      variant="ghost"
                      :title="t(`recommendationAudio.${option.key}`)"
                      :aria-label="t(`recommendationAudio.${option.key}`)"
                      :data-test="option.key"
                      :disabled="savingTempo || !isRecommendationBpm(seed.bpm * option.factor)"
                      @click="saveTempo(seed.bpm * option.factor)"
                    >
                      {{ option.symbol }}
                    </BaseButton>
                  </template>
                  <BaseButton
                    v-if="
                      features?.priorTempo &&
                      features.tempo &&
                      seed.tempoOverride !== Math.round(features.tempo.bpm * 10) / 10
                    "
                    size="sm"
                    variant="secondary"
                    :disabled="savingTempo"
                    data-test="use-current-window-tempo"
                    @click="saveTempo(features?.tempo?.bpm ?? null)"
                  >
                    {{ t('recommendationAudio.useCurrentWindowTempo') }}
                  </BaseButton>
                  <BaseButton
                    v-if="seed.tempoOverride !== null"
                    size="sm"
                    variant="ghost"
                    data-test="reset-tempo"
                    :disabled="savingTempo"
                    @click="saveTempo(null)"
                  >
                    {{ t('recommendationAudio.resetTempo') }}
                  </BaseButton>
                  <BaseButton
                    size="sm"
                    variant="secondary"
                    :loading="rescanningSongId === seed.id"
                    :disabled="savingTempo || rescanningSongId !== undefined"
                    data-test="tempo-rescan"
                    @click="rescanSeedTempo"
                  >
                    {{ t('recommendationAudio.rescanTempo') }}
                  </BaseButton>
                </form>
                <p v-if="tempoError" role="alert" class="mt-2 text-sm text-danger">
                  {{ tempoError }}
                </p>
                <div
                  v-if="tempoRescan"
                  class="mt-3 space-y-2 rounded-lg bg-hover p-2.5"
                  aria-live="polite"
                  data-test="tempo-rescan-result"
                >
                  <p v-if="tempoRescan.status !== 'analyzed'" class="text-xs text-text-l">
                    {{ t(`recommendationAudio.tempoRescanStatus.${tempoRescan.status}`) }}
                  </p>
                  <template v-else>
                    <p class="text-xs text-text-l">
                      {{
                        t('recommendationAudio.tempoRescanCoverage', {
                          seconds: scoreNumber.format(tempoRescan.sampleSeconds),
                          segments: formatCount(tempoRescan.segmentCount)
                        })
                      }}
                    </p>
                    <p v-if="tempoRescan.referenceBpm !== null" class="text-xs text-text-l">
                      {{
                        t('recommendationAudio.tempoRescanReference', {
                          bpm: bpm(tempoRescan.referenceBpm)
                        })
                      }}
                    </p>
                    <template v-if="tempoRescan.tempo">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <p class="text-sm font-semibold tabular-nums" data-test="tempo-rescan-bpm">
                          {{
                            t(
                              tempoRescan.tempo.bpm === tempoRescan.referenceBpm
                                ? 'recommendationAudio.retainedBpm'
                                : 'recommendationAudio.rescannedBpm',
                              { bpm: bpm(tempoRescan.tempo.bpm) }
                            )
                          }}
                        </p>
                        <BaseButton
                          v-if="bpm(tempoRescan.tempo.bpm) !== bpm(seed.bpm)"
                          size="sm"
                          variant="secondary"
                          data-test="use-rescanned-tempo"
                          :disabled="savingTempo"
                          @click="saveTempo(tempoRescan.tempo.bpm)"
                        >
                          {{ t('recommendationAudio.useRescannedTempo') }}
                        </BaseButton>
                      </div>
                      <p class="flex flex-wrap gap-x-2 gap-y-1 text-xs text-text-l">
                        <span>{{
                          t('recommendationAudio.bpmConfidence', {
                            value: score(tempoRescan.tempo.confidence)
                          })
                        }}</span>
                        <span v-if="tempoRescan.tempo.octaveConfidence != null">
                          {{
                            t('recommendationAudio.octaveConfidence', {
                              value: score(tempoRescan.tempo.octaveConfidence)
                            })
                          }}
                        </span>
                      </p>
                      <div
                        v-if="tempoRescan.tempo.alternateBpm !== undefined"
                        class="flex flex-wrap items-center justify-between gap-2"
                      >
                        <p class="text-xs tabular-nums text-text-l">
                          {{
                            t('recommendationAudio.alternateBpm', {
                              bpm: bpm(tempoRescan.tempo.alternateBpm)
                            })
                          }}
                        </p>
                        <BaseButton
                          v-if="bpm(tempoRescan.tempo.alternateBpm) !== bpm(seed.bpm)"
                          size="sm"
                          variant="ghost"
                          :disabled="savingTempo"
                          @click="saveTempo(tempoRescan.tempo.alternateBpm)"
                        >
                          {{ t('recommendationAudio.useRescannedAlternate') }}
                        </BaseButton>
                      </div>
                    </template>
                    <p v-else class="text-xs text-text-l">
                      {{
                        tempoRescan.referenceBpm === null
                          ? t('recommendationAudio.noTempo')
                          : t('recommendationAudio.tempoRescanInconclusive', {
                              bpm: bpm(tempoRescan.referenceBpm)
                            })
                      }}
                    </p>
                  </template>
                </div>
              </section>
              <section v-if="features" class="lab-feature" aria-labelledby="seed-timbre">
                <h3 id="seed-timbre" class="lab-feature-title">
                  {{ t('recommendationAudio.timbre') }}
                </h3>
                <div class="lab-feature-reading">
                  <span class="lab-feature-value">
                    {{ formatCount(Math.round(features.spectralCentroidHz)) }}
                  </span>
                  <span class="lab-feature-unit">Hz</span>
                  <span class="lab-feature-unit">{{ t('recommendationAudio.centroid') }}</span>
                </div>
                <div v-if="features.timbre" class="lab-feature-details">
                  <p>
                    {{
                      t('recommendationAudio.rolloff', {
                        value: formatCount(Math.round(features.timbre.rolloffHz))
                      })
                    }}
                  </p>
                  <p>
                    {{
                      t('recommendationAudio.bandwidth', {
                        value: formatCount(Math.round(features.timbre.bandwidthHz))
                      })
                    }}
                  </p>
                </div>
                <div class="mt-3">
                  <div
                    class="flex flex-wrap items-center justify-between gap-1 text-xs text-text-l"
                  >
                    <span>{{ t('recommendationAudio.bands') }}</span>
                    <span
                      v-if="pinned"
                      class="max-w-full truncate text-primary"
                      :title="pinned.track.title"
                      >{{ pinned.track.title }}</span
                    >
                  </div>
                  <div class="mt-2 grid grid-cols-5 gap-1" data-test="audio-frequency-bands">
                    <div v-for="(band, index) in bands" :key="band" class="min-w-0 text-center">
                      <div
                        class="lab-band flex h-14 items-end justify-center gap-[2px] rounded-md"
                        :title="`${band} Hz · ${score(features.bandEnergy[index])}%`"
                      >
                        <span
                          class="lab-band-seed"
                          :style="{ height: `${features.bandEnergy[index] * 100}%` }"
                        />
                        <span
                          v-if="pinned"
                          class="lab-band-reference"
                          :style="{ height: `${pinned.features.bandEnergy[index] * 100}%` }"
                        />
                      </div>
                      <span class="mt-1 block text-[10px] text-text-l">{{ band }}</span>
                    </div>
                  </div>
                </div>
                <details
                  v-if="features.timbre"
                  class="lab-mfcc mt-3 border-t border-border pt-2 text-xs"
                  data-test="audio-mfcc"
                >
                  <summary class="ep-focusable cursor-pointer rounded py-1 text-text-l">
                    {{ t('recommendationAudio.mfcc') }}
                  </summary>
                  <div
                    class="ep-focusable custom-scrollbar mt-2 max-h-56 overflow-y-auto rounded-md border border-border"
                    tabindex="0"
                    role="region"
                    :aria-label="t('recommendationAudio.mfcc')"
                  >
                    <table class="w-full table-fixed text-left tabular-nums">
                      <thead class="sticky top-0 bg-bg-l text-text-l">
                        <tr>
                          <th scope="col" class="w-[24%] px-2 py-1.5 font-medium">
                            {{ t('recommendationAudio.mfccCoefficient') }}
                          </th>
                          <th scope="col" class="px-2 py-1.5 text-right font-medium">
                            {{ t('recommendationAudio.mfccMean') }}
                          </th>
                          <th scope="col" class="px-2 py-1.5 text-right font-medium">
                            {{ t('recommendationAudio.mfccStdDev') }}
                          </th>
                        </tr>
                      </thead>
                      <tbody class="divide-y divide-border">
                        <tr
                          v-for="coefficient in features.timbre.mfccMean.length"
                          :key="coefficient"
                        >
                          <th scope="row" class="px-2 py-1.5 font-medium text-text-l">
                            C{{ coefficient }}
                          </th>
                          <td
                            v-for="field in ['mfccMean', 'mfccStdDev'] as const"
                            :key="field"
                            class="px-2 py-1.5 text-right"
                          >
                            <span v-if="pinned?.features.timbre" class="sr-only"
                              >{{ seed.title }}
                            </span>
                            {{ coefficientNumber.format(features.timbre[field][coefficient - 1]) }}
                            <span
                              v-if="pinned?.features.timbre"
                              class="block text-primary"
                              :title="pinned.track.title"
                            >
                              <span class="sr-only">{{ pinned.track.title }} </span>
                              {{
                                coefficientNumber.format(
                                  pinned.features.timbre[field][coefficient - 1]
                                )
                              }}
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </details>
              </section>
              <div v-if="features" class="lab-dsp-secondary">
                <section
                  class="lab-feature lab-feature--compact lab-feature--harmony"
                  aria-labelledby="seed-harmony"
                >
                  <h3 id="seed-harmony" class="lab-feature-title">
                    {{ t('recommendationAudio.harmony') }}
                  </h3>
                  <div class="lab-feature-reading">
                    <span class="lab-feature-value">
                      {{ features.harmony?.key ? pitchClasses[features.harmony.key.tonic] : '—' }}
                    </span>
                    <span v-if="features.harmony?.key" class="lab-feature-unit">
                      {{ t(`recommendationAudio.keyModes.${features.harmony.key.mode}`) }}
                    </span>
                  </div>
                  <p v-if="features.harmony?.key" class="mt-2 text-xs text-text-l">
                    {{
                      t('recommendationAudio.keyConfidence', {
                        value: score(features.harmony.key.confidence)
                      })
                    }}
                  </p>
                  <p v-else-if="features.harmony" class="mt-2 text-xs text-text-l">
                    {{ t('recommendationAudio.noKey') }}
                  </p>
                  <figure v-if="chromaChart" class="mt-3" data-test="audio-chroma">
                    <figcaption
                      class="flex flex-wrap items-center justify-between gap-1 text-xs text-text-l"
                    >
                      <span>{{ t('recommendationAudio.chroma') }}</span>
                      <span class="tabular-nums">
                        {{
                          t('recommendationAudio.chromaScale', {
                            value: score(chromaChart.ceiling)
                          })
                        }}
                      </span>
                    </figcaption>
                    <div class="lab-chroma-grid mt-2 grid grid-cols-6 gap-1">
                      <div
                        v-for="{ note, value, reference, label } in chromaChart.notes"
                        :key="note"
                        class="min-w-0 text-center"
                        role="img"
                        :aria-label="label"
                        :title="label"
                      >
                        <div
                          class="lab-band flex h-7 items-end justify-center gap-[2px] rounded-md"
                        >
                          <span
                            class="lab-band-seed"
                            :style="{ height: `${(value / chromaChart.ceiling) * 100}%` }"
                          />
                          <span
                            v-if="reference !== undefined"
                            class="lab-band-reference"
                            :style="{ height: `${(reference / chromaChart.ceiling) * 100}%` }"
                          />
                        </div>
                        <span class="mt-1 block text-[10px] text-text-l">{{ note }}</span>
                      </div>
                    </div>
                  </figure>
                </section>
                <section class="lab-feature lab-feature--compact" aria-labelledby="seed-loudness">
                  <h3 id="seed-loudness" class="lab-feature-title">
                    {{ t('recommendationAudio.loudness') }}
                  </h3>
                  <div class="lab-feature-reading">
                    <span class="lab-feature-value">
                      {{
                        scoreNumber.format(features.loudness?.integratedLufs ?? features.rmsDbfs)
                      }}
                    </span>
                    <span class="lab-feature-unit">
                      {{ features.loudness?.integratedLufs != null ? 'LUFS' : 'dBFS RMS' }}
                    </span>
                  </div>
                  <div class="mt-2 grid gap-1 text-xs text-text-l">
                    <p v-if="features.loudness">
                      {{
                        t('recommendationAudio.energyDbfs', {
                          value: scoreNumber.format(features.loudness.energyDbfs)
                        })
                      }}
                    </p>
                    <p v-else>
                      {{ t('recommendationAudio.legacyEnergy', { value: score(features.energy) }) }}
                    </p>
                    <p>
                      {{
                        t('recommendationAudio.dynamicRangeDb', {
                          value: scoreNumber.format(features.dynamicRangeDb)
                        })
                      }}
                    </p>
                  </div>
                </section>
              </div>
            </div>
            <div
              v-if="features"
              class="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-l"
              data-test="audio-version"
            >
              <span>DSP V{{ seed.featureVersion }}</span>
              <span>{{
                t('recommendationAudio.sample', {
                  seconds: scoreNumber.format(features.sampleSeconds),
                  coverage: score(features.activeRatio)
                })
              }}</span>
              <span v-if="features.spectrum" data-test="audio-spectrum">
                {{
                  t('recommendationAudio.spectrum', {
                    frame: features.spectrum.frameSize,
                    hop: features.spectrum.hopSize,
                    chroma: features.spectrum.chromaFrameSize
                  })
                }}
              </span>
              <span v-if="features.spectrum?.rhythmFrameSize && features.spectrum.rhythmHopSize">
                {{
                  t('recommendationAudio.rhythmSpectrum', {
                    frame: features.spectrum.rhythmFrameSize,
                    hop: features.spectrum.rhythmHopSize
                  })
                }}
              </span>
            </div>
          </section>
          <section v-else class="lab-panel px-4 py-7 text-sm text-text-l" role="status">
            {{ t('recommendationAudio.chooseTrack') }}
          </section>

          <section
            v-if="features"
            class="lab-panel min-w-0 p-3 sm:p-4"
            aria-labelledby="audio-lab-results"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 id="audio-lab-results" class="text-base font-semibold">
                {{ t('recommendationAudio.similar') }}
              </h2>
            </div>
            <p class="mt-1 text-xs text-text-l">
              {{ t('recommendationAudio.weights') }}
            </p>
            <p v-if="!shownItems.length" class="py-4 text-sm text-text-l" role="status">
              {{
                t(resultLoading ? 'recommendationAudio.loading' : 'recommendationAudio.noMatches')
              }}
            </p>
            <ol v-else class="mt-3 divide-y divide-border">
              <li
                v-for="item in shownItems"
                :key="item.track.id"
                data-test="audio-match"
                class="py-3 first:pt-1 last:pb-0"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <img
                    v-if="item.track.cover"
                    :src="cover(item.track)"
                    alt=""
                    class="size-9 rounded-md object-cover"
                    loading="lazy"
                  />
                  <span
                    v-else
                    class="grid size-9 place-items-center rounded-md bg-hover text-text-l"
                    ><SvgIcon name="menu-song" class-name="size-4"
                  /></span>
                  <div class="min-w-24 flex-1">
                    <p
                      data-test="match-title"
                      :title="item.track.title"
                      class="truncate text-sm font-medium"
                    >
                      {{ item.track.title }}
                    </p>
                    <p class="truncate text-xs text-text-l">
                      {{ item.track.artist || '—' }} · {{ bpm(item.track.bpm) }} BPM
                      <template v-if="item.track.tempoOverride !== null">
                        · {{ t('recommendationAudio.tempoCorrected') }}</template
                      >
                      <template v-else> · DSP V{{ item.track.featureVersion }}</template>
                    </p>
                  </div>
                  <span
                    class="text-sm font-semibold tabular-nums text-primary"
                    :title="t('recommendationAudio.score')"
                    >{{ score(item.score) }}</span
                  >
                  <BaseButton
                    size="sm"
                    variant="ghost"
                    :aria-pressed="pinned?.track.id === item.track.id"
                    data-test="audio-pin"
                    @click="pinned = pinned?.track.id === item.track.id ? undefined : item"
                  >
                    {{
                      t(
                        pinned?.track.id === item.track.id
                          ? 'recommendationAudio.unpin'
                          : 'recommendationAudio.pin'
                      )
                    }}
                  </BaseButton>
                  <BaseButton
                    size="sm"
                    variant="ghost"
                    icon-only
                    :disabled="playbackPending"
                    :aria-label="
                      t(
                        trackPlaying(item.track)
                          ? 'recommendation.pause'
                          : 'recommendationAudio.audition'
                      )
                    "
                    @click="play(item.track)"
                  >
                    <SvgIcon
                      :name="trackPlaying(item.track) ? 'play-pause' : 'play-play'"
                      class-name="size-4"
                    />
                  </BaseButton>
                </div>
                <dl class="mt-2 grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
                  <div
                    class="flex flex-wrap items-center justify-between gap-1 rounded-md bg-hover px-2 py-1"
                  >
                    <dt class="text-text-l">{{ t('recommendationAudio.timbre') }}</dt>
                    <dd>{{ score(item.match.timbre) }}</dd>
                  </div>
                  <div
                    class="flex flex-wrap items-center justify-between gap-1 rounded-md bg-hover px-2 py-1"
                  >
                    <dt class="text-text-l">{{ t('recommendationAudio.loudness') }}</dt>
                    <dd>{{ score(item.match.loudness) }}</dd>
                  </div>
                  <div
                    class="flex flex-wrap items-center justify-between gap-1 rounded-md bg-hover px-2 py-1"
                  >
                    <dt class="text-text-l">{{ t('recommendationAudio.harmony') }}</dt>
                    <dd>{{ item.match.harmony === null ? '—' : score(item.match.harmony) }}</dd>
                  </div>
                  <div
                    class="flex flex-wrap items-center justify-between gap-1 rounded-md bg-hover px-2 py-1"
                    :title="
                      !item.match.tempoCompared ? t('recommendationAudio.neutralRhythm') : undefined
                    "
                  >
                    <dt class="text-text-l">{{ t('recommendationAudio.rhythm') }}</dt>
                    <dd>{{ score(item.match.rhythm) }}</dd>
                  </div>
                </dl>
              </li>
            </ol>
          </section>
        </div>
      </div>
    </div>
    <div class="h-24" />
  </main>
</template>

<style scoped>
.lab-page {
  container-type: inline-size;
}

.lab-analysis {
  container: seed-analysis / inline-size;
}

.lab-panel,
.lab-metric,
.lab-feature {
  border: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-bg-l) 65%, transparent);
}

.lab-panel {
  border-radius: 1rem;
}

.lab-metric {
  min-width: 0;
  border-radius: 0.75rem;
  padding: 0.65rem 0.75rem;
}

.lab-metric dt,
.lab-metric small {
  color: var(--color-text-l);
  font-size: 0.75rem;
  font-weight: 400;
}

.lab-metric dd {
  margin-top: 0.2rem;
  font-size: 1.125rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.lab-dsp-groups,
.lab-dsp-secondary {
  display: grid;
  gap: 0.625rem;
}

.lab-dsp-groups:has(.lab-mfcc[open]) {
  align-items: start;
}

.lab-feature {
  --feature-value-size: 1.875rem;
  min-width: 0;
  border-radius: 0.75rem;
  padding: 0.75rem;
}

.lab-feature--rhythm {
  border-color: color-mix(in srgb, var(--color-primary) 30%, var(--color-border));
}

.lab-feature--compact {
  --feature-value-size: 1.375rem;
}

.lab-feature--harmony {
  container: harmony-card / inline-size;
}

.lab-feature-title {
  font-size: 0.8125rem;
  font-weight: 600;
}

.lab-feature-reading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.5rem;
  margin-top: 0.4rem;
}

.lab-feature-value {
  font-size: var(--feature-value-size);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}

.lab-feature-unit,
.lab-feature-details {
  color: var(--color-text-l);
  font-size: 0.75rem;
}

.lab-feature-details {
  display: grid;
  gap: 0.25rem 0.75rem;
  margin-top: 0.65rem;
  border-top: 1px solid var(--color-border);
  padding-top: 0.6rem;
}

.lab-seed:hover {
  background: var(--color-hover);
}

.lab-seed[aria-pressed='true'] {
  background: color-mix(in srgb, var(--color-primary) 15%, transparent);
}

.lab-band {
  background: var(--color-hover);
}

.lab-band span {
  width: 24%;
  max-width: 1.5rem;
  border-radius: 0.2rem 0.2rem 0 0;
}

.lab-band-seed {
  background: color-mix(in srgb, var(--color-text) 58%, transparent);
}

.lab-band-reference {
  background: var(--color-primary);
}

@container harmony-card (min-width: 17rem) {
  .lab-chroma-grid {
    grid-template-columns: repeat(12, minmax(0, 1fr));
  }
}

@container seed-analysis (min-width: 500px) {
  .lab-dsp-groups,
  .lab-dsp-secondary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .lab-dsp-secondary {
    grid-column: 1 / -1;
  }
}

@container seed-analysis (min-width: 560px) {
  .lab-rhythm-details {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container seed-analysis (min-width: 760px) {
  .lab-dsp-groups {
    grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr) minmax(0, 0.9fr);
  }

  .lab-dsp-secondary {
    grid-column: auto;
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (min-width: 750px) {
  .lab-workbench {
    grid-template-columns: minmax(15.5rem, 19rem) minmax(0, 1fr);
  }
}
</style>
