# Trailview JSONL format, version 1

A Trailview log is a text file with one JSON object per line. Each line is one event in an agent run. This page is the reference for writing those files; the zod schemas in [`src/core/schema/events.ts`](../src/core/schema/events.ts) are the executable version.

## Design decisions

- **Steps are a field.** Each event carries an optional `step` number instead of separate step start and end events.
- **Calls are written when they finish.** One line per finished model or tool call, with `ts` as its start time and `duration_ms`. A crash loses only the call that was in flight.
- **Cost comes from the log when present.** If a `model.call` has `cost_usd` the viewer uses it; otherwise it estimates from a bundled price table (or `run.start.pricing`) and labels the figure "est.". Estimates include cache reads and writes.

## Principles

- **One JSON object per line, UTF-8.** Blank lines are ignored. A file may hold several runs; every line carries `run_id`.
- **Append-friendly.** An agent writes each line when the thing it describes has finished, so a log stays valid if the process dies (only an in-flight call is lost).
- **Forgiving reader, strict writer.** The viewer validates each line with zod. A bad line is skipped and listed in an Issues panel with its line number; it never blocks the rest of the file. Unknown fields are kept and shown in the raw view. Unknown `type` values render as a generic row.
- **The viewer computes totals.** Token and cost totals, durations and retry counts are derived from the events, never trusted from a summary line.
- **Small vocabulary.** Eight event types cover the MVP. Steps are a number on each event rather than separate events.

## Common envelope (every line)

| Field | Type | Req. | Notes |
|---|---|---|---|
| `type` | string | yes | One of the event types below. |
| `run_id` | string | yes | Groups lines into runs. |
| `id` | string | yes | Unique within the run. Other events refer to it. |
| `ts` | string | yes | ISO 8601 UTC with milliseconds. For calls, this is the **start** time. |
| `step` | integer ≥ 1 | no | The agent-loop iteration this event belongs to. The timeline groups by it. |
| `parent_id` | string | no | The `id` of the event this one is nested under, usually the `agent.call` of the sub-agent that wrote it. See *Sub-agents* below. |
| `attrs` | object | no | Free-form extra data, shown in the detail panel as key/value pairs. |

Ordering: the viewer sorts by `ts`, then by file order for ties.

## Event types

**`run.start`**: one per run, first line.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `v` | integer | yes | Schema version. `1` for this proposal. |
| `agent` | `{ name, version? }` | yes | |
| `input` | any JSON | no | The task the run was given. |
| `pricing` | object | no | Per-model price overrides, `{ "<model>": { "input_per_mtok": n, "output_per_mtok": n, "cache_read_per_mtok"?: n, "cache_write_per_mtok"?: n } }`. Without cache prices a cache read costs 0.1× input and a cache write 1.25× input. |

**`run.end`**: one per run, last line. If missing, the run is shown as *incomplete*.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `status` | `"succeeded" \| "failed" \| "cancelled"` | yes | |
| `output` | any JSON | no | Final answer. |
| `error` | Error | no | When `status` is `failed`. |

**`model.call`**: one finished request to a model.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `provider` | string | yes | e.g. `anthropic`, `openai`. |
| `model` | string | yes | Used to look up price. |
| `duration_ms` | integer | yes | |
| `status` | `"ok" \| "error"` | yes | |
| `input` | any JSON | no | Messages sent. Optional so people can keep prompts out of logs. |
| `output` | `{ text?, tool_calls?: [{ id, name, input }] }` | no | `tool_calls[].id` links to `tool.call.call_id`. |
| `stop_reason` | string | no | e.g. `end_turn`, `tool_use`, `max_tokens`. |
| `usage` | `{ input_tokens, output_tokens, cache_read_tokens?, cache_write_tokens? }` | no | Integers. |
| `cost_usd` | number | no | If absent, the viewer estimates from its price table and marks the figure "est.". |
| `start_id` | string | no | The `id` of the `model.start` line this call finishes. |
| `attempt`, `retry_of`, `error` | | no | See *Retries* below. |

**`tool.call`**: one finished tool execution.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `tool` | string | yes | Tool name. |
| `call_id` | string | no | The model's tool-call id that asked for this. |
| `duration_ms` | integer | yes | |
| `status` | `"ok" \| "error"` | yes | |
| `input`, `output` | any JSON | no | |
| `approval_id` | string | no | Set when the call ran after an approval. |
| `start_id` | string | no | The `id` of the `tool.start` line this call finishes. |
| `attempt`, `retry_of`, `error` | | no | See *Retries* below. |

