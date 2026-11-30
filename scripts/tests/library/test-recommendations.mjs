import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import Database from 'better-sqlite3'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function loadTypeScript(file, imports = {}) {
  const source = fs.readFileSync(file, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const moduleRef = { exports: {} }
  vm.runInNewContext(compiled, {
    module: moduleRef,
    exports: moduleRef.exports,
    require: (name) => {
      if (name in imports) return imports[name]
      if (name.startsWith('.'))
        return loadTypeScript(path.resolve(path.dirname(file), name + '.ts'), imports)
      throw new Error(`Unexpected import: ${name}`)
    },
    Date,
    Math,
    Map,
    Set
  })
  return moduleRef.exports
}

const db = new Database(':memory:')
db.pragma('foreign_keys = ON')
const schema = loadTypeScript(path.join(__dirname, '../../../src/main/database/schema.ts'))
const { schemaV1, DATABASE_SCHEMA_VERSION } = schema
const databaseApi = loadTypeScript(path.join(__dirname, '../../../src/main/database/index.ts'), {
  '../i18n': { t: (key) => key },
  '../service/operationLogger': { logOperation: (_label, _context, operation) => operation() },
  'better-sqlite3': { default: Database },
  'node:path': path,
  './schema': schema,
  './newestSongs': loadTypeScript(
    path.join(__dirname, '../../../src/main/database/newestSongs.ts')
  ),
  '../utils/pathUtils': { getDatabasePath: () => 'player.db' },
  '../search/schema': loadTypeScript(path.join(__dirname, '../../../src/main/search/schema.ts')),
  '../search/searchTokens': {
    normalizeSearchText: (value) => String(value ?? '').toLowerCase(),
    japaneseSortReading: (value) => value
  }
})
const databaseDirectory = fs.mkdtempSync(path.join(tmpdir(), 'easy-player-schema-'))
const databasePath = path.join(databaseDirectory, 'player.db')
try {
  const initialized = databaseApi.initDatabase(databasePath)
  assert.deepEqual(
    initialized.prepare('SELECT version FROM schema_migration ORDER BY version').all(),
    Array.from({ length: DATABASE_SCHEMA_VERSION }, (_, index) => ({ version: index + 1 }))
  )
  assert.ok(
    initialized.prepare("SELECT 1 FROM sqlite_master WHERE name = 'song_sort_reading'").get()
  )
  initialized.prepare("INSERT INTO app_setting (key, value_json) VALUES ('test', 'true')").run()
  initialized.exec(`
    INSERT INTO folder (id,name,full_path,is_root_path,import_time) VALUES (1,'Test','/test',1,'2020-01-01');
    INSERT INTO song (id,title,audio,folder_id,duration,play_times,preference,offset_ms,disable_network_lyrics,instrumental)
      VALUES (1,'Keep settings','/test/1',1,180,8,1,1200,1,1);
  `)
  assert.equal(
    initialized.prepare("SELECT 1 FROM sqlite_master WHERE name='song_lyric_setting'").get(),
    undefined
  )
  databaseApi.closeDatabase()
  const reopened = databaseApi.initDatabase(databasePath)
  assert.deepEqual(
    reopened.prepare('SELECT version FROM schema_migration ORDER BY version').all(),
    Array.from({ length: DATABASE_SCHEMA_VERSION }, (_, index) => ({ version: index + 1 }))
  )
  assert.equal(
    reopened.prepare("SELECT value_json FROM app_setting WHERE key='test'").get().value_json,
    'true'
  )
  assert.deepEqual(
    reopened
      .prepare(
        'SELECT offset_ms,disable_network_lyrics,instrumental,preference,play_times FROM song WHERE id=1'
      )
      .get(),
    { offset_ms: 1200, disable_network_lyrics: 1, instrumental: 1, preference: 1, play_times: 8 }
  )
  databaseApi.closeDatabase()
  for (const previousVersion of [2, 3, 4, 5]) {
    const oldPath = path.join(databaseDirectory, `v${previousVersion}.db`)
    const previous = new Database(oldPath)
    previous.exec(schemaV1)
    previous.exec(`
      CREATE TABLE schema_migration(version INTEGER PRIMARY KEY);
      INSERT INTO schema_migration VALUES (1), (2);
      INSERT INTO folder (id,name,full_path,is_root_path,import_time) VALUES (1,'Test','/test',1,'2020-01-01');
      INSERT INTO song (id,title,audio,folder_id,preference) VALUES (1,'Keep track','/test/1',1,1);
      INSERT INTO song_list (id,name) VALUES (1,'Keep playlist');
      INSERT INTO song_list_item (song_list_id,song_id,position) VALUES (1,1,7);
      INSERT INTO play_history (id,song_id,started_at,played_ms) VALUES (1,1,1000,5000);
    `)
    if (previousVersion >= 3) {
      const stamp = previous.prepare('INSERT INTO schema_migration VALUES (?)')
      for (let version = 3; version <= previousVersion; version++) stamp.run(version)
      previous.exec(schema.schemaV3)
      previous.exec("INSERT INTO song_audio_features VALUES (1,'cached-file',5,'{}',0)")
      if (previousVersion >= 4)
        previous.exec('INSERT INTO song_recommendation_tempo VALUES (1,120.5)')
      if (previousVersion === 5) {
        previous.exec(`
          UPDATE recommendation_feedback SET occurred_at = 2000;
          INSERT INTO recommendation_play_context VALUES (1,'dev-session','recommendation');
          INSERT INTO recommendation_audio_revision VALUES (1,3000);
        `)
      } else {
        previous.exec(`
          DROP TABLE recommendation_audio_revision;
          DROP TABLE recommendation_play_context;
          DROP TABLE recommendation_feedback;
          DROP INDEX idx_play_history_started;
        `)
      }
      if (previousVersion === 3)
        previous.exec(`
          DROP TRIGGER invalidate_song_recommendation_tempo;
          DROP TABLE song_recommendation_tempo;
        `)
    }
    previous.close()

    const upgraded = databaseApi.initDatabase(oldPath)
    assert.deepEqual(
      upgraded.prepare('SELECT version FROM schema_migration ORDER BY version').pluck().all(),
      [1, 2, DATABASE_SCHEMA_VERSION]
    )
    assert.equal(upgraded.prepare('SELECT position FROM song_list_item').pluck().get(), 7)
    assert.equal(upgraded.prepare('SELECT played_ms FROM play_history').pluck().get(), 5000)
    assert.equal(
      upgraded.prepare('SELECT file_version FROM song_audio_features').pluck().get(),
      previousVersion >= 3 ? 'cached-file' : undefined
    )
    assert.equal(
      upgraded.prepare('SELECT bpm FROM song_recommendation_tempo').pluck().get(),
      previousVersion >= 4 ? 120.5 : undefined
    )
    assert.deepEqual(
      upgraded.prepare('SELECT preference FROM recommendation_feedback').pluck().all(),
      [1]
    )
    if (previousVersion === 5) {
      assert.equal(
        upgraded.prepare('SELECT occurred_at FROM recommendation_feedback').pluck().get(),
        2000
      )
      assert.equal(
        upgraded.prepare('SELECT session_id FROM recommendation_play_context').pluck().get(),
        'dev-session'
      )
      assert.equal(
        upgraded.prepare('SELECT analyzed_at FROM recommendation_audio_revision').pluck().get(),
        3000
      )
    }
    assert.deepEqual(upgraded.pragma('foreign_key_check'), [])
    databaseApi.closeDatabase()
  }
} finally {
  databaseApi.closeDatabase()
  for (const file of fs.readdirSync(databaseDirectory))
    fs.rmSync(path.join(databaseDirectory, file), { force: true })
  fs.rmdirSync(databaseDirectory)
}
db.exec(schemaV1)
db.exec(schemaV1)
db.exec(schema.schemaV3)
assert.equal(
  db.pragma('table_info(play_history)').find((column) => column.name === 'started_at').type,
  'INTEGER'
)
assert.equal(
  db.pragma('table_info(play_history)').some((column) => column.name === 'played_seconds'),
  false
)
assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'recommendation_daily'").get())
db.prepare(
  "INSERT INTO folder (id, name, full_path, is_root_path, import_time) VALUES (1, 'Test', '/test', 1, '2020-01-01')"
).run()
const songs = db.prepare(
  `INSERT INTO song (id, title, audio, folder_id, artist, album, genre, year, play_times, duration, song_status, created_at)
   VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 1, '2020-01-01 00:00:00')`
)
songs.run(1, 'Test 1', '/test/1', 'Artist A', 'Album X', 'Rock', 2002, 4, 180)
songs.run(2, 'Test 2', '/test/2', null, null, null, null, 4, 180)
songs.run(3, 'Test 3', '/test/3', null, null, null, null, 0, 180)
songs.run(4, 'Test 4', '/test/4', null, null, null, null, 1, 180)
songs.run(5, 'Test 5', '/test/5', 'Artist A', 'Album Y', 'Rock', 1995, 20, 240)
songs.run(6, 'Test 6', '/test/6', 'Artist A', 'Album X', 'Rock', 2003, 0, 180)
songs.run(7, 'Test 7', '/test/7', null, null, null, null, 2, 180)
songs.run(8, 'Test 8', '/test/8', null, null, null, null, 1, 180)
songs.run(9, 'Test 9', '/test/9', null, null, null, null, 1, 180)
songs.run(10, 'Test 10', '/test/10', null, null, null, null, 1, 180)
songs.run(11, 'Test 11', '/test/11', null, null, null, null, 1, 180)
const startWriteDb = new Database(':memory:')
startWriteDb.exec(`
  CREATE TABLE song (id INTEGER PRIMARY KEY, play_times INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE history (song_id INTEGER PRIMARY KEY, play_time TEXT NOT NULL);
  CREATE TABLE play_history (
    id INTEGER PRIMARY KEY, song_id INTEGER NOT NULL, started_at INTEGER NOT NULL,
    played_ms INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER, end_reason TEXT,
    start_origin TEXT NOT NULL DEFAULT 'automatic', ended_at INTEGER
  );
  INSERT INTO song (id) VALUES (1);
`)
const { savePlayHistory } = loadTypeScript(
  path.join(__dirname, '../../../src/main/database/repository/playHistory.ts'),
  {
    '../index': { getDatabase: () => startWriteDb },
    '../../search/searchQuery': {},
    './songHelpers': {}
  }
)
const { recordPlayEvent: finishStart } = loadTypeScript(
  path.join(__dirname, '../../../src/main/database/recommendations.ts'),
  { './index': { getDatabase: () => startWriteDb } }
)
const firstStartAt = new Date(2026, 0, 1, 12).getTime()
savePlayHistory(1, firstStartAt, 'search')
assert.equal(startWriteDb.prepare('SELECT play_times FROM song WHERE id = 1').get().play_times, 1)
assert.equal(
  startWriteDb.prepare('SELECT played_ms FROM play_history WHERE started_at = ?').get(firstStartAt)
    .played_ms,
  0,
  'a play start is recorded before the session ends'
)
finishStart({
  songId: 1,
  startedAt: firstStartAt,
  playedMs: 60_000,
  durationMs: 180_000,
  endReason: 'ended',
  startOrigin: 'search'
})
const secondStartAt = firstStartAt + 3600_000
finishStart({
  songId: 1,
  startedAt: secondStartAt,
  playedMs: 30_000,
  durationMs: 180_000,
  endReason: 'closed',
  startOrigin: 'automatic'
})
savePlayHistory(1, secondStartAt, 'automatic')
assert.equal(startWriteDb.prepare('SELECT play_times FROM song WHERE id = 1').get().play_times, 2)
assert.equal(
  startWriteDb.prepare('SELECT COUNT(*) AS count FROM play_history').get().count,
  2,
  'a close event arriving first and its late start share one history row'
)
startWriteDb.close()
const insertHistory = db.prepare(
  'INSERT INTO play_history (song_id, started_at, played_ms, duration_ms, end_reason) VALUES (?, ?, ?, ?, ?)'
)
const now = Date.now()
db.prepare('UPDATE song SET created_at = ? WHERE id = 3').run(new Date(now).toISOString())
const { refreshNewestSongs } = loadTypeScript(
  path.join(__dirname, '../../../src/main/database/newestSongs.ts')
)
refreshNewestSongs(db)
assert.equal(db.prepare('SELECT is_newest FROM song WHERE id = 3').get().is_newest, 1)
assert.equal(db.prepare('SELECT is_newest FROM song WHERE id = 1').get().is_newest, 0)
insertHistory.run(1, now - 86400_000, 170_000, 180_000, 'ended')
insertHistory.run(1, now - 172800_000, 175_000, 180_000, 'ended')
insertHistory.run(2, now - 4 * 3600_000, 4000, 180_000, 'next')
insertHistory.run(2, now - 2 * 3600_000, 3000, 180_000, 'next')
insertHistory.run(2, now - 3600_000, 3000, 180_000, 'next')
db.exec("UPDATE play_history SET start_origin='recommendation' WHERE song_id=2")
insertHistory.run(4, now - 86400_000, 3000, 180_000, 'ended')
insertHistory.run(7, now - 4 * 3600_000, 3000, 180_000, 'selected')
insertHistory.run(7, now - 2 * 3600_000, 3000, 180_000, 'previous')
insertHistory.run(5, now - 86400_000, 3000, 240_000, 'next')
insertHistory.run(5, now - 172800_000, 3000, 240_000, 'next')
insertHistory.run(11, now - 100 * 86400_000, 170_000, 180_000, 'ended')
const insertHistoryWithOrigin = db.prepare(
  'INSERT INTO play_history (song_id, started_at, played_ms, duration_ms, end_reason, start_origin) VALUES (?, ?, ?, ?, ?, ?)'
)
insertHistoryWithOrigin.run(8, now - 86400_000, 100_000, 180_000, 'selected', 'search')
insertHistoryWithOrigin.run(9, now - 86400_000, 100_000, 180_000, 'selected', 'automatic')
insertHistoryWithOrigin.run(10, now - 86400_000, 100_000, 180_000, 'selected', 'return')

const {
  getRecommendationScores,
  getDailyRecommendationGroups,
  getRecentDiscoveryGroups,
  recordPlayEvent,
  setSongPreference,
  setSongsPreference,
  resetSongRecommendation,
  clearLessRecommended,
  diversifyByArtist,
  selectRecommendationGroups
} = loadTypeScript(path.join(__dirname, '../../../src/main/database/recommendations.ts'), {
  './index': { getDatabase: () => db }
})
const { selectSmartNext } = loadTypeScript(
  path.join(__dirname, '../../../src/renderer/src/stores/player/smartShuffle.ts')
)
const { createListeningModel, DAY_MS } = loadTypeScript(
  path.join(__dirname, '../../../packages/recommendation-core/src/listening.ts')
)
const { getRecommendationProfile } = loadTypeScript(
  path.join(__dirname, '../../../src/main/recommendation/profileLab.ts')
)
{
  const clock = new Date(now + DAY_MS)
  clock.setHours(12, 0, 0, 0)
  const at = clock.getTime()
  const event = insertHistoryWithOrigin.run(8, at - 300_000, 170_000, 180_000, 'ended', 'search')
  const live = getRecommendationProfile(db, 'live', at)
  const daily = getRecommendationProfile(db, 'daily', at)
  clock.setHours(0, 0, 0, 0)
  assert.equal(live.asOf, at)
  assert.equal(daily.asOf, clock.getTime())
  assert.equal(live.profiles[2].kind, 'current')
  assert.equal(live.profiles[2].anchors[0].track.title, 'Test 8')
  assert.ok(live.profiles[2].weight > 0)
  assert.equal(daily.profiles[2].anchors.length, 0)
  assert.equal(daily.profiles[2].weight, 0)
  assert.ok(live.profiles[1].mass > daily.profiles[1].mass)
  db.prepare('DELETE FROM play_history WHERE id = ?').run(event.lastInsertRowid)
}
{
  const day = DAY_MS
  const date = new Date(2026, 10, 14, 12).getTime()
  const tracks = ['piano', 'jazz', 'piano', 'jazz', 'electronic', 'electronic'].map(
    (genre, index) => ({
      id: index + 1,
      artist: null,
      album: null,
      genre,
      year: null,
      duration: 180,
      tags: [genre === 'piano' ? 10 : genre === 'jazz' ? 20 : 30]
    })
  )
  const event = (songId, endedAt, sessionId, details = {}) => ({
    songId,
    startedAt: endedAt - 170000,
    endedAt,
    playedMs: 170000,
    durationMs: 180000,
    endReason: 'ended',
    startOrigin: 'manual',
    skipFeedback: 1,
    sessionId,
    queueKind: 'shuffle',
    ...details
  })
  const longHistory = [
    event(1, date - 30 * day, 'piano1'),
    event(1, date - 33 * day, 'piano2'),
    event(2, date - 40 * day, 'jazz1'),
    event(2, date - 44 * day, 'jazz2')
  ]
  const long = createListeningModel(tracks, longHistory, new Map(), date)
  assert.ok(long.score(3).personalization > 0 && long.score(4).personalization > 0)
  const fresh = createListeningModel(
    tracks,
    [
      ...longHistory,
      event(5, date - day, 'electronic1'),
      event(5, date - 2 * day, 'electronic2'),
      event(5, date - 900000, 'electronic3')
    ],
    new Map(),
    date
  )
  assert.ok(fresh.score(6).personalization > long.score(6).personalization)
  assert.ok(fresh.score(6, true).personalization > fresh.score(6).personalization)
  const [longProfile, shortProfile, currentProfile] = fresh.describeProfiles(true)
  assert.ok(Math.abs(longProfile.weight + shortProfile.weight + currentProfile.weight - 1) < 1e-10)
  assert.equal(shortProfile.weight, 0.3 * Math.min(1, shortProfile.mass / 5))
  assert.equal(
    longProfile.matchWeight,
    longProfile.weight * (longProfile.mass / (longProfile.mass + 3))
  )
  assert.equal(currentProfile.anchors[0].id, 5)
  const [emptyLong, emptyShort, emptyCurrent] = createListeningModel(
    [],
    [],
    new Map(),
    date
  ).describeProfiles(true)
  assert.equal(emptyLong.weight, 1)
  assert.equal(emptyLong.matchWeight + emptyShort.matchWeight + emptyCurrent.matchWeight, 0)

  const shortMass = (history) =>
    createListeningModel(tracks, history, new Map(), date).describeProfiles(false)[1].mass
  const recent = event(1, date - day, 'recent', { startOrigin: 'automatic' })
  const baselineShort = shortMass([recent])
  assert.ok(
    Math.abs(shortMass([recent, event(1, date - 30 * day, 'old')]) - baselineShort - 1.1 / 64) <
      1e-12
  )
  assert.equal(shortMass([recent, event(1, date - 30 * day - 1, 'old')]), baselineShort)

  const minute = 60_000
  const ongoing = [65, 40, 15].map((age) => event(2, date - age * minute, 'ongoing'))
  const sessionMass = (history) =>
    createListeningModel(tracks, history, new Map(), date).describeProfiles(true)[2].mass
  const baselineSession = sessionMass(ongoing)
  assert.ok(
    Math.abs(
      sessionMass([event(1, date - 90 * minute, 'ongoing'), ...ongoing]) - baselineSession - 1.1 / 8
    ) < 1e-12
  )
  assert.equal(
    sessionMass([event(1, date - 90 * minute - 1, 'ongoing'), ...ongoing]),
    baselineSession
  )
  assert.equal(sessionMass([event(1, date - 90 * minute, 'earlier'), ...ongoing]), baselineSession)

  const ticks = [
    event(1, date - 6000000, 'sequence1'),
    event(2, date - 5700000, 'sequence1'),
    event(1, date - 2700000, 'sequence2'),
    event(2, date - 2400000, 'sequence2')
  ]
  const graph = createListeningModel(tracks, ticks, new Map(), date)
  assert.ok(graph.related.get(1).get(2) > 0)
  assert.ok(graph.related.get(2).get(1) > 0)
  assert.ok(graph.transitions.get(1).get(2) > 0)
  assert.equal(graph.transitions.get(2)?.get(1), undefined)
  const oneSession = createListeningModel(tracks, ticks.slice(0, 2), new Map(), date)
  assert.equal(oneSession.related.get(1)?.get(2), undefined)

  const feedback = new Map([
    [1, { preference: -1, reducedAt: date - 28 * day }],
    [2, { preference: -1, reducedAt: date - 29 * day }],
    [3, { preference: -1, reducedAt: date - 56 * day - 1 }]
  ])
  const suppressed = createListeningModel(tracks, [], feedback, date)
  assert.equal(suppressed.score(1).phase, 'suppressed')
  assert.equal(suppressed.score(2).phase, 'recovering')
  assert.equal(suppressed.score(3).phase, 'normal')
  const skip = (end, sessionId, details = {}) =>
    event(4, end, sessionId, {
      playedMs: 4000,
      startedAt: end - 4000,
      endReason: 'next',
      startOrigin: 'recommendation',
      ...details
    })
  const a = skip(date - 4800000, 'same')
  const b = skip(date - 4200000, 'same')
  const c = skip(date - 30000, 'next')
  const d = skip(date - 15000, 'third')
  const declines = [a, b, c, d]
  const model = (history, feedback = new Map(), at = date, catalog = tracks) =>
    createListeningModel(catalog, history, feedback, at)
  assert.equal(model([a, b]).score(4).implicit, 0)
  assert.equal(model([a, b, c]).score(4).implicit, 0)
  assert.equal(model(declines).score(4).phase, 'suppressed')
  assert.equal(model(declines, new Map(), date + 8 * day).score(4).implicit, 0)
  assert.equal(
    model(declines.map((row) => ({ ...row, startOrigin: 'manual' }))).score(4).implicit,
    0
  )
  const automaticDeclines = declines.map((row) => ({ ...row, startOrigin: 'automatic' }))
  assert.equal(model(automaticDeclines).score(4).implicit, 0)
  assert.equal(
    model(automaticDeclines.map((row) => ({ ...row, queueKind: 'recommendation' }))).score(4).phase,
    'suppressed'
  )
  assert.equal(
    model(declines.map((row) => ({ ...row, endReason: 'selected' }))).score(4).implicit,
    0
  )
  const liked = new Map([[4, { preference: 1 }]])
  const likedSwitch = model(declines, liked)
  assert.equal(likedSwitch.score(4).implicit, 0)
  assert.ok(likedSwitch.score(4, true).rank < likedSwitch.score(4).rank)
  const later = model(declines, liked, date + 30 * 60000)
  assert.equal(later.score(4, true).rank, later.score(4).rank)
  assert.equal(model([...declines, event(4, date - day, 'engaged')]).score(4).implicit, 0)
  const reset = new Map([[4, { preference: 0, resetAt: d.startedAt + 1000 }]])
  assert.equal(model(declines, reset).score(4).implicit, 0)
  assert.equal(model([a, b, c, { ...d, skipFeedback: 0 }]).score(4).implicit, 0)
  const partial = skip(date - 1000, 'brief', { playedMs: 14_000, startedAt: date - 15_000 })
  assert.ok(model([partial]).score(4).familiarity > model([]).score(4).familiarity)
  assert.equal(model([partial]).score(4).implicit, 0)

  const first = event(4, date - 2 * day, 'first')
  const repeat = event(4, date - day, 'repeat')
  const affinity = (amount) => 1 - Math.exp(-amount / 3)
  const firstEvidence = 1.1 * 2 ** (-2 / 90) + 0.15
  assert.ok(
    Math.abs(
      model([first, repeat]).score(4).familiarity - affinity(firstEvidence + 1.5 * 2 ** (-1 / 90))
    ) < 1e-10
  )
  assert.ok(
    Math.abs(
      model([first, { ...repeat, startOrigin: 'automatic' }]).score(4).familiarity -
        affinity(firstEvidence + 0.65 * 2 ** (-1 / 90))
    ) < 1e-10
  )
  const curated = tracks.map((track) =>
    track.id === 4 ? { ...track, playlistEvidence: 3, tags: [1, 1, 2, 3, 4] } : track
  )
  assert.equal(model(declines, new Map(), date, curated).score(4).implicit, 0)
  assert.equal(model([], new Map(), date, curated).score(4).familiarity, affinity(1.2 + 0.35))
  assert.equal(
    model(declines, new Map([[4, { preference: -1, reducedAt: date }]]), date, curated).score(4)
      .phase,
    'suppressed',
    'explicit reduction overrides curation'
  )
}
let scores = new Map(getRecommendationScores().map((score) => [score.songId, score]))
{
  db.exec("INSERT INTO song_list (id,name) VALUES (1,'Listening test')")
  const mark = db.prepare(
    'INSERT INTO song_list_item (song_list_id,song_id,created_at) VALUES (1,4,?)'
  )
  const cutoff = new Date(2026, 10, 14, 0).getTime()
  const weightAtCutoff = () =>
    getRecommendationScores(cutoff, true).find((score) => score.songId === 4)
  const original = weightAtCutoff().weight
  mark.run(new Date(cutoff + 3600_000).toISOString())
  assert.equal(weightAtCutoff().weight, original, 'a new membership waits until the next snapshot')
  db.prepare('UPDATE song_list_item SET created_at = ? WHERE song_id = 4').run(
    new Date(cutoff - 3600_000).toISOString()
  )
  assert.ok(weightAtCutoff().weight > original)
  assert.equal(weightAtCutoff().reason, 'inPlaylist')
  db.exec('DELETE FROM song_list_item WHERE song_list_id=1; DELETE FROM song_list WHERE id=1')
  assert.equal(weightAtCutoff().weight, original)
}
assert.ok(
  scores.get(3).factors.variation >= 0.96 && scores.get(3).factors.variation <= 1.04,
  'daily variation stays small and visible'
)
assert.ok(scores.get(1).weight > scores.get(3).weight, 'repeated listening should outrank unplayed')
assert.ok(scores.get(3).weight > scores.get(2).weight, 'repeated early skips should lower weight')
assert.equal(scores.get(2).reason, 'skipped')
assert.equal(scores.get(7).skips, 0, 'choosing another song or going back is neutral')
assert.equal(scores.get(7).engagedPlays, 0, 'quick starts are not engaged listens')
assert.ok(scores.get(3).weight > 0, 'a track without tags remains eligible')
assert.ok(scores.get(3).factors.freshness > 0.4, 'the newest import receives a dated boost')
assert.ok(scores.get(8).behaviorParts.intent > scores.get(9).behaviorParts.intent)
assert.ok(scores.get(10).behaviorParts.intent > 0, 'returning to a song adds intent')
assert.ok(scores.get(8).weight > scores.get(9).weight, 'searched listening outranks auto play')
assert.equal(scores.get(11).recentPlays, 0, 'events older than 90 days are excluded')
assert.equal(scores.get(5).recentEngagedPlays, 0, 'legacy starts are not recent engaged listens')
assert.equal(scores.get(5).factors.exploration, 1.25, 'exploration uses recent engagement')
assert.equal(scores.get(8).factors.exploration, 1.08)
assert.ok(scores.get(8).factors.recency > 0.7 && scores.get(8).factors.recency < 1)
assert.notEqual(scores.get(5).reason, 'skipped', 'familiar tracks tolerate occasional skips')
assert.ok(
  scores.get(5).behaviorParts.skips > scores.get(2).behaviorParts.skips,
  'a familiar track receives a softer early skip penalty'
)
assert.equal(scores.get(4).completions, 0, 'seeking near the end does not count as a full listen')
assert.ok(
  scores.get(5).weight > scores.get(2).weight,
  'older play counts should retain value despite occasional skips'
)
assert.equal(scores.get(5).recentPlays, 2, 'recent skips remain separate from older play counts')
assert.equal(scores.get(5).engagedPlays, 18, 'older plays remain in the familiarity estimate')
assert.ok(scores.get(5).factors.behavior > 0, 'the visible behavior factor explains the weight')
assert.equal(scores.get(2).engagedPlays, 1, 'recent starts are not double-counted as legacy plays')
assert.ok(scores.get(1).behaviorParts.repeat > 0, 'replays on different days add evidence')
assert.ok(scores.get(6).factors.album > 0, 'album affinity helps unplayed tracks')
assert.ok(scores.get(6).factors.era > 0, 'release era helps unplayed tracks')
assert.ok(scores.get(6).factors.length > 0, 'duration preferences help unplayed tracks')
let groups = selectRecommendationGroups(Array.from(scores.values()), 20)
assert.ok(
  groups.recommended.some((song) => song.songId === 5),
  'older favorites remain in Favorites'
)
assert.ok(
  !groups.recommended.some((song) => song.songId === 2),
  'early skips do not become favorites just from play count'
)

const diverse = diversifyByArtist(
  [
    { artistKey: 'a', id: 1 },
    { artistKey: 'a', id: 2 },
    { artistKey: 'a', id: 3 },
    { artistKey: 'b', id: 4 },
    { artistKey: 'c', id: 5 }
  ],
  4
)
assert.deepEqual(
  Array.from(diverse, (song) => song.id),
  [1, 4, 5, 2],
  'discovery interleaves artists without losing high-ranked songs'
)
const manyFavorites = Array.from({ length: 300 }, (_, index) => ({
  songId: index + 100,
  artistKey: `artist-${index}`,
  preference: 0,
  completions: 0,
  skips: 0,
  plays: 10,
  engagedPlays: 10,
  weight: 2,
  reason: 'replayed'
}))
assert.equal(
  selectRecommendationGroups(manyFavorites, 100).recommended.length,
  100,
  'the displayed group respects its 100-song limit'
)

const likedCandidates = manyFavorites
  .slice(0, 100)
  .map((score) => ({ ...score, preference: 1, reason: 'liked', weight: 6 }))
const neutralCandidates = manyFavorites.slice(100, 200)
const selectionDate = new Date(2026, 9, 18, 12).getTime()
const balanced = selectRecommendationGroups(
  [...likedCandidates, ...neutralCandidates],
  20,
  selectionDate
)
assert.equal(balanced.recommended.length, 20)
assert.ok(
  balanced.recommended.filter((song) => song.preference === 1).length <= 7,
  'liked tracks cannot dominate when neutral candidates are available'
)
const fullBalanced = selectRecommendationGroups(
  [...likedCandidates, ...neutralCandidates],
  100,
  selectionDate
)
assert.ok(
  fullBalanced.recommended.slice(0, 20).filter((song) => song.preference === 1).length <= 7,
  'the first visible page also respects the liked proportion'
)
assert.deepEqual(
  balanced,
  selectRecommendationGroups([...likedCandidates, ...neutralCandidates], 20, selectionDate),
  'weighted selection is stable within a day'
)
assert.notDeepEqual(
  balanced.recommended,
  selectRecommendationGroups(
    [...likedCandidates, ...neutralCandidates],
    20,
    selectionDate + 86400_000
  ).recommended,
  'daily sampling rotates the selection'
)
assert.equal(
  selectRecommendationGroups(likedCandidates, 20, selectionDate).recommended.length,
  20,
  'small neutral pools do not leave unnecessary empty slots'
)
const likedWithoutEvidence = likedCandidates.map((score) => ({
  ...score,
  completions: 0,
  engagedPlays: 0,
  plays: 0,
  factors: { artist: 0, album: 0, genre: 0, tag: 0, era: 0, length: 0, variation: 1, freshness: 0 }
}))
assert.equal(
  selectRecommendationGroups(likedWithoutEvidence, 20, selectionDate).recommended.length,
  0,
  'liking a song alone is not listening evidence'
)

const discoveryCandidates = Array.from({ length: 12 }, (_, index) => ({
  songId: index + 400,
  artistKey: index < 6 ? 'familiar-artist' : `rare-artist-${index}`,
  preference: 0,
  completions: 0,
  skips: 0,
  plays: index < 6 ? 1 : 0,
  engagedPlays: index < 6 ? 1 : 0,
  recentPlays: 0,
  weight: index < 6 ? 2 : 1,
  reason: index < 6 ? 'similarArtist' : 'unheard',
  factors: {
    artist: index < 6 ? 0.25 : 0,
    album: 0,
    genre: 0,
    tag: 0,
    era: 0,
    length: 0
  }
}))
const mixedDiscovery = selectRecommendationGroups(discoveryCandidates, 12).discovery
assert.equal(
  mixedDiscovery.filter((song) => song.discoveryKind === 'cold').length,
  4,
  'one third of Discover is reserved for underplayed songs when available'
)
assert.equal(mixedDiscovery[2].discoveryKind, 'cold')
assert.ok(
  new Set(mixedDiscovery.map((song) => song.artistKey)).size > 3,
  'Discover spreads the first page across artists'
)

setSongPreference(3, 1)
setSongPreference(1, -1)
scores = new Map(getRecommendationScores().map((score) => [score.songId, score]))
assert.ok(scores.get(3).weight > scores.get(1).weight, 'explicit feedback outweighs history')
assert.equal(scores.get(1).preference, -1)
assert.equal(db.prepare('SELECT preference FROM song WHERE id = 1').get().preference, -1)
groups = selectRecommendationGroups(Array.from(scores.values()), 20)
assert.ok(
  !groups.recommended.some((song) => song.songId === 3),
  'a like without listening evidence does not guarantee admission'
)
setSongPreference(1, 0)
scores = new Map(getRecommendationScores().map((score) => [score.songId, score]))
assert.equal(scores.get(1).preference, 0, 'feedback can be undone')
assert.equal(db.prepare('SELECT preference FROM song WHERE id = 1').get().preference, 0)
const today = new Date(now)
const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
db.prepare('UPDATE song SET play_times = play_times + 1 WHERE id = 9').run()
insertHistoryWithOrigin.run(9, todayMidnight + 1000, 100_000, 180_000, 'ended', 'automatic')
const activeStartedAt = todayMidnight + 2000
db.prepare('UPDATE song SET play_times = play_times + 1 WHERE id = 9').run()
db.prepare('INSERT INTO play_history (song_id, started_at, start_origin) VALUES (?, ?, ?)').run(
  9,
  activeStartedAt,
  'automatic'
)
db.prepare(
  'INSERT INTO play_history (song_id, started_at, played_ms, duration_ms, end_reason, start_origin, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
).run(10, todayMidnight - 10_000, 90_000, 180_000, 'ended', 'automatic', todayMidnight + 80_000)
const dailyScores = new Map(
  getRecommendationScores(todayMidnight, true).map((score) => [score.songId, score])
)
assert.equal(dailyScores.has(3), false, 'songs imported today wait until tomorrow')
assert.equal(dailyScores.get(9).recentPlays, 1, 'today’s completed play is excluded')
assert.equal(dailyScores.get(9).plays, 1, 'today’s play start is excluded from legacy counts')
assert.equal(dailyScores.get(10).recentPlays, 1, 'a session ending today is excluded')
recordPlayEvent({
  songId: 9,
  startedAt: activeStartedAt,
  playedMs: 120_000,
  durationMs: 180_000,
  endReason: 'ended',
  startOrigin: 'automatic'
})
const finalizedStart = db
  .prepare(
    'SELECT played_ms, end_reason, ended_at FROM play_history WHERE song_id = 9 AND started_at = ?'
  )
  .get(activeStartedAt)
assert.equal(finalizedStart.played_ms, 120_000, 'the start row is completed in place')
assert.equal(finalizedStart.end_reason, 'ended')
assert.ok(finalizedStart.ended_at)
assert.equal(
  db
    .prepare('SELECT COUNT(*) AS count FROM play_history WHERE song_id = 9 AND started_at = ?')
    .get(activeStartedAt).count,
  1,
  'finishing a session does not duplicate its start row'
)
const daily = getDailyRecommendationGroups(now)
assert.ok(daily.generatedFor && daily.dataThrough)
assert.equal(db.prepare('SELECT COUNT(*) AS count FROM recommendation_daily').get().count, 1)
const firstSnapshot = JSON.stringify(daily)
insertHistory.run(9, todayMidnight - 3600_000, 175_000, 180_000, 'ended')
assert.equal(
  JSON.stringify(getDailyRecommendationGroups(now)),
  firstSnapshot,
  'the saved daily list does not change when play events arrive'
)
setSongPreference(9, 1)
assert.equal(db.prepare('SELECT COUNT(*) AS count FROM recommendation_daily').get().count, 1)
assert.equal(
  JSON.stringify(getDailyRecommendationGroups(now)),
  firstSnapshot,
  'feedback does not change today’s membership, order, or saved scores'
)
const dailySong = [...daily.recommended, ...daily.discovery, ...daily.lessRecommended].find(
  (song) => song.songId !== 9
)
assert.ok(dailySong)
setSongPreference(dailySong.songId, -1)
assert.equal(
  db.prepare('SELECT preference FROM song WHERE id = ?').get(dailySong.songId).preference,
  -1,
  'the button reads current feedback from song'
)
assert.equal(
  getRecommendationScores().find((song) => song.songId === dailySong.songId).phase,
  'suppressed',
  'smart shuffle receives the reduced phase immediately'
)
assert.equal(JSON.stringify(getDailyRecommendationGroups(now)), firstSnapshot)
setSongPreference(dailySong.songId, dailySong.preference)
const tomorrowNoon = new Date(
  today.getFullYear(),
  today.getMonth(),
  today.getDate() + 1,
  12
).getTime()
const tomorrowDaily = getDailyRecommendationGroups(tomorrowNoon)
assert.notEqual(tomorrowDaily.generatedFor, daily.generatedFor, 'the next day gets a new snapshot')
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const localDate = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
const dayBeforeYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 2)
const insertSnapshot = db.prepare(
  'INSERT INTO recommendation_daily (local_date, cutoff_at, groups_json, created_at) VALUES (?, ?, ?, ?)'
)
const historicalGroups = JSON.stringify({
  recommended: [],
  discovery: [{ songId: 1 }],
  lessRecommended: []
})
insertSnapshot.run(localDate(yesterday), yesterday.getTime(), historicalGroups, now)
insertSnapshot.run(
  localDate(dayBeforeYesterday),
  dayBeforeYesterday.getTime(),
  historicalGroups,
  now
)
assert.deepEqual(
  getRecentDiscoveryGroups(tomorrowNoon).map((group) => group.generatedFor),
  [tomorrowDaily.generatedFor, daily.generatedFor, localDate(yesterday)],
  'discovery keeps at most three calendar days of fixed lists'
)
assert.equal(
  db.prepare('SELECT COUNT(*) AS count FROM recommendation_daily').get().count,
  3,
  'older daily snapshots are removed'
)
assert.ok(
  tomorrowDaily.recommended.some((song) => song.songId === 9),
  'today’s like affects tomorrow’s recommendation'
)
assert.ok(
  getRecommendationScores(new Date(tomorrowNoon).setHours(0, 0, 0, 0), true).some(
    (song) => song.songId === 3
  ),
  'today’s imported song becomes eligible tomorrow'
)
setSongPreference(9, 0)
db.prepare('UPDATE song SET created_at = ? WHERE id = 8').run(
  new Date(now + 86400_000).toISOString()
)
refreshNewestSongs(db)
assert.equal(db.prepare('SELECT is_newest FROM song WHERE id = 8').get().is_newest, 1)
assert.equal(db.prepare('SELECT is_newest FROM song WHERE id = 3').get().is_newest, 0)

