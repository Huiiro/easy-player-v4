import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef } from 'vue'
import eventBus from '@/utils/eventBus'
import type { LibrarySong, SongTag } from '@/types/library'

/** The footer and player share one refresh for the current song, even with an old queue. */
export function useCurrentSongTags(
  song: () => LibrarySong | null
): ComputedRef<readonly SongTag[]> {
  const snapshot = shallowRef<{ id: number; tags: SongTag[] }>()
  const revision = ref(0)
  const onTagsChanged = (): void => {
    revision.value++
  }
  eventBus.on('tagsChanged', onTagsChanged)
  onScopeDispose(() => eventBus.off('tagsChanged', onTagsChanged))

  watch(
    [() => song()?.id, revision],
    async ([id], _previous, onCleanup) => {
      if (snapshot.value?.id !== id) snapshot.value = undefined
      if (id == null) return
      let current = true
      onCleanup(() => (current = false))
      try {
        const result = await window.api.database.command('listTags', { songId: id })
        if (current && song()?.id === id && result.success) {
          const tags = result.data as (SongTag & { isIncluded: boolean })[]
          snapshot.value = { id, tags: tags.filter((tag) => tag.isIncluded) }
        }
      } catch {
        // Keep the most recent available tags while the library is unavailable.
      }
    },
    { immediate: true }
  )
  return computed(() => {
    const current = song()
    return snapshot.value && snapshot.value.id === current?.id
      ? snapshot.value.tags
      : (current?.tags ?? [])
  })
}
