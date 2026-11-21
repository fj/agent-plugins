import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { COUNTDOWN_MS, CUSTOM_TYPE, FRAME_MS, MAX_PERSIST_POLLS, modJxfFancyDetails, PERSIST_POLL_MS } from '../../../src/adapters/pi/extension.ts'
import { paintTimer } from '../../../src/adapters/pi/paint.ts'
import type { ToolRow } from '../../../src/adapters/pi/tool-rows.ts'
import type { FancyConfig } from '../../../src/config/config.ts'
import { ZERO_TOTALS } from '../../../src/core/totals.ts'
import { fakeCtx, fakePi, fakeTui, footerData, measure, memoryStore, plain, type CtxOptions, type FakeEntry } from './fakes.ts'

const T0 = new Date(2026, 9, 3, 4, 20, 37).getTime()
const WIDTH = 200
const POLL_MS = 30_000
const USAGE = { input: 400, cacheWrite: 15_000, cacheRead: 61_100, output: 3_200 }
const RATE_LIMIT_HEADERS = {
  'anthropic-ratelimit-unified-5h-utilization': '0.42',
  'anthropic-ratelimit-unified-5h-reset': '1790000000',
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }))
afterEach(() => mock.timers.reset())

class FakeToolRow {
  toolCallId: string
  constructor(id: string) {
    this.toolCallId = id
  }
  render(_width: number) {
    return ['', 'tool box']
  }
}

type SetupOptions = CtxOptions & {
  branch?: FakeEntry[]
  others?: number
  config?: FancyConfig
  env?: Record<string, string>
}

function setup(options: SetupOptions = {}) {
  let clock = T0
  let ids = 0
  const pi = fakePi()
  const { ctx, widgets, footer, setContext } = fakeCtx(pi.branch, options)
  const others = options.others === undefined ? [] : [{ ...ZERO_TOTALS, cost: { usd: options.others, isLowerBound: false } }]
  const { store, writes } = memoryStore(others)
  const tui = fakeTui()

  pi.branch.push(...(options.branch ?? []))
  modJxfFancyDetails({
    measure,
    store,
    home: '/home/j',
    configPath: '/nowhere/mod-jxf-fancy-details.json',
    toolRows: FakeToolRow.prototype,
    readConfig: () => options.config ?? {},
    now: () => clock,
    env: options.env ?? {},
    newId: () => `id${(ids += 1)}`,
  })(pi.api)

  const emit = (name: string, event: object = {}) => pi.emit(name, event, ctx)
  const advance = (ms: number) => {
    clock += ms
    mock.timers.tick(ms)
  }
  const attachFooter = (data = footerData()) => footer()?.(tui, {}, data)
  const paintedFooter = (data = footerData()) => attachFooter(data)?.render(WIDTH)
  const footerLines = (data = footerData()) => paintedFooter(data)?.map(plain)
  const ours = () => pi.branch.filter(entry => entry.customType === CUSTOM_TYPE)
  const shown = (entry: FakeEntry) => plain(pi.render(entry, WIDTH)?.join('\n') ?? '')

  return { pi, ctx, widgets, attachFooter, footerLines, paintedFooter, writes, tui, emit, advance, ours, shown, setContext }
}

async function submit(s: ReturnType<typeof setup>, text = 'hello') {
  const message = { role: 'user', content: text, timestamp: T0 }

  await s.emit('agent_start')
  await s.emit('message_start', { message })
  await s.emit('message_end', { message })
  s.pi.branch.push({ type: 'message', message })
  s.advance(0)

  return message
}

test('the prompt timer is recorded after the user message persists and runs until the first reply', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await submit(s)

  const [prompt] = s.ours()

  assert.equal(s.pi.branch.indexOf(prompt!) > s.pi.branch.findIndex(entry => entry.type === 'message'), true)
  s.advance(2300)
  assert.equal(s.shown(prompt!), '\n {2026-10-03 04:20:37 Δ 2.3s}')
  assert.match(s.pi.render(prompt!, WIDTH)?.[1] ?? '', /\x1b\[38;2;/)

  await s.emit('message_start', { message: { role: 'assistant', model: 'claude-opus-5-5' } })
  s.advance(5000)
  assert.equal(s.shown(prompt!), '\n {2026-10-03 04:20:37 Δ 2.3s}')
  assert.deepEqual(s.pi.render(prompt!, WIDTH), ['', ' \x1b[38;2;138;138;138m{2026-10-03 04:20:37 Δ 2.3s}\x1b[39m'])
})

