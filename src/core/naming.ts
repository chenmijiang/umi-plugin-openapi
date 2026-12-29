import numberToWords from "number-to-words";

const reservedWords = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

export function isReservedWord(value: string): boolean {
  return reservedWords.has(value);
}

export function camelCase(value: string): string {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9\u4e00-\u9fa5]+/)
    .filter(Boolean);
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (index === 0) {
        const leadingDigits = lower.match(/^(\d+)([a-z])(.*)$/);
        return leadingDigits
          ? `${leadingDigits[1]}${leadingDigits[2]!.toUpperCase()}${leadingDigits[3]}`
          : lower;
      }
      return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
    })
    .join("");
}

function getTypeLastName(typeName: string): string {
  const tempTypeName = typeName || "";
  const childrenTypeName = tempTypeName?.match(/\[\[.+\]\]/g)?.[0];
  if (!childrenTypeName) {
    const publicKeyToken = (tempTypeName.split("PublicKeyToken=")?.[1] ?? "").replace("null", "");
    const firstTempTypeName = tempTypeName.split(",")?.[0] ?? tempTypeName;
    let typeLastName = firstTempTypeName.split("/").pop()!.split(".").pop()!;
    if (typeLastName.endsWith("[]")) {
      typeLastName = typeLastName.substring(0, typeLastName.length - 2) + "Array";
    }
    const isCsharpSystemType = firstTempTypeName.startsWith("System.");
    if (!publicKeyToken || isCsharpSystemType) {
      return typeLastName;
    }
    return `${typeLastName}_${publicKeyToken}`;
  }
  const currentTypeName = getTypeLastName(tempTypeName.replace(childrenTypeName, ""));
  const childrenTypeNameLastName = getTypeLastName(
    childrenTypeName.substring(2, childrenTypeName.length - 2),
  );
  return `${currentTypeName}_${childrenTypeNameLastName}`;
}

export function resolveTypeName(typeName: string): string {
  if (reservedWords.has(typeName)) {
    return `__openAPI__${typeName}`;
  }
  const typeLastName = getTypeLastName(typeName);
  let name = typeLastName
    .replace(/[-_ ](\w)/g, (_all, letter) => letter.toUpperCase())
    .replace(/[^\w^\s^\u4e00-\u9fa5]/gi, "");
  if (name === "_" || /^\d+$/.test(name)) {
    console.log(`[openAPI]: Renamed type "${name}" to "Pinyin_${name}" for a valid identifier`);
    return `Pinyin_${name}`;
  }
  if (/^\d/.test(name)) {
    const firstChar = parseInt(name[0]!);
    name = `${numberToWords.toWords(firstChar)}${name.substring(1)}`;
  }
  return name.replace(/ +/g, "");
}

export function escapeComment(text: string): string {
  return text.replace(/\*\//g, "*\\/").replace(/\r\n?|\n/g, "\n * ");
}

export function escapeTemplateText(text: string): string {
  return text.replace(/[\\`$]/g, (character) => `\\${character}`);
}

export function replaceDot(value: string): string {
  return value.replace(/\./g, "_").replace(/[-_ ](\w)/g, (_all, letter) => letter.toUpperCase());
}
