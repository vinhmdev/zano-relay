/**
 * Reads JSON and JSONC (comments, trailing commas) with the place of every value, and changes one entry by editing the
 * text around it, so every other byte of the owner's file (order, comments, indentation) stays as it was (ADR-0007 §9.3).
 */
interface JsonProperty { key: string; keyStart: number; value: JsonNode; commaAt: number | null }
interface JsonNode {
  kind: "object" | "array" | "scalar";
  start: number;
  /** exclusive */
  end: number;
  properties: JsonProperty[];
  items: JsonNode[];
  value: unknown;
}
export interface JsonDocument { root: JsonNode; value: unknown; comments: Array<{ start: number; end: number }> }

interface TextEdit { start: number; end: number; text: string }

const MAX_DEPTH = 200;

class Reader {
  private at = 0;
  readonly comments: Array<{ start: number; end: number }> = [];
  private readonly text: string;
  private readonly isJsonc: boolean;

  constructor(text: string, isJsonc: boolean) {
    this.text = text;
    this.isJsonc = isJsonc;
  }

  document(): JsonNode {
    this.skip();
    const root = this.node(0);
    this.skip();
    if (this.at < this.text.length) this.fail();
    return root;
  }

  private fail(): never {
    throw new SyntaxError(`JSON không hợp lệ ở vị trí ${this.at}`);
  }

  private skip(): void {
    for (;;) {
      while (/[ \t\r\n]/.test(this.text.charAt(this.at))) this.at++;
      const start = this.at;
      if (this.isJsonc && this.text.startsWith("//", start)) {
        while (this.at < this.text.length && this.text[this.at] !== "\n") this.at++;
      } else if (this.isJsonc && this.text.startsWith("/*", start)) {
        const end = this.text.indexOf("*/", start + 2);
        if (end < 0) this.fail();
        this.at = end + 2;
      } else return;
      this.comments.push({ start, end: this.at });
    }
  }

  private node(depth: number): JsonNode {
    if (depth > MAX_DEPTH) this.fail();
    const c = this.text[this.at];
    if (c === "{" || c === "[") return this.container(c === "{", depth);
    const start = this.at;
    const value = this.scalar();
    return { kind: "scalar", start, end: this.at, properties: [], items: [], value };
  }

  private scalar(): unknown {
    const match = /"(?:[^"\\]|\\.)*"|[-+.\w]+/y;
    match.lastIndex = this.at;
    const found = match.exec(this.text)?.[0];
    if (found === undefined) return this.fail();
    let value: unknown;
    try {
      value = JSON.parse(found);
    } catch {
      return this.fail();
    }
    this.at += found.length;
    return value;
  }

  private container(isObject: boolean, depth: number): JsonNode {
    const node: JsonNode = { kind: isObject ? "object" : "array", start: this.at, end: 0, properties: [], items: [], value: null };
    const close = isObject ? "}" : "]";
    this.at++;
    this.skip();
    while (this.text[this.at] !== close) {
      let property: JsonProperty | null = null;
      if (isObject) {
        const keyStart = this.at;
        const key = this.scalar();
        if (typeof key !== "string") this.fail();
        this.skip();
        if (this.text[this.at] !== ":") this.fail();
        this.at++;
        this.skip();
        property = { key, keyStart, value: this.node(depth + 1), commaAt: null };
        node.properties.push(property);
      } else node.items.push(this.node(depth + 1));
      this.skip();
      if (this.text[this.at] === ",") {
        if (property) property.commaAt = this.at;
        this.at++;
        this.skip();
        if (this.text[this.at] === close && !this.isJsonc) this.fail();
      } else if (this.text[this.at] !== close) this.fail();
    }
    this.at++;
    node.end = this.at;
    // fromEntries defines own properties, so a key named __proto__ stays plain data
    node.value = isObject ? Object.fromEntries(node.properties.map((p) => [p.key, p.value.value])) : node.items.map((i) => i.value);
    return node;
  }
}

