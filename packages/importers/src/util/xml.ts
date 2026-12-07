// A tiny element tree built with saxes. Namespace prefixes are dropped (gx:Track → Track,
// gpxtpx:hr → hr) because exports use them inconsistently.
import { SaxesParser } from "saxes";
import type { ImportFile } from "../types";
import { openFile } from "./files";

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const local = (n: string): string => n.slice(n.indexOf(":") + 1);

export function parseXmlString(xml: string): XmlNode {
  return parseChunks([xml]);
}

function parseChunks(chunks: Iterable<string>): XmlNode {
  const parser = new SaxesParser();
  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let error: Error | null = null;
  parser.on("error", (e) => {
    error ??= e;
  });
  parser.on("opentag", (t) => {
    const attrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(t.attributes)) attrs[local(k)] = String(v);
    const node: XmlNode = { name: local(t.name), attrs, children: [], text: "" };
    stack[stack.length - 1]!.children.push(node);
    stack.push(node);
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  const onText = (t: string) => {
    const top = stack[stack.length - 1]!;
    if (top !== root) top.text += t;
  };
  parser.on("text", onText);
  parser.on("cdata", onText);
  for (const c of chunks) {
    parser.write(c);
    if (error) throw error;
  }
  parser.close();
  if (error) throw error;
  return root;
}

export async function parseXmlFile(f: ImportFile): Promise<XmlNode> {
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for await (const c of openFile(f)) chunks.push(decoder.decode(c as Buffer, { stream: true }));
  chunks.push(decoder.decode());
  return parseChunks(chunks);
}

export const child = (n: XmlNode | undefined, name: string): XmlNode | undefined =>
  n?.children.find((c) => c.name === name);

export const kids = (n: XmlNode | undefined, name: string): XmlNode[] =>
  n ? n.children.filter((c) => c.name === name) : [];

/** Trimmed text of a direct child (or of the node itself when name is omitted). */
export function textOf(n: XmlNode | undefined, name?: string): string | undefined {
  const t = (name ? child(n, name) : n)?.text.trim();
  return t ? t : undefined;
}

export function numOf(n: XmlNode | undefined, name?: string): number | undefined {
  const t = textOf(n, name);
  const v = t === undefined ? NaN : Number(t);
  return Number.isFinite(v) ? v : undefined;
}

/** Every descendant with this name (depth-first, document order). */
export function descendants(n: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of n.children) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}

/** First descendant with this name. */
export function find(n: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!n) return undefined;
  for (const c of n.children) {
    if (c.name === name) return c;
    const d = find(c, name);
    if (d) return d;
  }
  return undefined;
}
