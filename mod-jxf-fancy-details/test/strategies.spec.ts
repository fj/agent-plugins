import assert from 'node:assert/strict'
import { test } from 'node:test'

import { lineText } from '../src/render/segment.ts'
import { anthropicSubscriptionStrategy } from '../src/strategies/subscription/anthropic.ts'
import { subscriptionStrategy } from '../src/strategies/subscription/index.ts'
import { nullSubscriptionStrategy } from '../src/strategies/subscription/null.ts'
import { defaultUsageStrategy } from '../src/strategies/usage/default.ts'
import { usageStrategy } from '../src/strategies/usage/index.ts'
import { canonicalModel, hasKnownRates, priceWithRates } from '../src/strategies/usage/pricing.ts'

const MTOK = 1_000_000

test('canonicalModel strips context, provider, version and date decorations', () => {
  assert.equal(canonicalModel('claude-opus-5-5[1m]'), 'claude-opus-5-5')
  assert.equal(canonicalModel('us.anthropic.claude-sonnet-5'), 'claude-sonnet-5')
  assert.equal(canonicalModel('anthropic/claude-haiku-4-5'), 'claude-haiku-4-5')
  assert.equal(canonicalModel('claude-haiku-4-5-20251001'), 'claude-haiku-4-5')
  assert.equal(canonicalModel('claude-opus-4-6@20260101'), 'claude-opus-4-6')
})

test('default pricing charges each token class at its public rate', () => {
  const cost = defaultUsageStrategy.price('claude-opus-5-5', {
    input: MTOK,
    cacheWrite: MTOK,
    cacheRead: MTOK,
    output: MTOK,
  })

  assert.equal(cost.isLowerBound, false)
  assert.ok(Math.abs(cost.usd - (4 + 5 + 0.2 + 20)) < 1e-9)
})

test('priceWithRates rounds calculated cost to six decimal places', () => {
  const rates = { input: 0.25, output: 0, cacheRead: 0, cacheWrite: 0 }

  assert.deepEqual(priceWithRates(rates, { input: 1, cacheWrite: 0, cacheRead: 0, output: 0 }), {
    usd: 0,
    isLowerBound: false,
  })
  assert.deepEqual(priceWithRates(rates, { input: 3, cacheWrite: 0, cacheRead: 0, output: 0 }), {
    usd: 0.000001,
    isLowerBound: false,
  })
  assert.deepEqual(priceWithRates(rates, { input: 493_827, cacheWrite: 0, cacheRead: 0, output: 0 }), {
    usd: 0.123457,
    isLowerBound: false,
  })
})

test('default pricing marks an unknown model as a lower bound', () => {
  const cost = defaultUsageStrategy.price('gpt-9', { input: MTOK, cacheWrite: 0, cacheRead: 0, output: 0 })

  assert.deepEqual(cost, { usd: 0, isLowerBound: true })
})

const STEP = { input: 400, cacheWrite: 15_000, cacheRead: 61_100, output: 3_200 }
const SESSION = { input: 1000, cacheWrite: 30_000, cacheRead: 60_800, output: 12_000 }
const CACHED = { showsCachedInput: true }
const UNCACHED = { showsCachedInput: false }

test('default token line splits step input into new and cached input when asked', () => {
  assert.equal(
    lineText(defaultUsageStrategy.stepTokens(STEP, SESSION, CACHED)),
    '↑ (Δ15.4k + ⟲61.1k) / Σ91.8k · ↓ Δ3.2k / Σ12.0k',
  )
})

test('default token line shows step input as one count otherwise', () => {
  assert.equal(lineText(defaultUsageStrategy.stepTokens(STEP, SESSION, UNCACHED)), '↑ Δ76.5k / Σ91.8k · ↓ Δ3.2k / Σ12.0k')
})

test('default totals split input into new and cached input only when asked', () => {
  assert.equal(lineText(defaultUsageStrategy.totalTokens(SESSION, CACHED)), '↑(Δ31.0k + ⟲ 60.8k)/91.8k ↓12.0k')
  assert.equal(lineText(defaultUsageStrategy.totalTokens(SESSION, UNCACHED)), '↑91.8k ↓12.0k')
})

