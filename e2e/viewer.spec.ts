import { gzipSync } from 'node:zlib'
import { expect, test } from '@playwright/test'

test('load a sample, filter to errors, open a step with the keyboard and read the totals', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Coding agent: fails a test fix/ }).click()

  const totals = page.getByRole('definition').filter({ hasText: 'est.' })
  await expect(totals).toHaveText(/^\$\d+\.\d{4} est\.$/)
  await expect(page.locator('.totals__item', { hasText: 'Errors' }).locator('dd')).toHaveText('4')

  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  const options = timeline.getByRole('option')
  const all = await options.count()

  await page.keyboard.press('e')
  await expect(page.getByRole('checkbox', { name: 'Errors only' })).toBeChecked()
  const errors = await options.count()
  expect(errors).toBeGreaterThan(0)
  expect(errors).toBeLessThan(all)
  await expect(page.getByText(`${errors} of ${all} shown`)).toBeVisible()

  await page.keyboard.press('t')
  await expect(timeline).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('k')
  await page.keyboard.press('Enter')

  const detail = page.getByRole('complementary', { name: 'Error: step_limit' })
  await expect(detail).toBeVisible()
  await expect(detail).toContainText('max_steps=8')

  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
  await expect(timeline).toBeFocused()
})

test('open an OpenTelemetry trace and see the approval it waited on', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /OpenTelemetry trace/ }).click()

  await expect(page.getByText('OpenTelemetry (OTLP JSON)')).toBeVisible()
  await expect(page.locator('.totals__item', { hasText: 'Model calls' }).locator('dd')).toHaveText('4')
  await expect(page.locator('.totals__item', { hasText: 'Waiting on approvals' }).locator('dd')).toHaveText('28.9 s')

  await page.getByRole('option', { name: /Approval requested/ }).click()
  await expect(page.getByRole('complementary')).toContainText('refund_over_50')
})

test('reach an approval from the approvals lane and check it in the audit trail', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /OpenTelemetry trace/ }).click()

  const lane = page.getByRole('group', { name: /^Approvals:/ })
  await expect(lane.getByRole('button')).toHaveCount(1)
  await page.keyboard.press('a')
  await expect(lane.getByRole('button')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary')).toContainText('refund_over_50')

  await page.keyboard.press('Escape')
  await page.locator('body').press('u')
  const audit = page.locator('#audit-trail')
  await expect(audit.locator('tbody tr')).toHaveCount(1)
  await expect(audit).toContainText('refund_over_50')
  await expect(audit).toContainText('28.9 s')
})

test('open a LangSmith export and see the failed query the agent recovered from', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /LangSmith export/ }).click()

  await expect(page.getByText('LangSmith runs')).toBeVisible()
  await expect(page.locator('.totals__item', { hasText: 'Model calls' }).locator('dd')).toHaveText('7')

  await page.keyboard.press('e')
  const failed = page.getByRole('option', { name: /run_query/ })
  await expect(failed).toHaveCount(1)
  await failed.click()
  await expect(page.getByRole('complementary')).toContainText('category_name does not exist')
})

test('open a run that crashed mid-call and see the call that never finished', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Data backfill agent/ }).click()
  await expect(page.getByText('incomplete', { exact: true }).first()).toBeVisible()

  const row = page.getByRole('option', { name: /run_extract Started but never finished/ })
  await expect(row).toContainText('unfinished')
  await row.click()
  const detail = page.getByRole('complementary', { name: 'run_extract' })
  await expect(detail).toContainText('tool.start · unfinished')
  await expect(detail).toContainText('the log ends before this call returned')
  await expect(detail).toContainText('etl-worker-3')
})

test("see a sub-agent's work nested under it, fold it with the keyboard and read its totals", async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Coding lead with sub-agents/ }).click()
  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  const explorer = timeline.getByRole('option', { name: /Sub-agent: explorer/ })
  await expect(explorer).toContainText('9 nested')
  await expect(timeline.getByRole('option', { name: /Sub-agent: code-search/ })).toBeVisible()

  await explorer.click()
  const detail = page.getByRole('complementary', { name: 'Sub-agent: explorer' })
  await expect(detail).toContainText('Nested events (9)')
  await expect(detail).toContainText('Model calls5')

  await page.keyboard.press('ArrowLeft')
  await expect(explorer).toContainText('9 nested, hidden')
  await expect(timeline.getByRole('option', { name: /Sub-agent: code-search/ })).toBeHidden()
  await page.keyboard.press('ArrowRight')
  await expect(timeline.getByRole('option', { name: /Sub-agent: code-search/ })).toBeVisible()
})

