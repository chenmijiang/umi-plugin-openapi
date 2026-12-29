import { execFile, spawnSync } from "child_process";
import fs from "fs";
import { createRequire } from "module";
import path from "path";
import { pathToFileURL } from "url";

import type { GenerateServiceProps } from "./types";

type FileToFormat = { relativePath: string; content: string };

interface SyncPrettier {
  resolveConfig: {
    sync?(filePath: string): Record<string, unknown> | null;
    (filePath: string): Promise<Record<string, unknown> | null>;
  };
  format(content: string, options: Record<string, unknown>): string | Promise<string>;
}

interface OxfmtModule {
  format(
    fileName: string,
    sourceText: string,
    options?: Record<string, unknown>,
  ): Promise<{ code: string; errors: Array<{ severity?: string; message?: string }> }>;
}

export interface FormattedFile {
  content: string;
  formatterName: string;
  error?: unknown;
}

const oxfmtConfigNames = [
  ".oxfmtrc.json",
  ".oxfmtrc.jsonc",
  "oxfmt.config.ts",
  "oxfmt.config.mts",
  "oxfmt.config.cts",
  "oxfmt.config.js",
  "oxfmt.config.mjs",
  "oxfmt.config.cjs",
];

const prettierConfigNames = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.json5",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.js",
  ".prettierrc.mjs",
  ".prettierrc.cjs",
  ".prettierrc.ts",
  "prettier.config.js",
  "prettier.config.mjs",
  "prettier.config.cjs",
  "prettier.config.ts",
];

const hasProjectOxfmt = (cwd: string): boolean => {
  const packagePath = path.join(cwd, "package.json");
  if (fs.existsSync(packagePath)) {
    const manifest = JSON.parse(fs.readFileSync(packagePath, "utf8"));
    if (
      manifest.dependencies?.oxfmt ||
      manifest.devDependencies?.oxfmt ||
      manifest.optionalDependencies?.oxfmt
    ) {
      return true;
    }
  }
  try {
    require.resolve("oxfmt", { paths: [cwd] });
    return true;
  } catch {
    // Only resolve from the consuming project, not this plugin's dependencies.
  }
  return false;
};

const findConfigFile = (filePath: string, names: string[]): string | undefined => {
  for (let dir = path.dirname(filePath); ; dir = path.dirname(dir)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
    if (dir === path.dirname(dir)) {
      return undefined;
    }
  }
};

const hasOxfmtConfig = (filePath: string): boolean =>
  Boolean(findConfigFile(filePath, oxfmtConfigNames));

function stripJsonc(text: string): string {
  let result = "";
  let index = 0;
  while (index < text.length) {
    const current = text[index]!;
    const next = text[index + 1];
    if (current === '"') {
      result += current;
      index += 1;
      while (index < text.length) {
        const character = text[index]!;
        result += character;
        index += 1;
        if (character === "\\") {
          if (index < text.length) {
            result += text[index]!;
            index += 1;
          }
          continue;
        }
        if (character === '"') break;
      }
      continue;
    }
    if (current === "/" && next === "/") {
      index += 2;
      while (index < text.length && text[index] !== "\n") index += 1;
      continue;
    }
    if (current === "/" && next === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 2;
      continue;
    }
    result += current;
    index += 1;
  }
  return result;
}

function readOxfmtJsonConfig(configPath: string): Record<string, unknown> | undefined {
  if (!configPath.endsWith(".json") && !configPath.endsWith(".jsonc")) return undefined;
  const parsed: unknown = JSON.parse(stripJsonc(fs.readFileSync(configPath, "utf8")));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`[openAPI]: Invalid oxfmt config: ${configPath}`);
  }
  const {
    $schema: _schema,
    ignorePatterns: _ignore,
    ...options
  } = parsed as Record<string, unknown>;
  return options;
}

function matchesGlobSet(relativePath: string, patterns: unknown): boolean {
  return (
    Array.isArray(patterns) &&
    patterns.some(
      (pattern) => typeof pattern === "string" && path.matchesGlob(relativePath, pattern),
    )
  );
}

