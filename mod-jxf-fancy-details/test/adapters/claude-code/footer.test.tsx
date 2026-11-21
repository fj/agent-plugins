import { expect, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'

import { BACKGROUND, PALETTE } from '../../../src/render/palette.ts'
import {
  CWD,
  dayDirOf,
  HOME,
  liveRows,
  LIVE_SURFACES,
  MODEL,
  MODEL_LABEL,
  runTool,
  PLUGIN,
  SESSION_ID,
  shownColors,
  shownColumn,
  shownRows,
  shownText,
  step,
  submit,
  T0,
  textReply,
  TODAY_DIR,
  world,
} from './world.tsx'

const PI_SESSION = {
  usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 1000 },
  cost: { usd: 1.25, isLowerBound: false },
  activeMs: 60_000,
}
const FILES = { [`${TODAY_DIR}/pi-other.json`]: JSON.stringify(PI_SESSION) }
const TURN_MS = 4000
const FIVE_HOUR = { kind: 'five_hour', percentUsed: 42 }

async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
}

async function measure($: Engine, rateLimits: { kind: string; percentUsed: number }[]): Promise<void> {
  await $.session.measure({ context: { window: 200_000 }, rateLimits, changed: ['rateLimits'] })
}

test('the footer shows model and path, session, and today on separate lines beside the engine modes', async ($, on) => {
  const w = world(on, { files: FILES })
  await start($)

  for (const surface of LIVE_SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'SessionMode', props: { modes: ['focus'] } })
    const drawn = await ui.drawn()
    expect(shownText(drawn)).toStartWith('focus  ')
    expect(shownRows(drawn)).toEqual([
      `${MODEL_LABEL} · ~/src/projects/fancy`,
      'session $0.000 ↑(Δ0 + ⟲ 0)/0 ↓0',
      'today 1m 00s · $1.250 ↑(Δ1.0k + ⟲ 0)/1.0k ↓1.0k',
      'ctx ▕        ▏ 0 / 200.0k',
    ])
    await ui.unmount()
  }

  await submit($, 'go')
  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 0)
  await w.clock.advance(TURN_MS)
  await $.turn.complete({ turnId: 'turn-1', answer: 'done', durationMs: TURN_MS, isAborted: false, reason: 'answer' })

  const own = w.files.get(`${TODAY_DIR}/claude-code-${SESSION_ID}.json`)
  expect(own).toBeDefined()
  expect(JSON.parse(own ?? '{}').activeMs).toBe(TURN_MS)

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  const text = (await liveRows(ui)).join('')
  expect(text).toStartWith(MODEL_LABEL)
  expect(text).toContain('session 4.0s · $0.012 ↑(Δ1.2k + ⟲ 5.0k)/6.2k ↓300')
  expect(text).toContain('today 1m 04s · $1.262 ↑(Δ2.2k + ⟲ 5.0k)/7.2k ↓1.3k')
})

test('the context meter fills from the last step until the engine measures the context', async ($, on) => {
  const w = world(on)
  await start($)
  await submit($, 'go')
  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 0)

  expect(await footerText($)).toEndWith('ctx ▕▎       ▏ 6.2k / 200.0k')

  await $.session.measure({ context: { tokens: 50_000, window: 200_000, percent: 25 }, rateLimits: [], changed: ['context'] })
  expect(await footerText($)).toEndWith('ctx ▕██      ▏ 50.0k / 200.0k')
})

test('the footer lines align to the right', async ($, on) => {
  world(on)
  await start($)

  for (const surface of LIVE_SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'SessionMode', props: { modes: [] } })
    expect(shownColumn(await ui.drawn())?.props?.alignItems).toBe('flex-end')
    await ui.unmount()
  }
})

test('the footer shows subscription meters from the rate limits', async ($, on) => {
  world(on)
  await start($)
  await measure($, [FIVE_HOUR])

  for (const surface of LIVE_SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'SessionMode', props: { modes: [] } })
    const rows = shownRows(await ui.drawn())
    expect(rows).toHaveLength(4)
    expect(rows.at(-1)).toStartWith('5h ▕')
    expect(rows.at(-1)).toEndWith('42%  ctx ▕        ▏ 0 / 200.0k')
    await ui.unmount()
  }
})

