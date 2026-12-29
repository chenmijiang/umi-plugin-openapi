import type { OpenAPIObject, OperationObject, ParameterObject } from "openapi3-ts/oas30";

import type { ClientModelBuildConfig } from "./clientConfig";
import type { TagAPIDataType } from "./clientModel";
import { resolveDocumentRef } from "./documentRef";
import { camelCase, resolveTypeName } from "./naming";
import { httpMethods } from "./operations";

export function defaultGetFileTag(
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

export function getBasePrefix(paths: string[]): string {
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

export function indexOperations(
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
