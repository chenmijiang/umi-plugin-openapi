import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { compileSchemaType } from "../src/core/schemaTypeLowering";
import { printedFormContainsListSeparator, printType } from "../src/core/typePrinter";

const identityRef = (schema: { $ref?: string }) => schema.$ref?.split("/").pop() ?? "X";

const opts = { namespace: "", refName: identityRef };

describe("type printer boundary", () => {
  test("module source imports only typeExpression", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../src/core/typePrinter.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(/from\s+["']\.\/(clientModel|schemaTypeLowering|operations|types)/);
    expect(source).not.toMatch(/openapi/i);
    expect(source).toMatch(/from\s+["']\.\/typeExpression["']/);
  });

  test.each([
    {
      name: "single enum literal",
      schema: { type: "array", items: { type: "string", enum: ["a"] } },
      expected: '"a"[]',
    },
    {
      name: "single allOf branch",
      schema: { type: "array", items: { allOf: [{ type: "string" }] } },
      expected: "(string)[]",
    },
    {
      name: "object property enum",
      schema: {
        type: "array",
        items: {
          type: "object",
          properties: { x: { type: "string", enum: ["a", "b"] } },
        },
      },
      expected: '({\n"x"?: "a" | "b";\n})[]',
    },
    {
      name: "dictionary enum values",
      schema: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: { type: "string", enum: ["a", "b"] },
        },
      },
      expected: '(Record<string, "a" | "b">)[]',
    },
    {
      name: "tuple of enum",
      schema: {
        type: "array",
        items: { type: "array", items: [{ type: "string", enum: ["a", "b"] }] },
      },
      expected: '(["a" | "b"])[]',
    },
    {
      name: "oneOf single enum branch",
      schema: {
        type: "array",
        items: { oneOf: [{ type: "string", enum: ["a", "b"] }] },
      },
      expected: '((("a" | "b")))[]',
    },
    {
      name: "enum literal embeds separator",
      schema: { type: "array", items: { type: "string", enum: ["a | b"] } },
      expected: '("a | b")[]',
    },
    {
      name: "object property description separator",
      schema: {
        type: "array",
        items: {
          type: "object",
          properties: {
            x: { type: "string", description: "a | b" },
          },
        },
      },
      expected: '({\n/** a | b */\n"x"?: string;\n})[]',
    },
  ] as const)("array legacy parens: $name", ({ schema, expected }) => {
    expect(compileSchemaType(schema, opts)).toBe(expected);
  });

  test("record and index signature print from structure", () => {
    const record = printType({
      kind: "record",
      value: { kind: "keyword", keyword: "number" },
    });
    expect(record).toBe("Record<string, number>");

    const objectWithIndex = printType({
      kind: "object",
      properties: [{ key: "id", type: { kind: "keyword", keyword: "string" }, required: true }],
      indexSignature: {
        types: [
          { kind: "keyword", keyword: "number" },
          { kind: "keyword", keyword: "string" },
        ],
      },
    });
    expect(objectWithIndex).toBe(`{\n"id": string;\n[key: string]: number | string; }`);
  });

  test("nullable node matches legacy wrap", () => {
    const type = compileSchemaType({ type: "string", nullable: true }, opts);
    expect(type).toBe("(string) | null");
    expect(
      printType({
        kind: "nullable",
        inner: {
          kind: "union",
          members: [
            { kind: "keyword", keyword: "string" },
            { kind: "keyword", keyword: "number" },
          ],
        },
      }),
    ).toBe("(string | number) | null");
  });

  test("tuple and record propagate separators for array wrapping", () => {
    expect(
      printedFormContainsListSeparator({
        kind: "record",
        value: { kind: "enum", literals: ['"a"', '"b"'] },
      }),
    ).toBe(true);
    expect(
      printedFormContainsListSeparator({
        kind: "tuple",
        elements: [{ kind: "enum", literals: ['"a"', '"b"'] }],
      }),
    ).toBe(true);
  });
});