test('a prompt record waits for the user message, but never past the next record', async () => {
  const s = setup()
  const message = { role: 'user', content: 'x', timestamp: T0 }

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('message_end', { message })
  s.advance(PERSIST_POLL_MS)
  assert.equal(s.ours().length, 0)

  await s.emit('message_start', { message: { role: 'assistant', model: 'm' } })
  assert.deepEqual(
    s.ours().map(entry => (entry.data as { kind: string }).kind),
    ['prompt', 'step', 'message'],
  )
})

test('the message prefix shows one input count when cached input is off', async () => {
  const s = setup({ config: { showCachedInput: false } })

  await s.emit('session_start', { reason: 'startup' })
  await submit(s)
  await s.emit('message_start', { message: { role: 'assistant', model: 'claude-opus-5-5' } })
  const step = s.ours().find(entry => (entry.data as { kind: string }).kind === 'step')!

  await s.emit('message_end', { message: { role: 'assistant', model: 'claude-opus-5-5', usage: USAGE } })
  assert.match(s.shown(step), /\{turn 1\.1: ↑ Δ76\.5k \/ Σ76\.5k · ↓ Δ3\.2k \/ Σ3\.2k\}/)
})

test('the message prefix fills in tokens and cost when the step ends, and tools get live timers', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await submit(s)
  await s.emit('message_start', { message: { role: 'assistant', model: 'claude-opus-5-5' } })
  const step = s.ours().find(entry => (entry.data as { kind: string }).kind === 'step')!

  s.advance(1500)
  assert.equal(s.shown(step), '\n {2026-10-03 04:20:37 Δ 1.5s} {turn 1.1: ⋯}')
  const streamingTimer = paintTimer({ text: '{2026-10-03 04:20:37 Δ 1.5s}', isLive: true }, T0 + 1500)
  assert.ok(s.pi.render(step, WIDTH)?.[1]?.startsWith(` ${streamingTimer} `))

  await s.emit('message_end', { message: { role: 'assistant', model: 'claude-opus-5-5', usage: USAGE } })
  assert.match(s.shown(step), /\{turn 1\.1: ↑ \(Δ15\.4k \+ ⟲61\.1k\) \/ Σ76\.5k · ↓ Δ3\.2k \/ Σ3\.2k\} \{Δ\$0\.\d{3} \/ Σ\$0\.\d{3}\}$/)
  assert.ok(!s.pi.render(step, WIDTH)?.[1]?.startsWith(` ${streamingTimer}`))

  const row = new FakeToolRow('call-1') as ToolRow

  assert.deepEqual(row.render(WIDTH), ['', 'tool box'])
  await s.emit('tool_execution_start', { toolCallId: 'call-1', toolName: 'bash', args: {} })
  s.advance(700)
  assert.equal(plain(row.render(WIDTH)[1] ?? ''), ' {2026-10-03 04:20:38 Δ 0.7s} {turn 1.2}')
  await s.emit('tool_execution_end', { toolCallId: 'call-1', toolName: 'bash', result: {}, isError: false })
  s.advance(9000)
  assert.equal(plain(row.render(WIDTH)[1] ?? ''), ' {2026-10-03 04:20:38 Δ 0.7s} {turn 1.2}')

  await s.emit('tool_execution_start', { toolCallId: 'call-1/1', toolName: 'read', args: {} })
  assert.equal(s.ours().filter(entry => (entry.data as { id?: string }).id === 'call-1/1').length, 0)
})

test('a step that never ends stops shimmering when the run settles', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await submit(s)
  await s.emit('message_start', { message: { role: 'assistant', model: 'claude-opus-5-5' } })
  const step = s.ours().find(entry => (entry.data as { kind: string }).kind === 'step')!
  const streamingTimer = paintTimer({ text: '{2026-10-03 04:20:37 Δ 0.0s}', isLive: true }, T0)

  assert.ok(s.pi.render(step, WIDTH)?.[1]?.startsWith(` ${streamingTimer} `))
  await s.emit('agent_settled')
  assert.ok(!s.pi.render(step, WIDTH)?.[1]?.startsWith(` ${streamingTimer}`))
})

