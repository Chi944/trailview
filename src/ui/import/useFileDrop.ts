import { useEffect, useRef, useState } from 'react'

// Whether a drag carries files, as opposed to text or a link dragged within the page.
export function draggingFiles(e: Pick<DragEvent, 'dataTransfer'>): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files')
}

// Files dropped anywhere on the page. A drop that a drop zone already took
// (it calls preventDefault) is left to it. Without this, a file dropped
// outside a drop zone makes the browser leave the page to show the file.
// While `enabled` is false, drops are still kept from leaving the page but
// open nothing. Returns whether files are being dragged over the page.
export function useFileDrop(onFiles: (files: File[]) => void, enabled: boolean): boolean {
  const current = useRef(onFiles)
  useEffect(() => {
    current.current = onFiles
  }, [onFiles])
  const [over, setOver] = useState(false)

  useEffect(() => {
    // dragenter and dragleave fire for every element crossed; count them to know when the drag leaves the window.
    let depth = 0
    const enter = (e: DragEvent) => {
      if (!draggingFiles(e)) return
      depth++
      if (enabled) setOver(true)
    }
    const leave = (e: DragEvent) => {
      if (!draggingFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setOver(false)
    }
    const overPage = (e: DragEvent) => {
      if (draggingFiles(e)) e.preventDefault()
    }
    const drop = (e: DragEvent) => {
      depth = 0
      setOver(false)
      if (!draggingFiles(e) || e.defaultPrevented) return
      e.preventDefault()
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (enabled && files.length) current.current(files)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', overPage)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', overPage)
      window.removeEventListener('drop', drop)
      setOver(false)
    }
  }, [enabled])
  return over
}