test('the footer shows no meters off a subscription', async ($, on) => {
  world(on)
  await start($)
  await measure($, [])

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  expect(shownText(await ui.drawn())).not.toContain('5h')
})

test('the null subscription strategy draws no meters', { options: { subscriptionStrategy: 'null' } }, async ($, on) => {
  world(on)
  await start($)
  await measure($, [FIVE_HOUR])

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  expect(shownText(await ui.drawn())).not.toContain('5h')
})

const POLL_MS = 30_000
const DAY_MS = 24 * 60 * 60 * 1000

async function footerText($: Engine): Promise<string> {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  const text = shownText(await ui.drawn())
  await ui.unmount()

  return text
}

test('today picks up other sessions on the next poll', async ($, on) => {
  const w = world(on)
  await start($)
  expect(await footerText($)).toContain('today $0.000')

  w.files.set(`${TODAY_DIR}/pi-late.json`, JSON.stringify(PI_SESSION))
  await w.clock.advance(POLL_MS)

  expect(await footerText($)).toContain('today 1m 00s · $1.250')
})

test("today shows nothing once yesterday's totals are stale", async ($, on) => {
  const w = world(on, { files: FILES })
  await submit($, 'go')
  await w.clock.advance(TURN_MS)
  await $.turn.complete({ turnId: 'turn-1', answer: 'done', durationMs: TURN_MS, isAborted: false, reason: 'answer' })
  expect(await footerText($)).toContain('today 1m 04s · $1.250')

  await w.clock.advance(DAY_MS)

  expect(await footerText($)).toContain('today $0.000')
})

test('today skips files that are not session totals', async ($, on) => {
  world(on, {
    files: {
      ...FILES,
      [`${TODAY_DIR}/broken.json`]: '{ not json',
      [`${TODAY_DIR}/other-shape.json`]: '{"cost": 3}',
      [`${TODAY_DIR}/pi-other.json.tmp`]: JSON.stringify(PI_SESSION),
    },
  })
  await start($)

  expect(await footerText($)).toContain('today 1m 00s · $1.250')
})

test('a missing day folder starts today at zero', async ($, on) => {
  world(on)
  await start($)

  expect(await footerText($)).toContain('today $0.000')
})

test('subagent steps add their tokens and cost to the session and today', async ($, on) => {
  const w = world(on, { files: FILES })
  await start($)
  await submit($, 'go')
  w.scripts.push(textReply('agent work'))
  for await (const _chunk of $.turn.step({ turnId: 'turn-a', index: 0, model: MODEL, messageCount: 1, agentId: 'agent-1' })) {
    void _chunk
  }

  const text = await footerText($)
  expect(text).toContain('session $0.012 ↑(Δ1.2k + ⟲ 5.0k)/6.2k ↓300')
  expect(text).toContain('today 1m 00s · $1.262 ↑(Δ2.2k + ⟲ 5.0k)/7.2k ↓1.3k')
  const own = JSON.parse(w.files.get(`${TODAY_DIR}/claude-code-${SESSION_ID}.json`) ?? '{}')
  expect(own.usage.output).toBe(300)
})

test('a subagent step without usage adds nothing', async ($, on) => {
  const w = world(on)
  await submit($, 'go')
  w.scripts.push(textReply('agent work', null))
  for await (const _chunk of $.turn.step({ turnId: 'turn-a', index: 0, model: MODEL, messageCount: 1, agentId: 'agent-1' })) {
    void _chunk
  }

  expect(await footerText($)).toContain('session $0.000 ↑(Δ0 + ⟲ 0)/0 ↓0')
  expect(w.files.has(`${TODAY_DIR}/claude-code-${SESSION_ID}.json`)).toBe(false)
})

test('subagent turns add no active time to the session', async ($, on) => {
  const w = world(on)
  await submit($, 'go')
  await w.clock.advance(TURN_MS)
  await $.turn.complete({
    turnId: 'turn-a',
    answer: 'done',
    durationMs: TURN_MS,
    isAborted: false,
    reason: 'answer',
    agentId: 'agent-1',
  })

  expect(await footerText($)).toContain('session $0.000 ↑(Δ0 + ⟲ 0)/0 ↓0')
  expect(w.files.has(`${TODAY_DIR}/claude-code-${SESSION_ID}.json`)).toBe(false)
})

