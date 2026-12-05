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
  // The drawing is placed outside React, after the source draws or fails.
  const [drawn, setDrawn] = useState(false)
  const zoomRef = useRef(1)
  // Scrolls a diagram wider than the pane sideways.
  const frame = useRef<HTMLDivElement>(null)
  const zoomInButton = useRef<HTMLButtonElement>(null)
  const zoomOutButton = useRef<HTMLButtonElement>(null)
  // Keeps the diagram's point at x, y where it was on screen.
  const zoomTo = (next: number, x: number, y: number) => {
    const wrapper = frame.current
    const drawing = wrapper?.querySelector('figure svg')
    if (!wrapper || !drawing || next === zoomRef.current) return
    const before = drawing.getBoundingClientRect()
    zoomRef.current = next
    flushSync(() => setZoom(next))
    const after = drawing.getBoundingClientRect()
    const across = (x - before.left) / before.width
    const down = (y - before.top) / before.height
    wrapper.scrollLeft += after.left + across * after.width - x
    const scroller = verticalScroller(wrapper)
    if (scroller) scroller.scrollTop += after.top + down * after.height - y
  }
  // Keeps the middle of the drawing's visible part, below the toolbar, in place.
  const zoomToVisibleMiddle = (next: number) => {
    const wrapper = frame.current
    const drawing = wrapper?.querySelector('figure svg')
    if (!wrapper || !drawing) return
    const box = drawing.getBoundingClientRect()
    const sideways = wrapper.getBoundingClientRect()
    const pane = verticalScroller(wrapper)?.getBoundingClientRect() ?? box
    const toolbarBottom = toolbar?.getBoundingClientRect().bottom ?? pane.top
    const top = Math.max(box.top, pane.top, toolbarBottom)
    const bottom = Math.min(box.bottom, pane.bottom)
    const left = Math.max(box.left, sideways.left)
    const right = Math.min(box.right, sideways.right)
    zoomTo(next, (left + right) / 2, (top + bottom) / 2)
  }
  // A button its own press turns off hands keyboard focus to one still on.
  const press = (
    next: number,
    stillOn: boolean,
    handOff: HTMLButtonElement | null,
  ) => {
    zoomToVisibleMiddle(next)
    if (!stillOn) handOff?.focus()
  }
  useEffect(() => {
    const element = frame.current
    if (!element) return
    const check = () => setDrawn(!!element.querySelector('figure svg'))
    check()
    const drawings = new MutationObserver(check)
    drawings.observe(element, { childList: true, subtree: true })
    return () => drawings.disconnect()
  }, [])
  useEffect(() => {
    const element = frame.current
    if (!element) return
    // React's wheel handlers are passive, so this one is added directly.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      if (!element.querySelector('figure svg')) return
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
          ref={zoomOutButton}
          aria-label="Zoom out"
          title="Zoom out"
          disabled={!drawn || smaller === zoom}
          onClick={() => press(smaller, smaller !== 1, zoomInButton.current)}
        >
          <ZoomOut size={16} aria-hidden />
        </IconButton>
        <IconButton
          ref={zoomInButton}
          aria-label="Zoom in"
          title="Zoom in"
          disabled={!drawn || larger === zoom}
          onClick={() =>
            press(
              larger,
              wheelZoom(larger, -notch) !== larger,
              zoomOutButton.current,
            )
          }
        >
          <ZoomIn size={16} aria-hidden />
        </IconButton>
        <IconButton
          aria-label="Fit to pane"
          title="Fit to pane"
          disabled={!drawn || zoom === 1}
          onClick={() => press(1, false, zoomInButton.current)}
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