/** oxfmt.format() uses options as-is and does not apply file overrides from the config object. */
function resolveOxfmtFileOptions(
  configPath: string,
  filePath: string,
  config: Record<string, unknown>,
): Record<string, unknown> {
  const { overrides, associations: _associations, ...base } = config;
  const relativePath = path.relative(path.dirname(configPath), filePath).split(path.sep).join("/");
  let resolved = { ...base };
  if (!Array.isArray(overrides)) return resolved;
  for (const override of overrides) {
    if (!override || typeof override !== "object" || Array.isArray(override)) continue;
    const entry = override as {
      files?: unknown;
      excludeFiles?: unknown;
      options?: unknown;
    };
    if (!matchesGlobSet(relativePath, entry.files)) continue;
    if (matchesGlobSet(relativePath, entry.excludeFiles)) continue;
    if (entry.options && typeof entry.options === "object" && !Array.isArray(entry.options)) {
      resolved = { ...resolved, ...(entry.options as Record<string, unknown>) };
    }
  }
  return resolved;
}

function formatWithOxfmt(
  content: string,
  filePath: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let inputError: Error | undefined;
  const child = execFile(
    "oxfmt",
    ["--stdin-filepath", filePath],
    { encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024, shell: false },
    (error, stdout) => {
      if (error || inputError) reject(error || inputError);
      else resolve(stdout);
    },
  );
  // An early exit can close stdin before all generated source has been written.
  child.stdin?.on("error", (error: Error) => {
    inputError = error;
  });
  child.stdin?.end(content);
  return promise;
}

async function loadConsumerOxfmt(cwd: string): Promise<OxfmtModule | undefined> {
  try {
    const consumerRequire = createRequire(path.join(cwd, "package.json"));
    const resolved = consumerRequire.resolve("oxfmt");
    return (await import(pathToFileURL(resolved).href)) as OxfmtModule;
  } catch {
    return undefined;
  }
}

export function collectFormatterEnvironment(filePath: string): string[] {
  const found = new Set<string>();
  const oxfmt = findConfigFile(filePath, oxfmtConfigNames);
  const prettier = findConfigFile(filePath, prettierConfigNames);
  if (oxfmt) found.add(oxfmt);
  if (prettier) found.add(prettier);
  return [...found].sort();
}

export function collectFormatterEnvironmentTree(directory: string): string[] {
  const found = new Set(collectFormatterEnvironment(path.join(directory, "index.ts")));
  const visit = (folder: string) => {
    if (!fs.existsSync(folder)) return;
    for (const name of fs.readdirSync(folder)) {
      const absolute = path.join(folder, name);
      if (oxfmtConfigNames.includes(name) || prettierConfigNames.includes(name))
        found.add(absolute);
      try {
        if (fs.lstatSync(absolute).isDirectory()) visit(absolute);
      } catch {
        // Ignore unreadable entries; generation will surface real output errors later.
      }
    }
  };
  visit(directory);
  for (const file of collectFormatterEnvironment(path.join(directory, "index.ts"))) found.add(file);
  return [...found].sort();
}

