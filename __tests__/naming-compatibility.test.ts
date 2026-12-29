import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import type * as Core from "../src/core";

const require = createRequire(import.meta.url);
const { generateService } = require("umi-plugin-openapi/core") as typeof Core;

describe("generated type names", () => {
  test("keeps reserved, numeric, and C# schema names as valid TypeScript identifiers", async ({
    onTestFinished,
  }) => {
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-naming-"));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await writeFile(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Naming", version: "1.0.0" },
        paths: {
          "/names": {
            get: {
              operationId: "readNames",
              tags: ["names"],
              responses: {
                "200": {
                  description: "ok",
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        properties: {
                          reserved: { $ref: "#/components/schemas/class" },
                          blank: { $ref: "#/components/schemas/_" },
                          digits: { $ref: "#/components/schemas/123" },
                          leading: { $ref: "#/components/schemas/1Pet" },
                          csharp: {
                            $ref: "#/components/schemas/My.Namespace.PetDto, Version=1.0.0.0, Culture=neutral, PublicKeyToken=abc",
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            class: { type: "object", properties: { id: { type: "string" } } },
            _: { type: "string" },
            "123": { type: "number" },
            "1Pet": { type: "object", properties: { name: { type: "string" } } },
            "My.Namespace.PetDto, Version=1.0.0.0, Culture=neutral, PublicKeyToken=abc": {
              type: "object",
              properties: { id: { type: "string" } },
            },
          },
        },
      }),
    );

    await generateService({
      schemaPath,
      serversPath,
      formatter: "none",
      requestLibPath: "naming-request",
    });

    const typings = await readFile(join(serversPath, "api", "typings.d.ts"), "utf8");
    expect(typings).toMatch(/type __openAPI__class\b/);
    expect(typings).toMatch(/type Pinyin__\b/);
    expect(typings).toMatch(/type Pinyin_123\b/);
    expect(typings).toMatch(/type onePet\b/);
    expect(typings).toMatch(/type PetDtoAbc\b/);
  });
});
