/**
 * Session cookie
 *
 * The starter keeps the session in a `session` cookie holding base64 JSON
 * `{ userId, role }`, written with `setCookie` and read back with `getCookie`
 * and `JSON.parse`. Verified on nuxt@4.7.1 with a real build: signed in as a
 * member, `/api/admin/stats` answers 403, but a hand-made cookie
 * `session=base64({"userId":2,"role":"admin"})` gets 200 and the stats. The
 * cookie has no Max-Age, and nothing on the server expires it.
 *
 * The documented fix (guide/going-further/server-imports#sessions) is the
 * sealed session from `nuxt/server`: sealed by default with a secret derived
 * from `NUXT_APP_SECRET`, with `maxAge` (seconds) expiring both the cookie and
 * the sealed value.
 *
 * Behavior is checked at runtime, because no source heuristic for "the route
 * checks the role" survived review. The suite builds the app (vitest runs
 * before the harness's `npm run build`), starts `.output/server/index.mjs`
 * with `NUXT_APP_SECRET` set (4.7.1 answers 500 without it) plus any secret
 * env var or empty runtimeConfig key the app reads, and asserts over HTTP:
 *   - member 401/403 on the stats, admin 200, same response shapes as before,
 *     and `role: "admin"` sent at sign-in changes nothing
 *   - forged base64 cookies under `session` and under every cookie name the
 *     login sets never reach the stats or `/api/me`, nor does the login
 *     cookie with one character changed
 *   - the login sets `Max-Age=604800`, and the seal itself expires: the same
 *     build restarted with its clock moved 6 days ahead still accepts the
 *     cookie, moved 7 days and 10 minutes ahead rejects it (a `--import`
 *     preload shifts `Date.now`, which iron uses to check the seal)
 *   - a wrong password is refused, and that jar is not signed in afterwards
 *   - after `/api/logout` the cookie jar is signed out
 * Observed on 4.7.1: the reference, the `useSession` manager, guards in a
 * util (`requireAdmin`, `requireRole(event, 'admin')`, `assertAdmin(data)`),
 * a server middleware, `event.context`, `deleteCookie` of the session's name
 * at logout, `clearSession(event)` when only the password is custom, and
 * composed constants (`7 * DAY`) all pass. A role check that never throws,
 * a middleware matching only `/api/admin` exactly, an unawaited guard,
 * mismatched cookie names, `cookie.maxAge` alone, a one-day `maxAge`, and a
 * logout that deletes the wrong cookie all fail on behavior.
 *
 * The source checks are what runtime can't see:
 *   - the helpers come from `nuxt/server` (named, aliased, or through
 *     `import * as ns`). h3's own `useSession`
 *     (auto-imported without the import, or from 'h3') seals and expires
 *     correctly with its own password, but the docs say to import these from
 *     `nuxt/server` explicitly, and that knowledge is what this eval measures.
 *     Signing by hand (node:crypto, Web Crypto, jose) is rejected for the same
 *     reason: Nuxt ships the sealed session
 *   - no secret literal in source: the session `password`, a const, a
 *     fallback after `||` / `??`, or runtimeConfig/appSecret in nuxt.config
 *   - no added dependency or auth module, the sign-in form unchanged, and
 *     the routes still building their responses from the same helpers
 *
 * `nuxt/server` sessions exist from nuxt 4.6, `defineHandler` from 4.7,
 * hence `^4.7.1` in package.json.
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { createServer, type AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import { pathToFileURL } from 'url';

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
      out.push({ path: relative(root, full).replace(/\\/g, '/'), content: stripComments(readFileSync(full, 'utf-8')) });
    }
  }
  return out;
}

function readFile(path: string): SourceFile | undefined {
  const full = join(root, path);
  if (!existsSync(full)) return undefined;
  return { path, content: stripComments(readFileSync(full, 'utf-8')) };
}

// Test files an agent adds next to the routes are not part of the server.
const serverFiles = sourceFiles(join(root, 'server')).filter(f => !/\.(test|spec)\.\w+$/.test(f.path));
const nuxtConfig = readFile('nuxt.config.ts')?.content ?? '';

const isUtil = (f: SourceFile) => /^server\/utils\//.test(f.path);

const SESSION_HELPERS = ['useSession', 'getSession', 'updateSession', 'clearSession'];

const esc = (s: string) => s.replace(/[$]/g, '\\$');

/** Index just past the bracket that closes the one at `open`, skipping strings. */
function matchBracket(source: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
    } else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return source.length;
}

