import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { discoverTemplatesFolder } from "./clientConfig";
import { collectFormatterEnvironment, collectFormatterEnvironmentTree } from "./formatter";
import type { GenerateServiceProps } from "./types";
import { hashText } from "./util";

type ServiceConfig = Omit<GenerateServiceProps, "schemaPath"> & { schemaPath: string };

interface GenerationCacheRecord {
  schemaHash: string;
  configHash: string;
  environmentHash: string;
  files: Record<string, string>;
}

function cachePath(serviceDirectory: string): string {
  return join(
    dirname(serviceDirectory),
    `.${serviceDirectory.split(/[\\/]/).pop()}.openapi-cache.json`,
  );
}

function hasRuntimeFunctions(config: ServiceConfig): boolean {
  if (typeof config.apiPrefix === "function") return true;
  return Boolean(
    config.hook && Object.values(config.hook).some((value) => typeof value === "function"),
  );
}

function hashFile(filePath: string): string | undefined {
  try {
    return hashText(readFileSync(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

function templateHash(templatesFolder?: string): string | undefined {
  const folder = templatesFolder || discoverTemplatesFolder();
  const names = ["interface.njk", "serviceController.njk", "serviceIndex.njk"];
  const parts: string[] = [];
  for (const name of names) {
    const hash = hashFile(join(folder, name));
    if (!hash) return undefined;
    parts.push(`${name}:${hash}`);
  }
  return hashText(parts.join("\n"));
}

export function generationEnvironmentHash(serviceDirectory: string, mockFolder?: string): string {
  const files = new Set<string>([
    ...collectFormatterEnvironmentTree(serviceDirectory),
    ...collectFormatterEnvironment(join(process.cwd(), "package.json")),
    ...(mockFolder ? collectFormatterEnvironmentTree(mockFolder) : []),
  ]);
  return hashText(
    [...files]
      .sort()
      .map((file) => `${file}:${hashFile(file) ?? "missing"}`)
      .join("\n"),
  );
}

function collectRelativeFiles(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const name of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${name.name}` : name.name;
    if (name.isDirectory())
      files.push(...collectRelativeFiles(join(directory, name.name), relativePath));
    else files.push(relativePath);
  }
  return files;
}

function publishedHashes(
  serviceDirectory: string,
  mockFolder: string | undefined,
  files: Record<string, string>,
): boolean {
  const expectedService = new Set(
    Object.keys(files).filter((relativePath) => !relativePath.startsWith("mock:")),
  );
  if (!existsSync(serviceDirectory)) return false;
  for (const name of readdirSync(serviceDirectory)) {
    if (name.startsWith(".") || name.includes("_deperated")) continue;
    const absolute = join(serviceDirectory, name);
    const nested = readdirSync(serviceDirectory, { withFileTypes: true }).find(
      (entry) => entry.name === name,
    );
    if (nested?.isDirectory()) {
      for (const relativePath of collectRelativeFiles(absolute, name)) {
        if (!expectedService.has(relativePath)) return false;
      }
    } else if (!expectedService.has(name)) {
      return false;
    }
  }
  for (const [relativePath, expected] of Object.entries(files)) {
    const absolute = relativePath.startsWith("mock:")
      ? join(mockFolder || "", relativePath.slice(5))
      : join(serviceDirectory, relativePath);
    if (hashFile(absolute) !== expected) return false;
  }
  return true;
}

export function readGenerationCache(
  config: ServiceConfig,
  serviceDirectory: string,
): GenerationCacheRecord | undefined {
  if (hasRuntimeFunctions(config) || /^https?:\/\//i.test(config.schemaPath)) return undefined;
  const schemaHash = hashFile(resolve(config.schemaPath));
  const templates = templateHash(config.templatesFolder);
  if (!schemaHash || !templates) return undefined;
  const file = cachePath(serviceDirectory);
  if (!existsSync(file)) return undefined;
  try {
    const record = JSON.parse(readFileSync(file, "utf8")) as GenerationCacheRecord;
    const configHash = hashText(
      JSON.stringify({
        ...config,
        schemaPath: resolve(config.schemaPath),
        templates,
      }),
    );
    if (
      record.schemaHash !== schemaHash ||
      record.configHash !== configHash ||
      record.environmentHash !== generationEnvironmentHash(serviceDirectory, config.mockFolder) ||
      !publishedHashes(serviceDirectory, config.mockFolder, record.files)
    ) {
      return undefined;
    }
    return record;
  } catch {
    return undefined;
  }
}

export function writeGenerationCache(
  config: ServiceConfig,
  serviceDirectory: string,
  serviceFiles: { relativePath: string }[],
  mockFiles?: { relativePath: string }[],
  environmentHash = generationEnvironmentHash(serviceDirectory, config.mockFolder),
): void {
  if (hasRuntimeFunctions(config) || /^https?:\/\//i.test(config.schemaPath)) return;
  const schemaHash = hashFile(resolve(config.schemaPath));
  const templates = templateHash(config.templatesFolder);
  if (!schemaHash || !templates) return;
  const files: Record<string, string> = {};
  for (const file of serviceFiles) {
    const hash = hashFile(join(serviceDirectory, file.relativePath));
    if (!hash) return;
    files[file.relativePath] = hash;
  }
  for (const file of mockFiles || []) {
    const hash = hashFile(join(config.mockFolder!, file.relativePath));
    if (!hash) return;
    files[`mock:${file.relativePath}`] = hash;
  }
  const record: GenerationCacheRecord = {
    schemaHash,
    configHash: hashText(
      JSON.stringify({
        ...config,
        schemaPath: resolve(config.schemaPath),
        templates,
      }),
    ),
    environmentHash,
    files,
  };
  writeFileSync(cachePath(serviceDirectory), JSON.stringify(record));
}