/** Throws SyntaxError when `text` is not valid JSON (or JSONC when `isJsonc`). */
function parse(text: string, isJsonc: boolean): JsonDocument {
  const reader = new Reader(text, isJsonc);
  const root = reader.document();
  return { root, value: root.value, comments: reader.comments };
}

/** The property named `key`; a key written twice is refused, since apps disagree on which one counts. */
function propertyOf(node: JsonNode, key: string): JsonProperty | undefined {
  const found = node.properties.filter((p) => p.key === key);
  if (found.length > 1) throw new SyntaxError(`Khoá "${key}" xuất hiện hai lần`);
  return found[0];
}

/** `key`, or a name under it, is written twice: the parsed value then shows only the last one. */
function hasRepeatedName(doc: JsonDocument, key: string): boolean {
  const containers = doc.root.properties.filter((p) => p.key === key);
  const names = containers.flatMap((c) => c.value.properties.map((p) => p.key));
  return containers.length > 1 || new Set(names).size < names.length;
}

/** Where `key.name` sits in the text; undefined when it is not there. */
function findEntry(doc: JsonDocument, key: string, name: string): { start: number; end: number } | undefined {
  const container = propertyOf(doc.root, key)?.value;
  const entry = container?.kind === "object" ? propertyOf(container, name) : undefined;
  return entry ? { start: entry.keyStart, end: entry.value.end } : undefined;
}

/** JSON indented by two, with arrays of plain values and one-key objects kept on one line (`"args": ["-y", "…", "mcp"]`). */
function format(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .replace(/\{\n\s+("(?:[^"\\]|\\.)*": "(?:[^"\\]|\\.)*")\n\s*\}/g, "{ $1 }")
    .replace(/\[\n\s+((?:"(?:[^"\\]|\\.)*"|[\w.-]+)(?:,\n\s+(?:"(?:[^"\\]|\\.)*"|[\w.-]+))*)\n\s*\]/g, (_m, items: string) => `[${items.split(/,\n\s+/).join(", ")}]`);
}

/** The blanks at the start of the line holding `at`. */
function indentAt(text: string, at: number): string {
  return /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1, at))?.[0] ?? "";
}

interface Layout { eol: string; unit: string }

function layoutOf(text: string, root: JsonNode): Layout {
  const first = root.properties[0];
  const indent = first && text.slice(root.start, first.keyStart).includes("\n") ? indentAt(text, first.keyStart) : "";
  return { eol: text.includes("\r\n") ? "\r\n" : "\n", unit: indent === "" ? "  " : indent };
}

/** `value` formatted to sit after `"name": ` on a line indented by `indent`. */
function formatAt(value: unknown, indent: string, layout: Layout): string {
  return format(value).split("\n").map((line, i) => {
    const spaces = /^ */.exec(line)?.[0].length ?? 0;
    return i === 0 ? line : indent + layout.unit.repeat(spaces / 2) + line.slice(spaces);
  }).join(layout.eol);
}

/** The edits that add `"key": value` as the last property of `node`. */
function insertEdits(text: string, node: JsonNode, key: string, value: unknown, layout: Layout): TextEdit[] {
  const closeIndent = indentAt(text, node.start);
  const last = node.properties.at(-1);
  const isOneLine = last !== undefined && !text.slice(node.start, last.keyStart).includes("\n");
  const indent = last && !isOneLine ? indentAt(text, last.keyStart) : closeIndent + layout.unit;
  const close = node.end - 1;
  const contentEnd = node.start + 1 + text.slice(node.start + 1, close).trimEnd().length;
  const hasLineBreak = text.slice(contentEnd, close).includes("\n");
  return [
    ...(last && last.commaAt === null ? [{ start: last.value.end, end: last.value.end, text: "," }] : []),
    {
      start: contentEnd, end: hasLineBreak ? contentEnd : close,
      text: `${layout.eol}${indent}${JSON.stringify(key)}: ${formatAt(value, indent, layout)}${hasLineBreak ? "" : layout.eol + closeIndent}`,
    },
  ];
}

