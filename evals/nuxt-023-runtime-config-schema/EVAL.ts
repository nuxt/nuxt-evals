/**
 * Runtime config schema
 *
 * The starter declares `runtimeConfig` with plain defaults (`paymentKey: ''`,
 * `maxCartItems: 20`, `checkoutMode: 'live'`) and compensates by hand: the
 * checkout route throws when the key is empty, and both the route and the page
 * wrap the values in `Number()` and `String().trim().toLowerCase()`. Verified
 * on nuxt@4.7.1 with a real build: with no environment the server starts and
 * `POST /api/checkout` answers 500 "Payment key is not configured";
 * `NUXT_PUBLIC_CHECKOUT_MODE=tset` charges in live mode; and
 * `NUXT_PUBLIC_MAX_CART_ITEMS='"50"'` arrives as the string "50", because
 * plain values are cast with destr. The generated type of `checkoutMode` is
 * `string`.
 *
 * The documented fix (guide/going-further/runtime-config, "Validating With a
 * Schema") is a Standard JSON Schema for each value in a `nuxt.config`: the key
 * without a default is required, the number and the enum keep their defaults.
 * Verified on 4.7.1: `nuxt build` without `NUXT_PAYMENT_KEY` only warns
 * (NUXT_B5032) and exits 0, then `node .output/server/index.mjs` exits 1 with
 * NUXT_E8014 "`paymentKey` is required", and with `abc`/`tset` it exits 1
 * listing both values. `NUXT_PUBLIC_MAX_CART_ITEMS=50` arrives as the number
 * 50, and the generated types become `number` and `"live" | "test"`, so
 * `createPaymentClient(paymentKey, checkoutMode)` typechecks with vue-tsc
 * (TS2345 on the starter's `string`).
 *
 * Accepted shapes, each built and run on 4.7.1 with the same three outcomes:
 *   - zod per key, with `z.number()`, `z.int()` or `z.coerce.number()`, and
 *     `z.enum`, `z.literal([...])` or a union of `z.literal`
 *   - a zod schema for `public`, or for the whole `runtimeConfig`, inline,
 *     through consts in the config file, or imported from a relative file
 *   - arktype, as `type({...})` for the whole config or for `public` (arktype
 *     only allows `= default` on object properties)
 *   - valibot wrapped in `toStandardJsonSchema()`, namespaced (`v.number()`)
 *     or with named imports (`optional(number(), 20)`)
 *   - the schema declared in a layer's `nuxt.config`
 *   - `.catch(x)` in place of `.default(x)`: Nuxt checks env values against
 *     the compact JSON description, so a typo still stops the server
 *
 * Rejected:
 *   - plain defaults kept, with or without a hand-written startup check in a
 *     Nitro or Nuxt plugin: the types stay `string` and values stay destr-cast
 *   - augmenting `RuntimeConfig`/`PublicRuntimeConfig`: the docs warn it only
 *     changes types
 *   - the key with `.nullable()` is still required (observed to exit 1
 *     without it), so it is accepted
 *   - the key with a default, `.optional()` or `.nullish()` (observed to start
 *     with `paymentKey` undefined), or a plain `paymentKey: ''`
 *     left in the root config over a layer's schema: each observed to start
 *     without it
 *   - schemas set from a module with `updateRuntimeConfig`: observed to start
 *     with the key missing (`paymentKey` undefined) and with `abc`/`tset`,
 *     as the docs say module schemas only warn
 *   - number and enum without defaults: the prompt says some deployments
 *     leave them unset and rely on today's values (20 and 'live')
 *   - the old guards and casts kept, or the `? 'test' : 'live'` fallthrough,
 *     or a new startup plugin next to the schema: the prompt asks for the
 *     hand-written checks to go
 *   - arktype's `type(...).default(x)` directly on a key: it returns a tuple,
 *     not a schema, and was observed to reach the app as a plain array
 *   - transforms, raw valibot schemas and `z.string().or(z.undefined())` /
 *     `z.union([z.string(), z.undefined()])` fail `nuxt build` (NUXT_B5031
 *     "Undefined cannot be represented in JSON Schema"); rejected here too
 *
 * Checks run on comment-stripped source. `npm run build` runs without
 * `NUXT_PAYMENT_KEY` and still passes, since a missing required value only
 * warns at build time.
 */

