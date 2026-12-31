import { expect, it, vi } from "vitest";
import { refreshWatched } from "@/lib/banner-server";
import { POST } from "./route";

vi.mock("@/lib/banner-server", () => ({ refreshWatched: vi.fn(async () => []) }));

it("rejects oversized requests instead of returning a partial success", async () => {
  const courses = Array.from({ length: 41 }, (_, i) => ({ subject: "CS", number: String(1000 + i) }));
  const response = await POST(new Request("https://example.invalid/api/banner/watch", {
    method: "POST", body: JSON.stringify({ term: "202730", courses }),
  }));
  expect(response.status).toBe(400);
  expect(refreshWatched).not.toHaveBeenCalled();
});

it("does not forward non-course values to Banner", async () => {
  vi.clearAllMocks();
  const courses = [{ subject: "NUID", number: "1234" }];
  const response = await POST(new Request("https://example.invalid/api/banner/watch", {
    method: "POST", body: JSON.stringify({ term: "202730", courses }),
  }));
  expect(response.status).toBe(400);
  expect(refreshWatched).not.toHaveBeenCalled();
});
