import type Database from 'better-sqlite3'
import {
  DSP_FEATURE_VERSION,
  type DspAudioFeatures
} from '../../../packages/recommendation-core/src'
import { buildCatalogModel, readRecommendationCatalog, RECOMMENDATION_VERSION } from './catalog'

export interface RankedTrack {
  songId: number
  score: number
  reason: { code: 'similarAudio' | 'similarMetadata' | 'listeningTransition'; anchorSongId: number }
}

const limitOf = (value: number | undefined): number =>
  Number.isFinite(value) ? Math.min(100, Math.max(1, Math.floor(value!))) : 20

export function getSimilarTracks(
  db: Database.Database,
  input: { seedSongId: number; limit?: number },
  includeHistory = true,
  now = Date.now()
) {
  if (!Number.isSafeInteger(input.seedSongId) || input.seedSongId <= 0)
    throw new Error('Invalid seed song ID')
  const catalog = readRecommendationCatalog(db, now, false, includeHistory)
  const seed = catalog.songs.find((song) => song.id === input.seedSongId)
  const seedFeature = seed?.features ? (JSON.parse(seed.features) as DspAudioFeatures) : null
  const status = seedFeature
    ? 'ready'
    : seed?.sourceId === null && seed.featureVersion !== DSP_FEATURE_VERSION
      ? 'pending'
      : 'unavailable'
  const model = buildCatalogModel(catalog, now)
  const items: RankedTrack[] = []
  if (seed) {
    for (const song of catalog.songs) {
      if (song.id === seed.id || model.feedbackAt(song.id).phase !== 'normal') continue
      const match = model.compare(seed.id, song.id)
      if (match.coverage < 0.15 || match.score <= 0.5 || match.tempoConflict) continue
      items.push({
        songId: song.id,
        score: match.score,
        reason: {
          code:
            match.audio !== undefined && match.audio >= 0.65 ? 'similarAudio' : 'similarMetadata',
          anchorSongId: seed.id
        }
      })
    }
  }
  return {
    status,
    seedFeatureVersion: seedFeature ? DSP_FEATURE_VERSION : null,
    featureVersion: DSP_FEATURE_VERSION,
    seedFeatures: seedFeature,
    items: items
      .sort((a, b) => b.score - a.score || a.songId - b.songId)
      .slice(0, limitOf(input.limit))
  }
}

export interface RadioQuery {
  seedSongId: number
  currentSongId?: number
  recentSongIds?: number[]
  limit?: number
}

export function getRadioTracks(
  db: Database.Database,
  input: RadioQuery,
  includeHistory: boolean,
  now = Date.now()
): { version: number; seedSongId: number; items: RankedTrack[] } {
  if (!Number.isSafeInteger(input.seedSongId) || input.seedSongId <= 0)
    throw new Error('Invalid radio seed')
  const catalog = readRecommendationCatalog(db, now, false, includeHistory)
  const seed = catalog.songs.find((song) => song.id === input.seedSongId)
  const result = {
    version: RECOMMENDATION_VERSION,
    seedSongId: input.seedSongId,
    items: [] as RankedTrack[]
  }
  if (!seed) return result
  const recent = new Set(Array.isArray(input.recentSongIds) ? input.recentSongIds.slice(-500) : [])
  recent.add(seed.id)
  const current = input.currentSongId ?? seed.id
  recent.add(current)
  const model = buildCatalogModel(catalog, now)
  const transition = model.transitions.get(current)
  const ranked: Array<RankedTrack & { artist: string }> = []
  const fallback: Array<RankedTrack & { artist: string }> = []
  for (const song of catalog.songs) {
    if (recent.has(song.id)) continue
    const feedback = model.feedbackAt(song.id)
    if (feedback.phase !== 'normal') continue
    const match = model.compare(seed.id, song.id)
    const next = transition?.get(song.id) ?? 0
    const related = model.related.get(seed.id)?.get(song.id) ?? 0
    if (match.tempoConflict) continue
    const pool = match.coverage >= 0.15 || next || related ? ranked : fallback
    pool.push({
      songId: song.id,
      artist: song.artist?.trim().toLowerCase() || `song:${song.id}`,
      score: Math.max(
        0,
        0.6 * match.score +
          0.18 * next +
          0.08 * related -
          0.1 * feedback.implicit -
          0.12 * feedback.explicit
      ),
      reason:
        next >= 0.15 && next * 0.18 > Math.max(0, match.score - 0.5) * 0.6
          ? { code: 'listeningTransition', anchorSongId: current }
          : {
              code:
                match.audio !== undefined && match.audio >= 0.65
                  ? 'similarAudio'
                  : 'similarMetadata',
              anchorSongId: seed.id
            }
    })
  }
  const chosen = new Set<number>()
  const byArtist = new Set<string>()
  const limit = limitOf(input.limit)
  ranked.sort((a, b) => b.score - a.score || a.songId - b.songId)
  const candidates = (ranked.length ? ranked : fallback)
    .slice(0, Math.max(120, limit * 4))
    .flatMap((item) => {
      const { personalization } = model.score(item.songId, true)
      return ranked.length || personalization
        ? [{ ...item, score: item.score + 0.14 * personalization }]
        : []
    })
    .sort((a, b) => b.score - a.score || a.songId - b.songId)
  for (const uniqueArtist of [true, false]) {
    for (const { artist, ...item } of candidates) {
      if (chosen.has(item.songId) || (uniqueArtist && byArtist.has(artist))) continue
      chosen.add(item.songId)
      byArtist.add(artist)
      result.items.push(item)
      if (result.items.length >= limit) return result
    }
  }
  return result
}