const queue = [
  { id: 1, artist: null, album: null, songStatus: 1 },
  { id: 2, artist: null, album: null, songStatus: 1 },
  { id: 3, artist: null, album: null, songStatus: 1 }
]
const played = new Set([1, 3])
const shuffleScores = new Map([
  [1, { weight: 1, plays: 1, preference: 0 }],
  [2, { weight: 0.06, plays: 4, preference: -1 }],
  [3, { weight: 4, plays: 4, preference: 1 }]
])
assert.equal(
  selectSmartNext(queue, 0, played, shuffleScores, () => 0.5),
  1,
  'the unplayed candidate is selected despite low preference'
)
played.add(2)
assert.equal(
  selectSmartNext(queue, 1, played, shuffleScores, () => 0.5),
  2,
  'a new round avoids immediately repeating the current song'
)
let seed = 17
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
let likedPicks = 0
let reducedPicks = 0
for (let i = 0; i < 1000; i++) {
  const index = selectSmartNext(queue, 0, new Set([1]), shuffleScores, random)
  if (index === 2) likedPicks++
  if (index === 1) reducedPicks++
}
assert.ok(likedPicks > reducedPicks * 10, 'reduced preference should lower exposure')

setSongsPreference([8, 9], 1)
assert.equal(db.prepare('SELECT preference FROM song WHERE id=8').get().preference, 1)
assert.throws(() => setSongsPreference([8, 999999], -1))
assert.equal(
  db.prepare('SELECT preference FROM song WHERE id=8').get().preference,
  1,
  'batch preference failure is atomic'
)
setSongsPreference([8, 9], 0)
const historyCount = db
  .prepare('SELECT COUNT(*) AS count FROM play_history WHERE song_id = 2')
  .get().count