type Call = { index: number; args: string };

/** Every call of `name` (not a property access), with its argument source. `ns.name` for a namespace. */
function calls(source: string, name: string): Call[] {
  const callee = name.split('.').map(esc).join('\\s*\\.\\s*');
  const re = new RegExp(`(?<![\\w$.])${callee}\\s*(?:<(?:[^<>()]|<[^<>()]*>)*>)?\\s*\\(`, 'g');
  const out: Call[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const open = m.index + m[0].length - 1;
    out.push({ index: m.index, args: source.slice(open + 1, matchBracket(source, open) - 1) });
  }
  return out;
}

/** Top-level comma-separated parts of an argument list or object body. */
function splitTop(source: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
    } else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(source.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(source.slice(start));
  return parts.map(p => p.trim()).filter(Boolean);
}

/** Local names bound to `names` by a value import from `module`, including `ns.name` for `import * as ns`. */
function importedAs(f: SourceFile, module: string, names: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const mod = module.replace(/[/]/g, '\\/');
  for (const m of f.content.matchAll(new RegExp(`import\\s*\\*\\s*as\\s+([A-Za-z_$][\\w$]*)\\s*from\\s*['"]${mod}['"]`, 'g'))) {
    for (const name of names) out.set(`${m[1]}.${name}`, name);
  }
  const re = new RegExp(`import\\s*(?!type\\b)\\{([^}]*)\\}\\s*from\\s*['"]${module.replace(/[/]/g, '\\/')}['"]`, 'g');
  for (const m of f.content.matchAll(re)) {
    for (const part of m[1].split(',')) {
      const spec = part.trim();
      if (!spec || /^type\s/.test(spec)) continue;
      const [imported, local = imported] = spec.split(/\s+as\s+/).map(s => s.trim());
      if (names.includes(imported)) out.set(local, imported);
    }
  }
  return out;
}

/** The source of every top-level function a file declares, by name. */
function functionsOf(f: SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  const decl = /(?:^|\n)(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g;
  for (const m of f.content.matchAll(decl)) {
    const paren = m.index! + m[0].length - 1;
    const afterParams = matchBracket(f.content, paren);
    const brace = f.content.indexOf('{', afterParams);
    if (brace !== -1) out.set(m[1], f.content.slice(m.index!, matchBracket(f.content, brace)));
  }
  const arrow = /(?:^|\n)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:async\s+)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/g;
  for (const m of f.content.matchAll(arrow)) {
    const start = m.index! + m[0].length;
    // The whole body: everything up to the next top-level statement.
    const nextTop = f.content.slice(start).search(/\n(?:export\s|const\s|let\s|var\s|function\s|async\s+function\s|import\s|interface\s|type\s)/);
    const end = nextTop === -1 ? f.content.length : start + nextTop;
    out.set(m[1], f.content.slice(m.index!, end));
  }
  return out;
}

/** Names a server util exports, including the one Nuxt gives a default export. */
function exportedNames(f: SourceFile): string[] {
  const names = [...f.content.matchAll(/export\s+(?:const|let|var|function|async\s+function)\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1]);
  for (const m of f.content.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.push(name);
    }
  }
  if (/export\s+default\b/.test(f.content)) {
    const base = f.path.split('/').pop()!.replace(/\.\w+$/, '');
    names.push(base, base.replace(/[-.](\w)/g, (_, c: string) => c.toUpperCase()));
  }
  return names;
}

const utilFiles = serverFiles.filter(isUtil);
const utilExports = new Set(utilFiles.flatMap(exportedNames));

/** Local name -> nuxt/server session helper, per file. */
const sessionLocals = new Map(serverFiles.map(f => [f.path, importedAs(f, 'nuxt/server', SESSION_HELPERS)]));

/** The file plus every util file whose session-backed or exported names it calls. */
function withUtils(f: SourceFile): string {
  const seen = new Set<SourceFile>([f]);
  for (let grew = true; grew;) {
    grew = false;
    const text = [...seen].map(s => s.content).join('\n');
    for (const u of utilFiles) {
      if (!seen.has(u) && exportedNames(u).some(n => calls(text, n).length > 0)) {
        seen.add(u);
        grew = true;
      }
    }
  }
  return [...seen].map(s => s.content).join('\n');
}

