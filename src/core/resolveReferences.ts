import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { OpenAPIObject } from "openapi3-ts/oas30";

import { decodePointerTokens, getByPointer } from "./jsonPointer";

type ObjectValue = Record<string, unknown>;
type Awaitable<T> = T | Promise<T>;
type ObjectKind =
  | "schema"
  | "pathItem"
  | "operation"
  | "parameter"
  | "header"
  | "requestBody"
  | "response"
  | "mediaType"
  | "encoding"
  | "example"
  | "link"
  | "callback"
  | "securityScheme";

const objectValue = (value: unknown): value is ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const pointerToken = (value: string) => value.replace(/~/g, "~0").replace(/\//g, "~1");
const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const componentKinds: Record<string, ObjectKind> = {
  schemas: "schema",
  responses: "response",
  parameters: "parameter",
  examples: "example",
  requestBodies: "requestBody",
  headers: "header",
  securitySchemes: "securityScheme",
  links: "link",
  callbacks: "callback",
};

const isPromise = <T>(value: Awaitable<T>): value is Promise<T> =>
  typeof value === "object" && value !== null && typeof (value as Promise<T>).then === "function";

function fmap<T, R>(value: Awaitable<T>, next: (value: T) => Awaitable<R>): Awaitable<R> {
  return isPromise(value) ? value.then(next) : next(value);
}

/** Resolve only OAS object positions: examples, defaults and extension payloads are data. */
export async function resolveReferences(
  document: OpenAPIObject,
  schemaPath: string,
  authorization?: string,
  authorizationSource = schemaPath,
): Promise<OpenAPIObject> {
  const rootURL = /^https?:\/\//i.test(schemaPath)
    ? new URL(schemaPath)
    : pathToFileURL(resolve(schemaPath));
  rootURL.hash = "";
  const rootLocation = rootURL.href;
  const rootOrigin = /^https?:\/\//i.test(authorizationSource)
    ? new URL(authorizationSource).origin
    : undefined;
  const documents = new Map<string, Awaitable<unknown>>([[rootLocation, document]]);
  const effectiveLocations = new Map<string, string>();
  const schemaNames = new Map<string, string>();
  const checkedSchemaAliases = new Set<string>();
  const schemas: ObjectValue = { ...document.components?.schemas };
  const occupiedNames = Object.keys(schemas).map((name) =>
    name.replace(/[^a-z0-9]/gi, "").toLowerCase(),
  );
  let schemaNumber = 0;
  const resolvedObjects = new Map<string, ObjectValue>();
  const resolvingObjects = new Set<string>();

  for (const name of Object.keys(schemas)) {
    schemaNames.set(`${rootLocation}#/components/schemas/${pointerToken(name)}`, name);
  }

  function loadDocument(location: string): Awaitable<unknown> {
    const cached = documents.get(location);
    if (cached !== undefined) return cached;
    const url = new URL(location);
    if (url.protocol === "file:") {
      const schema = JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as unknown;
      documents.set(location, schema);
      return schema;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`[openAPI]: Unsupported reference protocol: ${url.protocol}`);
    }
    const pending = (async () => {
      const response = await fetch(url, {
        headers: authorization && url.origin === rootOrigin ? { authorization } : {},
      });
      if (!response.ok) {
        throw new Error(`[openAPI]: Failed to load reference ${location}: HTTP ${response.status}`);
      }
      const schema: unknown = await response.json();
      effectiveLocations.set(location, response.url);
      documents.set(response.url, schema);
      return schema;
    })();
    documents.set(location, pending);
    return pending;
  }

  function targetOf(reference: string, base: string) {
    const url = new URL(reference, base);
    if (/^https?:$/.test(new URL(base).protocol) && url.protocol === "file:") {
      throw new Error(`[openAPI]: Remote documents cannot reference local files: ${reference}`);
    }
    const hash = url.hash.slice(1);
    url.hash = "";
    const location = url.href;
    const tokens = decodePointerTokens(
      hash ? (hash.startsWith("/") ? hash : `/${hash}`) : "",
      reference,
    );
    return fmap(loadDocument(location), (loaded) => {
      const target = getByPointer(loaded, tokens);
      if (tokens.length && target === undefined) {
        throw new Error(`[openAPI]: Unresolved reference: ${reference} in ${base}`);
      }
      const resolved = tokens.length ? target : loaded;
      if (!objectValue(resolved)) {
        throw new Error(`[openAPI]: Reference must resolve to an object: ${reference} in ${base}`);
      }
      const effectiveLocation = effectiveLocations.get(location) || location;
      const key = `${effectiveLocation}#${tokens.length ? `/${tokens.map(pointerToken).join("/")}` : ""}`;
      return { target: resolved, location: effectiveLocation, key };
    });
  }

  function schemaReference(reference: string, base: string): Awaitable<{ $ref: string }> {
    return fmap(targetOf(reference, base), (resolved) => {
      const finish = (current: typeof resolved): Awaitable<{ $ref: string }> => {
        let name = schemaNames.get(current.key);
        if (!name) {
          do {
            name = `OpenAPIExternalReference${++schemaNumber}`;
          } while (occupiedNames.some((existing) => existing.includes(name!.toLowerCase())));
          occupiedNames.push(name.toLowerCase());
          schemaNames.set(current.key, name);
          return fmap(visit(current.target, "schema", current.location), (visited) => {
            schemas[name!] = visited;
            return { $ref: `#/components/schemas/${pointerToken(name!)}` };
          });
        }
        return { $ref: `#/components/schemas/${pointerToken(name)}` };
      };
      if (typeof resolved.target.$ref === "string" && !checkedSchemaAliases.has(resolved.key)) {
        const aliases = new Set<string>();
        const walk = (current: typeof resolved): Awaitable<{ $ref: string }> => {
          if (typeof current.target.$ref !== "string" || checkedSchemaAliases.has(current.key)) {
            for (const alias of aliases) checkedSchemaAliases.add(alias);
            return finish(current);
          }
          if (aliases.has(current.key)) {
            throw new Error(`[openAPI]: Circular schema alias reference: ${reference} in ${base}`);
          }
          aliases.add(current.key);
          return fmap(targetOf(current.target.$ref, current.location), walk);
        };
        return walk(resolved);
      }
      return finish(resolved);
    });
  }

  function inlineReference(
    reference: string,
    kind: ObjectKind,
    base: string,
  ): Awaitable<ObjectValue> {
    return fmap(targetOf(reference, base), (resolved) => {
      const identity = `${kind}:${resolved.key}`;
      const cached = resolvedObjects.get(identity);
      if (cached) return cached;
      if (resolvingObjects.has(identity)) {
        if (kind === "callback") {
          const aliases = new Set<string>();
          const walk = (current: typeof resolved): Awaitable<ObjectValue> => {
            if (typeof current.target.$ref !== "string") {
              return {
                $ref:
                  current.location === rootLocation
                    ? current.key.slice(rootLocation.length)
                    : current.key,
              };
            }
            if (aliases.has(current.key)) {
              throw new Error(
                `[openAPI]: Circular callback alias reference: ${reference} in ${base}`,
              );
            }
            aliases.add(current.key);
            return fmap(targetOf(current.target.$ref, current.location), walk);
          };
          return walk(resolved);
        }
        throw new Error(`[openAPI]: Circular ${kind} reference: ${reference} in ${base}`);
      }
      resolvingObjects.add(identity);
      return fmap(visit(resolved.target, kind, resolved.location), (result) => {
        resolvedObjects.set(identity, result);
        resolvingObjects.delete(identity);
        return result;
      });
    });
  }

  function visitMap(
    value: unknown,
    kind: ObjectKind,
    base: string,
    extensions = false,
  ): Awaitable<unknown> {
    if (!objectValue(value)) return value;
    const result = { ...value };
    const entries = Object.entries(value).filter(([name]) => !extensions || !name.startsWith("x-"));
    const step = (index: number): Awaitable<ObjectValue> => {
      if (index >= entries.length) return result;
      const [name, child] = entries[index]!;
      return fmap(visit(child, kind, base), (visited) => {
        result[name] = visited;
        return step(index + 1);
      });
    };
    return step(0);
  }

  function visit(value: unknown, kind: ObjectKind, base: string): Awaitable<ObjectValue> {
    if (!objectValue(value)) return value as ObjectValue;
    if (typeof value.$ref === "string") {
      if (kind === "schema") return schemaReference(value.$ref, base);
      return fmap(inlineReference(value.$ref, kind, base), (referenced) => {
        if (kind !== "pathItem") return referenced;
        const { $ref: _reference, ...siblings } = value;
        return fmap(visit(siblings, kind, base), (visited) => ({ ...visited, ...referenced }));
      });
    }
    const result = { ...value };
    const source = value;
    const field = (name: string, childKind: ObjectKind): Awaitable<void> => {
      if (source[name] === undefined) return;
      return fmap(visit(source[name], childKind, base), (visited) => {
        result[name] = visited;
      });
    };
    const map = (name: string, childKind: ObjectKind): Awaitable<void> => {
      if (source[name] === undefined) return;
      return fmap(visitMap(source[name], childKind, base), (visited) => {
        result[name] = visited;
      });
    };
    const array = (name: string, childKind: ObjectKind): Awaitable<void> => {
      const entries = source[name];
      if (!Array.isArray(entries)) return;
      const children: unknown[] = [];
      const step = (index: number): Awaitable<void> => {
        if (index >= entries.length) {
          result[name] = children;
          return;
        }
        return fmap(visit(entries[index], childKind, base), (visited) => {
          children.push(visited);
          return step(index + 1);
        });
      };
      return step(0);
    };
    const sequence = (tasks: Array<() => Awaitable<void>>, index = 0): Awaitable<void> => {
      if (index >= tasks.length) return;
      return fmap(tasks[index]!(), () => sequence(tasks, index + 1));
    };

    switch (kind) {
      case "schema":
        return fmap(
          sequence([
            () => map("properties", "schema"),
            () => field("items", "schema"),
            () => field("not", "schema"),
            () =>
              objectValue(value.additionalProperties)
                ? field("additionalProperties", "schema")
                : undefined,
            () => array("allOf", "schema"),
            () => array("anyOf", "schema"),
            () => array("oneOf", "schema"),
            () => {
              if (!(objectValue(value.discriminator) && objectValue(value.discriminator.mapping))) {
                return;
              }
              const mapping = { ...value.discriminator.mapping };
              return fmap(loadDocument(base), (owner) => {
                const ownerSchemas =
                  objectValue(owner) &&
                  objectValue(owner.components) &&
                  objectValue(owner.components.schemas)
                    ? owner.components.schemas
                    : {};
                const names = Object.entries(mapping);
                const rewrite = (index: number): Awaitable<void> => {
                  if (index >= names.length) {
                    result.discriminator = {
                      ...(value.discriminator as ObjectValue),
                      mapping,
                    };
                    return;
                  }
                  const [name, reference] = names[index]!;
                  if (typeof reference !== "string") return rewrite(index + 1);
                  const target = Object.hasOwn(ownerSchemas, reference)
                    ? `#/components/schemas/${pointerToken(reference)}`
                    : reference;
                  return fmap(schemaReference(target, base), (rewritten) => {
                    mapping[name] = rewritten.$ref;
                    return rewrite(index + 1);
                  });
                };
                return rewrite(0);
              });
            },
          ]),
          () => result,
        );
      case "pathItem":
        return fmap(
          sequence([
            ...methods.map((method) => () => field(method, "operation")),
            () => array("parameters", "parameter"),
          ]),
          () => result,
        );
      case "operation":
        return fmap(
          sequence([
            () => array("parameters", "parameter"),
            () => field("requestBody", "requestBody"),
            () => {
              if (value.responses === undefined) return;
              return fmap(visitMap(value.responses, "response", base, true), (visited) => {
                result.responses = visited;
              });
            },
            () => map("callbacks", "callback"),
          ]),
          () => result,
        );
      case "parameter":
      case "header":
        return fmap(
          sequence([
            () => field("schema", "schema"),
            () => map("content", "mediaType"),
            () => map("examples", "example"),
          ]),
          () => result,
        );
      case "requestBody":
        return fmap(map("content", "mediaType"), () => result);
      case "response":
        return fmap(
          sequence([
            () => map("content", "mediaType"),
            () => map("headers", "header"),
            () => map("links", "link"),
          ]),
          () => result,
        );
      case "mediaType":
        return fmap(
          sequence([
            () => field("schema", "schema"),
            () => map("examples", "example"),
            () => map("encoding", "encoding"),
          ]),
          () => result,
        );
      case "encoding":
        return fmap(map("headers", "header"), () => result);
      case "callback":
        return visitMap(value, "pathItem", base, true) as Awaitable<ObjectValue>;
      case "example":
      case "link":
      case "securityScheme":
        return result;
    }
  }

  const components: ObjectValue = { ...document.components };

  const walkComponents = (names: string[], index: number): Awaitable<void> => {
    if (index >= names.length) return;
    const name = names[index]!;
    const kind = componentKinds[name]!;
    if (kind === "schema") {
      const schemaEntries = Object.entries(document.components?.schemas || {});
      const visitSchema = (schemaIndex: number): Awaitable<void> => {
        if (schemaIndex >= schemaEntries.length) return walkComponents(names, index + 1);
        const [schemaName, schema] = schemaEntries[schemaIndex]!;
        return fmap(visit(schema, "schema", rootLocation), (visited) => {
          schemas[schemaName] = visited;
          return visitSchema(schemaIndex + 1);
        });
      };
      return visitSchema(0);
    }
    if (components[name] === undefined) return walkComponents(names, index + 1);
    return fmap(visitMap(components[name], kind, rootLocation), (visited) => {
      components[name] = visited;
      return walkComponents(names, index + 1);
    });
  };

  return Promise.resolve(
    fmap(walkComponents(Object.keys(componentKinds), 0), () =>
      fmap(visitMap(document.paths, "pathItem", rootLocation, true), (paths) => {
        if (Object.keys(schemas).length) components.schemas = schemas;
        return {
          ...document,
          paths,
          ...(Object.keys(components).length ? { components } : {}),
        } as OpenAPIObject;
      }),
    ),
  );
}
