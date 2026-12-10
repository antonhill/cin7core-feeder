// Mount-time read sharing (client side). The quotation page mounts several panels that each ask the server for the SAME thing (the customer details, the budget status) as they appear, and
// server actions run one after another, so every duplicate costs a full round trip before the page is usable. A read started here is shared with an identical read that is requested while
// it is still in flight, and ONLY while the person has not touched the page since it started: any click, key press or form submit ends the sharing, so a read that follows an action (an
// edit, a save, an approval) always goes to the server for itself and can never receive an answer that was read before the change. Nothing is cached after the read completes.
let lastInputAt = 0;
let lastInputWall = 0;
if (typeof window !== "undefined") {
  for (const type of ["pointerdown", "click", "keydown", "input", "change", "submit", "touchstart"]) window.addEventListener(type, () => { lastInputAt = performance.now(); lastInputWall = Date.now(); }, { capture: true, passive: true });
}
const inFlight = new Map<string, { startedAt: number; promise: Promise<unknown> }>();

export function sharedMountRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const hit = inFlight.get(key);
  if (hit && lastInputAt <= hit.startedAt) return hit.promise as Promise<T>;
  const entry = { startedAt: performance.now(), promise: undefined as unknown as Promise<T> };
  entry.promise = read().finally(() => { if (inFlight.get(key) === entry) inFlight.delete(key); });
  inFlight.set(key, entry);
  return entry.promise as Promise<T>;
}

/** True when the person has clicked, typed or submitted anything since the given wall-clock time (ms since the epoch). */
export const inputSince = (wallMs: number): boolean => lastInputWall >= wallMs;