const startsCount = db.prepare('SELECT play_times FROM song WHERE id = 2').get().play_times
// Keep calculations at one clock value and include the feedback writes made in this fixture.
const resetAsOf = Date.now() + 10_000
const beforeReset = getRecommendationScores(resetAsOf).find((score) => score.songId === 2)
setSongPreference(2, -1)
resetSongRecommendation(2)
const resetScore = getRecommendationScores(resetAsOf).find((score) => score.songId === 2)
assert.equal(resetScore.preference, 0)
assert.equal(resetScore.recentPlays, beforeReset.recentPlays)
assert.equal(resetScore.engagedPlays, beforeReset.engagedPlays)
assert.equal(resetScore.skips, 0)
assert.equal(resetScore.behaviorParts.listened, beforeReset.behaviorParts.listened)
assert.equal(resetScore.behaviorParts.history, beforeReset.behaviorParts.history)
assert.notEqual(resetScore.reason, 'skipped')
assert.ok(resetScore.weight > beforeReset.weight)
assert.equal(
  db.prepare('SELECT COUNT(*) AS count FROM play_history WHERE song_id = 2').get().count,
  historyCount
)
assert.equal(db.prepare('SELECT play_times FROM song WHERE id = 2').get().play_times, startsCount)
setSongPreference(1, 1)
insertHistory.run(1, now - 86400_000, 3000, 180000, 'next')
const positive = getRecommendationScores(resetAsOf).find((score) => score.songId === 1)
resetSongRecommendation(1)
const retained = getRecommendationScores(resetAsOf).find((score) => score.songId === 1)
assert.equal(retained.preference, 1, 'clearing negative feedback never clears likes')
assert.equal(retained.skips, 0)
for (const part of ['completion', 'listened', 'repeat', 'intent', 'history'])
  assert.equal(
    retained.behaviorParts[part],
    positive.behaviorParts[part],
    `${part} survives clearing negative feedback`
  )
