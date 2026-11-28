<script setup lang="ts">
import SvgIcon from '@/components/svg/SvgIcon.vue'
import type { SongTag } from '@/types/library'

defineProps<{
  tag: SongTag
  compact?: boolean
  interactive?: boolean
  selected?: boolean
}>()
</script>

<template>
  <component
    :is="interactive ? 'button' : 'span'"
    class="tag-chip"
    :class="{ 'tag-chip--compact': compact, 'tag-chip--interactive ep-focusable': interactive }"
    :type="interactive ? 'button' : undefined"
    :aria-pressed="interactive ? selected : undefined"
    :data-selected="interactive && selected"
    :style="{ '--tag-color': tag.color || '#7c3aed' }"
    :title="tag.name"
  >
    <span class="tag-chip-mark" aria-hidden="true"></span>
    <span class="tag-chip-name">{{ tag.name }}</span>
    <span v-if="interactive" class="tag-chip-state" aria-hidden="true">
      <SvgIcon v-if="selected" name="common-check" class-name="size-3.5" />
    </span>
  </component>
</template>

<style scoped>
.tag-chip {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.4em;
  padding: 0.2em 0.55em;
  border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
  border-radius: 0.4em;
  background: color-mix(in srgb, var(--tag-color) 10%, transparent);
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}
.tag-chip--compact {
  padding-block: 1px;
  font-size: 10px;
}
.tag-chip-mark {
  width: 3px;
  height: 0.85em;
  flex: 0 0 auto;
  border-radius: 2px;
  background: var(--tag-color);
}
.tag-chip-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tag-chip--interactive {
  min-height: 2rem;
  gap: 0.5rem;
  padding: 0.35rem 0.65rem;
  border-radius: 0.45rem;
  font-size: 0.8125rem;
  text-align: start;
  cursor: pointer;
  transition:
    background var(--motion-duration-fast),
    border-color var(--motion-duration-fast);
}
.tag-chip--interactive:enabled:hover,
.tag-chip[data-selected='true'] {
  background: color-mix(in srgb, var(--tag-color) 20%, transparent);
  border-color: color-mix(in srgb, var(--tag-color) 55%, currentColor 10%);
}
.tag-chip--interactive:disabled {
  cursor: wait;
  opacity: 0.55;
}
.tag-chip-state {
  display: grid;
  width: 0.875rem;
  flex: 0 0 auto;
  place-items: center;
  margin-inline-start: auto;
}
</style>
