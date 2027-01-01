let pressed = false;
if (typeof window !== "undefined") {
  const release = () => { pressed = false; };
  window.addEventListener("pointerdown", () => { pressed = true; }, true);
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
}

/**
 * Runs the callback once the current press or tap has clicked its target. A tap blurs the old
 * field after its pointer is released, so this always waits for the current event to finish.
 * Returns a function that cancels the callback.
 */
export function afterPress(callback: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    window.removeEventListener("pointerup", run, true);
    window.removeEventListener("pointercancel", run, true);
  };
  const run = () => {
    stop();
    timer = setTimeout(callback);
  };
  if (pressed) {
    window.addEventListener("pointerup", run, true);
    window.addEventListener("pointercancel", run, true);
  } else {
    run();
  }
  return () => {
    stop();
    clearTimeout(timer);
  };
}
