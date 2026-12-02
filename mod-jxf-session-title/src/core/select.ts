import { modelLabel, resolveModelSpec, type TitleModel } from './model.ts'
import type { ModelChoice } from './titler.ts'

export const AUTO_MODEL = 'auto'

export type ModelCandidate = TitleModel & {
  cost?: { input?: number; output?: number }
  reasoning?: boolean
}

const FAST_TIER_PATTERN = /(?:^|[-_.])(haiku|flash-lite|flash|nano|mini)(?:$|[-_.])/i
const PROVIDER_SEPARATOR = '/'
const WILDCARD = '*'
const REGEX_META = /[.+?^${}()|[\]\\]/g

// Title requests send far more prompt tokens than they receive in the reply.
const INPUT_COST_WEIGHT = 4
const OUTPUT_COST_WEIGHT = 1

export function isFastTier(modelId: string): boolean {
  return FAST_TIER_PATTERN.test(modelId)
}

export function matchesGlob(value: string, pattern: string): boolean {
  if (!pattern.includes(WILDCARD)) {
    return value === pattern
  }

  const escaped = pattern.replace(REGEX_META, '\\$&').replace(/\*+/g, '.*')

  return new RegExp(`^${escaped}$`).test(value)
}

function costScore(candidate: ModelCandidate): number {
  const input = candidate.cost?.input
  const output = candidate.cost?.output

  if (typeof input === 'number' && Number.isFinite(input) && input >= 0 && typeof output === 'number' && Number.isFinite(output) && output >= 0) {
    return input * INPUT_COST_WEIGHT + output * OUTPUT_COST_WEIGHT
  }

  return Number.POSITIVE_INFINITY
}

function compareCandidates(a: ModelCandidate, b: ModelCandidate, currentModel: TitleModel | undefined): number {
  const aFast = isFastTier(a.id)
  const bFast = isFastTier(b.id)

  if (aFast !== bFast) {
    return aFast ? -1 : 1
  }

  const currentProvider = currentModel?.provider
  const aSameProvider = currentProvider !== undefined && a.provider === currentProvider
  const bSameProvider = currentProvider !== undefined && b.provider === currentProvider

  if (aFast && aSameProvider !== bSameProvider) {
    return aSameProvider ? -1 : 1
  }

  const aCost = costScore(a)
  const bCost = costScore(b)

  if (aCost !== bCost) {
    return aCost - bCost
  }

  if (aSameProvider !== bSameProvider) {
    return aSameProvider ? -1 : 1
  }

  const aSameModel = aSameProvider && a.id === currentModel?.id
  const bSameModel = bSameProvider && b.id === currentModel?.id

  if (aSameModel !== bSameModel) {
    return aSameModel ? -1 : 1
  }

  return 0
}

function pickBest(candidates: readonly ModelCandidate[], currentModel: TitleModel | undefined): ModelCandidate | undefined {
  if (candidates.length === 0) {
    return undefined
  }

  return candidates.reduce((best, candidate) => (compareCandidates(candidate, best, currentModel) < 0 ? candidate : best))
}

function matchingCandidates(
  spec: string,
  available: readonly ModelCandidate[],
  currentProvider: string | undefined,
): ModelCandidate[] {
  if (spec === AUTO_MODEL) {
    return [...available]
  }

  const separator = spec.indexOf(PROVIDER_SEPARATOR)

  if (separator >= 0) {
    const providerPattern = spec.slice(0, separator)
    const idPattern = spec.slice(separator + 1)

    if (providerPattern === '' || idPattern === '') {
      return []
    }

    return available.filter(candidate => matchesGlob(candidate.provider, providerPattern) && matchesGlob(candidate.id, idPattern))
  }

  if (spec.includes(WILDCARD)) {
    return available.filter(candidate => matchesGlob(candidate.id, spec))
  }

  if (currentProvider === undefined || spec === '') {
    return []
  }

  return available.filter(candidate => candidate.provider === currentProvider && candidate.id === spec)
}

function unavailableReason(specs: readonly string[], currentProvider: string | undefined): string {
  const [spec] = specs

  if (specs.length === 1 && spec !== undefined) {

    if (spec === AUTO_MODEL) {
      return 'no available model for session title'
    }

    if (!spec.includes(WILDCARD)) {
      const resolved = resolveModelSpec(spec, currentProvider)

      return `model ${resolved === undefined ? spec : modelLabel(resolved)} is not available`
    }

    return `model ${spec} is not available`
  }

  return `none of the configured models (${specs.join(', ')}) is available`
}

export function selectModel(
  specs: readonly string[],
  available: readonly ModelCandidate[],
  currentModel: TitleModel | undefined,
): ModelChoice {
  for (const spec of specs) {
    const chosen = pickBest(matchingCandidates(spec, available, currentModel?.provider), currentModel)

    if (chosen !== undefined) {
      return { isAvailable: true, model: { provider: chosen.provider, id: chosen.id } }
    }
  }

  return { isAvailable: false, reason: unavailableReason(specs, currentModel?.provider) }
}
