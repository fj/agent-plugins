import { main, parseCli } from './lib/cli.ts'
import { parseHarnesses } from './lib/harness.ts'
import { reportReleaseAll } from './lib/release-all.ts'
import { releaseContext } from './lib/release-context.ts'

await main(async () => {
  const { positionals, dryRun } = parseCli(process.argv.slice(2), { dryRun: true })
  return reportReleaseAll(releaseContext(dryRun), parseHarnesses(positionals))
})
