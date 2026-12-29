// Usage: node scripts/benchmark-generation.cjs [core.cjs] [tags=200] [runs=7] [split=true] [formatter=none] [consumer=project] [dataset=tags]
// consumer=isolated exercises default auto -> Prettier without a consumer oxfmt installation.
// dataset=rich uses nested schemas; dataset=mock also writes mock files.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const corePath = path.resolve(process.argv[2] || "dist/core.cjs");
const tags = Number(process.argv[3] || 200);
const runs = Number(process.argv[4] || 7);
const splitDeclare = process.argv[5] !== "false";
const formatter = process.argv[6] || "none";
const consumer = process.argv[7] || "project";
const dataset = process.argv[8] || "tags";
assert(["none", "auto"].includes(formatter), "formatter must be none or auto");
assert(["project", "isolated"].includes(consumer), "consumer must be project or isolated");
assert(["tags", "rich", "mock"].includes(dataset), "dataset must be tags, rich, or mock");
assert(Number.isInteger(tags) && tags > 0, "tags must be a positive integer");
assert(Number.isInteger(runs) && runs > 0, "runs must be a positive integer");
const { generateService } = require(corePath);

function digest(directory) {
  const hash = createHash("sha256");
  let files = 0;
  function visit(folder) {
    for (const name of fs.readdirSync(folder).sort()) {
      const filename = path.join(folder, name);
      if (fs.statSync(filename).isDirectory()) visit(filename);
      else {
        files++;
        hash.update(path.relative(directory, filename));
        hash.update("\0");
        hash.update(fs.readFileSync(filename));
        hash.update("\0");
      }
    }
  }
  visit(directory);
  return { files, sha256: hash.digest("hex") };
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "openapi-benchmark-"));
  const log = console.log;
  const warn = console.warn;
  const cwd = process.cwd();
  const formatters = new Set();
  const warnings = [];
  try {
    if (consumer === "isolated") {
      fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ private: true }));
      process.chdir(directory);
    }
    const paths = {};
    const schemas = { Item: { type: "object", properties: { id: { type: "string" } } } };
    if (dataset === "tags") {
      for (let index = 0; index < tags; index++) {
        paths[`/items/${index}`] = {
          get: {
            tags: [`group${index}`],
            operationId: `readItem${index}`,
            parameters: [{ name: "search", in: "query", schema: { type: "string" } }],
            responses: {
              200: {
                description: "Item",
                content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } },
              },
            },
          },
        };
      }
    } else {
      for (let index = 0; index < 80; index++) {
        schemas[`Model${index}`] = {
          type: "object",
          properties: {
            id: { type: "string" },
            nested: { $ref: `#/components/schemas/Model${(index + 1) % 80}` },
            items: { type: "array", items: { $ref: "#/components/schemas/Item" } },
          },
        };
      }
      for (let index = 0; index < tags; index++) {
        paths[`/models/${index}`] = {
          get: {
            tags: [`group${index % 20}`],
            operationId: `readModel${index}`,
            parameters: [{ name: "search", in: "query", schema: { type: "string" } }],
            responses: {
              200: {
                description: "Model",
                content: {
                  "application/json": {
                    schema: { $ref: `#/components/schemas/Model${index % 80}` },
                  },
                },
              },
            },
          },
        };
      }
    }
    const schemaPath = path.join(directory, "schema.json");
    fs.writeFileSync(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Generation benchmark", version: "1.0.0" },
        paths,
        components: { schemas },
      }),
    );
    const config = {
      schemaPath,
      serversPath: path.join(directory, "services"),
      projectName: "api",
      requestLibPath: "test-request",
      ...(formatter === "auto" ? {} : { formatter }),
      splitDeclare,
      ...(dataset === "mock" ? { mockFolder: path.join(directory, "mock") } : {}),
    };
    console.log = (message) => {
      if (typeof message === "string" && message.startsWith("[openAPI]: Formatter: ")) {
        formatters.add(message.slice("[openAPI]: Formatter: ".length));
      }
    };
    console.warn = (...messages) => warnings.push(messages.map(String).join(" "));
    await generateService(config); // Warm up module and template code; excluded from samples.
    assert.deepEqual(warnings, [], "benchmark must not include failed formatting");
    const expected = digest(path.join(config.serversPath, "api"));
    const samples = [];
    for (let run = 0; run < runs; run++) {
      const start = performance.now();
      await generateService(config);
      samples.push(performance.now() - start);
      assert.deepEqual(warnings, [], "benchmark must not include failed formatting");
      assert.deepEqual(digest(path.join(config.serversPath, "api")), expected);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    log(
      JSON.stringify(
        {
          node: process.version,
          corePath,
          tags,
          runs,
          splitDeclare,
          formatter,
          consumer,
          dataset:
            dataset === "tags"
              ? "one GET with query and shared Item response per tag; no mocks"
              : dataset === "rich"
                ? "nested schema refs across tags; no mocks"
                : "nested schema refs across tags with mock files",
          formatters: [...formatters],
          coreArtifact: digest(path.dirname(corePath)),
          ...expected,
          medianMs: median,
          samplesMs: samples,
        },
        null,
        2,
      ),
    );
  } finally {
    console.log = log;
    console.warn = warn;
    process.chdir(cwd);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
