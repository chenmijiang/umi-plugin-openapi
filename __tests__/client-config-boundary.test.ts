import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { OpenAPIObject } from "openapi3-ts/oas30";
import type { TestContext } from "vitest";
import { describe, expect, test } from "vitest";

import type * as Core from "../src/core";
import { getRequestImportStatement, resolveClientGenerationConfig } from "../src/core/clientConfig";
import type { GenerateServiceProps } from "../src/core/types";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const { generateService } = require("umi-plugin-openapi/core") as typeof Core;

const baselineSha256 = {
  default: "ebfc07213c350aa1ebfc4ed0a0fb17e2769832d262f6a741dbcae3df404ba3f2",
  split: "4233545c9ac7f7eeddc98b6c3137ca53f0293b2f43edac2cca34b75b8fa2cb37",
  import: "c29c89827b46f913f31a37622093bcde1c4b9ba06a49ee0e31477fdd32165b74",
  "ns-undef": "9293c4c5545337286ec4c23e912dec52709d8739839869d3f7f08c37bb250d58",
  "custom-tpl": "1a68005be0b955405fac4402978fd671c59fab8d57a45c31f0de2919f770ac82",
} as const;

const petDocument: OpenAPIObject = {
  openapi: "3.0.3",
  info: { title: "Client config boundary", version: "1.0.0" },
  paths: {
    "/pets": {
      get: {
        operationId: "list",
        tags: ["Pets"],
        responses: { "200": { description: "ok" } },
      },
    },
  },
};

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

async function parityFixture(onTestFinished: TestContext["onTestFinished"]) {
  const directory = await mkdtemp(join(tmpdir(), "openapi-client-config-"));
  const schemaPath = join(directory, "schema.json");
  const templatesFolder = join(directory, "templates");
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await writeFile(schemaPath, JSON.stringify(petDocument));
  await mkdir(templatesFolder);
  await writeFile(join(templatesFolder, "interface.njk"), "{{ list | dump }}");
  await writeFile(join(templatesFolder, "serviceController.njk"), "{{ requestImportStatement }}\n");
  await writeFile(join(templatesFolder, "serviceIndex.njk"), "");
  return { schemaPath, templatesFolder };
}

async function gatedSchemaUrl(onTestFinished: TestContext["onTestFinished"]) {
  const gate = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    if (request.url !== "/schema.json") {
      response.statusCode = 404;
      response.end();
      return;
    }
    void gate.promise.then(() => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(petDocument));
    });
  });
  onTestFinished(async () => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
    await promise;
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Schema gate server did not bind a TCP port");
  }
  return {
    schemaPath: `http://127.0.0.1:${address.port}/schema.json`,
    release: () => gate.resolve(),
  };
}

describe("client generation config", () => {
  test.each([
    [
      "import statement",
      "import { request } from '@umijs/max'",
      "import { request } from '@umijs/max'",
    ],
    ["module path", "test-request", "import request from 'test-request'"],
    ["umi default", undefined, 'import { request } from "umi"'],
    ["empty string", "", 'import { request } from "umi"'],
  ] as const)("request import: %s", (_label, requestLibPath, expected) => {
    expect(getRequestImportStatement(requestLibPath)).toBe(expected);
  });

  test("rest requestImportStatement overrides requestLibPath derivation", () => {
    expect(
      resolveClientGenerationConfig({
        nullable: false,
        requestOptionsType: "Record<string, unknown>",
        requestLibPath: "shadowed",
        rest: { requestImportStatement: "import { r } from 'custom'" },
      }).requestImportStatement,
    ).toBe("import { r } from 'custom'");
  });

  test("omits load and publish fields from the client projection", () => {
    const config = resolveClientGenerationConfig({
      nullable: true,
      requestOptionsType: "Req",
      requestLibPath: "test-request",
      rest: {
        serversPath: "/ignored",
        projectName: "ignored",
        formatter: "none",
        mockConfig: { msw: true },
        mockFolder: "/mock",
        schemaPath: "/schema",
        authorization: "Bearer x",
      } as import("../src/core/clientConfig").ClientGenerationRest,
    });
    expect(config).not.toHaveProperty("serversPath");
    expect(config).not.toHaveProperty("projectName");
    expect(config).not.toHaveProperty("formatter");
    expect(config).not.toHaveProperty("mockConfig");
    expect(config).not.toHaveProperty("mockFolder");
    expect(config).not.toHaveProperty("schemaPath");
    expect(config).not.toHaveProperty("authorization");
    expect(config.nullable).toBe(true);
    expect(config.requestOptionsType).toBe("Req");
  });
});

