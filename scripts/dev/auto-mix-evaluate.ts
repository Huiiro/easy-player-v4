import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import {
  evaluateTransition,
  type TrackBoundaryInput,
  type TransitionPlan,
  type VoiceSpan
} from '../../packages/auto-mix-core/src/index'
import {
  analyzeDsp,
  DSP_FEATURE_VERSION,
  MIN_READABLE_DSP_FEATURE_VERSION,
  withTempoOverride,
  type DspAudioFeatures
} from '../../packages/recommendation-core/src/index'
import {
  audioFileVersion,
  decodeAnalysisAudio,
  decodeAudioWindow
} from '../../src/main/recommendation/audioDecode'
import {
  nativePreviewEnvironment,
  renderOriginalComparisons,
  type Preview
} from './auto-mix-original'

const execute = promisify(execFile)
const WINDOW_SECONDS = 16
const WINDOWS = process.platform === 'win32'
const executable = (name: string): string => (WINDOWS ? name + '.exe' : name)

interface Prior {
  features: DspAudioFeatures | null
  source: 'recommendation-cache' | 'sampled' | 'unavailable'
}

const usage = `Usage: npm run auto-mix:evaluate -- <outgoing audio> <incoming audio> [options]

  --library <player.db>     Read valid recommendation features and BPM corrections
  --max-overlap <seconds>   Maximum overlap, 0-12 seconds (default: 5)
  --vocals <file.json>      Optional vocal intervals in absolute track seconds
  --preview-dir <directory> Render every candidate to WAV with the native engine
  --compare-original       Include the player's native Auto Mix in the WAV comparisons
  --compare-vocals         Also render native Auto Mix with local vocal protection
  --fixed-vocal-timing     In the vocal comparison, preserve both original cue points and overlap
  --engine <path>           Path to auto_mix_test for WAV previews
  --json                    Print the full report and envelopes as JSON
  --help                    Show usage

Set EASY_PLAYER_MIX_FFMPEG or EASY_PLAYER_MIX_FFPROBE to override the tools.`

async function duration(file: string, ffprobe: string): Promise<number> {
  const { stdout } = await execute(
    ffprobe,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=duration:format=duration',
      '-of',
      'json',
      '-i',
      file
    ],
    { timeout: 15_000, windowsHide: true }
  )
  const data = JSON.parse(stdout) as {
    streams?: { duration?: string }[]
    format?: { duration?: string }
  }
  if (!data.streams?.length) throw new Error(`No audio stream in ${file}`)
  for (const raw of [data.streams[0].duration, data.format?.duration]) {
    const seconds = Number(raw)
    if (Number.isFinite(seconds) && seconds > 0) return seconds
  }
  throw new Error(`Cannot determine audio duration for ${file}`)
}

async function readPriors(
  library: string | undefined,
  files: string[]
): Promise<Array<{ features: DspAudioFeatures | null; override: number | null }>> {
  if (!library) return files.map(() => ({ features: null, override: null }))
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(resolve(library), { readOnly: true })
  try {
    const query = db.prepare(`SELECT s.duration, f.file_version, f.feature_version, f.features_json,
        t.bpm AS override FROM song s
      LEFT JOIN song_audio_features f ON f.song_id = s.id
      LEFT JOIN song_recommendation_tempo t ON t.song_id = s.id
      WHERE s.audio = ? ${WINDOWS ? 'COLLATE NOCASE' : ''} AND s.source_id IS NULL AND s.song_status != 0
      ORDER BY s.id`)
    return await Promise.all(
      files.map(async (file) => {
        const rows = query.all(file) as {
          duration: number | null
          file_version: string | null
          feature_version: number | null
          features_json: string | null
          override: number | null
        }[]
        for (const row of rows) {
          if (
            row.feature_version === null ||
            row.feature_version < MIN_READABLE_DSP_FEATURE_VERSION ||
            row.feature_version > DSP_FEATURE_VERSION ||
            !row.features_json ||
            row.file_version !== (await audioFileVersion(file, row.duration))
          )
            continue
          try {
            const features = JSON.parse(row.features_json) as DspAudioFeatures
            if (features?.bandEnergy?.length === 5)
              return { features: withTempoOverride(features, row.override), override: row.override }
          } catch {
            // Let the sampler refresh unavailable cache data for this evaluation.
          }
        }
        return { features: null, override: rows[0]?.override ?? null }
      })
    )
  } finally {
    db.close()
  }
}

