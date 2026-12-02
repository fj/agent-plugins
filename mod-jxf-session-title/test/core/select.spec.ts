import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AUTO_MODEL, isFastTier, matchesGlob, selectModel, type ModelCandidate } from '../../src/core/select.ts'

const model = (provider: string, id: string, input?: number, output?: number): ModelCandidate => ({
  provider,
  id,
  ...(input !== undefined && output !== undefined ? { cost: { input, output } } : {}),
})

test('fast-tier detection matches fast model tokens without matching substrings like gemini', () => {
  for (const id of ['claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'haiku', 'gemini-2.5-flash-lite', 'gemini-3.5-flash', 'gpt-5-nano', 'gpt-5.4-mini', 'gpt-4o-mini']) {
    assert.equal(isFastTier(id), true, id)
  }

  for (const id of ['gemini-2.5-pro', 'gemini-4-argon', 'claude-opus-5', 'claude-sonnet-4-6', 'gpt-5.4', 'gpt-6-astra']) {
    assert.equal(isFastTier(id), false, id)
  }
})

test('glob matching matches exact strings and wildcard patterns', () => {
  assert.equal(matchesGlob('claude-haiku-5-5', 'claude-haiku-5-5'), true)
  assert.equal(matchesGlob('claude-haiku-5-5', 'claude-haiku-*'), true)
  assert.equal(matchesGlob('gemini-2.5-flash-lite', 'gemini-*-flash-lite'), true)
  assert.equal(matchesGlob('gpt-5.4', 'gpt-5.4'), true)
  assert.equal(matchesGlob('gpt-5X4', 'gpt-5.4'), false)
  assert.equal(matchesGlob('claude-opus-5', 'claude-haiku-*'), false)
})

test('auto prefers the cheapest fast-tier model on the current provider', () => {
  const available = [
    model('google-vertex', 'gemini-2.5-flash-lite', 0.1, 0.4),
    model('foundry', 'claude-haiku-4-5', 1, 5),
    model('foundry', 'claude-haiku-5-5', 0.1, 0.5),
    model('foundry', 'claude-opus-5', 15, 75),
  ]

  assert.deepEqual(selectModel([AUTO_MODEL], available, { provider: 'foundry', id: 'claude-opus-5' }), {
    isAvailable: true,
    model: { provider: 'foundry', id: 'claude-haiku-5-5' },
  })
})

test('auto falls back to the cheapest fast-tier model on another provider when the current provider has none', () => {
  const available = [
    model('openai', 'gpt-5.4', 2.5, 15),
    model('anthropic', 'claude-haiku-4-5', 1, 5),
    model('google-vertex', 'gemini-2.5-flash-lite', 0.1, 0.4),
    model('google-vertex', 'gemini-2.5-pro', 1.25, 10),
  ]

  assert.deepEqual(selectModel([AUTO_MODEL], available, { provider: 'openai', id: 'gpt-5.4' }), {
    isAvailable: true,
    model: { provider: 'google-vertex', id: 'gemini-2.5-flash-lite' },
  })
})

test('auto falls back to the cheapest available model when no fast-tier model exists', () => {
  const available = [
    model('foundry', 'claude-opus-5', 15, 75),
    model('foundry', 'claude-sonnet-4-6', 3, 15),
    model('openai', 'gpt-5.4', 2.5, 15),
  ]

  assert.deepEqual(selectModel([AUTO_MODEL], available, { provider: 'foundry', id: 'claude-opus-5' }), {
    isAvailable: true,
    model: { provider: 'openai', id: 'gpt-5.4' },
  })
})

test('auto falls back to the current model when no fast-tier model or cost metadata exists', () => {
  const available = [model('openai', 'gpt-5.4'), model('foundry', 'claude-sonnet-4-6'), model('foundry', 'claude-opus-5')]

  assert.deepEqual(selectModel([AUTO_MODEL], available, { provider: 'foundry', id: 'claude-opus-5' }), {
    isAvailable: true,
    model: { provider: 'foundry', id: 'claude-opus-5' },
  })
})

test('auto reports unavailable when no models are available', () => {
  assert.deepEqual(selectModel([AUTO_MODEL], [], { provider: 'foundry', id: 'claude-opus-5' }), {
    isAvailable: false,
    reason: 'no available model for session title',
  })
})

test('an ordered fallback list picks the first spec with an available match', () => {
  const available = [
    model('google-vertex', 'gemini-2.5-flash-lite', 0.1, 0.4),
    model('google-vertex', 'gemini-3.5-flash', 1.5, 9),
  ]

  assert.deepEqual(selectModel(['claude-haiku-*', 'gemini-*-flash-lite', AUTO_MODEL], available, { provider: 'openai', id: 'gpt-5.4' }), {
    isAvailable: true,
    model: { provider: 'google-vertex', id: 'gemini-2.5-flash-lite' },
  })
})

test('a glob spec breaks ties by current provider and cost', () => {
  const available = [
    model('anthropic', 'claude-haiku-5-5', 0.1, 0.5),
    model('foundry', 'claude-haiku-4-5', 1, 5),
    model('foundry', 'claude-haiku-5-5', 0.1, 0.5),
  ]

  assert.deepEqual(selectModel(['claude-haiku-*'], available, { provider: 'foundry', id: 'claude-opus-5' }), {
    isAvailable: true,
    model: { provider: 'foundry', id: 'claude-haiku-5-5' },
  })
})

test('a provider-scoped glob restricts matches to matching providers', () => {
  const available = [
    model('foundry', 'claude-haiku-5-5', 0.1, 0.5),
    model('anthropic', 'claude-haiku-4-5', 1, 5),
  ]

  assert.deepEqual(selectModel(['anthropic/claude-haiku-*'], available, { provider: 'foundry', id: 'claude-opus-5' }), {
    isAvailable: true,
    model: { provider: 'anthropic', id: 'claude-haiku-4-5' },
  })
})

test('a bare exact model id only matches the current provider', () => {
  const available = [model('anthropic', 'claude-haiku-5-5', 0.1, 0.5)]

  assert.deepEqual(selectModel(['claude-haiku-5-5'], available, { provider: 'openai', id: 'gpt-5.4' }), {
    isAvailable: false,
    reason: 'model openai/claude-haiku-5-5 is not available',
  })
})

test('a fallback list with no available models reports all configured specs', () => {
  assert.deepEqual(selectModel(['claude-haiku-*', 'gemini-*-flash-lite'], [], { provider: 'openai', id: 'gpt-5.4' }), {
    isAvailable: false,
    reason: 'none of the configured models (claude-haiku-*, gemini-*-flash-lite) is available',
  })
})