test('compare two versions of an agent and see where they diverge', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/')
  await page.getByRole('button', { name: /Two runs to compare/ }).click()
  await page.getByRole('button', { name: 'Compare' }).click()
  await page.getByRole('button', { name: /run_oncall_9c21/ }).click()

  await expect(page.getByText('The runs first differ at A step 3')).toBeVisible()
  const cost = page.getByRole('table', { name: 'Totals' }).getByRole('row', { name: /^Cost/ })
  await expect(cost).toContainText('$0.0755')
  await expect(cost).toContainText('$0.0507')
  await expect(page.getByRole('table', { name: 'Steps' }).getByRole('row')).toHaveCount(7)

  // The comparison copies as Markdown for a pull request.
  await page.getByRole('button', { name: 'Copy as Markdown' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Copied as Markdown' })).toBeVisible()
  const md = String(await page.evaluate('navigator.clipboard.readText()'))
  expect(md).toContain('The runs first differ at A step 3')
  expect(md).toMatch(/\| Cost \| \$0\.0755.*\| \$0\.0507/)

  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox', { name: 'Run timeline' })).toBeVisible()
})

// Enough steps that the timeline renders only the rows in view.
function longLog(steps: number): Buffer {
  const lines = [JSON.stringify({ type: 'run.start', v: 1, run_id: 'long', id: 's', ts: '2026-10-20T08:00:00.000Z', agent: { name: 'crawler' } })]
  for (let i = 1; i <= steps; i++) {
    const ts = new Date(Date.UTC(2026, 9, 20, 8) + i * 1000).toISOString()
    lines.push(JSON.stringify({ type: 'model.call', run_id: 'long', id: `m${i}`, ts, step: i, provider: 'p', model: 'm', duration_ms: 400, status: 'ok' }))
    lines.push(JSON.stringify({ type: 'tool.call', run_id: 'long', id: `t${i}`, ts, step: i, tool: `fetch_${i}`, duration_ms: 200, status: 'ok' }))
  }
  return Buffer.from(lines.join('\n'))
}

test('a long run stays fast to move through and keeps the selection in view', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('file-input').setInputFiles({ name: 'long.jsonl', mimeType: 'application/x-ndjson', buffer: longLog(3000) })

  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  await expect(page.getByText('6001 of 6001 shown')).toBeVisible()
  expect(await page.getByRole('option').count()).toBeLessThan(100)

  await timeline.focus()
  await page.keyboard.press('End')
  const last = page.getByRole('option', { name: /fetch_3000/ })
  await expect(last).toHaveAttribute('aria-selected', 'true')
  await expect(last).toBeInViewport()
  await expect(last).toHaveAttribute('aria-posinset', '6001')

  await page.keyboard.press('Home')
  await expect(page.getByRole('option', { name: /Run started/ })).toBeInViewport()
  await page.keyboard.press('PageDown')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary')).toBeVisible()
})