**`model.start`** / **`tool.start`** (optional): written when a call begins, so a call that never returns still shows up if the agent crashes or is killed. Fields: the same identifying fields as the finished call (`provider` and `model`, or `tool` with optional `call_id` and `approval_id`), plus optional `input`, `attempt` and `retry_of`.

A start line is folded into the finished call whose `start_id` names it, or, for tools, the `tool.call` with the same `call_id`. A start line with no finished call is shown as an **unfinished** call: status error, with an "unfinished" badge, lasting from its start until the last moment the log covers. It counts as a call and an error in the totals. Writers that only log finished calls can ignore these lines.

**`agent.call`**: the run handed work to a sub-agent.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `agent` | `{ name, version? }` | yes | The sub-agent. |
| `duration_ms` | integer | yes | |
| `status` | `"ok" \| "error"` | yes | |
| `call_id` | string | no | The model tool-call id that asked for the sub-agent (a `Task` tool, for example). |
| `input`, `output` | any JSON | no | The task it was given and what it returned. |
| `error` | Error | no | When `status` is `error`. |

**`approval.request`**: the agent paused for a person.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `approval_id` | string | yes | |
| `action` | string | yes | Usually the tool name. |
| `summary` | string | yes | One line shown in the timeline. |
| `call_id` | string | no | The model tool-call the approval gates. |
| `policy` | string | no | Why approval was needed. |

**`approval.decision`**: the person's answer.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `approval_id` | string | yes | Matches the request. |
| `decision` | `"approved" \| "rejected"` | yes | |
| `by` | `{ kind: "human" \| "policy", name? }` | yes | |
| `reason` | string | no | |

The viewer computes wait time as `decision.ts − request.ts`. A rejected request has no `tool.call`; the agent's next `model.call` shows what it did instead.

The audit trail links the three by `approval_id` and flags records that break this pattern: a `tool.call` carrying the id of a rejected approval, a decision or `tool.call` whose `approval_id` was never requested, and a request with no decision.

**`error`**: an error not tied to one call (crash, config problem). Fields: `error` (required).

**`log`**: a free-text note from the agent. Fields: `level` (`debug|info|warn`), `message`.

## Sub-agents

Every event a sub-agent writes sets `parent_id` to the `id` of its `agent.call`. A sub-agent that starts its own sub-agent writes another `agent.call` with `parent_id` set the same way, so nesting can go as deep as the agents do. `parent_id` may also name a `tool.call` when a tool runs an agent internally.

The timeline lists nested events straight under the row that started them, indented, in the step of that row; the sub-agent's own `step` numbers show in its events' details. A row with nested events has a "N nested" badge: click it, or press ← and → on the row, to fold and unfold it. The detail panel adds the nested events' model calls, tool calls, tokens and cost. Run totals include every nested call, because it was really spent. A failed `agent.call` is marked as an error on its row and shows under "Errors only", but the run's error total counts only the failed calls and `error` events inside it, so one failure is not counted twice.

An event whose `parent_id` names nothing in the run is shown at the top level.

## Shared shapes

**Error**: `{ type: string, message: string, retryable?: boolean, code?: string | number }`

**Retries**: a retried call is a new event with `attempt` (1-based) and `retry_of` (the `id` of the failed attempt). The failed attempt keeps `status: "error"` and its `error`. The timeline shows the chain as one row with a "2 attempts" badge that expands; the totals count every attempt's tokens and cost, because they were really spent.

## Payload size

Any `input` or `output` may be replaced by `{ "truncated": true, "bytes": n, "preview": "…" }`. The viewer shows the preview and the original size.

## OpenTelemetry import

