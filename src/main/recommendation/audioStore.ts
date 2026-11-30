import type Database from 'better-sqlite3'
import { explicitReduction } from '../../../packages/recommendation-core/src/listening'
import { readRecommendationFeedback } from './feedback'
import {
  compareDspAudio,
  hasDspTempoConflict,
  hasDspTempoOctaveDisagreement,
  hasReliableTempoLevel,
  isRecommendationBpm,
  withTempoOverride,
  DSP_FEATURE_VERSION,
  MIN_READABLE_DSP_FEATURE_VERSION,
  type DspAudioFeatures,
  type AudioTempo
} from '../../../packages/recommendation-core/src'

export interface AudioLibraryRow {
  id: number
  file: string
  duration: number | null
  fileVersion: string | null
  featureVersion: number | null
  retryAfter: number | null
}

export interface SimilarTracksResult {
  status: 'pending' | 'unavailable' | 'ready'
  featureVersion: number
  seedFeatureVersion: number | null
  seedFeatures: DspAudioFeatures | null
  items: Array<{
    songId: number
    score: number
    reason: { code: 'similarAudio'; anchorSongId: number }
  }>
}

interface AudioFeatureStore {
  nextBatch(after: number): AudioLibraryRow[]
  get(songId: number): AudioLibraryRow | undefined
  coverage(): { total: number; indexed: number; current: number }
  remove(songId: number): void
  save(
    row: AudioLibraryRow,
    fileVersion: string,
    features: DspAudioFeatures | null,
    retryAfter: number
  ): boolean
}

export function createAudioFeatureStore(db: Database.Database): AudioFeatureStore {
  const eligible = `SELECT s.id, s.audio AS file, s.duration, f.file_version AS fileVersion,
      f.feature_version AS featureVersion, f.retry_after AS retryAfter
     FROM song s LEFT JOIN song_audio_features f ON f.song_id = s.id
     WHERE s.source_id IS NULL AND s.song_status != 0`
  const batch = db.prepare(eligible + ' AND s.id > ? ORDER BY s.id LIMIT 32')
  const byId = db.prepare(eligible + ' AND s.id = ?')
  const coverage = db.prepare(`SELECT COUNT(*) AS total,
       COUNT(CASE WHEN f.feature_version BETWEEN ? AND ? AND f.features_json IS NOT NULL THEN 1 END) AS indexed,
       COUNT(CASE WHEN f.feature_version = ? AND f.features_json IS NOT NULL THEN 1 END) AS current
     FROM song s LEFT JOIN song_audio_features f ON f.song_id = s.id
     WHERE s.source_id IS NULL AND s.song_status != 0`)
  const remove = db.prepare('DELETE FROM song_audio_features WHERE song_id = ?')
  const previousTempo = db
    .prepare(
      `SELECT COALESCE(json_extract(features_json, '$.priorTempo'), json_extract(features_json, '$.tempo'))
     FROM song_audio_features WHERE song_id = ? AND file_version = ?`
    )
    .pluck()
  const save = db.prepare(
    `INSERT INTO song_audio_features (song_id, file_version, feature_version, features_json, retry_after)
     SELECT id, ?, ?, ?, ? FROM song
     WHERE id = ? AND audio = ? AND source_id IS NULL AND song_status != 0 AND duration IS ?
     ON CONFLICT(song_id) DO UPDATE SET file_version = excluded.file_version,
       feature_version = CASE WHEN excluded.retry_after > 0
         AND song_audio_features.file_version = excluded.file_version AND song_audio_features.features_json IS NOT NULL
         THEN song_audio_features.feature_version ELSE excluded.feature_version END,
       features_json = CASE WHEN excluded.retry_after > 0 AND song_audio_features.file_version = excluded.file_version
         THEN song_audio_features.features_json ELSE excluded.features_json END,
       retry_after = excluded.retry_after`
  )
  const setRevision = db.prepare(`
    INSERT INTO recommendation_audio_revision (song_id, analyzed_at) VALUES (?, ?)
    ON CONFLICT(song_id) DO UPDATE SET analyzed_at=excluded.analyzed_at
  `)

  return {
    nextBatch: (after: number) => batch.all(after) as AudioLibraryRow[],
    get: (songId: number) => byId.get(songId) as AudioLibraryRow | undefined,
    remove: (songId: number) => remove.run(songId),
    coverage: () =>
      coverage.get(
        MIN_READABLE_DSP_FEATURE_VERSION,
        DSP_FEATURE_VERSION,
        DSP_FEATURE_VERSION
      ) as ReturnType<AudioFeatureStore['coverage']>,
    save: db.transaction(
      (
        row: AudioLibraryRow,
        fileVersion: string,
        features: DspAudioFeatures | null,
        retryAfter: number
      ) => {
        if (
          features &&
          (!features.tempo || !hasReliableTempoLevel(features.tempo)) &&
          row.fileVersion === fileVersion &&
          row.featureVersion !== null
        ) {
          const previous = previousTempo.get(row.id, fileVersion)
          if (typeof previous === 'string') {
            const priorTempo = JSON.parse(previous) as AudioTempo
            if (
              isRecommendationBpm(priorTempo.bpm) &&
              (!features.tempo || hasDspTempoOctaveDisagreement(priorTempo, features.tempo))
            ) {
              features = { ...features, priorTempo }
            }
          }
        }
        const saved =
          save.run(
            fileVersion,
            DSP_FEATURE_VERSION,
            features === null ? null : JSON.stringify(features),
            retryAfter,
            row.id,
            row.file,
            row.duration
          ).changes > 0
        if (saved && features && retryAfter === 0) setRevision.run(row.id, Date.now())
        return saved
      }
    )
  }
}

