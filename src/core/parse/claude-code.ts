import { SCHEMA_VERSION } from '../schema/events.ts'
import { validateEvents, type EventRecord, type ParseIssue, type ParseResult } from './jsonl.ts'

// Adapter from Claude Code session transcripts to Trailview events. Claude Code
// writes one JSONL file per session under ~/.claude/projects/<project>/, one
// record per line: user and assistant messages, system notices and summaries.
// See docs/schema.md for the mapping.

const RECORD_TYPES = new Set(['user', 'assistant', 'system', 'summary', 'file-history-snapshot', 'queue-operation'])
// Tools that hand work to a sub-agent. Claude Code renamed Task to Agent.
const AGENT_TOOLS = new Set(['Task', 'Agent'])
const REJECTED = "The user doesn't want to proceed with this tool use"
const INTERRUPTED = '[Request interrupted by user'

interface Line {
  line: number
  value: Record<string, unknown>
}

interface ToolUse {
  id: string
  name: string
  input: unknown
  startMs: number
  step: number
  line: number
}

interface ModelCall {
  messageId: string
  value: Record<string, unknown>
  texts: string[]
  thinking: string[]
  toolCalls: { id: string; name: string; input?: unknown }[]
}

// One conversation: the session's main thread, or a sub-agent's sidechain.
interface Scope {
  key: string
  step: number
  prevMs?: number
  firstMs?: number
  open?: ModelCall
  pending: Map<string, ToolUse>
  events: EventRecord[]
  lastText?: string
  model?: string
  // The last request that failed with an API error, which the next call retries.
  failed?: { id: string; attempt: number }
  // The error that ended the last request, while no later call has succeeded.
  lastError?: { type: string; message: string; code?: number }
}

// True when the first records of the text are Claude Code transcript lines.
export function isClaudeCodeJsonl(text: string): boolean {
  const body = text.replace(/^\uFEFF/, '').trimStart()
  if (!body.startsWith('{')) return false
  let start = 0
  for (let checked = 0; checked < 5 && start < body.length; checked++) {
    let end = body.indexOf('\n', start)
    if (end === -1) end = body.length
    const raw = body.slice(start, end).trim()
    start = end + 1
    if (raw === '') continue
    if (raw.length > 1_000_000) return false
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      return false
    }
    if (!isObject(value) || typeof value.type !== 'string' || !RECORD_TYPES.has(value.type)) return false
    // Summaries and snapshots come first in some files and carry no session id.
    if (typeof value.sessionId === 'string' && (typeof value.uuid === 'string' || typeof value.timestamp === 'string')) return true
  }
  return false
}

export function parseClaudeCode(text: string): ParseResult {
  const issues: ParseIssue[] = []
  const sessions = new Map<string, Line[]>()
  const summaries = new Map<string, string>()
  const seen = new Set<string>()

  text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .forEach((raw, index) => {
      if (raw.trim() === '') return
      const line = index + 1
      let value: unknown
      try {
        value = JSON.parse(raw)
      } catch (err) {
        issues.push({ line, severity: 'error', message: `Not valid JSON: ${(err as Error).message}` })
        return
      }
      if (!isObject(value)) {
        issues.push({ line, severity: 'error', message: 'Expected a transcript record' })
        return
      }
      if (value.type === 'summary') {
        const leaf = str(value.leafUuid)
        const summary = str(value.summary)
        if (leaf && summary) summaries.set(leaf, summary)
        return
      }
      if (value.type !== 'user' && value.type !== 'assistant' && value.type !== 'system') return
      // A resumed session repeats earlier records; the first copy wins.
      const uuid = str(value.uuid)
      if (uuid) {
        if (seen.has(uuid)) return
        seen.add(uuid)
      }
      const sessionId = str(value.sessionId)
      if (!sessionId) {
        issues.push({ line, severity: 'warning', message: 'Skipped a record with no sessionId' })
        return
      }
      const list = sessions.get(sessionId) ?? []
      list.push({ line, value })
      sessions.set(sessionId, list)
    })

  if (sessions.size === 0 && issues.length === 0) {
    issues.push({ line: 1, severity: 'error', message: 'No Claude Code messages found' })
  }

  const records: EventRecord[] = []
  for (const [sessionId, lines] of sessions) records.push(...sessionToEvents(sessionId, lines, summaries, issues))
  return validateEvents(records, issues)
}