test('settling a run records the active time, writes today, and stops the frame timer', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  s.footerLines()
  await submit(s)
  await s.emit('message_start', { message: { role: 'assistant', model: 'claude-opus-5-5' } })
  await s.emit('message_end', { message: { role: 'assistant', model: 'claude-opus-5-5', usage: USAGE } })

  const before = s.tui.renders()

  s.advance(FRAME_MS * 3)
  assert.equal(s.tui.renders() - before, 3)

  s.advance(4000)
  await s.emit('agent_settled')
  s.advance(FRAME_MS * 2)
  const settled = s.tui.renders()

  s.advance(FRAME_MS * 10)
  assert.equal(s.tui.renders(), settled)
  assert.equal((s.ours().at(-1)?.data as { kind: string }).kind, 'turnEnd')
  assert.equal(s.writes.at(-1)?.key, 'pi-sess-1')
  assert.equal(s.writes.at(-1)?.totals.activeMs, 4000 + FRAME_MS * 3)
})

test('the footer shows model, path, session, quota and today across sessions, right-aligned', async () => {
  const s = setup({ others: 10 })

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })

  const [head, session, today, quota, ...rest] = s.footerLines(footerData({ lens: 'lens ok' }))!

  assert.deepEqual(rest, [])
  assert.ok([head, session, today, quota].every(line => [...line!].length === WIDTH))
  assert.match(head!, /^lens ok +anthropic\/claude-opus-5-5 · ~\/src\/projects\/demo · \ue0a0 main$/)
  assert.match(session!, /^ +session \$0\.000 ↑\(Δ0 \+ ⟲ 0\)\/0 ↓0$/)
  assert.match(today!, /^ +today \$10\.000 ↑\(Δ0 \+ ⟲ 0\)\/0 ↓0$/)
  assert.match(quota!, /^ +5h ▕.*▏ 42%$/)
})
test('the footer head leaves out the branch outside a git repository', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })

  const [head] = s.footerLines(footerData({}, null))!

  assert.match(head!, /^ +anthropic\/claude-opus-5-5 · ~\/src\/projects\/demo$/)
})

const MODIFIED_AHEAD = '# branch.ab +2 -0\n1 .M N... 100644 100644 100644 0000 0000 a.ts\n'
const UNTRACKED = '? b.ts\n'

test('footer head shows git status symbols in brackets after branch', async () => {
  const s = setup()

  s.pi.setPorcelain(MODIFIED_AHEAD)
  await s.emit('session_start', { reason: 'startup' })

  const [head] = s.footerLines()!

  assert.match(head!, / · \ue0a0 main \[!⟨1⟩⇡⟨2⟩\]$/)
  assert.deepEqual(s.pi.execs, [
    { command: 'git', args: ['status', '--porcelain=v2', '--branch', '--show-stash'], cwd: '/home/j/src/projects/demo', timeout: 2000 },
  ])
})

test('footer head drops stale git status once git fails', async () => {
  const s = setup()

  s.pi.setPorcelain(UNTRACKED)
  await s.emit('session_start', { reason: 'startup' })
  assert.match(s.footerLines()![0]!, /\[\?⟨1⟩\]$/)

  s.pi.setPorcelain(null)
  await s.emit('agent_settled')
  assert.match(s.footerLines()![0]!, / main$/)
})

test('footer head leaves out brackets for clean tree', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  assert.match(s.footerLines()![0]!, / · \ue0a0 main$/)
})

test('footer git status follows tool end, settled agent and refresh tick', async () => {
  const s = setup()
  const head = () => s.footerLines()![0]!

  await s.emit('session_start', { reason: 'startup' })

  s.pi.setPorcelain(UNTRACKED)
  await s.emit('tool_execution_end', { toolCallId: 'tool-1' })
  await new Promise(setImmediate)
  assert.match(head(), /\[\?⟨1⟩\]$/)

  s.pi.setPorcelain(MODIFIED_AHEAD)
  await s.emit('agent_settled')
  assert.match(head(), /\[!⟨1⟩⇡⟨2⟩\]$/)

  s.pi.setPorcelain('')
  s.advance(POLL_MS)
  await new Promise(setImmediate)
  assert.match(head(), / main$/)
})

const HANG_LIMIT_MS = 1000

