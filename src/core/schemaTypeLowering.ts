import type { ClientSchema } from "./clientModel";
import { escapeComment } from "./naming";
import type { TypeExpression } from "./typeExpression";
import { printType, typeExpressionEquals } from "./typePrinter";

const numberEnum = ["integer", "long", "float", "double", "number", "int", "int32", "int64"];
const dateEnum = ["Date", "date", "dateTime", "date-time", "datetime"];
const stringEnum = ["string", "email", "password", "url", "byte", "binary"];

export type SchemaTypeLoweringOptions = {
  namespace: string;
  describe?: (schema: ClientSchema) => string;
  refName: (schema: ClientSchema) => string;
};

type LoweringContext = SchemaTypeLoweringOptions & {
  resolveType: (schema: unknown) => TypeExpression;
};

function shouldAppendNullable(schema: ClientSchema | undefined, expr: TypeExpression): boolean {
  return Boolean(
    schema?.nullable &&
    (schema.type || schema.allOf?.length || schema.oneOf?.length || schema.anyOf?.length) &&
    !schema.$ref &&
    (!schema.enum || schema.enum.includes(null)) &&
    !(expr.kind === "keyword" && expr.keyword === "null"),
  );
}

function normalizeRecordValue(expr: TypeExpression): TypeExpression {
  if (expr.kind === "raw" && expr.text === "any") {
    return { kind: "keyword", keyword: "unknown" };
  }
  return expr;
}

function dedupeIndexTypes(types: TypeExpression[]): TypeExpression[] {
  const result: TypeExpression[] = [];
  for (const expr of types) {
    if (result.some((existing) => typeExpressionEquals(existing, expr))) continue;
    result.push(expr);
  }
  return result;
}

export function compileSchemaType(input: unknown, options: SchemaTypeLoweringOptions): string {
  const ctx: LoweringContext = {
    ...options,
    resolveType: (child) => lowerSchemaTypeWithNullable(child, ctx),
  };
  return printType(lowerSchemaTypeWithNullable(input, ctx));
}

function lowerSchemaTypeWithNullable(input: unknown, ctx: LoweringContext): TypeExpression {
  const schema = input as ClientSchema | undefined;
  const expr = lowerNonNullableType(input, ctx);
  if (!schema || !shouldAppendNullable(schema, expr)) {
    return expr;
  }
  return { kind: "nullable", inner: expr };
}