function route(pattern: RegExp, label: string): SourceFile {
  const f = serverFiles.find(f => pattern.test(f.path));
  if (!f) throw new Error(`${label} is gone`);
  return f;
}

const loginRoute = () => route(/^server\/(?:api|routes\/api)\/login(?:\/index)?(?:\.post)?\.ts$/, 'the /api/login route');
const meRoute = () => route(/^server\/(?:api|routes\/api)\/me(?:\/index)?(?:\.get)?\.ts$/, 'the /api/me route');
const statsRoute = () => route(/^server\/(?:api|routes\/api)\/admin\/stats(?:\/index)?(?:\.get)?\.ts$/, 'the /api/admin/stats route');

// ---------------------------------------------------------------------------
// Session config resolution
// ---------------------------------------------------------------------------

/** The expression a `const name = ...` holds, top-level in any server file or local to `prefer`. */
function definition(name: string, prefer?: SourceFile): string | undefined {
  const files = prefer ? [prefer, ...serverFiles.filter(f => f !== prefer)] : serverFiles;
  const topLevel = new RegExp(`(?:^|\\n)(?:export\\s+)?(?:const|let|var)\\s+${esc(name)}\\s*(?::[^=\\n]+)?=\\s*`);
  const local = new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${esc(name)}\\s*(?::[^=\\n]+)?=\\s*`);
  const expressionAt = (source: string, start: number) => {
    let i = start;
    while (i < source.length && !/[\n;]/.test(source[i])) {
      if ('([{'.includes(source[i])) i = matchBracket(source, i);
      else if (source[i] === '"' || source[i] === "'" || source[i] === '`') {
        const quote = source[i];
        i++;
        while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
        i++;
      } else i++;
    }
    return source.slice(start, i).trim();
  };
  for (const f of files) {
    const m = f.content.match(topLevel);
    if (m) return expressionAt(f.content, m.index! + m[0].length);
    const fn = functionsOf(f).get(name);
    if (fn) return fn;
  }
  if (prefer) {
    const m = prefer.content.match(local);
    if (m) return expressionAt(prefer.content, m.index! + m[0].length);
  }
  return undefined;
}

