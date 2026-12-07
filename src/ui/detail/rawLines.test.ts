import { describe, expect, it } from 'vitest'
import { parseJsonl } from '../../core/parse/jsonl.ts'
import { parseOtlp } from '../../core/parse/otel.ts'
import otel from '../../../samples/otel-support-refund.json?raw'
import { ev } from '../../test/helpers.ts'
import { rawLines } from './rawLines.ts'

describe('rawLines', () => {
  it('gives each event as one JSONL line that parses back to the same event', () => {
    const text = [ev({ type: 'log', id: 'a', message: 'one\ntwo' }), ev({ type: 'log', id: 'b', message: 'm' })].join('\n')
    const { events } = parseJsonl(text)
    const lines = rawLines(events)
    expect(lines.split('\n')).toHaveLength(2)
    expect(parseJsonl(lines).events.map((e) => e.event)).toEqual(events.map((e) => e.event))
  })

  it('writes events read from another format in Trailview format', () => {
    const { events } = parseOtlp(otel)
    const line = rawLines([events.find((e) => e.event.type === 'model.call')!])
    expect(parseJsonl(line).issues).toEqual([])
    expect(JSON.parse(line)).toMatchObject({ type: 'model.call', run_id: expect.any(String) })
  })
})
