import { createHash } from "crypto";

export function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export const stripDot = (str: string): string => {
  return str.replace(/[-_ .](\w)/g, (_all, letter) => letter.toUpperCase());
};
