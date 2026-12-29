import type { ClientModelBuildConfig } from "./clientConfig";
import type { APIDataType, ClientSchema, TagAPIDataType } from "./clientModel";
import { pointerFromRef } from "./jsonPointer";
import { isReservedWord, resolveTypeName } from "./naming";
import { stripDot } from "./util";

function toUpperFirstLetter(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function genDefaultFunctionName(path: string, pathBasePrefix: string): string {
  return path
    ?.replace(pathBasePrefix, "")
    .split("/")
    .map((str) => {
      /**
       * 兼容错误命名如 /user/:id/:name
       * 因为是typeName，所以直接进行转换
       * */
      let s = resolveTypeName(str);
      if (s.includes("-")) {
        s = s.replace(/(-\w)+/g, (_match: string, p1) => p1?.slice(1).toUpperCase());
      }

      if (s.match(/^{.+}$/gim)) {
        return `By${toUpperFirstLetter(s.slice(1, s.length - 1))}`;
      }
      return toUpperFirstLetter(s);
    })
    .join("");
}

function resolveFunctionName(functionName: string, methodName: string): string {
  // async 函数名还需要避开严格模式禁止的绑定名称。
  if (isReservedWord(functionName) || functionName === "eval" || functionName === "arguments") {
    return `${functionName}Using${methodName.toUpperCase()}`;
  }
  return functionName;
}

export class NameAllocator {
  private schemaNames = new Map<string, string>();
  readonly parameterNames = new Map<string, string>();
  private namesAllocated = false;

  constructor(
    private config: ClientModelBuildConfig,
    private openAPIData: { components?: { schemas?: Record<string, unknown> } },
    private apiData: TagAPIDataType,
    private pathBasePrefix: string,
  ) {}

  functionName(data: APIDataType): string {
    return this.config.hook && this.config.hook.customFunctionName
      ? this.config.hook.customFunctionName(data)
      : data.operationId
        ? resolveFunctionName(stripDot(data.operationId), data.method)
        : data.method + genDefaultFunctionName(data.path, this.pathBasePrefix);
  }

  typeName(data: APIDataType): string {
    this.allocate();
    return this.parameterNames.get(JSON.stringify([data.path, data.method]))!;
  }

  schemaTypeName(rawName: string): string {
    this.allocate();
    return this.schemaNames.get(rawName) || resolveTypeName(rawName) || "Schema";
  }

  referenceTypeName(schema: ClientSchema): string {
    const tokens = pointerFromRef(schema.$ref!);
    return this.schemaTypeName(tokens[tokens.length - 1] || "Schema");
  }

  private allocate(): void {
    if (this.namesAllocated) return;
    this.namesAllocated = true;
    const originals = Object.keys(this.openAPIData.components?.schemas || {}).sort();
    const owners = new Map<string, string>();
    for (const original of originals) {
      const base = resolveTypeName(original) || "Schema";
      if (!owners.has(base) || original === base) owners.set(base, original);
    }
    const used = new Set(owners.keys());
    const unique = (base: string): string => {
      let name = base;
      let suffix = 2;
      while (used.has(name)) name = `${base}${suffix++}`;
      used.add(name);
      return name;
    };
    for (const original of originals) {
      const base = resolveTypeName(original) || "Schema";
      this.schemaNames.set(original, owners.get(base) === original ? base : unique(base));
    }
    const operations = Object.values(this.apiData)
      .flat()
      .sort((a, b) =>
        JSON.stringify([a.path, a.method]).localeCompare(JSON.stringify([b.path, b.method])),
      );
    for (const operation of operations) {
      const key = JSON.stringify([operation.path, operation.method]);
      if (this.parameterNames.has(key)) continue;
      const requested =
        this.config.hook?.customTypeName?.(operation) || this.functionName(operation);
      this.parameterNames.set(key, unique(resolveTypeName(`${requested}Params`) || "Params"));
    }
  }
}
