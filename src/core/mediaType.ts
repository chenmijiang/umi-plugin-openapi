import type { ContentObject } from "openapi3-ts/oas30";

export function selectMedia(content: ContentObject = {}): string {
  const keys = Object.keys(content);
  return (
    keys.find((key) => key === "application/json") ||
    keys.find((key) => /\+json(?:;|$)/i.test(key)) ||
    keys[0] ||
    ""
  );
}