assert.equal(retained.completions, positive.completions)
assert.equal(retained.engagedPlays, positive.engagedPlays)
assert.throws(() => resetSongRecommendation(-1))
assert.throws(() => resetSongRecommendation(999999))
assert.equal(
  db
    .prepare("SELECT COUNT(*) AS count FROM app_setting WHERE key GLOB 'recommendation.reset.*'")
    .get().count,
  0,
  'clears never create song-wide reset settings'
)
const recommendationRepository = loadTypeScript(
  path.join(__dirname, '../../../src/main/database/repository/recommendations.ts'),
  {
    '../index': { getDatabase: () => db },
    '../recommendations': {
      getDailyRecommendationGroups,
      getRecentDiscoveryGroups,
      getRecommendationScores,
      selectRecommendationGroups
    },
    './songs': {
      getSongsByIds: (ids) =>
        ids.flatMap((id) => {
          const row = db
            .prepare('SELECT id, artist, album, song_status AS songStatus FROM song WHERE id=?')
            .get(id)
          return row ? [row] : []
        })
    },
    './songHelpers': {
      songColumns: 'id, preference',
      mapSong: (row) => row,
      attachTags: (rows) => rows
    }
  }
)
assert.ok(
  !recommendationRepository.getRecommendations().lessRecommended.some((song) => song.songId === 2)
)
assert.ok(
  !recommendationRepository
    .getRecommendationPage('lessRecommended')
    .items.some((song) => song.songId === 2),
  'reset songs stay removed after reload and pagination'
)
// Single switches remain neutral while positive listening continues to accumulate.
const afterReset = Date.now() + 1
insertHistory.run(2, afterReset, 3000, 180000, 'next')
insertHistory.run(2, afterReset + 1, 170000, 180000, 'ended')
const relearned = getRecommendationScores(afterReset + 200000).find((score) => score.songId === 2)
assert.equal(relearned.recentEngagedPlays, 1)
assert.equal(relearned.skips, 0)
assert.equal(relearned.recentPlays, beforeReset.recentPlays + 2)
// Bulk clearing includes songs beyond both the page size and the 100-song cap.
for (let id = 1000; id < 1105; id++) {
  songs.run(id, `Reduced ${id}`, `/test/${id}`, null, null, null, null, 0, 180)
  setSongPreference(id, -1)
}
setSongPreference(3, 1)
for (const hours of [1, 3, 5]) {
  insertHistoryWithOrigin.run(7, now - hours * 3600_000, 3000, 180_000, 'next', 'recommendation')
}
const beforeBulk = getRecommendationScores()
const expectedCleared = beforeBulk
  .filter((score) => score.preference === -1 || score.reason === 'skipped')
  .map((score) => score.songId)
