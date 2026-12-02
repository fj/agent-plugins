import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_SETTINGS, parseConfig, parseConfigText } from '../src/config/config.ts'

test('no config gives the defaults and the harness default model', () => {
  assert.deepEqual(parseConfig(null, 'haiku'), { ...DEFAULT_SETTINGS, models: ['haiku'] })
})

test('every option is read', () => {
  const value = { model: 'anthropic/claude-haiku-5-5', autoTitle: false, instructions: 'Name it.', maxPromptChars: 500, maxTitleChars: 30, maxReplyTokens: 32, timeoutMs: 5000 }

  assert.deepEqual(parseConfig(value, 'haiku'), {
    models: ['anthropic/claude-haiku-5-5'],
    isAutomatic: false,
    instructions: 'Name it.',
    maxPromptChars: 500,
    maxTitleChars: 30,
    maxReplyTokens: 32,
    timeoutMs: 5000,
  })
})

test('model and models accept an ordered fallback list', () => {
  assert.deepEqual(parseConfig({ model: ['claude-haiku-*', ' ', 42, 'auto'] }, 'haiku').models, ['claude-haiku-*', 'auto'])
  assert.deepEqual(parseConfig({ models: ['gemini-*-flash-lite', 'auto'] }, 'haiku').models, ['gemini-*-flash-lite', 'auto'])
  assert.deepEqual(parseConfig({ model: 'anthropic/claude-haiku-5-5', models: ['auto'] }, 'haiku').models, ['anthropic/claude-haiku-5-5'])
})

test('options of the wrong shape fall back to the defaults', () => {
  const value = { model: '  ', models: [' ', 1], autoTitle: 'no', instructions: 3, maxPromptChars: -1, maxTitleChars: 2.5, maxReplyTokens: 0, timeoutMs: '9' }

  assert.deepEqual(parseConfig(value, 'haiku'), { ...DEFAULT_SETTINGS, models: ['haiku'] })
})

test('unreadable config text gives the defaults', () => {
  assert.deepEqual(parseConfigText('{not json', 'haiku'), { ...DEFAULT_SETTINGS, models: ['haiku'] })
})
