<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseSegmentedControl from '@/components/ui/BaseSegmentedControl.vue'
import { useStatisticsStore } from '@/stores/statistics/statisticsStore'
import type {
  RecommendationProfileMode,
  RecommendationProfileSnapshot
} from '../../../../shared/recommendationProfile'

const { t, locale } = useI18n()
const statistics = useStatisticsStore()
const mode = ref<RecommendationProfileMode>('live')
const snapshot = ref<RecommendationProfileSnapshot | null>()
const loading = ref(false)
const failed = ref(false)
let revision = 0

const modes = computed(() => [
  { value: 'live' as const, label: t('recommendationProfile.live') },
  { value: 'daily' as const, label: t('recommendationProfile.daily') }
])
const timestamp = computed(() => {
  if (!snapshot.value) return ''
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(
    snapshot.value.asOf
  )
})
const percent = computed(
  () => new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 })
)
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }))

async function loadProfile(): Promise<void> {
  if (!statistics.enabled) return
  const request = ++revision
  loading.value = true
  failed.value = false
  try {
    const response = await window.api.database.command('getRecommendationProfile', {
      mode: mode.value
    })
    if (request !== revision) return
    if (!response.success) throw new Error(response.error)
    snapshot.value = response.data as RecommendationProfileSnapshot | null
  } catch {
    if (request === revision) failed.value = true
  } finally {
    if (request === revision) loading.value = false
  }
}

watch(
  [mode, () => statistics.enabled, () => statistics.generation],
  () => {
    ++revision
    snapshot.value = undefined
    failed.value = false
    loading.value = false
    void loadProfile()
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  ++revision
})
</script>

