import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { OpenAPIObject } from "openapi3-ts/oas30";
import { describe, expect, test } from "vitest";

import OpenAPIParserMock from "../src/core/openAPIParserMock/index";

const protoExample = JSON.parse('{"__proto__":{"marker":"preserved"}}');

function cloneDocument<T>(value: T): T {
  return structuredClone(value);
}

function buildProjectionDocument(): OpenAPIObject {
  return {
    openapi: "3.0.3",
    info: { title: "Projection", version: "1.0.0" },
    components: {
      responses: {
        Shared: {
          description: "shared",
          content: {
            "application/json": {
              example: { fromRef: true, note: undefined as unknown as string },
            },
          },
        },
      },
    },
    paths: {
      "/items/{id}": {
        get: {
          operationId: "listItems",
          tags: ["items"],
          responses: {
            "200": { $ref: "#/components/responses/Shared" },
          },
        },
      },
      "/falsy": {
        get: {
          operationId: "readFalsy",
          responses: {
            "200": {
              description: "ok",
              content: {
                "application/json": {
                  example: { disabled: false, zero: 0, empty: "", nullable: null },
                },
              },
            },
          },
        },
      },
      "/proto": {
        get: {
          operationId: "readProto",
          responses: {
            "200": {
              description: "ok",
              content: {
                "application/json": { example: protoExample },
              },
            },
          },
        },
      },
      "/legacy-response-example": {
        get: {
          operationId: "legacyResponseExample",
          responses: {
            "200": {
              description: "no media",
              example: "response-level-sample",
            },
          },
        },
      },
    },
  };
}

describe("mock scene projection behavior", () => {
  test("buildMockScenes samples operations without mutating the input document", () => {
    const document = buildProjectionDocument();
    const before = cloneDocument(document);
    const projector = new OpenAPIParserMock(document);
    const scenes = projector.buildMockScenes();
    const after = cloneDocument(document);

    expect(after).toEqual(before);
    expect(scenes).toEqual([
      {
        path: "/items/{id}",
        method: "get",
        groupKey: "listItems",
        responseCode: "200",
        status: "200",
        sample: { fromRef: true, note: undefined },
      },
      {
        path: "/falsy",
        method: "get",
        groupKey: "readFalsy",
        responseCode: "200",
        status: "200",
        sample: { disabled: false, zero: 0, empty: "", nullable: null },
      },
      {
        path: "/proto",
        method: "get",
        groupKey: "readProto",
        responseCode: "200",
        status: "200",
        sample: protoExample,
      },
      {
        path: "/legacy-response-example",
        method: "get",
        groupKey: "legacyResponseExample",
        responseCode: "200",
        status: "200",
        sample: "response-level-sample",
      },
    ]);
    const protoScene = scenes.find((scene) => scene.groupKey === "readProto")!;
    expect(Object.hasOwn(protoScene.sample as object, "__proto__")).toBe(true);
  });

  test("generateService materializes with MockJS only after sampling completes", async ({
    onTestFinished,
  }) => {
    const workerSource = `
      import { createRequire } from "node:module";
      import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
      import { mkdtempSync } from "node:fs";
      import { tmpdir } from "node:os";
      import { join } from "node:path";

      async function main() {
        const mode = process.argv[2];
        const repoRoot = process.argv[3];
        const require = createRequire(join(repoRoot, "package.json"));
        const Mock = require("mockjs");
        const calls = { probe: 0 };
        Mock.Random.extend({
          projectionProbe() {
            calls.probe += 1;
            return "probe-hit";
          },
        });

        const { generateService } = require(join(repoRoot, "dist/core.cjs"));

        const workRoot = mkdtempSync(join(tmpdir(), "mock-order-"));
        try {
        const schemaPath = join(workRoot, "schema.json");
        const serversPath = join(workRoot, "services");
        const mockFolder = join(workRoot, "mocks");
        const serviceDir = join(serversPath, "api");
        mkdirSync(serviceDir, { recursive: true });
        mkdirSync(mockFolder, { recursive: true });
        writeFileSync(join(serviceDir, "preserved.ts"), "export const kept = true;\\n");
        writeFileSync(join(mockFolder, "preserved.ts"), "export default { kept: true };\\n");

        const sharedDoc = {
          openapi: "3.0.3",
          info: { title: "order", version: "1" },
          paths: {
            "/probe": {
              get: {
                operationId: "probeFirst",
                responses: {
                  "200": {
                    description: "probe",
                    content: { "application/json": { example: "@projectionProbe" } },
                  },
                },
              },
            },
          },
        };

        if (mode === "fail") {
          writeFileSync(
            schemaPath,
            JSON.stringify({
              ...sharedDoc,
              paths: {
                "/probe": sharedDoc.paths["/probe"],
                "/unsupported": {
                  get: {
                    operationId: "unsupportedSecond",
                    responses: {
                      "200": {
                        description: "bad",
                        content: { "application/json": { schema: { not: { type: "string" } } } },
                      },
                    },
                  },
                },
              },
            }),
          );
          try {
            await generateService({
              schemaPath,
              serversPath,
              mockFolder,
              formatter: "none",
              requestLibPath: "order-request",
            });
            console.log(JSON.stringify({ ok: true, calls }));
            process.exitCode = 2;
            return;
          } catch (error) {
            const serviceFiles = readdirSync(serviceDir).sort();
            const mockFiles = readdirSync(mockFolder).sort();
            console.log(
              JSON.stringify({
                ok: false,
                calls,
                serviceFiles,
                mockFiles,
                service: readFileSync(join(serviceDir, "preserved.ts"), "utf8"),
                mock: readFileSync(join(mockFolder, "preserved.ts"), "utf8"),
                message: error instanceof Error ? error.message : String(error),
              }),
            );
            return;
          }
        }

        writeFileSync(schemaPath, JSON.stringify(sharedDoc));
        await generateService({
          schemaPath,
          serversPath,
          mockFolder,
          formatter: "none",
          requestLibPath: "order-request",
        });
        console.log(JSON.stringify({ ok: true, calls }));
        } finally {
          rmSync(workRoot, { recursive: true, force: true });
        }
      }

      await main();
    `;

    const repoRoot = join(import.meta.dirname, "..");
    const workerPath = await mkdtemp(join(tmpdir(), "mock-order-worker-"));
    onTestFinished(() => rm(workerPath, { recursive: true, force: true }));
    const workerFile = join(workerPath, "worker.mjs");
    await writeFile(workerFile, workerSource);

    const failRun = spawnSync(process.execPath, [workerFile, "fail", repoRoot], {
      encoding: "utf8",
      cwd: repoRoot,
    });
    const failPayload = JSON.parse(failRun.stdout.trim().split("\n").at(-1) || "{}");
    expect(failRun.status).toBe(0);
    expect(failPayload.ok).toBe(false);
    expect(failPayload.calls.probe).toBe(0);
    expect(failPayload.message).toMatch(/not schema/i);
    expect(failPayload.serviceFiles).toEqual(["preserved.ts"]);
    expect(failPayload.mockFiles).toEqual(["preserved.ts"]);
    expect(failPayload.service).toBe("export const kept = true;\n");
    expect(failPayload.mock).toBe("export default { kept: true };\n");

    const successRun = spawnSync(process.execPath, [workerFile, "success", repoRoot], {
      encoding: "utf8",
      cwd: repoRoot,
    });
    const successPayload = JSON.parse(successRun.stdout.trim().split("\n").at(-1) || "{}");
    expect(successRun.status).toBe(0);
    expect(successPayload.ok).toBe(true);
    expect(successPayload.calls.probe).toBeGreaterThan(0);
  });
});