assert.ok(expectedCleared.length > 100)
assert.ok(
  beforeBulk.some((score) => score.preference === 0 && score.reason === 'skipped'),
  'bulk fixture includes automatically reduced songs'
)
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const listeningHistory = () =>
  db
    .prepare(
      'SELECT id, song_id, started_at, ended_at, played_ms, duration_ms, end_reason, start_origin FROM play_history ORDER BY id'
    )
    .all()
const historyBeforeBulk = listeningHistory()
const feedbackBeforeBulk = db
  .prepare('SELECT id, skip_feedback FROM play_history ORDER BY id')
  .all()
const startsBeforeBulk = db.prepare('SELECT id, play_times FROM song ORDER BY id').all()
db.exec(`CREATE TRIGGER reject_bulk_reset BEFORE UPDATE OF preference ON song
  WHEN OLD.id = 1104 AND NEW.preference = 0
  BEGIN SELECT RAISE(ABORT, 'test reset failure'); END;`)
assert.throws(() => clearLessRecommended(), /test reset failure/)
assert.equal(
  db.prepare('SELECT preference FROM song WHERE id = 1000').get().preference,
  -1,
  'bulk failure rolls back earlier songs'
)
assert.equal(
  db
    .prepare("SELECT COUNT(*) AS count FROM app_setting WHERE key = 'recommendation.reset.1000'")
    .get().count,
  0,
  'bulk failure rolls back reset markers'
)
assert.deepEqual(
  db.prepare('SELECT id, skip_feedback FROM play_history ORDER BY id').all(),
  feedbackBeforeBulk,
  'failed batch rolls back feedback flags'
)
db.exec('DROP TRIGGER reject_bulk_reset')
const cleared = clearLessRecommended()
assert.deepEqual(
  [...cleared].sort((a, b) => a - b),
  [...expectedCleared].sort((a, b) => a - b)
)
assert.equal(
  db.prepare('SELECT preference FROM song WHERE id = 3').get().preference,
  1,
  'likes are preserved'
)
assert.equal(
  getRecommendationScores().filter((score) => score.preference === -1 || score.reason === 'skipped')
    .length,
  0
)
assert.deepEqual(listeningHistory(), historyBeforeBulk, 'bulk reset preserves listening history')
assert.deepEqual(
  db.prepare('SELECT id, play_times FROM song ORDER BY id').all(),
  startsBeforeBulk,
  'bulk reset preserves playback statistics'
)
assert.equal(clearLessRecommended().length, 0, 'clearing an empty group is safe')

