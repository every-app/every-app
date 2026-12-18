// jsdom has no ResizeObserver, and Optic's segmented controls (the meeting's tabs, Settings'
// Appearance) watch their items with one to place the lozenge. Layout isn't tested here.
if (!("ResizeObserver" in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
