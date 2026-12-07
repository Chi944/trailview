// Older GenAI conventions, and the OpenLLMetry (Traceloop) extensions many
// instrumentations still emit, put the same facts under other names. This
// fills in the current names from them, so the rest of the OTel adapter reads
// one shape. An attribute already set under its current name always wins.

type Attrs = Record<string, unknown>

const REQUEST_TYPES: Record<string, string> = {
  chat: 'chat',
  completion: 'text_completion',
  embedding: 'embeddings',
  rerank: 'rerank',
}

// traceloop.span.kind: an OpenLLMetry workflow is the run, its agents are sub-agents.
const SPAN_KINDS: Record<string, string> = {
  workflow: 'invoke_agent',
  agent: 'invoke_agent',
  tool: 'execute_tool',
}

const PROMPT = /^gen_ai\.prompt\.(\d+)\.(.+)$/
const COMPLETION = /^gen_ai\.completion\.(\d+)\.(.+)$/
const TOOL_CALL = /^tool_calls\.(\d+)\.(id|name|arguments)$/

export function normalizeLegacyAttrs(attrs: Attrs): void {
  const prompts = indexed(attrs, PROMPT)
  const completions = indexed(attrs, COMPLETION)

  if (attrs['gen_ai.operation.name'] === undefined) {
    const op = operationOf(attrs, prompts.length > 0 || completions.length > 0)
    if (op) attrs['gen_ai.operation.name'] = op
  }
  const op = attrs['gen_ai.operation.name']

  if (attrs['gen_ai.input.messages'] === undefined && prompts.length > 0) {
    attrs['gen_ai.input.messages'] = prompts.map((p) => ({ role: str(p.role) ?? 'user', parts: textParts(p.content) }))
  }
  if (attrs['gen_ai.output.messages'] === undefined && completions.length > 0) {
    attrs['gen_ai.output.messages'] = completions.map((c) => ({
      role: str(c.role) ?? 'assistant',
      parts: [...textParts(c.content), ...toolCallParts(c)],
    }))
  }
  if (attrs['gen_ai.response.finish_reasons'] === undefined) {
    const reasons = completions.map((c) => str(c.finish_reason)).filter((r): r is string => r !== undefined)
    const single = str(attrs['gen_ai.response.finish_reason']) ?? str(attrs['gen_ai.response.stop_reason'])
    if (reasons.length > 0) attrs['gen_ai.response.finish_reasons'] = reasons
    else if (single) attrs['gen_ai.response.finish_reasons'] = [single]
  }

  fill(attrs, 'gen_ai.usage.input_tokens', 'gen_ai.usage.prompt_tokens')
  fill(attrs, 'gen_ai.usage.output_tokens', 'gen_ai.usage.completion_tokens')
  fill(attrs, 'gen_ai.usage.cache_read.input_tokens', 'gen_ai.usage.cache_read_input_tokens')
  fill(attrs, 'gen_ai.usage.cache_creation.input_tokens', 'gen_ai.usage.cache_creation_input_tokens')

  const entity = str(attrs['traceloop.entity.name'])
  if (op === 'execute_tool') {
    fill(attrs, 'gen_ai.tool.name', 'traceloop.entity.name')
    fill(attrs, 'gen_ai.tool.call.arguments', 'traceloop.entity.input')
    fill(attrs, 'gen_ai.tool.call.result', 'traceloop.entity.output')
  } else if (op === 'invoke_agent') {
    if (attrs['gen_ai.agent.name'] === undefined) {
      const name = entity ?? str(attrs['traceloop.workflow.name'])
      if (name) attrs['gen_ai.agent.name'] = name
    }
    if (attrs['gen_ai.input.messages'] === undefined && attrs['traceloop.entity.input'] !== undefined) {
      attrs['gen_ai.input.messages'] = attrs['traceloop.entity.input']
    }
    if (attrs['gen_ai.output.messages'] === undefined) {
      const output = textOf(attrs['traceloop.entity.output'])
      if (output) attrs['gen_ai.output.messages'] = [{ role: 'assistant', parts: [{ type: 'text', content: output }] }]
    }
  }
}

function operationOf(attrs: Attrs, hasMessages: boolean): string | undefined {
  const requestType = str(attrs['llm.request.type'])
  if (requestType && REQUEST_TYPES[requestType]) return REQUEST_TYPES[requestType]
  const kind = str(attrs['traceloop.span.kind'])
  if (kind && SPAN_KINDS[kind]) return SPAN_KINDS[kind]
  // A span with flattened prompts or completions and a model is a model call.
  if (hasMessages && (str(attrs['gen_ai.request.model']) || str(attrs['gen_ai.response.model']))) return 'chat'
  return undefined
}

// Groups gen_ai.prompt.0.role, gen_ai.prompt.0.content, ... into one object per index, in order.
function indexed(attrs: Attrs, pattern: RegExp): Record<string, unknown>[] {
  const byIndex = new Map<number, Record<string, unknown>>()
  for (const key of Object.keys(attrs)) {
    const match = pattern.exec(key)
    if (!match) continue
    const index = Number(match[1])
    if (!Number.isSafeInteger(index)) continue
    const entry = byIndex.get(index) ?? Object.create(null)
    entry[match[2]!] = attrs[key]
    byIndex.set(index, entry)
  }
  return [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, entry]) => entry)
}

function textParts(content: unknown): { type: 'text'; content: string }[] {
  const text = textOf(content)
  return text ? [{ type: 'text', content: text }] : []
}

function toolCallParts(entry: Record<string, unknown>): { type: 'tool_call'; id?: string; name: string; arguments?: unknown }[] {
  const calls = new Map<number, Record<string, unknown>>()
  for (const [key, value] of Object.entries(entry)) {
    const match = TOOL_CALL.exec(key)
    if (!match) continue
    const index = Number(match[1])
    const call = calls.get(index) ?? {}
    call[match[2]!] = value
    calls.set(index, call)
  }
  return [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c]) => c)
    .filter((c) => str(c.name))
    .map((c) => ({ type: 'tool_call', ...(str(c.id) && { id: str(c.id) }), name: str(c.name)!, arguments: c.arguments }))
}

// Content may be plain text, or a JSON string of content blocks ([{type:"text",text:"..."}]).
function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.startsWith('[')) {
    try {
      const blocks = JSON.parse(trimmed) as unknown
      if (Array.isArray(blocks)) {
        const texts = blocks
          .map((b) => (typeof b === 'object' && b !== null ? (b as Record<string, unknown>).text : undefined))
          .filter((t): t is string => typeof t === 'string')
        if (texts.length > 0) return texts.join('\n')
      }
    } catch {
      // Not JSON: plain text that starts with a bracket.
    }
  }
  return value === '' ? undefined : value
}

function fill(attrs: Attrs, current: string, legacy: string): void {
  if (attrs[current] === undefined && attrs[legacy] !== undefined) attrs[current] = attrs[legacy]
}

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined)
