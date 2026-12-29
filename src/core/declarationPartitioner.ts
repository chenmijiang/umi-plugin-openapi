import type { ClientModelBuildConfig } from "./clientConfig";
import type {
  APIDataType,
  InterfaceTemplate,
  InterfaceTypeFile,
  TagAPIDataType,
} from "./clientModel";

function replaceDot(value: string): string {
  return value.replace(/\./g, "_").replace(/[-_ ](\w)/g, (_all, letter) => letter.toUpperCase());
}

export function partitionDeclarations(
  config: ClientModelBuildConfig,
  apiData: TagAPIDataType,
  declarations: InterfaceTemplate[],
  parameterNames: Map<string, string>,
): InterfaceTypeFile[] {
  const declareType = config.declareType || "type";
  const equalSymbol = declareType === "type" ? "=" : "";
  const tags = Object.keys(apiData);
  const owners = new Map<string, number>();
  tags.forEach((tag, index) => {
    for (const api of apiData[tag] as APIDataType[]) {
      const name = parameterNames.get(JSON.stringify([api.path, api.method]))!;
      if (!owners.has(name)) owners.set(name, index);
    }
  });
  const lists: InterfaceTemplate[][] = tags.map(() => []);
  for (const declaration of declarations) {
    const index = owners.get(declaration.typeName) ?? tags.length - 1;
    if (index >= 0) lists[index]!.push(declaration);
  }
  const result: InterfaceTypeFile[] = [];
  tags.forEach((tag, index) => {
    result.push({
      fileName: `types/${replaceDot(tag)}.d.ts`,
      interfaceContext: {
        namespace: config.namespace,
        nullable: config.nullable,
        list: lists[index]!,
        typeFileHeader: config.typeFileHeader,
        declareType,
        equalSymbol,
      },
    });
  });
  if (!tags.length && declarations.length) {
    result.push({
      fileName: "types/common.d.ts",
      interfaceContext: {
        namespace: config.namespace,
        list: declarations,
        typeFileHeader: config.typeFileHeader,
        declareType: "type",
        equalSymbol: "=",
      },
    });
  }
  return result;
}
