import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { FilePicker } from './import/FilePicker.tsx'
import { IssuesPanel } from './import/IssuesPanel.tsx'
import { SampleMenu } from './import/SampleMenu.tsx'
import { LoadingStatus } from './import/LoadingStatus.tsx'
import { useLogLoader } from './import/useLogLoader.ts'
import { usePastedLog, type Pasted } from './import/usePastedLog.ts'
import { useFileDrop } from './import/useFileDrop.ts'
import { SAMPLES } from './import/samples.ts'
import { RunHeader } from './run/RunHeader.tsx'
import { TotalsBar } from './run/TotalsBar.tsx'
import { CostBreakdown } from './run/CostBreakdown.tsx'
import { ApprovalsLane, LANE_ID } from './run/ApprovalsLane.tsx'
import { AuditTrail } from './run/AuditTrail.tsx'
import { auditTrail } from '../core/derive/audit.ts'
import { FilterBar, SEARCH_INPUT_ID } from './run/FilterBar.tsx'
import { Timeline } from './timeline/Timeline.tsx'
import { descendantsOf } from '../core/derive/nesting.ts'
import { matchesFilters, queryTerms } from '../core/filter.ts'
import { errorIds, groupItems, hitIds, stepHit } from './timeline/groups.ts'
import { ShortcutHelp } from './a11y/ShortcutHelp.tsx'
import { DetailPanel } from './detail/DetailPanel.tsx'
import { ComparePicker } from './compare/ComparePicker.tsx'
import { CompareView } from './compare/CompareView.tsx'
import { useGlobalKeys } from './a11y/useGlobalKeys.ts'
import { focusLost } from './a11y/useFocusOnMount.ts'
import { initialState, reducer, type AppState } from './state.ts'
import { ExportButtons } from './export/ExportButtons.tsx'
import { runMarkdown } from './export/markdown.ts'
import { linkHash, parseLink, type LinkTarget } from './link.ts'
import { useSettled } from './useSettled.ts'

const TIMELINE_SELECTOR = '.timeline'
const LARGE_RUN_ITEMS = 20_000
const SETTLE_MS = 250
const PASTED_NAME = 'pasted log'