test('the footer reads the rate limits the session already has at start', async ($, on) => {
  const w = world(on)
  w.rateLimits.push(FIVE_HOUR)
  await start($)

  expect(await footerText($)).toContain('5h ▕')
})

test('a measurement that leaves rate limits alone keeps the meters', async ($, on) => {
  world(on)
  await start($)
  await measure($, [FIVE_HOUR])
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })

  expect(await footerText($)).toContain('5h ▕')
})

async function completeTurn($: Engine): Promise<void> {
  await $.turn.complete({ turnId: 'turn-1', answer: 'done', durationMs: TURN_MS, isAborted: false, reason: 'answer' })
}

test('a failed day-file write leaves the turn and the footer intact', async ($, on) => {
  const w = world(on, { files: FILES, isWriteFailing: true })
  await submit($, 'go')
  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 0)
  await w.clock.advance(TURN_MS)
  await completeTurn($)

  expect(w.files.has(`${TODAY_DIR}/claude-code-${SESSION_ID}.json`)).toBe(false)
  const text = await footerText($)
  expect(text).toContain('session 4.0s · $0.012 ↑(Δ1.2k + ⟲ 5.0k)/6.2k ↓300')
  expect(text).toContain('today 1m 04s · $1.262 ↑(Δ2.2k + ⟲ 5.0k)/7.2k ↓1.3k')
})

const BEFORE_MIDNIGHT = new Date(2026, 9, 3, 23, 59, 58).getTime()
const NEXT_DAY_DIR = dayDirOf('2026-10-04')

test('a turn across midnight splits its totals between the two day files', async ($, on) => {
  const w = world(on)
  await w.clock.advance(BEFORE_MIDNIGHT - T0)
  await submit($, 'go')
  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 0)
  await w.clock.advance(TURN_MS)
  await completeTurn($)

  const ownFile = `claude-code-${SESSION_ID}.json`
  const yesterday = JSON.parse(w.files.get(`${TODAY_DIR}/${ownFile}`) ?? '{}')
  const today = JSON.parse(w.files.get(`${NEXT_DAY_DIR}/${ownFile}`) ?? '{}')
  expect([yesterday.usage.output, yesterday.activeMs]).toEqual([300, 0])
  expect([today.usage.output, today.activeMs]).toEqual([0, TURN_MS])

  const text = await footerText($)
  expect(text).toContain('session 4.0s · $0.012 ↑(Δ1.2k + ⟲ 5.0k)/6.2k ↓300')
  expect(text).toContain('today 4.0s · $0.000 ↑(Δ0 + ⟲ 0)/0 ↓0')
})

test('the footer fills the context meter once the session measures it', async ($, on) => {
  world(on)
  await start($)
  await $.session.measure({ context: { tokens: 50_000, window: 200_000, percent: 25 }, rateLimits: [], changed: ['context'] })

  expect(await footerText($)).toEndWith('ctx ▕██      ▏ 50.0k / 200.0k')
})

test(
  'the footer options put the totals on one line, hide the meters and drop cached input',
  { options: { combineTotals: true, showSubscription: false, showContext: false, showCachedInput: false } },
  async ($, on) => {
    world(on)
    await start($)
    await measure($, [FIVE_HOUR])

    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
    expect(shownRows(await ui.drawn())).toEqual([`${MODEL_LABEL} · ~/src/projects/fancy`, 'session $0.000 ↑0 ↓0  today $0.000 ↑0 ↓0'])
  },
)

const BRANCH_GLYPH = ''
const WARNING_MARK = /^⚠$/
const HOME_PATH = /^~$/
const PULSE_FRAMES_MS = 300
const WARNING_PULSE_MS = 3600
const ROOT_DIR = '/'

test('footer head warns in warning colors when session directory is home', async ($, on) => {
  world(on, { cwd: HOME })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'vscode', component: 'SessionMode', props: { modes: [] } })
  const drawn = await ui.drawn()
  expect(shownRows(drawn)[0]).toBe(`${MODEL_LABEL} · ⚠ ~`)
  expect(shownColors(shownColumn(drawn)?.children?.[0])).toContain(PALETTE.warning)
  expect((await ui.find({ text: WARNING_MARK }))?.props.backgroundColor).toBe(BACKGROUND.warning)
  await ui.unmount()
})

