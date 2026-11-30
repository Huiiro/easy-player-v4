/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
if (!process.versions.electron) {
  const child = spawnSync(
    require('electron'),
    [resolve(process.argv[1]), ...process.argv.slice(2)],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'inherit'
    }
  )
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}

const benchmark = process.argv.includes('--benchmark')
const cache = resolve('node_modules/.cache')
mkdirSync(cache, { recursive: true })
const scratch = mkdtempSync(join(cache, 'recommendation-audio-test-'))
const workerPath = join(scratch, 'worker.cjs')
const ffmpegPath = resolve(
  process.env.EASY_PLAYER_TEST_FFMPEG ??
    join('build', 'native-addon', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
)
const db = new (require('better-sqlite3'))(':memory:')
let service
let worker
const errors = []
const logs = []
const trackLogs = (level, message, details) => logs.push({ level, message, details })

function synthesize(seconds, rate, bpm, frequency, volume) {
  const samples = new Float32Array(Math.floor(seconds * rate))
  for (let i = 0; i < samples.length; i++) {
    const time = i / rate
    const beat = (time % (60 / bpm)) / (60 / bpm)
    const hit = beat < 0.12 ? Math.sin((Math.PI * beat) / 0.12) ** 2 : 0
    const harmonic = Math.sin(2 * Math.PI * frequency * time)
    const beatTone = Math.sin(2 * Math.PI * frequency * 2 * time)
    samples[i] = volume * (0.22 * harmonic + hit * (0.6 * harmonic + 0.18 * beatTone))
  }
  return samples
}

function synthesizeBeatPattern(seconds, rate, bpm, pattern) {
  const pulse = (phase, width) =>
    phase >= 0 && phase < width ? Math.sin((Math.PI * phase) / width) ** 2 : 0
  return Float32Array.from({ length: seconds * rate }, (_, index) => {
    const time = index / rate
    const beat = (time * bpm) / 60
    const step = Math.floor(beat)
    const phase = beat - step
    const tone = (frequency) => Math.sin(2 * Math.PI * time * frequency)
    const backing = 0.1 * tone(220) + 0.06 * tone(329.63) + 0.03 * tone(391.99)
    const kick = 0.21 * tone(82.41) + 0.1 * tone(480)
    const snare = 0.18 * tone(220) + 0.1 * tone(1510)
    const hit = pattern === 'kick-and-snare' && step % 2 ? snare : kick
    const accent = pattern === 'syncopated' && step % 4 === 3 ? 0.36 : 1
    const offbeat =
      pattern === 'syncopated'
        ? 0.13 * pulse(phase - 0.41, 0.09) * tone(2240)
        : pattern === 'even-offbeats'
          ? 0.2 * pulse(phase - 0.5, 0.12) * tone(82.41)
          : 0.067 * pulse(phase - 0.5, 0.1) * tone(165)
    return backing + accent * pulse(phase, 0.12) * hit + offbeat
  })
}

function synthesizeLayeredBeat(seconds, rate, bpm, pattern) {
  return Float32Array.from({ length: seconds * rate }, (_, index) => {
    const time = index / rate
    const beat = (time * bpm) / 60
    const step = Math.floor(beat)
    const phase = beat - step
    const tone = (frequency) => Math.sin(2 * Math.PI * time * frequency)
    const pulse = (offset, width) =>
      phase >= offset && phase < offset + width
        ? Math.sin((Math.PI * (phase - offset)) / width) ** 2
        : 0
    const kick = 0.42 * tone(88) + 0.12 * tone(146)
    const snare = 0.015 * tone(318) + 0.03 * tone(720) + 0.022 * tone(1410)
    const hat = 0.21 * tone(2800) + 0.24 * tone(4425) + 0.14 * tone(5870)
    const backing = 0.025 * tone(110) + 0.03 * tone(392)
    if (pattern === 'loud-subdivisions')
      return (
        backing +
        0.1 * kick * pulse(0.035, 0.17) +
        0.025 * kick * pulse(0.53, 0.08) +
        hat * (pulse(0, 0.045) + pulse(0.5, 0.045))
      )
    return backing + (step % 2 ? snare : kick) * pulse(0.01, 0.11) + 0.06 * hat * pulse(0.53, 0.05)
  })
}

function writeWav(name, samples, rate) {
  const bytes = Buffer.alloc(44 + samples.length * 2)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++)
    bytes.writeInt16LE(Math.round(samples[i] * 32767), 44 + i * 2)
  const file = join(scratch, name)
  writeFileSync(file, bytes)
  return file
}

async function until(check) {
  const deadline = Date.now() + 25_000
  while (!check() && Date.now() < deadline) {
    if (errors.length) throw errors[0]
    await sleep(40)
  }
  assert.ok(check(), 'Expected background analysis to finish')
}

function summarize(times) {
  times.sort((a, b) => a - b)
  const percentile = (p) => +times[Math.ceil(p * times.length) - 1].toFixed(2)
  return { p50: percentile(0.5), p95: percentile(0.95) }
}

