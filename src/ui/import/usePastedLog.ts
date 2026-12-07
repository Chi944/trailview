import { useEffect, useRef } from 'react'

export type Pasted = { kind: 'file'; file: File } | { kind: 'text'; text: string }

interface PasteLike {
  target: EventTarget | null
  clipboardData: Pick<DataTransfer, 'files' | 'getData'> | null
}

// What a paste on the start screen should open: a copied file, or copied log
// text. Pastes into a field are left alone, and so is blank text.
export function pastedLog(e: PasteLike): Pasted | undefined {
  const target = e.target as HTMLElement | null
  if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return undefined
  const data = e.clipboardData
  if (!data) return undefined
  const file = data.files?.[0]
  if (file) return { kind: 'file', file }
  const text = data.getData('text/plain')
  return text.trim() ? { kind: 'text', text } : undefined
}

// Opens a log pasted anywhere on the page while `enabled`.
export function usePastedLog(onPaste: (pasted: Pasted) => void, enabled: boolean) {
  const current = useRef(onPaste)
  useEffect(() => {
    current.current = onPaste
  }, [onPaste])
  useEffect(() => {
    if (!enabled) return
    function onDocumentPaste(e: ClipboardEvent) {
      const pasted = pastedLog(e)
      if (!pasted) return
      e.preventDefault()
      current.current(pasted)
    }
    document.addEventListener('paste', onDocumentPaste)
    return () => document.removeEventListener('paste', onDocumentPaste)
  }, [enabled])
}