/** One publication owns discovery caches; independent calls observe configuration changes. */
export const createFileFormatter = (
  formatter: NonNullable<GenerateServiceProps["formatter"]>,
): ((content: string, filePath: string) => Promise<FormattedFile>) => {
  const cwd = process.cwd();
  const autoFormatters = new Map<string, "oxfmt" | "prettier">();
  const oxfmtConfigs = new Map<string, Record<string, unknown> | undefined>();
  let installedOxfmt: boolean | undefined;
  let prettier: SyncPrettier | undefined;
  let environment: NodeJS.ProcessEnv | undefined;
  let oxfmtModule: Promise<OxfmtModule | undefined> | undefined;
  const getEnvironment = () => {
    if (!environment) {
      const binPaths: string[] = [];
      for (let dir = cwd; ; dir = path.dirname(dir)) {
        binPaths.push(path.join(dir, "node_modules", ".bin"));
        if (dir === path.dirname(dir)) break;
      }
      environment = {
        ...process.env,
        PATH: [...binPaths, process.env.PATH || ""].join(path.delimiter),
      };
    }
    return environment;
  };
  const getOxfmtModule = () => {
    oxfmtModule ??= loadConsumerOxfmt(cwd);
    return oxfmtModule;
  };
  const getOxfmtOptions = (filePath: string): Record<string, unknown> | "cli" | undefined => {
    const configPath =
      findConfigFile(filePath, oxfmtConfigNames) ||
      findConfigFile(path.join(cwd, "package.json"), oxfmtConfigNames);
    if (!configPath) return undefined;
    if (!configPath.endsWith(".json") && !configPath.endsWith(".jsonc")) return "cli";
    let config = oxfmtConfigs.get(configPath);
    if (!oxfmtConfigs.has(configPath)) {
      config = readOxfmtJsonConfig(configPath);
      oxfmtConfigs.set(configPath, config);
    }
    return config ? resolveOxfmtFileOptions(configPath, filePath, config) : undefined;
  };

  return async (content, filePath) => {
    if (formatter === "none") return { content, formatterName: "none" };
    let selected = formatter;
    let name =
      typeof selected === "string"
        ? selected
        : [selected.external.command, ...selected.external.arguments].join(" ");
    try {
      if (selected === "auto") {
        const directory = path.dirname(filePath);
        let cached = autoFormatters.get(directory);
        if (!cached) {
          installedOxfmt ??= hasProjectOxfmt(cwd);
          cached = installedOxfmt || hasOxfmtConfig(filePath) ? "oxfmt" : "prettier";
          autoFormatters.set(directory, cached);
        }
        selected = cached;
        name = selected;
      }
      if (selected === "prettier") {
        prettier ??= (await import("prettier")) as unknown as SyncPrettier;
        const resolved = prettier.resolveConfig.sync
          ? prettier.resolveConfig.sync(filePath)
          : await prettier.resolveConfig(filePath);
        return {
          content: await prettier.format(content, {
            parser: "typescript",
            ...resolved,
            filepath: filePath,
          }),
          formatterName: name,
        };
      }
      if (selected === "oxfmt") {
        const options = getOxfmtOptions(filePath);
        const oxfmt = options === "cli" ? undefined : await getOxfmtModule();
        if (oxfmt?.format) {
          const result = await oxfmt.format(
            filePath,
            content,
            options === "cli" ? undefined : options,
          );
          const failed = result.errors?.some((error) => error.severity === "Error");
          if (failed) {
            throw new Error(
              result.errors
                .map((error) => error.message)
                .filter(Boolean)
                .join("; "),
            );
          }
          return { content: result.code, formatterName: name };
        }
        return {
          content: await formatWithOxfmt(content, filePath, getEnvironment()),
          formatterName: name,
        };
      }
      // Custom commands retain their sequential, single-stdin invocation contract.
      const command = selected.external.command;
      const args = selected.external.arguments.map((argument) =>
        argument.split("{buffer_path}").join(filePath),
      );
      const result = spawnSync(command, args, {
        input: content,
        encoding: "utf8",
        env: getEnvironment(),
        maxBuffer: 64 * 1024 * 1024,
        shell: false,
      });
      if (result.error || result.status !== 0) {
        throw new Error(
          [
            `Command ${JSON.stringify(command)} failed (status ${result.status}, signal ${result.signal})`,
            result.error?.message,
            result.stderr?.trim(),
          ]
            .filter(Boolean)
            .join(": "),
        );
      }
      return { content: result.stdout, formatterName: name };
    } catch (error) {
      return { content, formatterName: name, error };
    }
  };
};

export async function formatGeneratedFiles(
  directory: string,
  files: FileToFormat[],
  formatter: GenerateServiceProps["formatter"],
): Promise<{ formatted: FormattedFile[]; hasFormattingError: boolean }> {
  let hasFormattingError = false;
  const reportedFormatters = new Set<string>();
  const format = createFileFormatter(formatter || "auto");
  const inProcessOxfmt = !formatter || formatter === "auto" || formatter === "oxfmt";
  const concurrency = inProcessOxfmt ? 8 : 1;
  const formatted: FormattedFile[] = [];
  for (let start = 0; start < files.length; start += concurrency) {
    const batch = files.slice(start, start + concurrency);
    const results = await Promise.all(
      batch.map((file) => format(file.content, path.resolve(directory, file.relativePath))),
    );
    for (const [index, file] of batch.entries()) {
      const result = results[index]!;
      if ("error" in result) {
        hasFormattingError = true;
        console.warn(
          `[openAPI]: Formatter ${result.formatterName} failed for ${path.resolve(directory, file.relativePath)}; preserving unformatted content:`,
          result.error,
        );
      }
      if (!reportedFormatters.has(result.formatterName)) {
        console.log(`[openAPI]: Formatter: ${result.formatterName}`);
        reportedFormatters.add(result.formatterName);
      }
      formatted.push(result);
    }
  }
  return { formatted, hasFormattingError };
}
