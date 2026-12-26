// The helper route tests use to check a real response against the route's declared output.
import { describe, expect, it } from "vitest";
import { outputProblems } from "./helpers/output.js";

const route = { method: "GET", path: "/x", output: { 200: { type: "object", properties: { data: { type: "array", items: { type: "string" } } }, required: ["data"] } } };

describe("outputProblems", () => {
  it("finds nothing wrong with a matching response", () => {
    expect(outputProblems(route, { statusCode: 200, body: JSON.stringify({ data: ["a"] }) })).toEqual([]);
  });
  it("reports where a response differs", () => {
    expect(outputProblems(route, { statusCode: 200, body: JSON.stringify({ data: [1] }) }).join(" ")).toMatch(/data\/0/);
  });
  it("reports a status the route doesn't declare", () => {
    expect(outputProblems(route, { statusCode: 201, body: "{}" }).join(" ")).toMatch(/201/);
  });
});
