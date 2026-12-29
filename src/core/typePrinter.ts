import type { TypeExpression } from "./typeExpression";

function textContainsListSeparator(text: string): boolean {
  return / [|&] /.test(text);
}

/** Legacy `/ [|&] /` compatibility: structural recursion plus text-leaf checks. */
export function printedFormContainsListSeparator(expr: TypeExpression): boolean {
  switch (expr.kind) {
    case "union":
      return (
        expr.members.length >= 2 ||
        expr.members.some((member) => printedFormContainsListSeparator(member))
      );
    case "intersection":
      return (
        expr.members.length >= 2 ||
        expr.members.some((member) => printedFormContainsListSeparator(member))
      );
    case "enum":
      return (
        expr.literals.length >= 2 ||
        expr.literals.some((literal) => textContainsListSeparator(literal))
      );
    case "nullable":
      return true;
    case "group":
      return printedFormContainsListSeparator(expr.inner);
    case "array":
      return printedFormContainsListSeparator(expr.element);
    case "tuple":
      return expr.elements.some((element) => printedFormContainsListSeparator(element));
    case "record":
      return printedFormContainsListSeparator(expr.value);
    case "object": {
      if (expr.indexSignature) {
        if (expr.indexSignature.types.length >= 2) return true;
        if (expr.indexSignature.types.some((type) => printedFormContainsListSeparator(type))) {
          return true;
        }
      }
      return expr.properties.some(
        (property) =>
          printedFormContainsListSeparator(property.type) ||
          textContainsListSeparator(property.key) ||
          (property.description ? textContainsListSeparator(property.description) : false),
      );
    }
    case "ref":
      return textContainsListSeparator(expr.namespace) || textContainsListSeparator(expr.name);
    case "raw":
      return textContainsListSeparator(expr.text);
    case "keyword":
      return false;
    default: {
      const _exhaustive: never = expr;
      return _exhaustive;
    }
  }
}

export function typeExpressionEquals(left: TypeExpression, right: TypeExpression): boolean {
  if (left === right) return true;
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case "keyword":
      return left.keyword === (right as typeof left).keyword;
    case "raw":
      return left.text === (right as typeof left).text;
    case "ref":
      return (
        left.namespace === (right as typeof left).namespace &&
        left.name === (right as typeof left).name
      );
    case "enum":
      return (
        left.literals.length === (right as typeof left).literals.length &&
        left.literals.every((literal, index) => literal === (right as typeof left).literals[index])
      );
    case "array":
      return typeExpressionEquals(left.element, (right as typeof left).element);
    case "tuple":
      return (
        left.elements.length === (right as typeof left).elements.length &&
        left.elements.every((element, index) =>
          typeExpressionEquals(element, (right as typeof left).elements[index]!),
        )
      );
    case "union":
    case "intersection":
      return (
        left.members.length === (right as typeof left).members.length &&
        left.members.every((member, index) =>
          typeExpressionEquals(member, (right as typeof left).members[index]!),
        )
      );
    case "group":
    case "nullable":
      return typeExpressionEquals(left.inner, (right as typeof left).inner);
    case "record":
      return typeExpressionEquals(left.value, (right as typeof left).value);
    case "object": {
      const other = right as typeof left;
      if (left.properties.length !== other.properties.length) return false;
      if (Boolean(left.indexSignature) !== Boolean(other.indexSignature)) return false;
      if (
        left.indexSignature &&
        other.indexSignature &&
        (left.indexSignature.types.length !== other.indexSignature.types.length ||
          left.indexSignature.types.some(
            (type, index) => !typeExpressionEquals(type, other.indexSignature!.types[index]!),
          ))
      ) {
        return false;
      }
      return left.properties.every((property, index) => {
        const candidate = other.properties[index]!;
        return (
          property.key === candidate.key &&
          property.required === candidate.required &&
          property.description === candidate.description &&
          typeExpressionEquals(property.type, candidate.type)
        );
      });
    }
    default: {
      const _exhaustive: never = left;
      return _exhaustive;
    }
  }
}

export function printType(expression: TypeExpression): string {
  switch (expression.kind) {
    case "keyword":
      return expression.keyword;
    case "raw":
      return expression.text;
    case "ref": {
      return [expression.namespace, expression.name].filter(Boolean).join(".");
    }
    case "enum":
      return expression.literals.join(" | ");
    case "array": {
      const inner = printType(expression.element);
      return printedFormContainsListSeparator(expression.element) ? `(${inner})[]` : `${inner}[]`;
    }
    case "tuple":
      return `[${expression.elements.map(printType).join(",")}]`;
    case "union":
      return expression.members.map(printType).join(" | ");
    case "intersection":
      return expression.members.map(printType).join(" & ");
    case "group":
      return `(${printType(expression.inner)})`;
    case "nullable":
      return `(${printType(expression.inner)}) | null`;
    case "record":
      return `Record<string, ${printType(expression.value)}>`;
    case "object": {
      const body = expression.properties
        .map((property) => {
          const propertyType = printType(property.type);
          const description = property.description ? `/** ${property.description} */\n` : "";
          return `${description}${JSON.stringify(property.key)}${
            property.required ? "" : "?"
          }: ${propertyType};\n`;
        })
        .join("");
      const index = expression.indexSignature
        ? `[key: string]: ${expression.indexSignature.types.map(printType).join(" | ")}; `
        : "";
      return `{\n${body}${index}}`;
    }
    default: {
      const _exhaustive: never = expression;
      return _exhaustive;
    }
  }
}
