import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as ts from "typescript";
import { describe, expect, test } from "vitest";

import type * as Core from "../src/core";

const require = createRequire(import.meta.url);
const { generateService } = require("umi-plugin-openapi/core") as typeof Core;

async function compileConsumer(outputPath: string, consumer: string) {
  await writeFile(
    join(outputPath, "request.d.ts"),
    `declare module "gen-request" { export default function request<T>(url: string, options: Record<string, unknown>): Promise<T>; }`,
  );
  await writeFile(join(outputPath, "consumer.ts"), consumer);
  const rootNames = [join(outputPath, "consumer.ts")];
  const typingsPath = join(outputPath, "typings.d.ts");
  try {
    await readFile(typingsPath, "utf8");
    rootNames.push(typingsPath);
  } catch {
    /* no typings */
  }
  const program = ts.createProgram({
    rootNames,
    options: {
      strict: true,
      noEmit: true,
      types: [],
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
    },
  });
  expect(
    ts.formatDiagnostics(ts.getPreEmitDiagnostics(program), {
      getCanonicalFileName: (f) => f,
      getCurrentDirectory: () => outputPath,
      getNewLine: () => "\n",
    }),
  ).toBe("");
}

describe("type expression generation (public core)", () => {
  test("array/object/nullable/index outputs stay strict-consumable", async ({ onTestFinished }) => {
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-type-expr-gen-"));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await writeFile(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Type expr", version: "1.0.0" },
        components: {
          schemas: {
            Tags: {
              type: "array",
              items: { type: "string", enum: ["a"] },
            },
            Branches: {
              type: "array",
              items: { allOf: [{ type: "string" }] },
            },
            Choices: {
              type: "array",
              items: {
                type: "object",
                properties: { choice: { type: "string", enum: ["x", "y"] } },
              },
            },
            Dict: {
              type: "object",
              additionalProperties: { type: "number" },
            },
            Bag: {
              type: "object",
              properties: { note: { type: "string" } },
              additionalProperties: { type: "boolean" },
            },
            Maybe: { type: "string", nullable: true },
            WrapperTuple: {
              type: "array",
              items: { type: "array", items: [{ type: "string", enum: ["a", "b"] }] },
            },
            WrapperDict: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: { type: "string", enum: ["a", "b"] },
              },
            },
          },
        },
        paths: {
          "/items": {
            get: {
              operationId: "readItems",
              tags: ["items"],
              responses: {
                "200": {
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          tags: { $ref: "#/components/schemas/Tags" },
                          branches: { $ref: "#/components/schemas/Branches" },
                          choices: { $ref: "#/components/schemas/Choices" },
                          dict: { $ref: "#/components/schemas/Dict" },
                          bag: { $ref: "#/components/schemas/Bag" },
                          maybe: { $ref: "#/components/schemas/Maybe" },
                          wrapperTuple: { $ref: "#/components/schemas/WrapperTuple" },
                          wrapperDict: { $ref: "#/components/schemas/WrapperDict" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    );

    await generateService({
      schemaPath,
      serversPath,
      formatter: "none",
      namespace: "API",
      requestLibPath: "gen-request",
    });

    const typings = await readFile(join(serversPath, "api", "typings.d.ts"), "utf8");
    expect(typings).toMatch(/type Tags = "a"\[\]/);
    expect(typings).toMatch(/type Branches = \(string\)\[\]/);
    expect(typings).toMatch(/type Choices = \(\{\n"choice"\?: "x" \| "y";\n\}\)\[\]/);
    expect(typings).toMatch(/type Dict = Record<string, number>/);
    expect(typings).toMatch(/\[key: string\]: boolean \| string \| undefined; /);
    expect(typings).toMatch(/type Maybe = \(string\) \| null/);
    expect(typings).toMatch(/type WrapperTuple = \(\["a" \| "b"\]\)\[\]/);
    expect(typings).toMatch(/type WrapperDict = \(Record<string, "a" \| "b">\)\[\]/);

    const output = join(serversPath, "api");
    await compileConsumer(
      output,
      `const tags: API.Tags = ["a"];
       // @ts-expect-error single-value enum array rejects other literals
       const badTags: API.Tags = ["b"];
       const branches: API.Branches = ["text"];
       const choices: API.Choices = [{ choice: "x" }];
       // @ts-expect-error inner enum is not an open string
       const badChoice: API.Choices = [{ choice: "z" }];
       const dict: API.Dict = { n: 1 };
       const bag: API.Bag = { note: "ok", extra: true };
       const maybe: API.Maybe = null;
       // @ts-expect-error nullable does not accept numbers without narrowing
       const badMaybe: API.Maybe = 1;`,
    );
  });

  test("customType opaque string and origin namespace are preserved", async ({
    onTestFinished,
  }) => {
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-type-expr-hook-"));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await writeFile(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Hooks", version: "1.0.0" },
        components: {
          schemas: {
            Box: { type: "object", properties: { size: { type: "number" } } },
          },
        },
        paths: {
          "/box": {
            get: {
              operationId: "readBox",
              tags: ["box"],
              responses: {
                "200": {
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/Box" },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    );

    const trace: string[] = [];
    await generateService({
      schemaPath,
      serversPath,
      formatter: "none",
      namespace: "NS",
      requestLibPath: "gen-request",
      hook: {
        customType(schema, namespace, origin) {
          trace.push(`customType:${namespace ?? ""}`);
          if (schema && typeof schema === "object" && schema.properties?.size) {
            return "OpaqueBox";
          }
          return origin(schema, "InnerNS");
        },
      },
    });

    expect(trace.some((entry) => entry.startsWith("customType:NS"))).toBe(true);
    const typings = await readFile(join(serversPath, "api", "typings.d.ts"), "utf8");
    expect(typings).toMatch(/type Box = OpaqueBox/);
  });
});