db.prepare('DELETE FROM song WHERE id = 1').run()
assert.equal(
  db.prepare('SELECT COUNT(*) AS count FROM play_history WHERE song_id = 1').get().count,
  0
)
db.prepare('UPDATE song SET created_at = NULL').run()
refreshNewestSongs(db)
assert.equal(
  db.prepare('SELECT COUNT(*) AS count FROM song WHERE is_newest = 1').get().count,
  1,
  'an undated nonempty library still has a newest song'
)
// Exercise persisted discovery rotation across a year boundary and a fourth-day rollover.
for (const candidateCount of [320, 61, 2, 1, 0]) {
  db.exec('DELETE FROM recommendation_daily; DELETE FROM song')
  for (let id = 1; id <= candidateCount; id++) {
    songs.run(id, `Track ${id}`, `/test/${id}`, null, null, null, null, 0, 180)
  }
  const days = []
  for (let day = 0; day < 4; day++) {
    const at = new Date(2026, 11, 30 + day, 12).getTime()
    if (candidateCount === 61 && day === 1) {
      // An existing installation can have an old snapshot for both yesterday and today.
      const yesterdayKey = localDate(new Date(2026, 11, 30))
      db.prepare(
        "UPDATE recommendation_daily SET groups_json = json_set(groups_json, '$.algorithmVersion', 5) WHERE local_date = ?"
      ).run(yesterdayKey)
      const legacy = db
        .prepare('SELECT groups_json FROM recommendation_daily WHERE local_date = ?')
        .get(yesterdayKey)
      insertSnapshot.run(
        localDate(new Date(at)),
        new Date(at).setHours(0, 0, 0, 0),
        legacy.groups_json,
        at
      )
    }
    const ids = Array.from(getDailyRecommendationGroups(at).discovery, (song) => song.songId)
    days.push(ids)
    const recent = Array.from(getRecentDiscoveryGroups(at), ({ scores }) =>
      Array.from(scores, (song) => song.songId)
    )
    assert.deepEqual(
      recent,
      days.slice(-3).reverse(),
      'past lists retain their membership and order'
    )
    if (day >= 2) {
      const total = recent.flat().length
      const unique = new Set(recent.flat()).size
      assert.equal(
        unique,
        Math.min(300, candidateCount),
        'three days cover distinct eligible songs'
      )
      if (candidateCount >= 3)
        assert.equal(unique, total, 'no repeats across the three visible days')
    }
    if (candidateCount === 2 && day > 0) {
      assert.equal(ids.length, 1)
      assert.notEqual(ids[0], days[day - 1][0], 'reuse the older song in a tiny library')
    }
  }
}
db.close()
console.log('Recommendation behavior fixtures passed')