describe("published core client config boundary", () => {
  async function expectBaselineParity(
    onTestFinished: TestContext["onTestFinished"],
    options: Omit<
      Parameters<typeof generateService>[0],
      "schemaPath" | "serversPath" | "formatter"
    >,
    expectedSha256: string,
  ) {
    const fixture = await parityFixture(onTestFinished);
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-cc-parity-"));
    const serversPath = join(workRoot, "out");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await generateService({
      schemaPath: fixture.schemaPath,
      serversPath,
      formatter: "none",
      ...options,
    });
    const { sha256 } = await digestServiceTree(join(serversPath, "api"));
    expect(sha256).toBe(expectedSha256);
  }

  test("formatter:none output matches dev c40f529 bytes (default)", async ({ onTestFinished }) => {
    await expectBaselineParity(
      onTestFinished,
      { requestLibPath: "test-request" },
      baselineSha256.default,
    );
  });

  test("formatter:none output matches dev c40f529 bytes (splitDeclare)", async ({
    onTestFinished,
  }) => {
    await expectBaselineParity(
      onTestFinished,
      { requestLibPath: "test-request", splitDeclare: true },
      baselineSha256.split,
    );
  });

  test("formatter:none output matches dev c40f529 bytes (requestImportStatement override)", async ({
    onTestFinished,
  }) => {
    await expectBaselineParity(
      onTestFinished,
      { requestImportStatement: "import { r } from 'x'", requestLibPath: "ignored" },
      baselineSha256.import,
    );
  });

  test("formatter:none output matches dev c40f529 bytes (namespace explicit undefined)", async ({
    onTestFinished,
  }) => {
    await expectBaselineParity(
      onTestFinished,
      { namespace: undefined, requestLibPath: "test-request" },
      baselineSha256["ns-undef"],
    );
  });

  test("formatter:none output matches dev c40f529 bytes (custom templates)", async ({
    onTestFinished,
  }) => {
    const fixture = await parityFixture(onTestFinished);
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-cc-custom-tpl-"));
    const serversPath = join(workRoot, "out");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await generateService({
      schemaPath: fixture.schemaPath,
      serversPath,
      formatter: "none",
      requestLibPath: "test-request",
      templatesFolder: fixture.templatesFolder,
    });
    const { sha256 } = await digestServiceTree(join(serversPath, "api"));
    expect(sha256).toBe(baselineSha256["custom-tpl"]);
  });

  test("explicit templatesFolder undefined rejects instead of reading cwd templates", async ({
    onTestFinished,
  }) => {
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-templates-undef-"));
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    await writeFile(schemaPath, JSON.stringify(petDocument));
    for (const name of ["interface", "serviceController", "serviceIndex"]) {
      await writeFile(join(workRoot, `${name}.njk`), `/* cwd-decoy:${name} */\n`);
    }
    const corePath = require.resolve("umi-plugin-openapi/core");
    const error = await execFileAsync(
      process.execPath,
      [
        "-e",
        `const config = {
          schemaPath: ${JSON.stringify(schemaPath)},
          serversPath: ${JSON.stringify(serversPath)},
          requestLibPath: "subprocess-request",
          formatter: "none",
          templatesFolder: undefined,
        };
        require(${JSON.stringify(corePath)}).generateService(config).catch((cause) => {
          console.error(JSON.stringify({ code: cause.code, message: cause.message }));
          process.exit(2);
        });`,
      ],
      { cwd: workRoot, timeout: 30_000 },
    ).catch((cause: { stderr?: string }) => cause);

    const stderrLines = String(error.stderr).trim().split("\n");
    const payload = JSON.parse(stderrLines[stderrLines.length - 1]!);
    expect(payload.code).toBe("ERR_INVALID_ARG_TYPE");
    await expect(readFile(join(serversPath, "api", "pets.ts"), "utf8")).rejects.toThrow();
  });

  test("omitted templatesFolder keeps bundled defaults while empty string resolves under cwd", async ({
    onTestFinished,
  }) => {
    const fixture = await parityFixture(onTestFinished);
    const bundledRoot = await mkdtemp(join(tmpdir(), "openapi-templates-bundled-"));
    const bundledServers = join(bundledRoot, "services");
    onTestFinished(() => rm(bundledRoot, { recursive: true, force: true }));
    await generateService({
      schemaPath: fixture.schemaPath,
      serversPath: bundledServers,
      formatter: "none",
      requestLibPath: "bundled-request",
    });
    const bundledController = await readFile(join(bundledServers, "api", "pets.ts"), "utf8");
    expect(bundledController).toMatch(/^import request from 'bundled-request'/);
    expect(bundledController).toContain("/pets");

    const emptyRoot = await mkdtemp(join(tmpdir(), "openapi-templates-empty-"));
    onTestFinished(() => rm(emptyRoot, { recursive: true, force: true }));
    const emptySchema = join(emptyRoot, "schema.json");
    const emptyServers = join(emptyRoot, "services");
    await writeFile(emptySchema, JSON.stringify(petDocument));
    await writeFile(
      join(emptyRoot, "serviceController.njk"),
      "/* empty-template-service-controller */\n{{ requestImportStatement }}\n",
    );
    await writeFile(join(emptyRoot, "interface.njk"), "/* empty-template-interface */\n");
    await writeFile(join(emptyRoot, "serviceIndex.njk"), "");

    const corePath = require.resolve("umi-plugin-openapi/core");
    await execFileAsync(
      process.execPath,
      [
        "-e",
        `const config = {
          schemaPath: ${JSON.stringify(emptySchema)},
          serversPath: ${JSON.stringify(emptyServers)},
          requestLibPath: "empty-folder-request",
          formatter: "none",
          templatesFolder: "",
        };
        require(${JSON.stringify(corePath)}).generateService(config);`,
      ],
      { cwd: emptyRoot, timeout: 30_000 },
    );
    const emptyController = await readFile(join(emptyServers, "api", "pets.ts"), "utf8");
    expect(emptyController.startsWith("/* empty-template-service-controller */")).toBe(true);
  });

  test("uses render inputs captured before schema loading finishes", async ({ onTestFinished }) => {
    const gate = await gatedSchemaUrl(onTestFinished);
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-capture-timing-"));
    const serversPath = join(workRoot, "services");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));

    let requestLibPath = "capture-before-await";
    let namespace: string | undefined = "Captured";
    type SharedHook = NonNullable<GenerateServiceProps["hook"]> & {
      marker: string;
      hits: Array<{ marker: string; sameReference: boolean }>;
    };
    const hook: SharedHook = {
      marker: "shared-hook",
      hits: [],
      afterOpenApiDataInited(this: SharedHook, doc: OpenAPIObject) {
        this.hits.push({ marker: this.marker, sameReference: this === hook });
        return doc;
      },
    };

    const pending = generateService({
      get requestLibPath() {
        return requestLibPath;
      },
      get namespace() {
        return namespace;
      },
      schemaPath: gate.schemaPath,
      serversPath,
      formatter: "none",
      hook,
    });

    requestLibPath = "mutated-after-start";
    namespace = "Mutated";
    gate.release();
    await pending;

    expect(hook.hits).toEqual([{ marker: "shared-hook", sameReference: true }]);
    const controller = await readFile(join(serversPath, "api", "pets.ts"), "utf8");
    expect(controller.startsWith("import request from 'capture-before-await'")).toBe(true);
    const typings = await readFile(join(serversPath, "api", "typings.d.ts"), "utf8");
    expect(typings).toContain("declare namespace Captured");
    expect(typings).not.toContain("declare namespace Mutated");
  });

  test("invokes prototype and non-enumerable hook methods with the correct this", async ({
    onTestFinished,
  }) => {
    type HookRecord = {
      marker: string;
      calls: string[];
    };

    function HookHost(this: HookRecord) {
      this.marker = "prototype-host";
      this.calls = [];
    }

    HookHost.prototype.afterOpenApiDataInited = function (
      this: HookRecord,
      document: OpenAPIObject,
    ) {
      this.calls.push("after");
      return document;
    };
    Object.defineProperty(HookHost.prototype, "customFunctionName", {
      enumerable: false,
      value: function (this: HookRecord) {
        this.calls.push("customFunctionName");
        return "prototypeFunction";
      },
    });

    const workRoot = await mkdtemp(join(tmpdir(), "openapi-hook-proto-"));
    const schemaPath = join(workRoot, "schema.json");
    const serversPath = join(workRoot, "services");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await writeFile(schemaPath, JSON.stringify(petDocument));

    const hooks = new (HookHost as unknown as { new (): HookRecord })();

    await generateService({
      schemaPath,
      serversPath,
      requestLibPath: "test-request",
      formatter: "none",
      hook: hooks as NonNullable<GenerateServiceProps["hook"]>,
    });

    expect(hooks.calls[0]).toBe("after");
    expect(hooks.calls.filter((call) => call === "customFunctionName").length).toBeGreaterThan(0);
    const controller = await readFile(join(serversPath, "api", "pets.ts"), "utf8");
    expect(controller).toMatch(/export async function prototypeFunction\(/);
    expect(controller).toMatch(/^import request from 'test-request'/);
  });

  test("generated controller uses default umi request import when requestLibPath is empty", async ({
    onTestFinished,
  }) => {
    const fixture = await parityFixture(onTestFinished);
    const workRoot = await mkdtemp(join(tmpdir(), "openapi-empty-import-"));
    const serversPath = join(workRoot, "out");
    onTestFinished(() => rm(workRoot, { recursive: true, force: true }));
    await generateService({
      schemaPath: fixture.schemaPath,
      serversPath,
      requestLibPath: "",
      formatter: "none",
    });
    const controller = await readFile(join(serversPath, "api", "pets.ts"), "utf8");
    expect(controller.startsWith('import { request } from "umi"')).toBe(true);
  });

  test("namespace undefined emits declarations without the default API prefix", async ({
    onTestFinished,
  }) => {
    const fixture = await parityFixture(onTestFinished);
    const clearedRoot = await mkdtemp(join(tmpdir(), "openapi-ns-undef-"));
    const clearedServers = join(clearedRoot, "out");
    onTestFinished(() => rm(clearedRoot, { recursive: true, force: true }));
    await generateService({
      schemaPath: fixture.schemaPath,
      serversPath: clearedServers,
      namespace: undefined,
      requestLibPath: "test-request",
      formatter: "none",
    });
    const typings = await readFile(join(clearedServers, "api", "typings.d.ts"), "utf8");
    expect(typings).not.toContain("declare namespace API");

    const defaultRoot = await mkdtemp(join(tmpdir(), "openapi-ns-default-"));
    const defaultServers = join(defaultRoot, "out");
    onTestFinished(() => rm(defaultRoot, { recursive: true, force: true }));
    await generateService({
      schemaPath: fixture.schemaPath,
      serversPath: defaultServers,
      requestLibPath: "test-request",
      formatter: "none",
    });
    const defaultTypings = await readFile(join(defaultServers, "api", "typings.d.ts"), "utf8");
    expect(defaultTypings).toContain("declare namespace API");
  });
});
