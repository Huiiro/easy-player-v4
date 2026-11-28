<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Draggable from 'vuedraggable'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import eventBus from '@/utils/eventBus'
import SvgIcon from '@/components/svg/SvgIcon.vue'
import { presetColors } from '@/constants/colors'
import BaseColorPicker from '@/components/ui/BaseColorPicker.vue'
import { useMessage } from '@/components/ui/useMessage'
import type { SongTag } from '@/types/library'
import TagChip from './TagChip.vue'

interface Tag extends SongTag {
  description: string | null
  tagOrder: number | null
}
type TagChanges = { name?: string; color?: string }

const props = defineProps<{ modelValue: boolean; selectedIds: number[] }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'update:selectedIds': [value: number[]]
}>()
const { t } = useI18n()
const { warning, error: showError } = useMessage()
const tags = ref<Tag[]>([])
const loading = ref(false)
const loadFailed = ref(false)
const saving = ref(false)
const updating = ref(false)
const busy = computed(() => saving.value || updating.value)
const pendingEdits = new Map<Tag, TagChanges>()
const colorDrafts = reactive(new Map<number, string>())
const name = ref('')
const color = ref('#7c3aed')
const tagPendingDelete = ref<Tag | null>(null)

const selected = computed(() => new Set(props.selectedIds))
function hasDuplicateName(value: string, excludeId?: number): boolean {
  const normalized = value.trim().toLocaleLowerCase()
  return tags.value.some(
    (tag) => tag.id !== excludeId && tag.name.trim().toLocaleLowerCase() === normalized
  )
}
async function load(): Promise<void> {
  loading.value = true
  loadFailed.value = false
  try {
    const result = await window.api.database.command('listTags')
    if (result.success) tags.value = result.data as Tag[]
    else loadFailed.value = true
  } catch {
    loadFailed.value = true
  } finally {
    loading.value = false
  }
}
async function create(): Promise<void> {
  const value = name.value.trim()
  if (!value || busy.value || loading.value) return
  if (hasDuplicateName(value)) {
    warning(t('tags.duplicateName'))
    return
  }
  saving.value = true
  try {
    const result = await window.api.database.command('createTag', {
      name: value,
      color: color.value
    })
    if (result.success) {
      name.value = ''
      await load()
      eventBus.emit('tagsChanged')
    } else showError(result.error || t('tags.actionFailed'))
  } catch {
    showError(t('tags.actionFailed'))
  } finally {
    saving.value = false
  }
}
async function saveTag(tag: Tag, changes: TagChanges): Promise<boolean> {
  const value = (changes.name ?? tag.name).trim()
  if (!value) return false
  if (hasDuplicateName(value, tag.id)) {
    warning(t('tags.duplicateName'))
    return false
  }
  const input = { name: value, color: changes.color ?? tag.color, description: tag.description }
  if (input.name === tag.name && input.color === tag.color) return false
  try {
    const result = await window.api.database.command('updateTag', { id: tag.id, input })
    if (result.success && result.data !== false) {
      Object.assign(tag, input)
      return true
    }
    showError((!result.success && result.error) || t('tags.actionFailed'))
  } catch {
    showError(t('tags.actionFailed'))
  }
  return false
}
async function update(tag: Tag, changes: TagChanges): Promise<void> {
  if (saving.value) return
  pendingEdits.set(tag, { ...pendingEdits.get(tag), ...changes })
  if (updating.value) return
  updating.value = true
  let changed = false
  // The color picker can report several values while one database write is pending.
  for (const [nextTag, nextChanges] of pendingEdits) {
    pendingEdits.delete(nextTag)
    changed = (await saveTag(nextTag, nextChanges)) || changed
  }
  colorDrafts.clear()
  updating.value = false
  if (changed) eventBus.emit('tagsChanged')
}
function rename(tag: Tag, event: Event): void {
  const input = event.target as HTMLInputElement
  const name = input.value
  input.value = tag.name
  void update(tag, { name })
}
function changeColor(tag: Tag, color: string): void {
  if (saving.value) return
  colorDrafts.set(tag.id, color)
  void update(tag, { color })
}
async function confirmRemove(): Promise<void> {
  const tag = tagPendingDelete.value
  if (!tag || busy.value) return
  saving.value = true
  try {
    const result = await window.api.database.command('deleteTag', { id: tag.id })
    if (!result.success || result.data === false) {
      showError((!result.success && result.error) || t('tags.actionFailed'))
      return
    }
    if (selected.value.has(tag.id)) {
      emit(
        'update:selectedIds',
        props.selectedIds.filter((id) => id !== tag.id)
      )
    }
    tagPendingDelete.value = null
    await load()
    eventBus.emit('tagsChanged')
  } catch {
    showError(t('tags.actionFailed'))
  } finally {
    saving.value = false
  }
}
function toggleFilter(id: number): void {
  const next = new Set(props.selectedIds)
  next.has(id) ? next.delete(id) : next.add(id)
  emit('update:selectedIds', [...next])
}
async function persistOrder(): Promise<void> {
  if (busy.value) return
  saving.value = true
  try {
    const result = await window.api.database.command('reorderTags', {
      ids: tags.value.map((tag) => tag.id)
    })
    if (result.success) {
      eventBus.emit('tagsChanged')
      return
    }
    showError(result.error || t('tags.actionFailed'))
    await load()
  } catch {
    showError(t('tags.actionFailed'))
    await load()
  } finally {
    saving.value = false
  }
}
function move(index: number, direction: -1 | 1): void {
  const next = index + direction
  if (busy.value || next < 0 || next >= tags.value.length) return
  const [tag] = tags.value.splice(index, 1)
  tags.value.splice(next, 0, tag)
  void persistOrder()
}
watch(
  () => props.modelValue,
  (open) => {
    if (open) void load()
    else tagPendingDelete.value = null
  },
  { immediate: true }
)
</script>

