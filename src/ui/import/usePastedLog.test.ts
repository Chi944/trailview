import { describe, expect, it } from 'vitest'
import { pastedLog } from './usePastedLog.ts'

const clipboard = (text: string, files: File[] = []) =>
  ({ files: files as unknown as FileList, getData: (type: string) => (type === 'text/plain' ? text : '') })
const paste = (data: ReturnType<typeof clipboard> | null, target: unknown = { tagName: 'BODY', isContentEditable: false }) =>
  ({ target: target as EventTarget, clipboardData: data })

describe('pastedLog', () => {
  it('opens pasted log text', () => {
    expect(pastedLog(paste(clipboard('{"type":"log"}')))).toEqual({ kind: 'text', text: '{"type":"log"}' })
  })

  it('prefers a pasted file over its name as text', () => {
    const file = new File(['{}'], 'run.jsonl')
    expect(pastedLog(paste(clipboard('run.jsonl', [file])))).toEqual({ kind: 'file', file })
  })

  it('ignores blank pastes and pastes without clipboard data', () => {
    expect(pastedLog(paste(clipboard('  \n ')))).toBeUndefined()
    expect(pastedLog(paste(null))).toBeUndefined()
  })

  it('leaves pastes into a field alone', () => {
    expect(pastedLog(paste(clipboard('x'), { tagName: 'INPUT', isContentEditable: false }))).toBeUndefined()
    expect(pastedLog(paste(clipboard('x'), { tagName: 'TEXTAREA', isContentEditable: false }))).toBeUndefined()
    expect(pastedLog(paste(clipboard('x'), { tagName: 'DIV', isContentEditable: true }))).toBeUndefined()
  })
})
