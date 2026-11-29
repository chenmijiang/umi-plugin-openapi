import { execFile, spawnSync } from "child_process";
import fs from "fs";
import path from "path";

import type { GenerateServiceProps } from "./types";

interface SyncPrettier {
  resolveConfig: { sync(filePath: string): Record<string, unknown> | null };
  format(content: string, options: Record<string, unknown>): string;
}

export interface FormattedFile {
  content: string;
  formatterName: string;
  error?: unknown;
}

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

const hasOxfmtConfig = (filePath: string): boolean => {
  const configNames = [
    ".oxfmtrc.json",
    ".oxfmtrc.jsonc",
    "oxfmt.config.ts",
    "oxfmt.config.mts",
    "oxfmt.config.cts",
    "oxfmt.config.js",
    "oxfmt.config.mjs",
    "oxfmt.config.cjs",
  ];
  for (let dir = path.dirname(filePath); ; dir = path.dirname(dir)) {
    if (configNames.some((name) => fs.existsSync(path.join(dir, name)))) {
      return true;
    }
    if (dir === path.dirname(dir)) {
      return false;
    }
  }
};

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

/** One publication owns discovery caches; independent calls observe configuration changes. */
export const createFileFormatter = (
  formatter: NonNullable<GenerateServiceProps["formatter"]>,
): ((content: string, filePath: string) => Promise<FormattedFile>) => {
  const cwd = process.cwd();
  const autoFormatters = new Map<string, "oxfmt" | "prettier">();
  let installedOxfmt: boolean | undefined;
  let prettier: SyncPrettier | undefined;
  let environment: NodeJS.ProcessEnv | undefined;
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
        prettier ??= require("prettier") as SyncPrettier;
        return {
          content: prettier.format(content, {
            parser: "typescript",
            ...prettier.resolveConfig.sync(filePath),
            filepath: filePath,
          }),
          formatterName: name,
        };
      }
      if (selected === "oxfmt") {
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

export const stripDot = (str: string): string => {
  return str.replace(/[-_ .](\w)/g, (_all, letter) => letter.toUpperCase());
};
