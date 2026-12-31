import { beforeEach, expect, it, vi } from "vitest";
import { offeringHistoryFor } from "@/lib/banner-server";
import { POST } from "./route";

vi.mock("@/lib/banner-server", () => ({ offeringHistoryFor: vi.fn(async () => ({ toJSON: () => ({}) })) }));

function lookup(keys: string[]) {
  return POST(new Request("https://example.invalid/api/banner/offerings", {
    method: "POST", body: JSON.stringify({ keys }),
  }));
}

beforeEach(() => { vi.clearAllMocks(); });

it("skips the history lookup when all keys are invalid", async () => {
  const result = await lookup(["STUDENT 123456789", "NUID 1234"]);
  expect(result.status).toBe(400);
  expect(offeringHistoryFor).not.toHaveBeenCalled();
});

it("looks up only valid courses from a mixed list", async () => {
  const result = await lookup(["STUDENT 123456789", "math-209m", "NUID 1234"]);
  expect(result.status).toBe(200);
  expect(offeringHistoryFor).toHaveBeenCalledExactlyOnceWith([{ subject: "MATH", number: "209M" }]);
});