test('tool end does not wait for slow git status', { timeout: HANG_LIMIT_MS }, async t => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  s.pi.setPorcelain(UNTRACKED)
  const release = s.pi.holdNextExec()
  t.after(async () => {
    release()
    await s.emit('session_shutdown', { reason: 'quit' })
  })

  await s.emit('tool_execution_end', { toolCallId: 'tool-1' })
  assert.match(s.footerLines()![0]!, / main$/)

  release()
  await new Promise(setImmediate)
  assert.match(s.footerLines()![0]!, /\[\?⟨1⟩\]$/)
})

test('slow older git status does not overwrite newer one', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  s.pi.setPorcelain(UNTRACKED)
  const release = s.pi.holdNextExec()
  s.advance(POLL_MS)

  s.pi.setPorcelain(MODIFIED_AHEAD)
  await s.emit('agent_settled')
  release()
  await new Promise(setImmediate)
  assert.match(s.footerLines()![0]!, /\[!⟨1⟩⇡⟨2⟩\]$/)
})

test('footer git status skips git outside tui mode', async () => {
  const s = setup({ mode: 'print' })

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('tool_execution_end', { toolCallId: 'tool-1' })

  assert.deepEqual(s.pi.execs, [])
})

test('the footer head names the provider before the model', async () => {
  const s = setup({ provider: 'claude-bridge' })

  await s.emit('session_start', { reason: 'startup' })

  const [head] = s.footerLines(footerData({}, null))!

  assert.match(head!, /^ +claude-bridge\/claude-opus-5-5 · /)
})

test('the footer head shows the thinking level after a reasoning model', async () => {
  const s = setup({ reasoning: true })

  s.pi.setThinkingLevel('high')
  await s.emit('session_start', { reason: 'startup' })

  const [head] = s.footerLines(footerData({}, null))!

  assert.match(head!, /^ +anthropic\/claude-opus-5-5 \(high\) · /)
})

test('the footer head redraws with the new thinking level when it changes', async () => {
  const s = setup({ reasoning: true })

  await s.emit('session_start', { reason: 'startup' })
  s.footerLines()
  const renders = s.tui.renders()
  s.pi.setThinkingLevel('low')
  await s.emit('thinking_level_select', { level: 'low', previousLevel: 'off' })

  assert.equal(s.tui.renders(), renders + 1)
  assert.match(s.footerLines()![0]!, /claude-opus-5-5 \(low\) · /)
})

test('the footer head leaves out the thinking level for a model without reasoning', async () => {
  const s = setup({ reasoning: false })

  s.pi.setThinkingLevel('high')
  await s.emit('session_start', { reason: 'startup' })

  const [head] = s.footerLines(footerData({}, null))!

  assert.match(head!, /^ +anthropic\/claude-opus-5-5 · /)
})

const PROMPT_CACHE = { short: 300, long: 3600 }

async function startCached(s: ReturnType<typeof setup>) {
  await s.emit('session_start', { reason: 'startup' })
  await step(s, USAGE)
}

async function step(s: ReturnType<typeof setup>, usage: typeof USAGE) {
  await submit(s)
  await s.emit('message_start', { message: { role: 'assistant', model: 'claude-opus-5-5' } })
  await s.emit('message_end', { message: { role: 'assistant', model: 'claude-opus-5-5', usage } })
}

const sessionLine = (s: ReturnType<typeof setup>) => s.footerLines(footerData({}, null))![1]!

test('the footer counts down the prompt cache after a step that used it', async () => {
  const s = setup({ promptCache: PROMPT_CACHE })

  await s.emit('session_start', { reason: 'startup' })
  assert.doesNotMatch(sessionLine(s), /⌛/)

  await step(s, USAGE)
  assert.match(sessionLine(s), /↓3\.2k ⌛5m 00s$/)

  s.advance(2 * 60_000)
  assert.match(sessionLine(s), /⌛3m 00s$/)

  s.advance(3 * 60_000)
  assert.match(sessionLine(s), /⌛0s$/)
})

const MS_PER_SECOND = 1000

async function idleCached(s: ReturnType<typeof setup>) {
  await startCached(s)
  await s.emit('agent_settled')
  s.advance(FRAME_MS)
  s.footerLines()
}

function countdownRenders(s: ReturnType<typeof setup>) {
  const before = s.tui.renders()

  s.advance(COUNTDOWN_MS * 3)

  return s.tui.renders() - before
}

