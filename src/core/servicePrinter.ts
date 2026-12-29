import type {
  ControllerType,
  InterfaceTemplate,
  OperationTemplate,
  TemplateContexts,
} from "./clientModel";

function dump(value: unknown): string {
  return JSON.stringify(value);
}

export function printInterfaceFile(context: TemplateContexts["interface"]): string {
  const header = context.typeFileHeader ? `${context.typeFileHeader}\n` : "";
  const body = context.list.map((type) => printDeclaration(type, context)).join("");
  return `${header}declare namespace ${context.namespace ?? ""} {\n  ${body || "\n"}}\n`;
}

function printDeclaration(type: InterfaceTemplate, context: TemplateContexts["interface"]): string {
  if (type.props.length) {
    const keyword = type.isEnum
      ? `        enum ${type.typeName} \n`
      : `        ${context.nullable ? "type" : context.declareType} ${type.typeName} ${
          context.nullable ? "=" : context.equalSymbol
        }\n`;
    const props = type.props
      .map((prop, index) => {
        const block = printPropBlock(prop, Boolean(context.nullable));
        return `${block}${index === type.props.length - 1 ? "" : " & "}`;
      })
      .join("");
    return `${keyword}${props}${context.nullable ? " | null" : ""}\n      \n`;
  }
  if (type.isEnum) {
    return `        enum ${type.typeName} ${typeof type.type === "string" ? type.type : "unknown"};\n      \n`;
  }
  return `        type ${type.typeName} = ${typeof type.type === "string" ? type.type : "unknown"};\n      \n`;
}

function printPropBlock(prop: InterfaceTemplate["props"][number], nullable: boolean): string {
  const wrap = prop.length > 1 || (prop.length === 1 && (!prop[0]?.$ref || Boolean(prop[0]?.name)));
  const open = wrap ? "          {\n" : "";
  const close = wrap ? "          }\n" : prop.length === 0 ? "          {}\n" : "";
  const lines = prop
    .map((property) => {
      const desc = property.desc ? `              /** ${property.desc} */\n` : "";
      if (property.$ref && !property.name) {
        return `${desc}${property.$ref ? `              // ${property.$ref}\n` : ""}${property.type}\n`;
      }
      if (nullable) {
        return `${desc}                ${dump(property.name)}: ${property.type}${
          property.required ? "" : " | null"
        };\n`;
      }
      return `${desc}                ${dump(property.name)}${property.required ? "" : "?"}: ${property.type};\n`;
    })
    .join("");
  return `${open}${lines}${close}`;
}

export function printServiceFile(context: TemplateContexts["serviceController"]): string {
  const functions = context.list.map((api) => printOperation(api, context)).join("\n");
  return `${context.requestImportStatement}\n\n${functions}`;
}

function printOperation(
  api: OperationTemplate,
  context: TemplateContexts["serviceController"],
): string {
  const desc = api.desc || "此处后端没有提供注释";
  const lines: string[] = [
    `/** ${desc} ${api.method.toUpperCase()} ${api.pathInComment} */`,
    `export async function ${api.functionName}(`,
  ];
  if (api.params && api.hasParams) {
    lines.push("  params");
    if (context.genType === "ts")
      lines[lines.length - 1] += `: ${context.namespace}.${api.typeName}`;
    if (api.body) lines[lines.length - 1] += ",";
  }
  if (api.body) {
    lines.push(`  body${api.body.required ? "" : "?"}`);
    if (context.genType === "ts") lines[lines.length - 1] += `: ${printBodyType(api)}`;
  }
  if (api.body || (api.params && api.hasParams)) lines.push(",");
  else lines.push("");
  lines.push(`  options ${context.genType === "ts" ? `?: ${context.requestOptionsType}` : ""}`);
  lines.push(") {");
  for (const parameter of api.params.path || []) {
    lines.push(
      `  const ${parameter.alias} = params[${dump(parameter.inputName || parameter.name)}];`,
    );
  }
  if (api.params.cookie) {
    lines.push("  const cookies = [");
    for (const cookie of api.params.cookie) {
      const access = `params[${dump(cookie.inputName || cookie.name)}]`;
      lines.push(`    ${access} == null ? '' : ${dump(`${cookie.name}=`)} + ${access},`);
    }
    lines.push("    ].filter(Boolean).join('; ');");
  }
  lines.push(
    `  return request${context.genType === "ts" ? `<${api.response.type}>` : ""}(${api.pathExpression}, {`,
  );
  lines.push(`    method: '${api.method.toUpperCase()}',`);
  if (api.response.responseType) {
    lines.push(`    responseType: '${api.response.responseType}',`);
  }
  if (api.hasHeader || api.params.cookie) {
    lines.push("    headers: {");
    if (api.body?.mediaType && api.body.mediaType !== "multipart/form-data") {
      lines.push(`      'Content-Type': ${dump(api.body.mediaType)},`);
    }
    for (const header of api.params.header || []) {
      lines.push(`      [${dump(header.name)}]: params[${dump(header.inputName || header.name)}],`);
    }
    if (api.params.cookie) {
      lines.push("      ...(cookies ? { Cookie: cookies } : {}),");
    }
    lines.push("    },");
  }
  if (api.params.query) {
    lines.push("    params: {");
    for (const parameter of api.params.query) {
      const access = `params[${dump(parameter.inputName || parameter.name)}]`;
      const value =
        parameter.schema &&
        typeof parameter.schema === "object" &&
        "default" in parameter.schema &&
        parameter.schema.default !== undefined
          ? `Object.prototype.hasOwnProperty.call(params, ${dump(parameter.inputName || parameter.name)}) ? ${access} : ${dump(parameter.schema.default)}`
          : access;
      lines.push(`      [${dump(parameter.name)}]: ${value},`);
    }
    lines.push("    },");
  }
  if (api.body) lines.push("    data: body,");
  lines.push(`    ...(options || ${dump(api.options)}),`);
  lines.push("  });");
  lines.push("}");
  lines.push("");
  return `${lines.join("\n")}\n`;
}

function printBodyType(api: OperationTemplate): string {
  if (!api.body?.propertiesList) return api.body?.type || "unknown";
  const props = api.body.propertiesList
    .map((property) => {
      const desc = property.schema.description ? `\n    /** ${property.schema.description} */` : "";
      return `${desc}\n    ${property.key}${property.schema.required ? "" : "?"}: ${property.schema.type},`;
    })
    .join("");
  return `{${props}\n  }`;
}

export function printIndexFile(list: ControllerType[]): string {
  const imports = list
    .map((api) => `import * as ${api.controllerName} from './${api.fileName}'\n`)
    .join("");
  const entries = list.map((api) => `  ${api.controllerName},\n`).join("");
  return `${imports}export default {\n${entries}  }\n`;
}
