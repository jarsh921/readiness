import { describe, expect, it } from "vitest";
import { isHtmlContentType } from "./index.js";

// Regression test found while dogfooding against a real pure-JSON-API
// backend (FastAPI, no HTML templates): the planner can still invent
// browser-shaped flows for endpoints that only ever return JSON, and the
// automator would then correctly report "no interactive elements" as a
// failure — technically accurate, but a category mismatch (no browsable UI
// at all), not a real app bug. runAgentTests checks this deterministically
// before ever engaging the automator.
describe("isHtmlContentType", () => {
  it("accepts a plain text/html content type", () => {
    expect(isHtmlContentType("text/html")).toBe(true);
  });

  it("accepts text/html with a charset parameter", () => {
    expect(isHtmlContentType("text/html; charset=utf-8")).toBe(true);
  });

  it("rejects a JSON API response", () => {
    expect(isHtmlContentType("application/json")).toBe(false);
  });

  it("rejects an empty/missing content type", () => {
    expect(isHtmlContentType("")).toBe(false);
  });
});
