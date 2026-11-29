import camelCase from "lodash/camelCase";
import numberToWords from "number-to-words";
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

import type { ClientModelBuildConfig } from "./clientConfig";
import type {
  APIDataType,
  BodyTemplate,
  ClientGenerationModel,
  ControllerType,
  InterfaceTemplate,
  LegacySchema,
  ResolvedSchema,
  ResponseTemplate,
  ServiceTemplate,
  InterfaceTypeFile,
  TagAPIDataType,
  TemplateParameter,
  TemplateProperty,
} from "./clientModel";
import { httpMethods, normalizeOperations } from "./operations";
import { compileSchemaType } from "./schemaTypeLowering";
import { stripDot } from "./util";

const reservedWords = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

// 兼容C#泛型的typeLastName取法
function getTypeLastName(typeName: string): string {
  const tempTypeName = typeName || "";

  const childrenTypeName = tempTypeName?.match(/\[\[.+\]\]/g)?.[0];
  if (!childrenTypeName) {
    let publicKeyToken = (tempTypeName.split("PublicKeyToken=")?.[1] ?? "").replace("null", "");
    const firstTempTypeName = tempTypeName.split(",")?.[0] ?? tempTypeName;
    let typeLastName = firstTempTypeName.split("/").pop()!.split(".").pop()!;
    if (typeLastName.endsWith("[]")) {
      typeLastName = typeLastName.substring(0, typeLastName.length - 2) + "Array";
    }
    // 特殊处理C#默认系统类型，不追加publicKeyToken
    const isCsharpSystemType = firstTempTypeName.startsWith("System.");
    if (!publicKeyToken || isCsharpSystemType) {
      return typeLastName;
    }
    return `${typeLastName}_${publicKeyToken}`;
  }
  const currentTypeName = getTypeLastName(tempTypeName.replace(childrenTypeName, ""));
  const childrenTypeNameLastName = getTypeLastName(
    childrenTypeName.substring(2, childrenTypeName.length - 2),
  );
  return `${currentTypeName}_${childrenTypeNameLastName}`;
}

// 类型声明过滤关键字
const resolveTypeName = (typeName: string): string => {
  if (reservedWords.has(typeName)) {
    return `__openAPI__${typeName}`;
  }
  const typeLastName = getTypeLastName(typeName);

  let name = typeLastName
    .replace(/[-_ ](\w)/g, (_all, letter) => letter.toUpperCase())
    .replace(/[^\w^\s^\u4e00-\u9fa5]/gi, "");

  // 保留纯数字和下划线名称的历史前缀，避免生成非法标识符。
  if (name === "_" || /^\d+$/.test(name)) {
    console.log(`[openAPI]: Renamed type "${name}" to "Pinyin_${name}" for a valid identifier`);
    return `Pinyin_${name}`;
  }
  // 前面的解析可能会吧类似"2.0"之类的tag文字解析成首字母带数字的key
  // 后面要是再带点别的字符在生成ts className的时候会由于首字符带数字导致非法变量报错
  // 这里做一个统一处理
  if (/^\d/.test(name)) {
    const firstChar = parseInt(name[0]);
    name = `${numberToWords.toWords(firstChar)}${name.substring(1)}`;
  }

  return name.replace(/ +/g, "");
};

