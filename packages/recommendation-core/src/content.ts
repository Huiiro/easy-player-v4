import { compareDspAudio } from './audioMatching'
import type { DspAudioFeatures } from './audioTypes'
import { hasDspTempoConflict } from './tempoMatching'

export interface RecommendationTrack {
  id: number
  artist: string | null
  album: string | null
  genre: string | null
  year: number | null
  duration: number | null
  tags: readonly number[]
  playlistEvidence?: number
  audio?: DspAudioFeatures
}

export function normalizeMetadata(value: string | null): string {
  return value?.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') ?? ''
}

export function createContentMatcher(tracks: readonly RecommendationTrack[]) {
  const frequency = new Map<number, number>()
  const tagNorms = new Map<number, number>()
  const metadata = new Map(
    tracks.map((track) => {
      const tags = new Set(track.tags)
      for (const tag of tags) frequency.set(tag, (frequency.get(tag) ?? 0) + 1)
      const artist = normalizeMetadata(track.artist)
      const album = normalizeMetadata(track.album)
      return [
        track.id,
        {
          artist,
          album: artist && album ? `${artist}\u0000${album}` : '',
          genre: normalizeMetadata(track.genre),
          tags,
          year: track.year,
          duration: track.duration,
          audio: track.audio
        }
      ] as const
    })
  )
  const idfSquares = new Map(
    [...frequency].map(([tag, count]) => [
      tag,
      Math.min(4, 1 + Math.log((tracks.length + 1) / (count + 1))) ** 2
    ])
  )
  for (const [id, values] of metadata) {
    let squares = 0
    for (const tag of values.tags) squares += idfSquares.get(tag) ?? 0
    tagNorms.set(id, Math.sqrt(squares))
  }
  return (
    a: number,
    b: number
  ): { score: number; coverage: number; audio?: number; tempoConflict?: boolean } => {
    const left = metadata.get(a)
    const right = metadata.get(b)
    if (!left || !right) return { score: 0.5, coverage: 0 }
    let score = 0.5
    let coverage = 0
    const apply = (weight: number, match: number): void => {
      score += weight * (match - 0.5)
      coverage += weight
    }
    const leftNorm = tagNorms.get(a) ?? 0
    const rightNorm = tagNorms.get(b) ?? 0
    if (leftNorm && rightNorm) {
      let dot = 0
      for (const tag of left.tags) if (right.tags.has(tag)) dot += idfSquares.get(tag) ?? 0
      apply(0.2, dot / (leftNorm * rightNorm))
    }
    if (left.genre && right.genre) apply(0.09, Number(left.genre === right.genre))
    if (left.artist && right.artist) apply(0.045, Number(left.artist === right.artist))
    if (left.album && right.album) apply(0.025, Number(left.album === right.album))
    if (left.year && right.year) apply(0.025, Math.exp(-Math.abs(left.year - right.year) / 15))
    if (left.duration && left.duration > 0 && right.duration && right.duration > 0) {
      apply(0.015, Math.exp(-Math.abs(Math.log2(left.duration / right.duration))))
    }
    if (!left.audio || !right.audio) return { score, coverage }
    const audio = compareDspAudio(left.audio, right.audio)
    apply(0.6, audio)
    return {
      score,
      coverage,
      audio,
      tempoConflict: hasDspTempoConflict(left.audio.tempo, right.audio.tempo)
    }
  }
}

export type ContentMatcher = ReturnType<typeof createContentMatcher>
