import type { Run } from '../../core/model/run.ts'
import type { StepPair, StepSummary, TotalsRow } from '../../core/compare/compare.ts'
import { formatDuration, formatTokens, formatUsd } from '../format.ts'

// Text shared by the compare view and its Markdown export.

export function describeDivergence(pair: StepPair | undefined): string {
  if (!pair) return 'Both runs took the same steps, calling the same models and tools, and their approvals ended the same way.'
  if (pair.a && pair.b) return `The runs first differ at A step ${pair.a.step} / B step ${pair.b.step}, where an approval ended differently.`
  if (pair.a) return `The runs first differ at A step ${pair.a.step}, which B has no matching step for.`
  return `The runs first differ at B step ${pair.b!.step}, which A has no matching step for.`
}

export function describeStep(step: StepSummary): string {
  return `${step.models.join(', ') || 'no model call'}${step.tools.length ? ` → ${step.tools.join(', ')}` : ''}`
}

export function stepStats(step: StepSummary): string {
  return `${formatTokens(step.inputTokens)} in / ${formatTokens(step.outputTokens)} out · ${formatUsd(step.costUsd)} · ${formatDuration(step.durationMs)}`
}

export function formatValue(row: TotalsRow, value: number, run: Run): string {
  if (row.key === 'wallMs' || row.key === 'waitMs') return formatDuration(value)
  if (row.key === 'costUsd') return `${formatUsd(value)}${run.totals.costEstimated ? ' est.' : ''}`
  return formatTokens(value)
}

export function formatDelta(row: TotalsRow): string {
  if (row.delta === 0) return 'same'
  const sign = row.delta > 0 ? '+' : '−'
  const size = Math.abs(row.delta)
  let text: string
  if (row.key === 'wallMs' || row.key === 'waitMs') text = formatDuration(size)
  else if (row.key === 'costUsd') text = formatUsd(size)
  else text = formatTokens(size)
  const pct = row.a !== 0 ? ` (${sign}${Math.round((size / row.a) * 100)}%)` : ''
  return `${sign}${text}${pct}`
}

export function deltaClass(row: TotalsRow): string | undefined {
  if (row.delta === 0) return 'muted'
  if (!row.lowerIsBetter) return undefined
  return row.delta > 0 ? 'delta delta--worse' : 'delta delta--better'
}
