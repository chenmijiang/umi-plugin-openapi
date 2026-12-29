import type { OpenAPIObject, OperationObject, ParameterObject } from "openapi3-ts/oas30";

import { followLocalRef } from "./documentRef";

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object";

export const httpMethods = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
] as const;

export function isOperationObject(value: unknown): value is OperationObject {
  return isObject(value) && isObject(value.responses);
}

export function resolveLocalRef<T extends object>(document: unknown, value: T): T {
  return followLocalRef(document, value, {
    unresolved: (ref) => `[openAPI]: Only local JSON pointer refs are supported: ${ref}`,
    circular: (ref) => `[openAPI]: Cyclic ref: ${ref}`,
    missing: (ref) => `[openAPI]: Missing ref: ${ref}`,
    invalid: (ref) => `[openAPI]: Invalid ref target: ${ref}`,
    rejectArrays: true,
  });
}

/** Share operation inheritance without interpreting schemas, media, or response selection. */
export function normalizeOperations(document: OpenAPIObject): OpenAPIObject {
  const paths = { ...document.paths };
  for (const path of Object.keys(paths).filter((key) => key.startsWith("/"))) {
    const original = paths[path];
    const resolved = resolveLocalRef(document, original);
    const pathItem = { ...original, ...resolved };
    delete pathItem.$ref;
    paths[path] = pathItem;
    const inherited = (pathItem.parameters || []).map(
      (parameter) => ({ ...resolveLocalRef(document, parameter) }) as ParameterObject,
    );
    if (pathItem.parameters) pathItem.parameters = inherited;
    for (const method of httpMethods) {
      const value = pathItem[method];
      if (!value || typeof value !== "object") continue;
      const operation = resolveLocalRef(document, value);
      if (!isOperationObject(operation)) continue;
      const parameters = new Map<string, ParameterObject>();
      for (const parameter of [...inherited, ...(operation.parameters || [])]) {
        const resolvedParameter = resolveLocalRef(document, parameter) as ParameterObject;
        parameters.set(`${resolvedParameter.in}:${resolvedParameter.name}`, {
          ...resolvedParameter,
        });
      }
      pathItem[method] = {
        ...operation,
        parameters: [...parameters.values()],
        servers: operation.servers ?? pathItem.servers ?? document.servers,
      };
    }
  }
  return { ...document, paths };
}
