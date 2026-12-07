import { describe, expect, it } from 'vitest'
import { ev } from '../../test/helpers.ts'
import { handleParseRequest, type ParseResponse } from './parseRequest.ts'
import { readLogText } from './readText.ts'

// Compressed with the browser's own CompressionStream, as a gzip tool would.
async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
}

const TEXT = [ev({ type: 'log', id: 'a', message: 'héllo ✓' }), ev({ type: 'log', id: 'b', message: 'm' })].join('\n')

describe('readLogText', () => {
  it('passes plain text and plain files through', async () => {
    expect(await readLogText(TEXT)).toBe(TEXT)
    expect(await readLogText(new Blob([TEXT]))).toBe(TEXT)
  })

  it('decompresses a gzip file, whatever its name', async () => {
    const gz = new File([await gzip(TEXT)], 'run.jsonl')
    expect(await readLogText(gz)).toBe(TEXT)
  })

  it('reads empty and one-byte files as text', async () => {
    expect(await readLogText(new Blob([]))).toBe('')
    expect(await readLogText(new Blob(['{']))).toBe('{')
  })

  it('explains a truncated gzip file instead of showing binary', async () => {
    const whole = await gzip(TEXT.repeat(50))
    const cut = new Blob([whole.subarray(0, whole.length / 2)])
    await expect(readLogText(cut)).rejects.toThrow(/gzip-compressed but could not be decompressed/)
  })
})

describe('handleParseRequest with a gzip file', () => {
  it('parses the decompressed log', async () => {
    const out: ParseResponse[] = []
    await handleParseRequest({ source: new Blob([await gzip(TEXT)]) }, (m) => out.push(m))
    const done = out.at(-1)
    expect(done?.type).toBe('done')
    if (done?.type !== 'done') return
    expect(done.format).toBe('jsonl')
    expect(done.issues).toEqual([])
  })
})
