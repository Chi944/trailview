import type { RunComparison, StepSummary } from '../../core/compare/compare.ts'
import type { Run } from '../../core/model/run.ts'
import { runLabel } from '../compare/labels.ts'
import { describeDivergence, describeStep, formatDelta, formatValue, stepStats } from '../compare/text.ts'
import { cell } from './markdown.ts'

interface Side {
  run: Run
  fileName: string
}

interface CompareMarkdownInput {
  a: Side
  b: Side
  result: RunComparison
}

// A comparison of two runs as Markdown, for a pull request that changes an
// agent: which runs, where they first differ, the totals and every step.
export function compareMarkdown({ a, b, result }: CompareMarkdownInput): string {
  const lines = [
    `### Comparing ${cell(runLabel(a.run))} and ${cell(runLabel(b.run))}`,
    '',
    `- **A** ${side(a)}`,
    `- **B** ${side(b)}`,
    '',
    describeDivergence(result.divergence),
    '',
    '| Metric | A | B | Change (B − A) |',
    '| --- | --- | --- | --- |',
    ...result.totals.map((row) => `| ${row.label} | ${formatValue(row, row.a, a.run)} | ${formatValue(row, row.b, b.run)} | ${formatDelta(row)} |`),
    '',
    '| Steps (A / B) | A | B |',
    '| --- | --- | --- |',
    ...result.steps.map(
      (pair) => `| ${pair.a?.step ?? '–'} / ${pair.b?.step ?? '–'}${pair.differs ? ' **differs**' : ''} | ${step(pair.a)} | ${step(pair.b)} |`,
    ),
  ]
  if (result.steps.length === 0) lines.push('| | Neither run has numbered steps. | |')
  lines.push('', 'Compared with Trailview.')
  return lines.join('\n') + '\n'
}

function side({ run, fileName }: Side): string {
  return [cell(runLabel(run)), `\`${run.id}\``, run.status, cell(fileName), ...(run.events.length ? [new Date(run.startMs).toISOString()] : [])].join(' · ')
}

function step(summary: StepSummary | undefined): string {
  if (!summary) return '*no matching step*'
  const approvals = summary.approvals.map((a) => `approval for ${a.action}: ${a.decision ?? 'no decision'}`)
  const errors = summary.errors ? [`${summary.errors} error${summary.errors > 1 ? 's' : ''}`] : []
  return cell([describeStep(summary), stepStats(summary), ...errors, ...approvals].join(' · '))
}
