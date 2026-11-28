<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { useMessage } from '@/components/ui/useMessage'
import type { SongTag } from '@/types/library'
import eventBus from '@/utils/eventBus'
import TagChip from './TagChip.vue'

const props = defineProps<{ modelValue: boolean; songIds: number[] }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; changed: [] }>()
const { t } = useI18n()
const { error } = useMessage()
const tags = ref<SongTag[]>([])
const loading = ref(false)
const failed = ref(false)
const applying = ref<'add' | 'remove' | null>(null)
const selectedId = ref<number | null>(null)
async function apply(included: boolean): Promise<void> {
  const tagId = selectedId.value
  if (tagId == null || !props.songIds.length || applying.value) return
  applying.value = included ? 'add' : 'remove'
  try {
    const result = await window.api.database.command('setSongTag', {
      tagId,
      songIds: [...props.songIds],
      included
    })
    if (!result.success) {
      error(result.error || t('tags.actionFailed'))
      return
    }
    emit('changed')
    eventBus.emit('tagsChanged')
    emit('update:modelValue', false)
  } catch {
    error(t('tags.actionFailed'))
  } finally {
    applying.value = null
  }
}
watch(
  () => props.modelValue,
  async (open, _previous, onCleanup) => {
    if (!open) return
    let current = true
    onCleanup(() => (current = false))
    tags.value = []
    loading.value = true
    failed.value = false
    try {
      const result = await window.api.database.command('listTags')
      if (!current) return
      if (result.success) {
        tags.value = result.data as SongTag[]
        if (!tags.value.some(({ id }) => id === selectedId.value)) selectedId.value = null
      } else failed.value = true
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
    :title="t('tags.batchEdit')"
    :width="520"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <p class="mb-3 text-sm text-text-l">
      {{ t('tags.batchHint', { count: songIds.length }) }}
    </p>
    <p
      v-if="loading || failed || !tags.length"
      class="py-8 text-center text-sm text-text-l"
      role="status"
    >
      {{ t(loading ? 'tags.loading' : failed ? 'tags.loadFailed' : 'tags.empty') }}
    </p>
    <div
      v-else
      class="grid max-h-[50vh] grid-cols-2 gap-2 overflow-y-auto p-1 max-[480px]:grid-cols-1"
    >
      <TagChip
        v-for="tag in tags"
        :key="tag.id"
        :tag="tag"
        :selected="selectedId === tag.id"
        :disabled="Boolean(applying)"
        interactive
        @click="selectedId = tag.id"
      />
    </div>
    <template #footer>
      <BaseButton
        variant="secondary"
        :disabled="loading || failed || selectedId == null || Boolean(applying) || !songIds.length"
        :loading="applying === 'remove'"
        @click="apply(false)"
      >
        {{ t('tags.remove') }}
      </BaseButton>
      <BaseButton
        :disabled="loading || failed || selectedId == null || Boolean(applying) || !songIds.length"
        :loading="applying === 'add'"
        @click="apply(true)"
      >
        {{ t('tags.add') }}
      </BaseButton>
    </template>
  </BaseDialog>
</template>
