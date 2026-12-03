import { ensureMarketplace, switchPlugins } from './claude-cli.ts'
import { deployDir } from './config.ts'
import type { Harness } from './harness.ts'
import { prepareIndex } from './index-checkout.ts'
import { readReleases, type Releases } from './index-files.ts'
import { LOCAL_MARKETPLACE, RELEASED_MARKETPLACE } from './marketplace.ts'
import { gitRepoOf, installPi, listPiPackages, removePi } from './pi-cli.ts'
import { INDEX_REPO, piGitRepo, piGitSource } from './repos.ts'
import type { Run } from './run.ts'

export type ReleasedContext = {
  indexDir: string
  indexUrl: string
  owner: string
  dataDir: string
  run: Run
  log: (line: string) => void
  dryRun?: boolean
}

const isReadOnlyCommand = (command: string, args: string[]) =>
  (command === 'pi' && args[0] === 'list') ||
  (command === 'claude' && args[0] === 'plugin' && (args[1] === 'list' || (args[1] === 'marketplace' && args[2] === 'list')))

function dryRunWrapper(run: Run, log: (line: string) => void): Run {
  return (command, args, options) => {
    if (isReadOnlyCommand(command, args)) return run(command, args, options)
    log(`Would run: ${command} ${args.join(' ')}`)
    return ''
  }
}

export async function installReleased(ctx: ReleasedContext, harnesses: Harness[]): Promise<void> {
  prepareIndex(ctx.indexDir, ctx.indexUrl, ctx.log)
  const releases = await readReleases(ctx.indexDir)
  const effective = ctx.dryRun ? { ...ctx, run: dryRunWrapper(ctx.run, ctx.log) } : ctx
  for (const harness of harnesses) INSTALLERS[harness](effective, releases)
}

const released = (releases: Releases, harness: Harness) =>
  Object.entries(releases).flatMap(([name, plugin]) => (plugin[harness] ? [{ name, version: plugin[harness].version }] : []))

const INSTALLERS: Record<Harness, (ctx: ReleasedContext, releases: Releases) => void> = {
  claude: ({ owner, run, log, dryRun }, releases) => {
    const repo = `${owner}/${INDEX_REPO}`
    ensureMarketplace(run, RELEASED_MARKETPLACE, repo, (m) => m.source === 'github' && m.repo === repo)
    switchPlugins(run, released(releases, 'claude').map(({ name }) => name), LOCAL_MARKETPLACE, RELEASED_MARKETPLACE)
    if (!dryRun) log('Run /reload-plugins in Claude Code to load the released versions.')
  },
  pi: ({ owner, dataDir, run }, releases) => {
    const packages = listPiPackages(run)
    for (const { name, version } of released(releases, 'pi')) {
      const target = piGitSource(owner, name, version)
      const local = deployDir(dataDir, 'pi', name)
      for (const installed of packages) {
        const { source, path } = installed
        const replaced = path === local || (gitRepoOf(source) === piGitRepo(owner, name) && source !== target)
        if (replaced) removePi(run, installed)
      }
      if (!packages.some(({ source }) => source === target)) installPi(run, target)
    }
  },
}
