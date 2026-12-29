import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import type * as Core from "../src/core";

const require = createRequire(import.meta.url);
const { generate, publish } = require("umi-plugin-openapi/core") as typeof Core;

describe("generate and publish", () => {
  test("generate returns file contents without writing the service directory", async ({
    onTestFinished,
  }) => {
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-generate-"));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await writeFile(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Generate", version: "1.0.0" },
        paths: {
          "/pets": {
            get: {
              operationId: "listPets",
              tags: ["pets"],
              responses: { "200": { description: "ok" } },
            },
          },
        },
      }),
    );

    const project = await generate({
      schemaPath,
      serversPath,
      formatter: "none",
      requestLibPath: "generate-request",
    });
    expect(project.serviceFiles.map((file) => file.relativePath).sort()).toEqual(
      expect.arrayContaining(["index.ts", "pets.ts", "typings.d.ts"]),
    );
    await expect(readdir(join(serversPath, "api"))).rejects.toMatchObject({ code: "ENOENT" });

    await publish({ ...project, formatter: "none" });
    expect(await readdir(join(serversPath, "api"))).toEqual(
      expect.arrayContaining(["index.ts", "pets.ts", "typings.d.ts"]),
    );
  });
});
