import { describe, expect, it } from 'vitest'
import { draggingFiles } from './useFileDrop.ts'

describe('draggingFiles', () => {
  const drag = (types: string[] | undefined) => ({ dataTransfer: types ? ({ types } as unknown as DataTransfer) : null })

  it('is true only when the drag carries files', () => {
    expect(draggingFiles(drag(['Files']))).toBe(true)
    expect(draggingFiles(drag(['text/plain', 'Files']))).toBe(true)
    expect(draggingFiles(drag(['text/plain', 'text/uri-list']))).toBe(false)
    expect(draggingFiles(drag(undefined))).toBe(false)
  })
})
