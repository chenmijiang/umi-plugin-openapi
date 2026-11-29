import type {
  OperationObject,
  ParameterObject,
  ReferenceObject,
  SchemaObject,
} from "openapi3-ts/oas30";

export interface LegacySchema {
  $ref?: string;
  type?: string;
  format?: string;
  title?: string;
  description?: string;
  required?: string[] | boolean;
  enum?: unknown[];
  items?: LegacySchema | LegacySchema[];
  maxItems?: number;
  schema?: LegacySchema;
  properties?: Record<string, LegacySchema>;
  oneOf?: LegacySchema[];
  anyOf?: LegacySchema[];
  allOf?: LegacySchema[];
  nullable?: boolean;
  readOnly?: boolean;
  writeOnly?: boolean;
  additionalProperties?: boolean | LegacySchema;
}

export interface TemplateProperty {
  name?: string;
  desc?: string;
  type?: string;
  required?: boolean | string[];
  format?: string;
  items?: LegacySchema | LegacySchema[];
  $ref?: string;
}

export interface ResolvedSchema {
  type?: string | LegacySchema;
  props?: TemplateProperty[][];
  parent?: unknown;
  isEnum?: boolean;
}

export interface InterfaceTemplate {
  typeName: string;
  type: string | boolean | LegacySchema;
  parent?: unknown;
  props: TemplateProperty[][];
  isEnum?: boolean;
  nullable?: boolean;
}

export interface BodyTemplate {
  mediaType: string;
  required: boolean;
  type?: string;
  propertiesList?: {
    key: string;
    schema: LegacySchema & { type: string; required: boolean };
  }[];
}

export interface ResponseTemplate {
  mediaType: string;
  type: string;
  responseType?: "text" | "blob";
}

export interface APIDataType extends OperationObject {
  path: string;
  method: string;
  antTechVersion?: string;
  extensions?: {
    "x-antTech-description"?: {
      apiName: string;
      antTechVersion: string;
      productCode: string;
      antTechApiName?: string;
    };
  };
}

export type TagAPIDataType = Record<string, APIDataType[]>;

export interface ControllerType {
  fileName: string;
  controllerName: string;
}

export interface TemplateParameter extends Omit<ParameterObject, "schema"> {
  schema?: SchemaObject | ReferenceObject;
  type?: string;
  alias?: string;
  inputName?: string;
  $ref?: string;
}

export interface OperationTemplate extends APIDataType {
  functionName: string;
  typeName: string;
  pathInComment: string;
  pathExpression: string;
  desc: string;
  hasHeader: boolean;
  params: Record<string, TemplateParameter[]>;
  hasParams: boolean;
  options: Record<string, unknown>;
  body: BodyTemplate | null;
  response: ResponseTemplate;
}

export interface ServiceTemplate {
  genType: string;
  className: string;
  instanceName: string;
  list: OperationTemplate[];
}

export interface InterfaceTypeFile {
  fileName: string;
  interfaceContext: TemplateContexts["interface"];
}

export interface ClientGenerationModel {
  declarations: InterfaceTemplate[];
  services: ServiceTemplate[];
  classNameList: ControllerType[];
  interfaceTypeFiles: InterfaceTypeFile[];
}

export interface TemplateContexts {
  interface: {
    namespace?: string;
    nullable?: boolean;
    list: InterfaceTemplate[];
    typeFileHeader?: string;
    declareType: "type" | "interface";
    equalSymbol: "=" | "";
  };
  serviceController: ServiceTemplate & {
    namespace?: string;
    requestOptionsType?: string;
    requestImportStatement?: string;
  };
  serviceIndex: {
    list: ControllerType[];
  };
}

export type TypescriptFileType = keyof TemplateContexts;
