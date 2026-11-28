<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { SongTag } from '@/types/library'
import SongTagList from './SongTagList.vue'

defineProps<{ tags: readonly SongTag[]; compact?: boolean }>()
defineEmits<{ edit: [] }>()
const { t } = useI18n()
</script>

<template>
  <button
    v-if="tags.length"
    type="button"
    class="now-playing-tags ep-focusable"
    :aria-label="t('tags.editWithNames', { names: tags.map((tag) => tag.name).join(' / ') })"
    :title="t('tags.editSong')"
    @click.stop="$emit('edit')"
  >
    <SongTagList :tags="tags" :compact="compact" :limit="compact ? 2 : 5" />
  </button>
</template>

<style scoped>
.now-playing-tags {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  border-radius: 0.3rem;
  cursor: pointer;
}
.now-playing-tags:hover :deep(.tag-chip) {
  border-color: color-mix(in srgb, currentColor 40%, transparent);
}
</style>