test('open a link straight to a nested call, follow the address bar as you move and copy the link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/#sample=dev-lead-subagents.jsonl&run=run_lead_8d41&event=e008')
  await expect(page.getByRole('complementary', { name: 'Sub-agent: code-search' })).toBeVisible()
  await expect(page.getByRole('option', { name: /Sub-agent: code-search/ })).toHaveAttribute('aria-selected', 'true')

  await page.getByRole('option', { name: /Sub-agent: explorer/ }).click()
  await expect(page).toHaveURL(/#sample=dev-lead-subagents\.jsonl&run=run_lead_8d41&event=e003$/)
  await page.getByRole('button', { name: 'Copy link' }).click()
  await expect(page.getByRole('complementary').locator('.detail__actions').getByRole('status')).toHaveText('Copied')
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe(page.url())

  await page.getByRole('button', { name: 'Close file' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('a link to your own file waits for it, then jumps to the event', async ({ page }) => {
  await page.goto('/#file=mine.jsonl&run=r2&event=b2')
  await expect(page.getByRole('status')).toContainText('This link points to event b2 in run r2 of mine.jsonl')
  const line = (run: string, id: string) => JSON.stringify({ type: 'log', run_id: run, id, ts: '2026-10-20T08:00:00.000Z', message: `${run} ${id}` })
  const text = [line('r1', 'a1'), line('r2', 'b1'), line('r2', 'b2')].join('\n')
  await page.getByTestId('file-input').setInputFiles({ name: 'mine.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(text) })
  await expect(page.getByRole('complementary')).toContainText('r2 b2')
  await expect(page).toHaveURL(/#file=mine\.jsonl&run=r2&event=b2$/)
})

test('copy or download the filtered view as Markdown to paste into an issue', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/')
  await page.getByRole('button', { name: /Coding agent: fails a test fix/ }).click()
  await page.getByRole('checkbox', { name: 'Errors only' }).check()
  await expect(page.getByText(/^5 of 21 shown$/)).toBeVisible()
  await page.getByRole('button', { name: 'Copy as Markdown' }).click()
  await expect(page.getByRole('search').getByRole('status')).toHaveText('Copied as Markdown')
  const md = String(await page.evaluate('navigator.clipboard.readText()'))
  const shown = await page.getByRole('listbox', { name: 'Run timeline' }).getByRole('option').count()
  expect(md).toMatch(new RegExp(`^${shown} of \\d+ events \\(errors only\\):$`, 'm'))
  expect(md.split('\n').filter((l) => /^\| \+/.test(l))).toHaveLength(shown)

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download .md' }).click()
  expect((await download).suggestedFilename()).toMatch(/\.md$/)
})

test('search shows where each event matched and which other runs match', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Two runs to compare/ }).click()
  const search = page.getByRole('searchbox', { name: 'Search events' })
  await search.fill('"first error line"')

  const options = page.getByRole('listbox', { name: 'Run timeline' }).getByRole('option')
  await expect(options.first().locator('mark')).toHaveText('first error line')
  await expect(options.first().locator('.row__hit-path')).toHaveText('input:')

  await search.fill('tool:send_email')
  await expect(options.first().locator('mark')).toHaveText('send_email')
  const other = page.getByRole('search').getByRole('button', { name: /run_oncall_9c21/ })
  await expect(other).toBeVisible()
  await other.click()
  await expect(page).toHaveURL(/run=run_oncall_9c21/)
  await expect(search).toHaveValue('tool:send_email')
  await expect(options.first().locator('mark')).toHaveText('send_email')
})

test('break the cost down by model and by sub-agent', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Coding lead with sub-agents/ }).click()
  const byAgent = page.getByRole('table', { name: 'By agent' })
  // The sample loads lazily; wait for it so the shortcut is listening before pressing c.
  await expect(page.getByText('Cost breakdown')).toBeVisible()
  await expect(byAgent).toBeHidden()

  await page.keyboard.press('c')
  const byModel = page.getByRole('table', { name: 'By model' })
  await expect(byModel.getByRole('rowheader')).toHaveText(['claude-opus-5-5', 'claude-haiku-5-5'])
  await expect(byAgent.getByRole('rowheader')).toHaveText([/dev-lead/, /explorer e003/, /code-search e008/, /test-runner e016/])
  await expect(byAgent.getByRole('row', { name: /dev-lead/ }).getByRole('cell').last()).toHaveText(
    (await page.locator('.totals__item', { hasText: 'Cost' }).locator('dd').innerText()).replace(' *', ''),
  )

  // Time by tool: the slowest call of the first (slowest) tool opens in the detail panel.
  const byTool = page.getByRole('table', { name: 'Time by tool' })
  await expect(byTool.getByRole('rowheader').first()).toBeVisible()
  const slowest = byTool.getByRole('row').nth(1).getByRole('button')
  const id = (await slowest.locator('.mono').innerText()).trim()
  await slowest.click()
  await expect(page).toHaveURL(new RegExp(`event=${id}`))

  await page.locator('#cost-breakdown summary').click()
  await expect(byAgent).toBeHidden()
})

