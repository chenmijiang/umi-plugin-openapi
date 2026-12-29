import type {
  ContentObject,
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  ResponsesObject,
  SchemaObject,
} from "openapi3-ts/oas30";

import type { ClientGenerationConfig } from "./clientConfig";
import type {
  APIDataType,
  BodyTemplate,
  ClientGenerationModel,
  ClientSchema,
  ControllerType,
  InterfaceTemplate,
  InterfaceTypeFile,
  ResolvedSchema,
  ResponseTemplate,
  ServiceTemplate,
  TagAPIDataType,
  TemplateParameter,
  TemplateProperty,
} from "./clientModel";
import { resolveDocumentRef } from "./documentRef";
import { getByPointer, pointerFromRef } from "./jsonPointer";
import {
  camelCase,
  escapeComment,
  escapeTemplateText,
  isReservedWord,
  replaceDot,
  resolveTypeName,
} from "./naming";
import { httpMethods, normalizeOperations } from "./operations";
import { compileSchemaType } from "./schemaTypeLowering";
import { stripDot } from "./util";

type ClientModelBuildConfig = ClientGenerationConfig;

function selectMedia(content: ContentObject = {}): string {
  const keys = Object.keys(content);
  return (
    keys.find((key) => key === "application/json") ||
    keys.find((key) => /\+json(?:;|$)/i.test(key)) ||
    keys[0] ||
    ""
  );
}

function defaultGetFileTag(
  operationObject: OperationObject,
  apiPath: string,
  _apiMethod: string,
): string[] {
  const controller = operationObject["x-swagger-router-controller"];
  if (controller) return [controller];
  if (operationObject.tags?.length) return operationObject.tags;
  if (operationObject.operationId) return [operationObject.operationId];
  const segments = apiPath.split("/").filter(Boolean);
  return [segments[1] || ""];
}

function getBasePrefix(paths: string[]): string {
  const first = paths[0];
  if (!first) return "/";
  let end = first.lastIndexOf("/") + 1;
  for (let index = 1; index < paths.length && end > 1; index++) {
    const path = paths[index];
    let matched = 0;
    while (matched < end && first[matched] === path[matched]) matched++;
    if (matched < end) end = first.lastIndexOf("/", matched - 1) + 1;
  }
  return first.slice(0, end);
}

function indexOperations(
  config: ClientModelBuildConfig,
  openAPIData: OpenAPIObject,
): { apiData: TagAPIDataType; pathBasePrefix: string } {
  const apiData: TagAPIDataType = Object.create(null);
  const hookCustomFileNames = config.hook?.customFileNames || defaultGetFileTag;
  Object.keys(openAPIData.paths || {}).forEach((p) => {
    if (!p.startsWith("/")) return;
    const pathItem = openAPIData.paths[p];
    httpMethods.forEach((method) => {
      const operationObject = pathItem[method];
      if (operationObject) {
        operationObject.parameters = operationObject.parameters?.filter((item) => {
          const parameter = resolveDocumentRef<ParameterObject>(openAPIData, item);
          return !(
            parameter.in === "header" &&
            /^(accept|content-type|authorization)$/i.test(parameter.name)
          );
        });
      }
      if (!operationObject) {
        return;
      }

      let tags = hookCustomFileNames(operationObject, p, method);
      if (!tags) {
        tags = defaultGetFileTag(operationObject, p, method);
      }

      tags.forEach((tagString) => {
        const tag = config.isCamelCase
          ? camelCase(resolveTypeName(tagString))
          : resolveTypeName(tagString);

        if (!apiData[tag]) {
          apiData[tag] = [];
        }
        apiData[tag].push({
          path: p,
          method,
          ...operationObject,
        });
      });
    });
  });
  return {
    apiData,
    pathBasePrefix: getBasePrefix(
      Object.keys(openAPIData.paths || {}).filter((path) => path.startsWith("/")),
    ),
  };
}