try {
  buildSync({
    stdin: {
      contents: `
        export * from './packages/recommendation-core/src/index';
        export * from './src/main/recommendation/audioDecode';
        export * from './src/main/recommendation/audioFeatureService';
        export * from './src/main/recommendation/audioStore';
        export * from './src/main/recommendation/audioLab';
        export * from './src/main/recommendation/retrieval';
        export * from './src/main/recommendation/audioWorkerClient';
        export * from './src/main/database/schema';
        export { setPlaybackOnly } from './src/main/service/playbackMode';
      `,
      resolveDir: process.cwd()
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: join(scratch, 'audio.cjs')
  })
  buildSync({
    entryPoints: ['src/main/recommendation/audioWorker.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: workerPath
  })
  const audio = require(join(scratch, 'audio.cjs'))
  const rate = audio.ANALYSIS_SAMPLE_RATE
  const clipSeconds = audio.MAX_SEGMENT_SECONDS
  const input = (...segments) => ({ sampleRate: rate, segments })
  const samples = synthesize(clipSeconds, rate, 120, 220, 0.4)
  const similar = synthesize(clipSeconds, rate, 123, 235, 0.42)
  const bright = synthesize(clipSeconds, rate, 120, 2400, 0.4)
  const quiet = synthesize(clipSeconds, rate, 120, 220, 0.07)
  const slow = synthesize(clipSeconds, rate, 76, 220, 0.4)
  // A repeating syncopated pattern with deliberately omitted main beats and off-beat transients.
  const syncopated = synthesize(clipSeconds, rate, 112, 205, 0.4)
  for (let index = 0; index < syncopated.length; index++) {
    const time = index / rate
    const beats = (time * 112) / 60
    const beat = Math.floor(beats)
    const phase = beats - beat
    if (beat % 4 === 3) syncopated[index] *= 0.45
    if (phase > 0.42 && phase < 0.47)
      syncopated[index] += 0.12 * Math.sin(time * 2 * Math.PI * 2400)
  }
  const a = audio.analyzeDsp(input(samples))
  const b = audio.analyzeDsp(input(similar))
  const c = audio.analyzeDsp(input(bright))
  const d = audio.analyzeDsp(input(quiet))
  const e = audio.analyzeDsp(input(slow))
  assert.deepEqual(a.spectrum, {
    frameSize: 2048,
    hopSize: 512,
    chromaFrameSize: 4096,
    rhythmFrameSize: 512,
    rhythmHopSize: 128
  })
  assert.ok(Math.abs(a.tempo?.bpm - 120) < 2, JSON.stringify(a.tempo))
  assert.ok(Math.abs(b.tempo?.bpm - 123) < 2, JSON.stringify(b.tempo))
  assert.ok(Math.abs(e.tempo?.bpm - 76) < 2, JSON.stringify(e.tempo))
  const syncopatedTempo = audio.analyzeDsp(input(syncopated))?.tempo
  assert.ok(Math.abs(syncopatedTempo?.bpm - 112) < 2, JSON.stringify(syncopatedTempo))
  const patternedTempo = (bpm, pattern) =>
    audio.analyzeDsp(input(synthesizeBeatPattern(clipSeconds, rate, bpm, pattern))).tempo
  const alternatingTempo = patternedTempo(152, 'kick-and-snare')
  assert.ok(Math.abs(alternatingTempo.bpm - 152) < 2, JSON.stringify(alternatingTempo))
  assert.ok(Math.abs(alternatingTempo.alternateBpm - 76) < 2)
  const quickSyncopation = patternedTempo(180, 'syncopated')
  assert.ok(Math.abs(quickSyncopation.bpm - 180) < 2, JSON.stringify(quickSyncopation))
  assert.ok(Math.abs(quickSyncopation.alternateBpm - 90) < 2)
  const slowWithSubdivision = patternedTempo(76, 'light-offbeats')
  assert.ok(Math.abs(slowWithSubdivision.bpm - 76) < 2)
  assert.ok(slowWithSubdivision.octaveConfidence > 0.8)
  const ambiguous = patternedTempo(76, 'even-offbeats')
  assert.ok(audio.hasDspTempoOctaveDisagreement(ambiguous, { bpm: ambiguous.alternateBpm }))
  assert.ok(ambiguous.octaveConfidence < slowWithSubdivision.octaveConfidence)
  assert.ok(ambiguous.confidence < slowWithSubdivision.confidence)
  assert.ok(!audio.hasReliableTempoLevel(ambiguous))
  const layeredSlow = audio.analyzeTempoRescan(
    input(synthesizeLayeredBeat(30, rate, 76, 'loud-subdivisions'))
  ).tempo
  assert.ok(Math.abs(layeredSlow?.bpm - 76) < 2, JSON.stringify(layeredSlow))
  assert.ok(Math.abs(layeredSlow.alternateBpm - 152) < 2, JSON.stringify(layeredSlow))
  for (const bpm of [108, 152, 176]) {
    const rescan = audio.analyzeTempoRescan(
      input(synthesizeLayeredBeat(30, rate, bpm, 'soft-backbeat'))
    ).tempo
    assert.ok(Math.abs(rescan?.bpm - bpm) < 2, JSON.stringify(rescan))
    assert.ok(Math.abs(rescan.alternateBpm - bpm / 2) < 2, JSON.stringify(rescan))
  }
  const ambiguousRescan = audio.analyzeTempoRescan(
    input(synthesizeBeatPattern(30, rate, 76, 'even-offbeats'))
  ).tempo
  const clearRescan = audio.analyzeTempoRescan(input(synthesize(30, rate, 76, 220, 0.4))).tempo
  assert.ok(
    audio.hasDspTempoOctaveDisagreement(ambiguousRescan, { bpm: ambiguousRescan.alternateBpm })
  )
  assert.ok(!audio.hasReliableTempoLevel(ambiguousRescan))
  assert.ok(audio.hasReliableTempoLevel(clearRescan))
  const anchoredRescan = (reference, pcm) =>
    audio.analyzeTempoRescan(input(pcm), undefined, reference)
  const precise = anchoredRescan(120.35, samples)
  assert.equal(precise.referenceBpm, 120.35)
  assert.equal(precise.tempo?.bpm, 120.35, 'retain an already-correct BPM precisely')
  const half = anchoredRescan(152.4, slow)
  assert.equal(half.tempo?.bpm, 76.2, JSON.stringify(half.tempo))
  const doubled = anchoredRescan(76.2, synthesizeLayeredBeat(30, rate, 152, 'soft-backbeat'))
  assert.equal(doubled.tempo?.bpm, 152.4, JSON.stringify(doubled.tempo))
  const close = anchoredRescan(151.6, synthesizeLayeredBeat(30, rate, 76, 'loud-subdivisions'))
  assert.equal(close.tempo?.bpm, 151.6, 'keep the current BPM when octave evidence is close')
  assert.equal(close.tempo.alternateBpm, 75.8)
  const unrelated = anchoredRescan(100, synthesize(30, rate, 150, 220, 0.4))
  assert.equal(
    unrelated.tempo,
    null,
    'skip octave corrections when only unrelated rhythms are present'
  )
  assert.equal(audio.analyzeDsp(input(samples, slow))?.tempo, null)
  assert.equal(audio.analyzeDsp(input(new Float32Array(rate))), null)
  const tone = Float32Array.from({ length: rate * 8 }, (_, i) => 0.2 * Math.sin(i * 0.12))
  assert.equal(audio.analyzeDsp(input(tone))?.tempo, null)
  const sparseHits = samples.map((value, index) => ((index % (rate / 2)) / rate < 0.03 ? value : 0))
  assert.ok(Math.abs(audio.analyzeDsp(input(sparseHits))?.tempo?.bpm - 120) < 2)
  assert.ok(a.energy > d.energy + 0.15)
  assert.ok(c.spectralCentroidHz > a.spectralCentroidHz * 4)
  assert.ok(Math.abs(a.bandEnergy.reduce((sum, value) => sum + value, 0) - 1) < 1e-6)
  assert.ok(a.rhythm.beatStrength > 0.5)
  assert.ok(a.rhythm.onsetStrength > 0)
  assert.equal(audio.analyzeDsp(input(tone)).rhythm.beatStrength, null)
  assert.equal(a.timbre.mfccMean.length, 13)
  assert.equal(a.timbre.mfccStdDev.length, 13)
  assert.ok(a.timbre.mfccStdDev.every((value) => Number.isFinite(value) && value >= 0))
  assert.ok(c.timbre.rolloffHz > 4 * a.timbre.rolloffHz)
  assert.ok(c.timbre.bandwidthHz > a.timbre.bandwidthHz)
  assert.ok(Math.abs(audio.explainDspAudio(a, d).timbre - 1) < 0.01)
  const shiftedMfcc = { ...a, timbre: { ...a.timbre, mfccMean: Array(13).fill(999) } }
  assert.ok(audio.explainDspAudio(a, shiftedMfcc).timbre < 0.66)
  assert.ok(audio.explainDspAudio(a, { ...shiftedMfcc, spectrum: undefined }).timbre > 0.999)
  const chord = (third) => {
    const hz = [261.6256, third, 391.9954]
    return Float32Array.from({ length: rate * 4 }, (_, index) =>
      hz.reduce(
        (sum, frequency, note) =>
          sum + [0.22, 0.12, 0.16][note] * Math.sin((2 * Math.PI * index * frequency) / rate),
        0
      )
    )
  }
  const major = audio.analyzeDsp(input(chord(329.6276)))
  const minor = audio.analyzeDsp(input(chord(311.127)))
  assert.equal(major.harmony.chroma.length, 12)
  assert.ok(Math.abs(major.harmony.chroma.reduce((sum, value) => sum + value, 0) - 1) < 1e-6)
  assert.equal(major.harmony.key?.tonic, 0)
  assert.equal(major.harmony.key?.mode, 'major')
  assert.equal(minor.harmony.key?.tonic, 0)
  assert.equal(minor.harmony.key?.mode, 'minor')
  assert.equal(audio.analyzeDsp(input(tone)).harmony.key, null)
  assert.ok(
    audio.explainDspAudio(major, major).harmony > audio.explainDspAudio(major, minor).harmony
  )
  const silence = new Float32Array(samples.length)
  const padded = audio.analyzeDsp(input(samples, silence))
  assert.ok(padded.tempo.confidence < a.tempo.confidence)
  assert.ok(padded.tempo.octaveConfidence < a.tempo.octaveConfidence)
  assert.ok(Math.abs(a.loudness.integratedLufs - padded.loudness.integratedLufs) < 0.001)
  assert.ok(Math.abs(a.loudness.energyDbfs - padded.loudness.energyDbfs - 3.0103) < 0.001)
  assert.ok(a.loudness.integratedLufs > d.loudness.integratedLufs + 14)
  const referencePcm = Float32Array.from(
    { length: rate * 4 },
    (_, index) => 0.1 * Math.sin((2 * Math.PI * 1_000 * index) / rate)
  )
  // A mono 1 kHz, -20 dBFS peak sine is approximately -23 LUFS (BS.1770).
  const referenceLufs = -23
  assert.ok(
    Math.abs(audio.analyzeDsp(input(referencePcm)).loudness.integratedLufs - referenceLufs) < 0.3
  )
  const likeness = [b, c, d, e].map((candidate) => audio.compareDspAudio(a, candidate))
  assert.ok(likeness[0] > Math.max(...likeness.slice(1)), JSON.stringify(likeness))
  assert.equal((await audio.extractAudioFeatures(input(samples))).model.status, 'disabled')
  const model = {
    version: 'test-v1',
    async encode() {
      return { embedding: Float32Array.of(0.25, 0.75) }
    }
  }
  const modeled = await audio.extractAudioFeatures(input(samples), model)
  assert.equal(modeled.model.status, 'ready')
  assert.deepEqual(modeled.dsp, a)
  const broken = await audio.extractAudioFeatures(input(samples), {
    version: 'test-failure',
    async encode() {
      throw new Error('unavailable')
    }
  })
  assert.deepEqual(broken, {
    version: audio.DSP_FEATURE_VERSION,
    dsp: a,
    model: { status: 'failed', version: 'test-failure' }
  })

  db.pragma('foreign_keys = ON')
  db.exec(audio.schemaV1)
  db.exec(audio.schemaV3)
  db.exec(
    "INSERT INTO folder (id,name,full_path,is_root_path,import_time) VALUES (1,'Tests','/tests',1,'2026-01-01')"
  )
  const insert = db.prepare(
    'INSERT INTO song (id,title,audio,folder_id,duration) VALUES (?,?,?,1,?)'
  )
  for (const [index, pcm] of [samples, similar, bright].entries()) {
    insert.run(index + 1, `Track ${index}`, writeWav(`track-${index}.wav`, pcm, rate), clipSeconds)
  }
  const brokenFile = join(scratch, 'invalid.wav')
  writeFileSync(brokenFile, 'not an audio file')
  insert.run(4, 'Broken', brokenFile, clipSeconds)
  assert.equal(audio.getAudioSimilarTracks(db, 1).status, 'pending')
  const start = () =>
    audio.startAudioFeatureService(db, {
      ffmpegPath,
      workerPath,
      onError: (error) => errors.push(error),
      parallelism: 4,
      log: trackLogs
    })
  service = start()
  service.setPlaybackActive(true)
  service.request(1)
  await sleep(350)
  assert.equal(audio.getAudioSimilarTracks(db, 1).status, 'pending')
  service.setPlaybackActive(false)
  await until(
    () =>
      audio.getAudioSimilarTracks(db, 3).status === 'ready' &&
      audio.getAudioSimilarTracks(db, 4).status === 'unavailable'
  )
  await until(() => logs.some((entry) => entry.message === 'DSP sweep finished'))
  const summary = logs.find((entry) => entry.message === 'DSP sweep finished').details
  assert.equal(summary.workers, 4)
  assert.equal(summary.indexed, 3)
  assert.equal(summary.total, 4)
  assert.equal(summary.outcomes.failed, 1)
  assert.ok(summary.peakConcurrentAnalysis > 1 && summary.peakConcurrentAnalysis <= 4)
  const failure = logs.find((entry) => entry.message === 'DSP track failed')
  assert.equal(failure.level, 'warn')
  assert.equal(failure.details.songId, 4)
  assert.equal(failure.details.stage, 'decode')
  assert.ok(!JSON.stringify(failure).includes(brokenFile))
  const result = audio.getAudioSimilarTracks(db, 1)
  assert.equal(result.status, 'ready')
  assert.deepEqual(
    result.items.map((item) => item.songId),
    [2, 3]
  )
  assert.equal(result.items[0].reason.code, 'similarAudio')
  assert.equal(result.items[0].reason.anchorSongId, 1)
  const lab = audio.getAudioLabResult(db, 1)
  assert.equal(lab.seed.id, 1)
  assert.equal(lab.items[0].track.id, 2)
  assert.equal(lab.items[0].match.score, result.items[0].score)
  assert.ok(lab.items[0].match.tempoCompared)
  assert.ok(Number.isFinite(lab.items[0].match.harmony))
  assert.ok(Number.isFinite(lab.items[0].match.loudness))
  assert.equal(audio.getAudioLabCatalog(db, { filter: 'tempo', search: 'track 1' }).total, 1)
  assert.equal(audio.getAudioLabCatalog(db, { filter: 'ready', search: '%' }).total, 0)
  assert.deepEqual(audio.getAudioLabCatalog(db).coverage, {
    local: 4,
    ready: 3,
    tempo: 3,
    current: 3
  })
  service.setPlaybackActive(true)
  const cachedRescan = await service.rescanTempo(1)
  assert.equal(cachedRescan.status, 'analyzed')
  assert.equal(cachedRescan.referenceBpm, lab.seed.bpm)
  assert.equal(cachedRescan.tempo?.bpm, lab.seed.bpm)
  const extendedSeconds = 162
  const extendedBpm = 232
  insert.run(
    5,
    'Extended tempo fixture',
    writeWav(
      'extended-beat.wav',
      synthesizeLayeredBeat(extendedSeconds, rate, extendedBpm, 'soft-backbeat'),
      rate
    ),
    extendedSeconds
  )
  const initialRescan = await service.rescanTempo(5)
  assert.equal(initialRescan.status, 'analyzed')
  assert.equal(initialRescan.referenceBpm, null)
  assert.ok(Math.abs(initialRescan.tempo.bpm - extendedBpm) < 2)
  audio.setRecommendationTempo(db, 5, 116.1)
  const extended = service.rescanTempo(5)
  assert.deepEqual(await service.rescanTempo(1), { status: 'busy' })
  const rescan = await extended
  assert.equal(rescan.status, 'analyzed')
  assert.equal(rescan.segmentCount, 5)
  assert.equal(rescan.sampleSeconds, 150)
  assert.equal(rescan.referenceBpm, 116.1)
  assert.equal(rescan.tempo?.bpm, 232.2, JSON.stringify(rescan.tempo))
  assert.equal(
    audio.getAudioLabResult(db, 5).seed.bpm,
    116.1,
    'rescanning preserves manual corrections'
  )
  assert.equal(
    audio.getAudioLabResult(db, 5).seedFeatures,
    null,
    'rescans leave the DSP cache intact'
  )
  assert.ok(
    logs.some((entry) => entry.message === 'BPM rescan finished' && entry.details.songId === 5)
  )
  const interrupted = service.rescanTempo(5)
  audio.setPlaybackOnly(true)
  assert.deepEqual(await interrupted, { status: 'cancelled' })
  audio.setPlaybackOnly(false)
  db.exec('DELETE FROM song WHERE id = 5')
  service.setPlaybackActive(false)

  assert.equal(
    audio.analyzeTempoRescan({ sampleRate: rate, segments: [new Float32Array(rate * 8)] }).tempo,
    null,
    'silent input has no tempo'
  )
  const unknownDuration = await audio.decodeAnalysisAudio(
    ffmpegPath,
    join(scratch, 'track-0.wav'),
    null,
    new AbortController().signal,
    'tempo'
  )
  assert.deepEqual(
    unknownDuration.segments.map((pcm) => pcm.length),
    [clipSeconds * rate]
  )
  db.exec('UPDATE song SET preference = -1 WHERE id = 2')
  assert.deepEqual(
    audio.getAudioSimilarTracks(db, 1).items.map((item) => item.songId),
    [3]
  )
  db.exec('UPDATE song SET duration = 21 WHERE id = 3')
  assert.equal(audio.getAudioSimilarTracks(db, 3).status, 'pending')
  await service.stop()
  service = undefined
  audio.setPlaybackOnly(true)
  service = start()
  await sleep(100)
  assert.equal(audio.getAudioSimilarTracks(db, 3).status, 'pending')
  audio.setPlaybackOnly(false)
  await until(() => audio.getAudioSimilarTracks(db, 3).status === 'ready')
  db.exec('DELETE FROM song WHERE id = 3')
  assert.equal(
    db.prepare('SELECT song_id FROM song_audio_features WHERE song_id = 3').get(),
    undefined
  )
  await service.stop()
  service = undefined
  db.exec(`UPDATE song_audio_features SET feature_version = 3,
    features_json = json_remove(features_json, '$.spectrum')
    WHERE song_id = 1`)
  const legacyRow = audio.createAudioFeatureStore(db).get(1)
  audio.createAudioFeatureStore(db).save(legacyRow, legacyRow.fileVersion, null, Date.now() + 2000)
  const legacy = audio.getAudioLabResult(db, 1)
  assert.equal(legacy.status, 'pending')
  assert.equal(legacy.seed.featureVersion, 3)
  assert.equal(legacy.seedFeatures, null)
  assert.deepEqual(legacy.items, [])
  assert.equal(audio.getAudioSimilarTracks(db, 1).seedFeatureVersion, 3)
  assert.equal(audio.getAudioLabCatalog(db).coverage.current, 1)
  db.exec(`UPDATE song_audio_features SET feature_version = 2,
    features_json = json_remove(features_json, '$.rhythm', '$.timbre', '$.harmony', '$.loudness')
    WHERE song_id = 1`)
  const older = audio.getAudioLabResult(db, 1)
  assert.equal(older.seed.featureVersion, 2)
  assert.equal(older.seedFeatures, null)
  assert.equal(older.seed.bpm, null)
  db.exec('UPDATE song_audio_features SET retry_after = 0 WHERE song_id = 1')
  service = start()
  service.request(1)
  await until(
    () => audio.getAudioLabResult(db, 1).seed.featureVersion === audio.DSP_FEATURE_VERSION
  )
  await service.stop()
  service = undefined
  const beat = (bpm, alternateBpm, confidence = 0.44) => ({ bpm, alternateBpm, confidence })
  assert.ok(audio.hasDspTempoConflict(beat(76, 152), beat(152, 76)))
  assert.ok(
    audio.explainDspAudio({ ...a, tempo: beat(76, 152) }, { ...a, tempo: beat(152, 76) }).rhythm <
      0.5
  )
  const addProfile = db.prepare(
    'INSERT INTO song_audio_features (song_id, file_version, feature_version, features_json) VALUES (?, ?, ?, ?)'
  )
  for (const [i, tempo] of [beat(76, 152), beat(80), beat(152, 76), beat(159), null].entries()) {
    insert.run(60 + i, `Tempo fixture ${i}`, `/tempo-fixtures/${i}.wav`, 22)
    addProfile.run(60 + i, 'tempo-test', audio.DSP_FEATURE_VERSION, JSON.stringify({ ...a, tempo }))
  }
  const matches = (id) => audio.getAudioSimilarTracks(db, id, 20).items.map((item) => item.songId)
  assert.ok(matches(60).includes(61))
  assert.ok(matches(62).includes(63))
  assert.ok(matches(64).length > 0, 'Other dimensions are available for tracks without BPM')
  assert.ok(!matches(60).includes(62))
  assert.ok(!matches(62).includes(60))
  assert.equal(
    audio.getAudioLabResult(db, 60).items.find((item) => item.track.id === 61).track.bpm,
    80
  )
  assert.equal(
    audio.getAudioLabCatalog(db, { filter: 'tempo', tempoBand: 'slow', search: 'tempo fixture' })
      .total,
    2
  )
  assert.equal(
    audio.getAudioLabCatalog(db, { filter: 'tempo', tempoBand: 'fast', search: 'tempo fixture' })
      .total,
    2
  )
  assert.throws(() => audio.setRecommendationTempo(db, 62, 10), /Invalid BPM/)
  audio.setRecommendationTempo(db, 62, 76)
  assert.ok(matches(60).includes(62))
  const corrected = audio.getAudioLabResult(db, 62)
  assert.equal(corrected.seed.tempoOverride, 76)
  assert.equal(corrected.seed.bpm, 76)
  assert.equal(corrected.seedFeatures.tempo.bpm, 152)
  assert.equal(
    audio.getAudioLabCatalog(db, { filter: 'tempo', tempoBand: 'slow', search: 'tempo fixture' })
      .total,
    3
  )
  audio.setRecommendationTempo(db, 62, null)
  assert.ok(matches(62).includes(63))
  assert.ok(!matches(62).includes(60))
  insert.run(65, 'Window disagreement', '/tempo-fixtures/window-test.wav', clipSeconds)
  addProfile.run(
    65,
    'window-test',
    4,
    JSON.stringify({
      ...a,
      spectrum: { frameSize: 2048, hopSize: 512, chromaFrameSize: 4096 },
      tempo: beat(76)
    })
  )
  const store = audio.createAudioFeatureStore(db)
  assert.ok(store.save(store.get(65), 'window-test', { ...a, tempo: beat(152) }, 0))
  const disagreement = audio.getAudioLabResult(db, 65)
  assert.equal(disagreement.seed.bpm, 76)
  assert.equal(disagreement.seedFeatures.tempo.bpm, 152)
  assert.ok(disagreement.items.some((item) => item.track.id === 60))
  assert.ok(disagreement.items.every((item) => item.track.bpm < 95))
  audio.setRecommendationTempo(db, 65, 152)
  assert.ok(matches(65).includes(62) && matches(65).includes(63))
  assert.ok(!matches(65).includes(60))
  audio.setRecommendationTempo(db, 65, null)
  assert.equal(audio.getAudioLabResult(db, 65).seed.bpm, 76)
  const decisive = { ...a, tempo: { ...beat(152), confidence: 0.9, octaveConfidence: 0.85 } }
  assert.ok(store.save(store.get(65), 'window-test', decisive, 0))
  const resolved = audio.getAudioLabResult(db, 65)
  assert.equal(resolved.seed.bpm, 152)
  assert.equal(resolved.seedFeatures.priorTempo, undefined)
  assert.ok(store.save(store.get(65), 'window-test', { ...a, tempo: null }, 0))
  const noNewTempo = audio.getAudioLabResult(db, 65)
  assert.equal(noNewTempo.seed.bpm, 152)
  assert.equal(noNewTempo.seedFeatures.tempo, null)
  assert.ok(store.save(store.get(65), 'replaced-file', { ...a, tempo: beat(152) }, 0))
  assert.equal(audio.getAudioLabResult(db, 65).seedFeatures.priorTempo, undefined)
  audio.setRecommendationTempo(db, 60, 77)
  db.exec('UPDATE song SET duration = 23 WHERE id = 60')
  assert.equal(
    db.prepare('SELECT bpm FROM song_recommendation_tempo WHERE song_id = 60').pluck().get(),
    77
  )
  db.exec("UPDATE song SET audio = '/tempo-fixtures/replacement.wav' WHERE id = 60")
  assert.equal(
    db.prepare('SELECT bpm FROM song_recommendation_tempo WHERE song_id = 60').get(),
    undefined
  )
  db.exec('DELETE FROM song WHERE id BETWEEN 60 AND 65')
  const workerSignal = join(scratch, 'worker-started.txt')
  const resumeSignal = join(scratch, 'worker-resume')
  const heldWorker = join(scratch, 'held-worker.cjs')
  writeFileSync(
    heldWorker,
    [
      "const { parentPort } = require('node:worker_threads')",
      "const { appendFileSync, existsSync } = require('node:fs')",
      `const { extractAudioFeatures } = require(${JSON.stringify(join(scratch, 'audio.cjs'))})`,
      "parentPort.on('message', async ({ input }) => {",
      `  if (!existsSync(${JSON.stringify(resumeSignal)})) {`,
      `    appendFileSync(${JSON.stringify(workerSignal)}, 'started\\n')`,
      '    return',
      '  }',
      '  parentPort.postMessage({ features: await extractAudioFeatures(input) })',
      '})'
    ].join('\n')
  )
  insert.run(40, 'First cancellation', writeWav('cancel-a.wav', samples, rate), clipSeconds)
  insert.run(41, 'Second cancellation', writeWav('cancel-b.wav', similar, rate), clipSeconds)
  logs.length = 0
  service = audio.startAudioFeatureService(db, {
    ffmpegPath,
    workerPath: heldWorker,
    parallelism: 2,
    onError: (error) => errors.push(error),
    log: trackLogs
  })
  service.request(40)
  service.request(41)
  await until(
    () =>
      existsSync(workerSignal) && readFileSync(workerSignal, 'utf8').trim().split('\n').length === 2
  )
  service.setPlaybackActive(true)
  const pause = logs.find((entry) => entry.message === 'DSP analysis paused')
  assert.equal(pause.details.inFlight, 2)
  await sleep(150)
  assert.equal(audio.getAudioSimilarTracks(db, 40).status, 'pending')
  assert.equal(audio.getAudioSimilarTracks(db, 41).status, 'pending')
  writeFileSync(resumeSignal, '')
  service.setPlaybackActive(false)
  await until(() => [40, 41].every((id) => audio.getAudioSimilarTracks(db, id).status === 'ready'))
  assert.ok(logs.some((entry) => entry.message === 'DSP analysis resumed'))
  await service.stop()
  service = undefined
  db.exec('DELETE FROM song WHERE id IN (40, 41)')
  worker = audio.createAudioWorker(workerPath)
  const cancelled = new AbortController()
  const inFlight = worker.analyze(input(samples.slice()), cancelled.signal)
  cancelled.abort()
  await assert.rejects(inFlight, { name: 'AbortError' })
  assert.deepEqual(
    (await worker.analyze(input(samples.slice()), new AbortController().signal)).dsp,
    a
  )
  await worker.release()
  worker = undefined
  for (const format of ['mp3', 'flac']) {
    const fixture = resolve(`tests/fixtures/audio-core/tone.${format}`)
    const decoded = await audio.decodeAnalysisAudio(
      ffmpegPath,
      fixture,
      null,
      new AbortController().signal
    )
    assert.ok(decoded.segments[0]?.length > 0, `Expected decoded ${format} samples`)
    assert.equal(
      audio.analyzeDsp(decoded),
      null,
      'A sub-quarter-second clip has insufficient audio'
    )
  }
  const retrievalDb = new (require('better-sqlite3'))(':memory:')
  try {
    retrievalDb.exec(audio.schemaV1)
    retrievalDb.exec(audio.schemaV3)
    retrievalDb.exec(
      "INSERT INTO folder (id,name,full_path,is_root_path,import_time) VALUES (1,'Catalog','/catalog',1,'2020-01-01')"
    )
    const addTrack = retrievalDb.prepare(
      'INSERT INTO song (id,title,audio,folder_id,artist,album,genre,year,duration) VALUES (?,?,?,1,?,?,?,2002,180)'
    )
    for (let id = 1; id <= 4; id++) {
      const artist = id <= 2 ? 'Shared artist' : null
      addTrack.run(id, `Track ${id}`, `/catalog/${id}.wav`, artist, artist, artist)
    }
    const addAudio = retrievalDb.prepare(
      'INSERT INTO song_audio_features (song_id,file_version,feature_version,features_json) VALUES (?, ?, ?, ?)'
    )
    addAudio.run(1, 'seed', audio.DSP_FEATURE_VERSION - 1, JSON.stringify(a))
    addAudio.run(3, 'audio', audio.DSP_FEATURE_VERSION, JSON.stringify(a))
    addAudio.run(4, 'stale', audio.DSP_FEATURE_VERSION - 1, JSON.stringify(a))
    const metadataOnly = audio.getSimilarTracks(retrievalDb, { seedSongId: 1 })
    assert.deepEqual(
      metadataOnly.items.map((item) => item.songId),
      [2]
    )
    assert.equal(metadataOnly.items[0].reason.code, 'similarMetadata')
    retrievalDb
      .prepare('UPDATE song_audio_features SET feature_version=? WHERE song_id=1')
      .run(audio.DSP_FEATURE_VERSION)
    const combined = audio.getSimilarTracks(retrievalDb, { seedSongId: 1 })
    assert.deepEqual(
      combined.items.map((item) => item.songId),
      [3, 2]
    )
    assert.equal(combined.items[0].reason.code, 'similarAudio')
    const radio = audio.getRadioTracks(retrievalDb, { seedSongId: 1, recentSongIds: [3] }, false)
    assert.deepEqual(
      radio.items.map((item) => item.songId),
      [2]
    )
    const at = Date.now()
    const skip = retrievalDb.prepare(
      "INSERT INTO play_history(song_id,started_at,ended_at,played_ms,duration_ms,end_reason,start_origin) VALUES (2,?,?,4000,180000,'next','recommendation')"
    )
    for (const age of [3_600_000, 7_200_000, 10_800_000]) skip.run(at - age - 4000, at - age)
    assert.deepEqual(
      audio
        .getSimilarTracks(retrievalDb, { seedSongId: 1 }, true, at)
        .items.map((item) => item.songId),
      [3]
    )
    assert.deepEqual(
      audio
        .getSimilarTracks(retrievalDb, { seedSongId: 1 }, false, at)
        .items.map((item) => item.songId),
      [3, 2]
    )
    retrievalDb.exec("INSERT INTO song_list (id,name) VALUES (1,'My playlist')")
    retrievalDb
      .prepare('INSERT INTO song_list_item (song_list_id,song_id,created_at) VALUES (1,2,?)')
      .run(new Date(at - 3600_000).toISOString())
    assert.deepEqual(
      audio
        .getSimilarTracks(retrievalDb, { seedSongId: 1 }, true, at)
        .items.map((item) => item.songId),
      [3, 2],
      'a track saved to a playlist stays eligible after repeated short declines'
    )
  } finally {
    retrievalDb.close()
  }
  console.log(
    'DSP rhythm, timbre, harmony, loudness, similarity, model interface, cache and playback policy passed.'
  )
  console.log(
    JSON.stringify({
      bpm: [a.tempo.bpm, b.tempo.bpm, e.tempo.bpm],
      likeness: likeness.map((value) => +value.toFixed(3))
    })
  )

  if (benchmark) {
    const longFile = writeWav('90-second.wav', synthesize(90, 44100, 123, 220, 0.4), 44100)
    const signal = new AbortController().signal
    const raw = await audio.decodeAnalysisAudio(ffmpegPath, longFile, 90, signal)
    assert.deepEqual(
      raw.segments.map((clip) => clip.length / rate),
      [20, 20, 20]
    )
    worker = audio.createAudioWorker(workerPath)
    const extraction = []
    const pipeline = []
    for (let index = 0; index < 20; index++) {
      const start = performance.now()
      audio.analyzeDsp(raw)
      extraction.push(performance.now() - start)
    }
    await worker.analyze(await audio.decodeAnalysisAudio(ffmpegPath, longFile, 90, signal), signal)
    const loopDelay = monitorEventLoopDelay({ resolution: 10 })
    loopDelay.enable()
    for (let index = 0; index < 20; index++) {
      const start = performance.now()
      await worker.analyze(
        await audio.decodeAnalysisAudio(ffmpegPath, longFile, 90, signal),
        signal
      )
      pipeline.push(performance.now() - start)
    }
    loopDelay.disable()
    const save = db.prepare(
      'INSERT INTO song_audio_features (song_id,file_version,feature_version,features_json) VALUES (?,?,?,?)'
    )
    db.transaction(() => {
      for (let index = 0; index < 20_000; index++) {
        const id = 100 + index
        insert.run(id, `Sample ${id}`, `/synthetic/${id}`, 90)
        save.run(
          id,
          'benchmark',
          audio.DSP_FEATURE_VERSION,
          JSON.stringify([a, b, c, d, e][index % 5])
        )
      }
    })()
    const ranking = []
    audio.getAudioSimilarTracks(db, 1, 20)
    for (let index = 0; index < 24; index++) {
      const start = performance.now()
      const similar = audio.getAudioSimilarTracks(db, 1, 20)
      ranking.push(performance.now() - start)
      assert.equal(similar.items.length, 20)
    }
    const scanPaths = Array.from({ length: 24 }, (_, i) => {
      const file = join(scratch, `pool-track-${i}.wav`)
      copyFileSync(longFile, file)
      return file
    })
    async function measurePool(parallelism) {
      const isolated = new (require('better-sqlite3'))(':memory:')
      let batchService
      try {
        isolated.exec(audio.schemaV1)
        isolated.exec(audio.schemaV3)
        isolated.exec(
          "INSERT INTO folder (id,name,full_path,is_root_path,import_time) VALUES (1,'Pool','/pool',1,'2026-01-01')"
        )
        const add = isolated.prepare(
          'INSERT INTO song (id,title,audio,folder_id,duration) VALUES (?,?,?,1,90)'
        )
        for (const [index, file] of scanPaths.entries()) add.run(index + 1, `Track ${index}`, file)
        const ready = isolated
          .prepare('SELECT COUNT(features_json) FROM song_audio_features')
          .pluck()
        batchService = audio.startAudioFeatureService(isolated, {
          ffmpegPath,
          workerPath,
          parallelism,
          onError: (error) => errors.push(error)
        })
        const started = performance.now()
        batchService.request(1)
        await until(() => ready.get() === scanPaths.length)
        return +(performance.now() - started).toFixed(1)
      } finally {
        await batchService?.stop()
        isolated.close()
      }
    }
    const serialPool = await measurePool(1)
    const parallelPool = await measurePool(4)
    console.log(
      JSON.stringify(
        {
          pool24SongsMs: {
            serial: serialPool,
            parallel: parallelPool,
            speedup: +(serialPool / parallelPool).toFixed(2)
          },
          dsp60SecondsMs: summarize(extraction),
          bundledDecoderAndWorkerMs: summarize(pipeline),
          mainLoopDelayP95Ms: +(loopDelay.percentile(95) / 1e6).toFixed(2),
          query20000CachedSongsMs: summarize(ranking)
        },
        null,
        2
      )
    )
  }
} finally {
  await service?.stop()
  await worker?.release()
  db.close()
  rmSync(scratch, { recursive: true, force: true })
}