function lowerNonNullableType(input: unknown, ctx: LoweringContext): TypeExpression {
  const schemaObject = input as ClientSchema | undefined;
  if (schemaObject === undefined || schemaObject === null) {
    return { kind: "keyword", keyword: "unknown" };
  }
  if (typeof schemaObject !== "object") {
    return { kind: "raw", text: String(schemaObject) };
  }
  if (schemaObject.$ref) {
    return {
      kind: "ref",
      namespace: ctx.namespace,
      name: ctx.refName(schemaObject),
    };
  }
  const composition = [schemaObject.allOf, schemaObject.oneOf, schemaObject.anyOf];
  if (composition.some((items) => items?.length)) {
    const { allOf, oneOf, anyOf, nullable: _nullable, ...own } = schemaObject;
    if (Array.isArray(own.required) && own.required.length) {
      own.properties = {
        ...Object.fromEntries(own.required.map((key) => [key, {}])),
        ...own.properties,
      };
    }
    const parts: TypeExpression[] = [];
    if (allOf?.length) {
      parts.push(
        ...allOf.map((item) => ({
          kind: "group" as const,
          inner: ctx.resolveType(item),
        })),
      );
    }
    if (oneOf?.length) {
      parts.push({
        kind: "group",
        inner: {
          kind: "union",
          members: oneOf.map((item) => ({
            kind: "group",
            inner: ctx.resolveType(item),
          })),
        },
      });
    }
    if (anyOf?.length) {
      parts.push({
        kind: "group",
        inner: {
          kind: "union",
          members: anyOf.map((item) => ({
            kind: "group",
            inner: ctx.resolveType(item),
          })),
        },
      });
    }
    if (own.type || own.properties || own.additionalProperties !== undefined || own.enum) {
      parts.push({
        kind: "group",
        inner: ctx.resolveType(own),
      });
    }
    const members: TypeExpression[] = [];
    for (const part of parts) {
      if (members.some((existing) => typeExpressionEquals(existing, part))) continue;
      members.push(part);
    }
    return { kind: "intersection", members };
  }

  let type = schemaObject.type;

  if (type === "null") {
    return { kind: "keyword", keyword: "null" };
  }

  if (schemaObject.enum) {
    type = "enum";
  }

  if (numberEnum.includes(type || "")) {
    return { kind: "keyword", keyword: "number" };
  }

  if (dateEnum.includes(type || "")) {
    return { kind: "keyword", keyword: "Date" };
  }

  if (stringEnum.includes(type || "")) {
    return { kind: "keyword", keyword: "string" };
  }

  if (type === "boolean") {
    return { kind: "keyword", keyword: "boolean" };
  }

  if (type === "array") {
    if (schemaObject.maxItems === 0) {
      return { kind: "tuple", elements: [] };
    }
    let { items } = schemaObject;
    if (schemaObject.schema) {
      items = schemaObject.schema.items;
    }

    if (Array.isArray(items)) {
      return {
        kind: "tuple",
        elements: items.map((subType) => ctx.resolveType(subType.schema || subType)),
      };
    }
    return {
      kind: "array",
      element: ctx.resolveType(items),
    };
  }

  if (type === "enum") {
    if (!Array.isArray(schemaObject.enum)) {
      return { kind: "keyword", keyword: "string" };
    }
    return {
      kind: "enum",
      literals: Array.from(new Set(schemaObject.enum.map((value) => JSON.stringify(value)))),
    };
  }

  if (
    schemaObject.type === "object" ||
    schemaObject.properties ||
    schemaObject.additionalProperties !== undefined
  ) {
    const additional = schemaObject.additionalProperties;
    const dictionaryValue =
      additional && typeof additional === "object"
        ? normalizeRecordValue(ctx.resolveType(additional))
        : { kind: "keyword" as const, keyword: "unknown" as const };
    const properties = schemaObject.properties || {};
    const propertyKeys = Object.keys(properties);
    if (!propertyKeys.length) {
      const value: TypeExpression =
        additional === false ? { kind: "keyword", keyword: "never" } : dictionaryValue;
      return { kind: "record", value };
    }
    const requiredKeys = Array.isArray(schemaObject.required)
      ? new Set(schemaObject.required)
      : undefined;
    const propertyTypes = additional
      ? propertyKeys.map((key) => ctx.resolveType(properties[key]))
      : undefined;
    let indexSignature: { types: TypeExpression[] } | undefined;
    if (propertyTypes) {
      const hasOptional = propertyKeys.some(
        (key) => !requiredKeys?.has(key) || properties[key].readOnly || properties[key].writeOnly,
      );
      const indexTypes = dedupeIndexTypes([
        dictionaryValue,
        ...propertyTypes,
        ...(hasOptional
          ? [{ kind: "keyword", keyword: "undefined" } satisfies TypeExpression]
          : []),
      ]);
      indexSignature = { types: indexTypes };
    }
    return {
      kind: "object",
      properties: propertyKeys.map((key, index) => {
        let required = schemaObject.required === true || !!requiredKeys?.has(key);
        if (schemaObject.properties?.[key]?.readOnly || schemaObject.properties?.[key]?.writeOnly) {
          required = false;
        }
        const property = properties[key];
        const description = ctx.describe
          ? ctx.describe(property)
          : escapeComment([property.title, property.description].filter(Boolean).join(" "));
        const propertyExpr = propertyTypes ? propertyTypes[index] : ctx.resolveType(property);
        return {
          key,
          type: propertyExpr,
          required,
          description: description || undefined,
        };
      }),
      indexSignature,
    };
  }

  return { kind: "keyword", keyword: "unknown" };
}