/** Apply edits given in text order; they never overlap. */
function applyEdits(text: string, edits: TextEdit[]): string {
  let out = "";
  let from = 0;
  for (const e of edits) {
    out += text.slice(from, e.start) + e.text;
    from = e.end;
  }
  return out + text.slice(from);
}

function objectAt(doc: JsonDocument, key: string): JsonNode | undefined {
  if (doc.root.kind !== "object") throw new SyntaxError("Tệp không phải một đối tượng JSON");
  const container = propertyOf(doc.root, key)?.value;
  if (container && container.kind !== "object") throw new SyntaxError(`Mục "${key}" không phải một đối tượng JSON`);
  return container;
}

/** The text with `key.name` set to `value`; a blank text starts a new file. Nothing else changes. */
function setEntry(text: string, isJsonc: boolean, key: string, name: string, value: unknown): string {
  if (text.trim() === "") return `${format({ [key]: { [name]: value } })}\n`;
  const doc = parse(text, isJsonc);
  const container = objectAt(doc, key);
  const layout = layoutOf(text, doc.root);
  if (!container) return applyEdits(text, insertEdits(text, doc.root, key, { [name]: value }, layout));
  const entry = propertyOf(container, name);
  if (!entry) return applyEdits(text, insertEdits(text, container, name, value, layout));
  return applyEdits(text, [{ start: entry.value.start, end: entry.value.end, text: formatAt(value, indentAt(text, entry.keyStart), layout) }]);
}

/** The text without `key.name`; unchanged when it is not there. */
function removeEntry(text: string, isJsonc: boolean, key: string, name: string): string {
  const doc = parse(text, isJsonc);
  const container = objectAt(doc, key);
  const entry = container && propertyOf(container, name);
  if (!container || !entry) return text;
  const index = container.properties.indexOf(entry);
  const previous = container.properties[index - 1];
  const blanks = /(?:\r?\n)?[ \t]*$/.exec(text.slice(0, entry.keyStart))?.[0].length ?? 0;
  const edits: TextEdit[] = [{ start: entry.keyStart - blanks, end: entry.commaAt === null ? entry.value.end : entry.commaAt + 1, text: "" }];
  // the last one goes: the comma before it goes too (a trailing comma is not JSON)
  if (index === container.properties.length - 1 && previous && previous.commaAt !== null) edits.unshift({ start: previous.commaAt, end: previous.commaAt + 1, text: "" });
  const isOnly = container.properties.length === 1 && !doc.comments.some((c) => c.start > container.start && c.end < container.end);
  return isOnly ? applyEdits(text, [{ start: container.start, end: container.end, text: "{}" }]) : applyEdits(text, edits);
}

/**
 * The same text, line for line, with every value and comment replaced by `…` except inside the ranges `isShown`
 * allows: a diff may quote lines of other servers, and those hold other people's keys (ADR-0007 §9.4).
 */
function mask(text: string, doc: JsonDocument, show: (node: { start: number; end: number; path: string[]; value: unknown }) => string | null): string {
  const edits: TextEdit[] = doc.comments.map((c) => ({ ...c, text: text.slice(c.start, c.end).replace(/[^\r\n]+/g, "/* … */") }));
  const visit = (node: JsonNode, path: string[]): void => {
    if (node.kind === "scalar") {
      const shown = show({ start: node.start, end: node.end, path, value: node.value });
      if (shown !== null) edits.push({ start: node.start, end: node.end, text: shown });
      return;
    }
    for (const p of node.properties) visit(p.value, [...path, p.key]);
    node.items.forEach((item, i) => visit(item, [...path, String(i)]));
  };
  visit(doc.root, []);
  return applyEdits(text, edits.sort((a, b) => a.start - b.start));
}

export const JsoncEditService = { parse, hasRepeatedName, findEntry, format, setEntry, removeEntry, mask } as const;
