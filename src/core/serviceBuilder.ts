import type {
  ContentObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  ResponsesObject,
} from "openapi3-ts/oas30";

import type { ClientModelBuildConfig } from "./clientConfig";
import type {
  BodyTemplate,
  ClientSchema,
  ControllerType,
  ResponseTemplate,
  ServiceTemplate,
  TagAPIDataType,
  TemplateParameter,
} from "./clientModel";
import { resolveDocumentRef } from "./documentRef";
import { selectMedia } from "./mediaType";
import type { NameAllocator } from "./nameAllocator";
import { camelCase, escapeComment, escapeTemplateText } from "./naming";
import type { ParameterCache } from "./parameterCollector";
import type { SchemaCompiler } from "./schemaCompiler";

function replaceDot(s: string): string {
  return s.replace(/\./g, "_").replace(/[-_ ](\w)/g, (_all, letter) => letter.toUpperCase());
}

export function getBodyTemplate(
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

export function getResponseTemplate(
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

export function buildServices(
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