async function analyzeTrack(
  file: string,
  ffmpeg: string,
  ffprobe: string,
  outgoing: boolean,
  cached: Awaited<ReturnType<typeof readPriors>>[number],
  vocals?: VoiceSpan[]
): Promise<{ input: TrackBoundaryInput; prior: Prior; duration: number }> {
  const seconds = await duration(file, ffprobe)
  // Use the stream duration for the tail. The actual decoded length determines the local time base.
  const length = Math.min(seconds, WINDOW_SECONDS)
  const offset = outgoing ? Math.max(0, seconds - length) : 0
  const signal = AbortSignal.timeout(60_000)
  const pcm = await decodeAudioWindow(ffmpeg, file, { offset, length }, signal)
  let prior: Prior = { features: cached.features, source: 'recommendation-cache' }
  if (!cached.features) {
    const sampled = analyzeDsp(await decodeAnalysisAudio(ffmpeg, file, seconds, signal), signal)
    prior = sampled
      ? { features: withTempoOverride(sampled, cached.override), source: 'sampled' }
      : { features: null, source: 'unavailable' }
  }
  return { input: { pcm, offset, features: prior.features, vocals }, prior, duration: seconds }
}

async function vocalIntervals(
  file?: string
): Promise<{ outgoing?: VoiceSpan[]; incoming?: VoiceSpan[] }> {
  if (!file) return {}
  const data = JSON.parse(await readFile(resolve(file), 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Invalid vocal intervals')
  for (const key of ['outgoing', 'incoming']) {
    const spans = data[key]
    if (spans === undefined) continue
    if (
      !Array.isArray(spans) ||
      spans.some(
        (span) =>
          !span ||
          !Number.isFinite(span.start) ||
          !Number.isFinite(span.end) ||
          span.start < 0 ||
          span.end <= span.start ||
          !Number.isFinite(span.confidence) ||
          span.confidence < 0 ||
          span.confidence > 1
      )
    ) {
      throw new Error(`Invalid ${key} vocal intervals`)
    }
  }
  return data
}

async function renderPreviews(
  root: string,
  directory: string,
  engine: string,
  tracks: string[],
  plans: TransitionPlan[]
): Promise<Preview[]> {
  if (!existsSync(engine))
    throw new Error(`Build auto_mix_test or specify --engine (missing ${engine})`)
  const destination = resolve(directory)
  await mkdir(destination, { recursive: true })
  const output = await mkdtemp(join(destination, 'auto-mix-'))
  const scratch = await mkdtemp(join(tmpdir(), 'easy-player-mix-'))
  try {
    const manifest = join(scratch, 'plan.txt')
    const files: Preview[] = []
    for (const [index, plan] of plans.entries()) {
      const path = join(output, `${String(index + 1).padStart(2, '0')}-${plan.strategy}.wav`)
      const lines = [
        ...tracks,
        path,
        [plan.overlap, plan.outgoingTrim, plan.incomingStart].join(' '),
        ...plan.gains.map((point) => point.join(' '))
      ]
      await writeFile(manifest, lines.join('\n') + '\n')
      const { stdout } = await execute(engine, ['--preview-plan', 'plan.txt'], {
        cwd: scratch,
        timeout: 45_000,
        windowsHide: true,
        env: nativePreviewEnvironment(root)
      })
      const stats = JSON.parse(stdout.trim()) as Omit<Preview, 'path'>
      files.push({ path, ...stats })
    }
    return files
  } finally {
    await rm(join(scratch, 'plan.txt'), { force: true })
    await rmdir(scratch)
  }
}

export async function run(args: string[], root: string): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      library: { type: 'string' },
      'max-overlap': { type: 'string' },
      vocals: { type: 'string' },
      'preview-dir': { type: 'string' },
      'compare-original': { type: 'boolean' },
      'compare-vocals': { type: 'boolean' },
      'fixed-vocal-timing': { type: 'boolean' },
      engine: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    }
  })
  if (values.help || !args.length) {
    console.log(usage)
    return
  }
  if (positionals.length !== 2)
    throw new Error('Supply the outgoing and incoming audio paths. See --help.')
  if ((values['compare-original'] || values['compare-vocals']) && !values['preview-dir'])
    throw new Error('Native comparisons require --preview-dir')
  if (values['fixed-vocal-timing'] && !values['compare-vocals'])
    throw new Error('--fixed-vocal-timing requires --compare-vocals')
  const tracks = positionals.map((file) => resolve(file))
  const maximum = Number(values['max-overlap'] ?? 5)
  if (!Number.isFinite(maximum) || maximum < 0 || maximum > 12)
    throw new Error('--max-overlap must be between 0 and 12 seconds')
  const projectFfmpeg = join(root, 'build/native-addon', executable('ffmpeg'))
  const ffmpeg =
    process.env.EASY_PLAYER_MIX_FFMPEG ??
    (existsSync(projectFfmpeg) ? projectFfmpeg : executable('ffmpeg'))
  const projectFfprobe = join(root, 'resources/lib/ffmpeg/bin', executable('ffprobe'))
  const ffprobe =
    process.env.EASY_PLAYER_MIX_FFPROBE ??
    (existsSync(projectFfprobe) ? projectFfprobe : executable('ffprobe'))
  const [cached, vocals] = await Promise.all([
    readPriors(values.library, tracks),
    vocalIntervals(values.vocals)
  ])
  const [outgoing, incoming] = await Promise.all([
    analyzeTrack(tracks[0], ffmpeg, ffprobe, true, cached[0], vocals.outgoing),
    analyzeTrack(tracks[1], ffmpeg, ffprobe, false, cached[1], vocals.incoming)
  ])
  const result = evaluateTransition(outgoing.input, incoming.input, maximum)
  const defaultEngines = [
    join(root, 'build/native-tests/Release', executable('auto_mix_test')),
    join(root, 'build/native-tests', executable('auto_mix_test')),
    join(root, 'build/macos-engine-tests', executable('auto_mix_test'))
  ]
  const engine = values.engine
    ? resolve(values.engine)
    : (defaultEngines.find(existsSync) ?? defaultEngines[0])
  const previews = values['preview-dir']
    ? await renderPreviews(
        root,
        values['preview-dir'],
        engine,
        tracks,
        result.ranked.map(({ plan }) => plan)
      )
    : []
  const comparisons =
    previews.length && (values['compare-original'] || values['compare-vocals'])
      ? await renderOriginalComparisons({
          root,
          engine,
          output: dirname(previews[0].path),
          tracks,
          maximum,
          ffmpeg,
          withVocals: values['compare-vocals'] === true,
          fixedTiming: values['fixed-vocal-timing'] === true
        })
      : []
  const report = {
    ...result,
    selectedIndex: result.ranked.indexOf(result.selected),
    tracks: [
      { file: tracks[0], duration: outgoing.duration, ...outgoing.prior },
      { file: tracks[1], duration: incoming.duration, ...incoming.prior }
    ],
    previews,
    comparisons
  }
  if (values.json) {
    console.log(JSON.stringify(report, null, 2))
    return
  }
  console.log(`${tracks[0]} → ${tracks[1]}`)
  console.log(`Feature source: ${outgoing.prior.source} → ${incoming.prior.source}`)
  for (const [name, match] of [
    ['Track', result.trackCompatibility],
    ['Boundary', result.boundaryCompatibility]
  ] as const) {
    if (!match) {
      console.log(`${name} compatibility: unavailable`)
      continue
    }
    console.log(
      `${name} compatibility: ${Math.round(match.score * 100)}/100` +
        ` (rhythm ${Math.round(match.rhythm * 100)}, loudness ${Math.round(match.loudness * 100)},` +
        ` harmony ${match.harmony === null ? 'unknown' : Math.round(match.harmony * 100)})`
    )
  }
  console.log(
    result.selected.risk.vocals === null ? 'Vocal overlap: unknown' : 'Vocal intervals included'
  )
  console.log(
    'Selection: ' +
      result.decision.reason.replaceAll('-', ' ') +
      (result.decision.improvedRisks.length
        ? ' (' + result.decision.improvedRisks.join(', ') + ')'
        : '')
  )
  for (const [index, candidate] of result.ranked.entries()) {
    const { plan, score, reasons } = candidate
    const marker = index === report.selectedIndex ? '*' : ' '
    const label = plan.strategy + (plan.bassReduction ? ' + bass relief' : '')
    console.log(
      `${marker} ${index + 1}. ${label}  ${score.toFixed(1)}/100  ${plan.overlap.toFixed(2)} s` +
        (reasons.length ? `  risks: ${reasons.join(', ')}` : '')
    )
    if (plan.outgoingTrim || plan.incomingStart)
      console.log(
        `    trim ${plan.outgoingTrim.toFixed(2)} s of tail silence, enter at ${plan.incomingStart.toFixed(2)} s`
      )
    if (previews[index])
      console.log(
        `    ${previews[index].path} (${previews[index].guardedFrames} peak-guarded frames)`
      )
  }
  for (const item of comparisons) {
    const label = item.variant === 'native-vocals' ? 'Native Auto Mix + vocals' : 'Native Auto Mix'
    console.log(`${label}  ${item.preview?.path ?? item.unavailable}`)
    if (item.detail) console.log(`    ${item.detail}`)
  }
}
