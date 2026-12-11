/**
 * Conditional fetching with `enabled`
 *
 * The starter page runs `useFetch('/api/search', { query: { q } })` and
 * `useFetch(() => `/api/orders/${selectedId.value}`)` unconditionally.
 * Verified on nuxt@4.7.1 with a real build and request logging: SSR of `/`
 * sends `GET /api/search?q` and `GET /api/orders/undefined` (both 400), the
 * page renders "Search failed." and "Could not load the order.", and in the
 * browser typing one character, clearing the box, closing the order and
 * clicking Refresh (`refreshNuxtData()`) each send another 400.
 *
 * The 4.5 fix is a reactive `enabled` option on both calls. Verified on
 * 4.7.1: while it is false every execution is blocked (initial, watch, key
 * change, `refresh`, `refreshNuxtData`) and `status` stays `idle`, so the
 * page's existing `status === 'idle'` hints show. `enabled: false` never
 * clears `data`, but with a reactive key (useFetch's default key, or a getter
 * key on useAsyncData) clearing the input moves to a fresh `idle` entry, so
 * the stale results are not rendered.
 *
 * The server-side half runs for real: `The built app` builds a copy of the
 * project with a request log in `server/middleware` (the agent's own files
 * stay untouched) and asserts that `/`, `/?q=a` and `/?q=ada` render their
 * hints or results with no request the API would reject. That catches an
 * inverted gate (`!selectedId.value` fetches `/api/orders/undefined` during
 * SSR) and a search that ignores `?q=`. The browser half (clearing, closing,
 * Refresh) stays source checks, since no browser runs in the sandbox.
 *
 * Accepted shapes, each built and checked on 4.7.1 (no 400 in any step, the
 * hints come back after clearing, `/?q=ada` server-renders the results):
 *   - useFetch with `enabled: computed(...)` or `enabled: () => ...`
 *   - useAsyncData with a getter key and `enabled: () => ...`
 *   - useLazyFetch with the same options
 *   - `toRef(() => ...)`, `computed<boolean>`, a block-body getter, a named
 *     function or a named threshold constant
 *   - a derived computed passed to the request under any name (`q`,
 *     `search`, `term`), and gates calling a local helper (`isSearchable(q)`,
 *     `hasSelection()`) or reading a local computed's `.value`
 *   - a getter URL for the search, a getter `key` option, handlers or
 *     options objects declared as consts, Refresh calling both `refresh`
 *     functions or a named handler that calls `refreshNuxtData()`
 *   - a static key plus `watch` and `enabled`, but only together with a
 *     `clear()` in a watcher on the gate's state (or a template gated on the
 *     condition)
 *
 * Rejected, each built on 4.7.1 unless noted:
 *   - static key + `watch` + `enabled` and nothing else: after clearing, the
 *     watch run is blocked, `status` stays `success` and the old results and
 *     order stay on screen. A key bound to a string const counts as static
 *     (Nuxt resolves it to the same key, not built separately)
 *   - static key + `clear()` called anywhere else: with it in
 *     `onBeforeUnmount`, clearing the box still left the old results (a
 *     clear in the order's watcher is rejected by the same rule, not built)
 *   - a fixed key without `watch` (or useFetch with a fixed key and a getter
 *     URL): selecting an order never sends a request
 *   - a gate that can return a non-boolean, like `() => selectedId.value` or
 *     `() => query.value && query.value.length >= 2`: 4.7.1 only blocks on
 *     `=== false`, so `undefined` and `''` let every 400 through. A local
 *     helper returning the raw id fails the same way (7 400s). Helpers the
 *     page doesn't declare itself (imported from `app/utils`) can't be
 *     checked from source and are rejected too, a known false negative
 *   - a ref synced from `watch(query, ...)`: the request's own watcher runs
 *     first, so typing "ad" is blocked and clearing sends `?q` (400)
 *   - `enabled: query.value.length >= 2`, a boolean read once at setup:
 *     typing never searches, and on `/?q=ada` clearing sends `?q` (400)
 *   - `immediate: false` + `watch` + `execute()`: `/?q=ada` renders no
 *     results on the server, and once data exists every key change refetches,
 *     so closing the order sends `/api/orders/undefined` (400)
 *   - the careful version of that workaround (`immediate: cond.value`,
 *     `watch: false`, manual watch calling `refresh`/`clear`): Refresh goes
 *     through `refreshNuxtData`, which ignores the manual guard and sends both
 *     400s
 *   - a guard in the handler returning null: no 400s, but `status` becomes
 *     `success`, so the page renders `No orders match ""` and an empty panel
 *     instead of the hints
 *   - `server: false`: `/?q=ada` renders the hint on the server
 *   - `enabled` with `watch: false`: typing never searches
 *   - `enabled` with `immediate: false` (from the source): no SSR fetch for
 *     `/?q=ada`, and selecting an order never fetches
 *   - a watcher calling `refresh` next to `enabled`: no 400s, but every
 *     keystroke sends the search twice
 *   - wrapping a fetching child component in `v-if`: works at runtime, but the
 *     prompt asks to keep the fix in `app/pages/index.vue`
 *   - a Refresh button whose handler doesn't reach `refreshNuxtData()` or
 *     both `refresh` functions (a helper that exists but is never wired up)
 *   - `query` started empty with `route.query.q` read and unused: `/?q=ada`
 *     renders the hint on the server
 *   - changing `server/` to accept empty input (the prompt rules it out)
 *
 * `enabled` only exists from nuxt 4.5, hence `^4.7.1` in package.json.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createServer, type AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join, relative } from 'path';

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
    } else if (/\.(vue|ts|js|mjs|mts)$/.test(entry.name)) {
      out.push({ path: relative(root, full), content: stripComments(readFileSync(full, 'utf-8')) });
    }
  }
  return out;
}

/** Index of the bracket closing the one opened just before `start`. */
function closingIndex(source: string, start: number): number {
  let i = start;
  let depth = 1;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
    } else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    i++;
  }
  return i - 1;
}