function sessionToEvents(sessionId: string, lines: Line[], summaries: Map<string, string>, issues: ParseIssue[]): EventRecord[] {
  const scopes = new Map<string, Scope>()
  const scopeOf = (key: string) => {
    let scope = scopes.get(key)
    if (!scope) scopes.set(key, (scope = { key, step: 0, pending: new Map(), events: [] }))
    return scope
  }
  const root = scopeOf('root')
  const add = (scope: Scope, line: number, value: Record<string, unknown>) =>
    scope.events.push({ line, value: { run_id: sessionId, ...value } })

  // Sub-agent calls by tool-use id, and the sidechain each one ran, when known.
  const agentCalls: { id: string; startMs: number; endMs: number; agentId?: string; value: Record<string, unknown> }[] = []

  let firstMs: number | undefined
  let lastMs: number | undefined
  let prompt: string | undefined
  let summary: string | undefined
  let meta: { version?: string; cwd?: string; gitBranch?: string } = {}

  const closeModel = (scope: Scope) => {
    const call = scope.open
    if (!call) return
    const output: Record<string, unknown> = {}
    const text = call.texts.join('\n\n')
    if (text) output.text = text
    if (call.toolCalls.length) output.tool_calls = call.toolCalls
    if (call.thinking.length) output.thinking = call.thinking.join('\n\n')
    if (Object.keys(output).length) call.value.output = output
    if (text) scope.lastText = text
    scope.open = undefined
  }

  for (const { line, value } of lines) {
    const ms = timeMs(value.timestamp) ?? lastMs
    if (ms === undefined) {
      issues.push({ line, severity: 'warning', message: 'Skipped a record with no timestamp' })
      continue
    }
    firstMs ??= ms
    lastMs = Math.max(lastMs ?? ms, ms)
    if (!summary) summary = summaries.get(str(value.uuid) ?? '')
    meta = {
      version: meta.version ?? str(value.version),
      cwd: meta.cwd ?? str(value.cwd),
      gitBranch: meta.gitBranch ?? str(value.gitBranch),
    }

    const sidechain = value.isSidechain === true
    const scope = sidechain ? scopeOf(`agent:${str(value.agentId) ?? 'sidechain'}`) : root
    scope.firstMs ??= ms
    const message = isObject(value.message) ? value.message : {}
    const id = str(value.uuid) ?? `${sessionId}-${line}`

    if (value.type === 'system') {
      closeModel(scope)
      const level = str(value.level)
      const content = str(value.content)
      if (value.subtype === 'compact_boundary') {
        const info = isObject(value.compactMetadata) ? value.compactMetadata : {}
        const tokens = num(info.preTokens)
        const trigger = str(info.trigger)
        const details = [trigger, tokens !== undefined && `${tokens.toLocaleString('en-US')} tokens before`].filter(Boolean).join(', ')
        add(scope, line, { type: 'log', id, ts: iso(ms), ...stepOf(scope), level: 'info', message: `Conversation compacted${details ? ` (${details})` : ''}` })
      } else if (value.subtype === 'api_error') {
        // A failed request Claude Code will retry: a failed model call the next call retries.
        const startMs = Math.min(scope.prevMs ?? ms, ms)
        const failed = scope.failed
        const attempt = failed ? failed.attempt + 1 : 1
        if (!failed) scope.step += 1
        const error = apiError(value.error, content)
        scope.lastError = error
        add(scope, line, {
          type: 'model.call',
          id,
          ts: iso(startMs),
          step: Math.max(scope.step, 1),
          provider: 'anthropic',
          model: scope.model ?? 'unknown',
          duration_ms: Math.round(ms - startMs),
          status: 'error',
          error: { ...error, retryable: true },
          ...(failed && { attempt, retry_of: failed.id }),
        })
        scope.failed = { id, attempt }
      } else if (level === 'error') {
        add(scope, line, { type: 'error', id, ts: iso(ms), ...stepOf(scope), error: { type: str(value.subtype) ?? 'system_error', message: content ?? 'Claude Code reported an error' } })
      } else if (level === 'warning' && content) {
        add(scope, line, { type: 'log', id, ts: iso(ms), ...stepOf(scope), level: 'warn', message: content })
      }
      scope.prevMs = ms
      continue
    }

    if (value.type === 'assistant') {
      const model = str(message.model) ?? 'unknown'
      const blocks = Array.isArray(message.content) ? message.content.filter(isObject) : typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : []
      // Claude Code writes an error it shows the user as an assistant message from no model.
      if (value.isApiErrorMessage === true || model === '<synthetic>') {
        closeModel(scope)
        const text = blocks.map((b) => str(b.text)).filter(Boolean).join('\n') || 'API error'
        if (text.startsWith('No response requested')) continue
        // Claude Code gave up on the request, so the next call is a new request, not a retry.
        scope.failed = undefined
        scope.lastError ??= { type: 'api_error', message: text }
        add(scope, line, { type: 'error', id, ts: iso(ms), ...stepOf(scope), error: { type: 'api_error', message: text } })
        scope.prevMs = ms
        continue
      }
      // One response is split over several lines, one per content block, that share the message id.
      const messageId = str(message.id) ?? str(value.requestId) ?? id
      let call = scope.open?.messageId === messageId ? scope.open : undefined
      if (!call) {
        closeModel(scope)
        const failed = scope.failed
        scope.failed = undefined
        scope.lastError = undefined
        if (!failed) scope.step += 1
        scope.model = model
        const startMs = Math.min(scope.prevMs ?? ms, ms)
        call = {
          messageId,
          texts: [],
          thinking: [],
          toolCalls: [],
          value: {
            type: 'model.call',
            id,
            ts: iso(startMs),
            step: scope.step,
            provider: 'anthropic',
            model,
            duration_ms: Math.round(ms - startMs),
            status: 'ok',
            ...(failed && { attempt: failed.attempt + 1, retry_of: failed.id }),
            ...(str(value.requestId) && { attrs: { request_id: str(value.requestId), message_id: str(message.id) } }),
          },
        }
        add(scope, line, call.value)
        // add() copies the value; keep the stored copy so later lines update it.
        call.value = scope.events[scope.events.length - 1]!.value as Record<string, unknown>
        scope.open = call
      }
      call.value.duration_ms = Math.max(0, Math.round(ms - Date.parse(call.value.ts as string)))
      const usage = usageOf(message.usage)
      if (usage) call.value.usage = usage
      const stop = str(message.stop_reason)
      if (stop) call.value.stop_reason = stop
      for (const block of blocks) {
        if (block.type === 'text' && str(block.text)) call.texts.push(block.text as string)
        else if (block.type === 'thinking' && str(block.thinking)) call.thinking.push(block.thinking as string)
        else if (block.type === 'tool_use') {
          const toolId = str(block.id)
          const name = str(block.name) ?? 'tool'
          if (!toolId) continue
          call.toolCalls.push({ id: toolId, name, ...(block.input !== undefined && { input: block.input }) })
          scope.pending.set(toolId, { id: toolId, name, input: block.input, startMs: ms, step: scope.step, line })
        }
      }
      scope.prevMs = ms
      continue
    }

    // A user record: a typed prompt, or the results of the tools the model asked for.
    closeModel(scope)
    const content = message.content
    const userBlocks = Array.isArray(content) ? content.filter(isObject) : []
    if (typeof content === 'string' || !userBlocks.some((b) => b.type === 'tool_result')) {
      const text = typeof content === 'string' ? content : userBlocks.map((b) => str(b.text)).filter(Boolean).join('\n')
      if (value.isMeta !== true && text.trim() !== '' && !sidechain) {
        // A new prompt or an interrupt after a failed request: the next call is not a retry of it.
        scope.failed = undefined
        if (text.startsWith(INTERRUPTED)) {
          add(scope, line, { type: 'log', id, ts: iso(ms), ...stepOf(scope), level: 'warn', message: 'Interrupted by the user' })
        } else if (value.isCompactSummary === true) {
          add(scope, line, { type: 'log', id, ts: iso(ms), ...stepOf(scope), level: 'info', message: 'Summary of the conversation so far', attrs: { summary: text } })
        } else if (prompt === undefined) {
          prompt = text
        } else {
          add(scope, line, { type: 'log', id, ts: iso(ms), ...stepOf(scope), level: 'info', message: `User: ${text}` })
        }
      }
      scope.prevMs = ms
      continue
    }

    for (const block of userBlocks) {
      if (block.type !== 'tool_result') continue
      const toolId = str(block.tool_use_id)
      const use = toolId ? scope.pending.get(toolId) : undefined
      if (!use) continue
      scope.pending.delete(use.id)
      const text = resultText(block.content)
      const isError = block.is_error === true
      const common = { ts: iso(use.startMs), step: use.step }
      const duration_ms = Math.max(0, Math.round(ms - use.startMs))

      if (isError && text.startsWith(REJECTED)) {
        const approvalId = `${use.id}-approval`
        const said = /the user said:\s*([\s\S]*)$/i.exec(text)?.[1]?.trim()
        add(scope, use.line, { type: 'approval.request', id: `${use.id}-request`, ...common, approval_id: approvalId, action: use.name, summary: describeInput(use.name, use.input), call_id: use.id, policy: 'Claude Code permission prompt' })
        add(scope, line, { type: 'approval.decision', id: `${use.id}-decision`, ts: iso(ms), step: use.step, approval_id: approvalId, decision: 'rejected', by: { kind: 'human' }, ...(said && { reason: said }) })
        continue
      }

      const structured = isObject(value.toolUseResult) ? withoutBulk(value.toolUseResult) : undefined
      if (AGENT_TOOLS.has(use.name) && !sidechain) {
        const input = isObject(use.input) ? use.input : {}
        const agentValue: Record<string, unknown> = {
          type: 'agent.call',
          id: use.id,
          ...common,
          agent: { name: str(input.subagent_type) ?? str(input.description) ?? 'sub-agent' },
          call_id: use.id,
          duration_ms,
          status: isError ? 'error' : 'ok',
          ...(use.input !== undefined && { input: use.input }),
          ...(text && { output: text }),
          ...(isError && { error: { type: 'tool_error', message: text.slice(0, 500) || 'Sub-agent failed' } }),
        }
        add(scope, use.line, agentValue)
        agentCalls.push({ id: use.id, startMs: use.startMs, endMs: ms, agentId: structured ? str(structured.agentId) : undefined, value: agentValue })
        continue
      }

      add(scope, use.line, {
        type: 'tool.call',
        id: use.id,
        ...common,
        tool: use.name,
        call_id: use.id,
        duration_ms,
        status: isError ? 'error' : 'ok',
        ...(use.input !== undefined && { input: use.input }),
        ...(text !== '' && { output: text }),
        ...(isError && { error: { type: 'tool_error', message: text.slice(0, 500) || 'Tool failed' } }),
        ...(structured && { attrs: { result: structured } }),
      })
    }
    scope.prevMs = ms
  }

  for (const scope of scopes.values()) closeModel(scope)

  // Calls the model made that never got a result: the session stopped while they ran.
  for (const scope of scopes.values()) {
    for (const use of scope.pending.values()) {
      add(scope, use.line, { type: 'tool.start', id: use.id, ts: iso(use.startMs), step: use.step, tool: use.name, call_id: use.id, ...(use.input !== undefined && { input: use.input }) })
    }
  }

  // Nest each sidechain under the sub-agent call that ran it: by agent id, else by time.
  const out: EventRecord[] = [...root.events]
  for (const scope of scopes.values()) {
    if (scope === root) continue
    const agentId = scope.key.slice('agent:'.length)
    const owner =
      agentCalls.find((c) => c.agentId === agentId) ??
      agentCalls.find((c) => scope.firstMs !== undefined && scope.firstMs >= c.startMs && scope.firstMs <= c.endMs)
    for (const record of scope.events) {
      if (owner) (record.value as Record<string, unknown>).parent_id = owner.id
      out.push(record)
    }
    if (owner && scope.lastText && owner.value.output === undefined) owner.value.output = scope.lastText
  }

  if (firstMs === undefined) return []
  out.unshift({
    line: lines[0]!.line,
    value: {
      type: 'run.start',
      v: SCHEMA_VERSION,
      run_id: sessionId,
      id: `${sessionId}-start`,
      ts: iso(firstMs),
      agent: { name: 'Claude Code', ...(meta.version && { version: meta.version }) },
      ...(prompt !== undefined && { input: prompt }),
      attrs: {
        source: 'claude-code',
        session_id: sessionId,
        ...(summary && { summary }),
        ...(meta.cwd && { cwd: meta.cwd }),
        ...(meta.gitBranch && { git_branch: meta.gitBranch }),
      },
    },
  })
  // A tool still running when the file ends means the session did not finish.
  if ([...scopes.values()].some((s) => s.pending.size > 0)) return out
  out.push({
    line: lines[lines.length - 1]!.line,
    value: {
      type: 'run.end',
      run_id: sessionId,
      id: `${sessionId}-end`,
      ts: iso(lastMs ?? firstMs),
      // A session whose last request failed and was never answered ended on that error.
      ...(root.lastError ? { status: 'failed', error: root.lastError } : { status: 'succeeded' }),
      ...(root.lastText !== undefined && { output: root.lastText }),
    },
  })
  return out
}