test('step through search matches, share the search in a link, and jump to a sub-agent from the breakdown', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Coding lead with sub-agents/ }).click()
  const search = page.getByRole('searchbox', { name: 'Search events' })
  await search.fill('toCsv')

  // The explorer sub-agent row stays as context for the matches nested under it.
  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  await expect(timeline.getByRole('option', { name: /Contains matches: .*explorer/ })).toHaveClass(/row--context/)
  const count = page.getByRole('search').locator('.filters__count')
  await expect(count).toContainText(/\d+ matches$/)
  const total = Number((await count.innerText()).match(/(\d+) matches$/)![1])
  expect(total).toBeGreaterThan(1)

  await search.press('Enter')
  await expect(count).toContainText(`match 1 of ${total}`)
  await search.press('Enter')
  await expect(count).toContainText(`match 2 of ${total}`)
  await search.press('Escape')
  await page.keyboard.press('N')
  await expect(count).toContainText(`match 1 of ${total}`)
  await page.keyboard.press('N')
  await expect(count).toContainText(`match ${total} of ${total}`)

  await expect(page).toHaveURL(/q=toCsv/)
  await page.reload()
  await expect(search).toHaveValue('toCsv')

  await page.keyboard.press('c')
  await page.getByRole('table', { name: 'By agent' }).getByRole('button', { name: /code-search/ }).click()
  await expect(page.getByRole('complementary')).toContainText('code-search')
  await expect(page).toHaveURL(/event=e008/)
})

// Counts the Web Workers the page starts; the first `hang` of them never answer.
async function watchWorkers(page: import('@playwright/test').Page, hang = 0) {
  await page.addInitScript({
    content: `{
      const Real = window.Worker
      window.__workers = 0
      window.Worker = class extends Real {
        constructor(url, options) {
          super(url, options)
          window.__workers += 1
          if (window.__workers <= ${hang}) this.postMessage = () => {}
        }
      }
    }`,
  })
}

test('a file is parsed in a background worker', async ({ page }) => {
  await watchWorkers(page)
  await page.goto('/')
  const pad = 'x'.repeat(1000)
  const lines: string[] = []
  for (let i = 1; i <= 5_000; i++) {
    const ts = new Date(Date.UTC(2026, 9, 20, 8) + i * 100).toISOString()
    lines.push(JSON.stringify({ type: 'tool.call', run_id: 'big', id: `t${i}`, ts, step: i, tool: `fetch_${i}`, duration_ms: 5, status: 'ok', output: { body: pad } }))
  }
  const buffer = Buffer.from(lines.join('\n'))
  await page.getByTestId('file-input').setInputFiles({ name: 'big.jsonl', mimeType: 'application/x-ndjson', buffer })

  await expect(page.getByText('5000 of 5000 shown')).toBeVisible()
  expect(await page.evaluate('window.__workers')).toBe(1)
})

test('cancel a file that is still loading and open another one', async ({ page }) => {
  await watchWorkers(page, 1)
  await page.goto('/')
  await page.getByTestId('file-input').setInputFiles({ name: 'stuck.jsonl', mimeType: 'application/x-ndjson', buffer: longLog(10) })

  const status = page.getByRole('status').filter({ hasText: /Reading stuck\.jsonl \(\d+(\.\d)? KB\)/ })
  await expect(status).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open a log file' })).toBeDisabled()
  await status.getByRole('button', { name: 'Cancel' }).click()
  await expect(status).toBeHidden()

  await page.getByTestId('file-input').setInputFiles({ name: 'long.jsonl', mimeType: 'application/x-ndjson', buffer: longLog(10) })
  await expect(page.getByText('21 of 21 shown')).toBeVisible()
})

test('a narrow window keeps the page from scrolling sideways and rows from overlapping', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/')
  await page.getByRole('button', { name: /OpenAI Agents SDK trace/ }).click()
  await expect(page.getByRole('listbox', { name: 'Run timeline' })).toBeVisible()
  // The wide cost and audit tables, and the detail panel, all open at once.
  await page.keyboard.press('c')
  await page.keyboard.press('u')
  await page.keyboard.press('t')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary')).toBeVisible()

  expect(await page.locator('html').evaluate((html) => html.scrollWidth)).toBeLessThanOrEqual(375)
  const overlaps = await page.locator('.row').evaluateAll((rows) =>
    rows.filter((row) => {
      const text = row.querySelector('.row__text')!.getBoundingClientRect()
      const badges = row.querySelector('.row__badges')!.getBoundingClientRect()
      return badges.width > 0 && text.right > badges.left + 1
    }).length,
  )
  expect(overlaps).toBe(0)
})