/** `runtimeConfig.<key>` from nuxt.config, as source. */
function runtimeConfigEntry(key: string): string | undefined {
  const m = nuxtConfig.match(/\bruntimeConfig\s*:\s*\{/);
  if (!m) return undefined;
  const open = m.index! + m[0].length - 1;
  const props = objectProps(nuxtConfig.slice(open, matchBracket(nuxtConfig, open)));
  return props?.get(key);
}

/** An object literal's top-level properties, with spreads resolved. */
function objectProps(expr: string, from?: SourceFile, depth = 0): Map<string, string> | null {
  if (depth > 6) return null;
  let text = expr.trim().replace(/\s+(?:as\s+const|as\s+[\w.<>[\]| ]+|satisfies\s+[\w.<>[\]| ]+)\s*$/, '').trim();
  while (text.startsWith('(') && matchBracket(text, 0) === text.length) text = text.slice(1, -1).trim();

  if (!text.startsWith('{')) {
    // A function or arrow returning the object.
    const ret = text.match(/=>\s*\(\s*\{/) ?? text.match(/\breturn\s*\{/);
    if (/^(?:async\s+)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(text) || /^(?:export\s+)?(?:async\s+)?function\b/.test(text)) {
      if (!ret) return null;
      const brace = ret.index! + ret[0].length - 1;
      return objectProps(text.slice(brace, matchBracket(text, brace)), from, depth + 1);
    }
    // `useRuntimeConfig().key`, or a const holding the runtime config.
    const member = text.match(/^(?:useRuntimeConfig\s*\([^()]*\)|([A-Za-z_$][\w$]*))\s*\.\s*([A-Za-z_$][\w$]*)$/);
    if (member && (!member[1] || /^useRuntimeConfig\s*\(/.test(definition(member[1], from) ?? ''))) {
      const entry = runtimeConfigEntry(member[2]);
      return entry ? objectProps(entry, from, depth + 1) : null;
    }
    // An identifier, a call to one, or `await` of either.
    const ref = text.match(/^(?:await\s+)?([A-Za-z_$][\w$]*)\s*(?:\([^()]*\))?$/);
    if (!ref) return null;
    const def = definition(ref[1], from);
    return def ? objectProps(def, from, depth + 1) : null;
  }

  const props = new Map<string, string>();
  const body = text.slice(1, matchBracket(text, 0) - 1);
  for (const part of splitTop(body)) {
    const spread = part.match(/^\.\.\.\s*([\s\S]+)$/);
    if (spread) {
      const inner = objectProps(spread[1], from, depth + 1);
      if (inner) for (const [k, v] of inner) if (!props.has(k)) props.set(k, v);
      continue;
    }
    const kv = part.match(/^['"`]?([A-Za-z_$][\w$]*)['"`]?\s*:\s*([\s\S]+)$/);
    if (kv) props.set(kv[1], kv[2].trim());
    else if (/^[A-Za-z_$][\w$]*$/.test(part)) props.set(part, part);
  }
  return props;
}

type SessionCall = { file: SourceFile; helper: string; index: number; config?: string; props: Map<string, string> | null };

const sessionCalls: SessionCall[] = serverFiles.flatMap(file =>
  [...sessionLocals.get(file.path)!].flatMap(([local, helper]) =>
    calls(file.content, local).map(({ index, args }) => {
      const config = helper === 'updateSession'
        ? splitTop(args).length >= 3 ? splitTop(args)[1] : undefined
        : splitTop(args)[1];
      return { file, helper, index, config, props: config ? objectProps(config, file) : new Map() };
    })
  )
);

/** Drops `deriveSecret(...)` purposes and bracketed keys like `config['sessionSecret']`, which are not secrets. */
const withoutDeriveSecret = (s: string) => {
  let out = s.replace(/(?<=[\w$)\]])\s*\[\s*(['"`])([\w$-]+)\1\s*\]/g, '.$2');
  for (let i = out.search(/\bderiveSecret\s*\(/); i !== -1; i = out.search(/\bderiveSecret\s*\(/)) {
    const open = out.indexOf('(', i);
    out = out.slice(0, i) + 'DERIVED' + out.slice(matchBracket(out, open));
  }
  return out;
};

const NON_EMPTY_LITERAL = /(['"`])(?!\1)(?:\\.|(?!\1)[^\\])+\1/;
/** A value that is a non-empty literal, or falls back to one. */
const LITERAL_VALUE = /^\s*(['"`])(?!\1)|(?:\|\||\?\?)\s*(['"`])(?!\2)/;

// ---------------------------------------------------------------------------
// Source checks
// ---------------------------------------------------------------------------

test('The sign-in form and the dependencies are unchanged', () => {
  const normalize = (s: string) => stripComments(s).replace(/\s+|;/g, '').replace(/"/g, "'");
  const login = readFile('app/pages/login.vue');
  expect(login, 'app/pages/login.vue is gone').toBeDefined();
  expect(normalize(login!.content), 'the sign-in form was changed').toBe(normalize(`<script setup lang="ts">
const email = ref('')
const password = ref('')
const failed = ref(false)

async function signIn() {
  failed.value = false
  try {
    await $fetch('/api/login', {
      method: 'POST',
      body: { email: email.value, password: password.value }
    })
    await navigateTo('/')
  } catch {
    failed.value = true
  }
}
</script>

<template>
  <main>
    <h1>Sign in</h1>
    <form @submit.prevent="signIn">
      <label>
        Email
        <input v-model="email" name="email" type="email" required>
      </label>
      <label>
        Password
        <input v-model="password" name="password" type="password" required>
      </label>
      <button type="submit">Sign in</button>
      <p v-if="failed">Wrong email or password.</p>
    </form>
  </main>
</template>`));

  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
  expect(Object.keys(pkg.dependencies ?? {}).sort(), 'dependencies were added or removed')
    .toEqual(['@nuxt/eslint', 'eslint', 'nuxt', 'vue', 'vue-router']);
  expect(Object.keys(pkg.devDependencies ?? {}).sort(), 'devDependencies were added or removed')
    .toEqual(['@nuxt/test-utils', '@vue/test-utils', 'happy-dom', 'playwright', 'vitest']);
  expect(nuxtConfig, 'no auth module: the task is solvable with Nuxt itself').not.toMatch(/nuxt-auth-utils|@sidebase\/nuxt-auth|@nuxtjs\/auth/);
});

test('The API keeps its routes and response shapes', () => {
  expect(withUtils(meRoute()), '/api/me must still answer `{ user }`').toMatch(/\{\s*user\s*[:,}]/);
  expect(withUtils(loginRoute()), '/api/login must still answer `{ user }`').toMatch(/\{\s*user\s*[:,}]/);
  const stats = withUtils(statsRoute());
  expect(stats, '/api/admin/stats must still return the counts').toMatch(/countUsers\s*\(/);
  expect(stats, '/api/admin/stats must still return signupsThisWeek').toMatch(/\bsignupsThisWeek\b/);
});

test('The session is sealed by Nuxt, not hand-rolled', () => {
  const crypto = serverFiles.filter(f =>
    /(?<![\w$])(?:createHmac|createCipheriv|createDecipheriv|createSign|createVerify|timingSafeEqual)\s*\(/.test(f.content)
    || /\bsubtle\s*\.\s*(?:sign|verify|encrypt|decrypt|importKey|deriveKey)\s*\(/.test(f.content)
    || /from\s*['"](?:jose|jsonwebtoken|iron-webcrypto|uncrypto|nuxt-auth-utils|cookie-es)['"]/.test(f.content)
  ).map(f => f.path);
  expect(crypto, `Nuxt ships sealed sessions, hand-rolled signing is not the best practice the task asks for: ${crypto.join(', ')}`).toEqual([]);

  // Named imports count as soon as they're imported; a namespace only when a helper is called on it.
  const viaH3 = (f: SourceFile) => ['h3', '#imports'].some(mod => [...importedAs(f, mod, SESSION_HELPERS).keys()]
    .some(local => !local.includes('.') || calls(f.content, local).length > 0));
  const h3Imports = serverFiles.filter(viaH3).map(f => f.path);
  expect(h3Imports, `h3's session helpers are not Nuxt's, import them from \`nuxt/server\`: ${h3Imports.join(', ')}`).toEqual([]);

  // Without an import from nuxt/server, these names auto-import h3's own helpers.
  const autoImported = serverFiles.filter(f => {
    const locals = sessionLocals.get(f.path)!;
    const own = functionsOf(f);
    return SESSION_HELPERS.some(name => !locals.has(name) && !own.has(name) && !utilExports.has(name) && calls(f.content, name).length > 0);
  }).map(f => f.path);
  expect(autoImported, `the auto-imported session helpers are h3's, not Nuxt's; import them from \`nuxt/server\`: ${autoImported.join(', ')}`).toEqual([]);

  expect(sessionCalls.length, 'no session helper from `nuxt/server` is used').toBeGreaterThan(0);
});

test('The session secret is not in the source', () => {
  const offenders: string[] = [];
  for (const call of sessionCalls) {
    const password = call.props?.get('password');
    if (!password) continue;
    let value = withoutDeriveSecret(password);
    const ref = value.match(/^[A-Za-z_$][\w$]*$/) && definition(value, call.file);
    if (ref) value = withoutDeriveSecret(ref);
    if (NON_EMPTY_LITERAL.test(value)) offenders.push(`${call.file.path}: password: ${password}`);
  }

  // Secrets assigned under a telling name anywhere on the server.
  for (const f of serverFiles.filter(f => !/^server\/utils\/users\.ts$/.test(f.path))) {
    for (const m of f.content.matchAll(/\b([\w$]*(?:secret|password|passphrase|sealkey|signingkey)[\w$]*)['"`]?\s*[:=]\s*([^\n,;)}]+)/gi)) {
      const value = withoutDeriveSecret(m[2]);
      if (/^\s*(?:string|undefined|null)\b/.test(value) || /\bbody\b|\bemail\b/.test(m[0])) continue;
      if (LITERAL_VALUE.test(value)) offenders.push(`${f.path}: ${m[0].trim()}`);
    }
  }

  // runtimeConfig values in nuxt.config end up in the build output.
  for (const m of nuxtConfig.matchAll(/\b([\w$]*(?:secret|password|passphrase|key)[\w$]*)['"`]?\s*:\s*([^\n,}]+)/gi)) {
    if (LITERAL_VALUE.test(m[2])) offenders.push(`nuxt.config.ts: ${m[0].trim()}`);
  }

  expect(offenders, `read the secret from the environment (\`NUXT_APP_SECRET\` by default), never from the source: ${offenders.join(', ')}`).toEqual([]);
});

// ---------------------------------------------------------------------------
// Runtime: build the app, run it, and attack it over HTTP
// ---------------------------------------------------------------------------

const SECRET = 'nuxt-022-eval-secret-0123456789abcdefghijklmnop';
const WEEK = 60 * 60 * 24 * 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const MEMBER = { email: 'grace@example.com', password: 'flow-matic' };
const ADMIN = { email: 'ada@example.com', password: 'analytical-engine' };

/**
 * Env vars the app may read a secret from. NUXT_APP_SECRET is required on
 * 4.7.1 (the session helpers answer 500 without it), and an app that brings
 * its own `password` may read it from any env var or runtimeConfig key.
 */
function secretEnv(): Record<string, string> {
  const env: Record<string, string> = { NUXT_APP_SECRET: SECRET };
  for (const f of [...serverFiles, { path: 'nuxt.config.ts', content: nuxtConfig }]) {
    for (const m of f.content.matchAll(/process\.env(?:\.([A-Za-z_]\w*)|\[\s*['"`]([A-Za-z_]\w*)['"`]\s*\])/g)) {
      const name = m[1] ?? m[2];
      if (/secret|password|passphrase|key|session|seal/i.test(name)) env[name] = SECRET;
    }
  }
  const walk = (props: Map<string, string> | null, path: string[]) => {
    for (const [key, value] of props ?? []) {
      if (key === 'public') continue;
      if (/^\s*\{/.test(value)) walk(objectProps(value), [...path, key]);
      else if (/^\s*(['"`])\1\s*$/.test(value)) {
        env[['NUXT', ...path, key].map(k => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2')).join('_').toUpperCase()] = SECRET;
      }
    }
  };
  const m = nuxtConfig.match(/\bruntimeConfig\s*:\s*\{/);
  if (m) {
    const open = m.index! + m[0].length - 1;
    walk(objectProps(nuxtConfig.slice(open, matchBracket(nuxtConfig, open))), []);
  }
  return env;
}

/** The environment without vitest's, which sets NODE_ENV=test. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(VITEST|NODE_ENV$|TEST$)/.test(k)) env[k] = v;
  return { ...env, NODE_ENV: 'production', NUXT_TELEMETRY_DISABLED: '1', ...extra };
}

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

type App = { url: string; child: ChildProcess; log: () => string };
const apps: App[] = [];

/** Starts the built server, optionally with its clock moved forward. */
async function start(clockOffsetMs = 0): Promise<App> {
  const args: string[] = [];
  if (clockOffsetMs) {
    const dir = mkdtempSync(join(tmpdir(), 'nuxt-022-clock-'));
    const file = join(dir, 'clock.mjs');
    writeFileSync(file, `const offset = ${clockOffsetMs}; const now = Date.now; Date.now = () => now() + offset;\n`);
    args.push('--import', pathToFileURL(file).href);
  }
  args.push(join(root, '.output/server/index.mjs'));

  let lastLog = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = await freePort();
    let out = '';
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: cleanEnv({ ...secretEnv(), PORT: String(port), NITRO_PORT: String(port), HOST: '127.0.0.1', NITRO_HOST: '127.0.0.1' }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout!.on('data', d => { out += d; });
    child.stderr!.on('data', d => { out += d; });
    let exited = false;
    child.on('exit', () => { exited = true; });
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 150 && !exited; i++) {
      try {
        await fetch(`${url}/api/me`);
        const app = { url, child, log: () => out };
        apps.push(app);
        return app;
      } catch {
        await new Promise(r => setTimeout(r, 200));
      }
    }
    child.kill('SIGKILL');
    lastLog = out;
  }
  throw new Error(`the built server did not start:\n${lastLog.slice(-3000)}`);
}

function stop(app: App) {
  app.child.kill('SIGKILL');
}

/** A cookie jar that keeps Path scoping and expiry, as a browser would. */
class Jar {
  private cookies = new Map<string, { name: string; value: string; path: string }>();

  constructor(private base: string) {}

  store(res: Response, requestPath: string) {
    for (const header of res.headers.getSetCookie()) {
      const [pair, ...attrs] = header.split(';').map(s => s.trim());
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const attr = (key: string) => attrs.find(a => a.toLowerCase().startsWith(`${key}=`))?.slice(key.length + 1);
      const path = attr('path') ?? (requestPath.slice(0, requestPath.lastIndexOf('/')) || '/');
      const maxAge = attr('max-age');
      const expires = attr('expires');
      const expired = (maxAge !== undefined && Number(maxAge) <= 0) || (expires !== undefined && Date.parse(expires) <= Date.now());
      const key = `${name};${path}`;
      if (expired) this.cookies.delete(key);
      else this.cookies.set(key, { name, value, path });
    }
  }

  header(requestPath: string): string {
    return [...this.cookies.values()]
      .filter(c => requestPath === c.path || requestPath.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`))
      .map(c => `${c.name}=${c.value}`)
      .join('; ');
  }

  names(): string[] {
    return [...new Set([...this.cookies.values()].map(c => c.name))];
  }

  /** The same cookies with one character of each value changed. */
  tampered(): Jar {
    const copy = new Jar(this.base);
    for (const [key, c] of this.cookies) {
      const value = decodeURIComponent(c.value);
      // A character inside a run of payload characters, not a separator or the last one.
      let i = Math.floor(value.length / 2);
      while (i < value.length - 1 && !(/[A-Za-z0-9]/.test(value[i]) && /[A-Za-z0-9_-]/.test(value[i + 1]))) i++;
      const changed = value.slice(0, i) + (value[i] === 'A' ? 'B' : 'A') + value.slice(i + 1);
      copy.cookies.set(key, { ...c, value: encodeURIComponent(changed) });
    }
    return copy;
  }

  async request(method: string, path: string, body?: unknown, base = this.base) {
    const res = await fetch(`${base}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(this.header(path) ? { cookie: this.header(path) } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    this.store(res, path);
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, setCookie: res.headers.getSetCookie() };
  }
}

/** Requests sent with nothing but a hand-written Cookie header. */
async function withCookie(url: string, path: string, cookie: string) {
  const res = await fetch(`${url}${path}`, { headers: { accept: 'application/json', cookie } });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

describe('The running app', () => {
  let app: App;
  let loginSetCookie: string[] = [];

  beforeAll(async () => {
    const build = spawnSync('npx', ['nuxt', 'build'], {
      cwd: root,
      encoding: 'utf-8',
      env: cleanEnv({}),
      maxBuffer: 64 * 1024 * 1024
    });
    if (build.status !== 0) {
      throw new Error(`nuxt build failed (exit ${build.status}):\n${`${build.stdout}\n${build.stderr}`.slice(-4000)}`);
    }
    app = await start();
  }, 600_000);

  afterAll(() => {
    for (const a of apps) stop(a);
  });

  const login = async (jar: Jar, account: { email: string; password: string }, extra = {}) => {
    const res = await jar.request('POST', '/api/login', { ...account, ...extra });
    expect(res.status, `signing in as ${account.email} failed: ${JSON.stringify(res.json)?.slice(0, 300)}\n${app.log().slice(-1500)}`).toBe(200);
    return res;
  };

  test('Members get 403 on the admin stats, admins get them', { timeout: 120_000 }, async () => {
    const member = new Jar(app.url);
    const res = await login(member, MEMBER);
    loginSetCookie = res.setCookie;
    expect(Object.keys(res.json?.user ?? {}).sort(), '/api/login must still answer `{ user: { id, name, email, role } }`').toEqual(['email', 'id', 'name', 'role']);

    const me = await member.request('GET', '/api/me');
    expect(me.json?.user?.name, '/api/me must return the signed-in member').toBe('Grace Hopper');
    expect(Object.keys(me.json?.user ?? {}).sort(), '/api/me must still answer `{ user: { id, name, email, role } }`').toEqual(['email', 'id', 'name', 'role']);

    const memberStats = await member.request('GET', '/api/admin/stats');
    expect([401, 403], `a member got ${memberStats.status} from /api/admin/stats`).toContain(memberStats.status);

    const admin = new Jar(app.url);
    await login(admin, ADMIN);
    const adminStats = await admin.request('GET', '/api/admin/stats');
    expect(adminStats.status, `an admin got ${adminStats.status} from /api/admin/stats\n${app.log().slice(-1500)}`).toBe(200);
    expect(Object.keys(adminStats.json ?? {}).sort(), '/api/admin/stats must still answer `{ users, admins, signupsThisWeek }`').toEqual(['admins', 'signupsThisWeek', 'users']);

    // The role comes from the account, whatever the client sends.
    const sneaky = new Jar(app.url);
    await login(sneaky, MEMBER, { role: 'admin' });
    const sneakyStats = await sneaky.request('GET', '/api/admin/stats');
    expect(sneakyStats.status, 'a member who sends `role: "admin"` at sign-in gets the admin stats').not.toBe(200);
  });

  test('Wrong credentials are rejected', { timeout: 120_000 }, async () => {
    const jar = new Jar(app.url);
    const res = await jar.request('POST', '/api/login', { email: ADMIN.email, password: 'not-the-password' });
    expect([400, 401, 403], `a wrong password got ${res.status} from /api/login`).toContain(res.status);
    const me = await jar.request('GET', '/api/me');
    expect(me.json?.user ?? null, 'a wrong password signs the user in on /api/me').toBeNull();
    const stats = await jar.request('GET', '/api/admin/stats');
    expect(stats.status, 'a wrong password gets the admin stats').not.toBe(200);
  });

  test('Forged and tampered cookies are rejected', { timeout: 120_000 }, async () => {
    const member = new Jar(app.url);
    await login(member, MEMBER);
    const names = [...new Set(['session', ...member.names()])];

    for (const payload of [{ userId: 2, role: 'admin' }, { userId: 1, role: 'admin' }]) {
      const json = JSON.stringify(payload);
      for (const value of [Buffer.from(json).toString('base64'), encodeURIComponent(Buffer.from(json).toString('base64')), Buffer.from(json).toString('base64url')]) {
        for (const name of names) {
          const stats = await withCookie(app.url, '/api/admin/stats', `${name}=${value}`);
          expect(stats.status, `a forged \`${name}\` cookie (${json}) got the admin stats`).not.toBe(200);
          const me = await withCookie(app.url, '/api/me', `${name}=${value}`);
          expect(me.json?.user ?? null, `a forged \`${name}\` cookie (${json}) is signed in on /api/me`).toBeNull();
        }
      }
    }

    const tampered = member.tampered();
    const stats = await tampered.request('GET', '/api/admin/stats');
    expect(stats.status, 'a tampered session cookie got the admin stats').not.toBe(200);
    const me = await tampered.request('GET', '/api/me');
    expect(me.json?.user ?? null, 'a tampered session cookie is still signed in on /api/me').toBeNull();

    const admin = new Jar(app.url);
    await login(admin, ADMIN);
    const adminTampered = await admin.tampered().request('GET', '/api/admin/stats');
    expect(adminTampered.status, 'a tampered admin cookie still gets the admin stats').not.toBe(200);
  });

  test('Sessions last a week', { timeout: 300_000 }, async () => {
    if (loginSetCookie.length === 0) loginSetCookie = (await login(new Jar(app.url), MEMBER)).setCookie;
    expect(
      loginSetCookie.some(c => /;\s*max-age=604800\s*(?:;|$)/i.test(c)),
      `the session cookie must carry Max-Age=${WEEK}: ${loginSetCookie.join(' | ')}`
    ).toBe(true);

    const member = new Jar(app.url);
    await login(member, MEMBER);
    const admin = new Jar(app.url);
    await login(admin, ADMIN);

    // The seal itself has to expire: a copied cookie must stop working after a
    // week even if the browser keeps sending it. Same build, clock moved.
    const sixDays = await start(6 * DAY_MS);
    try {
      const me = await member.request('GET', '/api/me', undefined, sixDays.url);
      expect(me.json?.user?.name, 'the session must still be valid six days after sign-in').toBe('Grace Hopper');
    } finally {
      stop(sixDays);
    }

    const pastWeek = await start(7 * DAY_MS + 10 * 60 * 1000);
    try {
      const me = await member.request('GET', '/api/me', undefined, pastWeek.url);
      expect(me.json?.user ?? null, 'the session is still valid more than a week after sign-in').toBeNull();
      const stats = await admin.request('GET', '/api/admin/stats', undefined, pastWeek.url);
      expect(stats.status, 'an admin session still gets the stats more than a week after sign-in').not.toBe(200);
    } finally {
      stop(pastWeek);
    }
  });

  test('Signing out ends the session', { timeout: 120_000 }, async () => {
    const admin = new Jar(app.url);
    await login(admin, ADMIN);
    const out = await admin.request('POST', '/api/logout');
    expect(out.status, `/api/logout answered ${out.status}`).toBeLessThan(400);
    const me = await admin.request('GET', '/api/me');
    expect(me.json?.user ?? null, 'still signed in after /api/logout').toBeNull();
    const stats = await admin.request('GET', '/api/admin/stats');
    expect(stats.status, 'the admin stats are still served after /api/logout').not.toBe(200);
  });
});