test('footer head pulses warning background for few seconds, then holds it bright', async ($, on) => {
  world(on, { cwd: HOME })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  for (const surface of LIVE_SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'SessionMode', props: { modes: [] } })
    const key = (await ui.find({ type: 'Client' }))?.key
    expect(key).toBeDefined()
    expect((await liveRows(ui))[0]).toBe(`${MODEL_LABEL} · ⚠ ~`)

    const mark = async () => (await ui.find({ in: key, text: WARNING_MARK }))?.props
    expect(await mark()).toMatchObject({ color: PALETTE.warning, backgroundColor: BACKGROUND.warning })

    await ui.advance(PULSE_FRAMES_MS)
    expect((await mark())?.backgroundColor).not.toBe(BACKGROUND.warning)

    await ui.advance(WARNING_PULSE_MS)
    expect((await mark())?.backgroundColor).toBe(BACKGROUND.warning)
    await ui.advance(PULSE_FRAMES_MS)
    expect((await mark())?.backgroundColor).toBe(BACKGROUND.warning)
    await ui.unmount()
  }
})

test('footer head flashes home path with warning background, then drops it', async ($, on) => {
  world(on, { cwd: HOME })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  for (const surface of LIVE_SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'SessionMode', props: { modes: [] } })
    const key = (await ui.find({ type: 'Client' }))?.key
    const path = async () => (await ui.find({ in: key, text: HOME_PATH }))?.props
    expect(await path()).toMatchObject({ color: PALETTE.path, backgroundColor: BACKGROUND.warning })

    await ui.advance(WARNING_PULSE_MS + PULSE_FRAMES_MS)
    expect(await path()).toMatchObject({ color: PALETTE.path })
    expect((await path())?.backgroundColor).toBeUndefined()
    await ui.unmount()
  }
})

test('footer head pulses warning background again after directory change', async ($, on) => {
  const w = world(on, { cwd: HOME })
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  const key = (await ui.find({ type: 'Client' }))?.key
  const background = async () => (await ui.find({ in: key, text: WARNING_MARK }))?.props.backgroundColor
  await ui.advance(WARNING_PULSE_MS)
  expect(await background()).toBe(BACKGROUND.warning)

  w.cwd = ROOT_DIR
  await ui.redraw()
  await ui.advance(PULSE_FRAMES_MS)
  expect(await background()).not.toBe(BACKGROUND.warning)
  await ui.unmount()
})

test('the footer head shows the git branch of the session directory after the path', async ($, on) => {
  const w = world(on, { branch: 'main' })
  await start($)

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  expect(shownRows(await ui.drawn())[0]).toBe(`${MODEL_LABEL} · ~/src/projects/fancy · ${BRANCH_GLYPH} main`)
  expect(w.gitCwds).toEqual([CWD])
})

test('the footer head leaves out the branch outside a git repository', async ($, on) => {
  world(on)
  await start($)

  expect(await footerText($)).not.toContain(BRANCH_GLYPH)
})

test('the footer branch follows a checkout by a tool call and one made outside the session', async ($, on) => {
  const w = world(on, { branch: 'main' })
  await start($)

  w.branch = 'topic/x'
  await runTool($, w)
  expect(await footerText($)).toContain(`${BRANCH_GLYPH} topic/x`)

  w.branch = 'topic/y'
  await w.clock.advance(POLL_MS)
  expect(await footerText($)).toContain(`${BRANCH_GLYPH} topic/y`)
})

const MODIFIED_AHEAD = '# branch.ab +2 -0\n1 .M N... 100644 100644 100644 0000 0000 a.ts\n'
const UNTRACKED = '? b.ts\n'

test('footer head shows git status symbols in brackets after branch', async ($, on) => {
  world(on, { branch: 'main', porcelain: MODIFIED_AHEAD })
  await start($)

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  const drawn = await ui.drawn()
  expect(shownRows(drawn)[0]).toBe(`${MODEL_LABEL} · ~/src/projects/fancy · ${BRANCH_GLYPH} main [!⟨1⟩⇡⟨2⟩]`)
  expect(shownColors(shownColumn(drawn)?.children?.[0])).toContain(PALETTE.gitStatus)
  await ui.unmount()
})

