let pressed = false;

/** Events that end a press. A context menu, a key press or a lost window can hide the pointer release. */
const ENDS = ["pointerup", "pointercancel", "contextmenu", "keydown"] as const;
const waiting = new Set<() => void>();

function release() {
  pressed = false;
  for (const run of [...waiting]) run();
}

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { pressed = true; }, true);
  for (const type of ENDS) window.addEventListener(type, release, true);
  // Without capture, only the window's own blur arrives here, not a field losing focus.
  window.addEventListener("blur", release);
}

/**
 * Runs the callback once the current press or tap has clicked its target. A tap blurs the old
 * field after its pointer is released, so this always waits for the current event to finish.
 * A context menu, a key press or the window losing focus also ends the press, because the
 * browser may never report the pointer release.
 * Returns a function that cancels the callback.
 */
export function afterPress(callback: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    waiting.delete(run);
    timer = setTimeout(callback);
  };
  if (pressed) {
    waiting.add(run);
  } else {
    run();
  }
  return () => {
    waiting.delete(run);
    clearTimeout(timer);
  };
}
