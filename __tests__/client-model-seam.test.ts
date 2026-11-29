import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import type * as Core from "../src/core";
import type { GenerateServiceProps } from "../src/core/types";

const require = createRequire(import.meta.url);
const { generateService } = require("umi-plugin-openapi/core") as typeof Core;

async function digestServiceTree(
  serviceRoot: string,
): Promise<{ files: string[]; sha256: string }> {
  const files: string[] = [];
  async function walk(directory: string, relative = ""): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(absolute, path);
      else files.push(path);
    }
  }
  await walk(serviceRoot);
  files.sort();
  const digest = createHash("sha256");
  for (const file of files) {
    digest.update(`${file}\0`);
    digest.update(await readFile(join(serviceRoot, file)));
  }
  return { files, sha256: digest.digest("hex") };
}

/** Baseline 5e8d346 formatter:none tree for schema-only splitDeclare (declareType interface + nullable). */
const schemaOnlySplitBaselineSha =
  "e723faebb46a9b539620cfd387f4ba0dddcdd97a55d33e368aeaf1a8178d0408";

describe("client model and emitter seam", () => {
  test("schema-only splitDeclare keeps common.d.ts on the legacy type context", async ({
    onTestFinished,
  }) => {
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-schema-only-split-"));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await writeFile(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Schema only", version: "1.0.0" },
        paths: {},
        components: {
          schemas: {
            Item: {
              type: "object",
              properties: { note: { type: "string" } },
            },
          },
        },
      }),
    );

    await generateService({
      schemaPath,
      serversPath,
      formatter: "none",
      splitDeclare: true,
      declareType: "interface",
      nullable: true,
      requestLibPath: "model-request",
    });

    const common = await readFile(join(serversPath, "api", "types", "common.d.ts"), "utf8");
    expect(common).toMatch(/type\s+Item\s*=/);
    expect(common).not.toMatch(/interface\s+Item\b/);
    expect(common).not.toMatch(/\|\s*null/);

    const { sha256, files } = await digestServiceTree(join(serversPath, "api"));
    expect(files).toEqual(["index.ts", "types/common.d.ts"]);
    expect(sha256).toBe(schemaOnlySplitBaselineSha);
  });

  test("one operation mapped to two tags preserves hook call order and traces", async ({
    onTestFinished,
  }) => {
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-dual-tag-hooks-"));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    const templatesFolder = join(workRoot, "templates");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await mkdir(templatesFolder);
    await writeFile(
      join(templatesFolder, "interface.njk"),
      "{% for i in list %}type {{ i.typeName }} = {{ i.type }};{% endfor %}",
    );
    await writeFile(
      join(templatesFolder, "serviceController.njk"),
      "{{ requestImportStatement }}\n{% for api in list %}export async function {{ api.functionName }}() {}{% endfor %}\n",
    );
    await writeFile(
      join(templatesFolder, "serviceIndex.njk"),
      "{% for i in list %}{{ i.fileName }},{% endfor %}",
    );
    await writeFile(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Dual tag", version: "1.0.0" },
        paths: {
          "/shared/items": {
            get: {
              operationId: "listShared",
              tags: ["ignored"],
              responses: { "200": { description: "ok" } },
            },
          },
        },
      }),
    );

    const trace: string[] = [];
    const hook: NonNullable<GenerateServiceProps["hook"]> = {
      customFileNames() {
        trace.push("customFileNames");
        return ["Alpha", "Beta"];
      },
      afterOpenApiDataInited(doc) {
        trace.push("afterOpenApiDataInited");
        return doc;
      },
      customClassName(tag) {
        trace.push(`customClassName:${tag}`);
        return tag;
      },
      customFunctionName() {
        trace.push("customFunctionName");
        return "dualFn";
      },
      customTypeName() {
        trace.push("customTypeName");
        return "dualParams";
      },
      customType(_schema, _ns, origin) {
        trace.push("customType");
        return origin(_schema);
      },
      customOptionsDefaultValue() {
        trace.push("customOptionsDefaultValue");
        return { marker: "dual" };
      },
    };

    await generateService({
      schemaPath,
      serversPath,
      formatter: "none",
      splitDeclare: true,
      templatesFolder,
      requestLibPath: "dual-request",
      hook,
    });

    expect(trace).toEqual([
      "afterOpenApiDataInited",
      "customFileNames",
      "customTypeName",
      "customFunctionName",
      "customOptionsDefaultValue",
      "customClassName:alpha",
      "customFunctionName",
      "customOptionsDefaultValue",
      "customClassName:beta",
    ]);

    const alpha = await readFile(join(serversPath, "api", "alpha.ts"), "utf8");
    const beta = await readFile(join(serversPath, "api", "beta.ts"), "utf8");
    expect(alpha).toMatch(/export async function dualFn\(\)/);
    expect(beta).toMatch(/export async function dualFn\(\)/);
    expect(await readFile(join(serversPath, "api", "index.ts"), "utf8")).toContain("alpha,beta");
  });
});
