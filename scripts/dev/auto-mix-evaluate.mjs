import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../../', import.meta.url))
try {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['scripts/dev/auto-mix-evaluate.ts'],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm'
  })
  const url =
    'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
  const { run } = await import(url)
  await run(process.argv.slice(2), root)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
