import { readFileSync } from "node:fs";
import { join } from "node:path";

import { discoverTemplatesFolder, type ClientEmitConfig } from "./clientConfig";
import type { ClientGenerationModel, TemplateContexts, TypescriptFileType } from "./clientModel";
import type { GeneratedFile } from "./generatedFiles";
import { printIndexFile, printInterfaceFile, printServiceFile } from "./servicePrinter";
import { renderTemplate } from "./templateEngine";

export class ServiceFileEmitter {
  private templates = new Map<TypescriptFileType, string>();
  private useBundledPrinter: boolean;

  constructor(
    private config: ClientEmitConfig,
    private model: ClientGenerationModel,
  ) {
    this.useBundledPrinter = this.config.templatesFolder === discoverTemplatesFolder();
  }

  emitFiles(): GeneratedFile[] {
    const indexList = [...this.model.classNameList].sort((a, b) =>
      a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0,
    );
    const indexContext: TemplateContexts["serviceIndex"] = { list: indexList };
    const serviceTasks = this.model.services.map((service) => ({
      fileName: getFinalFileName(`${service.className}.ts`),
      context: {
        namespace: this.config.namespace,
        requestOptionsType: this.config.requestOptionsType,
        requestImportStatement: this.config.requestImportStatement,
        ...service,
      } satisfies TemplateContexts["serviceController"],
    }));

    const files: GeneratedFile[] = [];
    for (const { fileName, interfaceContext } of this.model.interfaceTypeFiles) {
      files.push(
        this.useBundledPrinter
          ? { relativePath: fileName, content: printInterfaceFile(interfaceContext) }
          : this.genFileFromTemplate(fileName, "interface", interfaceContext),
      );
    }
    for (const { fileName, context } of serviceTasks) {
      files.push(
        this.useBundledPrinter
          ? { relativePath: fileName, content: printServiceFile(context) }
          : this.genFileFromTemplate(fileName, "serviceController", context),
      );
    }
    files.push(
      this.useBundledPrinter
        ? { relativePath: "index.ts", content: printIndexFile(indexList) }
        : this.genFileFromTemplate("index.ts", "serviceIndex", indexContext),
    );
    return files;
  }

  private genFileFromTemplate<T extends TypescriptFileType>(
    fileName: string,
    type: T,
    params: TemplateContexts[T],
  ): GeneratedFile {
    try {
      const template = this.getTemplate(type);
      return {
        relativePath: fileName,
        content: renderTemplate(template, params as Record<string, unknown>),
      };
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`[openAPI]: Failed to generate ${fileName} from template "${type}"`);
      throw error;
    }
  }

  private getTemplate(type: TypescriptFileType): string {
    let template = this.templates.get(type);
    if (!template) {
      template = readFileSync(join(this.config.templatesFolder as string, `${type}.njk`), "utf8");
      this.templates.set(type, template);
    }
    return template;
  }
}

function getFinalFileName(s: string): string {
  return s.replace(/[-_ ](\w)/g, (_all, letter) => letter.toUpperCase());
}

export function emitClientGenerationFiles(
  model: ClientGenerationModel,
  config: ClientEmitConfig,
): GeneratedFile[] {
  return new ServiceFileEmitter(config, model).emitFiles();
}
