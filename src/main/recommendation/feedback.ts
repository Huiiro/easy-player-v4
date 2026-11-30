import type Database from 'better-sqlite3'
import type { ExplicitFeedback } from '../../../packages/recommendation-core/src'

export function readRecommendationFeedback(
  db: Database.Database,
  cutoff: number
): Map<number, ExplicitFeedback> {
  const actions = db
    .prepare(
      `
    SELECT song_id AS songId, occurred_at AS at, preference
    FROM recommendation_feedback ORDER BY occurred_at, id
  `
    )
    .all() as Array<{ songId: number; at: number; preference: -1 | 0 | 1 | null }>
  const result = new Map<number, ExplicitFeedback>()
  for (const action of actions) {
    const state = result.get(action.songId) ?? { preference: 0 }
    result.set(action.songId, state)
    if (action.at >= cutoff) continue
    if (action.preference === null) {
      state.resetAt = action.at
      if (state.preference === -1) state.preference = 0
    } else {
      state.preference = action.preference
      state.reducedAt = action.preference === -1 ? action.at : undefined
    }
  }
  return result
}

export function writeRecommendationFeedback(
  db: Database.Database,
  songId: number,
  at: number,
  preference: -1 | 0 | 1 | null
): void {
  db.prepare(
    'INSERT INTO recommendation_feedback (song_id, occurred_at, preference) VALUES (?, ?, ?)'
  ).run(songId, at, preference)
}