<template>
  <section class="mt-5" aria-labelledby="taste-profile-title" data-test="profile-lab">
    <header class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 id="taste-profile-title" class="text-lg font-semibold">
          {{ t('recommendationProfile.title') }}
        </h2>
        <p class="mt-1 text-sm text-text-l">
          {{ t(`recommendationProfile.description.${mode}`) }}
        </p>
      </div>
      <div v-if="statistics.enabled" class="flex flex-wrap items-center gap-2">
        <BaseSegmentedControl
          v-model="mode"
          :options="modes"
          :aria-label="t('recommendationProfile.mode')"
          class="min-w-48"
        />
        <BaseButton :disabled="loading" @click="loadProfile">
          {{ t('recommendationAudio.refresh') }}
        </BaseButton>
      </div>
    </header>

    <p
      v-if="!statistics.ready || !statistics.enabled || snapshot === null || loading || failed"
      role="status"
      class="mt-3 text-sm text-text-l"
    >
      {{
        t(
          !statistics.ready
            ? 'recommendationAudio.loading'
            : !statistics.enabled || snapshot === null
              ? 'settings.statisticsDisabled'
              : failed
                ? 'recommendationProfile.error'
                : 'recommendationAudio.loading'
        )
      }}
    </p>

    <div v-if="statistics.enabled && snapshot" class="mt-4 space-y-4">
      <section class="profile-panel p-4 sm:p-5" aria-labelledby="profile-mix-title">
        <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h3 id="profile-mix-title" class="text-sm font-semibold">
            {{ t('recommendationProfile.matchWeight') }}
          </h3>
          <time
            :datetime="new Date(snapshot.asOf).toISOString()"
            class="text-xs tabular-nums text-text-l"
          >
            {{ t('recommendationProfile.asOf', { time: timestamp }) }}
          </time>
        </div>
        <div class="profile-scale mt-3" aria-hidden="true">
          <span
            v-for="profile in snapshot.profiles"
            :key="profile.kind"
            :class="profile.kind"
            :style="{ width: `${profile.matchWeight * 100}%` }"
          />
        </div>
        <ul class="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs">
          <li
            v-for="profile in snapshot.profiles"
            :key="profile.kind"
            class="inline-flex items-center gap-1.5"
          >
            <span class="profile-color" :class="profile.kind" aria-hidden="true" />
            <span class="text-text-l">{{ t(`recommendationProfile.kinds.${profile.kind}`) }}</span>
            <strong class="font-medium tabular-nums">
              {{ percent.format(profile.matchWeight) }}
            </strong>
          </li>
        </ul>
        <p class="mt-3 text-xs leading-relaxed text-text-l">
          {{ t('recommendationProfile.weightHelp') }}
        </p>
      </section>

      <div class="profile-grid grid gap-3">
        <section
          v-for="profile in snapshot.profiles"
          :key="profile.kind"
          :data-test="`profile-${profile.kind}`"
          :aria-labelledby="`taste-${profile.kind}`"
          class="profile-panel min-w-0 p-4"
        >
          <div class="flex items-center gap-2">
            <span class="profile-color" :class="profile.kind" aria-hidden="true" />
            <h3 :id="`taste-${profile.kind}`" class="text-sm font-semibold">
              {{ t(`recommendationProfile.kinds.${profile.kind}`) }}
            </h3>
          </div>
          <p class="mt-1 text-xs leading-relaxed text-text-l">
            {{ t(`recommendationProfile.windows.${profile.kind}`) }}
          </p>
          <dl class="my-3 grid grid-cols-2 gap-2 rounded-lg bg-hover p-3 text-xs">
            <div>
              <dt class="text-text-l">{{ t('recommendationProfile.evidence') }}</dt>
              <dd class="mt-0.5 text-base font-semibold tabular-nums">
                {{ number.format(profile.mass) }}
              </dd>
            </div>
            <div>
              <dt class="text-text-l">{{ t('recommendationProfile.mixWeight') }}</dt>
              <dd class="mt-0.5 text-base font-semibold tabular-nums">
                {{ percent.format(profile.weight) }}
              </dd>
            </div>
          </dl>
          <h4 class="text-xs font-medium text-text-l">
            {{ t('recommendationProfile.anchors') }}
          </h4>
          <ul v-if="profile.anchors.length" class="mt-1 divide-y divide-border">
            <li
              v-for="anchor in profile.anchors"
              :key="anchor.track.id"
              data-test="profile-anchor"
              class="py-2.5 last:pb-0"
            >
              <div class="flex items-baseline justify-between gap-2">
                <p :title="anchor.track.title" class="truncate text-sm font-medium">
                  {{ anchor.track.title }}
                </p>
                <span
                  :title="t('recommendationProfile.anchorEvidence')"
                  class="text-xs tabular-nums text-text-l"
                >
                  {{ number.format(anchor.mass) }}
                </span>
              </div>
              <p
                v-if="anchor.track.artist || anchor.track.genre"
                class="mt-0.5 truncate text-xs text-text-l"
              >
                {{ [anchor.track.artist, anchor.track.genre].filter(Boolean).join(' · ') }}
              </p>
              <div class="profile-scale profile-anchor-scale mt-2" aria-hidden="true">
                <span
                  :class="profile.kind"
                  :style="{ width: `${(anchor.mass / profile.mass) * 100}%` }"
                />
              </div>
              <p
                v-if="anchor.alternate"
                :title="anchor.alternate.title"
                class="mt-1.5 truncate text-xs text-text-l"
              >
                {{ t('recommendationProfile.alternate', { title: anchor.alternate.title }) }}
              </p>
            </li>
          </ul>
          <p v-else class="mt-2 text-xs leading-relaxed text-text-l">
            {{
              t(
                profile.kind === 'current' && mode === 'daily'
                  ? 'recommendationProfile.dailyNoSession'
                  : 'recommendationProfile.empty'
              )
            }}
          </p>
        </section>
      </div>
    </div>
  </section>
</template>

<style scoped>
.profile-panel {
  border: 1px solid var(--color-border);
  border-radius: 1rem;
  background: color-mix(in srgb, var(--color-bg-l) 65%, transparent);
}

.profile-scale {
  display: flex;
  height: 0.55rem;
  overflow: hidden;
  border-radius: 999px;
  background: var(--color-hover);
}

.profile-anchor-scale {
  height: 0.25rem;
}

.profile-color {
  width: 0.5rem;
  height: 0.5rem;
  flex: none;
  border-radius: 50%;
}

.long {
  background: var(--color-primary);
}

.short {
  background: #3e9e8e;
}

.current {
  background: #c58c47;
}

@container (min-width: 760px) {
  .profile-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
