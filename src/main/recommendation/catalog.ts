import type Database from 'better-sqlite3'
import { withTempoOverride } from '../../../packages/recommendation-core/src'
import {
  DSP_FEATURE_VERSION,
  type DspAudioFeatures
} from '../../../packages/recommendation-core/src'
import {
  createListeningModel,
  DAY_MS,
  type ListeningEvent
} from '../../../packages/recommendation-core/src'
import { readRecommendationFeedback } from './feedback'

export const RECOMMENDATION_VERSION = 6

export function recommendationDayStart(at: number): number {
  const date = new Date(at)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

interface SongRow {
  id: number
  preference: -1 | 0 | 1
  sourceId: number | null
  artist: string | null
  album: string | null
  genre: string | null
  year: number | null
  playTimes: number
  duration: number | null
  isNewest: number
  createdAt: string | null
  features: string | null
  featureVersion: number | null
  tempoOverride: number | null
}

export function readRecommendationCatalog(
  db: Database.Database,
  at: number,
  daily: boolean,
  includeHistory = true
) {
  const rows = db
    .prepare(
      `
    SELECT s.id, s.preference, s.source_id AS sourceId, s.artist, s.album, s.genre, s.year, s.duration,
      s.play_times AS playTimes, s.is_newest AS isNewest, s.created_at AS createdAt,
      CASE WHEN @asOf IS NULL OR r.analyzed_at IS NULL OR r.analyzed_at < @asOf
        THEN f.features_json END AS features, f.feature_version AS featureVersion, t.bpm AS tempoOverride
    FROM song s
    LEFT JOIN song_audio_features f ON f.song_id=s.id AND f.feature_version=@version
    LEFT JOIN recommendation_audio_revision r ON r.song_id=f.song_id
    LEFT JOIN song_recommendation_tempo t ON t.song_id=s.id
    WHERE s.song_status != 0
  `
    )
    .all({ version: DSP_FEATURE_VERSION, asOf: daily ? at : null }) as SongRow[]
  const songs = daily
    ? rows.filter((song) => {
        const importedAt = Date.parse((song.createdAt ?? '').replace(' ', 'T'))
        return !Number.isFinite(importedAt) || importedAt < at
      })
    : rows
  const tags = db
    .prepare('SELECT song_id AS songId, tag_id AS tagId FROM song_tag')
    .all() as Array<{ songId: number; tagId: number }>
  const tagsBySong = new Map<number, number[]>()
  for (const { songId, tagId } of tags) {
    const list = tagsBySong.get(songId) ?? []
    list.push(tagId)
    tagsBySong.set(songId, list)
  }
  const playlistRows = db
    .prepare(
      `
    WITH membership AS (
      SELECT song_list_id, song_id FROM song_list_item
      WHERE @cutoff IS NULL OR COALESCE(unixepoch(created_at, 'utc') * 1000, 0) < @cutoff
    ),
    sizes AS (
      SELECT song_list_id, COUNT(*) AS size FROM membership GROUP BY song_list_id
    )
    SELECT m.song_id AS songId, SUM(CASE WHEN s.size > 100 THEN 0.25 ELSE 1 END) AS evidence
    FROM membership m JOIN sizes s ON s.song_list_id=m.song_list_id GROUP BY m.song_id
  `
    )
    .all({ cutoff: daily ? at : null }) as Array<{ songId: number; evidence: number }>
  const playlistEvidenceBySong = new Map(
    playlistRows.map(({ songId, evidence }) => [songId, evidence])
  )
  const feedback = readRecommendationFeedback(db, at + (daily ? 0 : 1))
  for (const song of songs) {
    if (!feedback.has(song.id) && song.preference !== 0) {
      feedback.set(song.id, {
        preference: song.preference,
        ...(song.preference === -1 ? { reducedAt: at } : {})
      })
    }
  }
  const history = includeHistory
    ? (db
        .prepare(
          `
    SELECT p.song_id AS songId, p.started_at AS startedAt,
     COALESCE(p.ended_at, p.started_at + p.played_ms) AS endedAt,
     p.played_ms AS playedMs, COALESCE(p.duration_ms, 0) AS durationMs,
     COALESCE(p.end_reason, 'legacy') AS endReason, p.start_origin AS startOrigin,
     p.skip_feedback AS skipFeedback, c.session_id AS sessionId, c.queue_kind AS queueKind
    FROM play_history p LEFT JOIN recommendation_play_context c ON c.play_id=p.id
    WHERE p.started_at >= ? AND p.started_at < ? AND COALESCE(p.ended_at, p.started_at + p.played_ms) < ?
  `
        )
        .all(at - 540 * DAY_MS, at, at) as ListeningEvent[])
    : []
  return { songs, tagsBySong, playlistEvidenceBySong, history, feedback }
}

export function buildCatalogModel(
  catalog: ReturnType<typeof readRecommendationCatalog>,
  at: number
) {
  return createListeningModel(
    catalog.songs.map((song) => ({
      ...song,
      tags: catalog.tagsBySong.get(song.id) ?? [],
      playlistEvidence: catalog.playlistEvidenceBySong.get(song.id),
      audio: song.features
        ? withTempoOverride(JSON.parse(song.features) as DspAudioFeatures, song.tempoOverride)
        : undefined
    })),
    catalog.history,
    catalog.feedback,
    at
  )
}
