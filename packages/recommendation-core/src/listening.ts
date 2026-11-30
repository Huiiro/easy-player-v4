import { createContentMatcher, type ContentMatcher, type RecommendationTrack } from './content'

export const DAY_MS = 86_400_000
const MINUTE_MS = 60_000
const SESSION_GAP_MS = 30 * MINUTE_MS
const SHORT_PROFILE_WINDOW_MS = 30 * DAY_MS
const SHORT_PROFILE_HALF_LIFE_MS = 5 * DAY_MS
const SESSION_PROFILE_WINDOW_MS = 90 * MINUTE_MS
const SESSION_PROFILE_HALF_LIFE_MS = 30 * MINUTE_MS
const EDGE_WINDOW_MS = 15 * MINUTE_MS
const SKIP_WINDOW_MS = 7 * DAY_MS
const REPLAY_WINDOW_MS = 30 * DAY_MS
const RECENT_ENGAGEMENT_WINDOW_MS = 30 * DAY_MS
const VARIETY_HALF_LIFE_MS = 10 * MINUTE_MS
const clamp = (value: number): number => Math.min(1, Math.max(0, value))
const decay = (elapsed: number, halfLife: number): number => 2 ** (-Math.max(0, elapsed) / halfLife)

export interface ListeningEvent {
  songId: number
  startedAt: number
  endedAt: number
  playedMs: number
  durationMs: number
  endReason: string
  startOrigin: string
  skipFeedback: number
  sessionId?: string | null
  queueKind?: 'ordered' | 'shuffle' | 'recommendation' | null
}

export interface ExplicitFeedback {
  preference: -1 | 0 | 1
  reducedAt?: number
  resetAt?: number
}

export type SuppressionPhase = 'normal' | 'recovering' | 'suppressed'

export function explicitReduction(state: ExplicitFeedback | undefined, at: number): number {
  return state?.preference === -1 && state.reducedAt !== undefined
    ? decay(at - state.reducedAt, 28 * DAY_MS)
    : 0
}

export function suppressionPhase(explicit: number, implicit: number): SuppressionPhase {
  return explicit >= 0.5 || implicit >= 0.8
    ? 'suppressed'
    : explicit >= 0.25
      ? 'recovering'
      : 'normal'
}
const profileKinds = ['long', 'short', 'current'] as const
export type TasteProfileKind = (typeof profileKinds)[number]
type Profile = Array<{ id: number; alternate?: number; mass: number }>
type Event = ListeningEvent & {
  positive: number
  switchedEarly: boolean
  declinedRecommendation: boolean
  engaged: boolean
}

interface Evidence {
  long: number
  short: number
  current: number
  latest: number
  lastEngaged: number | undefined
  implicit: number
  declinedSessions: number
}

const intent: Record<string, number> = {
  search: 1.3,
  return: 1.2,
  manual: 1.1,
  recommendation: 0.85,
  automatic: 0.65
}
const activeChoice = new Set(['search', 'manual', 'return'])

function interpret(event: ListeningEvent, duration: number | null, resetAt: number): Event {
  const length = event.durationMs || (duration ?? 0) * 1000
  const ratio = length > 0 ? clamp(event.playedMs / length) : 0
  const played = event.playedMs
  const switchedEarly =
    !!event.skipFeedback &&
    event.startedAt > resetAt &&
    played >= 1000 &&
    ['next', 'previous', 'selected'].includes(event.endReason) &&
    (length > 0 ? ratio < 0.25 && played < 30_000 : played < 10_000)
  const declinedRecommendation =
    switchedEarly &&
    played < 10_000 &&
    (length <= 0 || ratio < 0.1) &&
    event.endReason === 'next' &&
    (event.startOrigin === 'recommendation' ||
      (event.startOrigin === 'automatic' && event.queueKind === 'recommendation'))
  const completed =
    played >= 1000 && (length > 0 ? ratio >= 0.8 : event.endReason === 'ended' && played >= 60_000)
  const engaged = played >= 1000 && (ratio >= 0.5 || played >= 60_000)
  const partial = (ratio >= 0.25 && played >= 10_000) || played >= 30_000
  const amount = completed ? 1 : engaged ? 0.6 : partial ? 0.2 : played >= 10_000 ? 0.1 : 0
  return {
    ...event,
    switchedEarly,
    declinedRecommendation,
    engaged,
    positive:
      amount * (intent[event.startOrigin] ?? 0.65) * (event.endReason === 'legacy' ? 0.5 : 1)
  }
}

