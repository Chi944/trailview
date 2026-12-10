import { useEffect, useRef } from 'react'

export const SHORTCUTS: [string, string][] = [
  ['↑ ↓ or j k', 'Move through events'],
  ['Page Up / Page Down', 'Move ten events'],
  ['Home / End', 'First or last event'],
  ['Enter', 'Open the selected event'],
  ['← →', 'Fold or unfold the sub-agent on the current row, or else collapse or expand its step'],
  ['Esc', 'Close the detail panel or this list'],
  ['[ / ]', 'Previous or next run, in a file with several'],
  ['/', 'Search events'],
  ['n / N or Enter / Shift+Enter in the search box', 'Next or previous search match'],
  ['x / X', 'Next or previous error or failed call, without hiding the rest'],
  ['e', 'Toggle errors only'],
  ['c', 'Show or hide the cost breakdown'],
  ['u', 'Show or hide the approvals audit trail'],
  ['a', 'Focus the approvals lane (← → move between approvals, Enter opens one)'],
  ['t', 'Focus the timeline'],
  ['?', 'Show these shortcuts'],
]

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null)
  // Focus moves into the list while it is open and back to where it was after.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    close.current?.focus()
    return () => {
      if (before?.isConnected) before.focus()
    }
  }, [])
  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        onClick={(e) => e.stopPropagation()}
        // The close button is the only control, so Tab stays on it rather than leaving the dialog.
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            e.preventDefault()
            close.current?.focus()
          }
        }}
      >
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <dl className="shortcuts">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={keys}>
              <dt>
                <kbd>{keys}</kbd>
              </dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
        <button ref={close} type="button" className="button" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}