test('the idle footer redraws each second while the cache counts down', async () => {
  const s = setup({ promptCache: PROMPT_CACHE })

  await idleCached(s)
  assert.equal(countdownRenders(s), 3)
  assert.match(sessionLine(s), /⌛4m 57s$/)
})

test('the countdown redraws stop once the cache expires', async () => {
  const s = setup({ promptCache: PROMPT_CACHE })

  await idleCached(s)
  s.advance(PROMPT_CACHE.short * MS_PER_SECOND)
  s.footerLines()
  assert.equal(countdownRenders(s), 0)
})

test('the countdown redraws stop when the session shuts down', async () => {
  const s = setup({ promptCache: PROMPT_CACHE })

  await idleCached(s)
  await s.emit('session_shutdown', { reason: 'quit' })
  s.attachFooter()
  assert.equal(countdownRenders(s), 0)
})

test('the footer does not redraw each second without a cache', async () => {
  const s = setup()

  await idleCached(s)
  assert.equal(countdownRenders(s), 0)
})

test('a step that leaves the cache alone does not restart the countdown', async () => {
  const s = setup({ promptCache: PROMPT_CACHE })

  await startCached(s)
  s.advance(2 * 60_000)
  await step(s, { ...USAGE, cacheRead: 0, cacheWrite: 0 })

  assert.match(sessionLine(s), /⌛3m 00s$/)
})

test('the footer uses the long cache tier when pi keeps the cache long', async () => {
  const s = setup({ promptCache: PROMPT_CACHE, env: { PI_CACHE_RETENTION: 'long' } })

  await startCached(s)
  assert.match(sessionLine(s), /⌛60m 00s$/)
})

test('the footer leaves out the cache for a model with no known cache lifetime', async () => {
  const s = setup()

  await startCached(s)
  assert.doesNotMatch(sessionLine(s), /⌛/)
})

test('the footer drops the cache time on a switch to a model with no known cache lifetime', async () => {
  const s = setup({ promptCache: PROMPT_CACHE })

  await startCached(s)
  await s.emit('model_select', { model: { id: 'gpt-5', provider: 'azure' }, source: 'set' })

  assert.doesNotMatch(sessionLine(s), /⌛/)
})

test('the footer counts down the claude-bridge cache as a subscriber cache', async () => {
  const s = setup({ provider: 'claude-bridge' })

  await startCached(s)
  assert.match(sessionLine(s), /⌛60m 00s$/)
})

test('the claude-bridge cache follows the Claude Code cache variables', async () => {
  const s = setup({ provider: 'claude-bridge', env: { FORCE_PROMPT_CACHING_5M: '1' } })

  await startCached(s)
  assert.match(sessionLine(s), /⌛5m 00s$/)
})

test('the footer follows the config for one totals line, cached input and the context window', async () => {
  const s = setup({ config: { combineTotals: true, showCachedInput: false }, context: { tokens: 50_000, contextWindow: 200_000, percent: 25 } })

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })

  const [, totals, meters, ...rest] = s.footerLines()!

  assert.deepEqual(rest, [])
  assert.match(totals!, /^ +session \$0\.000 ↑0 ↓0  today \$0\.000 ↑0 ↓0$/)
  assert.match(meters!, /^ +5h ▕.*▏ 42%  ctx ▕██ +▏ 50\.0k \/ 200\.0k$/)
})


test('a provider without a subscription shows no meter', async () => {
  const s = setup({ provider: 'azure' })

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })

  assert.doesNotMatch(s.footerLines()!.join('\n'), /5h/)
})

test('a new session draws no widget above the editor', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'new' })

  assert.equal(s.widgets.size, 0)
})