test('default cost line marks lower bounds with +', () => {
  const line = defaultUsageStrategy.stepCost({ usd: 0.06, isLowerBound: true }, { usd: 1.234, isLowerBound: true })

  assert.equal(lineText(line), 'Δ$0.060+ / Σ$1.234+')
})

test('unknown strategy names fall back to the defaults', () => {
  assert.equal(usageStrategy('nope').name, 'default')
  assert.equal(subscriptionStrategy('nope').name, 'null')
  assert.equal(subscriptionStrategy('anthropic').name, 'anthropic')
})

test('anthropic strategy prefers host windows', () => {
  const windows = [{ kind: 'five_hour', percentUsed: 42 }]

  assert.deepEqual(anthropicSubscriptionStrategy.read({ windows, headers: {} }), { windows, isUsingOverage: false })
})

test('anthropic strategy reads unified rate-limit headers', () => {
  const read = anthropicSubscriptionStrategy.read({
    headers: {
      'Anthropic-Ratelimit-Unified-5h-Utilization': '0.42',
      'anthropic-ratelimit-unified-5h-reset': '1800000000',
      'anthropic-ratelimit-unified-status': 'allowed',
    },
  })

  assert.deepEqual(read, {
    windows: [{ kind: '5h', percentUsed: 42, resetsAt: new Date(1800000000 * 1000).toISOString() }],
    isUsingOverage: false,
  })
})

const REJECTED_5H = {
  'anthropic-ratelimit-unified-5h-utilization': '1.0',
  'anthropic-ratelimit-unified-7d-utilization': '0.6',
  'anthropic-ratelimit-unified-status': 'rejected',
}

test('anthropic strategy reads nothing off a subscription', () => {
  assert.equal(anthropicSubscriptionStrategy.read({ windows: [], headers: { 'content-type': 'x' } }), null)
})

test('anthropic strategy reads extra usage off a rejected status that overage still serves', () => {
  for (const overage of ['allowed', 'allowed_warning']) {
    const headers = { ...REJECTED_5H, 'anthropic-ratelimit-unified-overage-status': overage }

    assert.equal(anthropicSubscriptionStrategy.read({ headers })?.isUsingOverage, true, overage)
  }
})

test('anthropic strategy reads no extra usage while the plan allows or overage refuses', () => {
  const allowed = { ...REJECTED_5H, 'anthropic-ratelimit-unified-status': 'allowed' }
  const refused = { ...REJECTED_5H, 'anthropic-ratelimit-unified-overage-status': 'rejected' }

  assert.equal(anthropicSubscriptionStrategy.read({ headers: allowed })?.isUsingOverage, false)
  assert.equal(anthropicSubscriptionStrategy.read({ headers: refused })?.isUsingOverage, false)
})

test('anthropic strategy reads no extra usage off a rejected status with no overage status', () => {
  assert.equal(anthropicSubscriptionStrategy.read({ headers: REJECTED_5H })?.isUsingOverage, false)
})

test('anthropic strategy reads the overage headers in any letter case', () => {
  const headers = {
    'anthropic-ratelimit-unified-5h-utilization': '1.0',
    'Anthropic-Ratelimit-Unified-Status': 'rejected',
    'Anthropic-Ratelimit-Unified-Overage-Status': 'allowed',
  }

  assert.equal(anthropicSubscriptionStrategy.read({ headers })?.isUsingOverage, true)
})

test('anthropic strategy takes extra usage from host windows over the headers', () => {
  const headers = { ...REJECTED_5H, 'anthropic-ratelimit-unified-overage-status': 'allowed' }
  const windows = [{ kind: 'five_hour', percentUsed: 42 }]

  assert.equal(anthropicSubscriptionStrategy.read({ windows, headers })?.isUsingOverage, false)
})

