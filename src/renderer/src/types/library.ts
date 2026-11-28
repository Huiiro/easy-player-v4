export interface SongTag {
  id: number
  name: string
  color: string | null
}

export interface LibrarySong {
  /** Present only when queried as a playlist member. */
  playlistAddedAt?: string
  playlistEntryId?: number
  playlistPosition?: number
  sortReadings?: {
    title: string | null
    artist: string | null
    album: string | null
    fileName: string | null
  }
  searchScore?: number
  id: number
  title: string
  artist: string | null
  album: string | null
  duration: number | null
  year?: number | null
  genre?: string | null
  format?: string | null
  sampleRate?: number | null
  bitrate?: number | null
  playTimes?: number
  cover: string | null
  coverAnalysisPath?: string | null
  coverPrimary?: string | null
  coverSecondary?: string | null
  coverLyricsDark?: number | null
  coverAnalysisVersion?: number | null
  audio: string
  trackNo?: number | null
  diskNo?: number | null
  isNewest: boolean
  fileName: string | null
  createdAt: string
  songStatus: number
  sourceId: number | null
  offsetMs?: number | null
  disableNetworkLyrics?: boolean
  instrumental?: boolean
  preference?: -1 | 0 | 1
  playTime?: string
  tags?: SongTag[]
}

export interface PagedLibrarySongs {
  data: LibrarySong[]
  total: number
}

export interface SongDetails extends LibrarySong {
  lrc: string | null
  translation: string | null
  year: number | null
  genre: string | null
  bitrate: number | null
  sampleRate: number | null
  bitDepth: number | null
  channels: number | null
  format: string | null
  fileName: string | null
  fileSize: number | null
  playTimes: number
  trackNo: number | null
  diskNo: number | null
  remoteId: string | null
  createdAt: string
}
