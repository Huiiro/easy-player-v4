import { getDatabase } from '../index'
import {
  getDailyRecommendationGroups,
  getRecentDiscoveryGroups,
  getRecommendationScores,
  selectRecommendationGroups
} from '../recommendations'
import type { RecommendationScore } from '../recommendations'
import type { Song } from '../types'
import { explicitReduction } from '../../../../packages/recommendation-core/src'
import {
  selectSmartNext,
  type ShuffleScore
} from '../../../../packages/recommendation-core/src'
import { readRecommendationFeedback } from '../../recommendation/feedback'
import { RECOMMENDATION_VERSION } from '../../recommendation/catalog'
import { getRadioTracks, type RadioQuery } from '../../recommendation/retrieval'
import { songColumns, type SongRow, attachTags, mapSong } from './songHelpers'
import { getSongsByIds } from './songs'

type RecommendationGroup = 'recommended' | 'discovery' | 'lessRecommended'

type RecommendationSong = Song & RecommendationScore

type HomeRecommendationGroup = 'recommended' | 'discovery'

type HomeRecommendationCard = {
  group: HomeRecommendationGroup
  generatedFor: string
  songs: RecommendationSong[]
  total: number
}

function attachRecommendationSongs(items: RecommendationScore[]): RecommendationSong[] {
  if (!items.length) return []
  const ids = items.map((score) => score.songId)
  const rows = getDatabase()
    .prepare(`SELECT ${songColumns} FROM song WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as SongRow[]
  const songs = new Map(attachTags(rows.map(mapSong)).map((song) => [song.id, song]))
  return items.flatMap((score) => {
    const song = songs.get(score.songId)
    return song ? [{ ...song, ...score }] : []
  })
}

function snapshotVisibility(at: number): (score: RecommendationScore) => boolean {
  const db = getDatabase()
  const feedback = readRecommendationFeedback(db, at + 1)
  const playable = new Map<number, number>(
    (
      db.prepare('SELECT id, preference FROM song WHERE song_status != 0').all() as Array<{
        id: number
        preference: number
      }>
    ).map(({ id, preference }) => [id, preference])
  )
  return ({ songId }) => {
    if (!playable.has(songId)) return false
    const state = feedback.get(songId)
    return state ? explicitReduction(state, at) < 0.5 : playable.get(songId) !== -1
  }
}

function pageSnapshot(
  scores: RecommendationScore[],
  visible: (score: RecommendationScore) => boolean,
  size: number,
  cursor = 0
) {
  const items: RecommendationScore[] = []
  let offset = Number.isSafeInteger(cursor) && cursor >= 0 ? Math.min(cursor, scores.length) : 0
  for (; offset < scores.length && items.length < size; offset++) {
    if (visible(scores[offset])) items.push(scores[offset])
  }
  while (offset < scores.length && !visible(scores[offset])) offset++
  return { items, nextCursor: offset < scores.length ? offset : null }
}

export function getHomeRecommendations(): HomeRecommendationCard[] {
  const now = Date.now()
  const today = getDailyRecommendationGroups(now)
  const visible = snapshotVisibility(now)
  const favorites = today.recommended.filter(visible)
  const favorite: HomeRecommendationCard = {
    group: 'recommended',
    generatedFor: today.generatedFor,
    songs: attachRecommendationSongs(favorites.slice(0, 20)),
    total: favorites.length
  }
  const discovery = getRecentDiscoveryGroups(now)
    .map(({ generatedFor, scores }) => ({ generatedFor, scores: scores.filter(visible) }))
    .filter(({ scores }) => scores.length > 0)
    .map(({ generatedFor, scores }): HomeRecommendationCard => ({
      group: 'discovery',
      generatedFor,
      songs: attachRecommendationSongs(scores.slice(0, 20)),
      total: scores.length
    }))
  return [favorite, ...discovery]
}

export function getHomeRecommendationSongs(
  group: HomeRecommendationGroup,
  generatedFor: string
): RecommendationSong[] {
  if (group === 'recommended') {
    const today = getDailyRecommendationGroups()
    return generatedFor === today.generatedFor
      ? attachRecommendationSongs(today.recommended.filter(snapshotVisibility(Date.now())))
      : []
  }
  if (group === 'discovery') {
    const snapshot = getRecentDiscoveryGroups().find((item) => item.generatedFor === generatedFor)
    return snapshot
      ? attachRecommendationSongs(snapshot.scores.filter(snapshotVisibility(Date.now())))
      : []
  }
  return []
}

export function getRecommendations(limit = 24): {
  recommended: Array<Song & RecommendationScore>
  discovery: Array<Song & RecommendationScore>
  lessRecommended: Array<Song & RecommendationScore>
  totals: Record<RecommendationGroup, number>
  cursors: Record<HomeRecommendationGroup, number | null>
  generatedFor: string
  dataThrough: string
} {
  const bounded = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 24
  const groups = getDailyRecommendationGroups()
  const visible = snapshotVisibility(Date.now())
  const recommended = groups.recommended.filter(visible)
  const discovery = groups.discovery.filter(visible)
  const favoritePage = pageSnapshot(groups.recommended, visible, bounded)
  const discoveryPage = pageSnapshot(groups.discovery, visible, bounded)
  // Feedback management reflects resets immediately; daily listening lists stay fixed.
  const lessRecommended = selectRecommendationGroups(getRecommendationScores(), 100).lessRecommended
  return {
    recommended: attachRecommendationSongs(favoritePage.items),
    discovery: attachRecommendationSongs(discoveryPage.items),
    lessRecommended: attachRecommendationSongs(lessRecommended.slice(0, bounded)),
    totals: {
      recommended: recommended.length,
      discovery: discovery.length,
      lessRecommended: lessRecommended.length
    },
    cursors: { recommended: favoritePage.nextCursor, discovery: discoveryPage.nextCursor },
    generatedFor: groups.generatedFor,
    dataThrough: groups.dataThrough
  }
}

export function getRecommendationPage(
  group: RecommendationGroup,
  excludeSongIds: number[] = [],
  limit = 20
): { items: RecommendationSong[]; total: number; generatedFor: string } {
  if (!['recommended', 'discovery', 'lessRecommended'].includes(group))
    return { items: [], total: 0, generatedFor: '' }
  const excluded = new Set(
    Array.isArray(excludeSongIds)
      ? excludeSongIds.filter((id) => Number.isInteger(id) && id > 0)
      : []
  )
  const size = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 24
  const daily = getDailyRecommendationGroups()
  const scores =
    group === 'lessRecommended'
      ? selectRecommendationGroups(getRecommendationScores(), 100).lessRecommended
      : daily[group].filter(snapshotVisibility(Date.now()))
  return {
    items: attachRecommendationSongs(
      scores.filter((score) => !excluded.has(score.songId)).slice(0, size)
    ),
    total: scores.length,
    generatedFor: daily.generatedFor
  }
}

export function getDailyDiscovery({
  localDate,
  group,
  cursor = 0,
  limit = 20
}: {
  localDate?: string
  group: HomeRecommendationGroup
  cursor?: number
  limit?: number
}) {
  if (group !== 'recommended' && group !== 'discovery')
    throw new Error('Invalid recommendation group')
  const now = Date.now()
  const today = getDailyRecommendationGroups(now)
  const generatedFor = localDate ?? today.generatedFor
  const scores =
    generatedFor === today.generatedFor
      ? today[group]
      : group === 'discovery'
        ? (getRecentDiscoveryGroups(now).find((entry) => entry.generatedFor === generatedFor)
            ?.scores ?? [])
        : []
  const size = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 20
  const visible = snapshotVisibility(now)
  const page = pageSnapshot(scores, visible, size, cursor)
  const [year, month, day] = generatedFor.split('-').map(Number)
  return {
    version: RECOMMENDATION_VERSION,
    generatedFor,
    cutoffAt: /^\d{4}-\d{2}-\d{2}$/.test(generatedFor)
      ? new Date(year, month - 1, day).getTime()
      : null,
    items: attachRecommendationSongs(page.items),
    total: scores.filter(visible).length,
    nextCursor: page.nextCursor
  }
}

export function getRadio(input: RadioQuery, includeHistory: boolean) {
  const result = getRadioTracks(getDatabase(), input, includeHistory)
  const tracks = new Map(
    getSongsByIds(result.items.map(({ songId }) => songId)).map((song) => [song.id, song])
  )
  return {
    ...result,
    items: result.items.flatMap((item) => {
      const song = tracks.get(item.songId)
      return song ? [{ ...item, song }] : []
    })
  }
}

export interface SmartQueueQuery {
  queueRevision: number
  queueEntries: Array<{ entryId: string; songId: number }>
  currentEntryId?: string
  playedSongIds?: number[]
}

export function getSmartQueue(input: SmartQueueQuery, includeHistory: boolean) {
  const { queueRevision, queueEntries, currentEntryId } = input
  if (
    !Number.isSafeInteger(queueRevision) ||
    !Array.isArray(queueEntries) ||
    queueEntries.length > 10_000 ||
    queueEntries.some(
      (entry) =>
        !entry ||
        typeof entry.entryId !== 'string' ||
        !Number.isSafeInteger(entry.songId) ||
        entry.songId <= 0
    ) ||
    new Set(queueEntries.map((entry) => entry.entryId)).size !== queueEntries.length
  )
    throw new Error('Invalid smart queue')
  const scores = new Map<number, ShuffleScore>(
    getRecommendationScores(Date.now(), false, includeHistory).map((score) => [
      score.songId,
      {
        weight: score.weight,
        plays: score.recentEngagedPlays,
        preference: score.preference,
        phase: score.phase,
        transitions: score.transitions ? new Map(score.transitions) : undefined
      }
    ])
  )
  const songs = new Map(
    getSongsByIds(queueEntries.map((entry) => entry.songId)).map((song) => [song.id, song])
  )
  const queue = queueEntries.map(
    ({ songId }) => songs.get(songId) ?? { id: songId, artist: null, album: null, songStatus: 0 }
  )
  const current = queueEntries.findIndex(({ entryId }) => entryId === currentEntryId)
  const played = new Set(
    Array.isArray(input.playedSongIds) ? input.playedSongIds.slice(-10_000) : []
  )
  const selected = selectSmartNext(queue, current, played, scores)
  const item = queueEntries[selected]
  const anchorSongId = queue[current]?.id
  return {
    version: RECOMMENDATION_VERSION,
    queueRevision,
    item: item
      ? {
          ...item,
          score: scores.get(item.songId)?.weight ?? 1,
          reason:
            anchorSongId && scores.get(anchorSongId)?.transitions?.has(item.songId)
              ? { code: 'listeningTransition', anchorSongId }
              : { code: 'tasteProfile' }
        }
      : null
  }
}
