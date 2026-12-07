import { describe, expect, it } from 'vitest'
import { buildRuns } from '../model/run.ts'
import { parseOtlp } from './otel.ts'
import { normalizeLegacyAttrs } from './otel-legacy.ts'

const normalized = (attrs: Record<string, unknown>) => {
  const copy = { ...attrs }
  normalizeLegacyAttrs(copy)
  return copy
}

describe('normalizeLegacyAttrs', () => {
  it('reads flattened prompts and completions, with tool calls, into messages', () => {
    const attrs = normalized({
      'llm.request.type': 'chat',
      'gen_ai.request.model': 'gpt-4o',
      'gen_ai.prompt.1.role': 'user',
      'gen_ai.prompt.1.content': 'Refund order 42',
      'gen_ai.prompt.0.role': 'system',
      'gen_ai.prompt.0.content': 'You are support.',
      'gen_ai.completion.0.role': 'assistant',
      'gen_ai.completion.0.content': 'Looking it up.',
      'gen_ai.completion.0.finish_reason': 'tool_calls',
      'gen_ai.completion.0.tool_calls.0.id': 'call_1',
      'gen_ai.completion.0.tool_calls.0.name': 'lookup_order',
      'gen_ai.completion.0.tool_calls.0.arguments': '{"id":42}',
    })
    expect(attrs['gen_ai.operation.name']).toBe('chat')
    expect(attrs['gen_ai.input.messages']).toEqual([
      { role: 'system', parts: [{ type: 'text', content: 'You are support.' }] },
      { role: 'user', parts: [{ type: 'text', content: 'Refund order 42' }] },
    ])
    expect(attrs['gen_ai.output.messages']).toEqual([
      {
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Looking it up.' },
          { type: 'tool_call', id: 'call_1', name: 'lookup_order', arguments: '{"id":42}' },
        ],
      },
    ])
    expect(attrs['gen_ai.response.finish_reasons']).toEqual(['tool_calls'])
  })

  it('orders prompts by number, not as text', () => {
    const attrs: Record<string, unknown> = {}
    for (const i of [10, 2, 1]) attrs[`gen_ai.prompt.${i}.content`] = `p${i}`
    const messages = normalized({ 'gen_ai.request.model': 'm', ...attrs })['gen_ai.input.messages'] as { parts: { content: string }[] }[]
    expect(messages.map((m) => m.parts[0]!.content)).toEqual(['p1', 'p2', 'p10'])
  })

  it('reads content given as a JSON list of content blocks', () => {
    const attrs = normalized({ 'gen_ai.request.model': 'm', 'gen_ai.completion.0.content': '[{"type":"text","text":"a"},{"type":"text","text":"b"}]' })
    expect(attrs['gen_ai.output.messages']).toEqual([{ role: 'assistant', parts: [{ type: 'text', content: 'a\nb' }] }])
  })

  it('maps the older token names and OpenLLMetry cache counts', () => {
    expect(
      normalized({
        'gen_ai.usage.prompt_tokens': 120,
        'gen_ai.usage.completion_tokens': 8,
        'gen_ai.usage.cache_read_input_tokens': 100,
        'gen_ai.usage.cache_creation_input_tokens': 5,
      }),
    ).toMatchObject({
      'gen_ai.usage.input_tokens': 120,
      'gen_ai.usage.output_tokens': 8,
      'gen_ai.usage.cache_read.input_tokens': 100,
      'gen_ai.usage.cache_creation.input_tokens': 5,
    })
  })

  it('reads OpenLLMetry span kinds: workflows and agents as agents, tools as tool calls', () => {
    expect(normalized({ 'traceloop.span.kind': 'workflow', 'traceloop.workflow.name': 'support' })).toMatchObject({
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'support',
    })
    expect(normalized({ 'traceloop.span.kind': 'tool', 'traceloop.entity.name': 'refund', 'traceloop.entity.input': '{"id":1}', 'traceloop.entity.output': '"ok"' })).toMatchObject({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'refund',
      'gen_ai.tool.call.arguments': '{"id":1}',
      'gen_ai.tool.call.result': '"ok"',
    })
    expect(normalized({ 'traceloop.span.kind': 'task' })['gen_ai.operation.name']).toBeUndefined()
  })

  it('never overrides an attribute set under its current name', () => {
    const attrs = normalized({
      'gen_ai.operation.name': 'generate_content',
      'llm.request.type': 'chat',
      'gen_ai.usage.input_tokens': 1,
      'gen_ai.usage.prompt_tokens': 99,
      'gen_ai.input.messages': 'current',
      'gen_ai.prompt.0.content': 'legacy',
    })
    expect(attrs).toMatchObject({ 'gen_ai.operation.name': 'generate_content', 'gen_ai.usage.input_tokens': 1, 'gen_ai.input.messages': 'current' })
  })

  it('leaves spans with no GenAI facts alone', () => {
    expect(normalized({ 'http.method': 'GET' })).toEqual({ 'http.method': 'GET' })
    expect(normalized({ 'gen_ai.prompt.0.content': 'no model, so not a model call' })['gen_ai.operation.name']).toBeUndefined()
  })
})

