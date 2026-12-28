import { UserError } from "../errors.js";
import type { ParamValue, Params } from "./types.js";

const IDENT = /^\$?[A-Za-z_][A-Za-z0-9_]*$/;

function literal(v: ParamValue, name: string): string {
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new UserError(`Parameter "${name}" must be a finite number`);
    return String(v);
  }
  // JSON string escapes (\" \\ \n \uXXXX) are valid OpenSCAD string escapes, all but \b and \f.
  if (typeof v === "string") return JSON.stringify(v).replace(/\\(.)/g, (escape, ch: string) => (ch === "b" ? "\\u0008" : ch === "f" ? "\\u000c" : escape));
  if (Array.isArray(v)) return `[${v.map((x) => literal(x, name)).join(",")}]`;
  throw new UserError(`Parameter "${name}" has an unsupported type`);
}

/** Converts variable overrides into OpenSCAD `-D name=value` arguments. */
export function paramArgs(params: Params | undefined): string[] {
  if (!params) return [];
  const args: string[] = [];
  for (const [name, value] of Object.entries(params)) {
    if (!IDENT.test(name)) throw new UserError(`Invalid parameter name "${name}" (must be an OpenSCAD identifier)`);
    args.push("-D", `${name}=${literal(value, name)}`);
  }
  return args;
}

/** Variable overrides as the assignments OpenSCAD receives with -D (`name=value`). */
export function paramAssignments(params: Params | undefined): string[] {
  return paramArgs(params).filter((_, i) => i % 2 === 1);
}

/** Deterministic serialisation for cache keys. */
export function stableParams(params: Params | undefined): string {
  const names = Object.keys(params ?? {}).sort();
  if (!params || names.length === 0) return "";
  return JSON.stringify(names.map((k) => [k, params[k]]));
}