test('footer head leaves out brackets for clean tree without upstream', async ($, on) => {
  world(on, { branch: 'main' })
  await start($)

  expect(await footerText($)).not.toContain('[')
})

test('footer head drops stale git status once git status fails', async ($, on) => {
  const w = world(on, { branch: 'main', porcelain: UNTRACKED })
  await start($)
  expect(await footerText($)).toContain(`${BRANCH_GLYPH} main [?⟨1⟩]`)

  w.isStatusFailing = true
  await runTool($, w)
  const text = await footerText($)
  expect(text).toContain(`${BRANCH_GLYPH} main`)
  expect(text).not.toContain('[')
})

test('footer git status follows tool call and outside change', async ($, on) => {
  const w = world(on, { branch: 'main' })
  await start($)

  w.porcelain = UNTRACKED
  await runTool($, w)
  expect(await footerText($)).toContain(`${BRANCH_GLYPH} main [?⟨1⟩]`)

  w.porcelain = MODIFIED_AHEAD
  await w.clock.advance(POLL_MS)
  expect(await footerText($)).toContain(`${BRANCH_GLYPH} main [!⟨1⟩⇡⟨2⟩]`)
})

test('footer head keeps branch but drops status when git output is cut off', async ($, on) => {
  const w = world(on, { branch: 'main', porcelain: UNTRACKED })
  await start($)

  w.isStatusTruncated = true
  await runTool($, w)
  await w.clock.settle()
  const text = await footerText($)
  expect(text).toContain(`${BRANCH_GLYPH} main`)
  expect(text).not.toContain('[')
})

test('tool call does not wait for slow git status', async ($, on) => {
  const w = world(on, { branch: 'main' })
  await start($)

  w.porcelain = UNTRACKED
  const release = w.holdNextRun()
  await runTool($, w)
  expect(await footerText($)).not.toContain('[')

  release()
  await w.clock.settle()
  expect(await footerText($)).toContain(`${BRANCH_GLYPH} main [?⟨1⟩]`)
})

test('slow older git status does not overwrite newer one', async ($, on) => {
  const w = world(on, { branch: 'main' })
  await start($)

  w.porcelain = UNTRACKED
  const release = w.holdNextRun()
  await w.clock.advance(POLL_MS)

  w.porcelain = MODIFIED_AHEAD
  await runTool($, w)
  await w.clock.settle()
  release()
  await w.clock.settle()
  expect(await footerText($)).toContain(`${BRANCH_GLYPH} main [!⟨1⟩⇡⟨2⟩]`)
})

async function footerRows($: Engine): Promise<string[]> {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  const rows = await liveRows(ui)
  await ui.unmount()

  return rows
}

test('the footer head names an API key login', async ($, on) => {
  world(on, { credential: { handle: 'handle-1', kind: 'api-key' } })
  await start($)

  expect((await footerRows($))[0]).toStartWith(`anthropic/api/${MODEL} · `)
})

test('the footer head shows the effort of the last step after the model', async ($, on) => {
  const w = world(on)
  await start($)
  expect((await footerRows($))[0]).toStartWith(`${MODEL_LABEL} · `)

  await submit($, 'go')
  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 0, { effort: 'high' })
  expect((await footerRows($))[0]).toStartWith(`${MODEL_LABEL} (high) · `)

  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 1, { effort: 8000 })
  expect((await footerRows($))[0]).toStartWith(`${MODEL_LABEL} (8.0k) · `)

  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 2)
  expect((await footerRows($))[0]).toStartWith(`${MODEL_LABEL} · `)
})

test('a subagent step leaves the footer effort alone', async ($, on) => {
  const w = world(on)
  await start($)
  await submit($, 'go')
  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 0, { effort: 'high' })

  w.scripts.push(textReply('done'))
  await step($, 'turn-a', 0, { effort: 'low', agentId: 'agent-1' })
  expect((await footerRows($))[0]).toStartWith(`${MODEL_LABEL} (high) · `)
})

