import type { OpenAPIObject } from "openapi3-ts/oas30";

import type { GeneratedFile } from "./generatedFiles";
import OpenAPIParserMock, { type MockValue } from "./openAPIParserMock/index";
import { GenerateServiceProps } from "./types";

const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)]!;
const chars = "abcdefghijklmnopqrstuvwxyz";
const digits = "0123456789";
const surnames = ["赵", "钱", "孙", "李", "周", "吴", "郑", "王", "冯", "陈"];
const givenNames = ["伟", "芳", "娜", "敏", "静", "丽", "强", "磊", "军", "洋"];
let increment = 1;

function randomChars(alphabet: string, length: number): string {
  let value = "";
  for (let index = 0; index < length; index += 1) {
    value += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return value;
}

function materializePlaceholder(value: string): MockValue | undefined {
  switch (value) {
    case "@string":
      return randomChars(chars, 8);
    case "@string(16)":
      return randomChars(chars, 16);
    case "@email":
      return `${randomChars(chars, 6)}@example.com`;
    case "@phone":
      return `${pick(["111", "112", "114"])}${randomChars(digits, 8)}`;
    case "@cname":
    case "@username":
      return `${pick(surnames)}${pick(givenNames)}`;
    case "@last":
    case "@name":
      return pick(surnames);
    case "@url":
    case "@href":
      return pick([
        "https://preview.pro.ant.design/dashboard/analysis",
        "https://ant.design",
        "https://procomponents.ant.design/",
        "https://umijs.org/",
        "https://github.com/umijs/dumi",
      ]);
    case "@guid":
      return `${randomChars("abcdef" + digits, 8)}-${randomChars("abcdef" + digits, 4)}-${randomChars("abcdef" + digits, 4)}-${randomChars("abcdef" + digits, 4)}-${randomChars("abcdef" + digits, 12)}`;
    case "@increment":
      return increment++;
    case "@status":
      return pick(["success", "error", "default", "processing", "warning"]);
    case "@authority":
      return pick(["admin", "user", "guest"]);
    case "@label":
      return pick(["程序员", "设计师", "产品经理"]);
    case "@group":
      return pick(["体验技术部", "创新科技组", "前端 6 组"]);
    case "@csentence":
      return `${pick(givenNames)}${pick(givenNames)}${pick(givenNames)}`;
    case "@country":
      return pick(["中国", "美国", "日本", "德国"]);
    case "@county(true)":
      return "浙江省杭州市西湖区";
    case "@province":
      return "浙江省";
    case "@city":
      return "杭州市";
    case "@avatar":
      return "https://gw.alipayobjects.com/zos/rmsportal/KDpgvguMpGfqaHPjicRK.svg";
    case "@datetime":
      return "2024-01-01 00:00:00";
    case "@date":
      return "2024-01-01";
    case "@integer(60, 100)":
      return 60 + Math.floor(Math.random() * 41);
    case "@float(60, 100, 3, 5)":
      return Number((60 + Math.random() * 40).toFixed(3));
    case "@boolean":
      return Math.random() >= 0.5;
    default:
      return undefined;
  }
}

const genMockData = (example: MockValue): MockValue => {
  if (Array.isArray(example)) return example.map(genMockData);
  if (example && typeof example === "object") {
    const result: Record<string, MockValue> = Object.create(null);
    for (const [key, child] of Object.entries(example)) result[key] = genMockData(child);
    return result;
  }
  if (typeof example !== "string") return example;
  return materializePlaceholder(example) ?? example;
};

const genByTemp = ({
  method,
  path,
  status,
  data,
  mockConfig,
}: {
  method: string;
  path: string;
  status: string;
  data: string;
  mockConfig: GenerateServiceProps["mockConfig"];
}): string => {
  const securityPath = path.replace(/\{([^}]+)\}/g, ":$1");
  const routeKey = JSON.stringify(`${method.toUpperCase()} ${securityPath}`);

  if (mockConfig?.msw) {
    return `${routeKey}: ${data}`;
  }

  return `${routeKey}: (req: Request, res: Response) => {
    res.status(${status}).send(${data});
  }`;
};

const genMockFiles = (
  mockFunction: string[],
  mockConfig: GenerateServiceProps["mockConfig"],
): string => {
  return `
// @ts-ignore
${mockConfig?.msw ? "" : "import { Request, Response } from 'express'"}


export default {
${mockFunction.join("\n,")}
    }`;
};
type MockRenderConfig = {
  openAPI: OpenAPIObject;
  mockConfig: GenerateServiceProps["mockConfig"];
};

export const renderMock = ({ openAPI, mockConfig }: MockRenderConfig): GeneratedFile[] => {
  increment = 1;
  const projector = new OpenAPIParserMock(openAPI);
  const scenes = projector.buildMockScenes();
  const mockActionsObj: Record<string, string[]> = Object.create(null);
  for (const scene of scenes) {
    const data = genMockData(scene.sample);
    const serialized = JSON.stringify(data) ?? "undefined";
    const dataExpression = serialized.includes('"__proto__":')
      ? `JSON.parse(${JSON.stringify(serialized)})`
      : serialized;
    if (!mockActionsObj[scene.groupKey]) {
      mockActionsObj[scene.groupKey] = [];
    }
    mockActionsObj[scene.groupKey].push(
      genByTemp({
        method: scene.method,
        path: scene.path,
        status: scene.status,
        data: dataExpression,
        mockConfig,
      }),
    );
  }
  return Object.keys(mockActionsObj).map((file) => ({
    relativePath: `${file}.ts`,
    content: genMockFiles(mockActionsObj[file], mockConfig),
  }));
};
