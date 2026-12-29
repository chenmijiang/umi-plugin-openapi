const objectValue = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function decodePointerTokens(pointer: string, reference: string): string[] {
  if (!pointer) return [];
  if (!pointer.startsWith("/")) {
    throw new Error(`[openAPI]: Invalid JSON pointer in reference: ${reference}`);
  }
  return pointer
    .slice(1)
    .split("/")
    .map((token) => {
      if (/~(?:[^01]|$)/.test(token)) {
        throw new Error(`[openAPI]: Invalid JSON pointer token in reference: ${reference}`);
      }
      return decodeURIComponent(token).replace(/~1/g, "/").replace(/~0/g, "~");
    });
}

export function getByPointer(document: unknown, tokens: string[]): unknown {
  let target = document;
  for (const token of tokens) {
    if ((!objectValue(target) && !Array.isArray(target)) || !Object.hasOwn(target, token)) {
      return undefined;
    }
    target = (target as Record<string, unknown>)[token];
  }
  return target;
}

export function pointerFromRef(reference: string): string[] {
  return decodePointerTokens(reference.startsWith("#") ? reference.slice(1) : reference, reference);
}
