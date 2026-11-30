import type { SuppressionPhase } from './listening'

export interface ShuffleSong {
  id: number
  artist: string | null
  album: string | null
  songStatus: number
}

export interface ShuffleScore {
  weight: number
  plays: number
  preference: number
  phase?: SuppressionPhase
  transitions?: ReadonlyMap<number, number>
}

/** The caller commits progress after playback succeeds. */
export function selectSmartNext(
  queue: ShuffleSong[],
  currentIndex: number,
  playedIds: ReadonlySet<number>,
  scores: ReadonlyMap<number, ShuffleScore>,
  random: () => number = Math.random
): number {
  if (currentIndex < -1 || currentIndex >= queue.length) return -1
  const current = queue[currentIndex]
  const playable = queue
    .map((song, index) => ({ song, index }))
    .filter(({ song }) => song.id !== current?.id && song.songStatus !== 0)
  const remaining = playable.filter(({ song }) => !playedIds.has(song.id))
  const candidates = remaining.length ? remaining : playable
  if (!candidates.length) return -1
  const phase = ({ song }: { song: ShuffleSong }): SuppressionPhase => {
    const score = scores.get(song.id)
    return score?.phase ?? (score?.preference === -1 ? 'suppressed' : 'normal')
  }
  const normal = candidates.filter((item) => phase(item) === 'normal')
  const recovering = candidates.filter((item) => phase(item) === 'recovering')
  const roll = random()
  const preferred =
    roll < 0.05 && recovering.length
      ? recovering
      : normal.length
        ? normal
        : recovering.length
          ? recovering
          : candidates
  const familiar = preferred.filter(({ song }) => {
    const candidate = scores.get(song.id)
    return candidate && (candidate.plays > 2 || candidate.preference === 1)
  })
  const discovery = preferred.filter(({ song }) => {
    const candidate = scores.get(song.id)
    return (candidate?.plays ?? 0) <= 2 && candidate?.preference !== 1
  })
  const pool =
    roll < 0.7 && familiar.length
      ? familiar
      : roll < 0.9 && discovery.length
        ? discovery
        : preferred
  const outgoing = current && scores.get(current.id)?.transitions
  const weighted = pool.map(({ song, index }) => {
    const score = scores.get(song.id)
    const sameArtist =
      current?.artist && song.artist?.trim().toLowerCase() === current.artist.trim().toLowerCase()
    const sameAlbum =
      sameArtist &&
      current.album &&
      song.album?.trim().toLowerCase() === current.album.trim().toLowerCase()
    const diversity = sameAlbum ? 0.4 : sameArtist ? 0.65 : 1
    const weight = score && Number.isFinite(score.weight) ? score.weight : 1
    const next = outgoing?.get(song.id) ?? 0
    return { index, weight: Math.max(0.02, weight * Math.exp(0.6 * next) * diversity) }
  })
  let target = random() * weighted.reduce((sum, item) => sum + item.weight, 0)
  for (const item of weighted) {
    target -= item.weight
    if (target <= 0) return item.index
  }
  return weighted[weighted.length - 1].index
}
