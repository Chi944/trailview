import { useRef, useState, type DragEvent } from 'react'

interface Props {
  // With `pair`, a second picked or dropped file comes too, to compare against.
  onFile: (file: File, second?: File) => void
  label?: string
  disabled?: boolean
  // Says that a pasted log opens too, where the page listens for pastes.
  pasteHint?: boolean
  // Lets two files be picked or dropped at once, to compare them.
  pair?: boolean
}

// Picks a local file. It is read in this tab, off the main thread, and never uploaded anywhere.
export function FilePicker({ onFile, label = 'Open a log file', disabled = false, pasteHint = false, pair = false }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  function read(files: FileList | null | undefined) {
    const [first, second] = files ? Array.from(files) : []
    if (first) onFile(first, pair ? second : undefined)
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    read(e.dataTransfer.files)
  }

  return (
    <div
      className={`dropzone${dragging ? ' dropzone--active' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <button type="button" className="button button--primary" disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </button>
      <span className="muted">
        {pasteHint ? 'or drop one here, or paste it' : 'or drop one here'}
        {pair && ' (pick or drop two to compare them)'}
      </span>
      <input
        ref={input}
        type="file"
        accept=".jsonl,.ndjson,.json,.txt,.gz,application/x-ndjson,application/gzip"
        multiple={pair}
        hidden
        data-testid="file-input"
        onChange={(e) => {
          read(e.target.files)
          e.target.value = ''
        }}
      />
    </div>
  )
}