test('focus follows the keyboard into and out of the shortcut list and the comparison', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /On-call digest: a retried/ }).click()
  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  await expect(timeline).toBeVisible()
  await page.keyboard.press('t')
  await expect(timeline).toBeFocused()

  // The shortcut list keeps Tab inside it and hands focus back when it closes.
  await page.keyboard.press('?')
  const close = page.getByRole('dialog').getByRole('button', { name: 'Close' })
  await expect(close).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(timeline).toBeFocused()

  // Opening a comparison puts focus on it, not back at the top of the page.
  await page.getByRole('button', { name: 'Compare' }).press('Enter')
  await expect(page.getByRole('heading', { name: /^Compare .* with another run$/ })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.getByRole('button', { name: /Two runs to compare/ }).press('Enter')
  await expect(page.getByRole('heading', { name: 'Comparing two runs' })).toBeFocused()

  // Leaving it returns focus to the timeline.
  await page.keyboard.press('Escape')
  await expect(timeline).toBeFocused()
})

test('open a gzip-compressed log without unzipping it first', async ({ page }) => {
  await page.goto('/')
  const line = (id: string) => JSON.stringify({ type: 'log', run_id: 'zipped', id, ts: '2026-10-20T08:00:00.000Z', message: `archived ${id}` })
  const buffer = gzipSync(Buffer.from([line('a'), line('b'), line('c')].join('\n')))
  await page.getByTestId('file-input').setInputFiles({ name: 'archive.jsonl.gz', mimeType: 'application/gzip', buffer })
  await expect(page.getByText('3 of 3 shown')).toBeVisible()
  await expect(page.getByRole('option', { name: /archived b/ })).toBeVisible()
})

test('paste a copied log onto the start screen to open it', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('or paste it')).toBeVisible()
  const line = (id: string) => JSON.stringify({ type: 'log', run_id: 'pasted', id, ts: '2026-10-20T08:00:00.000Z', message: `copied ${id}` })
  const text = [line('a'), line('b')].join('\n')
  // Dispatched as the browser does for Ctrl+V; the e2e config has no DOM types, so the script is a string.
  await page.evaluate(`(() => {
    const data = new DataTransfer()
    data.setData('text/plain', ${JSON.stringify(text)})
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }))
  })()`)
  await expect(page.getByText('2 of 2 shown')).toBeVisible()
  await expect(page.getByRole('option', { name: /copied b/ })).toBeVisible()
})

test('pick two files at once to compare them', async ({ page }) => {
  await page.goto('/')
  const run = (id: string, tools: string[]) =>
    Buffer.from(
      [
        JSON.stringify({ type: 'run.start', v: 1, run_id: id, id: `${id}-s`, ts: '2026-10-20T08:00:00.000Z', agent: { name: 'bot' } }),
        ...tools.map((tool, i) => JSON.stringify({ type: 'tool.call', run_id: id, id: `${id}-t${i}`, ts: '2026-10-20T08:00:01.000Z', step: i + 1, tool, duration_ms: 5, status: 'ok' })),
      ].join('\n'),
    )
  await page.getByTestId('file-input').setInputFiles([
    { name: 'before.jsonl', mimeType: 'application/x-ndjson', buffer: run('before', ['read', 'write']) },
    { name: 'after.jsonl', mimeType: 'application/x-ndjson', buffer: run('after', ['read', 'delete']) },
  ])
  await expect(page.getByRole('heading', { name: 'Comparing two runs' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Comparing two runs' })).toContainText('after.jsonl')
})

test('move between the runs in a file with [ and ]', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Two runs to compare/ }).click()
  const run = page.getByRole('combobox', { name: 'Run' })
  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  await expect(timeline).toBeVisible()
  await expect(run).toHaveValue('0')
  await timeline.focus()
  await page.keyboard.press(']')
  await expect(run).toHaveValue('1')
  await expect(page).toHaveURL(/run=run_oncall_9c21/)
  await page.keyboard.press(']')
  await expect(run).toHaveValue('1')
  await page.keyboard.press('[')
  await expect(run).toHaveValue('0')
})

