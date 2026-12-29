import type { OpenAPIObject } from "openapi3-ts/oas30";

import type { ClientModelBuildConfig } from "./clientConfig";
import type { ClientGenerationModel, ControllerType } from "./clientModel";
import { buildCombinedInterfaceTypeFile, buildDeclarations } from "./declarationBuilder";
import { partitionDeclarations } from "./declarationPartitioner";
import { NameAllocator } from "./nameAllocator";
import { indexOperations } from "./operationIndex";
import { normalizeOperations } from "./operations";
import { ParameterCache } from "./parameterCollector";
import { SchemaCompiler } from "./schemaCompiler";
import { buildServices } from "./serviceBuilder";

export function buildClientGenerationModel(
  config: ClientModelBuildConfig,
  openAPIData: OpenAPIObject,
): ClientGenerationModel {
  const initialize = config.hook?.afterOpenApiDataInited;
  const hasClientHook =
    typeof initialize === "function" ||
    typeof config.hook?.customFunctionName === "function" ||
    typeof config.hook?.customTypeName === "function" ||
    typeof config.hook?.customOptionsDefaultValue === "function" ||
    typeof config.hook?.customClassName === "function" ||
    typeof config.hook?.customType === "function" ||
    typeof config.hook?.customFileNames === "function";
  const hookDocument = hasClientHook ? structuredClone(openAPIData) : openAPIData;
  const document = normalizeOperations(initialize?.call(config.hook, hookDocument) || hookDocument);
  const { apiData, pathBasePrefix } = indexOperations(config, document);
  const names = new NameAllocator(config, document, apiData, pathBasePrefix);
  const compiler = new SchemaCompiler(config, document, names);
  const parameters = new ParameterCache(document, config.namespace, (schema, namespace) =>
    compiler.getType(schema, namespace),
  );
  const declarations = buildDeclarations(config, document, apiData, names, compiler, parameters);
  const classNameList: ControllerType[] = [];
  const services = buildServices(
    config,
    document,
    apiData,
    names,
    compiler,
    parameters,
    classNameList,
  );
  const interfaceTypeFiles = config.splitDeclare
    ? partitionDeclarations(config, apiData, declarations, names.parameterNames)
    : [buildCombinedInterfaceTypeFile(config, declarations)];
  return { declarations, services, classNameList, interfaceTypeFiles };
}