test('a resumed session rebuilds prefixes from its records', async () => {
  const records = [
    { kind: 'prompt', id: 'p', at: T0 },
    { kind: 'step', id: 's', at: T0 + 1000, model: 'claude-opus-5-5' },
    { kind: 'message', id: 's', at: T0 + 1000 },
    { kind: 'stepEnd', id: 's', at: T0 + 4000, usage: USAGE },
    { kind: 'turnEnd', at: T0 + 5000 },
  ]
  const branch: FakeEntry[] = [
    { type: 'message', message: { role: 'user' } },
    ...records.map(data => ({ type: 'custom', customType: CUSTOM_TYPE, data })),
  ]
  const s = setup({ branch })

  await s.emit('session_start', { reason: 'resume' })

  assert.equal(s.shown(branch[1]!), '\n {2026-10-03 04:20:37 Δ 1.0s}')
  assert.match(s.shown(branch[2]!), /^\n \{2026-10-03 04:20:38 Δ 3\.0s\} \{turn 1\.1: ↑ \(Δ15\.4k/)
  assert.equal(s.pi.renders(branch[3]!), false)
  assert.equal(s.pi.renders(branch[4]!), false)
  assert.match(s.footerLines()![1]!, /session 5\.0s · \$0\.\d{3} /)
})

test('print mode records usage but draws nothing and leaves tool rows alone', async () => {
  const s = setup({ mode: 'print' })

  await s.emit('session_start', { reason: 'startup' })
  await submit(s)
  await s.emit('tool_execution_start', { toolCallId: 'c', toolName: 'bash', args: {} })

  assert.equal(s.footerLines(), undefined)
  assert.equal(s.widgets.size, 0)
  assert.deepEqual(new FakeToolRow('c').render(WIDTH), ['', 'tool box'])
  assert.equal(s.ours().length, 2)
})

test('shutting down restores tool rows and stops every timer', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  s.footerLines()
  await submit(s)
  await s.emit('tool_execution_start', { toolCallId: 'c', toolName: 'bash', args: {} })
  await s.emit('session_shutdown', { reason: 'quit' })

  const renders = s.tui.renders()

  s.advance(60_000)
  assert.equal(s.tui.renders(), renders)
  assert.deepEqual(new FakeToolRow('c').render(WIDTH), ['', 'tool box'])
})

test('a prompt whose user message never persists is still recorded after the poll limit', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('message_end', { message: { role: 'user', content: 'x', timestamp: T0 } })

  for (let poll = 0; poll < MAX_PERSIST_POLLS; poll += 1) {
    s.advance(PERSIST_POLL_MS)
  }

  assert.equal(s.ours().length, 0)
  s.advance(PERSIST_POLL_MS)
  assert.deepEqual(
    s.ours().map(entry => (entry.data as { kind: string }).kind),
    ['prompt'],
  )
})

test('moving to another branch replays that branch for the prefixes', async () => {
  const step = (output: number) => [
    { kind: 'prompt', id: 'p', at: T0 },
    { kind: 'step', id: 's', at: T0, model: 'claude-opus-5-5' },
    { kind: 'message', id: 's', at: T0 },
    { kind: 'stepEnd', id: 's', at: T0 + 1000, usage: { ...USAGE, output } },
  ]
  const s = setup({ branch: step(1000).map(data => ({ type: 'custom', customType: CUSTOM_TYPE, data })) })
  const entry = { type: 'custom', customType: CUSTOM_TYPE, data: step(0)[1] }

  await s.emit('session_start', { reason: 'resume' })
  assert.match(s.shown(entry), /↓ Δ1\.0k/)

  s.pi.branch.splice(0, s.pi.branch.length, ...step(2000).map(data => ({ type: 'custom', customType: CUSTOM_TYPE, data })))
  await s.emit('session_tree', {})
  assert.match(s.shown(entry), /↓ Δ2\.0k/)
})

test('switching to a model without a subscription drops the meter', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })
  assert.match(s.footerLines()!.at(-1)!, /^ +5h/)

  await s.emit('model_select', { model: { id: 'gpt-5', provider: 'azure' }, source: 'set' })
  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })
  assert.doesNotMatch(s.footerLines()!.join('\n'), /5h/)
  assert.match(s.footerLines()![0]!, /^ +azure\/gpt-5 · /)
})

test('tool calls made by another tool are not timed', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('tool_execution_start', { toolCallId: 'child', parentToolCallId: 'parent', toolName: 'read', args: {} })
  await s.emit('tool_execution_end', { toolCallId: 'child', parentToolCallId: 'parent', toolName: 'read', result: {}, isError: false })

  assert.equal(s.ours().length, 0)
})

test('settling without a prompt records no turn', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('agent_start')
  await s.emit('agent_settled')

  assert.equal(s.ours().length, 0)
  assert.equal(s.writes.length, 0)
})

test('the footer orders statuses by key, flattens multi-line ones, drops blank ones, and omits a missing branch', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  const lines = s.footerLines(footerData({ c: 'three', b: '  ', a: 'one\ntwo' }, null))!

  assert.match(lines[0]!, /^one two three +anthropic\/claude-opus-5-5 · ~\/src\/projects\/demo$/)
})