function buildProfile(
  evidence: ReadonlyMap<number, Evidence>,
  time: TasteProfileKind,
  compare: ContentMatcher
): Profile {
  const seeds = [...evidence]
    .filter(([, worth]) => worth[time] >= 0.05)
    .sort((a, b) => b[1][time] - a[1][time] || a[0] - b[0])
    .slice(0, 40)
  const profile: Profile = []
  for (const [id, worth] of seeds) {
    let nearest: Profile[number] | undefined
    let best = 0
    for (const anchor of profile) {
      const result = compare(id, anchor.id)
      if (result.coverage >= 0.15 && result.score > best) {
        nearest = anchor
        best = result.score
      }
    }
    if (nearest && best >= 0.61) {
      nearest.alternate ??= id
      nearest.mass = Math.min(12, nearest.mass + worth[time])
    } else if (profile.length < 3) {
      profile.push({ id, mass: worth[time] })
    }
  }
  return profile
}

function makeGraph(
  sessions: readonly Event[][],
  at: number
): { related: Map<number, Map<number, number>>; transitions: Map<number, Map<number, number>> } {
  type Edges = Map<number, Map<number, { evidence: number; sessions: number }>>
  const related: Edges = new Map()
  const transitions: Edges = new Map()
  const frequency = new Map<number, number>()
  const halfLife = 30 * DAY_MS
  let totalActivity = 0
  for (const session of sessions) {
    const seen = new Map<number, number>()
    const tracked = {
      related: new Map<number, Map<number, number>>(),
      transitions: new Map<number, Map<number, number>>()
    }
    const observe = (
      edges: Map<number, Map<number, number>>,
      from: number,
      to: number,
      weight: number
    ): void => {
      const next = edges.get(from) ?? new Map<number, number>()
      next.set(to, Math.max(next.get(to) ?? 0, weight))
      edges.set(from, next)
    }
    for (const [index, event] of session.entries()) {
      if (!event.engaged || event.positive <= 0 || at - event.endedAt > 180 * DAY_MS) continue
      seen.set(
        event.songId,
        Math.max(seen.get(event.songId) ?? 0, decay(at - event.endedAt, halfLife))
      )
      for (let i = index - 1; i >= Math.max(0, index - 5); i--) {
        const previous = session[i]
        if (event.startedAt - previous.endedAt > EDGE_WINDOW_MS) break
        if (!previous.engaged || previous.positive <= 0 || previous.songId === event.songId)
          continue
        const timed = decay(at - event.endedAt, halfLife)
        const contextual = !!previous.sessionId && previous.sessionId === event.sessionId
        const ordered = event.queueKind === 'ordered' && event.startOrigin === 'automatic'
        const weight = timed * (contextual ? (ordered ? 0.35 : 1) : 0.35)
        observe(tracked.related, previous.songId, event.songId, weight)
        observe(tracked.related, event.songId, previous.songId, weight)
        if (contextual && i === index - 1) {
          const choice =
            event.startOrigin === 'search' || event.startOrigin === 'manual'
              ? 1
              : ordered
                ? 0.25
                : event.startOrigin === 'recommendation'
                  ? 0.4
                  : 0.65
          observe(tracked.transitions, previous.songId, event.songId, timed * choice)
        }
      }
    }
    for (const [id, weight] of seen) {
      frequency.set(id, (frequency.get(id) ?? 0) + weight)
      totalActivity += weight
    }
    for (const [source, target] of [
      [tracked.related, related],
      [tracked.transitions, transitions]
    ] as const) {
      for (const [anchor, outgoing] of source) {
        const all = target.get(anchor) ?? new Map()
        for (const [id, weight] of outgoing) {
          const past = all.get(id) ?? { evidence: 0, sessions: 0 }
          all.set(id, { evidence: past.evidence + weight, sessions: past.sessions + 1 })
        }
        target.set(anchor, all)
      }
    }
  }
  const publish = (raw: Edges): Map<number, Map<number, number>> =>
    new Map(
      [...raw].map(([from, edges]) => {
        const top: Array<[number, number]> = []
        for (const [to, { evidence, sessions }] of edges) {
          if (sessions < 2) continue
          const baseline = (frequency.get(to) ?? 0) / Math.max(1, totalActivity)
          const conditional = (evidence + baseline * 2) / ((frequency.get(from) ?? 0) + 2)
          const score = (1 - Math.exp(-evidence / 2)) * clamp((conditional - baseline) / 0.35)
          if (score > 0) top.push([to, score])
        }
        return [from, new Map(top.sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 30))]
      })
    )
  return { related: publish(related), transitions: publish(transitions) }
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createListeningModel(
  tracks: readonly RecommendationTrack[],
  history: readonly ListeningEvent[],
  feedback: ReadonlyMap<number, ExplicitFeedback>,
  at: number
) {
  const compare = createContentMatcher(tracks)
  const byId = new Map(tracks.map((track) => [track.id, track]))
  const evidence = new Map<number, Evidence>()
  const entry = (id: number): Evidence => {
    const previous = evidence.get(id)
    if (previous) return previous
    const empty: Evidence = {
      long: 0,
      short: 0,
      current: 0,
      latest: 0,
      lastEngaged: undefined,
      implicit: 0,
      declinedSessions: 0
    }
    evidence.set(id, empty)
    return empty
  }
  for (const track of tracks) {
    const liked = feedback.get(track.id)?.preference === 1 ? 2.6 : 0
    const playlists = Math.min(1.2, 0.7 * (track.playlistEvidence ?? 0))
    const tags = track.tags.length ? Math.min(0.35, 0.15 * new Set(track.tags).size) : 0
    if (liked + playlists + tags > 0) entry(track.id).long = liked + playlists + tags
  }
  const ordered: Event[] = []
  for (const event of history) {
    const track = byId.get(event.songId)
    if (!track || event.startedAt >= at || event.endedAt >= at || event.playedMs <= 0) continue
    ordered.push(interpret(event, track.duration, feedback.get(event.songId)?.resetAt ?? -Infinity))
  }
  ordered.sort((a, b) => a.startedAt - b.startedAt || a.endedAt - b.endedAt)
  const sessions: Event[][] = []
  const daily = new Map<number, Map<string, Event[]>>()
  let last: Event | undefined
  for (const event of ordered) {
    if (
      !last ||
      event.startedAt - last.endedAt >= SESSION_GAP_MS ||
      (event.sessionId && last.sessionId && event.sessionId !== last.sessionId)
    )
      sessions.push([])
    sessions[sessions.length - 1].push(event)
    last = event
    const worth = entry(event.songId)
    if (event.engaged && event.positive > 0) {
      if (
        event.endReason !== 'legacy' &&
        activeChoice.has(event.startOrigin) &&
        worth.lastEngaged !== undefined &&
        event.startedAt >= worth.lastEngaged &&
        event.startedAt - worth.lastEngaged <= REPLAY_WINDOW_MS
      )
        event.positive += 0.4
      worth.lastEngaged = Math.max(worth.lastEngaged ?? -Infinity, event.endedAt)
    }
    if (event.positive <= 0) continue
    if (!event.switchedEarly) worth.latest = Math.max(worth.latest, event.endedAt)
    const day = new Date(event.endedAt).toDateString()
    const days = daily.get(event.songId) ?? new Map<string, Event[]>()
    const hits = days.get(day) ?? []
    hits.push(event)
    days.set(day, hits.sort((a, b) => b.positive - a.positive || b.endedAt - a.endedAt).slice(0, 2))
    daily.set(event.songId, days)
  }
  for (const [id, days] of daily) {
    const worth = entry(id)
    for (const hits of days.values())
      hits.forEach((event, index) => {
        const age = at - event.endedAt
        const amount = event.positive * (index ? 0.25 : 1)
        if (age <= 540 * DAY_MS) worth.long += amount * decay(age, 90 * DAY_MS)
        if (age <= SHORT_PROFILE_WINDOW_MS)
          worth.short += amount * decay(age, SHORT_PROFILE_HALF_LIFE_MS)
      })
  }
  const latestSwitch = new Map<number, number>()
  for (const session of sessions) {
    const skips = new Map<number, number>()
    const live =
      session === sessions[sessions.length - 1] && !!last && at - last.endedAt < SESSION_GAP_MS
    for (const event of session) {
      const age = at - event.endedAt
      if (live && age <= SESSION_PROFILE_WINDOW_MS && event.positive > 0) {
        const worth = entry(event.songId)
        worth.current = Math.min(
          2.6,
          worth.current + event.positive * decay(age, SESSION_PROFILE_HALF_LIFE_MS)
        )
      }
      if (live && event.switchedEarly) latestSwitch.set(event.songId, event.endedAt)
      else if (live && event.positive > 0) latestSwitch.delete(event.songId)
      if (age > SKIP_WINDOW_MS) continue
      if (event.declinedRecommendation)
        skips.set(event.songId, Math.max(skips.get(event.songId) ?? 0, event.endedAt))
    }
    for (const [id, when] of skips) {
      const worth = entry(id)
      worth.declinedSessions++
      worth.implicit += 0.35 * decay(at - when, SKIP_WINDOW_MS)
    }
  }
  const profiles = {
    long: buildProfile(evidence, 'long', compare),
    short: buildProfile(evidence, 'short', compare),
    current: buildProfile(evidence, 'current', compare)
  }
  const profileMass = (profile: Profile): number =>
    profile.reduce((sum, anchor) => sum + anchor.mass, 0)
  const mass = {
    long: profileMass(profiles.long),
    short: profileMass(profiles.short),
    current: profileMass(profiles.current)
  }
  const longConfidence = mass.long / (mass.long + 3)
  const shortWeight = 0.3 * Math.min(1, mass.short / 5)
  const liveWeight = 0.25 * Math.min(1, mass.current / 3)
  const liveWeights = {
    long: 1 - shortWeight - liveWeight,
    short: shortWeight,
    current: liveWeight
  }
  const dailyWeights = { long: 1 - shortWeight, short: shortWeight, current: 0 }
  const describeProfiles = (live: boolean) =>
    profileKinds.map((kind) => {
      const weight = (live ? liveWeights : dailyWeights)[kind]
      const included = live || kind !== 'current'
      return {
        kind,
        mass: included ? mass[kind] : 0,
        weight,
        matchWeight: kind === 'long' ? weight * longConfidence : weight,
        anchors: included ? profiles[kind].map((anchor) => ({ ...anchor })) : []
      }
    })
  const strongestAnchor = Object.fromEntries(
    Object.entries(profiles).map(([name, profile]) => [
      name,
      Math.max(1, ...profile.map((anchor) => anchor.mass))
    ])
  ) as Record<keyof typeof profiles, number>
  const { related, transitions } = makeGraph(sessions, at)
  const feedbackAt = (id: number) => {
    const explicit = explicitReduction(feedback.get(id), at)
    const worth = evidence.get(id)
    const hasPositiveEvidence =
      feedback.get(id)?.preference === 1 ||
      (byId.get(id)?.playlistEvidence ?? 0) >= 1 ||
      (worth?.long ?? 0) >= 1.3 ||
      (worth?.lastEngaged !== undefined && at - worth.lastEngaged <= RECENT_ENGAGEMENT_WINDOW_MS)
    const implicit =
      !hasPositiveEvidence && worth && worth.declinedSessions >= 3 ? worth.implicit : 0
    return { explicit, implicit, phase: suppressionPhase(explicit, implicit) }
  }
  const score = (id: number, live = false) => {
    const matches = new Map<number, ReturnType<ContentMatcher>>()
    let relatedScore = 0
    let audioScore = 0
    const likeness = (name: keyof typeof profiles): number => {
      let best = 0
      for (const anchor of profiles[name]) {
        const target = anchor.id === id ? anchor.alternate : anchor.id
        if (target === undefined) continue
        const match = matches.get(target) ?? compare(id, target)
        matches.set(target, match)
        relatedScore = Math.max(relatedScore, related.get(target)?.get(id) ?? 0)
        if (match.coverage < 0.15) continue
        audioScore = Math.max(audioScore, match.audio ?? 0)
        best = Math.max(
          best,
          Math.max(0, (match.score - 0.5) * 2) * Math.sqrt(anchor.mass / strongestAnchor[name])
        )
      }
      return best
    }
    const long = likeness('long') * longConfidence
    const recent = likeness('short')
    const current = live ? likeness('current') : 0
    const weights = live ? liveWeights : dailyWeights
    const personalization = weights.long * long + weights.short * recent + weights.current * current
    const worth = evidence.get(id)
    const { explicit, implicit, phase } = feedbackAt(id)
    const familiarity = 1 - Math.exp(-(worth?.long ?? 0) / 3)
    const fatigue = worth?.latest ? decay(at - worth.latest, 12 * 60 * MINUTE_MS) : 0
    const switchedAt = latestSwitch.get(id)
    const variety =
      live && switchedAt !== undefined ? decay(at - switchedAt, VARIETY_HALF_LIFE_MS) : 0
    const rank =
      0.65 * personalization +
      0.15 * relatedScore +
      0.2 * familiarity -
      0.35 * explicit -
      0.25 * clamp(implicit) -
      0.15 * fatigue -
      0.12 * variety
    return {
      rank,
      phase,
      personalization,
      related: relatedScore,
      audio: audioScore,
      explicit,
      implicit,
      familiarity
    }
  }
  return { score, compare, related, transitions, feedbackAt, describeProfiles }
}