/** Argument source of every call matched by `callee`, with balanced brackets. */
function callArgs(source: string, callee: RegExp): string[] {
  const re = new RegExp(callee.source + /\s*(?:<[^>()]*>)?\s*\(/.source, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const start = m.index + m[0].length;
    out.push(source.slice(start, closingIndex(source, start)));
  }
  return out;
}

/** Splits at commas outside brackets and strings. */
function splitTopLevel(source: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== ch) j += source[j] === '\\' ? 2 : 1;
      current += source.slice(i, j + 1);
      i = j;
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch) && --depth < 0) break;
    else if (ch === '=' && source[i + 1] === '>') { current += '=>'; i++; continue; }
    if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts.map(p => p.trim());
}

const escape = (name: string) => name.replace(/\$/g, '\\$');

/** Right-hand side of `const name = ...`, or the whole `function name() {}`. */
function declaration(source: string, name: string): string | undefined {
  const fn = new RegExp(`(?:async\\s+)?function\\s+${escape(name)}\\s*\\(`).exec(source);
  if (fn) {
    const body = source.indexOf('{', closingIndex(source, fn.index + fn[0].length));
    if (body !== -1) return source.slice(fn.index, closingIndex(source, body + 1) + 1);
  }
  const m = new RegExp(`(?:const|let|var)\\s+${escape(name)}\\s*(?::[^=\\n]+)?=(?!=)\\s*`).exec(source);
  if (!m) return undefined;
  let i = m.index + m[0].length;
  const start = i;
  while (i < source.length && source[i] !== '\n' && source[i] !== ';') {
    const ch = source[i];
    if ('([{"\'`'.includes(ch)) {
      i = '"\'`'.includes(ch) ? (() => {
        let j = i + 1;
        while (j < source.length && source[j] !== ch) j += source[j] === '\\' ? 2 : 1;
        return j + 1;
      })() : closingIndex(source, i + 1) + 1;
    } else i++;
  }
  return source.slice(start, i).trim();
}

/** Value of `key:` in an options object, or the name itself for `{ key }`. */
function optionValue(args: string, key: string): string | undefined {
  const re = new RegExp(`(?<![\\w$.])${key}\\s*(:|(?=\\s*[,}]))`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(args))) {
    const before = args.slice(0, m.index).trimEnd();
    if (!/[{,]$/.test(before)) continue;
    if (m[1] !== ':') return key;
    const rest = args.slice(m.index + m[0].length);
    return splitTopLevel(rest)[0]?.trim();
  }
  return undefined;
}

const IDENT = /[A-Za-z_$][\w$]*/g;
const identifiers = (source: string) => new Set([...source.matchAll(IDENT)].map(m => m[0]));

