import type { ParameterObject, ReferenceObject } from "openapi3-ts/oas30";

import type { APIDataType, TemplateParameter } from "./clientModel";
import { resolveDocumentRef } from "./documentRef";
import { selectMedia } from "./mediaType";
import { escapeComment } from "./naming";

export const DEFAULT_PATH_PARAM: TemplateParameter = {
  in: "path",
  name: "",
  schema: {
    type: "string",
  },
  required: true,
  type: "string",
};

export function parameterSchema(parameter: ParameterObject): unknown {
  const media = selectMedia(parameter.content);
  if (media && !/(?:\/|\+)json(?:;|$)/i.test(media)) return { type: "string" };
  return parameter.schema || parameter.content?.[media]?.schema || {};
}

export function collectParameters(
  document: unknown,
  parameters: (ParameterObject | ReferenceObject)[] = [],
  path: string | null = null,
  renderType?: (parameter: TemplateParameter) => string,
): Record<string, TemplateParameter[]> {
  const templateParams: Record<string, TemplateParameter[]> = {};

  const groups = new Map<string, TemplateParameter[]>([
    ["query", []],
    ["path", []],
    ["cookie", []],
    ["header", []],
  ]);
  for (const parameter of parameters || []) {
    const resolved = resolveDocumentRef<TemplateParameter>(document, parameter);
    groups.get(resolved.in)?.push(resolved);
  }
  // 保持来源顺序；仅渲染显式参数，补齐的路径参数仍使用默认 string 类型。
  for (const [source, params] of groups) {
    if (!params.length) continue;
    templateParams[source] = params.map((parameter) => ({
      ...parameter,
      description: escapeComment(parameter.description ?? ""),
      ...(renderType ? { type: renderType(parameter) } : {}),
    }));
  }

  if (path && path.length > 0) {
    const regex = /\{([^{}]+)\}/g;
    templateParams.path = templateParams.path || [];
    const pathNames = new Set(templateParams.path.map((parameter) => parameter.name));
    let match = null;
    while ((match = regex.exec(path))) {
      const name = match[1];
      if (!pathNames.has(name)) {
        templateParams.path.push({
          ...DEFAULT_PATH_PARAM,
          name: match[1],
        });
        pathNames.add(name);
      }
    }

    // 如果 path 没有内容，则将删除 path 参数，避免影响后续的 hasParams 判断
    if (!templateParams.path.length) delete templateParams.path;
  }

  const all = Object.values(templateParams).flat();
  const sourcesByName = new Map<string, Set<string>>();
  for (const parameter of all) {
    let sources = sourcesByName.get(parameter.name);
    if (!sources) {
      sources = new Set();
      sourcesByName.set(parameter.name, sources);
    }
    sources.add(parameter.in);
  }
  const used = new Set(
    all
      .filter((parameter) => sourcesByName.get(parameter.name)!.size === 1)
      .map((parameter) => parameter.name),
  );
  all.forEach((parameter) => {
    if (sourcesByName.get(parameter.name)!.size === 1) {
      parameter.inputName = parameter.name;
      return;
    }
    const base = `${parameter.in}.${parameter.name}`;
    let inputName = base;
    let suffix = 2;
    while (used.has(inputName)) inputName = `${base}_${suffix++}`;
    used.add(inputName);
    parameter.inputName = inputName;
  });
  return templateParams;
}

export class ParameterCache {
  private operationParams = new Map<string, Record<string, TemplateParameter[]>>();
  private collectedParams = new Map<string, Record<string, TemplateParameter[]>>();

  constructor(
    private document: unknown,
    private namespace: string | undefined,
    private getType: (schema: unknown, namespace?: string) => string,
  ) {}

  collectedFor(api: APIDataType): Record<string, TemplateParameter[]> {
    const key = JSON.stringify([api.path, api.method]);
    let cached = this.collectedParams.get(key);
    if (!cached) {
      cached = collectParameters(this.document, api.parameters, api.path);
      this.collectedParams.set(key, cached);
    }
    return cached;
  }

  paramsFor(api: APIDataType): Record<string, TemplateParameter[]> {
    const key = JSON.stringify([api.path, api.method]);
    let cached = this.operationParams.get(key);
    if (!cached) {
      cached = collectParameters(this.document, api.parameters, api.path, (parameter) =>
        this.getType(parameterSchema(parameter), this.namespace),
      );
      this.operationParams.set(key, cached);
    }
    return cached;
  }
}