const escapeComment = (text: string): string =>
  text.replace(/\*\//g, "*\\/").replace(/\r\n?|\n/g, "\n * ");

const escapeTemplateText = (text: string): string =>
  text.replace(/[\\`$]/g, (character) => `\\${character}`);
const selectMedia = (content: ContentObject = {}): string => {
  const keys = Object.keys(content);
  return (
    keys.find((key) => key === "application/json") ||
    keys.find((key) => /\+json(?:;|$)/i.test(key)) ||
    keys[0] ||
    ""
  );
};
const DEFAULT_SCHEMA: LegacySchema = {
  type: "object",
  properties: { id: { type: "number" } },
};

const DEFAULT_PATH_PARAM: TemplateParameter = {
  in: "path",
  name: "",
  schema: {
    type: "string",
  },
  required: true,
  type: "string",
};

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
class ClientModelBuilder {
  protected apiData: TagAPIDataType = Object.create(null);

  private schemaNames = new Map<string, string>();
  private parameterNames = new Map<string, string>();
  private namesAllocated = false;
  private pathBasePrefix: string;

  protected config: ClientModelBuildConfig;
  protected openAPIData: OpenAPIObject;

  constructor(config: ClientModelBuildConfig, openAPIData: OpenAPIObject) {
    this.config = config;
    const initialize = this.config.hook?.afterOpenApiDataInited;
    const hasClientHook =
      typeof initialize === "function" ||
      typeof this.config.hook?.customFunctionName === "function" ||
      typeof this.config.hook?.customTypeName === "function" ||
      typeof this.config.hook?.customOptionsDefaultValue === "function" ||
      typeof this.config.hook?.customClassName === "function" ||
      typeof this.config.hook?.customType === "function" ||
      typeof this.config.hook?.customFileNames === "function";
    const hookDocument = hasClientHook ? structuredClone(openAPIData) : openAPIData;
    this.openAPIData = normalizeOperations(
      initialize?.call(this.config.hook, hookDocument) || hookDocument,
    );
    const hookCustomFileNames = this.config.hook?.customFileNames || defaultGetFileTag;
    Object.keys(this.openAPIData.paths || {}).forEach((p) => {
      if (!p.startsWith("/")) return;
      const pathItem = this.openAPIData.paths[p];
      httpMethods.forEach((method) => {
        const operationObject = pathItem[method];
        if (operationObject) {
          operationObject.parameters = operationObject.parameters?.filter((item) => {
            const parameter = this.resolveRefObject<ParameterObject>(item);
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
          const tag = this.config.isCamelCase
            ? camelCase(resolveTypeName(tagString))
            : resolveTypeName(tagString);

          if (!this.apiData[tag]) {
            this.apiData[tag] = [];
          }
          this.apiData[tag].push({
            path: p,
            method,
            ...operationObject,
          });
        });
      });
    });
    this.pathBasePrefix = this.getBasePrefix(
      Object.keys(this.openAPIData.paths || {}).filter((path) => path.startsWith("/")),
    );
  }

  public build(): ClientGenerationModel {
    const declarations = this.getInterfaceTP();
    const classNameList: ControllerType[] = [];
    const services = this.buildServices(classNameList);
    const interfaceTypeFiles = this.config.splitDeclare
      ? this.buildSplitDeclareInterfaceTypeFiles(declarations)
      : [this.buildCombinedInterfaceTypeFile(declarations)];
    return { declarations, services, classNameList, interfaceTypeFiles };
  }

  private buildCombinedInterfaceTypeFile(declarations: InterfaceTemplate[]): InterfaceTypeFile {
    const declareType = this.config.declareType || "type";
    return {
      fileName: "typings.d.ts",
      interfaceContext: {
        namespace: this.config.namespace,
        nullable: this.config.nullable,
        list: declarations,
        typeFileHeader: this.config.typeFileHeader,
        declareType,
        equalSymbol: declareType === "type" ? "=" : "",
      },
    };
  }

  public getFuncationName(data: APIDataType): string {
    return this.config.hook && this.config.hook.customFunctionName
      ? this.config.hook.customFunctionName(data)
      : data.operationId
        ? this.resolveFunctionName(stripDot(data.operationId), data.method)
        : data.method + this.genDefaultFunctionName(data.path, this.pathBasePrefix);
  }

  public getTypeName(data: APIDataType): string {
    this.allocateTypeNames();
    return this.parameterNames.get(JSON.stringify([data.path, data.method]))!;
  }

  private buildServices(classNameList: ControllerType[]): ServiceTemplate[] {
    return Object.keys(this.apiData)
      .map((tag, index) => {
        // functionName tag 级别防重
        const tmpFunctionRD = new Set<string>();

        const genParams = this.apiData[tag]
          .map((api) => {
            const newApi = api;
            try {
              const params = this.getParamsTP(newApi.parameters, newApi.path);
              const body = this.getBodyTP(newApi.requestBody);
              const response = this.getResponseTP(newApi.responses);
              let functionName = this.getFuncationName(newApi);
              if (this.config.isCamelCase) functionName = camelCase(functionName);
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
                if (!this.config.apiPrefix) {
                  const server = newApi.servers?.[0];
                  const base =
                    server?.url.replace(/\{([^{}]+)\}/g, (_match, name: string) =>
                      String(server.variables?.[name]?.default ?? ""),
                    ) || "";
                  return `${escapeTemplateText(base.replace(/\/$/, ""))}${formattedPath}`;
                }
                // 静态 apiPrefix
                const prefix =
                  typeof this.config.apiPrefix === "function"
                    ? `${this.config.apiPrefix({
                        path: formattedPath,
                        method: newApi.method,
                        namespace: tag,
                        functionName,
                      })}`.trim()
                    : this.config.apiPrefix.trim();

                if (!prefix) {
                  return formattedPath;
                }

                if (
                  this.config.dedupeApiPrefix &&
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
                typeName: this.getTypeName(newApi),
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
                  !!params.header ||
                  !!(body?.mediaType && body.mediaType !== "multipart/form-data"),
                params: finalParams,
                hasParams: Boolean(Object.keys(finalParams || {}).length),
                options: this.config.hook?.customOptionsDefaultValue?.(newApi) || {},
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

        const fileName = this.replaceDot(tag) || `api${index}`;

        let className = fileName;
        if (this.config.hook && this.config.hook.customClassName) {
          className = this.config.hook.customClassName(tag);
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

  public getBodyTP(
    requestBody: RequestBodyObject | ReferenceObject | Record<string, never> = {},
  ): BodyTemplate | null {
    const reqBody = this.resolveRefObject<RequestBodyObject>(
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
    const schema = (reqContent[mediaType].schema || {}) as LegacySchema;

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
                type: this.getType(schema.properties[p], this.config.namespace),
                description: this.getDescription(schema.properties[p]),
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
      type: this.getType(schema, this.config.namespace),
    };
  }

  public getResponseTP(responses: ResponsesObject = {}): ResponseTemplate {
    const successes = Object.keys(responses).filter((key) => /^2(?:\d\d|XX)$/i.test(key));
    const keys = successes.length ? successes : responses.default ? ["default"] : [];
    let mediaType = "*/*";
    const types = keys.map((key) => {
      const response = this.resolveRefObject<ResponseObject>(responses[key]);
      const media = selectMedia(response.content);
      if (!media || key === "204") return "void";
      mediaType = media;
      if (!/(?:\/|\+)json(?:;|$)/i.test(media))
        return /^(?:text\/)|xml(?:;|$)/i.test(media) ? "string" : "Blob";
      let schema = response.content![media].schema as LegacySchema | undefined;
      if (!schema) return "unknown";
      if (schema.$ref && this.config.dataFields) {
        const resolved = this.resolveRefObject<LegacySchema>(schema);
        schema =
          this.config.dataFields.map((field) => resolved.properties?.[field]).find(Boolean) ||
          schema;
      }
      return `(${this.getType(schema, this.config.namespace, false)})`;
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

  public getParamsTP(
    parameters: (ParameterObject | ReferenceObject)[] = [],
    path: string | null = null,
  ): Record<string, TemplateParameter[]> {
    return this.collectParameters(parameters, path, (parameter) =>
      this.getType(this.parameterSchema(parameter), this.config.namespace),
    );
  }

  private collectParameters(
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
      const resolved = this.resolveRefObject<TemplateParameter>(parameter);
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

  public getInterfaceTP(): InterfaceTemplate[] {
    const result: InterfaceTemplate[] = [];
    for (const [name, schema] of Object.entries(this.openAPIData.components?.schemas || {})) {
      const schemaObject = schema as LegacySchema;
      const canDeclareEnum =
        this.config.enumStyle === "enum" &&
        schemaObject.enum &&
        !schemaObject.enum.some((value) => typeof value === "boolean" || value === null);

      let resolved: ResolvedSchema;
      if (canDeclareEnum) {
        resolved = this.resolveEnumObject(schemaObject);
      } else {
        const needsPropertyDeclaration =
          this.config.declareType === "interface" || this.config.nullable;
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
          resolved = this.resolveProperties(schemaObject);
        } else {
          resolved = { type: this.getType(schema) };
        }
      }
      result.push({
        typeName: this.schemaTypeName(name),
        type: resolved.type || "unknown",
        props: resolved.props || [],
        isEnum: resolved.isEnum,
      });
    }
    const seen = new Set<string>();
    for (const api of Object.values(this.apiData).flat()) {
      const typeName = this.getTypeName(api);
      if (seen.has(typeName)) continue;
      seen.add(typeName);
      const parameters = Object.values(this.collectParameters(api.parameters, api.path)).flat();
      if (!parameters.length) continue;
      result.push({
        typeName,
        type: "Record<string, unknown>",
        props: [
          parameters.map((p) => ({
            name: p.inputName,
            desc: p.description,
            required: p.required,
            type: this.getType(this.parameterSchema(p)),
          })),
        ],
      });
    }
    return result.sort((a, b) => a.typeName.localeCompare(b.typeName));
  }

  private parameterSchema(parameter: ParameterObject): unknown {
    const media = selectMedia(parameter.content);
    if (media && !/(?:\/|\+)json(?:;|$)/i.test(media)) return { type: "string" };
    return parameter.schema || parameter.content?.[media]?.schema || {};
  }

  private allocateTypeNames(): void {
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
        this.config.hook?.customTypeName?.(operation) || this.getFuncationName(operation);
      this.parameterNames.set(key, unique(resolveTypeName(`${requested}Params`) || "Params"));
    }
  }

  private schemaTypeName(rawName: string): string {
    this.allocateTypeNames();
    return this.schemaNames.get(rawName) || resolveTypeName(rawName) || "Schema";
  }

  private referenceTypeName(schema: LegacySchema): string {
    const token = schema.$ref!.split("/").pop()!;
    return this.schemaTypeName(decodeURIComponent(token).replace(/~1/g, "/").replace(/~0/g, "~"));
  }

  // 获取 TS 类型的属性列表
  getProps(schemaObject: LegacySchema): TemplateProperty[] {
    const requiredPropKeys = Array.isArray(schemaObject.required)
      ? new Set(schemaObject.required)
      : undefined;
    return schemaObject.properties
      ? Object.keys(schemaObject.properties).map((propName) => {
          const schema: LegacySchema =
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

  getType(schemaObject: unknown, namespace?: string, withDescriptions = true): string {
    const describe = (value: LegacySchema) => (withDescriptions ? this.getDescription(value) : "");
    const originGetType = (schema: unknown, targetNamespace = namespace || ""): string =>
      compileSchemaType(schema, {
        namespace: targetNamespace,
        describe,
        refName: (reference) => this.referenceTypeName(reference),
      });
    const hookFunc = this.config.hook?.customType;
    if (hookFunc) {
      const type = hookFunc(schemaObject as SchemaObject | undefined, namespace, originGetType);
      if (typeof type === "string") return type;
    }
    return originGetType(schemaObject);
  }

  private getDescription(schema: LegacySchema): string {
    const seen = new Set<string>();
    let current = schema;
    while (!current.title && !current.description && current.$ref && !seen.has(current.$ref)) {
      seen.add(current.$ref);
      const path = current.$ref.split("/");
      if (path.shift() !== "#") break;
      let resolved: unknown = this.openAPIData;
      for (const key of path) {
        resolved = (resolved as Record<string, unknown> | undefined)?.[
          key.replace(/~1/g, "/").replace(/~0/g, "~")
        ];
      }
      if (!resolved || typeof resolved !== "object") break;
      current = resolved as LegacySchema;
    }
    return escapeComment([current.title, current.description].filter(Boolean).join(" "));
  }

  resolveProperties(schemaObject: LegacySchema): ResolvedSchema {
    return {
      props: [this.getProps(schemaObject)],
    };
  }

  resolveEnumObject(schemaObject: LegacySchema): ResolvedSchema {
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

  // 将地址path路径转为大驼峰
  private genDefaultFunctionName(path: string, pathBasePrefix: string): string {
    // 首字母转大写
    function toUpperFirstLetter(text: string) {
      return text.charAt(0).toUpperCase() + text.slice(1);
    }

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
  // Find the common directory prefix without consuming any path's final segment.
  private getBasePrefix(paths: string[]): string {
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

  private resolveRefObject<T>(refObject: T | ReferenceObject, seen = new Set<string>()): T {
    const reference = refObject as ReferenceObject | undefined;
    if (!reference?.$ref) return refObject as T;
    if (!reference.$ref.startsWith("#/"))
      throw new Error(`[openAPI]: Unresolved reference ${reference.$ref}`);
    if (seen.has(reference.$ref))
      throw new Error(`[openAPI]: Circular reference ${reference.$ref}`);
    seen.add(reference.$ref);
    let value: unknown = this.openAPIData;
    for (const key of reference.$ref.slice(2).split("/")) {
      value = (value as Record<string, unknown> | undefined)?.[
        decodeURIComponent(key).replace(/~1/g, "/").replace(/~0/g, "~")
      ];
    }
    if (!value || typeof value !== "object")
      throw new Error(`[openAPI]: Missing reference ${reference.$ref}`);
    return this.resolveRefObject<T>(value as T, seen);
  }

  private replaceDot(s: string): string {
    return s.replace(/\./g, "_").replace(/[-_ ](\w)/g, (_all, letter) => letter.toUpperCase());
  }

  private resolveFunctionName(functionName: string, methodName: string): string {
    // async 函数名还需要避开严格模式禁止的绑定名称。
    if (
      reservedWords.has(functionName) ||
      functionName === "eval" ||
      functionName === "arguments"
    ) {
      return `${functionName}Using${methodName.toUpperCase()}`;
    }
    return functionName;
  }
  // 按tag分配声明分桶
  private buildSplitDeclareInterfaceTypeFiles(
    declarations: InterfaceTemplate[],
  ): InterfaceTypeFile[] {
    const declareType = this.config.declareType || "type";
    const equalSymbol = declareType === "type" ? "=" : "";
    const tags = Object.keys(this.apiData);
    const owners = new Map<string, number>();
    tags.forEach((tag, index) => {
      for (const api of this.apiData[tag]) {
        const name = this.parameterNames.get(JSON.stringify([api.path, api.method]))!;
        if (!owners.has(name)) owners.set(name, index);
      }
    });
    const lists: InterfaceTemplate[][] = tags.map(() => []);
    for (const declaration of declarations) {
      const index = owners.get(declaration.typeName) ?? tags.length - 1;
      if (index >= 0) lists[index].push(declaration);
    }
    const result: InterfaceTypeFile[] = [];
    tags.forEach((tag, index) => {
      result.push({
        fileName: `types/${this.replaceDot(tag)}.d.ts`,
        interfaceContext: {
          namespace: this.config.namespace,
          nullable: this.config.nullable,
          list: lists[index],
          typeFileHeader: this.config.typeFileHeader,
          declareType,
          equalSymbol,
        },
      });
    });
    if (!tags.length && declarations.length) {
      result.push({
        fileName: "types/common.d.ts",
        interfaceContext: {
          namespace: this.config.namespace,
          list: declarations,
          typeFileHeader: this.config.typeFileHeader,
          declareType: "type",
          equalSymbol: "=",
        },
      });
    }
    return result;
  }
}

export function buildClientGenerationModel(
  config: ClientModelBuildConfig,
  openAPIData: OpenAPIObject,
): ClientGenerationModel {
  return new ClientModelBuilder(config, openAPIData).build();
}
