import type Database from 'better-sqlite3'
import {
  DSP_FEATURE_VERSION,
  FAST_TEMPO_START,
  SLOW_TEMPO_LIMIT,
  MIN_READABLE_DSP_FEATURE_VERSION,
  explainDspAudio,
  isRecommendationBpm,
  withTempoOverride,
  type DspAudioFeatures
} from '../../../packages/recommendation-core/src'
import type {
  AudioLabCatalog,
  AudioLabCatalogQuery,
  AudioLabResult,
  AudioLabTrack
} from '../../shared/recommendationAudio'
import { getAudioSimilarTracks } from './audioStore'

const featureJoin = `FROM song s LEFT JOIN song_audio_features f
  ON f.song_id = s.id AND f.feature_version BETWEEN ${MIN_READABLE_DSP_FEATURE_VERSION} AND ${DSP_FEATURE_VERSION}
  LEFT JOIN song_recommendation_tempo t ON t.song_id = s.id`
const localCatalog = `${featureJoin} WHERE s.song_status != 0 AND s.source_id IS NULL`
const current = `f.feature_version = ${DSP_FEATURE_VERSION} AND f.features_json IS NOT NULL`
const pending = `f.feature_version IS NULL OR f.feature_version != ${DSP_FEATURE_VERSION}`
const selectBpm = (condition: string): string => `COALESCE(t.bpm, CASE WHEN ${condition}
  THEN COALESCE(json_extract(f.features_json, '$.priorTempo.bpm'), json_extract(f.features_json, '$.tempo.bpm')) END)`
const selectedBpm = selectBpm(current)
const columns = `s.id, s.title, s.artist, s.album, s.cover, f.feature_version AS featureVersion,
  ${selectedBpm} AS bpm, t.bpm AS tempoOverride,
  CASE WHEN ${current} THEN 'ready'
    WHEN ${pending} THEN 'pending' ELSE 'unavailable' END AS status`

export function getAudioLabReferenceBpm(
  db: Database.Database,
  songId: number,
  fileVersion: string
): number | null {
  const bpm = db
    .prepare(
      `SELECT ${selectBpm(`f.file_version = ? AND ${current}`)} ${localCatalog} AND s.id = ?`
    )
    .pluck()
    .get(fileVersion, songId)
  return isRecommendationBpm(bpm) ? bpm : null
}

export function getAudioLabCatalog(
  db: Database.Database,
  query: AudioLabCatalogQuery = {}
): AudioLabCatalog {
  const search =
    typeof query.search === 'string' ? query.search.trim().toLowerCase().slice(0, 120) : ''
  const offset =
    typeof query.offset === 'number' && Number.isSafeInteger(query.offset) && query.offset > 0
      ? query.offset
      : 0
  const conditions = {
    all: '',
    ready: ` AND ${current}`,
    pending: ` AND (${pending})`,
    tempo: ` AND ${selectedBpm} IS NOT NULL`
  }
  const filter = query.filter ?? 'ready'
  const condition = Object.hasOwn(conditions, filter) ? conditions[filter] : conditions.ready
  const searchClause = search
    ? ` AND (instr(lower(s.title), @search) > 0 OR instr(lower(s.artist), @search) > 0
         OR instr(lower(s.album), @search) > 0 OR instr(lower(s.file_name), @search) > 0)`
    : ''
  const bandConditions = {
    slow: ` AND ${selectedBpm} < ${SLOW_TEMPO_LIMIT}`,
    medium: ` AND ${selectedBpm} >= ${SLOW_TEMPO_LIMIT} AND ${selectedBpm} < ${FAST_TEMPO_START}`,
    fast: ` AND ${selectedBpm} >= ${FAST_TEMPO_START}`
  }
  const band = query.tempoBand
  const bandClause =
    filter === 'tempo' && band && Object.hasOwn(bandConditions, band) ? bandConditions[band] : ''
  const filtered = localCatalog + condition + bandClause + searchClause
  const params = { search, offset }
  const coverage = db
    .prepare(
      `SELECT COUNT(*) AS local, COUNT(f.features_json) AS ready,
       COUNT(${selectedBpm}) AS tempo,
       COUNT(CASE WHEN ${current} THEN 1 END) AS current
       ${localCatalog}`
    )
    .get() as AudioLabCatalog['coverage']
  const total = (
    db.prepare(`SELECT COUNT(*) AS total ${filtered}`).get(params) as { total: number }
  ).total
  const items = db
    .prepare(
      `SELECT ${columns} ${filtered} ORDER BY s.title COLLATE NOCASE, s.id LIMIT 16 OFFSET @offset`
    )
    .all(params) as AudioLabTrack[]
  return { coverage, featureVersion: DSP_FEATURE_VERSION, items, total }
}

export function getAudioLabResult(db: Database.Database, seedSongId: number): AudioLabResult {
  const result = getAudioSimilarTracks(db, seedSongId, 16)
  const seed = (db.prepare(`SELECT ${columns} ${localCatalog} AND s.id = ?`).get(seedSongId) ??
    null) as AudioLabTrack | null
  const { status, featureVersion, seedFeatures } = result
  if (!result.items.length || !seedFeatures)
    return { status, featureVersion, seed, seedFeatures, items: [] }

  const ids = result.items.map((item) => item.songId)
  const rows = db
    .prepare(
      `SELECT ${columns}, f.features_json AS features ${localCatalog}
        AND s.id IN (${ids.map(() => '?').join(',')})`
    )
    .all(...ids) as Array<AudioLabTrack & { features: string }>
  const byId = new Map(rows.map(({ features, ...track }) => [track.id, { features, track }]))
  const effectiveSeed = withTempoOverride(seedFeatures, seed?.tempoOverride ?? null)
  const items = result.items.flatMap(({ songId, score }) => {
    const row = byId.get(songId)
    if (!row) return []
    const features = JSON.parse(row.features) as DspAudioFeatures
    return [
      {
        track: row.track,
        features,
        score,
        match: explainDspAudio(effectiveSeed, withTempoOverride(features, row.track.tempoOverride))
      }
    ]
  })
  return { status, featureVersion, seed, seedFeatures, items }
}
