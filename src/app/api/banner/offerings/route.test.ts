import { expect, it, vi } from "vitest";
import { offeringHistoryFor } from "@/lib/banner-server";
import { POST } from "./route";

vi.mock("@/lib/banner-server", () => ({ offeringHistoryFor: vi.fn() }));

it("keeps cache errors and paths out of offering responses", async () => {
  const path = "/synthetic/cache/offerings";
  const message = `EACCES: permission denied, mkdir '${path}'`;
  vi.mocked(offeringHistoryFor).mockRejectedValueOnce(new Error(message));

  const response = await POST(new Request("http://localhost/api/banner/offerings", {
    method: "POST",
    body: JSON.stringify({ keys: ["CS 1000"] }),
  }));
  expect(response.status).toBe(502);
  const body = await response.text();
  expect(body).not.toContain(path);
  expect(body).not.toContain(message);
  expect(JSON.parse(body)).toEqual({ error: "Couldn't check when these courses are offered." });
});
