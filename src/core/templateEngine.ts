type Context = Record<string, unknown>;

function lookup(context: Context, path: string): unknown {
  const trimmed = path.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed.split(".").reduce<unknown>((current, key) => {
    if (current && typeof current === "object" && key in (current as Context)) {
      return (current as Context)[key];
    }
    return undefined;
  }, context);
}

function applyFilter(value: unknown, filter: string): unknown {
  if (filter === "safe") return value;
  if (filter === "dump") return JSON.stringify(value);
  throw new Error(`[openAPI]: Unsupported template filter: ${filter}`);
}

function renderExpression(expression: string, context: Context): string {
  const parts = expression.split("|").map((part) => part.trim());
  let value = lookup(context, parts[0] || "");
  for (const filter of parts.slice(1)) value = applyFilter(value, filter);
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

function evaluate(condition: string, context: Context): boolean {
  const trimmed = condition.trim();
  if (!trimmed) throw new Error("[openAPI]: Invalid template condition");
  const comparison = trimmed.match(/^(.+?)\s*(===|!==|==|!=)\s*(.+)$/);
  if (comparison) {
    const left = lookup(context, comparison[1]!);
    const right = lookup(context, comparison[3]!);
    return comparison[2] === "==" || comparison[2] === "===" ? left === right : left !== right;
  }
  if (trimmed.startsWith("not ")) return !evaluate(trimmed.slice(4), context);
  const value = lookup(context, trimmed);
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

export function renderTemplate(source: string, context: Context): string {
  return renderBlock(source, context).output;
}

function renderBlock(
  source: string,
  context: Context,
  start = 0,
  stop?: string,
): { output: string; index: number; stopped?: string } {
  let output = "";
  let index = start;
  while (index < source.length) {
    const open = source.indexOf("{", index);
    if (open === -1) {
      output += source.slice(index);
      return { output, index: source.length };
    }
    output += source.slice(index, open);
    if (source.startsWith("{#", open)) {
      const end = source.indexOf("#}", open + 2);
      if (end === -1) throw new Error("[openAPI]: Unclosed template comment");
      index = end + 2;
      continue;
    }
    if (source.startsWith("{{", open)) {
      const trimLeft = source[open + 2] === "-";
      const close = source.indexOf("}}", open + 2);
      if (close === -1) throw new Error("[openAPI]: Unclosed template expression");
      const trimRight = source[close - 1] === "-";
      if (trimLeft) output = output.replace(/\s+$/g, "");
      const expression = source.slice(open + (trimLeft ? 3 : 2), close - (trimRight ? 1 : 0));
      output += renderExpression(expression, context);
      index = close + 2;
      if (trimRight) {
        while (index < source.length && /\s/.test(source[index]!)) index += 1;
      }
      continue;
    }
    if (source.startsWith("{%", open)) {
      const trimLeft = source[open + 2] === "-";
      const close = source.indexOf("%}", open + 2);
      if (close === -1) throw new Error("[openAPI]: Unclosed template tag");
      const trimRight = source[close - 1] === "-";
      if (trimLeft) output = output.replace(/\s+$/g, "");
      const tag = source.slice(open + (trimLeft ? 3 : 2), close - (trimRight ? 1 : 0)).trim();
      index = close + 2;
      if (trimRight) {
        while (index < source.length && /\s/.test(source[index]!)) index += 1;
      }
      if (stop && (tag === stop || tag === "else" || tag.startsWith("else "))) {
        return { output, index, stopped: tag };
      }
      if (tag.startsWith("if ")) {
        const taken = evaluate(tag.slice(3), context);
        const body = renderBlock(source, context, index, "endif");
        if (taken) output += body.output;
        index = body.index;
        if (body.stopped === "else") {
          const otherwise = renderBlock(source, context, index, "endif");
          if (!taken) output += otherwise.output;
          index = otherwise.index;
        }
        continue;
      }
      if (tag.startsWith("for ")) {
        const match = tag.match(/^for\s+([A-Za-z_]\w*)\s+in\s+(.+)$/);
        if (!match) throw new Error(`[openAPI]: Invalid template loop: ${tag}`);
        const items = lookup(context, match[2]!);
        if (!Array.isArray(items)) throw new Error(`[openAPI]: Template loop source is not a list`);
        for (const [itemIndex, item] of items.entries()) {
          const loopContext = {
            ...context,
            [match[1]!]: item,
            loop: { last: itemIndex === items.length - 1, index: itemIndex },
          };
          const body = renderBlock(source, loopContext, index, "endfor");
          output += body.output;
          if (itemIndex === items.length - 1) index = body.index;
        }
        if (!items.length) {
          const body = renderBlock(source, context, index, "endfor");
          index = body.index;
        }
        continue;
      }
      throw new Error(`[openAPI]: Unsupported template tag: ${tag}`);
    }
    output += source[open];
    index = open + 1;
  }
  if (stop) throw new Error(`[openAPI]: Missing template tag ${stop}`);
  return { output, index };
}