const CLOUD_ENV = [
  ['CLAUDE_CODE_USE_BEDROCK', 'bedrock'],
  ['CLAUDE_CODE_USE_VERTEX', 'vertex'],
  ['CLAUDE_CODE_USE_FOUNDRY', 'azure'],
  ['CLAUDE_CODE_USE_ANTHROPIC_AWS', 'aws'],
  ['CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'gcp'],
  ['CLAUDE_CODE_USE_MANTLE', 'mantle'],
  ['CLAUDE_CODE_USE_GATEWAY', 'gateway'],
] as const

for (const [name, provider] of CLOUD_ENV) {
  test(`the footer head names ${provider} when ${name} is on`, async ($, on) => {
    world(on, { env: { [name]: '1' }, credential: null })
    await start($)

    expect((await footerRows($))[0]).toStartWith(`${provider}/api/${MODEL} · `)
  })
}

const MINUTE_MS = 60_000

async function cachedTurn($: Engine, w: ReturnType<typeof world>): Promise<void> {
  await submit($, 'go')
  w.scripts.push(textReply('done'))
  await step($, 'turn-1', 0)
}

const sessionRow = async ($: Engine) => (await footerRows($))[1]

test('the session row counts down a subscriber cache after a step that used it', async ($, on) => {
  const w = world(on)
  await start($)
  expect(await sessionRow($)).not.toContain('⌛')

  await cachedTurn($, w)
  expect(await sessionRow($)).toEndWith('↓300 ⌛60m 00s')

  await w.clock.advance(30 * MINUTE_MS)
  expect(await sessionRow($)).toEndWith('⌛30m 00s')
})

const SECOND_MS = 1000
const COUNTDOWN_KEY = 'footer-countdown-1'

type DrawnRow = { children?: { props?: { color?: string } }[] }

async function countdownColor(ui: Pick<Mounted, 'drawn'>) {
  const row = (await ui.drawn({ in: COUNTDOWN_KEY })) as DrawnRow

  return row.children?.at(-1)?.props?.color
}

test('the session row counts the cache down each second between redraws', async ($, on) => {
  const w = world(on)
  await start($)
  await cachedTurn($, w)

  for (const surface of LIVE_SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'SessionMode', props: { modes: [] } })
    const sessionText = async () => (await liveRows(ui))[1]
    expect(await ui.find({ type: 'Client', key: COUNTDOWN_KEY })).toBeDefined()
    expect(await sessionText()).toEndWith('⌛60m 00s')
    expect(await countdownColor(ui)).toBe(PALETTE.cache)

    await ui.advance(SECOND_MS * 3)
    expect(await sessionText()).toEndWith('⌛59m 57s')
    await ui.unmount()
  }
})

test('the session row restarts the countdown from each engine redraw', async ($, on) => {
  const w = world(on)
  await start($)
  await cachedTurn($, w)

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  await ui.advance(SECOND_MS * 3)
  await w.clock.advance(SECOND_MS * 3)
  await ui.redraw()

  expect((await liveRows(ui))[1]).toEndWith('⌛59m 57s')
  await ui.unmount()
})

test('only the session row ticks, and not once the cache expires', async ($, on) => {
  const w = world(on)
  await start($)
  await cachedTurn($, w)

  const live = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  expect(await live.find({ type: 'Client', key: COUNTDOWN_KEY })).toBeDefined()
  expect(await live.find({ type: 'Client', key: 'footer-countdown-2' })).toBeUndefined()
  await live.unmount()

  await w.clock.advance(60 * MINUTE_MS)
  const expired = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  expect(await expired.find({ type: 'Client' })).toBeUndefined()
  expect(shownRows(await expired.drawn())[1]).toEndWith('⌛0s')
  await expired.unmount()
})

test('the session row draws a steady cache time on a surface that cannot animate', async ($, on) => {
  const w = world(on)
  await start($)
  await cachedTurn($, w)

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'vscode', component: 'SessionMode', props: { modes: [] } })
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  expect(shownRows(await ui.drawn())[1]).toEndWith('⌛60m 00s')
  await ui.unmount()
})