function stepOf(scope: Scope): { step?: number } {
  return scope.step > 0 ? { step: scope.step } : {}
}

function usageOf(usage: unknown): Record<string, number> | undefined {
  if (!isObject(usage)) return undefined
  const input = count(usage.input_tokens)
  const output = count(usage.output_tokens)
  if (input === undefined && output === undefined) return undefined
  const read = count(usage.cache_read_input_tokens)
  const write = count(usage.cache_creation_input_tokens)
  return {
    input_tokens: input ?? 0,
    output_tokens: output ?? 0,
    ...(read !== undefined && { cache_read_tokens: read }),
    ...(write !== undefined && { cache_write_tokens: write }),
  }
}

// API errors nest the provider's error: { status, error: { error: { type, message } } }.
function apiError(value: unknown, fallback: string | undefined): { type: string; message: string; code?: number } {
  let type: string | undefined
  let message: string | undefined
  let code: number | undefined
  for (let node = value, depth = 0; isObject(node) && depth < 5; node = node.error, depth++) {
    if (str(node.type) && node.type !== 'error') type = node.type as string
    message = str(node.message) ?? message
    code ??= num(node.status)
  }
  return { type: type ?? 'api_error', message: message ?? fallback ?? 'API request failed', ...(code !== undefined && { code }) }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(isObject)
    .map((b) => (b.type === 'text' ? (str(b.text) ?? '') : b.type === 'image' ? '[image]' : ''))
    .filter(Boolean)
    .join('\n')
}

// The approval summary: the command or file the rejected tool would have touched.
function describeInput(name: string, input: unknown): string {
  if (!isObject(input)) return name
  const detail = str(input.command) ?? str(input.file_path) ?? str(input.url) ?? str(input.pattern) ?? str(input.description)
  return detail ? `${name}: ${detail}` : name
}

// Edit and Write results repeat the whole file; that is left out to keep the log small.
function withoutBulk(result: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...result }
  delete rest.originalFile
  return rest
}

const MAX_DATE_MS = 8.64e15
function timeMs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_DATE_MS ? ms : undefined
}

const iso = (ms: number) => new Date(ms).toISOString()
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined)
