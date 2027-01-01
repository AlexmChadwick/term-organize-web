import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import PageError from "./error";

it("shows just the page error heading and retry button without guessing the cause", () => {
  const html = renderToStaticMarkup(createElement(PageError, { reset: () => {} }));
  expect(html.replace(/<[^>]+>/g, " ").trim().replace(/\s+/g, " ")).toBe("This page hit a problem Retry page");
  expect(html).toMatch(/<button[^>]*>Retry page<\/button>/);
});
