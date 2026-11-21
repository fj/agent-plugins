export type Cost = { usd: number; isLowerBound: boolean }

export const ZERO_COST: Cost = { usd: 0, isLowerBound: false }

export const USD_RECORD_DIGITS = 6
const USD_RECORD_SCALE = 10 ** USD_RECORD_DIGITS

export function roundUsd(usd: number): number {
  const rounded = Math.round(usd * USD_RECORD_SCALE) / USD_RECORD_SCALE

  return rounded === 0 ? 0 : rounded
}

export function roundCost(cost: Cost): Cost {
  return { usd: roundUsd(cost.usd), isLowerBound: cost.isLowerBound }
}

export function addCost(a: Cost, b: Cost): Cost {
  return { usd: roundUsd(a.usd + b.usd), isLowerBound: a.isLowerBound || b.isLowerBound }
}

export function isCost(value: unknown): value is Cost {
  const cost = value as Cost | undefined

  return (
    typeof cost?.usd === 'number' &&
    Number.isFinite(cost.usd) &&
    cost.usd >= 0 &&
    typeof cost.isLowerBound === 'boolean'
  )
}
