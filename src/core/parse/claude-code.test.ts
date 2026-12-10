import { describe, expect, it } from 'vitest'
import sample from '../../../samples/claude-code-flaky-test.jsonl?raw'
import { isClaudeCodeJsonl, parseClaudeCode } from './claude-code.ts'
import { parseLog } from './detect.ts'
import { buildRuns } from '../model/run.ts'
import type { KnownEvent } from '../schema/events.ts'

const T0 = Date.parse('2026-12-08T14:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const SESSION = 'sess-1'

let n = 0
function record(type: string, sec: number, fields: Record<string, unknown> = {}) {
  n += 1
  return { type, uuid: `u${n}`, parentUuid: null, sessionId: SESSION, version: '2.4.12', cwd: '/repo', timestamp: at(sec), isSidechain: false, ...fields }
}
const prompt = (sec: number, text: string, fields: Record<string, unknown> = {}) => record('user', sec, { message: { role: 'user', content: text }, ...fields })
const assistant = (sec: number, id: string, content: unknown[], fields: Record<string, unknown> = {}, usage: Record<string, unknown> = { input_tokens: 5, output_tokens: 40, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }) =>
  record('assistant', sec, { requestId: `req_${id}`, message: { id, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content, stop_reason: null, usage }, ...fields })
const toolUse = (id: string, name: string, input: unknown = {}) => ({ type: 'tool_use', id, name, input })
const result = (sec: number, toolId: string, content: unknown, fields: Record<string, unknown> = {}, isError = false) =>
  record('user', sec, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content, ...(isError && { is_error: true }) }] }, ...fields })

const jsonl = (records: unknown[]) => records.map((r) => JSON.stringify(r)).join('\n')

function parse(records: unknown[]) {
  const out = parseClaudeCode(jsonl(records))
  expect(out.issues).toEqual([])
  return out.events.map((e) => e.event as KnownEvent & Record<string, unknown>)
}

const ofType = <T extends string>(events: (KnownEvent & Record<string, unknown>)[], type: T) => events.filter((e) => e.type === type)

