import type { OpenAPIObject } from "openapi3-ts/oas30";

import type { ClientModelBuildConfig } from "./clientConfig";
import type {
  ClientSchema,
  InterfaceTemplate,
  InterfaceTypeFile,
  ResolvedSchema,
  TagAPIDataType,
} from "./clientModel";
import type { NameAllocator } from "./nameAllocator";
import type { ParameterCache } from "./parameterCollector";
import { parameterSchema } from "./parameterCollector";
import type { SchemaCompiler } from "./schemaCompiler";

export function buildDeclarations(
  config: ClientModelBuildConfig,
  openAPIData: OpenAPIObject,
  apiData: TagAPIDataType,
  names: NameAllocator,
  compiler: SchemaCompiler,
  parameters: ParameterCache,
): InterfaceTemplate[] {
  const result: InterfaceTemplate[] = [];
  for (const [name, schema] of Object.entries(openAPIData.components?.schemas || {})) {
    const schemaObject = schema as ClientSchema;
    const canDeclareEnum =
      config.enumStyle === "enum" &&
      schemaObject.enum &&
      !schemaObject.enum.some((value) => typeof value === "boolean" || value === null);

    let resolved: ResolvedSchema;
    if (canDeclareEnum) {
      resolved = compiler.resolveEnumObject(schemaObject);
    } else {
      const needsPropertyDeclaration = config.declareType === "interface" || config.nullable;
      const isSimpleObject =
        !schemaObject.$ref &&
        !schemaObject.nullable &&
        !schemaObject.allOf?.length &&
        !schemaObject.oneOf?.length &&
        !schemaObject.anyOf?.length &&
        !schemaObject.enum &&
        schemaObject.additionalProperties === undefined &&
        Object.keys(schemaObject.properties || {}).length > 0 &&
        [undefined, "object"].includes(schemaObject.type);

      if (needsPropertyDeclaration && isSimpleObject) {
        resolved = compiler.resolveProperties(schemaObject);
      } else {
        resolved = { type: compiler.getType(schema) };
      }
    }
    result.push({
      typeName: names.schemaTypeName(name),
      type: resolved.type || "unknown",
      props: resolved.props || [],
      isEnum: resolved.isEnum,
    });
  }
  const seen = new Set<string>();
  for (const api of Object.values(apiData).flat()) {
    const typeName = names.typeName(api);
    if (seen.has(typeName)) continue;
    seen.add(typeName);
    const collected = Object.values(parameters.collectedFor(api)).flat();
    if (!collected.length) continue;
    result.push({
      typeName,
      type: "Record<string, unknown>",
      props: [
        collected.map((p) => ({
          name: p.inputName,
          desc: p.description,
          required: p.required,
          type: compiler.getType(parameterSchema(p)),
        })),
      ],
    });
  }
  return result.sort((a, b) => a.typeName.localeCompare(b.typeName));
}

export function buildCombinedInterfaceTypeFile(
  config: ClientModelBuildConfig,
  declarations: InterfaceTemplate[],
): InterfaceTypeFile {
  const declareType = config.declareType || "type";
  return {
    fileName: "typings.d.ts",
    interfaceContext: {
      namespace: config.namespace,
      nullable: config.nullable,
      list: declarations,
      typeFileHeader: config.typeFileHeader,
      declareType,
      equalSymbol: declareType === "type" ? "=" : "",
    },
  };
}
