import { expect, it, vi } from "vitest";
import { lookupCourseCatalog } from "@/lib/course-catalog-lookup";
import { POST } from "./route";

vi.mock("@/lib/course-catalog-lookup", () => ({ lookupCourseCatalog: vi.fn(async () => ({})) }));

it("looks up only supported catalog codes and drops metadata", async () => {
  const keys = ["STUDENT 123456789", { subject: "NUID", number: "1234" }, "FREE TEXT",
    "math-209m", { subject: "CS", number: "3000", title: "local" }];
  const result = await POST(new Request("https://example.invalid/api/banner/course-info", {
    method: "POST", body: JSON.stringify({ keys, suggest: true }),
  }));
  expect(result.status).toBe(200);
  expect(lookupCourseCatalog).toHaveBeenCalledExactlyOnceWith({
    keys: [{ subject: "MATH", number: "209M" }, { subject: "CS", number: "3000" }],
    withAttributes: false, suggest: true,
  });
});