function toUpperFirstLetter(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function genDefaultFunctionName(path: string, pathBasePrefix: string): string {
  return path
    ?.replace(pathBasePrefix, "")
    .split("/")
    .map((str) => {
      /**
       * 兼容错误命名如 /user/:id/:name
       * 因为是typeName，所以直接进行转换
       * */
      let s = resolveTypeName(str);
      if (s.includes("-")) {
        s = s.replace(/(-\w)+/g, (_match: string, p1) => p1?.slice(1).toUpperCase());
      }

      if (s.match(/^{.+}$/gim)) {
        return `By${toUpperFirstLetter(s.slice(1, s.length - 1))}`;
      }
      return toUpperFirstLetter(s);
    })
    .join("");
}

function resolveFunctionName(functionName: string, methodName: string): string {
  // async 函数名还需要避开严格模式禁止的绑定名称。
  if (isReservedWord(functionName) || functionName === "eval" || functionName === "arguments") {
    return `${functionName}Using${methodName.toUpperCase()}`;
  }
  return functionName;
}

class NameAllocator {
  private schemaNames = new Map<string, string>();
  readonly parameterNames = new Map<string, string>();
  private namesAllocated = false;

  constructor(
    private config: ClientModelBuildConfig,
    private openAPIData: { components?: { schemas?: Record<string, unknown> } },
    private apiData: TagAPIDataType,
    private pathBasePrefix: string,
  ) {}

  functionName(data: APIDataType): string {
    return this.config.hook && this.config.hook.customFunctionName
      ? this.config.hook.customFunctionName(data)
      : data.operationId
        ? resolveFunctionName(stripDot(data.operationId), data.method)
        : data.method + genDefaultFunctionName(data.path, this.pathBasePrefix);
  }

  typeName(data: APIDataType): string {
    this.allocate();
    return this.parameterNames.get(JSON.stringify([data.path, data.method]))!;
  }

  schemaTypeName(rawName: string): string {
    this.allocate();
    return this.schemaNames.get(rawName) || resolveTypeName(rawName) || "Schema";
  }

  referenceTypeName(schema: ClientSchema): string {
    const tokens = pointerFromRef(schema.$ref!);
    return this.schemaTypeName(tokens[tokens.length - 1] || "Schema");
  }

  private allocate(): void {
    if (this.namesAllocated) return;
    this.namesAllocated = true;
    const originals = Object.keys(this.openAPIData.components?.schemas || {}).sort();
    const owners = new Map<string, string>();
    for (const original of originals) {
      const base = resolveTypeName(original) || "Schema";
      if (!owners.has(base) || original === base) owners.set(base, original);
    }
    const used = new Set(owners.keys());
    const unique = (base: string): string => {
      let name = base;
      let suffix = 2;
      while (used.has(name)) name = `${base}${suffix++}`;
      used.add(name);
      return name;
    };
    for (const original of originals) {
      const base = resolveTypeName(original) || "Schema";
      this.schemaNames.set(original, owners.get(base) === original ? base : unique(base));
    }
    const operations = Object.values(this.apiData)
      .flat()
      .sort((a, b) =>
        JSON.stringify([a.path, a.method]).localeCompare(JSON.stringify([b.path, b.method])),
      );
    for (const operation of operations) {
      const key = JSON.stringify([operation.path, operation.method]);
      if (this.parameterNames.has(key)) continue;
      const requested =
        this.config.hook?.customTypeName?.(operation) || this.functionName(operation);
      this.parameterNames.set(key, unique(resolveTypeName(`${requested}Params`) || "Params"));
    }
  }
}

const DEFAULT_PATH_PARAM: TemplateParameter = {
  in: "path",
  name: "",
  schema: {
    type: "string",
  },
  required: true,
  type: "string",
};

function parameterSchema(parameter: ParameterObject): unknown {
  const media = selectMedia(parameter.content);
  if (media && !/(?:\/|\+)json(?:;|$)/i.test(media)) return { type: "string" };
  return parameter.schema || parameter.content?.[media]?.schema || {};
}

function collectParameters(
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

class ParameterCache {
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

const DEFAULT_SCHEMA: ClientSchema = {
  type: "object",
  properties: { id: { type: "number" } },
};

class SchemaCompiler {
  private typeCache = new WeakMap<object, Map<string, string>>();

  constructor(
    private config: ClientModelBuildConfig,
    private openAPIData: unknown,
    private names: NameAllocator,
  ) {}

  getType(schemaObject: unknown, namespace?: string, withDescriptions = true): string {
    const describe = (value: ClientSchema) => (withDescriptions ? this.getDescription(value) : "");
    const originGetType = (schema: unknown, targetNamespace = namespace || ""): string =>
      compileSchemaType(schema, {
        namespace: targetNamespace,
        describe,
        refName: (reference) => this.names.referenceTypeName(reference),
      });
    const hookFunc = this.config.hook?.customType;
    if (hookFunc) {
      const type = hookFunc(schemaObject as SchemaObject | undefined, namespace, originGetType);
      if (typeof type === "string") return type;
    }
    if (schemaObject && typeof schemaObject === "object") {
      const cacheKey = `${namespace || ""}|${withDescriptions ? 1 : 0}`;
      let cached = this.typeCache.get(schemaObject);
      const hit = cached?.get(cacheKey);
      if (hit) return hit;
      const compiled = originGetType(schemaObject);
      if (!cached) {
        cached = new Map();
        this.typeCache.set(schemaObject, cached);
      }
      cached.set(cacheKey, compiled);
      return compiled;
    }
    return originGetType(schemaObject);
  }

  getDescription(schema: ClientSchema): string {
    const seen = new Set<string>();
    let current = schema;
    while (!current.title && !current.description && current.$ref && !seen.has(current.$ref)) {
      seen.add(current.$ref);
      if (!current.$ref.startsWith("#/")) break;
      const resolved = getByPointer(this.openAPIData, pointerFromRef(current.$ref));
      if (!resolved || typeof resolved !== "object") break;
      current = resolved as ClientSchema;
    }
    return escapeComment([current.title, current.description].filter(Boolean).join(" "));
  }

  getProps(schemaObject: ClientSchema): TemplateProperty[] {
    const requiredPropKeys = Array.isArray(schemaObject.required)
      ? new Set(schemaObject.required)
      : undefined;
    return schemaObject.properties
      ? Object.keys(schemaObject.properties).map((propName) => {
          const schema: ClientSchema =
            (schemaObject.properties && schemaObject.properties[propName]) || DEFAULT_SCHEMA;
          return {
            ...schema,
            name: propName,
            type: this.getType(schema),
            desc: this.getDescription(schema),
            // 如果没有 required 信息，默认全部是非必填
            required: requiredPropKeys?.has(propName) ?? false,
          };
        })
      : [];
  }

  resolveProperties(schemaObject: ClientSchema): ResolvedSchema {
    return {
      props: [this.getProps(schemaObject)],
    };
  }

  resolveEnumObject(schemaObject: ClientSchema): ResolvedSchema {
    const enumArray = schemaObject.enum!;

    let enumStr;
    switch (this.config.enumStyle) {
      case "enum":
        enumStr = `{${enumArray
          .map(
            (v, index) =>
              `${JSON.stringify(
                typeof v === "string" ? v : `Value${index}`,
              )}=${JSON.stringify(typeof v === "boolean" ? String(v) : v)}`,
          )
          .join(",")}}`;
        break;
      case "string-literal":
        enumStr = Array.from(new Set(enumArray.map((v) => JSON.stringify(v)))).join(" | ");
        if (schemaObject.nullable) enumStr += " | null";
        break;
      default:
        break;
    }

    return {
      isEnum: this.config.enumStyle === "enum",
      type: Array.isArray(enumArray) ? enumStr : "string",
    };
  }
}

function buildDeclarations(
  config: ClientModelBuildConfig,
  openAPIData: OpenAPIObject,
  apiData: TagAPIDataType,
  names: NameAllocator,
  compiler: SchemaCompiler,
  parameters: ParameterCache,
): InterfaceTemplate[] {
  const result: InterfaceTemplate[] = [];
  for (const [name, schema] of Object.entries(openAPIData.components?.schemas || {})) {
    const schemaObject = schema as ClientSchema;
    const canDeclareEnum =
      config.enumStyle === "enum" &&
      schemaObject.enum &&
      !schemaObject.enum.some((value) => typeof value === "boolean" || value === null);

    let resolved: ResolvedSchema;
    if (canDeclareEnum) {
      resolved = compiler.resolveEnumObject(schemaObject);
    } else {
      const needsPropertyDeclaration = config.declareType === "interface" || config.nullable;
      const isSimpleObject =
        !schemaObject.$ref &&
        !schemaObject.nullable &&
        !schemaObject.allOf?.length &&
        !schemaObject.oneOf?.length &&
        !schemaObject.anyOf?.length &&
        !schemaObject.enum &&
        schemaObject.additionalProperties === undefined &&
        Object.keys(schemaObject.properties || {}).length > 0 &&
        [undefined, "object"].includes(schemaObject.type);

      if (needsPropertyDeclaration && isSimpleObject) {
        resolved = compiler.resolveProperties(schemaObject);
      } else {
        resolved = { type: compiler.getType(schema) };
      }
    }
    result.push({
      typeName: names.schemaTypeName(name),
      type: resolved.type || "unknown",
      props: resolved.props || [],
      isEnum: resolved.isEnum,
    });
  }
  const seen = new Set<string>();
  for (const api of Object.values(apiData).flat()) {
    const typeName = names.typeName(api);
    if (seen.has(typeName)) continue;
    seen.add(typeName);
    const collected = Object.values(parameters.collectedFor(api)).flat();
    if (!collected.length) continue;
    result.push({
      typeName,
      type: "Record<string, unknown>",
      props: [
        collected.map((p) => ({
          name: p.inputName,
          desc: p.description,
          required: p.required,
          type: compiler.getType(parameterSchema(p)),
        })),
      ],
    });
  }
  return result.sort((a, b) => a.typeName.localeCompare(b.typeName));
}

function buildCombinedInterfaceTypeFile(
  config: ClientModelBuildConfig,
  declarations: InterfaceTemplate[],
): InterfaceTypeFile {
  const declareType = config.declareType || "type";
  return {
    fileName: "typings.d.ts",
    interfaceContext: {
      namespace: config.namespace,
      nullable: config.nullable,
      list: declarations,
      typeFileHeader: config.typeFileHeader,
      declareType,
      equalSymbol: declareType === "type" ? "=" : "",
    },
  };
}

function partitionDeclarations(
  config: ClientModelBuildConfig,
  apiData: TagAPIDataType,
  declarations: InterfaceTemplate[],
  parameterNames: Map<string, string>,
): InterfaceTypeFile[] {
  const declareType = config.declareType || "type";
  const equalSymbol = declareType === "type" ? "=" : "";
  const tags = Object.keys(apiData);
  const owners = new Map<string, number>();
  tags.forEach((tag, index) => {
    for (const api of apiData[tag] as APIDataType[]) {
      const name = parameterNames.get(JSON.stringify([api.path, api.method]))!;
      if (!owners.has(name)) owners.set(name, index);
    }
  });
  const lists: InterfaceTemplate[][] = tags.map(() => []);
  for (const declaration of declarations) {
    const index = owners.get(declaration.typeName) ?? tags.length - 1;
    if (index >= 0) lists[index]!.push(declaration);
  }
  const result: InterfaceTypeFile[] = [];
  tags.forEach((tag, index) => {
    result.push({
      fileName: `types/${replaceDot(tag)}.d.ts`,
      interfaceContext: {
        namespace: config.namespace,
        nullable: config.nullable,
        list: lists[index]!,
        typeFileHeader: config.typeFileHeader,
        declareType,
        equalSymbol,
      },
    });
  });
  if (!tags.length && declarations.length) {
    result.push({
      fileName: "types/common.d.ts",
      interfaceContext: {
        namespace: config.namespace,
        list: declarations,
        typeFileHeader: config.typeFileHeader,
        declareType: "type",
        equalSymbol: "=",
      },
    });
  }
  return result;
}

function getBodyTemplate(
  document: unknown,
  config: ClientModelBuildConfig,
  compiler: SchemaCompiler,
  requestBody: RequestBodyObject | ReferenceObject | Record<string, never> = {},
): BodyTemplate | null {
  const reqBody = resolveDocumentRef<RequestBodyObject>(
    document,
    requestBody as RequestBodyObject | ReferenceObject,
  );
  if (!reqBody) {
    return null;
  }
  const reqContent: ContentObject = reqBody.content;
  if (typeof reqContent !== "object" || (reqContent && Object.keys(reqContent).length === 0)) {
    return null;
  }
  let mediaType = selectMedia(reqContent);
  // 如果 requestBody 有 required 属性，则正常展示；如果没有，默认非必填
  const required = reqBody.required === true;
  if (mediaType === "multipart/form-data") {
    return { mediaType, required, type: "FormData" };
  }
  const schema = (reqContent[mediaType].schema || {}) as ClientSchema;

  if (mediaType === "*/*") {
    mediaType = "";
  }
  if (
    mediaType &&
    !/(?:\/|\+)json(?:;|$)/i.test(mediaType) &&
    mediaType !== "application/x-www-form-urlencoded"
  ) {
    return {
      mediaType,
      required,
      type: /^(?:text\/)|xml(?:;|$)/i.test(mediaType) ? "string" : "Blob | ArrayBuffer | string",
    };
  }
  if (schema.type === "object" && schema.properties && !schema.nullable) {
    const propertiesList = Object.keys(schema.properties)
      .map((p) => {
        if (schema.properties && schema.properties[p]) {
          return {
            key: JSON.stringify(p),
            schema: {
              ...schema.properties[p],
              type: compiler.getType(schema.properties[p], config.namespace),
              description: compiler.getDescription(schema.properties[p]),
              required: Array.isArray(schema.required) ? schema.required.includes(p) : false,
            },
          };
        }
        return undefined;
      })
      .filter((p) => p !== undefined);
    return {
      mediaType,
      ...schema,
      required,
      propertiesList,
    };
  }
  return {
    mediaType,
    required,
    type: compiler.getType(schema, config.namespace),
  };
}

function getResponseTemplate(
  document: unknown,
  config: ClientModelBuildConfig,
  compiler: SchemaCompiler,
  responses: ResponsesObject = {},
): ResponseTemplate {
  const successes = Object.keys(responses).filter((key) => /^2(?:\d\d|XX)$/i.test(key));
  const keys = successes.length ? successes : responses.default ? ["default"] : [];
  let mediaType = "*/*";
  const types = keys.map((key) => {
    const response = resolveDocumentRef<ResponseObject>(document, responses[key]);
    const media = selectMedia(response.content);
    if (!media || key === "204") return "void";
    mediaType = media;
    if (!/(?:\/|\+)json(?:;|$)/i.test(media))
      return /^(?:text\/)|xml(?:;|$)/i.test(media) ? "string" : "Blob";
    let schema = response.content![media].schema as ClientSchema | undefined;
    if (!schema) return "unknown";
    if (schema.$ref && config.dataFields) {
      const resolved = resolveDocumentRef<ClientSchema>(document, schema);
      schema =
        config.dataFields.map((field) => resolved.properties?.[field]).find(Boolean) || schema;
    }
    return `(${compiler.getType(schema, config.namespace, false)})`;
  });
  return {
    mediaType,
    type: [...new Set(types)].join(" | ") || "unknown",
    responseType:
      types.every((type) => type === "string" || type === "void") && types.includes("string")
        ? "text"
        : types.every((type) => type === "Blob" || type === "void") && types.includes("Blob")
          ? "blob"
          : undefined,
  };
}

function buildServices(
  config: ClientModelBuildConfig,
  document: unknown,
  apiData: TagAPIDataType,
  names: NameAllocator,
  compiler: SchemaCompiler,
  parameters: ParameterCache,
  classNameList: ControllerType[],
): ServiceTemplate[] {
  return Object.keys(apiData)
    .map((tag, index) => {
      // functionName tag 级别防重
      const tmpFunctionRD = new Set<string>();

      const genParams = apiData[tag]
        .map((api) => {
          const newApi = api;
          try {
            const params = parameters.paramsFor(newApi);
            const body = getBodyTemplate(document, config, compiler, newApi.requestBody);
            const response = getResponseTemplate(document, config, compiler, newApi.responses);
            let functionName = names.functionName(newApi);
            if (config.isCamelCase) functionName = camelCase(functionName);
            const baseName = functionName;
            let suffix = 2;
            while (tmpFunctionRD.has(functionName)) functionName = `${baseName}_${suffix++}`;
            tmpFunctionRD.add(functionName);

            let hasPathInterpolation = false;
            let formattedPath = newApi.path
              .split(/(\{[^{}]+\})/g)
              .map((part) => {
                if (!part.startsWith("{") || !part.endsWith("}")) return escapeTemplateText(part);
                const index = (params.path || []).findIndex(
                  (parameter) => parameter.name === part.slice(1, -1),
                );
                hasPathInterpolation = true;
                return "${param" + index + "}";
              })
              .join("");
            if (newApi.extensions && newApi.extensions["x-antTech-description"]) {
              const { extensions } = newApi;
              const { antTechVersion, antTechApiName } = extensions["x-antTech-description"]!;
              if (antTechApiName) {
                formattedPath = escapeTemplateText(antTechApiName);
                hasPathInterpolation = false;
              }
              newApi.antTechVersion = antTechVersion;
            }

            // 为 path 中的 params 添加 alias
            const escapedPathParams = ((params || {}).path || []).map((ele, index) => ({
              ...ele,
              alias: `param${index}`,
            }));

            const finalParams: Record<string, TemplateParameter[]> =
              escapedPathParams && escapedPathParams.length
                ? { ...params, path: escapedPathParams }
                : params;

            const getPrefixPath = () => {
              if (!config.apiPrefix) {
                const server = newApi.servers?.[0];
                const base =
                  server?.url.replace(/\{([^{}]+)\}/g, (_match, name: string) =>
                    String(server.variables?.[name]?.default ?? ""),
                  ) || "";
                return `${escapeTemplateText(base.replace(/\/$/, ""))}${formattedPath}`;
              }
              // 静态 apiPrefix
              const prefix =
                typeof config.apiPrefix === "function"
                  ? `${config.apiPrefix({
                      path: formattedPath,
                      method: newApi.method,
                      namespace: tag,
                      functionName,
                    })}`.trim()
                  : config.apiPrefix.trim();

              if (!prefix) {
                return formattedPath;
              }

              if (
                config.dedupeApiPrefix &&
                (prefix.startsWith("'") || prefix.startsWith('"') || prefix.startsWith("`"))
              ) {
                const finalPrefix = escapeTemplateText(prefix.slice(1, prefix.length - 1));
                if (
                  formattedPath.startsWith(finalPrefix) ||
                  formattedPath.startsWith(`/${finalPrefix}`)
                ) {
                  return formattedPath;
                }
                return `${finalPrefix}${formattedPath}`;
              }
              // prefix 变量
              hasPathInterpolation = true;
              return `$\{${prefix}}${formattedPath}`;
            };
            const path = getPrefixPath();

            return {
              ...newApi,
              functionName,
              typeName: names.typeName(newApi),
              path,
              pathExpression: hasPathInterpolation
                ? `\`${path}\``
                : JSON.stringify(path.replace(/\\([\\`$])/g, "$1")),
              pathInComment: escapeComment(formattedPath.replace(/\*/g, "&#42;")),
              method: newApi.method,
              // 如果 functionName 和 summary 相同，则不显示 summary
              desc: escapeComment(
                (functionName === newApi.summary
                  ? newApi.description
                  : [
                      newApi.summary,
                      newApi.description,
                      (newApi.responses?.default as ResponseObject)?.description
                        ? `返回值: ${(newApi.responses?.default as ResponseObject)?.description}`
                        : "",
                    ]
                      .filter((s) => s)
                      .join(" ")) || "",
              ),
              hasHeader:
                !!params.header || !!(body?.mediaType && body.mediaType !== "multipart/form-data"),
              params: finalParams,
              hasParams: Boolean(Object.keys(finalParams || {}).length),
              options: config.hook?.customOptionsDefaultValue?.(newApi) || {},
              body,
              response,
            };
          } catch (error) {
            // eslint-disable-next-line no-console
            console.error("[openAPI]: Failed to generate service parameters:", error);
            throw error;
          }
        })
        // 排序下，要不每次git都乱了
        .sort((a, b) => a.path.localeCompare(b.path));

      const fileName = replaceDot(tag) || `api${index}`;

      let className = fileName;
      if (config.hook && config.hook.customClassName) {
        className = config.hook.customClassName(tag);
      }
      if (genParams.length) {
        classNameList.push({
          fileName: className,
          controllerName: className,
        });
      }
      return {
        genType: "ts",
        className,
        instanceName: `${fileName[0]?.toLowerCase()}${fileName.substr(1)}`,
        list: genParams,
      };
    })
    .filter((ele) => !!ele?.list?.length);
}

export function buildClientGenerationModel(
  config: ClientModelBuildConfig,
  openAPIData: OpenAPIObject,
): ClientGenerationModel {
  const initialize = config.hook?.afterOpenApiDataInited;
  const hasClientHook =
    typeof initialize === "function" ||
    typeof config.hook?.customFunctionName === "function" ||
    typeof config.hook?.customTypeName === "function" ||
    typeof config.hook?.customOptionsDefaultValue === "function" ||
    typeof config.hook?.customClassName === "function" ||
    typeof config.hook?.customType === "function" ||
    typeof config.hook?.customFileNames === "function";
  const hookDocument = hasClientHook ? structuredClone(openAPIData) : openAPIData;
  const document = normalizeOperations(initialize?.call(config.hook, hookDocument) || hookDocument);
  const { apiData, pathBasePrefix } = indexOperations(config, document);
  const names = new NameAllocator(config, document, apiData, pathBasePrefix);
  const compiler = new SchemaCompiler(config, document, names);
  const parameters = new ParameterCache(document, config.namespace, (schema, namespace) =>
    compiler.getType(schema, namespace),
  );
  const declarations = buildDeclarations(config, document, apiData, names, compiler, parameters);
  const classNameList: ControllerType[] = [];
  const services = buildServices(
    config,
    document,
    apiData,
    names,
    compiler,
    parameters,
    classNameList,
  );
  const interfaceTypeFiles = config.splitDeclare
    ? partitionDeclarations(config, apiData, declarations, names.parameterNames)
    : [buildCombinedInterfaceTypeFile(config, declarations)];
  return { declarations, services, classNameList, interfaceTypeFiles };
}
