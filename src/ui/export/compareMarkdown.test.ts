import { describe, expect, it } from 'vitest'
import twoVersions from '../../../samples/oncall-digest-two-versions.jsonl?raw'
import { parseLog } from '../../core/parse/detect.ts'
import { buildRuns } from '../../core/model/run.ts'
import { compareRuns } from '../../core/compare/compare.ts'
import { at, ev, runsFrom } from '../../test/helpers.ts'
import { compareMarkdown } from './compareMarkdown.ts'

describe('compareMarkdown', () => {
  it('names both runs, says where they differ and lists totals and every step', () => {
    const [a, b] = buildRuns(parseLog(twoVersions).events)
    const result = compareRuns(a!, b!)
    const md = compareMarkdown({ a: { run: a!, fileName: 'two.jsonl' }, b: { run: b!, fileName: 'two.jsonl' }, result })
    expect(md).toMatch(/^### Comparing oncall-digest \S+ and oncall-digest \S+\n/)
    expect(md).toContain(`- **A** oncall-digest`)
    expect(md).toContain(`\`${a!.id}\``)
    expect(md).toContain('| Metric | A | B | Change (B − A) |')
    expect(md).toMatch(/\n\| Cost \| \$\S+ (est\. )?\| \$\S+ (est\. )?\| [+−]\$/)
    const stepRows = md.split('\n').filter((l) => /^\| (\d+|–) \/ (\d+|–)/.test(l))
    expect(stepRows).toHaveLength(result.steps.length)
    expect(md).toContain(result.divergence ? 'The runs first differ at' : 'Both runs took the same steps')
    if (result.divergence) expect(md).toContain('**differs**')
  })

  it('keeps every step on one table row', () => {
    const run = (id: string, tool: string) =>
      runsFrom([
        ev({ type: 'model.call', id: `${id}m`, run_id: id, step: 1, ts: at(0), provider: 'p', model: 'm|x', duration_ms: 10, status: 'ok' }),
        ev({ type: 'tool.call', id: `${id}t`, run_id: id, step: 1, ts: at(1), tool, duration_ms: 10, status: 'error' }),
      ])[0]!
    const a = run('ra', 'read\nfile')
    const b = run('rb', 'write')
    const md = compareMarkdown({ a: { run: a, fileName: 'a.jsonl' }, b: { run: b, fileName: 'b.jsonl' }, result: compareRuns(a, b) })
    const rows = md.split('\n').filter((l) => /^\| (\d+|–) \/ (\d+|–)/.test(l))
    expect(rows).toEqual([
      expect.stringMatching(/^\| 1 \/ – \*\*differs\*\* \| m\\\|x → read file · .* · 1 error \| \*no matching step\* \|$/),
      expect.stringMatching(/^\| – \/ 1 \*\*differs\*\* \| \*no matching step\* \| m\\\|x → write · .* · 1 error \|$/),
    ])
  })
})
