import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'
import type { AutoMixStemRequest } from '../../src/main/service/autoMixStemService'
import { getStemModelPath, getStemPythonPath } from '../../src/main/utils/pathUtils'

const execute = promisify(execFile)

export interface Preview {
  path: string
  guardedFrames: number
  maxReductionDb: number
  seconds: number
  transitionStartSeconds?: number
  handoffSeconds?: number
}

export interface OriginalComparison {
  variant: 'native' | 'native-vocals'
  fixedTiming?: boolean
  preview?: Preview & {
    transitionStartSeconds: number
    handoffSeconds: number
    incomingStart: number
    outgoingTrim: number
    vocals: boolean
    mode: 'auto' | 'fixed' | 'gapless'
  }
  unavailable?: 'missing-runtime' | 'no-stem-region' | 'failed'
  detail?: string
}

export function nativePreviewEnvironment(root: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: join(root, 'build/native-addon') + delimiter + (process.env.PATH ?? '')
  }
}

interface StemResult {
  ok: boolean
  error?: string
  outVocals: string
  inVocals: string
  cueStartFrame: number
  outStartFrame: number
}

function confinedFile(directory: string, path: string): boolean {
  if (typeof path !== 'string' || !isAbsolute(path) || /[\r\n\0]/.test(path)) return false
  const name = relative(directory, path)
  return Boolean(name) && !isAbsolute(name) && name.split(/[\\/]/)[0] !== '..'
}

export async function renderOriginalComparisons(options: {
  root: string
  engine: string
  output: string
  tracks: string[]
  maximum: number
  ffmpeg: string
  withVocals: boolean
  fixedTiming: boolean
}): Promise<OriginalComparison[]> {
  const { root, engine, output, tracks, maximum, ffmpeg, withVocals, fixedTiming } = options
  const scratch = await mkdtemp(join(tmpdir(), 'easy-player-original-mix-'))
  const manifest = join(scratch, 'preview.txt')
  const requestFile = join(scratch, 'request.json')
  const env = nativePreviewEnvironment(root)
  const native = async (
    command: '--preview-original' | '--request-original-stems',
    path: string,
    stems: readonly (string | number)[] = [],
    fixed = false
  ): Promise<string> => {
    await writeFile(
      manifest,
      [...tracks, path, Math.round(maximum * 1000), ...stems].join('\n') + '\n'
    )
    const { stdout } = await execute(
      engine,
      [fixed ? command + '-fixed' : command, 'preview.txt'],
      {
        cwd: scratch,
        env,
        timeout: 30_000,
        windowsHide: true
      }
    )
    return stdout
  }
  const render = async (
    variant: OriginalComparison['variant'],
    stems?: readonly (string | number)[]
  ): Promise<OriginalComparison> => {
    const fixed = variant === 'native-vocals' && fixedTiming
    const path = join(
      output,
      variant === 'native'
        ? 'native-auto-mix.wav'
        : fixed
          ? 'native-auto-mix-vocals-fixed.wav'
          : 'native-auto-mix-vocals.wav'
    )
    const stats = JSON.parse(await native('--preview-original', path, stems, fixed)) as Omit<
      NonNullable<OriginalComparison['preview']>,
      'path'
    >
    if (stats.vocals !== (variant === 'native-vocals'))
      throw new Error('The native render did not use the requested vocal mode')
    return { variant, fixedTiming: fixed, preview: { ...stats, path } }
  }
  const failure = (variant: OriginalComparison['variant'], error: unknown): OriginalComparison => ({
    variant,
    fixedTiming: variant === 'native-vocals' && fixedTiming,
    unavailable: 'failed',
    detail: (error instanceof Error ? error.message : String(error)).slice(-500)
  })
  try {
    const original = await render('native').catch((error) => failure('native', error))
    if (!withVocals) return [original]
    const python = getStemPythonPath()
    const models = getStemModelPath()
    if (!existsSync(python) || !existsSync(models)) {
      return [original, { variant: 'native-vocals', fixedTiming, unavailable: 'missing-runtime' }]
    }
    if (!original.preview) {
      return [original, { variant: 'native-vocals', fixedTiming, unavailable: 'no-stem-region' }]
    }
    try {
      const request = JSON.parse(
        await native('--request-original-stems', '-', [], fixedTiming)
      ) as AutoMixStemRequest
      if (request.fadeFrames <= 0) {
        return [original, { variant: 'native-vocals', fixedTiming, unavailable: 'no-stem-region' }]
      }
      const cache = join(root, 'build', 'mix-stem-cache')
      await writeFile(requestFile, JSON.stringify({ ...request, fixedTiming }))
      const { stdout } = await execute(
        python,
        [
          '-I',
          '-B',
          '-X',
          'utf8',
          '-u',
          join(root, 'resources', 'auto-mix', 'stem_worker.py'),
          '--cache',
          cache,
          '--ffmpeg',
          process.env.EASY_PLAYER_STEM_FFMPEG || ffmpeg,
          '--model-repo',
          models,
          '--request',
          requestFile
        ],
        { cwd: scratch, env, timeout: 180_000, windowsHide: true }
      )
      const result = JSON.parse(stdout.trim()) as StemResult
      if (!result.ok) throw new Error(result.error || 'Vocal separation failed')
      if (
        !confinedFile(cache, result.outVocals) ||
        !confinedFile(cache, result.inVocals) ||
        !Number.isSafeInteger(result.cueStartFrame) ||
        !Number.isSafeInteger(result.outStartFrame)
      )
        throw new Error('Invalid vocal separation result')
      const withStems = await render('native-vocals', [
        result.outVocals,
        result.inVocals,
        [
          result.cueStartFrame,
          result.outStartFrame,
          request.fadeFrames,
          request.outStartFrame,
          request.inStartFrame
        ].join(' ')
      ])
      if (fixedTiming && withStems.preview) {
        const geometry = [
          'transitionStartSeconds',
          'handoffSeconds',
          'incomingStart',
          'outgoingTrim'
        ] as const
        const base = original.preview
        const compared = withStems.preview
        if (geometry.some((field) => Math.abs(compared[field] - base[field]) > 0.001))
          throw new Error('The fixed-timing vocal preview did not match the original cue points')
      }
      return [original, withStems]
    } catch (error) {
      return [original, failure('native-vocals', error)]
    }
  } finally {
    await rm(manifest, { force: true })
    await rm(requestFile, { force: true })
    await rmdir(scratch)
  }
}