test('an API key keeps the cache five minutes', async ($, on) => {
  const w = world(on, { credential: { handle: 'handle-1', kind: 'api-key' } })
  await start($)
  await cachedTurn($, w)

  expect(await sessionRow($)).toEndWith('⌛5m 00s')
})

test('the cache TTL setting overrides the default for a cloud provider', async ($, on) => {
  const w = world(on, { env: { CLAUDE_CODE_USE_FOUNDRY: '1' }, credential: null, settings: { promptCacheTtl: '1h' } })
  await start($)
  await cachedTurn($, w)

  expect(await sessionRow($)).toEndWith('⌛60m 00s')
})

test('the cache TTL variable overrides the cache TTL setting', async ($, on) => {
  const w = world(on, { env: { CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' }, settings: { promptCacheTtl: '1h' } })
  await start($)
  await cachedTurn($, w)

  expect(await sessionRow($)).toEndWith('⌛5m 00s')
})

test('Bedrock keeps the cache an hour when its enable-1h variable is on', async ($, on) => {
  const env = { CLAUDE_CODE_USE_BEDROCK: '1', ENABLE_PROMPT_CACHING_1H_BEDROCK: '1' }
  const w = world(on, { env, credential: null })
  await start($)
  await cachedTurn($, w)

  expect(await sessionRow($)).toEndWith('⌛60m 00s')
})

test('the session row leaves out the cache with prompt caching off', async ($, on) => {
  const w = world(on, { env: { DISABLE_PROMPT_CACHING: '1' } })
  await start($)
  await cachedTurn($, w)

  expect(await sessionRow($)).not.toContain('⌛')
})

const FULL_FIVE_HOUR = [
  { kind: 'five_hour', percentUsed: 100 },
  { kind: 'seven_day', percentUsed: 42 },
]
const FRAME_MS = 100
const OVERAGE_MARK = /^ \(!\)$/

async function pulseKey(ui: Pick<Mounted, 'find'>) {
  return (await ui.find({ type: 'Client' }))?.key
}

test('the meter row pulses a mark beside the full window while extra usage is on', async ($, on) => {
  world(on)
  await start($)
  await measure($, FULL_FIVE_HOUR)

  for (const surface of LIVE_SURFACES) {
    const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'SessionMode', props: { modes: [] } })
    const key = await pulseKey(ui)
    expect(key).toBeDefined()

    const mark = async () => (await ui.find({ in: key, text: OVERAGE_MARK }))?.props.color
    const before = await mark()
    expect(before).toBeDefined()

    await ui.advance(FRAME_MS * 3)
    expect(await mark()).not.toBe(before)
    await ui.unmount()
  }
})

test('the meter row draws a steady mark on a surface that cannot animate', async ($, on) => {
  const w = world(on)
  await start($)
  await measure($, FULL_FIVE_HOUR)

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'vscode', component: 'SessionMode', props: { modes: [] } })
  const color = async () => (await ui.find({ text: OVERAGE_MARK }))?.props.color
  expect(await pulseKey(ui)).toBeUndefined()
  expect(await color()).toBe(PALETTE.overage)

  await w.clock.advance(FRAME_MS * 3)
  expect(await color()).toBe(PALETTE.overage)
  await ui.unmount()
})

test('the meter row has no mark or pulse while the plan serves the requests', async ($, on) => {
  world(on)
  await start($)
  await measure($, [FIVE_HOUR])

  const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'SessionMode', props: { modes: [] } })
  expect(await pulseKey(ui)).toBeUndefined()
  expect(shownText(await ui.drawn())).not.toContain('(!)')
  await ui.unmount()
})

test('the meter row drops the mark once the plan serves the requests again', async ($, on) => {
  world(on)
  await start($)
  await measure($, FULL_FIVE_HOUR)
  await measure($, [FIVE_HOUR])

  expect(await footerText($)).not.toContain('(!)')
})

test('a subscriber cache drops to five minutes while extra usage is on, and back to an hour after', async ($, on) => {
  const w = world(on)
  await start($)
  await cachedTurn($, w)
  await measure($, FULL_FIVE_HOUR)

  expect(await sessionRow($)).toEndWith('⌛5m 00s')

  await measure($, [FIVE_HOUR])
  expect(await sessionRow($)).toEndWith('⌛60m 00s')
})