<template>
  <BaseDialog
    :model-value="modelValue"
    :title="t('tags.title')"
    :width="740"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <form class="tag-create" @submit.prevent="create">
      <BaseInput
        v-model="name"
        class="min-w-0 flex-1"
        :aria-label="t('tags.name')"
        :placeholder="t('tags.namePlaceholder')"
        :disabled="busy"
      />
      <BaseColorPicker
        v-model="color"
        :aria-label="t('tags.color')"
        :show-value="false"
        :presets="presetColors"
        class="shrink-0"
      />
      <BaseButton type="submit" :disabled="!name.trim() || loading || busy">
        <template #left><SvgIcon name="common-plus" class-name="size-4" /></template>
        {{ t('tags.create') }}
      </BaseButton>
    </form>
    <p
      v-if="loading || loadFailed || !tags.length"
      class="py-10 text-center text-sm text-text-l"
      role="status"
    >
      {{ t(loading ? 'tags.loading' : loadFailed ? 'tags.loadFailed' : 'tags.empty') }}
    </p>
    <div v-else class="tag-manager-sections">
      <section class="tag-filter-section" :aria-label="t('tags.filters')">
        <h3 class="text-sm font-semibold">{{ t('tags.filters') }}</h3>
        <p class="mt-1 text-xs leading-relaxed text-text-l">{{ t('tags.filterHint') }}</p>
        <div class="tag-filter-choices custom-scrollbar">
          <TagChip
            v-for="tag in tags"
            :key="tag.id"
            :tag="tag"
            :selected="selected.has(tag.id)"
            interactive
            @click="toggleFilter(tag.id)"
          />
        </div>
      </section>
      <section class="min-w-0" :aria-label="t('tags.library')">
        <h3 class="mb-2 text-sm font-semibold">{{ t('tags.library') }}</h3>
        <div class="custom-scrollbar max-h-[50vh] overflow-y-auto px-1">
          <Draggable
            v-model="tags"
            item-key="id"
            tag="ul"
            handle=".tag-drag-handle"
            ghost-class="tag-sort-ghost"
            :animation="150"
            :disabled="busy"
            @update="persistOrder"
          >
            <template #item="{ element: tag, index }">
              <li class="tag-library-row">
                <button
                  type="button"
                  class="tag-drag-handle ep-focusable"
                  :aria-label="t('tags.dragSort')"
                  :title="t('tags.dragSort')"
                  :aria-description="t('tags.keyboardSort')"
                  @keydown.up.prevent="move(index, -1)"
                  @keydown.down.prevent="move(index, 1)"
                >
                  <SvgIcon name="common-drag-handle" class-name="size-4" />
                </button>
                <input
                  :value="tag.name"
                  class="tag-name-field ep-focusable"
                  :aria-label="t('tags.name')"
                  :disabled="busy"
                  @change="rename(tag, $event)"
                  @keydown.enter="($event.target as HTMLInputElement).blur()"
                />
                <BaseColorPicker
                  :model-value="colorDrafts.get(tag.id) || tag.color || '#7c3aed'"
                  :aria-label="t('tags.color')"
                  :presets="presetColors"
                  :show-value="false"
                  :disabled="saving"
                  teleport
                  class="shrink-0"
                  @change="changeColor(tag, $event)"
                />
                <BaseButton
                  variant="ghost"
                  size="sm"
                  icon-only
                  class="tag-delete"
                  :aria-label="t('tags.deleteNamed', { name: tag.name })"
                  :title="t('tags.delete')"
                  :disabled="busy"
                  @click="tagPendingDelete = tag"
                >
                  <SvgIcon name="common-delete" class-name="size-4" />
                </BaseButton>
              </li>
            </template>
          </Draggable>
        </div>
      </section>
    </div>
    <BaseDialog
      :model-value="Boolean(tagPendingDelete)"
      :title="t('tags.delete')"
      width="max-w-sm"
      @update:model-value="!$event && (tagPendingDelete = null)"
    >
      <p class="text-sm text-text-l">
        {{ t('tags.confirmDelete', { name: tagPendingDelete?.name ?? '' }) }}
      </p>
      <template #footer>
        <BaseButton variant="cancel" @click="tagPendingDelete = null">
          {{ t('tags.cancel') }}
        </BaseButton>
        <BaseButton variant="danger" :loading="saving" @click="confirmRemove">
          {{ t('tags.delete') }}
        </BaseButton>
      </template>
    </BaseDialog>
    <template #footer>
      <BaseButton
        variant="ghost"
        :disabled="!selectedIds.length"
        @click="emit('update:selectedIds', [])"
      >
        {{ t('tags.clearFilter') }}
      </BaseButton>
      <BaseButton variant="secondary" @click="emit('update:modelValue', false)">
        {{ t('common.close') }}
      </BaseButton>
    </template>
  </BaseDialog>
