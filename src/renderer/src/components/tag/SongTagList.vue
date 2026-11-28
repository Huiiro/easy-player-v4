<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SongTag } from '@/types/library'
import TagChip from './TagChip.vue'

const props = defineProps<{ tags: readonly SongTag[]; compact?: boolean; limit?: number }>()
const { t } = useI18n()
const visibleTags = computed(() =>
  props.limit === undefined ? props.tags : props.tags.slice(0, props.limit)
)
const overflow = computed(() => props.tags.slice(visibleTags.value.length))
</script>

<template>
  <span class="song-tag-list" :class="{ 'song-tag-list--wrap': !compact && limit === undefined }">
    <TagChip v-for="tag in visibleTags" :key="tag.id" :tag="tag" :compact="compact" />
    <span
      v-if="overflow.length"
      class="song-tag-overflow"
      :class="{ 'song-tag-overflow--compact': compact }"
      :aria-label="t('tags.moreTags', { count: overflow.length })"
      :title="overflow.map((tag) => tag.name).join(' / ')"
    >
      +{{ overflow.length }}
    </span>
  </span>
</template>

<style scoped>
.song-tag-list {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.25rem;
  overflow: hidden;
}
.song-tag-list--wrap {
  flex-wrap: wrap;
  overflow: visible;
}
.song-tag-list > :deep(.tag-chip) {
  max-width: min(100%, 11rem);
}
.song-tag-list:not(.song-tag-list--wrap) > :deep(.tag-chip) {
  flex: 0 1 auto;
}
.song-tag-overflow {
  flex: 0 0 auto;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
.song-tag-overflow--compact {
  font-size: 10px;
}
</style>
