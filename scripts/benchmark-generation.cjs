// Usage: node scripts/benchmark-generation.cjs [core.cjs] [tags=200] [runs=7] [split=true]
// Build first. formatter:none isolates generation from formatter process startup.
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
  try {
    const paths = {};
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
    const schemaPath = path.join(directory, "schema.json");
    fs.writeFileSync(
      schemaPath,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Generation benchmark", version: "1.0.0" },
        paths,
        components: {
          schemas: { Item: { type: "object", properties: { id: { type: "string" } } } },
        },
      }),
    );
    const config = {
      schemaPath,
      serversPath: path.join(directory, "services"),
      projectName: "api",
      requestLibPath: "test-request",
      formatter: "none",
      splitDeclare,
    };
    console.log = () => {};
    await generateService(config); // Warm up module and template code; excluded from samples.
    const expected = digest(path.join(config.serversPath, "api"));
    const samples = [];
    for (let run = 0; run < runs; run++) {
      const start = performance.now();
      await generateService(config);
      samples.push(performance.now() - start);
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
          formatter: "none",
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
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
