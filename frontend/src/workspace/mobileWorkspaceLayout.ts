import type { WindowId } from './useWorkspaceStore';

/** Tailwind `md` breakpoint used across the Studio workspace. */
export const MOBILE_BREAKPOINT_PX = 768;

/** Narrow phone threshold where Dock tiles shrink for comfortable horizontal scrolling. */
export const COMPACT_DOCK_BREAKPOINT_PX = 640;

export function isMobileViewport(width: number): boolean {
  return width > 0 && width < MOBILE_BREAKPOINT_PX;
}

/**
 * Pick which open window owns the mobile single-pane viewport.
 * Prefers the currently focused/revealed window if it is still open;
 * otherwise falls back to the first open window in preset order.
 */
export function resolveMobileActiveWindow(
  open: readonly WindowId[],
  focused: WindowId | null,
): WindowId | null {
  if (open.length === 0) return null;
  if (focused && open.includes(focused)) return focused;
  return open[0];
}

/**
 * Dock geometry adapts to viewport width so all 14 window launchers remain
 * reachable on narrow phones without hover-magnification clipping.
 */
export function getDockGeometry(viewportWidth: number): {
  isMobile: boolean;
  baseSize: number;
  maxSize: number;
  magnify: boolean;
  shelfHeight: number;
  gap: number;
} {
  const isMobile = viewportWidth > 0 && viewportWidth < MOBILE_BREAKPOINT_PX;
  const isCompact = viewportWidth > 0 && viewportWidth < COMPACT_DOCK_BREAKPOINT_PX;
  const isNarrowDesktop = viewportWidth >= MOBILE_BREAKPOINT_PX && viewportWidth < 1024;
  if (isMobile) {
    return {
      isMobile: true,
      baseSize: isCompact ? 36 : 38,
      maxSize: isCompact ? 36 : 38,
      magnify: false,
      shelfHeight: 54,
      gap: 6,
    };
  }
  if (isNarrowDesktop) {
    return {
      isMobile: false,
      baseSize: 36,
      maxSize: 52,
      magnify: true,
      shelfHeight: 52,
      gap: 6,
    };
  }
  return {
    isMobile: false,
    baseSize: 42,
    maxSize: 60,
    magnify: true,
    shelfHeight: 58,
    gap: 9,
  };
}