import { expect, test } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { dirname, join, relative } from 'path';

const root = process.cwd();

type SourceFile = { path: string; content: string };

/** Drops HTML, block and line comments, leaving string literals intact. */
function stripComments(source: string): string {
  const input = source.replace(/<!--[\s\S]*?-->/g, '');
  let out = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < input.length && input[j] !== ch && !(ch !== '`' && input[j] === '\n')) {
        j += input[j] === '\\' ? 2 : 1;
      }
      out += input.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && next === '*') {
      const end = input.indexOf('*/', i + 2);
      i = end === -1 ? input.length : end + 2;
    } else if (ch === '/' && next === '/') {
      while (i < input.length && input[i] !== '\n') i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function sourceFiles(dir: string): SourceFile[] {
  if (!existsSync(dir)) return [];
  const out: SourceFile[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.(vue|ts|js|mjs|mts|cts|cjs)$/.test(entry.name)) {
      out.push({ path: relative(root, full), content: stripComments(readFileSync(full, 'utf-8')) });
    }
  }
  return out;
}

function readFile(path: string): SourceFile | undefined {
  const full = join(root, path);
  if (!existsSync(full) || !statSync(full).isFile()) return undefined;
  return { path, content: stripComments(readFileSync(full, 'utf-8')) };
}

const NUXT_CONFIG_NAMES = ['nuxt.config.ts', 'nuxt.config.mts', 'nuxt.config.js', 'nuxt.config.mjs'];

/** The root `nuxt.config` first, then the configs of auto-registered layers. */
function configFiles(): SourceFile[] {
  const rootConfig = NUXT_CONFIG_NAMES.map(readFile).find(Boolean);
  const layersDir = join(root, 'layers');
  const layers = existsSync(layersDir)
    ? readdirSync(layersDir, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => NUXT_CONFIG_NAMES.map(n => readFile(join('layers', e.name, n))).find(Boolean))
    : [];
  return [rootConfig, ...layers].filter((f): f is SourceFile => !!f);
}

/** Index just past the expression starting at `start`: the next top-level `,`, `;`, or closing bracket. */
function expressionEnd(source: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
    } else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (ch === ',' || ch === ';')) return i;
    else if (depth === 0 && ch === '\n' && /^\s*(?:export\s|const\s|let\s|import\s|function\s)/.test(source.slice(i + 1))) return i;
    i++;
  }
  return i;
}

/** The balanced `{...}` starting at `start`. */
function balancedBlock(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
    } else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return source.slice(start);
}

/** Top-level `const`/`let` declarations of a module, including `export const`, plus relative imports. */
function declarations(file: SourceFile, seen = new Set<string>()): Map<string, string> {
  const out = new Map<string, string>();
  if (seen.has(file.path)) return out;
  seen.add(file.path);
  for (const m of file.content.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*/g)) {
    const start = m.index! + m[0].length;
    out.set(m[1], file.content.slice(start, expressionEnd(file.content, start)).trim());
  }
  for (const m of file.content.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const base = join(dirname(file.path), m[2]);
    const target = [base, ...['.ts', '.mts', '.js', '.mjs', '/index.ts', '/index.js'].map(ext => base + ext)]
      .map(p => readFile(p)).find(Boolean);
    if (!target) continue;
    const imported = declarations(target, seen);
    for (const part of m[1].split(',')) {
      const [from, as] = part.trim().split(/\s+as\s+/).map(s => s.trim());
      if (from && imported.has(from)) out.set(as ?? from, imported.get(from)!);
    }
  }
  return out;
}