// An OpenLLMetry trace as the Traceloop SDK exports it: a workflow, a task, a
// chat call with flattened prompts, and a tool.
const T0 = 1792404000n * 1_000_000_000n
const at = (sec: number) => String(T0 + BigInt(Math.round(sec * 1e9)))
const kv = (key: string, value: string | number) =>
  typeof value === 'number' ? { key, value: { intValue: String(value) } } : { key, value: { stringValue: value } }
const span = (id: string, parent: string | undefined, start: number, end: number, attrs: Record<string, string | number>) => ({
  traceId: 'tr',
  spanId: id,
  ...(parent && { parentSpanId: parent }),
  name: id,
  startTimeUnixNano: at(start),
  endTimeUnixNano: at(end),
  attributes: Object.entries(attrs).map(([k, v]) => kv(k, v)),
  status: { code: 0 },
})
const OPENLLMETRY = JSON.stringify({
  resourceSpans: [
    {
      resource: { attributes: [kv('service.name', 'support-bot')] },
      scopeSpans: [
        {
          spans: [
            span('wf', undefined, 0, 10, { 'traceloop.span.kind': 'workflow', 'traceloop.entity.name': 'refund_flow', 'traceloop.entity.output': 'Refunded order 42.' }),
            span('task', 'wf', 0.5, 9, { 'traceloop.span.kind': 'task', 'traceloop.entity.name': 'plan' }),
            span('llm', 'task', 1, 3, {
              'llm.request.type': 'chat',
              'gen_ai.system': 'OpenAI',
              'gen_ai.request.model': 'gpt-4o',
              'gen_ai.response.model': 'gpt-4o-2024-08-06',
              'gen_ai.prompt.0.role': 'user',
              'gen_ai.prompt.0.content': 'Refund order 42',
              'gen_ai.completion.0.role': 'assistant',
              'gen_ai.completion.0.finish_reason': 'tool_calls',
              'gen_ai.completion.0.tool_calls.0.name': 'refund',
              'gen_ai.completion.0.tool_calls.0.arguments': '{"order":42}',
              'gen_ai.usage.prompt_tokens': 50,
              'gen_ai.usage.completion_tokens': 12,
            }),
            span('tool', 'task', 3, 5, { 'traceloop.span.kind': 'tool', 'traceloop.entity.name': 'refund', 'traceloop.entity.input': '{"order":42}', 'traceloop.entity.output': '{"ok":true}' }),
          ],
        },
      ],
    },
  ],
})

describe('parseOtlp on an OpenLLMetry trace', () => {
  it('turns the workflow into the run, the chat span into a model call and the tool span into a tool call', () => {
    const parsed = parseOtlp(OPENLLMETRY)
    expect(parsed.issues.filter((i) => i.severity === 'error')).toEqual([])
    const ev = new Map(parsed.events.map((e) => [e.event.id, e.event as Record<string, unknown>]))
    expect(ev.get('llm')).toMatchObject({
      type: 'model.call',
      provider: 'OpenAI',
      model: 'gpt-4o-2024-08-06',
      stop_reason: 'tool_calls',
      usage: { input_tokens: 50, output_tokens: 12 },
      output: { tool_calls: [{ name: 'refund', input: { order: 42 } }] },
    })
    expect(ev.get('tool')).toMatchObject({ type: 'tool.call', tool: 'refund', input: { order: 42 }, output: { ok: true } })
    const [run] = buildRuns(parsed.events)
    expect(run).toMatchObject({ id: 'tr', status: 'succeeded', agent: { name: 'refund_flow' } })
    expect(ev.get('wf-end')).toMatchObject({ output: 'Refunded order 42.' })
    expect(parsed.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: '1 span(s) without gen_ai.operation.name were skipped' }))
  })
})