test('long statuses wrap beside the footer rows below the head', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  const [head, next] = s.footerLines(footerData({ a: 'word '.repeat(WIDTH / 2).trim() }))!

  assert.match(head!, /^word( word)* +anthropic\/claude-opus-5-5 · /)
  assert.match(next!, /^word( word)* +session /)
})

test('the footer shows the context window size until the fill is known, then follows the fill', async () => {
  const s = setup({ context: { tokens: null, contextWindow: 200_000, percent: null } })

  await s.emit('session_start', { reason: 'startup' })
  assert.match(s.footerLines()!.at(-1)!, /^ +ctx 200\.0k$/)

  s.setContext({ tokens: 50_000, contextWindow: 200_000, percent: 25 })
  assert.match(s.footerLines()!.at(-1)!, /^ +ctx ▕██ +▏ 50\.0k \/ 200\.0k$/)
})

const OVERAGE_HEADERS = {
  'anthropic-ratelimit-unified-5h-utilization': '1.0',
  'anthropic-ratelimit-unified-7d-utilization': '0.42',
  'anthropic-ratelimit-unified-status': 'rejected',
  'anthropic-ratelimit-unified-overage-status': 'allowed',
}

const MARK_COLOR = /\x1b\[38;2;([\d;]+)m \(!\)/

const markColor = (s: ReturnType<typeof setup>) => MARK_COLOR.exec(s.paintedFooter()!.at(-1)!)?.[1]

function ticks(s: ReturnType<typeof setup>) {
  const before = s.tui.renders()

  s.advance(FRAME_MS * 3)

  return s.tui.renders() - before
}

async function startPulsing(options: SetupOptions = {}) {
  const s = setup(options)

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('after_provider_response', { status: 200, headers: OVERAGE_HEADERS })
  s.footerLines()

  return s
}

test('the footer marks the full window while extra usage serves the requests, and drops the mark after', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  await s.emit('after_provider_response', { status: 200, headers: OVERAGE_HEADERS })
  assert.match(s.footerLines()!.at(-1)!, /5h ▕████████▏ 100% \(!\)  7d ▕.*▏ 42%$/)

  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })
  assert.doesNotMatch(s.footerLines()!.at(-1)!, /\(!\)/)
})

test('the extra usage mark pulses while the agent is idle', async () => {
  const s = await startPulsing()
  const before = markColor(s)

  assert.ok(before)
  assert.equal(ticks(s), 3)
  assert.notEqual(markColor(s), before)
})

test('the pulse stops once the plan serves again', async () => {
  const s = await startPulsing()

  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })
  s.footerLines()
  assert.equal(ticks(s), 0)
})

test('the pulse stops on a switch to a model without a subscription', async () => {
  const s = await startPulsing()

  await s.emit('model_select', { model: { id: 'gpt-5', provider: 'azure' }, source: 'set' })
  s.footerLines()
  assert.equal(ticks(s), 0)
})

test('the pulse stops when the session shuts down', async () => {
  const s = await startPulsing()

  await s.emit('session_shutdown', { reason: 'quit' })
  assert.equal(ticks(s), 0)
})

