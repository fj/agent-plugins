import assert from 'node:assert/strict'
import { test } from 'node:test'

import { addCost, roundCost, roundUsd } from '../src/core/cost.ts'
import { localDayKey } from '../src/core/daily.ts'
import { applyRecord, EMPTY_JOURNAL, foldJournal, isJournalRecord, type JournalRecord } from '../src/core/journal.ts'
import { ZERO_TOTALS } from '../src/core/totals.ts'
import { defaultUsageStrategy } from '../src/strategies/usage/default.ts'

const T0 = new Date(2026, 9, 3, 23, 59, 50).getTime()
const NEXT_DAY = new Date(2026, 9, 4, 0, 0, 5).getTime()
const USAGE = { input: 10, cacheRead: 1000, cacheWrite: 90, output: 50 }
const price = defaultUsageStrategy.price

const RUN: JournalRecord[] = [
  { kind: 'prompt', id: 'p1', at: T0 },
  { kind: 'step', id: 's1', at: T0 + 1000, model: 'claude-opus-5-5' },
  { kind: 'message', id: 's1', at: T0 + 1000 },
  { kind: 'tool', id: 't1', at: T0 + 2000 },
  { kind: 'stepEnd', id: 's1', at: T0 + 2500, usage: USAGE },
  { kind: 'toolEnd', id: 't1', at: T0 + 3000 },
  { kind: 'step', id: 's2', at: NEXT_DAY, model: 'claude-opus-5-5' },
  { kind: 'message', id: 's2', at: NEXT_DAY },
  { kind: 'stepEnd', id: 's2', at: NEXT_DAY + 100, usage: USAGE },
  { kind: 'turnEnd', at: NEXT_DAY + 200 },
]

test('replaying a run numbers messages and tools, and records the first reply', () => {
  const { ledger } = foldJournal(RUN, price)

  assert.equal(ledger.prompts.p1?.firstReplyAt, T0 + 1000)
  assert.deepEqual(
    ['s1', 't1', 's2'].map(id => [ledger.marks[id]?.kind, ledger.marks[id]?.seq]),
    [['message', 1], ['tool', 2], ['message', 3]],
  )
  assert.equal(ledger.marks.t1?.endedAt, T0 + 3000)
  assert.equal(ledger.marks.t1?.stepId, 's1')
  assert.equal(ledger.steps.s1?.endedAt, T0 + 2500)
  assert.equal(ledger.marks.s1?.endedAt, T0 + 2500)
  assert.equal(ledger.currentPromptId, undefined)
})

test('replaying splits usage and active time by the local day of each record', () => {
  const { ledger, days } = foldJournal(RUN, price)
  const first = days[localDayKey(T0)]
  const second = days[localDayKey(NEXT_DAY)]

  assert.equal(first?.usage.output, USAGE.output)
  assert.equal(first?.activeMs, 0)
  assert.equal(second?.activeMs, NEXT_DAY + 200 - T0)
  assert.ok((first?.cost.usd ?? 0) > 0)
  assert.equal(ledger.totals.usage.output, 2 * USAGE.output)
  assert.equal(ledger.totals.activeMs, NEXT_DAY + 200 - T0)
})

test('a step can hold several message blocks, numbered in order and ended with the step', () => {
  const { ledger } = foldJournal(
    [
      { kind: 'prompt', id: 'p', at: T0 },
      { kind: 'step', id: 's', at: T0, model: 'claude-opus-5-5' },
      { kind: 'message', id: 's:0', at: T0 + 100 },
      { kind: 'message', id: 's:1', at: T0 + 200 },
      { kind: 'stepEnd', id: 's', at: T0 + 300, usage: USAGE },
      { kind: 'tool', id: 't', at: T0 + 400 },
    ],
    price,
  )

  assert.deepEqual(
    ['s:0', 's:1', 't'].map(id => [ledger.marks[id]?.seq, ledger.marks[id]?.stepId, ledger.marks[id]?.endedAt]),
    [
      [1, 's', T0 + 300],
      [2, 's', T0 + 300],
      [3, 's', undefined],
    ],
  )
  assert.equal(ledger.prompts.p?.firstReplyAt, T0 + 100)
})

test('a step that ends without a message block still counts as the first reply', () => {
  const { ledger } = foldJournal(
    [
      { kind: 'prompt', id: 'p', at: T0 },
      { kind: 'step', id: 's', at: T0 + 100, model: 'claude-opus-5-5' },
      { kind: 'stepEnd', id: 's', at: T0 + 900, usage: USAGE },
    ],
    price,
  )

  assert.equal(ledger.prompts.p?.firstReplyAt, T0 + 900)
  assert.equal(ledger.seq, 0)
})

test('a step that ends without usage closes it and its messages but adds nothing', () => {
  const journal = foldJournal(
    [
      { kind: 'prompt', id: 'p', at: T0 },
      { kind: 'step', id: 's', at: T0, model: 'claude-opus-5-5' },
      { kind: 'message', id: 's:0', at: T0 + 100 },
      { kind: 'stepEnd', id: 's', at: T0 + 300 },
    ],
    price,
  )

  assert.equal(journal.ledger.steps.s?.endedAt, T0 + 300)
  assert.equal(journal.ledger.steps.s?.usage, undefined)
  assert.equal(journal.ledger.marks['s:0']?.endedAt, T0 + 300)
  assert.deepEqual(journal.ledger.totals, ZERO_TOTALS)
  assert.deepEqual(journal.days, {})
})

