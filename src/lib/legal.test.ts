import { describe, expect, it } from "vitest";
import { PRIVACY_NOTICE, UNOFFICIAL_NOTICE } from "./legal";

describe("privacy notice", () => {
  it("names what stays on the device and what the server receives", () => {
    expect(PRIVACY_NOTICE).toContain("stay on this device");
    expect(PRIVACY_NOTICE).toContain("Course codes from your plans are sent to this server");
    expect(PRIVACY_NOTICE).toContain("push subscription");
  });

  it("makes no absolute claim that no data leaves the browser", () => {
    expect(PRIVACY_NOTICE).not.toMatch(/no student (personal )?data leaves the browser/i);
  });

  it("keeps the unofficial disclaimer", () => {
    expect(UNOFFICIAL_NOTICE).toContain("unofficial");
    expect(UNOFFICIAL_NOTICE).toContain("Northeastern University or Sandbox");
  });
});
