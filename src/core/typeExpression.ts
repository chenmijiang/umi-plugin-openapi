export type TypeKeyword =
  | "unknown"
  | "null"
  | "number"
  | "string"
  | "boolean"
  | "Date"
  | "never"
  | "undefined";

/** Data-only TypeScript type shape for client lowering; no OpenAPI or I/O. */
export type TypeExpression =
  | { kind: "keyword"; keyword: TypeKeyword }
  | { kind: "raw"; text: string }
  | { kind: "ref"; namespace: string; name: string }
  | { kind: "enum"; literals: string[] }
  | { kind: "array"; element: TypeExpression }
  | { kind: "tuple"; elements: TypeExpression[] }
  | { kind: "union"; members: TypeExpression[] }
  | { kind: "intersection"; members: TypeExpression[] }
  | { kind: "group"; inner: TypeExpression }
  | { kind: "nullable"; inner: TypeExpression }
  | { kind: "record"; value: TypeExpression }
  | {
      kind: "object";
      properties: Array<{
        key: string;
        type: TypeExpression;
        required: boolean;
        description?: string;
      }>;
      indexSignature?: { types: TypeExpression[] };
    };
