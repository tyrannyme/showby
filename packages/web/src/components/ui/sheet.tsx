import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { dragOffset, reducedMotion, releaseSpeed, shouldDismiss } from "@/lib/motion"
import { XIcon } from "lucide-react"

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn("sheet-backdrop fixed inset-0 z-50 bg-stage/70", className)}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  instant = false,
  onDragClose,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  /** Opened or closed by a key: no motion (docs/architecture.md, "Motion"). */
  instant?: boolean
  /** Given on a sheet from the bottom: it can be dragged down to close, and this closes it. */
  onDragClose?: () => void
}) {
  const drag = useDragToClose(side === "bottom" ? onDragClose : undefined)
  return (
    <SheetPortal>
      <SheetOverlay data-instant={instant ? "" : undefined} />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-side={side}
        data-instant={instant ? "" : undefined}
        {...drag}
        className={cn(
          "sheet fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-3 right-3"
                size="icon-sm"
              />
            }
          >
            <XIcon
            />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  )
}

/** How far a finger moves before it counts as a drag rather than a tap. */
const DRAG_SLOP = 6

/**
 * Drag a sheet from the bottom down to close it: it follows the finger with no
 * easing, closes past a quarter of its height or on a flick, and otherwise
 * settles back on the drawer curve (lib/motion.ts). A drag starts from the grab
 * handle (`data-sheet-handle`), or anywhere once the sheet is scrolled to its
 * top, so it never fights scrolling inside the sheet.
 */
function useDragToClose(onClose: (() => void) | undefined) {
  const element = React.useRef<HTMLDivElement | null>(null)
  const gesture = React.useRef<{
    id: number
    x: number
    y: number
    handle: boolean
    dragging: boolean
    offset: number
    moves: { y: number; t: number }[]
  } | null>(null)

  // A finger moving down a sheet at its top would scroll (and so cancel the
  // pointer); refuse that scroll, so the move can drag the sheet. The listener
  // must not be passive, so it goes on the popup itself as it mounts.
  const touchmove = React.useCallback((event: TouchEvent) => {
    const g = gesture.current
    const popup = element.current
    const touch = event.touches[0]
    if (!g || !popup || !touch) return
    const dy = touch.clientY - g.y
    if (g.dragging || ((g.handle || popup.scrollTop <= 0) && dy > 0)) event.preventDefault()
  }, [])
  const ref = React.useCallback(
    (node: HTMLDivElement | null) => {
      element.current?.removeEventListener("touchmove", touchmove)
      element.current = node
      node?.addEventListener("touchmove", touchmove, { passive: false })
      // A sheet that went (or came back) starts with no drag in hand.
      if (!node) gesture.current = null
    },
    [touchmove]
  )

  if (!onClose) return {}

  const settle = (close: boolean) => {
    const popup = element.current
    const g = gesture.current
    gesture.current = null
    if (!popup || !g?.dragging) return
    delete popup.dataset.dragging
    popup.dataset.dragged = ""
    setTimeout(() => delete popup.dataset.dragged, 0)
    // Let go: the transition carries on from where the finger left it. With
    // less motion asked for, a closing sheet fades where it stands.
    if (!close || !reducedMotion()) popup.style.transform = ""
    if (close) onClose()
  }

  return {
    ref,
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      // One finger at a time: a second one is not the primary pointer, and does not move the sheet.
      if (!event.isPrimary || event.button !== 0) return
      const handle = !!(event.target as Element).closest("[data-sheet-handle]")
      gesture.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        handle,
        dragging: false,
        offset: 0,
        moves: [],
      }
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      const g = gesture.current
      const popup = element.current
      if (!g || !popup || event.pointerId !== g.id) return
      const dx = event.clientX - g.x
      const dy = event.clientY - g.y
      if (!g.dragging) {
        if (Math.hypot(dx, dy) < DRAG_SLOP) return
        // Sideways, or up a sheet that scrolls: not a drag.
        const down = dy > 0 && Math.abs(dy) > Math.abs(dx)
        if (!(g.handle && Math.abs(dy) > Math.abs(dx)) && !(down && popup.scrollTop <= 0)) {
          gesture.current = null
          return
        }
        g.dragging = true
        g.y = event.clientY
        popup.setPointerCapture(event.pointerId)
        popup.dataset.dragging = ""
      }
      g.offset = dragOffset(event.clientY - g.y)
      g.moves.push({ y: event.clientY, t: event.timeStamp })
      if (g.moves.length > 32) g.moves.shift()
      popup.style.transform = `translateY(${g.offset}px)`
    },
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
      const g = gesture.current
      const popup = element.current
      if (!g || !popup || event.pointerId !== g.id) return
      g.moves.push({ y: event.clientY, t: event.timeStamp })
      settle(
        g.dragging &&
          shouldDismiss({
            distance: g.offset,
            size: popup.offsetHeight,
            speed: releaseSpeed(g.moves),
          })
      )
    },
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => {
      if (gesture.current?.id === event.pointerId) settle(false)
    },
    // A drag that ends on the page is not a click on what it started over.
    onClickCapture: (event: React.MouseEvent) => {
      if (element.current?.dataset.dragged) {
        delete element.current.dataset.dragged
        event.stopPropagation()
        event.preventDefault()
      }
    },
  }
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-0.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "text-base font-medium text-foreground",
        className
      )}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
