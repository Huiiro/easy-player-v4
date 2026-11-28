<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { useMessage } from '@/components/ui/useMessage'
import type { SongTag } from '@/types/library'
import eventBus from '@/utils/eventBus'
import TagChip from './TagChip.vue'

type Tag = SongTag & { isIncluded: boolean }
const props = defineProps<{ modelValue: boolean; songId: number | null }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; changed: [] }>()
const { t } = useI18n()
const { error } = useMessage()
const tags = ref<Tag[]>([])
const loading = ref(false)
const failed = ref(false)
const pending = reactive(new Set<string>())
const includedCount = computed(() => tags.value.filter((tag) => tag.isIncluded).length)
async function toggle(tag: Tag): Promise<void> {
  const songId = props.songId
  const key = `${songId}:${tag.id}`
  if (songId == null || pending.has(key)) return
  pending.add(key)
  try {
    const result = await window.api.database.command('toggleSongTag', { tagId: tag.id, songId })
    if (!result.success) {
      error(result.error || t('tags.actionFailed'))
      return
    }
    if (props.songId === songId) {
      const current = tags.value.find(({ id }) => id === tag.id)
      if (current) current.isIncluded = Boolean(result.data)
    }
    emit('changed')
    eventBus.emit('tagsChanged')
  } catch {
    error(t('tags.actionFailed'))
  } finally {
    pending.delete(key)
  }
}
watch(
  [() => props.modelValue, () => props.songId],
  async ([open, songId], _previous, onCleanup) => {
    if (!open || songId == null) return
    let current = true
    onCleanup(() => (current = false))
    tags.value = []
    loading.value = true
    failed.value = false
    try {
      const result = await window.api.database.command('listTags', { songId })
      if (!current) return
      if (result.success) tags.value = result.data as Tag[]
      else failed.value = true
    } catch {
      if (current) failed.value = true
    } finally {
      if (current) loading.value = false
    }
  },
  { immediate: true }
)
</script>

<template>
  <BaseDialog
    :model-value="modelValue"
    :title="t('tags.editSong')"
    :width="520"
    footer-align="between"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <p
      v-if="loading || failed || !tags.length"
      class="py-8 text-center text-sm text-text-l"
      role="status"
    >
      {{ t(loading ? 'tags.loading' : failed ? 'tags.loadFailed' : 'tags.empty') }}
    </p>
    <template v-else>
      <p class="mb-2 text-sm text-text-l">{{ t('tags.songHint') }}</p>
      <div class="grid max-h-[50vh] grid-cols-2 gap-2 overflow-y-auto p-1 max-[480px]:grid-cols-1">
        <TagChip
          v-for="tag in tags"
          :key="tag.id"
          :tag="tag"
          :selected="tag.isIncluded"
          :disabled="pending.has(`${songId}:${tag.id}`)"
          interactive
          @click="toggle(tag)"
        />
      </div>
    </template>
    <template #footer="{ close }">
      <span class="text-xs text-text-l" aria-live="polite">
        {{ tags.length ? t('tags.includedCount', { count: includedCount }) : '' }}
      </span>
      <BaseButton variant="secondary" @click="close">{{ t('common.close') }}</BaseButton>
    </template>
  </BaseDialog>
</template>