const WARNING_BACKGROUND = /\x1b\[38;2;\d+;\d+;\d+;48;2;(\d+;\d+;\d+)m⚠/
const PATH_BACKGROUND = /\x1b\[38;2;\d+;\d+;\d+;48;2;(\d+;\d+;\d+)m~/
const BRIGHT_WARNING_BACKGROUND = '139;26;26'
const WARNING_PULSE_MS = 3600

const warningBackground = (s: ReturnType<typeof setup>) => WARNING_BACKGROUND.exec(s.paintedFooter()![0]!)?.[1]
const pathBackground = (s: ReturnType<typeof setup>) => PATH_BACKGROUND.exec(s.paintedFooter()![0]!)?.[1]

async function startAtHome() {
  const s = setup({ cwd: '/home/j' })

  await s.emit('session_start', { reason: 'startup' })
  s.footerLines()

  return s
}

test('home warning background pulses after session start', async () => {
  const s = await startAtHome()

  assert.equal(warningBackground(s), BRIGHT_WARNING_BACKGROUND)
  assert.equal(ticks(s), 3)
  assert.notEqual(warningBackground(s), BRIGHT_WARNING_BACKGROUND)
})

test('home warning background stops pulsing after few seconds and stays bright', async () => {
  const s = await startAtHome()

  s.advance(WARNING_PULSE_MS)
  assert.equal(warningBackground(s), BRIGHT_WARNING_BACKGROUND)
  assert.equal(ticks(s), 0)
})

test('home path flashes with warning background, then drops it', async () => {
  const s = await startAtHome()

  assert.equal(pathBackground(s), BRIGHT_WARNING_BACKGROUND)
  s.advance(WARNING_PULSE_MS)
  assert.equal(pathBackground(s), undefined)
  assert.match(s.paintedFooter()![0]!, /~/)
})

test('home warning background pulses again on new session', async () => {
  const s = await startAtHome()

  s.advance(WARNING_PULSE_MS)
  s.footerLines()
  await s.emit('session_start', { reason: 'new' })
  s.footerLines()
  assert.equal(ticks(s), 3)
})

test('nothing pulses below home', async () => {
  const s = setup()

  await s.emit('session_start', { reason: 'startup' })
  s.footerLines()
  assert.equal(ticks(s), 0)
})

test('nothing pulses while the footer hides the subscription meters', async () => {
  const s = await startPulsing({ config: { showSubscription: false } })

  assert.equal(ticks(s), 0)
})

test('the claude-bridge cache drops to five minutes while extra usage is on, and back to an hour after', async () => {
  const s = setup({ provider: 'claude-bridge' })

  await startCached(s)
  await s.emit('after_provider_response', { status: 200, headers: OVERAGE_HEADERS })

  assert.match(sessionLine(s), /⌛5m 00s$/)

  await s.emit('after_provider_response', { status: 200, headers: RATE_LIMIT_HEADERS })
  assert.match(sessionLine(s), /⌛60m 00s$/)
})

const CARBON_MODEL = {
  provider: 'tsdev-jxf-vertex',
  id: 'gemini-4-carbon',
  cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 },
}

test('Vertex model turns record host cost and show exact session and today totals', async () => {
  const s = setup({
    provider: CARBON_MODEL.provider,
    modelId: CARBON_MODEL.id,
    modelCost: CARBON_MODEL.cost,
    catalog: [CARBON_MODEL],
  })

  await s.emit('session_start', { reason: 'startup' })
  await submit(s)
  await s.emit('message_start', {
    message: { role: 'assistant', provider: CARBON_MODEL.provider, model: CARBON_MODEL.id },
  })
  await s.emit('message_end', {
    message: {
      role: 'assistant',
      provider: CARBON_MODEL.provider,
      model: CARBON_MODEL.id,
      usage: { input: 100_000, cacheRead: 500_000, cacheWrite: 0, output: 10_000, cost: { total: 0.7, totalFromProvider: false } },
    },
  })
  await s.emit('agent_settled')

  const lines = s.footerLines(footerData({}, null))!

  assert.match(lines[1]!, /session \$0\.700 /)
  assert.doesNotMatch(lines[1]!, /\$0\.700\+/)
  assert.match(lines[2]!, /today \$0\.700 /)
  assert.deepEqual(s.writes.at(-1)?.totals.cost, { usd: 0.7, isLowerBound: false })
})

test('replaying legacy Vertex records without stored cost prices them from model registry', async () => {
  const records = [
    { kind: 'prompt', id: 'p', at: T0 },
    { kind: 'step', id: 's', at: T0 + 1000, model: 'gemini-4-carbon' },
    { kind: 'message', id: 's', at: T0 + 1000 },
    { kind: 'stepEnd', id: 's', at: T0 + 4000, usage: { input: 100_000, cacheRead: 500_000, cacheWrite: 0, output: 10_000 } },
    { kind: 'turnEnd', at: T0 + 5000 },
  ]
  const branch: FakeEntry[] = records.map(data => ({ type: 'custom', customType: CUSTOM_TYPE, data }))
  const s = setup({
    branch,
    provider: CARBON_MODEL.provider,
    modelId: CARBON_MODEL.id,
    modelCost: CARBON_MODEL.cost,
    catalog: [CARBON_MODEL],
  })

  await s.emit('session_start', { reason: 'reload' })

  const lines = s.footerLines(footerData({}, null))!

  assert.match(lines[1]!, /session 5\.0s · \$0\.700 /)
  assert.match(lines[2]!, /today 5\.0s · \$0\.700 /)
})
