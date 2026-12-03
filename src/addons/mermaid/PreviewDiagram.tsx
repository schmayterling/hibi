import { Scan, ZoomIn, ZoomOut } from 'lucide-react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { wheelZoom } from '../../renderer/src/ImageViewer'
import { IconButton, PreviewActions } from '../ui'
import { Diagram } from './BlockContent'

// A button press zooms as far as one notch of the wheel.
const notch = 100

/** The nearest ancestor that scrolls the diagram up and down. */
function verticalScroller(element: Element) {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  )
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent
  return null
}

/**
 * A Mermaid document's diagram, fitted to the pane. Ctrl or ⌘ with the wheel,
 * or the zoom buttons, enlarge it up to eight times.
 */
export default function PreviewDiagram({
  source,
  toolbar,
}: {
  source: string
  toolbar: HTMLElement | null
}) {
  const [zoom, setZoom] = useState(1)
  const zoomRef = useRef(1)
  const frame = useRef<HTMLDivElement>(null)
  // Keeps the diagram's point at x, y where it was on screen.
  const zoomTo = (next: number, x: number, y: number) => {
    const figure = frame.current?.querySelector('figure')
    const drawing = figure?.querySelector('svg')
    if (!figure || !drawing || next === zoomRef.current) return
    const before = drawing.getBoundingClientRect()
    zoomRef.current = next
    flushSync(() => setZoom(next))
    const after = drawing.getBoundingClientRect()
    const across = (x - before.left) / before.width
    const down = (y - before.top) / before.height
    figure.scrollLeft += after.left + across * after.width - x
    const scroller = verticalScroller(figure)
    if (scroller) scroller.scrollTop += after.top + down * after.height - y
  }
  const zoomToCenter = (next: number) => {
    const drawing = frame.current?.querySelector('figure svg')
    if (!drawing) return
    const box = drawing.getBoundingClientRect()
    const visibleTop = Math.max(box.top, 0)
    const visibleBottom = Math.min(box.bottom, window.innerHeight)
    zoomTo(next, box.left + box.width / 2, (visibleTop + visibleBottom) / 2)
  }
  useEffect(() => {
    const element = frame.current
    if (!element) return
    // React's wheel handlers are passive, so this one is added directly.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const next = wheelZoom(zoomRef.current, event.deltaY)
      zoomTo(next, event.clientX, event.clientY)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  })
  const larger = wheelZoom(zoom, -notch)
  const smaller = wheelZoom(zoom, notch)
  const style = { '--diagram-zoom': zoom } as CSSProperties
  return (
    <div ref={frame} className="mermaid-zoom" style={style}>
      <PreviewActions target={toolbar}>
        <IconButton
          aria-label="Zoom out"
          title="Zoom out"
          disabled={smaller === zoom}
          onClick={() => zoomToCenter(smaller)}
        >
          <ZoomOut size={16} aria-hidden />
        </IconButton>
        <IconButton
          aria-label="Zoom in"
          title="Zoom in"
          disabled={larger === zoom}
          onClick={() => zoomToCenter(larger)}
        >
          <ZoomIn size={16} aria-hidden />
        </IconButton>
        <IconButton
          aria-label="Fit to pane"
          title="Fit to pane"
          disabled={zoom === 1}
          onClick={() => zoomToCenter(1)}
        >
          <Scan size={16} aria-hidden />
        </IconButton>
      </PreviewActions>
      <Diagram
        source={source}
        emptyText="Write Mermaid source to draw a diagram."
      />
    </div>
  )
}