export function setRecommendationTempo(
  db: Database.Database,
  songId: number,
  bpm: number | null
): void {
  if (!Number.isSafeInteger(songId) || songId <= 0) throw new Error('Invalid song ID')
  if (bpm === null) {
    db.prepare('DELETE FROM song_recommendation_tempo WHERE song_id = ?').run(songId)
    return
  }
  if (!isRecommendationBpm(bpm)) throw new Error('Invalid BPM correction')
  const saved = db
    .prepare(
      `INSERT INTO song_recommendation_tempo(song_id, bpm)
     SELECT id, ? FROM song WHERE id = ? AND song_status != 0 AND source_id IS NULL
     ON CONFLICT(song_id) DO UPDATE SET bpm = excluded.bpm`
    )
    .run(Math.round(bpm * 10) / 10, songId)
  if (!saved.changes) throw new Error('Song is unavailable for tempo correction')
}

export function getAudioSimilarTracks(
  db: Database.Database,
  seedSongId: number,
  limit = 20
): SimilarTracksResult {
  if (!Number.isSafeInteger(seedSongId) || seedSongId <= 0) throw new Error('Invalid seed song ID')
  const size = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 20
  const seed = db
    .prepare(
      `SELECT s.source_id AS sourceId, f.features_json AS features, f.feature_version AS version,
         t.bpm AS tempoOverride
       FROM song s LEFT JOIN song_audio_features f ON f.song_id = s.id AND f.feature_version BETWEEN ? AND ?
       LEFT JOIN song_recommendation_tempo t ON t.song_id = s.id
       WHERE s.id = ? AND s.song_status != 0`
    )
    .get(MIN_READABLE_DSP_FEATURE_VERSION, DSP_FEATURE_VERSION, seedSongId) as
    | {
        sourceId: number | null
        features: string | null
        version: number | null
        tempoOverride: number | null
      }
    | undefined
  const empty: SimilarTracksResult = {
    status:
      seed && seed.sourceId === null && seed.version !== DSP_FEATURE_VERSION
        ? 'pending'
        : 'unavailable',
    featureVersion: DSP_FEATURE_VERSION,
    seedFeatureVersion: seed?.version ?? null,
    seedFeatures: null,
    items: []
  }
  if (!seed?.features || seed.version !== DSP_FEATURE_VERSION) return empty

  const seedFeatures = JSON.parse(seed.features) as DspAudioFeatures
  const effectiveSeed = withTempoOverride(seedFeatures, seed.tempoOverride)
  const result: SimilarTracksResult = { ...empty, status: 'ready', seedFeatures }
  const rows = db
    .prepare(
      `SELECT f.song_id AS songId, f.features_json AS features, t.bpm AS tempoOverride, s.preference
       FROM song_audio_features f JOIN song s ON s.id = f.song_id
       LEFT JOIN song_recommendation_tempo t ON t.song_id = s.id
       WHERE f.feature_version = ? AND f.features_json IS NOT NULL AND f.song_id != ?
         AND s.song_status != 0`
    )
    .all(DSP_FEATURE_VERSION, seedSongId) as Array<{
    songId: number
    features: string
    tempoOverride: number | null
    preference: number
  }>
  const now = Date.now()
  const feedback = readRecommendationFeedback(db, now + 1)
  result.items = rows
    .flatMap(({ songId, features, tempoOverride, preference }) => {
      const state = feedback.get(songId)
      if (state ? explicitReduction(state, now) >= 0.25 : preference === -1) return []
      const candidate = withTempoOverride(JSON.parse(features) as DspAudioFeatures, tempoOverride)
      return hasDspTempoConflict(effectiveSeed.tempo, candidate.tempo)
        ? []
        : [{ songId, score: compareDspAudio(effectiveSeed, candidate) }]
    })
    .sort((a, b) => b.score - a.score || a.songId - b.songId)
    .slice(0, size)
    .map((item) => ({
      ...item,
      reason: { code: 'similarAudio', anchorSongId: seedSongId }
    }))
  return result
}
