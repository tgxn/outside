// Light shape checks for ordinary CRUD bodies. Not zod on purpose: our own clients send these,
// and DB constraints are the real guard (docs/adr/0013-validation-at-edges.md). These only stop
// wrong types from turning into 500s.
import { isShareOption } from "@outside/shared";
import type { Request } from "express";
import { badRequest, notFound } from "./errors";
import { isUuid } from "./ids";

export type Body = Record<string, unknown>;

export function bodyOf(req: Request): Body {
  const b: unknown = req.body;
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Body) : {};
}

/** A nested object in a body (`label` names it in the error). */
export function objectAt(v: unknown, label: string): Body {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw badRequest(`${label} must be an object`);
  return v as Body;
}

interface StrOpts {
  min?: number;
  max?: number;
  pattern?: RegExp;
  label?: string;
}

function checkStr(v: string, key: string, o: StrOpts): string {
  const s = v.trim();
  const label = o.label ?? key;
  if (o.min !== undefined && s.length < o.min) throw badRequest(`${label} must be at least ${o.min} characters`);
  if (s.length > (o.max ?? 500)) throw badRequest(`${label} is too long`);
  if (o.pattern && !o.pattern.test(s)) throw badRequest(`${label} has an invalid format`);
  return s;
}

export function str(b: Body, key: string, o: StrOpts = {}): string {
  const v = b[key];
  if (typeof v !== "string") throw badRequest(`${o.label ?? key} is required`);
  return checkStr(v, key, o);
}

export function optStr(b: Body, key: string, o: StrOpts = {}): string | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw badRequest(`${o.label ?? key} must be a string`);
  return checkStr(v, key, o);
}

/** undefined = not provided, null = clear. */
export function optNullableStr(b: Body, key: string, o: StrOpts = {}): string | null | undefined {
  if (b[key] === null) return null;
  return optStr(b, key, o);
}

export function optBool(b: Body, key: string): boolean | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw badRequest(`${key} must be a boolean`);
  return v;
}

export function optEnum<T extends string>(b: Body, key: string, values: readonly T[]): T | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !values.includes(v as T)) {
    throw badRequest(`${key} must be one of: ${values.join(", ")}`);
  }
  return v as T;
}

/** A list of what a share may show (`SHARE_OPTIONS` keys), without repeats. */
export function shareFieldsIn(b: Body, key: string): string[] {
  const v = b[key];
  if (!Array.isArray(v) || !v.every(isShareOption)) throw badRequest(`${key} must list things a share can show`);
  return [...new Set(v)];
}

export function uuidField(b: Body, key: string): string {
  const v = b[key];
  if (!isUuid(v)) throw badRequest(`${key} must be a UUID`);
  return v;
}

export function optUuidField(b: Body, key: string): string | undefined {
  return b[key] === undefined ? undefined : uuidField(b, key);
}

/** Path param that must be a UUID; anything else is simply "not found". */
export function idParam(req: Request, name = "id", what = "Resource"): string {
  const v = req.params[name];
  if (!isUuid(v)) throw notFound(what);
  return v;
}

export function queryStr(req: Request, key: string): string | undefined {
  const v = req.query[key];
  return typeof v === "string" && v !== "" ? v : undefined;
}

export function queryInt(req: Request, key: string, required: true): number;
export function queryInt(req: Request, key: string, required?: false): number | undefined;
export function queryInt(req: Request, key: string, required = false): number | undefined {
  const v = queryStr(req, key);
  if (v === undefined) {
    if (required) throw badRequest(`${key} is required`);
    return undefined;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw badRequest(`${key} must be an integer`);
  return n;
}

export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const USERNAME_RE = /^[a-zA-Z0-9._-]{3,64}$/;
