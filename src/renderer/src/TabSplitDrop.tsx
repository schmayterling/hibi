import { type DragEvent as ReactDragEvent, useEffect, useState } from 'react'

/** The drag type the tab strip sets, carrying the dragged tab's id. */
const tabDrag = 'application/x-hibi-tab'

/**
 * While a document tab is dragged, the right half of the editor takes it and
 * shows it beside the note on screen, as Split right does.
 */
export function TabSplitDrop({ onSplit }: { onSplit: (id: string) => void }) {
  const [dragging, setDragging] = useState(false)
  const [over, setOver] = useState(false)
  useEffect(() => {
    const start = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes(tabDrag)) setDragging(true)
    }
    const end = () => {
      setDragging(false)
      setOver(false)
    }
    document.addEventListener('dragstart', start)
    document.addEventListener('dragend', end)
    document.addEventListener('drop', end)
    return () => {
      document.removeEventListener('dragstart', start)
      document.removeEventListener('dragend', end)
      document.removeEventListener('drop', end)
    }
  }, [])
  if (!dragging) return null
  const accept = (event: ReactDragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setOver(true)
  }
  return (
    <div
      className="tab-split-drop"
      data-over={over}
      aria-hidden
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        const id = event.dataTransfer.getData(tabDrag)
        if (id) onSplit(id)
      }}
    >
      {over && <span className="tab-split-drop-label">Split right</span>}
    </div>
  )
}
