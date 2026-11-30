import type { TasteProfileKind } from '../../packages/recommendation-core/src/listening'

export type RecommendationProfileMode = 'live' | 'daily'

export interface ProfileTrack {
  id: number
  title: string
  artist: string | null
  genre: string | null
}

export interface RecommendationProfileSnapshot {
  asOf: number
  profiles: Array<{
    kind: TasteProfileKind
    mass: number
    weight: number
    matchWeight: number
    anchors: Array<{
      track: ProfileTrack
      alternate: ProfileTrack | null
      mass: number
    }>
  }>
}