test('copy the open event as a JSONL line', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/')
  await page.getByRole('button', { name: /Coding agent: fails a test fix/ }).click()
  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  await expect(timeline).toBeVisible()
  await timeline.focus()
  await page.keyboard.press('j')
  await page.keyboard.press('Enter')
  const detail = page.getByRole('complementary')
  await detail.getByRole('button', { name: 'Copy as JSONL' }).click()
  await expect(detail.locator('.detail__copy').getByRole('status')).toHaveText('Copied')
  const copied = String(await page.evaluate('navigator.clipboard.readText()'))
  const eventId = await detail.locator('dd .mono').first().textContent()
  const lines = copied.split('\n').map((l) => JSON.parse(l) as { id: string; run_id: string })
  expect(lines.at(-1)!.id).toBe(eventId)
  expect(lines.every((l) => typeof l.run_id === 'string')).toBe(true)
})

test('drop a file anywhere on an open run to open it instead, or two to compare', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Coding lead with sub-agents/ }).click()
  await expect(page.getByRole('listbox', { name: 'Run timeline' })).toBeVisible()

  const line = (run: string, tool: string) =>
    [
      JSON.stringify({ type: 'run.start', v: 1, run_id: run, id: `${run}-s`, ts: '2026-10-20T08:00:00.000Z', agent: { name: 'dropbot' } }),
      JSON.stringify({ type: 'tool.call', run_id: run, id: `${run}-t`, ts: '2026-10-20T08:00:01.000Z', step: 1, tool, duration_ms: 5, status: 'ok' }),
    ].join('\n')
  // Drag files over the timeline, then drop them there, outside any drop zone.
  const fire = (types: string[], files?: [string, string][]) =>
    page.evaluate(`(() => {
      const files = ${JSON.stringify(files ?? null)}
      if (files) {
        window.__drag = new DataTransfer()
        for (const [name, text] of files) window.__drag.items.add(new File([text], name))
      }
      const target = document.querySelector('[role="listbox"]')
      for (const type of ${JSON.stringify(types)}) target.dispatchEvent(new DragEvent(type, { dataTransfer: window.__drag, bubbles: true, cancelable: true }))
    })()`)
  const overlay = page.getByText('Drop a log to open it, or two to compare them')
  const drop = async (files: [string, string][]) => {
    await fire(['dragenter', 'dragover'], files)
    await expect(overlay).toBeVisible()
    await fire(['drop'])
    await expect(overlay).toBeHidden()
  }

  await drop([['dropped.jsonl', line('dropped', 'grep')]])
  await expect(page.getByText('dropped.jsonl')).toBeVisible()
  await expect(page.getByRole('listbox', { name: 'Run timeline' })).toContainText('grep')
  await expect(page).toHaveURL(/file=dropped\.jsonl/)

  await drop([
    ['one.jsonl', line('one', 'read')],
    ['two.jsonl', line('two', 'write')],
  ])
  await expect(page.getByRole('heading', { name: 'Comparing two runs' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Comparing two runs' })).toContainText('two.jsonl')
})

test('open a Claude Code session and step between its errors with x', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText(/Claude Code session files/)).toBeVisible()
  await page.getByRole('button', { name: /Claude Code session/ }).click()
  const timeline = page.getByRole('listbox', { name: 'Run timeline' })
  await expect(timeline).toBeVisible()
  await expect(page.getByLabel('Run totals').getByText('1 (1 rejected)')).toBeVisible()
  await expect(timeline.getByRole('option', { name: /Sub-agent: Explore/ })).toContainText('5 nested')

  await page.keyboard.press('x')
  await expect(timeline.getByRole('option', { selected: true })).toContainText('claude-sonnet-5-5')
  await page.keyboard.press('x')
  const failedTests = timeline.getByRole('option', { selected: true })
  await expect(failedTests).toContainText('Bash')
  await expect(failedTests).toContainText('1 failed')
  // Nothing was hidden on the way.
  await expect(page.getByRole('checkbox', { name: 'Errors only' })).not.toBeChecked()
  await page.keyboard.press('X')
  await expect(timeline.getByRole('option', { selected: true })).toContainText('claude-sonnet-5-5')
})
