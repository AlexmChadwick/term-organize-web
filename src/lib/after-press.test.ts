import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type AfterPress = typeof import("./after-press").afterPress;

describe("afterPress", () => {
  let afterPress: AfterPress;
  let fake: EventTarget;
  const fire = (type: string) => fake.dispatchEvent(new Event(type));

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    fake = new EventTarget();
    vi.stubGlobal("window", fake);
    ({ afterPress } = await import("./after-press"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("runs on the next turn when nothing is pressed", () => {
    const callback = vi.fn();
    afterPress(callback);
    expect(callback).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("waits for the pointer release", () => {
    const callback = vi.fn();
    fire("pointerdown");
    afterPress(callback);
    vi.runAllTimers();
    expect(callback).not.toHaveBeenCalled();
    fire("pointerup");
    vi.runAllTimers();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it.each(["contextmenu", "keydown", "blur"])("treats %s as the end of a press with no release", (type) => {
    fire("pointerdown");
    fire(type);
    const callback = vi.fn();
    afterPress(callback);
    vi.runAllTimers();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it.each(["contextmenu", "keydown", "blur"])("runs a waiting callback when %s ends the press", (type) => {
    const callback = vi.fn();
    fire("pointerdown");
    afterPress(callback);
    fire(type);
    vi.runAllTimers();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("does not run a canceled callback", () => {
    const callback = vi.fn();
    fire("pointerdown");
    const cancel = afterPress(callback);
    cancel();
    fire("contextmenu");
    vi.runAllTimers();
    expect(callback).not.toHaveBeenCalled();
  });
});
