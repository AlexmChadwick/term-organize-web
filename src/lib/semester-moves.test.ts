import { afterEach, expect, it, vi } from "vitest";
import { course, emptyPlan, term } from "./degree/swift-fixtures";
import { loadSemesterMoves } from "./semester-moves";

afterEach(() => vi.unstubAllGlobals());

it.each(["first", "second"])("retries only the failed %s lookup when a swap needs two histories", async (failed) => {
  const plan = emptyPlan();
  const blocking = course(failed === "first" ? "CS 4100" : "CS 4200");
  const partner = course(failed === "first" ? "CS 2100" : "CS 2200", 20);
  plan.terms = [term("home", "spring", 2027, [blocking]), term("next", "fall", 2027, [partner])];
  const requests: string[][] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { keys } = JSON.parse(String(init.body));
    requests.push(keys);
    if (requests.length === (failed === "first" ? 1 : 2)) return new Response(null, { status: 502 });
    const offered = keys[0] === blocking.label ? ["202710"] : ["202630"];
    return Response.json({ checkedTerms: ["202710", "202630"], checkedKeys: keys, offered: { [keys[0]]: offered } });
  });
  const options = { plan, termID: "home", blocking: [blocking.key!], prerequisites: () => null };
  expect((await loadSemesterMoves(options)).historyKnown).toBe(false);
  const retry = await loadSemesterMoves(options);
  expect(requests).toEqual([[blocking.label], [partner.label], [failed === "first" ? blocking.label : partner.label]]);
  expect(retry.historyKnown).toBe(true);
  expect(retry.options[0].movedIn).toEqual([partner.key]);
});
