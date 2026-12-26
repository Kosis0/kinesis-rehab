import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

const DISMISS_DISTANCE_PX = 88;
const DISMISS_VELOCITY_DISTANCE_PX = 36;
const DISMISS_VELOCITY_PX_PER_MS = 0.45;
const SPRING_BACK_MS = 220;

function isCalmMotionActive(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  if (document.documentElement?.dataset?.calmMotion === 'true') return true;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export interface SheetSwipeHandleProps {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  style: { touchAction: 'pan-x pinch-zoom' };
}

/**
 * Adds natural swipe-down-to-dismiss interaction to a bottom-sheet `<dialog>` header
 * or drag handle without interfering with inner scrollable lists.
 */
export function useSheetSwipeDismiss(
  dialogRef: RefObject<HTMLDialogElement | null>,
  onDismiss: () => void,
  enabled = true,
): { handleProps: SheetSwipeHandleProps } {
  const dragRef = useRef<{
    active: boolean;
    pointerId: number;
    startY: number;
    startMs: number;
    lastDy: number;
  }>({
    active: false,
    pointerId: -1,
    startY: 0,
    startMs: 0,
    lastDy: 0,
  });
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, []);

  const clearInlineStyles = useCallback((dialog: HTMLDialogElement | null) => {
    if (!dialog) return;
    dialog.style.transition = '';
    dialog.style.transform = '';
  }, []);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled) return;
      if (typeof window !== 'undefined' && window.innerWidth >= 1024) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // Ignore drags initiated directly on buttons/inputs inside the header bar
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, [role="tab"]')) return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }

      dragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startY: e.clientY,
        startMs: performance.now(),
        lastDy: 0,
      };
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore unsupported pointer capture errors.
      }
    },
    [dialogRef, enabled],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const state = dragRef.current;
      if (!state.active || e.pointerId !== state.pointerId) return;
      const dy = Math.max(0, e.clientY - state.startY);
      state.lastDy = dy;

      const dialog = dialogRef.current;
      if (!dialog) return;
      if (!isCalmMotionActive()) {
        dialog.style.transition = 'none';
        dialog.style.transform = dy > 0 ? `translateY(${dy.toFixed(1)}px)` : '';
      }
    },
    [dialogRef],
  );

  const finishDrag = useCallback(
    (e: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
      const state = dragRef.current;
      if (!state.active || e.pointerId !== state.pointerId) return;
      state.active = false;
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }
      } catch {
        // Ignore already-released pointer capture errors.
      }

      const dialog = dialogRef.current;
      const dy = state.lastDy;
      const dt = Math.max(1, performance.now() - state.startMs);
      const velocity = dy / dt;
      const shouldDismiss =
        !cancelled &&
        (dy >= DISMISS_DISTANCE_PX ||
          (dy >= DISMISS_VELOCITY_DISTANCE_PX && velocity >= DISMISS_VELOCITY_PX_PER_MS));

      if (shouldDismiss) {
        clearInlineStyles(dialog);
        onDismiss();
        return;
      }

      if (dialog && dy > 0) {
        if (isCalmMotionActive()) {
          clearInlineStyles(dialog);
        } else {
          dialog.style.transition = `transform ${SPRING_BACK_MS}ms cubic-bezier(0.32, 0.72, 0, 1)`;
          dialog.style.transform = '';
          resetTimerRef.current = window.setTimeout(() => {
            clearInlineStyles(dialog);
            resetTimerRef.current = null;
          }, SPRING_BACK_MS + 20);
        }
      } else {
        clearInlineStyles(dialog);
      }
    },
    [clearInlineStyles, dialogRef, onDismiss],
  );

  const onPointerUp = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => finishDrag(e, false),
    [finishDrag],
  );

  const onPointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => finishDrag(e, true),
    [finishDrag],
  );

  return {
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      style: { touchAction: 'pan-x pinch-zoom' },
    },
  };
}
