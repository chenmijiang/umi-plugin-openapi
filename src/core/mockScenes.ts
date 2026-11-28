import type { MockValue } from "./openAPIParserMock/index";
import type { httpMethods } from "./operations";

/** Data-only mock projection for one operation; not an OpenAPI response carrier. */
export type MockScene = {
  path: string;
  method: (typeof httpMethods)[number];
  groupKey: string;
  responseCode: string;
  status: string;
  sample: MockValue;
};
