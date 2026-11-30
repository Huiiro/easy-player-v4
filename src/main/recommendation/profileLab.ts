import type Database from 'better-sqlite3'
import type {
  ProfileTrack,
  RecommendationProfileMode,
  RecommendationProfileSnapshot
} from '../../shared/recommendationProfile'
import { buildCatalogModel, readRecommendationCatalog, recommendationDayStart } from './catalog'

export function getRecommendationProfile(
  db: Database.Database,
  mode: RecommendationProfileMode,
  now = Date.now()
): RecommendationProfileSnapshot {
  const daily = mode === 'daily'
  const asOf = daily ? recommendationDayStart(now) : now
  const model = buildCatalogModel(readRecommendationCatalog(db, asOf, daily), asOf)
  const profiles = model.describeProfiles(!daily)
  const ids = new Set<number>()
  for (const { anchors } of profiles) {
    for (const anchor of anchors) {
      ids.add(anchor.id)
      if (anchor.alternate !== undefined) ids.add(anchor.alternate)
    }
  }
  const tracks = ids.size
    ? (db
        .prepare(
          `SELECT id, title, artist, genre FROM song WHERE id IN (${[...ids].map(() => '?')})`
        )
        .all(...ids) as ProfileTrack[])
    : []
  const byId = new Map(tracks.map((track) => [track.id, track]))
  return {
    asOf,
    profiles: profiles.map(({ anchors, ...profile }) => ({
      ...profile,
      anchors: anchors.flatMap((anchor) => {
        const track = byId.get(anchor.id)
        return track
          ? [
              {
                track,
                alternate:
                  anchor.alternate === undefined ? null : (byId.get(anchor.alternate) ?? null),
                mass: anchor.mass
              }
            ]
          : []
      })
    }))
  }
}