</template>

<style scoped>
.tag-create {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 1rem;
}
.tag-manager-sections {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  align-items: start;
  gap: 1.25rem;
}
.tag-filter-section {
  min-width: 0;
  padding: 0.875rem;
  border-radius: 0.65rem;
  background: color-mix(in srgb, currentColor 5%, transparent);
}
.tag-filter-choices {
  display: grid;
  max-height: 40vh;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 7rem), 1fr));
  align-content: start;
  gap: 0.375rem;
  margin: 0.5rem -0.25rem -0.25rem;
  overflow-y: auto;
  padding: 0.25rem;
}
.tag-filter-choices > .tag-chip {
  gap: 0.375rem;
  padding-inline: 0.5rem;
}
.tag-library-row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.25rem;
  padding: 0.35rem 0.125rem;
  border-bottom: 1px solid color-mix(in srgb, currentColor 9%, transparent);
}
.tag-library-row:last-child {
  border-bottom: 0;
}
.tag-sort-ghost {
  opacity: 0.45;
}
.tag-drag-handle {
  display: grid;
  width: 1.75rem;
  height: 1.75rem;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 0.35rem;
  color: var(--color-text-l);
  cursor: grab;
}
.tag-drag-handle:active {
  cursor: grabbing;
}
.tag-name-field {
  min-width: 0;
  height: 2rem;
  flex: 1;
  border: 1px solid transparent;
  border-radius: 0.4rem;
  background: transparent;
  padding-inline: 0.375rem;
  font-size: 0.875rem;
}
.tag-name-field:hover,
.tag-name-field:focus {
  border-color: color-mix(in srgb, currentColor 18%, transparent);
}
.tag-delete {
  flex: 0 0 auto;
  color: var(--color-danger);
}
.tag-delete:enabled:hover {
  background: color-mix(in srgb, var(--color-danger) 13%, transparent);
  color: var(--color-danger);
}
@media (max-width: 580px) {
  .tag-manager-sections {
    grid-template-columns: minmax(0, 1fr);
  }
  .tag-filter-choices {
    max-height: 22vh;
  }
}
</style>