test('a subagent step adds its priced usage to the totals and the day but no step or mark', () => {
  const { ledger, days } = foldJournal(
    [
      { kind: 'prompt', id: 'p', at: T0 },
      { kind: 'agentStep', at: T0 + 100, model: 'claude-opus-5-5', usage: USAGE },
    ],
    price,
  )
  const cost = price('claude-opus-5-5', USAGE)

  assert.deepEqual(ledger.totals, { usage: USAGE, cost, activeMs: 0 })
  assert.deepEqual(days[localDayKey(T0)], { usage: USAGE, cost, activeMs: 0 })
  assert.deepEqual([ledger.steps, ledger.marks, ledger.seq], [{}, {}, 0])
  assert.ok(isJournalRecord({ kind: 'agentStep', at: 1 }))
})

test('an unknown model prices as a lower bound', () => {
  const journal = foldJournal(
    [
      { kind: 'prompt', id: 'p', at: T0 },
      { kind: 'step', id: 's', at: T0, model: 'gpt-9' },
      { kind: 'stepEnd', id: 's', at: T0, usage: USAGE },
    ],
    price,
  )

  assert.equal(journal.days[localDayKey(T0)]?.cost.isLowerBound, true)
})

test('applying records one at a time matches folding them', () => {
  const stepwise = RUN.reduce((journal, record) => applyRecord(journal, record, price), EMPTY_JOURNAL)

  assert.deepEqual(stepwise, foldJournal(RUN, price))
})

test('recorded step and subagent costs override unknown model lower bounds', () => {
  const stepCost = { usd: 0.42, isLowerBound: false }
  const agentCost = { usd: 0.18, isLowerBound: false }
  const journal = foldJournal(
    [
      { kind: 'prompt', id: 'p', at: T0 },
      { kind: 'step', id: 's', at: T0, model: 'tsdev-jxf-vertex/gemini-4-carbon' },
      { kind: 'stepEnd', id: 's', at: T0 + 100, usage: USAGE, cost: stepCost },
      { kind: 'agentStep', at: T0 + 200, model: 'tsdev-jxf-vertex/gemini-4-carbon', usage: USAGE, cost: agentCost },
    ],
    price,
  )

  assert.deepEqual(journal.ledger.steps.s?.cost, stepCost)
  assert.deepEqual(journal.ledger.totals.cost, { usd: 0.6, isLowerBound: false })
  assert.deepEqual(journal.days[localDayKey(T0)]?.cost, { usd: 0.6, isLowerBound: false })
})

test('recorded costs round to six decimal places across steps, totals, and days', () => {
  assert.equal(roundUsd(0.1234564), 0.123456)
  assert.equal(roundUsd(0.1234565), 0.123457)
  assert.equal(Object.is(roundUsd(-0), 0), true)
  assert.deepEqual(roundCost({ usd: 0.1234567, isLowerBound: true }), { usd: 0.123457, isLowerBound: true })
  assert.deepEqual(addCost({ usd: 0.1, isLowerBound: false }, { usd: 0.2, isLowerBound: false }), {
    usd: 0.3,
    isLowerBound: false,
  })

  const journal = foldJournal(
    [
      { kind: 'prompt', id: 'p', at: T0 },
      { kind: 'step', id: 's', at: T0, model: 'tsdev-jxf-vertex/gemini-4-carbon' },
      { kind: 'stepEnd', id: 's', at: T0 + 100, usage: USAGE, cost: { usd: 0.1000004, isLowerBound: false } },
      { kind: 'agentStep', at: T0 + 200, model: 'tsdev-jxf-vertex/gemini-4-carbon', usage: USAGE, cost: { usd: 0.2000006, isLowerBound: false } },
    ],
    price,
  )

  assert.deepEqual(journal.ledger.steps.s?.cost, { usd: 0.1, isLowerBound: false })
  assert.deepEqual(journal.ledger.totals.cost, { usd: 0.300001, isLowerBound: false })
  assert.deepEqual(journal.days[localDayKey(T0)]?.cost, { usd: 0.300001, isLowerBound: false })
})

test('only well-formed records are recognized', () => {
  assert.ok(isJournalRecord({ kind: 'turnEnd', at: 1 }))
  assert.ok(isJournalRecord({ kind: 'stepEnd', id: 's', at: 1, cost: { usd: 0.5, isLowerBound: false } }))
  assert.equal(isJournalRecord({ kind: 'stepEnd', id: 's', at: 1, cost: { usd: -1, isLowerBound: false } }), false)
  assert.equal(isJournalRecord({ kind: 'stepEnd', id: 's', at: 1, cost: 'bad' }), false)
  assert.equal(isJournalRecord({ kind: 'nope', at: 1 }), false)
  assert.equal(isJournalRecord({ kind: 'prompt' }), false)
  assert.equal(isJournalRecord(undefined), false)
})
