import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import type { TestContext } from "vitest";
import { describe, expect, test } from "vitest";

import type * as Core from "../src/core";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const fileCount = 6;

function concurrencyDocument() {
  const paths: Record<string, unknown> = {};
  for (let index = 0; index < fileCount; index++) {
    paths[`/items/${index}`] = {
      get: {
        tags: [`group${index}`],
        operationId: `readItem${index}`,
        responses: { "200": { description: "Item" } },
      },
    };
  }
  return {
    openapi: "3.0.3",
    info: { title: "Formatter concurrency API", version: "1.0.0" },
    paths,
  };
}

async function concurrencyFixture(onTestFinished: TestContext["onTestFinished"]) {
  const directory = await mkdtemp(join(tmpdir(), "openapi-formatter-concurrency-"));
  const cwd = join(directory, "consumer");
  const templatesFolder = join(cwd, "templates");
  const bin = join(cwd, "node_modules", ".bin");
  const config = {
    schemaPath: join(cwd, "schema.json"),
    serversPath: join(cwd, "generated", "services"),
    mockFolder: join(cwd, "generated", "mocks"),
    templatesFolder,
    projectName: "api",
    requestLibPath: "test-request",
  };
  onTestFinished(() => rm(directory, { recursive: true, force: true }));

  await mkdir(templatesFolder, { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(config.schemaPath, JSON.stringify(concurrencyDocument()));
  await writeFile(join(cwd, "package.json"), JSON.stringify({ private: true }));
  for (const name of ["interface", "serviceController", "serviceIndex"]) {
    await writeFile(
      join(templatesFolder, `${name}.njk`),
      `export const marker = "{{ namespace }}:原始中文";\n`,
    );
  }

  const serviceFiles = [
    "index.ts",
    ...Array.from({ length: fileCount }, (_, index) => `group${index}.ts`),
    "typings.d.ts",
  ].map((name) => join(config.serversPath, "api", name));

  return {
    cwd,
    bin,
    config,
    serviceFiles,
    async installFakeOxfmt(source: string) {
      const executable = join(bin, "oxfmt");
      await writeFile(executable, `#!${process.execPath}\n${source}`);
      await chmod(executable, 0o755);
    },
    async generate(
      formatter: NonNullable<Parameters<typeof Core.generateService>[0]["formatter"]>,
      pathEnv = dirname(process.execPath),
    ) {
      return execFileAsync(
        process.execPath,
        [
          "-e",
          `require(${JSON.stringify(require.resolve("umi-plugin-openapi/core"))})
            .generateService(JSON.parse(process.argv[1]))
            .catch(error => { console.error(error); process.exitCode = 1; });`,
          JSON.stringify({ ...config, formatter }),
        ],
        {
          cwd,
          // Host PATH excluded; core prepends consumer node_modules/.bin for oxfmt discovery.
          env: { ...process.env, PATH: pathEnv },
          timeout: 60_000,
        },
      );
    },
    async readTree(root: string) {
      const names = await readdir(root);
      return Object.fromEntries(
        await Promise.all(
          names.map(
            async (name) => [join(root, name), await readFile(join(root, name), "utf8")] as const,
          ),
        ),
      );
    },
  };
}

describe("published core async oxfmt concurrency", () => {
  test("formats more than four files with chunked UTF-8 stdout and publishes every path", async ({
    onTestFinished,
  }) => {
    const fixture = await concurrencyFixture(onTestFinished);
    await fixture.installFakeOxfmt(`
const path = require("node:path");
const filePath = process.argv[process.argv.indexOf("--stdin-filepath") + 1];
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const output = Buffer.from("// 格式化✅ " + path.basename(filePath) + "\\n" + input);
  const marker = Buffer.from("✅");
  const split = output.indexOf(marker) + 1;
  process.stdout.write(output.subarray(0, split), () => {
    setImmediate(() => process.stdout.end(output.subarray(split)));
  });
});
`);

    const result = await fixture.generate("oxfmt");
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/Formatter:\s*oxfmt/);
    expect(result.stdout).toMatch(/Service files generated/);
    expect(result.stdout).toMatch(/Mock files generated/);

    for (const file of fixture.serviceFiles) {
      const content = await readFile(file, "utf8");
      expect(content.startsWith(`// 格式化✅ ${basename(file)}\n`)).toBe(true);
      expect(content).toContain("原始中文");
    }

    const mocks = await fixture.readTree(fixture.config.mockFolder);
    expect(Object.keys(mocks)).toHaveLength(fileCount);
    for (const [file, content] of Object.entries(mocks)) {
      expect(content.startsWith(`// 格式化✅ ${basename(file)}\n`)).toBe(true);
    }
  });

  test("partial failure and EPIPE across batches preserve unformatted bytes and still publish all files", async ({
    onTestFinished,
  }) => {
    const fixture = await concurrencyFixture(onTestFinished);
    // Exceed pipe capacity so an early stdin close leaves a pending write (EPIPE).
    await writeFile(
      join(fixture.config.templatesFolder, "serviceController.njk"),
      `{% if className == "group0" %}// ${"x".repeat(2 * 1024 * 1024)}\n{% endif %}` +
        'export const marker = "{{ namespace }}:原始中文";\n',
    );
    const baselineResult = await fixture.generate("none");
    expect(baselineResult.stderr).toBe("");

    const baselineServices = Object.fromEntries(
      await Promise.all(
        fixture.serviceFiles.map(async (file) => [file, await readFile(file, "utf8")] as const),
      ),
    );
    const baselineMocks = await fixture.readTree(fixture.config.mockFolder);

    // group0 → EPIPE; group5 → exit 2 after read; others succeed. 6 controllers ⇒ 2 batches at concurrency 4.
    await fixture.installFakeOxfmt(`
const path = require("node:path");
const filePath = process.argv[process.argv.indexOf("--stdin-filepath") + 1];
const base = path.basename(filePath);
if (base === "group0.ts") {
  process.stdin.destroy();
  setTimeout(() => process.exit(0), 100);
} else if (base === "group5.ts") {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => {
    process.stderr.write("formatter failed for " + base);
    process.exit(2);
  });
} else {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => {
    process.stdout.write("// 格式化✅ " + base + "\\n" + input);
  });
}
`);

    const result = await fixture.generate("oxfmt");
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).toMatch(/formatting errors|Formatter oxfmt failed/i);
    expect(output).toContain("group0.ts");
    expect(output).toContain("group5.ts");

    for (const file of fixture.serviceFiles) {
      const content = await readFile(file, "utf8");
      const base = basename(file);
      if (base === "group0.ts" || base === "group5.ts") {
        expect(content).toBe(baselineServices[file]);
        expect(content).toContain("原始中文");
      } else {
        expect(content).toBe(`// 格式化✅ ${base}\n${baselineServices[file]}`);
      }
    }

    for (const [file, baselineContent] of Object.entries(baselineMocks)) {
      const content = await readFile(file, "utf8");
      expect(content).toBe(`// 格式化✅ ${basename(file)}\n${baselineContent}`);
    }

    expect(await readdir(join(fixture.config.serversPath, "api"))).toEqual(
      expect.arrayContaining([
        "index.ts",
        "typings.d.ts",
        ...Array.from({ length: fileCount }, (_, index) => `group${index}.ts`),
      ]),
    );
    expect(await readdir(fixture.config.mockFolder)).toHaveLength(
      Object.keys(baselineMocks).length,
    );
  });
});
