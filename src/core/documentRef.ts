import type { ReferenceObject } from "openapi3-ts/oas30";

import { getByPointer, pointerFromRef } from "./jsonPointer";

export type LocalRefMessages = {
  unresolved: (ref: string) => string;
  circular: (ref: string) => string;
  missing: (ref: string) => string;
  invalid?: (ref: string) => string;
  rejectArrays?: boolean;
};

const documentRefMessages: LocalRefMessages = {
  unresolved: (ref) => `[openAPI]: Unresolved reference ${ref}`,
  circular: (ref) => `[openAPI]: Circular reference ${ref}`,
  missing: (ref) => `[openAPI]: Missing reference ${ref}`,
};

export function followLocalRef<T>(
  document: unknown,
  refObject: T | ReferenceObject,
  messages: LocalRefMessages = documentRefMessages,
  seen = new Set<string>(),
): T {
  const reference = refObject as ReferenceObject | undefined;
  if (!reference?.$ref) return refObject as T;
  if (!reference.$ref.startsWith("#/")) throw new Error(messages.unresolved(reference.$ref));
  if (seen.has(reference.$ref)) throw new Error(messages.circular(reference.$ref));
  seen.add(reference.$ref);
  const value = getByPointer(document, pointerFromRef(reference.$ref));
  if (value === undefined || value === null || typeof value !== "object")
    throw new Error(messages.missing(reference.$ref));
  if (messages.rejectArrays && Array.isArray(value))
    throw new Error((messages.invalid ?? messages.missing)(reference.$ref));
  return followLocalRef<T>(document, value as T, messages, seen);
}

export function resolveDocumentRef<T>(
  document: unknown,
  refObject: T | ReferenceObject,
  seen = new Set<string>(),
): T {
  return followLocalRef(document, refObject, documentRefMessages, seen);
}
