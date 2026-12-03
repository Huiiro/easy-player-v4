import assert from 'node:assert/strict'
import { build } from 'esbuild'

const {
  outputFiles: [bundle]
} = await build({
  entryPoints: ['packages/auto-mix-core/src/index.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm'
})
const { evaluateTransition } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

const rate = 16_000
const sine = (time, frequency) => Math.sin(2 * Math.PI * frequency * time)
const boundary = (seconds, sample, vocals) => ({
  pcm: Float32Array.from({ length: rate * seconds }, (_, frame) => sample(frame / rate)),
  offset: 0,
  vocals
})

const quietTail = boundary(8, (t) => (t < 5 ? 0.4 : 0.025) * sine(t, 330))
const quietIntro = boundary(8, (t) => 0.025 * sine(t, 550))
const quiet = evaluateTransition(quietTail, quietIntro)
assert.equal(quiet.selected.plan.strategy, 'gapless', 'a near tie should preserve the natural join')
assert.equal(quiet.selected.risk.vocals, null, 'missing stems leave vocal activity unknown')
assert.ok(
  quiet.ranked.every(({ plan }) => plan.outgoingTrim === 0),
  'the quiet instrumental tail is audible'
)
assert.equal(quiet.selected.risk.continuity, 0, 'a quiet but continuous join is not a gap')

const fadingOutro = boundary(12, (t) => {
  if (t >= 11) return 0
  return 0.35 * Math.exp(-1.5 * Math.max(0, t - 7)) * sine(t, 330)
})
const risingIntro = boundary(
  12,
  (t) => (0.0002 + 0.23 * (1 - Math.exp(-5 * Math.max(0, t - 0.06)))) * sine(t, 550)
)
const bridged = evaluateTransition(fadingOutro, risingIntro)
const rawJoin = bridged.ranked.find(({ plan }) => plan.strategy === 'gapless')
const longJoins = bridged.ranked.filter(({ plan }) =>
  ['crossfade', 'preserve-tail'].includes(plan.strategy)
)
assert.ok(
  rawJoin.risk.loudness < 0.25,
  'the immediate boundary alone looks quiet and close in level'
)
assert.ok(rawJoin.risk.continuity > 0.8, 'the gap extends well beyond the immediate track boundary')
assert.ok(
  longJoins.every(({ score }) => score > rawJoin.score),
  'long candidates that bridge the valley should rank above the raw join'
)
assert.notEqual(bridged.selected.plan.strategy, 'gapless')

const phrasePause = boundary(8, (t) => (t < 7.9 ? 0.025 * sine(t, 330) : 0))
const brief = evaluateTransition(phrasePause, quietIntro)
assert.equal(brief.ranked.find(({ plan }) => plan.strategy === 'gapless').risk.continuity, 0)

const deep = boundary(8, (t) => 0.5 * sine(t, 55), [{ start: 0, end: 8, confidence: 1 }])
const big = boundary(8, (t) => 0.5 * sine(t, 82.5), [{ start: 0, end: 8, confidence: 1 }])
const dense = evaluateTransition(deep, big)
const long = dense.ranked.find(({ plan }) => plan.strategy === 'crossfade' && !plan.bassReduction)
const bass = dense.ranked.find(({ plan }) => plan.strategy === 'crossfade' && plan.bassReduction)
assert.ok(long.risk.vocals > dense.selected.risk.vocals, 'ranking uses overlapping vocal evidence')
assert.ok(
  bass.risk.lowFrequency < long.risk.lowFrequency,
  'low-band relief reduces estimated bass conflict'
)
assert.notEqual(
  dense.selected.plan.strategy,
  quiet.selected.plan.strategy,
  'the pair affects the decision'
)

const padded = boundary(8, (t) => (t >= 1.2 ? 0.3 * sine(t, 600) : 0))
const silence = evaluateTransition(deep, padded, 0.3)
assert.equal(silence.ranked.find(({ plan }) => plan.strategy === 'gapless').plan.incomingStart, 0)
assert.ok(silence.ranked.find(({ plan }) => plan.strategy === 'short').plan.incomingStart >= 1.1)
assert.ok(silence.ranked.every(({ plan }) => plan.overlap <= 0.3))
assert.deepEqual(
  evaluateTransition(deep, padded, 0).ranked.map(({ plan }) => plan.strategy),
  ['gapless']
)

const beat = (offset) =>
  boundary(12, (t) => {
    const elapsed = t - offset
    const phase = elapsed % 0.5
    const hit = elapsed >= 0 && phase < 0.035 ? 0.5 * Math.exp(-phase * 70) * sine(t, 420) : 0
    return hit + 0.07 * sine(t, 220)
  })
const aligned = evaluateTransition(beat(0.16), beat(0.28))
assert.ok(aligned.outgoing.beat && aligned.incoming.beat, 'local phase requires observed beats')
assert.ok(
  aligned.ranked.some(({ plan }) => plan.strategy === 'beat-aligned'),
  'regular pairs get a beat candidate'
)

for (const { ranked } of [quiet, bridged, brief, dense, silence, aligned]) {
  for (const { plan, score, breakdown, risk } of ranked) {
    assert.ok(Number.isFinite(score) && score >= 0 && score <= 100)
    assert.ok(Math.abs(breakdown.reduce((sum, item) => sum + item.maxDeduction, 0) - 100) < 1e-9)
    assert.ok(
      Math.abs(100 - breakdown.reduce((sum, item) => sum + (item.deduction ?? 0), 0) - score) < 1e-9
    )
    for (const item of breakdown) {
      assert.equal(item.risk, risk[item.factor])
      assert.equal(item.deduction, item.risk === null ? null : item.risk * item.maxDeduction)
    }
    const [a0, b0] = plan.gains[0]
    const [a1, b1] = plan.gains.at(-1)
    assert.ok(a0 === 1 && b0 === 0 && Math.abs(a1) < 1e-9 && b1 === 1)
  }
}
console.log(
  'Auto Mix evaluator: continuity, conservative selection, local rhythm, vocal/bass risk and gain endpoints passed'
)
