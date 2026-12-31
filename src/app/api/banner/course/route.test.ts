import { beforeEach, expect, it, vi } from "vitest";
import { refreshCourse } from "@/lib/banner-server";
import { GET } from "./route";

vi.mock("@/lib/banner-server", () => ({ refreshCourse: vi.fn(async () => ({})) }));
vi.mock("@/lib/catalog-store", () => ({ loadBundledCatalog: async () => null }));

beforeEach(() => { vi.clearAllMocks(); });

it("rejects an ID label before refreshing a course", async () => {
  const response = await GET(new Request("https://example.invalid/api/banner/course?term=202730&subject=NUID&number=1234"));
  expect(response.status).toBe(400);
  expect(refreshCourse).not.toHaveBeenCalled();
});

it("refreshes a valid course with a suffix", async () => {
  const response = await GET(new Request("https://example.invalid/api/banner/course?term=202730&subject=math&number=209m"));
  expect(response.status).toBe(200);
  expect(refreshCourse).toHaveBeenCalledExactlyOnceWith("202730", "MATH", "209M", []);
});
