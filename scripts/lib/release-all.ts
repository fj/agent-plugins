import type { Harness } from './harness.ts'
import { releaseAll, type BatchResult, type ReleaseContext } from './release.ts'

export async function reportReleaseAll(ctx: ReleaseContext, harnesses: Harness | readonly Harness[]): Promise<boolean> {
  const targets = Array.isArray(harnesses) ? harnesses : [harnesses]
  const multi = targets.length > 1
  const entries: Array<{ harness: Harness; result: BatchResult }> = []
  for (const harness of targets) {
    for (const result of await releaseAll(ctx, harness)) entries.push({ harness, result })
  }
  ctx.log(entries.length ? '\nSummary:' : `No plugins support ${targets.join(', ')}.`)
  for (const { harness, result } of entries) {
    const label = multi ? `${result.plugin} (${harness})` : result.plugin
    ctx.log(`  ${label}: ${'error' in result ? `FAILED: ${result.error}` : `${result.outcome} ${result.version}`}`)
  }
  return entries.every(({ result }) => !('error' in result))
}