describe('Claude Code import', () => {
  it('detects transcripts, including ones that open with a summary, and nothing else', () => {
    expect(isClaudeCodeJsonl(sample)).toBe(true)
    expect(isClaudeCodeJsonl(jsonl([{ type: 'summary', summary: 'x', leafUuid: 'u1' }, prompt(0, 'hi')]))).toBe(true)
    expect(isClaudeCodeJsonl(JSON.stringify({ type: 'run.start', run_id: 'r1' }))).toBe(false)
    expect(isClaudeCodeJsonl(JSON.stringify({ type: 'user', message: {} }))).toBe(false)
    expect(isClaudeCodeJsonl('[{"type":"user","sessionId":"s","uuid":"u"}]')).toBe(false)
    expect(parseLog(sample).format).toBe('claude-code')
  })

  it('maps a session to one run with the first prompt as input and the last answer as output', () => {
    const events = parse([
      { type: 'summary', summary: 'Fix the build', leafUuid: 'u3' },
      prompt(0, 'Fix the build'),
      assistant(4, 'msg_1', [{ type: 'text', text: 'Done, it builds now.' }]),
    ])
    const start = ofType(events, 'run.start')[0]!
    expect(start).toMatchObject({ run_id: SESSION, ts: at(0), agent: { name: 'Claude Code', version: '2.4.12' }, input: 'Fix the build' })
    expect(start.attrs).toMatchObject({ source: 'claude-code', session_id: SESSION, summary: 'Fix the build', cwd: '/repo' })
    expect(ofType(events, 'run.end')[0]).toMatchObject({ status: 'succeeded', ts: at(4), output: 'Done, it builds now.' })
  })

  it('joins a response written over several lines into one model call, timed from the request', () => {
    const events = parse([
      prompt(0, 'Look at main.ts'),
      assistant(2, 'msg_1', [{ type: 'thinking', thinking: 'Read it first.' }], {}, { input_tokens: 5, output_tokens: 3 }),
      assistant(3, 'msg_1', [{ type: 'text', text: 'Reading it.' }], {}, { input_tokens: 5, output_tokens: 10 }),
      assistant(3.5, 'msg_1', [toolUse('t1', 'Read', { file_path: 'main.ts' })], {}, { input_tokens: 5, output_tokens: 31, cache_read_input_tokens: 900, cache_creation_input_tokens: 120 }),
      result(3.6, 't1', '1\tconsole.log(1)'),
      assistant(5, 'msg_2', [{ type: 'text', text: 'It logs 1.' }]),
    ])
    const calls = ofType(events, 'model.call')
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({
      ts: at(0),
      step: 1,
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      duration_ms: 3500,
      status: 'ok',
      output: { text: 'Reading it.', thinking: 'Read it first.', tool_calls: [{ id: 't1', name: 'Read', input: { file_path: 'main.ts' } }] },
      usage: { input_tokens: 5, output_tokens: 31, cache_read_tokens: 900, cache_write_tokens: 120 },
    })
    expect(calls[1]).toMatchObject({ ts: at(3.6), step: 2, duration_ms: 1400 })
    expect(ofType(events, 'tool.call')[0]).toMatchObject({ id: 't1', ts: at(3.5), step: 1, tool: 'Read', call_id: 't1', duration_ms: 100, status: 'ok', output: '1\tconsole.log(1)' })
  })

  it('marks failed tools as errors and keeps structured results without whole files', () => {
    const events = parse([
      prompt(0, 'Run the tests'),
      assistant(1, 'msg_1', [toolUse('t1', 'Bash', { command: 'npm test' })]),
      result(4, 't1', [{ type: 'text', text: 'Error: 1 failed' }], { toolUseResult: { stdout: '', stderr: '1 failed' } }, true),
      assistant(5, 'msg_2', [toolUse('t2', 'Edit', { file_path: 'a.ts' })]),
      result(5.1, 't2', 'Updated', { toolUseResult: { filePath: 'a.ts', originalFile: 'x'.repeat(1000), structuredPatch: [] } }),
      assistant(6, 'msg_3', [{ type: 'text', text: 'Fixed.' }]),
    ])
    const [bash, edit] = ofType(events, 'tool.call')
    expect(bash).toMatchObject({ status: 'error', duration_ms: 3000, output: 'Error: 1 failed', error: { type: 'tool_error', message: 'Error: 1 failed' }, attrs: { result: { stderr: '1 failed' } } })
    expect(edit!.attrs).toEqual({ result: { filePath: 'a.ts', structuredPatch: [] } })
  })

  it('turns a rejected permission prompt into a rejected approval with the reason the user gave', () => {
    const events = parse([
      prompt(0, 'Fix it, do not push'),
      assistant(1, 'msg_1', [toolUse('t1', 'Bash', { command: 'git push' })]),
      result(9, 't1', "The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\nDon't push.", {}, true),
      assistant(10, 'msg_2', [{ type: 'text', text: 'OK.' }]),
    ])
    expect(ofType(events, 'tool.call')).toEqual([])
    expect(ofType(events, 'approval.request')[0]).toMatchObject({ ts: at(1), approval_id: 't1-approval', action: 'Bash', summary: 'Bash: git push', call_id: 't1' })
    expect(ofType(events, 'approval.decision')[0]).toMatchObject({ ts: at(9), decision: 'rejected', by: { kind: 'human' }, reason: "Don't push." })
    const run = buildRuns(parseClaudeCode(jsonl([prompt(0, 'x'), assistant(1, 'm', [toolUse('t1', 'Bash')]), result(9, 't1', "The user doesn't want to proceed with this tool use.", {}, true)])).events)[0]!
    expect(run.totals.rejections).toBe(1)
    expect(run.totals.waitMs).toBe(8000)
  })

  it('reads API errors Claude Code retried as failed attempts of the next model call', () => {
    const overloaded = { status: 529, error: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }
    const events = parse([
      prompt(0, 'Go'),
      record('system', 3, { subtype: 'api_error', level: 'error', error: overloaded, retryAttempt: 1 }),
      record('system', 6, { subtype: 'api_error', level: 'error', error: overloaded, retryAttempt: 2 }),
      assistant(9, 'msg_1', [{ type: 'text', text: 'Hi.' }]),
    ])
    const calls = ofType(events, 'model.call')
    expect(calls.map((c) => [c.status, c.attempt, c.retry_of, c.step])).toEqual([
      ['error', undefined, undefined, 1],
      ['error', 2, calls[0]!.id, 1],
      ['ok', 3, calls[1]!.id, 1],
    ])
    expect(calls[0]!.error).toEqual({ type: 'overloaded_error', message: 'Overloaded', code: 529, retryable: true })
    expect(buildRuns(parseClaudeCode(jsonl([prompt(0, 'Go'), record('system', 3, { subtype: 'api_error', level: 'error', error: overloaded }), assistant(9, 'm', [{ type: 'text', text: 'Hi.' }])])).events)[0]!.totals.retries).toBe(1)
  })

  it('shows errors Claude Code displayed as assistant messages, and skips its "no response requested" filler', () => {
    const synthetic = (sec: number, text: string) => record('assistant', sec, { isApiErrorMessage: true, message: { id: `s${sec}`, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } })
    const events = parse([prompt(0, 'Go'), synthetic(2, 'API Error: Request timed out.'), synthetic(3, 'No response requested.')])
    expect(ofType(events, 'model.call')).toEqual([])
    expect(ofType(events, 'error').map((e) => e.error)).toEqual([{ type: 'api_error', message: 'API Error: Request timed out.' }])
  })

  it('does not call a new prompt\'s first request a retry of one Claude Code gave up on', () => {
    const overloaded = { status: 529, error: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }
    const synthetic = (sec: number, text: string) => record('assistant', sec, { isApiErrorMessage: true, message: { id: `s${sec}`, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } })
    const events = parse([
      prompt(0, 'Go'),
      record('system', 3, { subtype: 'api_error', level: 'error', error: overloaded }),
      synthetic(4, 'API Error: Overloaded'),
      prompt(10, 'Try again'),
      assistant(12, 'msg_1', [{ type: 'text', text: 'Hi.' }]),
    ])
    const calls = ofType(events, 'model.call')
    expect(calls.map((c) => [c.status, c.attempt, c.retry_of, c.step])).toEqual([
      ['error', undefined, undefined, 1],
      ['ok', undefined, undefined, 2],
    ])
    expect(ofType(events, 'run.end')[0]).toMatchObject({ status: 'succeeded', output: 'Hi.' })
  })

  it('ends the run as failed when its last request failed and was never answered', () => {
    const overloaded = { status: 529, error: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }
    const synthetic = (sec: number, text: string) => record('assistant', sec, { isApiErrorMessage: true, message: { id: `s${sec}`, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } })
    const events = parse([prompt(0, 'Go'), record('system', 3, { subtype: 'api_error', level: 'error', error: overloaded }), synthetic(4, 'API Error: Overloaded')])
    expect(ofType(events, 'run.end')[0]).toMatchObject({ status: 'failed', error: { type: 'overloaded_error', message: 'Overloaded', code: 529 } })
    const timedOut = parse([prompt(0, 'Go'), synthetic(2, 'API Error: Request timed out.')])
    expect(ofType(timedOut, 'run.end')[0]).toMatchObject({ status: 'failed', error: { type: 'api_error', message: 'API Error: Request timed out.' } })
  })

  it('nests a sub-agent sidechain under the Task call that ran it, by agent id', () => {
    const side = { isSidechain: true, agentId: 'ag1' }
    const events = parse([
      prompt(0, 'Find the bug'),
      assistant(1, 'msg_1', [toolUse('task1', 'Task', { description: 'Search', subagent_type: 'Explore', prompt: 'Find it' })]),
      prompt(1.1, 'Find it', side),
      assistant(2, 'msg_s1', [toolUse('g1', 'Grep', { pattern: 'bug' })], { ...side, message: { id: 'msg_s1', model: 'claude-haiku-5-5', content: [toolUse('g1', 'Grep')] } }),
      result(2.2, 'g1', 'a.ts:1', side),
      assistant(3, 'msg_s2', [{ type: 'text', text: 'It is in a.ts.' }], side),
      result(3.1, 'task1', [{ type: 'text', text: 'It is in a.ts.' }], { toolUseResult: { status: 'completed', agentId: 'ag1' } }),
      assistant(4, 'msg_2', [{ type: 'text', text: 'Found it.' }]),
    ])
    const agent = ofType(events, 'agent.call')[0]!
    expect(agent).toMatchObject({ id: 'task1', agent: { name: 'Explore' }, call_id: 'task1', duration_ms: 2100, status: 'ok', output: 'It is in a.ts.' })
    const nested = events.filter((e) => e.parent_id === 'task1')
    expect(nested.map((e) => e.type)).toEqual(['model.call', 'tool.call', 'model.call'])
    expect(nested.map((e) => e.step)).toEqual([1, 1, 2])
    // The sub-agent's prompt is not the run's input or a log line.
    expect(ofType(events, 'log')).toEqual([])
  })

  it('nests a sidechain with no agent id under the Task call it ran during', () => {
    const side = { isSidechain: true }
    const events = parse([
      prompt(0, 'Go'),
      assistant(1, 'msg_1', [toolUse('task1', 'Agent', { description: 'Look around', prompt: 'Look' })]),
      assistant(2, 'msg_s1', [{ type: 'text', text: 'Nothing here.' }], side),
      result(3, 'task1', 'Nothing here.'),
    ])
    expect(ofType(events, 'agent.call')[0]).toMatchObject({ agent: { name: 'Look around' } })
    expect(ofType(events, 'model.call').find((c) => c.parent_id === 'task1')).toBeDefined()
  })

  it('leaves a tool that never returned as unfinished, with no run end', () => {
    const events = parse([prompt(0, 'Deploy'), assistant(1, 'msg_1', [toolUse('t1', 'Bash', { command: 'make deploy' })])])
    expect(ofType(events, 'tool.start')[0]).toMatchObject({ id: 't1', tool: 'Bash', ts: at(1), input: { command: 'make deploy' } })
    expect(ofType(events, 'run.end')).toEqual([])
  })

  it('logs later prompts, interruptions and compaction, and skips meta and repeated records', () => {
    const later = prompt(5, 'Now add a test')
    const events = parse([
      prompt(0, 'Fix it'),
      prompt(0.5, '<local-command-caveat>ignore</local-command-caveat>', { isMeta: true }),
      assistant(1, 'msg_1', [{ type: 'text', text: 'Fixed.' }]),
      prompt(2, '[Request interrupted by user]'),
      later,
      later,
      record('system', 6, { subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 155000 } }),
    ])
    expect(ofType(events, 'log').map((e) => [e.level, e.message])).toEqual([
      ['warn', 'Interrupted by the user'],
      ['info', 'User: Now add a test'],
      ['info', 'Conversation compacted (auto, 155,000 tokens before)'],
    ])
  })

  it('splits a file with two sessions into two runs and reports bad lines', () => {
    const other = { sessionId: 'sess-2' }
    const text = jsonl([prompt(0, 'One'), assistant(1, 'm1', [{ type: 'text', text: 'a' }]), prompt(10, 'Two', other), assistant(11, 'm2', [{ type: 'text', text: 'b' }], other)]) + '\n{not json\n{"type":"user"}'
    const out = parseClaudeCode(text)
    expect(buildRuns(out.events).map((r) => r.id)).toEqual(['sess-1', 'sess-2'])
    expect(out.issues.map((i) => [i.line, i.severity])).toEqual([
      [5, 'error'],
      [6, 'warning'],
    ])
  })

  it('reads the bundled sample: a sub-agent, a retry, a failed test run and a rejected push', () => {
    const { events, issues } = parseClaudeCode(sample)
    expect(issues).toEqual([])
    const run = buildRuns(events)[0]!
    expect(run.status).toBe('succeeded')
    expect(run.totals).toMatchObject({ modelCalls: 14, toolCalls: 9, retries: 1, approvals: 1, rejections: 1 })
    expect(run.items.some((i) => (i.depth ?? 0) === 1)).toBe(true)
  })
})