test('anthropic strategy reads extra usage off a full plan-wide host window only', () => {
  const read = (kind: string, percentUsed: number) =>
    anthropicSubscriptionStrategy.read({ windows: [{ kind, percentUsed }] })?.isUsingOverage

  assert.equal(read('five_hour', 100), true)
  assert.equal(read('seven_day', 100.5), true)
  assert.equal(read('five_hour', 99.9), false)
  assert.equal(read('seven_day_opus', 100), false)
})

test('anthropic strategy renders a labeled meter per window', () => {
  const line = anthropicSubscriptionStrategy.render({
    windows: [
      { kind: 'five_hour', percentUsed: 50 },
      { kind: 'seven_day', percentUsed: 12.6 },
    ],
    isUsingOverage: false,
  })

  assert.equal(lineText(line), '5h ▕████    ▏ 50%  7d ▕█       ▏ 13%')
})

test('anthropic strategy marks the full plan windows while extra usage is on', () => {
  const windows = [
    { kind: 'five_hour', percentUsed: 100 },
    { kind: 'seven_day', percentUsed: 60 },
  ]
  const line = anthropicSubscriptionStrategy.render({ windows, isUsingOverage: true })

  assert.equal(lineText(line), '5h ▕████████▏ 100% (!)  7d ▕████▊   ▏ 60%')
  assert.deepEqual(
    line.filter(part => part.role === 'overage').map(part => part.text),
    [' (!)'],
  )
})

test('anthropic strategy marks every plan window when extra usage is on but none reads full', () => {
  const windows = [
    { kind: 'five_hour', percentUsed: 99 },
    { kind: 'seven_day', percentUsed: 60 },
    { kind: 'seven_day_opus', percentUsed: 10 },
  ]
  const line = anthropicSubscriptionStrategy.render({ windows, isUsingOverage: true })

  assert.equal(lineText(line), '5h ▕███████▉▏ 99% (!)  7d ▕████▊   ▏ 60% (!)  7d opus ▕▊       ▏ 10%')
})

test('null strategy reads and renders nothing', () => {
  assert.equal(nullSubscriptionStrategy.read({ windows: [{ kind: 'five_hour', percentUsed: 1 }] }), null)
  assert.deepEqual(nullSubscriptionStrategy.render({ windows: [], isUsingOverage: false }), [])
})

test('a non-Anthropic model behind a provider prefix is still a lower bound', () => {
  const cost = defaultUsageStrategy.price('openrouter/gpt-5', { input: MTOK, cacheWrite: 0, cacheRead: 0, output: 0 })

  assert.equal(canonicalModel('openrouter/gpt-5'), 'gpt-5')
  assert.equal(cost.isLowerBound, true)
})

test('priceWithRates honors explicit cacheWrite rate and highest matching input tier', () => {
  const rates = {
    input: 2,
    output: 10,
    cacheRead: 0.2,
    cacheWrite: 0,
    tiers: [
      { inputTokensAbove: 100_000, input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0 },
      { inputTokensAbove: 200_000, input: 4, output: 20, cacheRead: 0.4, cacheWrite: 0 },
    ],
  }
  const base = priceWithRates(rates, { input: 50_000, cacheWrite: 50_000, cacheRead: 0, output: 100_000 })
  const high = priceWithRates(rates, { input: 100_000, cacheWrite: 0, cacheRead: 150_000, output: 100_000 })

  assert.deepEqual(base, { usd: 1.1, isLowerBound: false })
  assert.ok(Math.abs(high.usd - (0.4 + 0.06 + 2)) < 1e-9)
  assert.equal(high.isLowerBound, false)
})

test('hasKnownRates distinguishes priced rates from zero placeholders', () => {
  assert.equal(hasKnownRates(undefined), false)
  assert.equal(hasKnownRates({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }), false)
  assert.equal(hasKnownRates({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 }), true)
  assert.equal(
    hasKnownRates({
      input: 0,
      output: 0,
      cacheRead: 0,
      tiers: [{ inputTokensAbove: 0, input: 1, output: 5, cacheRead: 0.1 }],
    }),
    true,
  )
})
