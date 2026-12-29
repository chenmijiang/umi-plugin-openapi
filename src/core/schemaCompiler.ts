import type { SchemaObject } from "openapi3-ts/oas30";

import type { ClientModelBuildConfig } from "./clientConfig";
import type { ClientSchema, ResolvedSchema, TemplateProperty } from "./clientModel";
import { getByPointer, pointerFromRef } from "./jsonPointer";
import type { NameAllocator } from "./nameAllocator";
import { escapeComment } from "./naming";
import { compileSchemaType } from "./schemaTypeLowering";

const DEFAULT_SCHEMA: ClientSchema = {
  type: "object",
  properties: { id: { type: "number" } },
};

export class SchemaCompiler {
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
