import { existsSync } from "node:fs";
import { join } from "node:path";

import type { GenerateServiceProps } from "./types";

export type ClientGenerationConfig = Pick<
  GenerateServiceProps,
  | "typeFileHeader"
  | "declareType"
  | "apiPrefix"
  | "dedupeApiPrefix"
  | "hook"
  | "namespace"
  | "nullable"
  | "enumStyle"
  | "dataFields"
  | "isCamelCase"
  | "requestOptionsType"
  | "splitDeclare"
> & {
  requestImportStatement?: string;
  templatesFolder?: string;
};

export type ClientGenerationRest = Omit<
  GenerateServiceProps,
  | "schemaPath"
  | "authorization"
  | "requestLibPath"
  | "mockFolder"
  | "nullable"
  | "requestOptionsType"
>;

export interface ResolveClientGenerationConfigInput {
  nullable: boolean;
  requestOptionsType: string;
  requestLibPath?: string;
  rest: ClientGenerationRest;
}

export function getRequestImportStatement(requestLibPath?: string): string {
  if (requestLibPath && requestLibPath.startsWith("import")) {
    return requestLibPath;
  }
  if (requestLibPath) {
    return `import request from '${requestLibPath}'`;
  }
  return `import { request } from "umi"`;
}

export function discoverTemplatesFolder(): string {
  return existsSync(join(__dirname, "templates"))
    ? join(__dirname, "templates")
    : join(__dirname, "../templates");
}

const unrelatedRestFields = [
  "schemaPath",
  "authorization",
  "mockFolder",
  "mockConfig",
  "formatter",
  "serversPath",
  "projectName",
  "requestLibPath",
] as const;

function clientRestFields(rest: ClientGenerationRest): ClientGenerationRest {
  if (!unrelatedRestFields.some((field) => field in rest)) {
    return rest;
  }
  const projected = { ...rest };
  for (const field of unrelatedRestFields) {
    if (field in projected) {
      delete projected[field as keyof ClientGenerationRest];
    }
  }
  return projected;
}

/** Mirrors renderProject + ServiceGenerator constructor client defaults and spread order. */
export function resolveClientGenerationConfig(
  input: ResolveClientGenerationConfigInput,
): ClientGenerationConfig {
  const { nullable, requestOptionsType, requestLibPath, rest } = input;
  const requestImportStatement = getRequestImportStatement(requestLibPath);
  const clientRest = clientRestFields(rest);
  const payload = {
    namespace: "API" as const,
    requestOptionsType,
    requestImportStatement,
    enumStyle: "string-literal" as const,
    nullable,
    isCamelCase: true,
    ...clientRest,
  };
  return {
    templatesFolder: discoverTemplatesFolder(),
    dedupeApiPrefix: true,
    ...payload,
  };
}

export type ClientModelBuildConfig = Pick<
  ClientGenerationConfig,
  | "typeFileHeader"
  | "declareType"
  | "apiPrefix"
  | "dedupeApiPrefix"
  | "hook"
  | "namespace"
  | "nullable"
  | "enumStyle"
  | "dataFields"
  | "isCamelCase"
  | "splitDeclare"
>;

export type ClientEmitConfig = Pick<
  ClientGenerationConfig,
  | "namespace"
  | "nullable"
  | "typeFileHeader"
  | "declareType"
  | "splitDeclare"
  | "templatesFolder"
  | "requestOptionsType"
  | "requestImportStatement"
>;

export function splitClientGenerationConfig(config: ClientGenerationConfig): {
  build: ClientModelBuildConfig;
  emit: ClientEmitConfig;
} {
  const {
    typeFileHeader,
    declareType,
    apiPrefix,
    dedupeApiPrefix,
    hook,
    namespace,
    nullable,
    enumStyle,
    dataFields,
    isCamelCase,
    splitDeclare,
    templatesFolder,
    requestOptionsType,
    requestImportStatement,
  } = config;
  return {
    build: {
      typeFileHeader,
      declareType,
      apiPrefix,
      dedupeApiPrefix,
      hook,
      namespace,
      nullable,
      enumStyle,
      dataFields,
      isCamelCase,
      splitDeclare,
    },
    emit: {
      namespace,
      nullable,
      typeFileHeader,
      declareType,
      splitDeclare,
      templatesFolder,
      requestOptionsType,
      requestImportStatement,
    },
  };
}
