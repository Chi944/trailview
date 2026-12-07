// Reads a log's text from a picked file. Gzip-compressed files (.jsonl.gz,
// rotated or archived logs) are recognised by their first two bytes, not their
// name, and decompressed here in the browser with DecompressionStream.

const GZIP_MAGIC = [0x1f, 0x8b]

export async function readLogText(source: Blob | string): Promise<string> {
  if (typeof source === 'string') return source
  if (!(await isGzip(source))) return source.text()
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This file is gzip-compressed and this browser cannot decompress it. Unzip it first (gunzip) and open the result.')
  }
  try {
    const stream = source.stream().pipeThrough(new DecompressionStream('gzip'))
    return await new Response(stream).text()
  } catch (err) {
    throw new Error(`This file looks gzip-compressed but could not be decompressed: ${(err as Error).message || String(err)}`, { cause: err })
  }
}

async function isGzip(source: Blob): Promise<boolean> {
  // A stand-in Blob without slice (as some tests pass) is read as text.
  if (typeof source.slice !== 'function' || source.size < GZIP_MAGIC.length) return false
  const head = new Uint8Array(await source.slice(0, GZIP_MAGIC.length).arrayBuffer())
  return head[0] === GZIP_MAGIC[0] && head[1] === GZIP_MAGIC[1]
}
