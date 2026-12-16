// Where the dictation capsule sits (capsuleWindow.ts). No Electron import (tested).

/** The window, in points: room for the capsule and its shadow. Its bottom sits MARGIN above the
 * work area's bottom (above the Dock). */
export const CAPSULE = { width: 480, height: 56 } as const;
const MARGIN = 24;

/** Bottom middle of a work area. */
export function capsuleBounds(workArea: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.round(workArea.x + (workArea.width - CAPSULE.width) / 2),
    y: Math.round(workArea.y + workArea.height - CAPSULE.height - MARGIN),
    width: CAPSULE.width,
    height: CAPSULE.height,
  };
}