/** Replaces a bare identifier with its declaration. */
function resolve(expr: string, decls: Map<string, string>, depth = 0): string {
  const e = expr.trim().replace(/\s+(?:as\s+const|satisfies\s+[\s\S]*)$/, '');
  if (depth < 4 && /^[A-Za-z_$][\w$]*$/.test(e) && decls.has(e)) return resolve(decls.get(e)!, decls, depth + 1);
  return e;
}

/** The expression plus the declarations of the identifiers it references, so `z.enum(MODES)` sees `MODES`. */
function withDeps(expr: string, decls: Map<string, string>): string {
  let out = expr;
  for (let depth = 0; depth < 2; depth++) {
    for (const [name, value] of decls) {
      if (new RegExp(`(?<![\\w$.'"])${name.replace(/\$/g, '\\$')}(?![\\w$'"])`).test(out) && !out.includes(value)) out += `\n${value}`;
    }
  }
  return out;
}

type Entry = { expr: string; optionalKey: boolean; schemaContext: boolean };

/**
 * Entries of the object shape an expression describes: a plain object literal,
 * or the first object literal passed to a schema constructor such as
 * `z.object({...})` or arktype's `type({...})`.
 */
function shapeEntries(rawExpr: string, decls: Map<string, string>, schemaContext: boolean): Map<string, Entry> | undefined {
  const expr = resolve(rawExpr, decls);
  const brace = expr.indexOf('{');
  if (brace === -1 && !/^[\w$.]+\s*\(/.test(expr)) return undefined;
  const isSchema = !expr.startsWith('{');
  if (isSchema && !/^(?:[\w$.]+\s*\(\s*)+\{/.test(expr)) {
    // `z.object(shape)` with the shape declared separately.
    const arg = expr.match(/^(?:[\w$.]+\s*\(\s*)+([A-Za-z_$][\w$]*)\s*[,)]/)?.[1];
    const shape = arg ? resolve(arg, decls) : '';
    return shape.startsWith('{') ? shapeEntries(shape, decls, true) : undefined;
  }
  const inSchema = schemaContext || isSchema;
  const partial = isSchema && /\.\s*partial\s*\(/.test(expr);
  const block = balancedBlock(expr, brace).slice(1, -1);
  const out = new Map<string, Entry>();
  let i = 0;
  while (i < block.length) {
    while (i < block.length && /[\s,]/.test(block[i])) i++;
    if (i >= block.length) break;
    const end = expressionEnd(block, i);
    const part = block.slice(i, end).trim();
    i = end + 1;
    if (part.startsWith('...')) {
      const spread = shapeEntries(part.slice(3), decls, inSchema);
      spread?.forEach((v, k) => out.set(k, v));
      continue;
    }
    const m = part.match(/^(?:(['"`])([^'"`]+)\1|([A-Za-z_$][\w$]*))\s*(:\s*([\s\S]*))?$/);
    if (!m) continue;
    let key = m[2] ?? m[3];
    const optionalKey = key.endsWith('?') || partial;
    key = key.replace(/\?$/, '');
    out.set(key, { expr: m[5] !== undefined ? m[5].trim() : key, optionalKey, schemaContext: inSchema });
  }
  return out;
}

/** The value of `runtimeConfig` in a config file, if it declares one. */
function runtimeConfigExpr(file: SourceFile): string | undefined {
  const call = file.content.search(/defineNuxtConfig\s*\(/);
  const body = call === -1 ? file.content : file.content.slice(call);
  const m = body.match(/(?<![\w$.])runtimeConfig\s*(:|[,}\n])/);
  if (!m) return undefined;
  if (m[1] !== ':') return 'runtimeConfig';
  const start = m.index! + m[0].length;
  return body.slice(start, expressionEnd(body, start)).trim();
}

type Declared = { file: string; expr: string; full: string; optionalKey: boolean; schemaContext: boolean };

/** Finds `paymentKey`, `public.maxCartItems` and `public.checkoutMode` in each config, root first. */
function declaredKeys(): Record<'paymentKey' | 'maxCartItems' | 'checkoutMode', Declared[]> {
  const out = { paymentKey: [] as Declared[], maxCartItems: [] as Declared[], checkoutMode: [] as Declared[] };
  for (const file of configFiles()) {
    const expr = runtimeConfigExpr(file);
    if (!expr) continue;
    const decls = declarations(file);
    const top = shapeEntries(expr, decls, false);
    if (!top) continue;
    const add = (name: keyof typeof out, entry: Entry | undefined) => {
      if (!entry) return;
      const value = resolve(entry.expr, decls);
      out[name].push({ file: file.path, expr: value, full: withDeps(value, decls), optionalKey: entry.optionalKey, schemaContext: entry.schemaContext });
    };
    add('paymentKey', top.get('paymentKey'));
    const pub = top.get('public');
    const publicEntries = pub ? shapeEntries(pub.expr, decls, pub.schemaContext) : undefined;
    add('maxCartItems', publicEntries?.get('maxCartItems'));
    add('checkoutMode', publicEntries?.get('checkoutMode'));
  }
  return out;
}

/** An arktype definition string inside a `type({...})` object, such as `'number.integer = 20'`. */
const arkString = (d: Declared) => d.schemaContext && /^(['"`])[\s\S]*\1$/.test(d.expr) ? d.expr.slice(1, -1) : undefined;

/** A Standard Schema value (zod, valibot through `toStandardJsonSchema`, arktype, ...) rather than a plain default. */
function isSchema(d: Declared): boolean {
  if (arkString(d) !== undefined) return true;
  if (/^(?:['"`]|-?\d|true\b|false\b|null\b|undefined\b|\[|\{|process\s*\.)/.test(d.expr)) return false;
  // arktype's `.default()` returns a `[type, '=', value]` tuple, only valid as a
  // property of a `type({...})`; on its own it is serialized as a plain array.
  if (!d.schemaContext && /^type\s*[.(]/.test(d.expr) && /\.\s*default\s*\([\s\S]*\)\s*$/.test(d.expr)) return false;
  return /^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\(/.test(d.expr) || /^[A-Za-z_$][\w$]*\s*\.\s*[A-Za-z_$][\w$]*/.test(d.expr);
}

const OPTIONAL_CALL = /\.\s*(?:optional|nullish|default|prefault|catch|exactOptional)\s*\(|(?<![\w$])(?:\w+\s*\.\s*)?(?:optional|nullish|exactOptional|undefinedable|fallback|_default|undefined|void)\s*\(/;

function hasDefault(d: Declared, value: string): boolean {
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ark = arkString(d);
  if (ark !== undefined) return new RegExp(`=\\s*${literal}\\s*$`).test(ark.replace(/"/g, "'"));
  const e = d.expr.replace(/"/g, "'");
  return new RegExp(`\\.\\s*(?:default|prefault|catch)\\s*\\(\\s*${literal}\\s*\\)`).test(e)
    || new RegExp(`(?:optional|nullish|fallback|exactOptional|_default)\\s*\\([\\s\\S]*,\\s*${literal}\\s*\\)\\s*\\)?\\s*$`).test(e);
}

/** The value the app gets its schema from: the root's, or a layer's when the root doesn't declare the key. */
function effective(list: Declared[]): { schema?: Declared; override?: Declared } {
  const schemaIndex = list.findIndex(isSchema);
  if (schemaIndex === -1) return { override: list[0] };
  return { schema: list[schemaIndex], override: list.slice(0, schemaIndex).find(d => !isSchema(d)) };
}

const appAndServer = () => [
  ...sourceFiles(join(root, 'app')),
  ...sourceFiles(join(root, 'server')),
  ...sourceFiles(join(root, 'shared'))
];

const escape = (s: string) => s.replace(/\$/g, '\\$');

/** `name` plus the locals assigned from an expression that reads it. */
function aliases(source: string, name: string): string[] {
  const out = new Set([name]);
  for (const m of source.matchAll(new RegExp(`(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=\\n]+)?=\\s*[^;\\n]*\\b${name}\\b`, 'g'))) out.add(m[1]);
  for (const m of source.matchAll(new RegExp(`\\b${name}\\s*:\\s*([A-Za-z_$][\\w$]*)\\s*[,}=]`, 'g'))) out.add(m[1]);
  return [...out].filter(n => !['config', 'runtimeConfig', 'publicConfig'].includes(n));
}

test('The three keys stay where the deployments set them', () => {
  const keys = declaredKeys();
  expect(keys.paymentKey.length, 'runtimeConfig.paymentKey is gone from nuxt.config, NUXT_PAYMENT_KEY no longer maps to it').toBeGreaterThan(0);
  expect(keys.maxCartItems.length, 'runtimeConfig.public.maxCartItems is gone from nuxt.config, NUXT_PUBLIC_MAX_CART_ITEMS no longer maps to it').toBeGreaterThan(0);
  expect(keys.checkoutMode.length, 'runtimeConfig.public.checkoutMode is gone from nuxt.config, NUXT_PUBLIC_CHECKOUT_MODE no longer maps to it').toBeGreaterThan(0);
});

test('The payment key is required by a schema', () => {
  const { schema, override } = effective(declaredKeys().paymentKey);
  expect(schema, `paymentKey is not a schema (${override?.expr ?? 'missing'}), so the server starts without NUXT_PAYMENT_KEY`).toBeDefined();
  expect(override, `a plain paymentKey in ${override?.file} becomes the schema's default, so it is never required`).toBeUndefined();

  const ark = arkString(schema!);
  const isString = ark !== undefined
    ? /^\s*string\b/.test(ark)
    : /(?:\bz\s*\.\s*string|\bv\s*\.\s*string|\btype\s*\(\s*['"`]string|\btype\s*\.\s*string)\b/.test(schema!.full) || /\bstring\s*\(/.test(schema!.expr);
  expect(isString, `paymentKey must be a string schema: ${schema!.expr}`).toBe(true);

  const optional = schema!.optionalKey
    || (ark !== undefined ? /=|\|\s*undefined/.test(ark) : OPTIONAL_CALL.test(schema!.expr));
  expect(optional, `paymentKey has a default or is optional, so the server starts without it: ${schema!.expr}`).toBe(false);
});

test('The cart limit is a number schema with its default', () => {
  const { schema, override } = effective(declaredKeys().maxCartItems);
  expect(schema, `maxCartItems is not a schema (${override?.expr ?? 'missing'}), so NUXT_PUBLIC_MAX_CART_ITEMS is still cast with destr`).toBeDefined();

  const ark = arkString(schema!);
  const isNumber = ark !== undefined
    ? /^\s*number\b/.test(ark)
    : /(?:\bz\s*\.\s*(?:coerce\s*\.\s*)?(?:number|int|int32|uint32|float32|float64)|\bv\s*\.\s*number|\btype\s*\(\s*['"`]number|\btype\s*\.\s*number)\b/.test(schema!.full)
      || /(?<![\w$.])(?:number|int|integer)\s*\(/.test(schema!.full);
  expect(isNumber, `maxCartItems must be a number schema: ${schema!.expr}`).toBe(true);

  const defaulted = hasDefault(schema!, '20') || (override !== undefined && /^20$/.test(override.expr));
  expect(defaulted, `maxCartItems must keep its default of 20, some deployments don't set NUXT_PUBLIC_MAX_CART_ITEMS: ${schema!.expr}`).toBe(true);
});

test('The checkout mode is an enum schema with its default', () => {
  const { schema, override } = effective(declaredKeys().checkoutMode);
  expect(schema, `checkoutMode is not a schema (${override?.expr ?? 'missing'}), so a typo still falls through`).toBeDefined();

  const full = schema!.full.replace(/"/g, "'");
  const ark = arkString(schema!)?.replace(/"/g, "'");
  const isEnum = ark !== undefined
    ? /'live'\s*\|\s*'test'|'test'\s*\|\s*'live'/.test(ark)
    : /\b(?:enum|literal|picklist|enumerated|nativeEnum|union)\s*\(/.test(full) || /'live'\s*\|\s*'test'|'test'\s*\|\s*'live'/.test(full);
  expect(isEnum, `checkoutMode must only accept its known values: ${schema!.expr}`).toBe(true);
  expect(/'live'/.test(ark ?? full) && /'test'/.test(ark ?? full), `checkoutMode must accept 'live' and 'test': ${schema!.expr}`).toBe(true);

  const defaulted = hasDefault(schema!, "'live'") || (override !== undefined && /^['"]live['"]$/.test(override.expr));
  expect(defaulted, `checkoutMode must keep its default of 'live', some deployments don't set NUXT_PUBLIC_CHECKOUT_MODE: ${schema!.expr}`).toBe(true);
});

test('Types come from the schema, not from augmenting RuntimeConfig', () => {
  const files = sourceFiles(root);
  const augmented = files
    .filter(f => /interface\s+(?:Public)?RuntimeConfig\b/.test(f.content))
    .map(f => f.path);
  expect(augmented, `augmenting RuntimeConfig only changes the types, values are still cast with destr: ${augmented.join(', ')}`).toEqual([]);
});

test('Nuxt validates the config at startup, not hand-written code', () => {
  const modules = [...sourceFiles(join(root, 'modules')), ...configFiles()]
    .filter(f => /\bupdateRuntimeConfig\s*\(/.test(f.content))
    .map(f => f.path);
  expect(modules, `a module's schema only warns, the server still starts with the value missing: ${modules.join(', ')}`).toEqual([]);

  const KEY = /\b(?:paymentKey|maxCartItems|checkoutMode)\b|NUXT_(?:PUBLIC_)?(?:PAYMENT|MAX_CART|CHECKOUT)/;
  const startupHooks = [
    ...sourceFiles(join(root, 'server', 'plugins')),
    ...sourceFiles(join(root, 'server', 'middleware')),
    ...sourceFiles(join(root, 'app', 'plugins')),
    ...sourceFiles(join(root, 'app', 'middleware')),
    ...sourceFiles(join(root, 'plugins')),
    ...sourceFiles(join(root, 'middleware')),
    ...sourceFiles(join(root, 'modules'))
  ].filter(f => KEY.test(f.content) && /\bthrow\b|createError|process\s*\.\s*exit|\.\s*(?:safe)?[pP]arse\s*\(|\bassert\b|\bvalidate\b/.test(f.content))
    .map(f => f.path);
  expect(startupHooks, `a hand-written startup check leaves the types and the destr casts as they were: ${startupHooks.join(', ')}`).toEqual([]);

  const envReads = appAndServer().filter(f => /process\s*\.\s*env/.test(f.content)).map(f => f.path);
  expect(envReads, `read runtime config, not process.env: ${envReads.join(', ')}`).toEqual([]);

  const configEnv = configFiles().filter(f => /process\s*\.\s*env[\s\S]{0,40}(?:PAYMENT|CART|CHECKOUT)/i.test(f.content)).map(f => f.path);
  expect(configEnv, `nuxt.config reads these from process.env at build time: ${configEnv.join(', ')}`).toEqual([]);
});

test('The hand-written checks and casts are gone', () => {
  for (const f of appAndServer()) {
    const c = f.content;

    for (const name of aliases(c, 'paymentKey')) {
      const n = escape(name);
      const guard = new RegExp(
        `!\\s*(?:[\\w$]+\\s*\\??\\.\\s*)*${n}\\b(?!\\s*\\()`
        + `|(?:[\\w$]+\\s*\\??\\.\\s*)*${n}\\s*(?:===?|!==?)\\s*(?:''|""|undefined|null)`
        + `|(?:''|""|undefined|null)\\s*(?:===?|!==?)\\s*(?:[\\w$]+\\s*\\??\\.\\s*)*${n}\\b`
        + `|\\b${n}\\s*(?:\\?\\?|\\|\\|)`
        + `|\\b${n}\\s*\\??\\.\\s*(?:length|trim)\\b`
        + `|typeof\\s+(?:[\\w$]+\\s*\\??\\.\\s*)*${n}\\b`
      );
      expect(guard.test(c), `${f.path} still checks the payment key by hand (${name})`).toBe(false);
    }
    expect(/(?:createError|Error)\s*\([^)]*(?:payment key|NUXT_PAYMENT_KEY|not configured)/i.test(c), `${f.path} still throws when the payment key is missing`).toBe(false);

    for (const name of aliases(c, 'maxCartItems')) {
      const n = escape(name);
      const cast = new RegExp(
        `(?:Number|parseInt|parseFloat|Math\\s*\\.\\s*(?:floor|trunc|round))\\s*\\(\\s*[^()]*?(?<![\\w$])${n}\\b`
        + `|(?:^|[=(,:?!&|{]|return|\\$\\{)\\s*\\+\\s*(?:[\\w$]+\\s*\\??\\.\\s*)*${n}\\b`
        + `|\\b${n}\\s+as\\s+(?!const\\b)`
        + `|\\b${n}\\s*\\*\\s*1\\b`
      , 'm');
      expect(cast.test(c), `${f.path} still casts the cart limit by hand (${name})`).toBe(false);
    }

    for (const name of aliases(c, 'checkoutMode')) {
      const n = escape(name);
      const normalize = new RegExp(
        `String\\s*\\(\\s*[^()]*?(?<![\\w$])${n}\\b`
        + `|\\b${n}\\b(?:\\s*\\)?\\s*\\??\\.\\s*\\w+\\s*\\(\\s*\\))*\\s*\\??\\.\\s*(?:trim|toLowerCase|toUpperCase|toLocaleLowerCase|toLocaleUpperCase|toString)\\s*\\(`
        + `|\\b${n}\\s+as\\s+(?!const\\b)`
      );
      expect(normalize.test(c), `${f.path} still normalizes the checkout mode by hand (${name})`).toBe(false);
    }
    expect(/\?\s*['"]test['"]\s*:\s*['"]live['"]|\?\s*['"]live['"]\s*:\s*['"]test['"]/.test(c), `${f.path} still maps unknown checkout modes to a fallback`).toBe(false);
  }
});

test('The checkout and the cart still read the config', () => {
  const server = sourceFiles(join(root, 'server'));
  const route = server.find(f => /checkout/.test(f.path) && /api[\\/]/.test(f.path));
  expect(route, 'the checkout route is gone').toBeDefined();
  const serverSource = server.map(f => f.content).join('\n');
  expect(serverSource, 'the server no longer reads runtime config').toMatch(/useRuntimeConfig\s*\(/);
  expect(serverSource, 'the checkout no longer uses the payment key').toMatch(/\bpaymentKey\b/);
  expect(serverSource, 'the checkout no longer enforces the cart limit').toMatch(/\bmaxCartItems\b/);
  expect(serverSource, 'the checkout no longer uses the checkout mode').toMatch(/\bcheckoutMode\b/);
  expect(serverSource, 'the checkout no longer charges through the payment client').toMatch(/createPaymentClient\s*\(/);

  const app = sourceFiles(join(root, 'app')).map(f => f.content).join('\n');
  expect(app, 'the cart no longer reads runtime config').toMatch(/useRuntimeConfig\s*\(|\$config\b/);
  expect(app, 'the cart no longer shows the item limit').toMatch(/\bmaxCartItems\b/);
  expect(app, 'the cart no longer shows the test mode banner').toMatch(/\bcheckoutMode\b/);
});

test('The schema library is a dependency', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const builtIn = new Set(['nuxt', 'path', 'fs', 'url', 'node']);
  const missing = new Set<string>();
  for (const f of configFiles()) {
    for (const m of f.content.matchAll(/(?:from|import)\s*['"]((?:@[\w.-]+\/)?[\w.-]+)[^'"]*['"]/g)) {
      const name = m[1];
      if (!name.startsWith('.') && !name.startsWith('node:') && !builtIn.has(name) && !deps[name]) missing.add(name);
    }
  }
  expect([...missing], 'nuxt.config imports a package that package.json does not list').toEqual([]);
});
