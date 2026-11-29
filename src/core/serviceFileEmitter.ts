import { readFileSync } from "node:fs";
import { join } from "node:path";

import * as nunjucks from "nunjucks";

import type { ClientEmitConfig } from "./clientConfig";
import type { ClientGenerationModel, TemplateContexts, TypescriptFileType } from "./clientModel";
import type { GeneratedFile } from "./generatedFiles";

export class ServiceFileEmitter {
  private templateEnvironment = new nunjucks.Environment(undefined, { autoescape: false });
  private templates = new Map<TypescriptFileType, nunjucks.Template>();

  constructor(
    private config: ClientEmitConfig,
    private model: ClientGenerationModel,
  ) {}

  emitFiles(): GeneratedFile[] {
    const indexContext: TemplateContexts["serviceIndex"] = {
      list: [...this.model.classNameList].sort((a, b) =>
        a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0,
      ),
    };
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
      files.push(this.genFileFromTemplate(fileName, "interface", interfaceContext));
    }
    for (const { fileName, context } of serviceTasks) {
      files.push(this.genFileFromTemplate(fileName, "serviceController", context));
    }
    files.push(this.genFileFromTemplate("index.ts", "serviceIndex", indexContext));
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
        content: template.render(params),
      };
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(`[openAPI]: Failed to generate ${fileName} from template "${type}"`);
      throw error;
    }
  }

  private getTemplate(type: TypescriptFileType): nunjucks.Template {
    let template = this.templates.get(type);
    if (!template) {
      const source = readFileSync(
        join(this.config.templatesFolder as string, `${type}.njk`),
        "utf8",
      );
      template = new nunjucks.Template(source, this.templateEnvironment);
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