export function App() {
  // A link's target is read before the first render, so the hash is not cleared before it is used.
  const [state, dispatch] = useReducer(reducer, undefined, (): AppState => ({ ...initialState, target: parseLink(location.hash) }))
  const [helpOpen, setHelpOpen] = useState(false)
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const loader = useLogLoader(dispatch, state.loading)
  // Two files picked or dropped together: the first opens, then the second as its comparison.
  const pendingCompare = useRef<File | undefined>(undefined)
  const loadFile = (file: File, second?: File) => {
    pendingCompare.current = second
    loader.start({ name: file.name, source: file, side: 'main' })
  }
  // On the start screen, Ctrl+V (or Cmd+V) opens a copied log or file.
  const startLoad = loader.start
  const loadPasted = useCallback(
    (pasted: Pasted) =>
      pasted.kind === 'file'
        ? startLoad({ name: pasted.file.name, source: pasted.file, side: 'main' })
        : startLoad({ name: PASTED_NAME, source: pasted.text, side: 'main' }),
    [startLoad],
  )
  usePastedLog(loadPasted, state.file === undefined && state.loading === undefined)
  // A file dropped anywhere on the page opens, in place of the open run; two open as a comparison.
  const dropping = useFileDrop(([first, second]) => loadFile(first!, second), state.loading === undefined && !state.comparing)
  useEffect(() => {
    const second = pendingCompare.current
    if (!second) return
    if (state.file) {
      pendingCompare.current = undefined
      dispatch({ type: 'startCompare' })
      startLoad({ name: second.name, source: second, side: 'compare' })
    } else if (!state.loading) {
      // The first file failed or was cancelled, so there is nothing to compare with.
      pendingCompare.current = undefined
    }
  }, [state.file, state.loading, startLoad])
  const loadSample = (name: string, text: string) => dispatch({ type: 'loaded', name, text, sample: true })

  const run = state.file?.runs[state.runIndex]

  // Leaving the comparison removes the control that had focus; the timeline takes it back.
  const wasComparing = useRef(false)
  useEffect(() => {
    if (wasComparing.current && !state.comparing && focusLost(document.activeElement, document.body)) {
      document.querySelector<HTMLElement>(TIMELINE_SELECTOR)?.focus({ preventScroll: true })
    }
    wasComparing.current = state.comparing
  }, [state.comparing])
  const audit = useMemo(() => (run ? auditTrail(run.approvals, run.endMs) : []), [run])

  // A link to a bundled sample opens it; a link to any other file waits for the reader to open that file.
  useEffect(() => {
    const open = (target: LinkTarget | undefined) => {
      if (!target) return
      dispatch({ type: 'linkOpened', target })
      const sample = target.sample ? SAMPLES.find((s) => s.file === target.sample) : undefined
      if (sample) void sample.load().then((text) => dispatch({ type: 'loaded', name: sample.file, text, sample: true }))
    }
    open(parseLink(location.hash))
    const onHashChange = () => open(parseLink(location.hash))
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  // The address bar always links to what is on screen: the file, the run, the open event and the search.
  const linkedEvent = state.detailOpen ? state.selectedId : undefined
  useEffect(() => {
    if (state.target) return
    const file = state.file
    const hash = file
      ? linkHash({ [file.sample ? 'sample' : 'file']: file.name, run: run?.id, event: linkedEvent, q: state.filters.text.trim() })
      : ''
    if (hash !== location.hash) history.replaceState(null, '', hash || location.pathname + location.search)
  }, [state.target, state.file, run, linkedEvent, state.filters.text])
  // On a very large run, filtering takes long enough to swallow key presses,
  // so the timeline waits until typing pauses.
  const filters = useSettled(state.filters, (run?.items.length ?? 0) > LARGE_RUN_ITEMS ? SETTLE_MS : 0)
  const groups = useMemo(() => (run ? groupItems(run.items, filters, state.collapsed) : []), [run, filters, state.collapsed])
  const shown = groups.reduce((n, g) => n + g.items.length - g.context.size, 0)
  // With a search in effect, the other runs in the file that have matches too.
  const otherMatches = useMemo(() => {
    const runs = state.file?.runs ?? []
    if (runs.length < 2 || queryTerms(filters.text).length === 0) return []
    return runs
      .map((r, index) => ({ index, id: r.id, count: r.items.filter((i) => matchesFilters(i, filters)).length }))
      .filter((m) => m.index !== state.runIndex && m.count > 0)
  }, [state.file, filters, state.runIndex])
  // Search matches in order, and moving the selection between them. A match
  // inside a collapsed step opens the step.
  const searching = queryTerms(filters.text).length > 0
  const hits = useMemo(() => (searching ? hitIds(groups) : []), [searching, groups])
  const errors = useMemo(() => errorIds(groups), [groups])
  const stepTo = useCallback((targets: string[], delta: 1 | -1) => {
    const order = groups.flatMap((g) => g.items.map((i) => i.id))
    const id = stepHit(order, targets, state.selectedId, delta)
    if (!id) return
    const key = groups.find((g) => g.items.some((i) => i.id === id))?.key
    if (key && state.collapsed.includes(key)) dispatch({ type: 'setCollapsed', key, collapsed: false })
    dispatch({ type: 'select', id })
    if (state.detailOpen) dispatch({ type: 'openDetail', id })
  }, [groups, state.selectedId, state.collapsed, state.detailOpen])
  const stepToHit = useCallback((delta: 1 | -1) => stepTo(hits, delta), [stepTo, hits])
  // [ and ] move to the previous or next run in a file that holds several.
  const runCount = state.file?.runs.length ?? 0
  const switchRun = useCallback(
    (delta: 1 | -1) => {
      const index = state.runIndex + delta
      if (state.comparing || index < 0 || index >= runCount) return
      dispatch({ type: 'selectRun', index })
    },
    [state.runIndex, state.comparing, runCount],
  )
  const detailItem = state.detailOpen ? run?.items.find((i) => i.id === state.selectedId) : undefined

  const keys = useMemo(
    () => ({
      '?': () => setHelpOpen((open) => !open),
      '/': () => document.getElementById(SEARCH_INPUT_ID)?.focus(),
      t: () => document.querySelector<HTMLElement>(TIMELINE_SELECTOR)?.focus(),
      e: () => dispatch({ type: 'setErrorsOnly', value: !state.filters.errorsOnly }),
      c: () => setBreakdownOpen((open) => !open),
      u: () => setAuditOpen((open) => !open),
      a: () => document.querySelector<HTMLElement>(`#${LANE_ID} [tabindex="0"]`)?.focus(),
      '[': () => switchRun(-1),
      ']': () => switchRun(1),
      n: () => stepToHit(1),
      N: () => stepToHit(-1),
      x: () => stepTo(errors, 1),
      X: () => stepTo(errors, -1),
      Escape: () => {
        if (helpOpen) setHelpOpen(false)
        else if (state.comparing) dispatch({ type: 'stopCompare' })
        else if (state.detailOpen) dispatch({ type: 'closeDetail' })
        else if (document.activeElement?.id === SEARCH_INPUT_ID) document.querySelector<HTMLElement>(TIMELINE_SELECTOR)?.focus()
      },
    }),
    [helpOpen, state.comparing, state.detailOpen, state.filters.errorsOnly, stepToHit, stepTo, errors, switchRun],
  )
  useGlobalKeys(keys, state.file !== undefined)

  if (!state.file) {
    return (
      <main className="empty">
        <h1>Trailview</h1>
        <p className="lede">See an agent run as a timeline. Your log is read in this tab and never leaves your machine.</p>
        <FilePicker onFile={loadFile} disabled={state.loading !== undefined} pasteHint pair />
        <p className="formats">
          Reads Trailview JSONL, OpenTelemetry GenAI traces, LangSmith exports, OpenAI Agents SDK traces and Claude Code session files, plain or
          gzipped. <a href="https://github.com/Chi944/trailview/blob/main/docs/your-own-logs.md">How to get your own logs in</a>
        </p>
        {state.loading && <LoadingStatus loading={state.loading} onCancel={loader.stop} />}
        {state.loadError && (
          <p role="alert" className="error-text">
            {state.loadError}
          </p>
        )}
        {state.target && <PendingLink target={state.target} />}
        <SampleMenu onPick={loadSample} />
      </main>
    )
  }

  const { file, runIndex, compare } = state
  const compareRun = compare?.runs[compare.runIndex]
  return (
    <main className="viewer">
      <RunHeader
        fileName={file.name}
        format={file.format}
        runs={file.runs}
        runIndex={runIndex}
        onSelectRun={(index) => dispatch({ type: 'selectRun', index })}
        onClose={() => dispatch({ type: 'close' })}
        onHelp={() => setHelpOpen(true)}
        onCompare={state.comparing ? undefined : () => dispatch({ type: 'startCompare' })}
      />
      {!state.comparing && state.loading?.side === 'main' && <LoadingStatus loading={state.loading} onCancel={loader.stop} />}
      {!state.comparing && state.loadError && (
        <p role="alert" className="error-text">
          {state.loadError}
        </p>
      )}
      {dropping && (
        <div className="drop-overlay" aria-hidden="true">
          <span>Drop a log to open it, or two to compare them</span>
        </div>
      )}
      <IssuesPanel issues={file.issues} />
      {state.linkMiss && (
        <p role="status" className="notice">
          {state.linkMiss}
        </p>
      )}
      {run && state.comparing ? (
        compare && compareRun ? (
          <CompareView
            a={{ run, fileName: file.name }}
            b={{ run: compareRun, fileName: compare.name }}
            bRuns={compare.runs}
            bIndex={compare.runIndex}
            onSelectB={(index) => dispatch({ type: 'selectCompareRun', index })}
            onChange={() => dispatch({ type: 'changeCompare' })}
            onDone={() => dispatch({ type: 'stopCompare' })}
          />
        ) : (
          <ComparePicker
            runs={file.runs}
            runIndex={runIndex}
            error={state.loadError}
            onPickRun={(index) => dispatch({ type: 'compareWithRun', index })}
            onFile={(f) => loader.start({ name: f.name, source: f, side: 'compare' })}
            onSample={(name, text) => dispatch({ type: 'compareLoaded', name, text })}
            loading={state.loading}
            onStopLoading={loader.stop}
            onCancel={() => dispatch({ type: 'stopCompare' })}
          />
        )
      ) : run ? (
        <>
          <TotalsBar totals={run.totals} />
          <CostBreakdown run={run} open={breakdownOpen} onToggle={setBreakdownOpen} onJump={(id) => dispatch({ type: 'openDetail', id })} />
          <AuditTrail run={run} entries={audit} open={auditOpen} onToggle={setAuditOpen} onJump={(id) => dispatch({ type: 'openDetail', id })} />
          <FilterBar
            run={run}
            filters={state.filters}
            shown={shown}
            onToggle={(category) => dispatch({ type: 'toggleCategory', category })}
            onErrorsOnly={(value) => dispatch({ type: 'setErrorsOnly', value })}
            onText={(text) => dispatch({ type: 'setText', text })}
            onClear={() => dispatch({ type: 'clearFilters' })}
            otherMatches={otherMatches}
            onSelectRun={(index) => dispatch({ type: 'selectRun', index })}
            hits={searching ? { index: hits.indexOf(state.selectedId ?? '') + 1, count: hits.length } : undefined}
            onStepHit={stepToHit}
          >
            <ExportButtons
              fileName={`${run.id.replace(/[^\w.-]+/g, '_')}.md`}
              markdown={() =>
                runMarkdown({
                  run,
                  fileName: file.name,
                  filters: state.filters,
                  link: `${location.origin}${location.pathname}${linkHash({ [file.sample ? 'sample' : 'file']: file.name, run: run.id })}`,
                })
              }
            />
          </FilterBar>
          <ApprovalsLane run={run} entries={audit} selectedId={state.selectedId} onJump={(id) => dispatch({ type: 'openDetail', id })} />
          <div className={`workspace${detailItem ? ' workspace--split' : ''}`}>
          <Timeline
            run={run}
            groups={groups}
            collapsed={state.collapsed}
            selectedId={state.selectedId}
            onSelect={(id) => dispatch({ type: 'select', id })}
            onOpen={(id) => dispatch({ type: 'openDetail', id })}
            terms={queryTerms(filters.text)}
            onCollapse={(key, collapsed) => {
              dispatch({ type: 'setCollapsed', key, collapsed })
              // Folding a sub-agent that holds the selection moves the selection to the folded row.
              const parentId = key.startsWith('sub:') ? key.slice(4) : undefined
              if (collapsed && parentId && descendantsOf(run.items, parentId).some((i) => i.id === state.selectedId)) {
                dispatch({ type: 'select', id: parentId })
              }
            }}
          />
          {detailItem && <DetailPanel run={run} item={detailItem} onClose={() => dispatch({ type: 'closeDetail' })} />}
          </div>
        </>
      ) : (
        <p className="muted">No readable events in this file.</p>
      )}
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
    </main>
  )
}

function PendingLink({ target }: { target: LinkTarget }) {
  const where = [target.event && `event ${target.event}`, target.run && `run ${target.run}`].filter(Boolean).join(' in ')
  const name = target.file ?? target.sample
  return (
    <p role="status" className="notice">
      This link points to {where || 'a run'}
      {name && (
        <>
          {' '}
          of <span className="mono">{name}</span>
        </>
      )}
      . Open that file to jump there. The log itself is never part of a link.
    </p>
  )
}