Trailview also opens OpenTelemetry traces in OTLP/JSON: the format the Collector's file exporter writes, one export request per line, or a single exported document. The format is detected from the content, so the file name does not matter. A file whose first line is a Trailview event (it has `type` and `run_id`) is always read as Trailview JSONL, even when its payloads hold another format's keys. Spans are read using the [GenAI semantic conventions](https://github.com/open-telemetry/semantic-conventions-genai) as of October 2026. Those conventions are still marked as in development, so names may change.

| OTel | Trailview |
|---|---|
| trace | one run; `run_id` is the trace id |
| outermost span with `gen_ai.operation.name` = `invoke_agent` | `run.start` and `run.end` (agent from `gen_ai.agent.name` and `gen_ai.agent.version`, input and output from `gen_ai.input.messages` and `gen_ai.output.messages`) |
| no `invoke_agent` span | the run spans the first to the last GenAI span; the agent is `service.name`, and the run failed if any span failed |
| `chat`, `text_completion`, `generate_content` | `model.call` |
| `execute_tool` | `tool.call` (`gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`) |
| nested `invoke_agent` | `agent.call`; the spans under it nest under it and number their own steps |
| any other GenAI operation (`embeddings`, `retrieval`, memory operations) | a generic row of type `otel.<operation>` with the span attributes |
| span without `gen_ai.operation.name` | skipped, with one warning giving the count |
| `gen_ai.provider.name`, `gen_ai.response.model` (else `gen_ai.request.model`) | `provider`, `model` |
| `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` | `usage.input_tokens`, `usage.output_tokens` |
| `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens` | `usage.cache_read_tokens`, `usage.cache_write_tokens` |
| first of `gen_ai.response.finish_reasons` | `stop_reason` |
| `text` and `tool_call` parts of `gen_ai.output.messages` | `output.text`, `output.tool_calls` |
| span start time and duration | `ts`, `duration_ms` |
| span status `ERROR`, `error.type`, status message or `exception.message` | `status: "error"`, `error.type`, `error.message` |

**Older conventions and OpenLLMetry.** Many instrumentations, including OpenLLMetry (the Traceloop SDK), still write earlier names. Trailview reads them where the current name is missing, so the table above applies to them too:

| Older or OpenLLMetry attribute | Read as |
|---|---|
| `llm.request.type` `chat`, `completion`, `embedding` | `gen_ai.operation.name` `chat`, `text_completion`, `embeddings` |
| `traceloop.span.kind` `workflow` or `agent` | `invoke_agent` (name from `traceloop.entity.name`, else `traceloop.workflow.name`; input and output from `traceloop.entity.input` and `traceloop.entity.output`) |
| `traceloop.span.kind` `tool` | `execute_tool` (`traceloop.entity.name`, `traceloop.entity.input`, `traceloop.entity.output`) |
| a span with `gen_ai.prompt.<n>.*` or `gen_ai.completion.<n>.*` and a model, but no operation | `chat` |
| `gen_ai.prompt.<n>.role` and `.content` | `gen_ai.input.messages` |
| `gen_ai.completion.<n>.role`, `.content`, `.finish_reason`, `.tool_calls.<m>.id`, `.name`, `.arguments` | `gen_ai.output.messages` and `gen_ai.response.finish_reasons` |
| `gen_ai.usage.prompt_tokens`, `gen_ai.usage.completion_tokens` | `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` |
| `gen_ai.usage.cache_read_input_tokens`, `gen_ai.usage.cache_creation_input_tokens` | the cache read and write counts |

OpenLLMetry `task` spans have no GenAI operation, so they are skipped like other non-GenAI spans; the calls inside them still show.

OTel counts cached tokens inside `gen_ai.usage.input_tokens`. Trailview keeps them separate, so `usage.input_tokens` is the OTel input count minus the cache read and write counts.

OTel has no steps, retries or approvals, so Trailview derives or reads them:

- **Steps:** each model call starts a new step, and tool calls and other rows belong to the step of the model call before them.
- **Retries:** a model call that follows a failed call to the same model, with no tool call between, is its retry. A tool call that reuses the `gen_ai.tool.call.id` of a failed tool call is its retry.
- **Approvals:** span events named `trailview.approval.request` and `trailview.approval.decision` on an `execute_tool` span, with these attributes:

| Attribute | On | Maps to |
|---|---|---|
| `trailview.approval.id` | both (required) | `approval_id` |
| `trailview.approval.action` | request | `action` (defaults to the tool name) |
| `trailview.approval.summary` | request | `summary` |
| `trailview.approval.policy` | request | `policy` |
| `trailview.approval.decision` | decision | `decision`: `approved` or `rejected` |
| `trailview.approval.by.kind`, `trailview.approval.by.name` | decision | `by.kind` (defaults to `human`), `by.name` |
| `trailview.approval.reason` | decision | `reason` |

See [`samples/otel-support-refund.json`](../samples/otel-support-refund.json) for a complete trace.

## LangSmith import

Trailview opens LangSmith run exports, the run objects the LangSmith SDK's `list_runs` returns for LangChain and LangGraph traces, saved as a JSON array, as `{ "runs": [...] }`, as one run with nested `child_runs`, or as one run per line. Times without a UTC offset are read as UTC, as LangSmith writes them.

| LangSmith | Trailview |
|---|---|
| `trace_id` | one run; `run_id` is the trace id |
| the root run (no `parent_run_id`) | `run.start` and `run.end` (agent from `name` and `extra.metadata.revision_id`, input from `inputs`, output from `outputs`, `status: "failed"` when the root has an `error`) |
| `run_type: "llm"` | `model.call` |
| `run_type: "tool"` | `tool.call` (tool from `name`, input from `inputs`, output from `outputs.output`, unwrapping a `ToolMessage`) |
| `run_type: "chain"`, `"prompt"`, `"parser"` | not shown, because they wrap the calls above (LangGraph nodes, for example); one that failed without a failed run inside it becomes an `error` row |
| any other run type (`retriever`, `embedding`) | a generic row of type `langsmith.<run_type>` with the name, inputs and outputs |
| `extra.metadata.ls_provider`, else the model class (`ChatAnthropic`, `ChatOpenAI`, ...) | `provider` |
| `extra.metadata.ls_model_name`, else `extra.invocation_params.model` | `model` |
| the first generation's message: text content, `tool_calls`, `response_metadata.stop_reason` | `output.text`, `output.tool_calls`, `stop_reason` |
| the message's `usage_metadata` (else `llm_output.token_usage`, else `prompt_tokens` and `completion_tokens`) | `usage`; `input_token_details.cache_read` and `cache_creation` become `cache_read_tokens` and `cache_write_tokens` |
| `total_cost` | `cost_usd` |
| `error` (`Type: message` or `Type('message')`, then a traceback) | `status: "error"`, `error.type`, `error.message` (the first line only) |

LangChain counts cached tokens inside `input_tokens`, so `usage.input_tokens` is that count minus the cache read and write counts, as with OpenTelemetry.

A run exported while it was still going has no `end_time` and no `error`. Such an `llm` or `tool` run becomes a `model.start` or `tool.start` line and shows as unfinished; a root still running gets no `run.end`, so the run shows as incomplete.

Steps, retries and call ids are derived the same way as for OpenTelemetry: each model call starts a step; a model call straight after a failed call to the same model is its retry; a tool run straight after a failed run of the same tool is its retry. A tool run with no `tool_call_id` is matched to the first unanswered tool call of the same name from the model call before it.

Approvals are read from run `events` named `trailview.approval.request` and `trailview.approval.decision` on a tool run. Their `kwargs` use Trailview's own field names: `approval_id` (required), `action`, `summary` and `policy` on the request, and `decision`, `by: { kind, name }` and `reason` on the decision. An approval gate inside the tool can append them to its run's events.

See [`samples/langsmith-sql-analyst.json`](../samples/langsmith-sql-analyst.json) for a complete export.

---

## OpenAI Agents SDK import

The Agents SDK has no export file of its own, so Trailview reads the objects its tracing API returns: `trace.export()` and `span.export()`, as one JSON object per line, as a JSON array, or as a `{ "object": "list", "data": [...] }` page from the traces API. A span written once when it starts and again when it ends is read as one call, keeping the finished copy.

A `TracingProcessor` writes the file. The SDK leaves the model, usage and output off a `response` span (it keeps only the response id), so the processor copies them on; without that you still get every call and its timing, but no tokens or cost.

```python
import json
from agents import add_trace_processor
from agents.tracing.processor_interface import TracingProcessor

class TrailviewProcessor(TracingProcessor):
    def __init__(self, path="trace.jsonl"):
        self.out = open(path, "a")

    def write(self, item):
        self.out.write(json.dumps(item.export()) + "\n")
        self.out.flush()

    def on_trace_start(self, trace): self.write(trace)
    def on_trace_end(self, trace): self.write(trace)
    def on_span_start(self, span): self.write(span)       # so a crash still shows the call

    def on_span_end(self, span):
        data = getattr(span.span_data, "response", None)  # the Responses API result
        if data is not None:
            span.span_data.model = data.model
            span.span_data.usage = data.usage.model_dump() if data.usage else None
            span.span_data.output = [item.model_dump() for item in data.output]
        self.write(span)

    def shutdown(self): self.out.close()
    def force_flush(self): self.out.flush()

add_trace_processor(TrailviewProcessor())
```

| Agents SDK | Trailview |
|---|---|
| a trace | one run; its `trace_id` is the `run_id` |
| `workflow_name`, `group_id`, `metadata` | the agent name (unless it is the SDK's default `Agent workflow`, when the first agent's name is used), and `attrs` |
| the first top-level `agent` span | `run.start` and `run.end`; the run's input is the first user message sent to a model, its output the last text the finishing agent produced |
| every later `agent` span (a handoff target, or an agent run as a tool) | `agent.call`, with the work inside it nested under it; one started inside a `function` span hangs off that `tool.call` and takes its input |
| `response` and `generation` spans | `model.call` (model, `input`, usage, text and tool calls from `output`; Responses API output items or Chat Completions messages) |
| `function` spans | `tool.call` (tool from `name`, `input` and `output` parsed when they are JSON strings, MCP details kept in `attrs.mcp`) |
| `handoff` spans | a `log` row, "Handoff: triage → refund" |
| `guardrail` spans | a `log` row when it passed, an `error` row of type `guardrail_tripwire` when `triggered` is true |
| `mcp_tools` spans | a `log` row naming the server and how many tools it listed |
| any other span type (`transcription`, `speech`) | a generic row of type `openai.<type>` with the span's data |
| `error: { message, data }` | `status: "error"`, `error.type` from `data.type` (else the span kind), `error.message` from `data.error`, else `message` |
| `usage.input_tokens_details.cached_tokens` | `cache_read_tokens` |

OpenAI counts cached tokens inside `input_tokens`, so `usage.input_tokens` is that count minus the cached one, as with OpenTelemetry and LangSmith. The SDK logs no cost, so every figure is estimated from the viewer's price table and marked "est.". `provider` is read from a routed model id (`anthropic/claude-sonnet-5-5`), else guessed from the model name, else `openai`.

Each agent counts its own steps, retries and pending tool calls, so a handoff target starts again at step 1. A model call straight after a failed call to the same model is its retry; a `function` span straight after a failed span for the same tool is its retry, and inherits its call id. A tool is matched to the first unanswered tool call of the same name from the model call before it.

A span with no `ended_at` becomes a `model.start` or `tool.start` line and shows as unfinished; a top-level agent still running means the run has no `run.end` and shows as incomplete.

Approvals have no span of their own. Trailview reads `custom` spans named `trailview.approval.request` and `trailview.approval.decision`, whose `data` uses Trailview's own field names: `approval_id` (required), `action`, `summary`, `call_id` and `policy` on the request, and `decision`, `by: { kind, name }` and `reason` on the decision. The approved tool's next call picks up the `approval_id`. An approval gate can write them with `custom_span(name="trailview.approval.request", data={...})`.

See [`samples/openai-agents-support-triage.json`](../samples/openai-agents-support-triage.json) for a complete trace.

---

## Claude Code import

Claude Code keeps every session as a JSONL file in `~/.claude/projects/<project>/<session-id>.jsonl`, one record per line. Trailview opens these files as they are. It recognises one from its first records: `type` is `user`, `assistant` or `system` and there is a `sessionId` (a leading `summary` or `file-history-snapshot` line is skipped).

| Claude Code | Trailview |
|---|---|
| a `sessionId` | one run, with that id as the `run_id`; a file holding several sessions gives several runs |
| the session's first record, `version`, `cwd`, `gitBranch` and a `summary` line | `run.start`: agent `Claude Code` with that version; `attrs.cwd`, `attrs.git_branch`, `attrs.summary` |
| the first prompt you typed | the run's `input` |
| later prompts | a `log` row, "User: …" |
| `assistant` lines that share a `message.id` (one response is written one content block per line) | one `model.call`, `provider: "anthropic"`, timed from the record before it to the response's last line; text, `thinking` and `tool_use` blocks become `output.text`, `output.thinking` and `output.tool_calls`; the last `stop_reason` and `usage` are kept |
| `usage.cache_read_input_tokens`, `usage.cache_creation_input_tokens` | `cache_read_tokens`, `cache_write_tokens` (Anthropic already counts them apart from `input_tokens`) |
| a `tool_use` block and the `tool_result` that answers it | `tool.call`: `tool` from `name`, `input`, `output` from the result's text, `status: "error"` when `is_error`; timed from the `tool_use` line to the result; the record's `toolUseResult` is kept in `attrs.result`, without `originalFile` |
| a `Task` or `Agent` tool call | `agent.call`, named from `subagent_type` (else `description`), with the sub-agent's answer as `output` |
| sidechain records (`isSidechain: true`) | the sub-agent's own calls, nested under the `Task` call whose result has the same `agentId`, else the one running at that time; each sub-agent counts its own steps |
| a `tool_result` that says "The user doesn't want to proceed with this tool use" | an `approval.request` (action: the tool, summary: its command or file) and a rejected `approval.decision` by a human, with what you typed as the `reason`; no `tool.call`, since the tool never ran |
| `system` records of subtype `api_error` | a failed `model.call` with the provider's error type, message and status code, which the next model call retries (`attempt`, `retry_of`) |
| other `system` records at level `error`; assistant messages Claude Code wrote itself (`isApiErrorMessage`, model `<synthetic>`) | an `error` row |
| `compact_boundary` records, and "[Request interrupted by user]" | a `log` row |

Each response that is not a retry starts a new step. Records Claude Code marks `isMeta` and repeated records with a `uuid` already read (a resumed session repeats earlier ones) are skipped. Costs are estimated from the viewer's price table and marked "est.".

A `tool_use` with no result means the session stopped while that tool ran: it becomes a `tool.start` and shows as unfinished, and the run has no `run.end`. Otherwise the run ends with the time of its last record and the last text the main conversation produced as its `output`. If the main conversation's last request failed and no later call succeeded, the run ends with `status: "failed"` and that request's error. An API error is only read as retried by the next model call when no new prompt came in between. Claude Code logs no approval for a tool you allowed, so only rejections show in the approvals lane.

See [`samples/claude-code-flaky-test.jsonl`](../samples/claude-code-flaky-test.jsonl) for a complete session.

---

## Example run (13 events)

This is a condensed version of the run bundled as [`samples/oncall-digest.jsonl`](../samples/oncall-digest.jsonl), and is kept verbatim in [`src/test/schema-example.jsonl`](../src/test/schema-example.jsonl), where the unit tests check it against the table below; the bundled file adds a log lookup, an on-call schedule lookup, full prompts and outputs, and costs at current list prices. An on-call digest agent looks up yesterday's failed jobs (the first lookup times out and is retried), drafts an email to the whole engineering list, gets **rejected**, re-targets the on-call engineer, gets **approved**, sends, and finishes. Prices are illustrative.

```jsonl
{"type":"run.start","v":1,"run_id":"run_7f3a","id":"e01","ts":"2026-10-18T09:14:02.120Z","agent":{"name":"oncall-digest","version":"0.4.2"},"input":"Summarise yesterday's failed jobs and email the on-call engineer.","attrs":{"env":"local"}}
{"type":"model.call","run_id":"run_7f3a","id":"e02","ts":"2026-10-18T09:14:02.300Z","step":1,"provider":"anthropic","model":"claude-sonnet-5-5","duration_ms":2140,"status":"ok","input":[{"role":"user","content":"Summarise yesterday's failed jobs and email the on-call engineer."}],"output":{"text":"I'll look up yesterday's failed jobs.","tool_calls":[{"id":"tu_1","name":"query_jobs","input":{"status":"failed","since":"2026-10-17"}}]},"stop_reason":"tool_use","usage":{"input_tokens":1820,"output_tokens":96},"cost_usd":0.0069}
{"type":"tool.call","run_id":"run_7f3a","id":"e03","ts":"2026-10-18T09:14:04.460Z","step":1,"tool":"query_jobs","call_id":"tu_1","input":{"status":"failed","since":"2026-10-17"},"duration_ms":10000,"status":"error","attempt":1,"error":{"type":"timeout","message":"jobs API did not respond within 10s","retryable":true}}
{"type":"tool.call","run_id":"run_7f3a","id":"e04","ts":"2026-10-18T09:14:15.480Z","step":1,"tool":"query_jobs","call_id":"tu_1","input":{"status":"failed","since":"2026-10-17"},"duration_ms":840,"status":"ok","attempt":2,"retry_of":"e03","output":{"count":3,"jobs":[{"id":"job_812","name":"nightly-backup","error":"disk quota exceeded"},{"id":"job_815","name":"invoice-sync","error":"401 from billing API"},{"id":"job_820","name":"search-reindex","error":"OOM killed"}]}}
{"type":"model.call","run_id":"run_7f3a","id":"e05","ts":"2026-10-18T09:14:16.400Z","step":2,"provider":"anthropic","model":"claude-sonnet-5-5","duration_ms":5200,"status":"ok","output":{"text":"Drafting the summary email.","tool_calls":[{"id":"tu_2","name":"send_email","input":{"to":"eng-all@example.com","subject":"3 failed jobs on 17 Oct","body":"nightly-backup: disk quota exceeded\ninvoice-sync: 401 from billing API\nsearch-reindex: OOM killed"}}]},"stop_reason":"tool_use","usage":{"input_tokens":4310,"output_tokens":412},"cost_usd":0.0191}
{"type":"approval.request","run_id":"run_7f3a","id":"e06","ts":"2026-10-18T09:14:21.650Z","step":2,"approval_id":"ap_1","call_id":"tu_2","action":"send_email","summary":"Send email to eng-all@example.com","policy":"external_side_effect"}
{"type":"approval.decision","run_id":"run_7f3a","id":"e07","ts":"2026-10-18T09:16:03.010Z","step":2,"approval_id":"ap_1","decision":"rejected","by":{"kind":"human","name":"d"},"reason":"Only the on-call engineer, not the whole list."}
{"type":"model.call","run_id":"run_7f3a","id":"e08","ts":"2026-10-18T09:16:03.200Z","step":3,"provider":"anthropic","model":"claude-sonnet-5-5","duration_ms":4700,"status":"ok","output":{"text":"Re-addressing to the on-call engineer.","tool_calls":[{"id":"tu_3","name":"send_email","input":{"to":"oncall@example.com","subject":"3 failed jobs on 17 Oct","body":"nightly-backup: disk quota exceeded\ninvoice-sync: 401 from billing API\nsearch-reindex: OOM killed"}}]},"stop_reason":"tool_use","usage":{"input_tokens":4960,"output_tokens":380},"cost_usd":0.0206}
{"type":"approval.request","run_id":"run_7f3a","id":"e09","ts":"2026-10-18T09:16:07.950Z","step":3,"approval_id":"ap_2","call_id":"tu_3","action":"send_email","summary":"Send email to oncall@example.com","policy":"external_side_effect"}
{"type":"approval.decision","run_id":"run_7f3a","id":"e10","ts":"2026-10-18T09:16:30.400Z","step":3,"approval_id":"ap_2","decision":"approved","by":{"kind":"human","name":"d"}}
{"type":"tool.call","run_id":"run_7f3a","id":"e11","ts":"2026-10-18T09:16:30.500Z","step":3,"tool":"send_email","call_id":"tu_3","approval_id":"ap_2","input":{"to":"oncall@example.com","subject":"3 failed jobs on 17 Oct"},"duration_ms":610,"status":"ok","output":{"message_id":"msg_4471"}}
{"type":"model.call","run_id":"run_7f3a","id":"e12","ts":"2026-10-18T09:16:31.200Z","step":4,"provider":"anthropic","model":"claude-sonnet-5-5","duration_ms":1900,"status":"ok","output":{"text":"Sent a summary of 3 failed jobs to the on-call engineer."},"stop_reason":"end_turn","usage":{"input_tokens":5480,"output_tokens":140},"cost_usd":0.0185}
{"type":"run.end","run_id":"run_7f3a","id":"e13","ts":"2026-10-18T09:16:33.150Z","status":"succeeded","output":"Sent a summary of 3 failed jobs to the on-call engineer."}
```

What the viewer derives from this file:

| Derived value | Result |
|---|---|
| Wall time | 2 min 31.03 s |
| Time waiting on a person | 2 min 3.81 s (101.36 s + 22.45 s) |
| Model calls / tool calls | 4 / 3 (one retry chain of 2 attempts) |
| Tokens | 16,570 in, 1,028 out |
| Cost | US$0.0651 |
| Approvals | 2 requested, 1 rejected, 1 approved |
| Errors | 1 (recovered by retry) |
