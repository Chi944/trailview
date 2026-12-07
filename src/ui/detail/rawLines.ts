import type { ParsedEvent } from '../../core/parse/jsonl.ts'

// The value the Raw event section shows for one event: an unfinished call's start line, else the event.
export function rawValue(e: ParsedEvent): unknown {
  return (e.kind === 'known' && e.source) || e.event
}

// The raw events as Trailview JSONL, one event per line, ready to paste into a
// log, a test fixture or an issue. Events read from another format come out in
// Trailview's format.
export function rawLines(events: ParsedEvent[]): string {
  return events.map((e) => JSON.stringify(rawValue(e))).join('\n')
}