/** Names `source` reads as variables: no property accesses, no object keys. */
function bindingRefs(source: string): Set<string> {
  const out = new Set<string>();
  for (const m of source.matchAll(/(?<![\w$])(?<!\.\s*)[A-Za-z_$][\w$]*/g)) {
    const before = source.slice(0, m.index).trimEnd();
    const after = source.slice(m.index! + m[0].length);
    if (/[{,]$/.test(before) && /^\s*:(?!:)/.test(after)) continue;
    out.add(m[0]);
  }
  return out;
}

const REACTIVE_DECL = /^(?:ref|shallowRef|computed|toRef|reactive|shallowReactive|useState|useCookie)\s*(?:<[^>()]*>)?\s*\(/;

/** Local bindings `source` reads, following computeds and helpers transitively. */
function localClosure(script: string, source: string, seen = new Set<string>()): Set<string> {
  for (const name of bindingRefs(source)) {
    if (seen.has(name)) continue;
    const decl = declaration(script, name);
    if (decl === undefined) continue;
    seen.add(name);
    localClosure(script, decl, seen);
  }
  return seen;
}

/** The refs and computeds `source` depends on, whatever they are named. */
function reactiveDeps(script: string, source: string): Set<string> {
  return new Set([...localClosure(script, source)].filter(n => REACTIVE_DECL.test(declaration(script, n) ?? '')));
}

function page(): { path: string; content: string; script: string; template: string } {
  const path = join(root, 'app', 'pages', 'index.vue');
  if (!existsSync(path)) throw new Error('app/pages/index.vue is gone');
  const content = stripComments(readFileSync(path, 'utf-8'));
  const script = [...content.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  const template = content.match(/<template>([\s\S]*)<\/template>/)?.[1] ?? '';
  return { path: 'app/pages/index.vue', content, script, template };
}

type DataCall = { kind: 'fetch' | 'asyncData'; raw: string; args: string; expanded: string; parts: string[] };

const DATA_CALL = /(?<![\w$.])use(?:Lazy)?(?:Fetch|AsyncData)/;

/** Every useFetch/useAsyncData call, with the declarations it refers to inlined. */
function dataCalls(script: string): DataCall[] {
  const re = new RegExp(DATA_CALL.source + /\s*(?:<[^>()]*>)?\s*\(/.source, 'g');
  const out: DataCall[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(script))) {
    const start = m.index + m[0].length;
    const raw = script.slice(start, closingIndex(script, start));
    // An options object declared as a const is read as if it were inline.
    const parts = splitTopLevel(raw).map((part) => {
      const decl = /^[A-Za-z_$][\w$]*$/.test(part) ? declaration(script, part) : undefined;
      return decl?.startsWith('{') ? decl : part;
    });
    const args = parts.join(', ');
    const refs = [...identifiers(args)].map(n => declaration(script, n)).filter((d): d is string => !!d);
    out.push({
      kind: /AsyncData/.test(m[0]) ? 'asyncData' : 'fetch',
      raw,
      args,
      expanded: [args, ...refs].join('\n'),
      parts
    });
  }
  return out;
}

function findCall(script: string, endpoint: RegExp, label: string): DataCall {
  const calls = dataCalls(script).filter(c => endpoint.test(c.expanded));
  expect(calls.length, `the page no longer loads ${label} with useFetch or useAsyncData`).toBeGreaterThan(0);
  expect(calls.length, `${label} is loaded by more than one call`).toBe(1);
  return calls[0];
}

const isFunctionSource = (s: string) => /^(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>|^(?:async\s+)?function\b/.test(s.trim());

type Gate = { kind: 'reactive' | 'static' | 'synced-ref'; source: string };

const REACTIVE_WRAPPER = /^(?:computed|toRef)\s*(?:<[^>()]*>)?\s*\(/;

/** The gate's source with a named computed, getter or function resolved. */
function gateSource(script: string, value: string): Gate {
  const v = value.trim();
  if (isFunctionSource(v) || REACTIVE_WRAPPER.test(v)) return { kind: 'reactive', source: v };
  const name = v.match(/^[A-Za-z_$][\w$]*$/)?.[0];
  if (!name) return { kind: 'static', source: v };
  const decl = declaration(script, name);
  if (!decl) return { kind: 'static', source: v };
  if (/^(?:async\s+)?function\b/.test(decl) || isFunctionSource(decl) || REACTIVE_WRAPPER.test(decl)) {
    return { kind: 'reactive', source: decl };
  }
  if (/^(?:ref|shallowRef)\s*(?:<[^>()]*>)?\s*\(/.test(decl)) {
    const write = new RegExp(`(?<![\\w$.])${escape(name)}\\s*\\.\\s*value\\s*=(?!=)`);
    return { kind: write.test(script) ? 'synced-ref' : 'static', source: decl };
  }
  return { kind: 'static', source: decl };
}

/** Expressions a getter, computed, toRef or function returns. */
function returnedExpressions(source: string): string[] {
  const s = source.trim();
  const wrapper = s.match(REACTIVE_WRAPPER);
  if (wrapper) return returnedExpressions(s.slice(wrapper[0].length, closingIndex(s, wrapper[0].length)));
  const arrow = s.match(/^(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[\w$]+\s*)?=>\s*/);
  const body = arrow ? s.slice(arrow[0].length).trim() : s.replace(/^(?:async\s+)?function\b[^{]*/, '').trim();
  if (!body.startsWith('{')) return [body];
  return [...body.matchAll(/(?<![\w$])return\s+([^;\n}]+)/g)].map(m => m[1].trim());
}

/** Parts of `expr` split at a top-level operator, ignoring brackets and strings. */
function splitOperator(expr: string, op: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < expr.length && expr[j] !== ch) j += expr[j] === '\\' ? 2 : 1;
      current += expr.slice(i, j + 1);
      i = j;
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    const m = depth === 0 ? expr.slice(i).match(op) : null;
    if (m && m.index === 0 && !(m[0] === '?' && expr[i - 1] === '?')) { parts.push(current); current = ''; i += m[0].length - 1; continue; }
    current += ch;
  }
  parts.push(current);
  return parts.map(p => p.trim());
}

/**
 * Whether `expr` always evaluates to a boolean. nuxt 4.7.1 only blocks on
 * `enabled === false`, so `''`, `0` or `undefined` let the request through.
 */
function isBooleanExpression(expr: string, script: string, depth = 0): boolean {
  const recurse = (x: string) => isBooleanExpression(x, script, depth + 1);
  let e = expr.trim();
  while (e.startsWith('(') && closingIndex(e, 1) === e.length - 1) e = e.slice(1, -1).trim();
  const ternary = splitOperator(e, /^\?(?![.?])/);
  if (ternary.length > 1) {
    const branches = splitOperator(ternary.slice(1).join('?'), /^:/);
    return branches.length === 2 && branches.every(recurse);
  }
  const ors = splitOperator(e, /^(?:\|\||&&|\?\?)/);
  if (ors.length > 1) return ors.every(recurse);
  if (/^!/.test(e) || /^(?:true|false)$/.test(e)) return true;
  if (/^(?:Boolean|Number\s*\.\s*is\w+|Array\s*\.\s*isArray|isNaN|isFinite)\s*\(/.test(e)) return true;
  // A local helper call or a local computed's `.value`: check what it returns.
  // Calls that can't be resolved in the page count as non-boolean.
  const call = e.match(/^([A-Za-z_$][\w$]*)\s*\(/);
  const computedValue = e.match(/^([A-Za-z_$][\w$]*)\s*\.\s*value$/);
  if ((call && closingIndex(e, call[0].length) === e.length - 1) || computedValue) {
    const decl = declaration(script, (call ?? computedValue)![1]);
    if (!decl || depth > 4) return false;
    const fnLike = /^(?:async\s+)?function\b/.test(decl) || isFunctionSource(decl);
    if (call ? !fnLike : !/^(?:computed|toRef)\s*(?:<[^>()]*>)?\s*\(/.test(decl)) return false;
    const returns = returnedExpressions(decl);
    return returns.length > 0 && returns.every(recurse);
  }
  // A comparison outside any call or callback.
  const flat = e.replace(/\([^()]*\)/g, '()').replace(/\([^()]*\)/g, '()').replace(/=>/g, '');
  return /===|!==|==|!=|>=|<=|[<>]|\binstanceof\b|\s\bin\s/.test(flat) || /\.\s*(?:includes|startsWith|endsWith|some|every|has|test)\s*\(/.test(e);
}

/** Inlines `const NAME = <number>` so a named threshold reads like a literal. */
function inlineNumbers(script: string, source: string): string {
  let out = source;
  for (const m of script.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(\d+)\s*(?:[;\n]|$)/g)) {
    out = out.replace(new RegExp(`(?<![\\w$.])${escape(m[1])}(?![\\w$])`, 'g'), m[2]);
  }
  return out;
}

/** A getter or computed that always returns the same string, like `() => 'order'`. */
const CONSTANT_GETTER = /^(?:computed\s*(?:<[^>()]*>)?\s*\(\s*)?\(\s*\)\s*=>\s*(?:\{\s*return\s+)?(['"`])[^'"`$]*\1\s*;?\s*\}?\s*\)?$/;

/** Whether the call's key changes with the condition, as useFetch's default key does. */
function hasReactiveKey(call: DataCall, script: string): boolean {
  const reactive = (source: string) => !CONSTANT_GETTER.test(source.trim());
  if (call.kind === 'fetch') {
    const key = optionValue(call.args, 'key')?.trim();
    if (key === undefined) return true;
    // A key bound to a const is only reactive when the const is a getter or computed.
    const source = /^[A-Za-z_$][\w$]*$/.test(key) ? declaration(script, key) : key;
    if (source === undefined) return false;
    return ((isFunctionSource(source) || /^(?:computed|toRef)\s*(?:<[^>()]*>)?\s*\(/.test(source)) && reactive(source))
      || (source === key && reactive(key) && !/^['"`][^$]*['"`]$/.test(key));
  }
  const [first, second] = call.parts;
  // useAsyncData(handler, options) gets a fixed auto key.
  if (!second || !(isFunctionSource(second) || /^[A-Za-z_$][\w$]*$/.test(second))) return false;
  if (/^['"][^'"]*['"]$/.test(first) || /^`[^$]*`$/.test(first)) return false;
  if (isFunctionSource(first) || /^computed\s*\(/.test(first)) return reactive(first);
  const decl = /^[A-Za-z_$][\w$]*$/.test(first) ? declaration(script, first) : undefined;
  return !!decl && (isFunctionSource(decl) || /^computed\s*\(/.test(decl)) && reactive(decl);
}

/** Names `clear` is destructured under for this call. */
function clearNames(script: string, call: DataCall): string[] {
  const idx = script.indexOf(call.raw);
  const before = script.slice(Math.max(0, idx - 400), idx);
  const destructure = [...before.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+)?use(?:Lazy)?(?:Fetch|AsyncData)/g)].pop()?.[1] ?? '';
  const m = destructure.match(/(?<![\w$])clear(?:\s*:\s*([A-Za-z_$][\w$]*))?/);
  return m ? [m[1] ?? 'clear'] : [];
}

const searchCall = (script: string) => findCall(script, /['"`]\/api\/search/, 'the search');
const orderCall = (script: string) => findCall(script, /['"`]\/api\/orders\//, 'the order');

test('server/ is untouched', () => {
  const normalize = (s: string) => stripComments(s).replace(/\s+|;/g, '').replace(/"/g, "'");
  const expected: Record<string, string> = {
    'server/api/search.get.ts': `export default defineEventHandler((event) => {
      const { q } = getQuery(event)
      if (typeof q !== 'string' || q.length < 2) {
        throw createError({ statusCode: 400, statusMessage: 'Query must be at least 2 characters' })
      }

      const term = q.toLowerCase()
      return orders
        .filter(order => order.customer.toLowerCase().includes(term) || String(order.id).includes(term))
        .map(({ id, customer }) => ({ id, customer }))
    })`,
    'server/api/orders/[id].get.ts': `export default defineEventHandler((event) => {
      const id = Number(getRouterParam(event, 'id'))
      if (!Number.isInteger(id)) {
        throw createError({ statusCode: 400, statusMessage: 'Invalid order id' })
      }

      const order = orders.find(order => order.id === id)
      if (!order) {
        throw createError({ statusCode: 404, statusMessage: 'Order not found' })
      }
      return order
    })`,
    'server/utils/orders.ts': `export interface Order {
      id: number
      customer: string
      total: number
      state: 'pending' | 'shipped' | 'delivered'
    }

    export const orders: Order[] = [
      { id: 1042, customer: 'Ada Lovelace', total: 129, state: 'shipped' },
      { id: 1043, customer: 'Alan Turing', total: 54, state: 'pending' },
      { id: 1044, customer: 'Grace Hopper', total: 310, state: 'delivered' },
      { id: 1045, customer: 'Adele Goldberg', total: 87, state: 'pending' }
    ]`
  };

  // Test files an agent adds next to the routes don't change what the API accepts.
  const actual = sourceFiles(join(root, 'server'))
    .map(f => f.path.replace(/\\/g, '/'))
    .filter(p => !/\.(test|spec)\.\w+$/.test(p))
    .sort();
  expect(actual, 'files were added to or removed from server/').toEqual(Object.keys(expected).sort());

  for (const [path, source] of Object.entries(expected)) {
    const current = readFileSync(join(root, path), 'utf-8');
    expect(normalize(current), `${path} was changed`).toBe(normalize(source));
  }
});

test('Both requests stay in the page', () => {
  const others = sourceFiles(join(root, 'app'))
    .filter(f => !/^app[\\/]pages[\\/]index\.vue$/.test(f.path))
    .filter(f => DATA_CALL.test(f.content) || /(?<![\w$.])\$fetch\s*(?:<[^>()]*>)?\s*\(|\/api\/(?:search|orders)/.test(f.content))
    .map(f => f.path);
  expect(others, `the prompt asks to keep the fix in app/pages/index.vue: ${others.join(', ')}`).toEqual([]);

  const { script } = page();
  searchCall(script);
  orderCall(script);

  // Every direct request goes through useAsyncData, never a manual call.
  let rest = script;
  for (const args of callArgs(script, DATA_CALL)) {
    rest = rest.replace(args, '');
    for (const name of identifiers(args)) {
      const decl = declaration(script, name);
      if (decl && (isFunctionSource(decl) || /^(?:async\s+)?function\b/.test(decl))) rest = rest.replace(decl, '');
    }
  }
  expect(
    /(?<![\w$.])(?:\$fetch|fetch|useRequestFetch)\s*(?:<[^>()]*>)?\s*\(/.test(rest),
    'the page fetches outside useFetch/useAsyncData'
  ).toBe(false);
});

test('Each request is gated by a reactive `enabled` option', () => {
  const { script } = page();

  for (const [label, call] of [['search', searchCall(script)], ['order', orderCall(script)]] as const) {
    const value = optionValue(call.args, 'enabled');
    expect(value, `the ${label} request has no \`enabled\` option, so it runs before its condition holds`).toBeDefined();
    const gate = gateSource(script, value!);
    // A ref written from a watcher updates after the request's own watcher
    // already ran: on 4.7.1 typing "ad" never searched and clearing sent `?q`.
    expect(
      gate.kind,
      `\`enabled: ${value}\` on the ${label} request is synced by hand and lags one tick behind the input; derive it with \`computed\` or a getter`
    ).not.toBe('synced-ref');
    expect(
      gate.kind,
      `\`enabled: ${value}\` on the ${label} request is read once at setup; pass a getter or a computed so it follows the input`
    ).toBe('reactive');
    const returns = returnedExpressions(gate.source);
    expect(
      returns.length > 0 && returns.every(r => isBooleanExpression(r, script)),
      `the ${label} \`enabled\` condition can return a non-boolean (\`${returns.join(' / ')}\`); only \`false\` blocks the request`
    ).toBe(true);

    // The gate must depend on the state the request is built from, not on
    // whatever its own declaration happens to read.
    const request = value === 'enabled'
      ? call.args.replace(/(?<=[{,]\s*)enabled(?=\s*[,}])/, '')
      : call.args.replace(new RegExp(`(?<![\\w$.])enabled\\s*:\\s*${value!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '');
    const requestDeps = reactiveDeps(script, request);
    const gateDeps = reactiveDeps(script, gate.source);
    expect(
      [...gateDeps].some(n => requestDeps.has(n)),
      `the ${label} \`enabled\` condition doesn't depend on the state the request uses`
    ).toBe(true);
  }

  const searchGate = gateSource(script, optionValue(searchCall(script).args, 'enabled')!).source;
  const helpers = [...localClosure(script, searchGate)]
    .map(n => declaration(script, n) ?? '')
    .filter(d => /^(?:async\s+)?function\b/.test(d) || isFunctionSource(d) || REACTIVE_DECL.test(d));
  const gate = inlineNumbers(script, [searchGate, ...helpers].join('\n'));
  expect(
    /length\s*(?:>=\s*2|>\s*1)(?!\d)|(?<!\d)(?:2\s*<=|1\s*<)\s*[\w$.?]*length|!\s*\([^()]*length\s*<\s*2(?!\d)/.test(gate),
    'the search must run from 2 characters on, the API answers 400 below that'
  ).toBe(true);
});

test('No manual workaround around the requests', () => {
  const { script, template } = page();

  for (const call of [searchCall(script), orderCall(script)]) {
    expect(optionValue(call.args, 'immediate') ?? '', '`immediate: false` skips the server fetch for `/?q=...` and the first selection').not.toMatch(/^false$/);
    expect(optionValue(call.args, 'watch') ?? '', '`watch: false` stops the search from following the input').not.toMatch(/^false$/);
    expect(optionValue(call.args, 'server') ?? '', '`server: false` drops the server-rendered results for `/?q=...`').not.toMatch(/^false$/);
  }

  // A watcher that triggers the request by hand is the pre-4.5 workaround,
  // and `refreshNuxtData()` still bypasses its guard.
  const triggers = new Set(['execute', 'refresh']);
  for (const m of script.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+)?use(?:Lazy)?(?:Fetch|AsyncData)/g)) {
    for (const part of m[1].split(',')) {
      const alias = part.match(/^\s*(execute|refresh)\s*:\s*([A-Za-z_$][\w$]*)/);
      if (alias) triggers.add(alias[2]);
    }
  }
  const watchers = [...callArgs(script, /(?<![\w$.])(?:watch|watchEffect|watchDebounced|watchImmediate|whenever)/)];
  const manual = watchers.filter(w => [...triggers].some(t => new RegExp(`(?<![\\w$.])${escape(t)}\\s*\\(`).test(w)));
  expect(manual.length, 'a watcher calls execute/refresh by hand; let `enabled` gate the request instead').toBe(0);

  expect(script, 'fetching after mount loses the server-rendered results').not.toMatch(/\bonMounted\b|\bonBeforeMount\b/);
  expect(script, 'a client-only branch loses the server-rendered results').not.toMatch(/import\.meta\.(?:client|server)|process\.(?:client|server)/);
  expect(template, '<ClientOnly> drops the server-rendered results').not.toMatch(/<(?:ClientOnly|client-only)\b/);
});

test('Clearing the input never leaves the previous results on screen', () => {
  const { script, template } = page();
  const conditions = [...template.matchAll(/\bv-(?:if|else-if|show)\s*=\s*"([^"]*)"/g)].map(m => m[1]).join('\n');

  for (const [label, call] of [['search', searchCall(script)], ['order', orderCall(script)]] as const) {
    if (hasReactiveKey(call, script)) continue;

    // A fixed key only re-runs through `watch`, apart from useFetch's own
    // reactive options (a getter URL is not one of them).
    const first = call.parts[0] ?? '';
    const followsInput = call.kind === 'fetch' && !isFunctionSource(first) && !/^[A-Za-z_$][\w$]*$/.test(first);
    expect(
      followsInput || !!optionValue(call.args, 'watch'),
      `the ${label} request has a fixed key and no \`watch\`, so it never runs again when the input changes`
    ).toBe(true);

    // With a fixed key the blocked watch run keeps `status: 'success'` and the
    // old data, so something has to clear it or hide it.
    // The clear has to run when the condition turns false, so from a watcher
    // on the state the gate reads; elsewhere (an unrelated handler or hook)
    // the old results stayed on screen on 4.7.1.
    const value = optionValue(call.args, 'enabled') ?? '';
    const gateNames = new Set([...reactiveDeps(script, gateSource(script, value).source), value.trim()]);
    const readsGate = (source: string) => [...bindingRefs(source)].some(n => gateNames.has(n));
    const clearCall = new RegExp(`(?<![\\w$.])(?:${[...clearNames(script, call), 'clearNuxtData'].map(escape).join('|')})\\s*\\(`);
    const clears = callArgs(script, /(?<![\w$.])(?:watch|watchEffect|watchImmediate|watchDebounced|whenever)/)
      .some(w => clearCall.test(w) && readsGate(w));
    const hidden = readsGate(conditions);
    expect(
      clears || hidden,
      `the ${label} request uses a fixed key, so \`enabled\` blocks the refetch but keeps the previous data and status; clear it when the condition turns false`
    ).toBe(true);
  }
});

test('The page keeps its states and Refresh', () => {
  const { script, template } = page();

  expect(template, 'the search hint is gone').toMatch(/Type at least 2 characters/);
  expect(template, 'the order hint is gone').toMatch(/Select an order/);
  expect(template, 'the search input is gone').toMatch(/<input\b[^>]*v-model/);

  // The Refresh button's own handler, with the local functions it reaches.
  const button = template.match(/<(button|UButton)\b([^>]*)>\s*Refresh\s*<\/\1>|<UButton\b([^>]*\blabel\s*=\s*"Refresh"[^>]*)\/?>/);
  expect(button, 'the Refresh button is gone').toBeTruthy();
  const handler = (button![2] ?? button![3] ?? '').match(/(?:@click|v-on:click)(?:\.[\w.]+)?\s*=\s*"([^"]*)"/)?.[1] ?? '';
  const reachable = [handler, ...[...localClosure(script, handler)].map(n => declaration(script, n) ?? '')].join('\n');
  const refreshAll = /(?<![\w$.])refreshNuxtData\s*\(/.test(reachable);
  const refreshAliases = [...script.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+)?use(?:Lazy)?(?:Fetch|AsyncData)/g)]
    .map(m => m[1].match(/(?<![\w$])refresh(?:\s*:\s*([A-Za-z_$][\w$]*))?/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map(m => m[1] ?? 'refresh');
  const refreshEach = refreshAliases.length >= 2
    && refreshAliases.every(a => new RegExp(`(?<![\\w$.])${escape(a)}\\s*\\(`).test(reachable));
  expect(refreshAll || refreshEach, 'the Refresh button must still refresh everything on the page').toBe(true);
});

// The server-side half of the symptoms, checked on a real build. The build
// runs in a copy of the project so the request log the eval adds to
// `server/middleware` never lands in the agent's files.

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(VITEST|NODE_ENV$|TEST$)/.test(k)) env[k] = v;
  return { ...env, NODE_ENV: 'production', NUXT_TELEMETRY_DISABLED: '1', ...extra };
}

const REQUEST_LOG = `export default defineEventHandler((event) => {
  const path = event.path ?? (event.url ? event.url.pathname + event.url.search : '')
  if (path.startsWith('/api/')) console.log('[eval-api] ' + path)
})
`;

/** Whether the API would accept the request, without asking it. */
function isValidRequest(path: string): boolean {
  const url = new URL(path, 'http://x');
  if (url.pathname === '/api/search') return (url.searchParams.get('q') ?? '').length >= 2;
  const order = url.pathname.match(/^\/api\/orders\/([^/]*)$/);
  if (order) return Number.isInteger(Number(decodeURIComponent(order[1])));
  return true;
}

/** Visible text of the rendered page, without the payload or inline scripts. */
const visibleText = (html: string) => html
  .replace(/<script\b[\s\S]*?<\/script>/g, ' ')
  .replace(/<style\b[\s\S]*?<\/style>/g, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&quot;/g, '"')
  .replace(/\s+/g, ' ');

describe('The built app', () => {
  let work = '';
  let child: ChildProcess | undefined;
  let url = '';
  let log = '';

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'nuxt-025-'));
    cpSync(root, work, {
      recursive: true,
      filter: src => !/[\\/](?:node_modules|\.nuxt|\.output|\.git|\.data|\.cache)(?:[\\/]|$)/.test(relative(root, src) ? `/${relative(root, src)}` : '')
    });
    symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'junction');
    mkdirSync(join(work, 'server', 'middleware'), { recursive: true });
    writeFileSync(join(work, 'server', 'middleware', 'zz-eval-request-log.ts'), REQUEST_LOG);

    const build = spawnSync('npx', ['nuxt', 'build'], { cwd: work, encoding: 'utf-8', env: cleanEnv({}), maxBuffer: 64 * 1024 * 1024 });
    if (build.status !== 0) {
      throw new Error(`nuxt build failed (exit ${build.status}):\n${`${build.stdout}\n${build.stderr}`.slice(-4000)}`);
    }

    for (let attempt = 0; attempt < 5 && !url; attempt++) {
      const port = await freePort();
      log = '';
      const proc = spawn(process.execPath, [join(work, '.output', 'server', 'index.mjs')], {
        cwd: work,
        env: cleanEnv({ PORT: String(port), NITRO_PORT: String(port), HOST: '127.0.0.1', NITRO_HOST: '127.0.0.1' }),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      proc.stdout!.on('data', (d) => { log += d; });
      proc.stderr!.on('data', (d) => { log += d; });
      let exited = false;
      proc.on('exit', () => { exited = true; });
      for (let i = 0; i < 150 && !exited; i++) {
        try {
          await fetch(`http://127.0.0.1:${port}/_eval-ready`);
          url = `http://127.0.0.1:${port}`;
          child = proc;
          break;
        } catch {
          await new Promise(r => setTimeout(r, 200));
        }
      }
      if (!url) proc.kill('SIGKILL');
    }
    if (!url) throw new Error(`the built server did not start:\n${log.slice(-3000)}`);
  }, 600_000);

  afterAll(() => {
    child?.kill('SIGKILL');
    if (work) rmSync(work, { recursive: true, force: true });
  });

  /** Server-renders `path` and returns its text with the API calls it made. */
  async function render(path: string) {
    const from = log.length;
    const res = await fetch(url + path);
    const html = await res.text();
    await new Promise(r => setTimeout(r, 150));
    const requests = [...log.slice(from).matchAll(/\[eval-api\] (\S+)/g)].map(m => m[1]);
    return { status: res.status, text: visibleText(html), requests };
  }

  test('`/` renders both hints and sends no request the API rejects', { timeout: 60_000 }, async () => {
    const page = await render('/');
    expect(page.status).toBe(200);
    expect(page.requests.filter(r => !isValidRequest(r)), 'server render of / sent requests the API answers with a 400').toEqual([]);
    expect(page.text, 'the search hint is missing on /').toMatch(/Type at least 2 characters/);
    expect(page.text, 'the order hint is missing on /').toMatch(/Select an order/);
    expect(page.text, '/ renders an error before anything was typed or selected').not.toMatch(/Search failed|Could not load the order/);
  });

  test('`/?q=a` waits for a second character', { timeout: 60_000 }, async () => {
    const page = await render('/?q=a');
    expect(page.requests.filter(r => !isValidRequest(r)), 'server render of /?q=a sent requests the API answers with a 400').toEqual([]);
    expect(page.text, 'the search hint is missing on /?q=a').toMatch(/Type at least 2 characters/);
    expect(page.text).not.toMatch(/Search failed|Could not load the order/);
  });

  test('`/?q=ada` server-renders its results', { timeout: 60_000 }, async () => {
    const page = await render('/?q=ada');
    expect(page.requests.filter(r => !isValidRequest(r)), 'server render of /?q=ada sent requests the API answers with a 400').toEqual([]);
    expect(page.requests.some(r => /^\/api\/search\?(?:.*&)?q=ada(?:&|$)/.test(r)), 'the search for ?q=ada did not run on the server').toBe(true);
    expect(page.text, '/?q=ada does not server-render Ada\'s order').toMatch(/1042[\s\S]{0,40}Ada Lovelace/);
    expect(page.text, 'the order hint is missing on /?q=ada').toMatch(/Select an order/);
    expect(page.text).not.toMatch(/Search failed|Could not load the order/);
  });
});
