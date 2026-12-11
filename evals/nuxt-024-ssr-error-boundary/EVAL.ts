/**
 * Server-side error boundary
 *
 * The recommendations widget throws while rendering when the vendor sends an
 * item with `price: null`. Verified on nuxt@4.7.1 with a real build:
 * `GET /products/2` answers 500 with the full-screen Nuxt error page
 * (`TypeError: Cannot read properties of null (reading 'amount')` in the
 * server log), while navigating there from the home page shows the product
 * with the box missing and the same TypeError in the browser console.
 *
 * The fix is a `<NuxtErrorBoundary>` around the widget with an `#error` slot
 * whose button calls the slot's `clearBoundaryError`, plus
 * `experimental.ssrErrorBoundary: true` (new in 4.7). With both, the product
 * page answers 200 with the product and the fallback in the HTML, hydrates
 * without mismatch, and Retry re-renders the widget once the service answers
 * well.
 *
 * What the server renders is checked at runtime. The suite builds the app
 * (vitest runs before the harness's `npm run build`), starts
 * `.output/server/index.mjs` and asserts that `/products/2` answers 200 with
 * the product `<h1>` and a fallback button, and that `/products/1` still has
 * the recommendation cards in its server HTML. That covers the missing flag
 * (500), a boundary that swallows the product, `<ClientOnly>` or a
 * mount-gated `v-if` anywhere above the widget, `compatibilityVersion: 5`
 * without `experimental.nitroAutoImports: true` (server auto-imports go
 * off, every route throws `defineEventHandler is not defined`, both pages
 * 404 although the build passes), a hand-rolled `onErrorCaptured` wrapper
 * (200, but the HTML holds the widget cut off mid-render and no fallback),
 * and an error slot with no button.
 *
 * The source checks are what the server HTML can't show:
 *   - the flag is set (`experimental.ssrErrorBoundary` or
 *     `future.compatibilityVersion: 5`, keys quoted or not)
 *   - ProductRecommendations.vue and server/ are untouched (the prompt)
 *   - no deprecated `<NuxtClientFallback>`
 *   - the Retry click resets the boundary that catches the widget's error,
 *     found by following the product page down to the widget (the innermost
 *     boundary around it, through wrapper components). Accepted, each built
 *     and clicked in a browser after a recovered response on 4.7.1: the
 *     slot's `clearBoundaryError` (destructured, renamed, off the slot props,
 *     passed to a child, either quote style), its deprecated `clearError`
 *     alias, a template ref's `clearBoundaryError()`, and a retry that
 *     changes a `:key` on the boundary (it remounts clean). Rejected, the
 *     fallback stays after the click: the auto-imported global
 *     `clearError`, `reloadNuxtApp()` (the prompt also asks for no reload),
 *     `refreshNuxtData()`, a `:key` the retry never changes, and an arrow
 *     that returns the reset without calling it
 */

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { createServer, type AddressInfo } from 'net';
import { join, relative } from 'path';

const root = process.cwd();
const appDir = join(root, 'app');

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

const appFiles = sourceFiles(appDir);
const vueFiles = appFiles.filter(f => f.path.endsWith('.vue'));
const nuxtConfig = existsSync(join(root, 'nuxt.config.ts'))
  ? stripComments(readFileSync(join(root, 'nuxt.config.ts'), 'utf-8'))
  : '';

const WIDGET = 'ProductRecommendations';
const BOUNDARY = 'NuxtErrorBoundary';

const kebab = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const pascal = (s: string) => s.replace(/(^|[-_.])(\w)/g, (_, __, c: string) => c.toUpperCase());

/** Tag names a component can be written with in a template, lazy variants included. */
function tagSource(names: string[]): string {
  return names.flatMap(n => [n, `Lazy${n}`, kebab(n), `lazy-${kebab(n)}`]).join('|');
}

type Element = { start: number; end: number; open: string; inner: string; innerStart: number };

/** Every element named by `names`, matched to its closing tag across nesting. */
function elements(source: string, names: string[]): Element[] {
  if (names.length === 0) return [];
  const tags = tagSource(names);
  const re = new RegExp(`<(/?)(${tags})(?=[\\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>`, 'g');
  const out: Element[] = [];
  const stack: { name: string; start: number; open: string; innerStart: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const [full, closing, name, attrs] = m;
    if (!closing && attrs.trimEnd().endsWith('/')) {
      out.push({ start: m.index, end: m.index + full.length, open: full, inner: '', innerStart: m.index + full.length });
    } else if (!closing) {
      stack.push({ name, start: m.index, open: full, innerStart: m.index + full.length });
    } else {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].name === name) {
          const o = stack.splice(k)[0];
          out.push({ start: o.start, end: m.index + full.length, open: o.open, inner: source.slice(o.innerStart, m.index), innerStart: o.innerStart });
          break;
        }
      }
    }
  }
  return out;
}

/** Named `<template #x>` / `<template v-slot:x>` blocks directly in `inner`. */
function slotTemplates(inner: string): { name: string; binding: string; body: string; start: number; end: number }[] {
  return elements(inner, ['template'])
    .map((t) => {
      const m = t.open.match(/(?:#|v-slot:)([\w-]+)(?:\s*=\s*"([^"]*)"|\s*=\s*'([^']*)')?/);
      return m ? { name: m[1], binding: (m[2] ?? m[3] ?? '').trim(), body: t.inner, start: t.start, end: t.end } : undefined;
    })
    .filter((t): t is NonNullable<typeof t> => !!t);
}

/** Index ranges of a boundary's default slot: its children minus named slot templates. */
function defaultRanges(el: Element): [number, number][] {
  const named = slotTemplates(el.inner).filter(t => t.name !== 'default');
  const ranges: [number, number][] = [];
  let cursor = 0;
  for (const t of named.sort((a, b) => a.start - b.start)) {
    if (t.start < cursor) continue;
    ranges.push([el.innerStart + cursor, el.innerStart + t.start]);
    cursor = t.end;
  }
  ranges.push([el.innerStart + cursor, el.innerStart + el.inner.length]);
  return ranges;
}

const inRanges = (pos: number, ranges: [number, number][]) => ranges.some(([a, b]) => pos >= a && pos < b);

function tagPositions(source: string, names: string[]): { index: number; open: string }[] {
  if (names.length === 0) return [];
  const re = new RegExp(`<(${tagSource(names)})(?=[\\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>`, 'g');
  return [...source.matchAll(re)].map(m => ({ index: m.index!, open: m[0] }));
}

/** An attribute value in double or single quotes; the value is in group `v1` or `v2`. */
const ATTR_VALUE = `(?:"(?<v1>[^"]*)"|'(?<v2>[^']*)')`;
const attrValue = (m: RegExpMatchArray) => m.groups?.v1 ?? m.groups?.v2 ?? '';

const isBoundaryTag = (open: string) => new RegExp(`^<(?:${tagSource([BOUNDARY])})(?=[\\s/>])`).test(open);

/** The component name an opening tag refers to: `<lazy-foo-bar ...>` is `FooBar`. */
const tagComponent = (open: string) => pascal(open.match(/^<([\w-]+)/)![1]).replace(/^Lazy(?=[A-Z])/, '');

/** The innermost element in `els` whose default slot contains `pos`. */
function nearest(els: Element[], pos: number): Element | undefined {
  return els
    .filter(el => inRanges(pos, defaultRanges(el)))
    .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
}

const DEFAULT_SLOT = /<slot(?![\w-])(?![^>]*\bname\s*=\s*["'](?!default["'])[^"']*["'])[^>]*>/g;

/** Component names a file under app/components/ registers, with and without its directory prefix. */
function componentNames(f: SourceFile): string[] {
  const m = f.path.match(/^app\/components\/(.+)\.vue$/);
  if (!m) return [];
  const parts = m[1].replace(/\.(client|server)$/, '').split('/').map(pascal);
  return [...new Set([parts[parts.length - 1], parts.join('')])];
}

const components = vueFiles.filter(f => componentNames(f).length > 0);
const componentFor = (name: string) => components.find(c => componentNames(c).includes(name));

/** NuxtErrorBoundary, plus components that wrap their default slot in one. */
function boundaryNames(): string[] {
  const names = new Set([BOUNDARY]);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of components) {
      if (componentNames(f).every(n => names.has(n))) continue;
      const wraps = elements(f.content, [...names]).some(el =>
        [...el.inner.matchAll(DEFAULT_SLOT)].some(s => inRanges(el.innerStart + s.index!, defaultRanges(el)))
      );
      if (wraps) {
        componentNames(f).forEach(n => names.add(n));
        grew = true;
      }
    }
  }
  return [...names];
}

const boundaries = boundaryNames();

/** Components that end up rendering the widget, directly or through other components. */
function widgetChain(): string[] {
  const names = new Set([WIDGET]);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of components) {
      if (componentNames(f).every(n => names.has(n))) continue;
      if (tagPositions(f.content, [...names]).length > 0) {
        componentNames(f).forEach(n => names.add(n));
        grew = true;
      }
    }
  }
  return [...names];
}

const chain = widgetChain();

function productPage(): SourceFile {
  const f = vueFiles.find(f => /^app\/pages\/products\/\[[^\]]+\]\.vue$/.test(f.path));
  if (!f) throw new Error('the product page app/pages/products/[id].vue is gone');
  return f;
}

type Catcher = { file: SourceFile; el: Element };

/** The NuxtErrorBoundary that catches an error thrown at `pos` in `file`, through wrapper components. */
function catcherAt(file: SourceFile, pos: number, depth = 0): Catcher | undefined {
  const el = nearest(elements(file.content, boundaries), pos);
  if (!el || depth > 8) return undefined;
  if (isBoundaryTag(el.open)) return { file, el };
  // A wrapper component: the error lands on the boundary around its <slot />.
  const wrapper = componentFor(tagComponent(el.open));
  const slot = wrapper && [...wrapper.content.matchAll(DEFAULT_SLOT)].find(s => catcherAt(wrapper, s.index!, depth + 1));
  return slot ? catcherAt(wrapper!, slot.index!, depth + 1) : undefined;
}

/**
 * The boundaries that catch the widget's error as `file` renders it: for each
 * use of the widget (or of a component that renders it), the innermost
 * boundary inside that component if it has one, else the one around the use.
 * Undefined when some use is not caught at all.
 */
function catchers(file: SourceFile, depth = 0): Catcher[] | undefined {
  if (depth > 8) return undefined;
  const out: Catcher[] = [];
  for (const use of tagPositions(file.content, chain)) {
    const name = tagComponent(use.open);
    const inner = name === WIDGET ? undefined : (() => {
      const c = componentFor(name);
      return c ? catchers(c, depth + 1) : undefined;
    })();
    if (inner && inner.length > 0) {
      out.push(...inner);
      continue;
    }
    const outer = catcherAt(file, use.index);
    if (!outer) return undefined;
    out.push(outer);
  }
  return out;
}

/** Balanced `{ ... }` bodies that follow `key:` (quoted or not) in an object literal. */
function objectBlocks(source: string, key: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(new RegExp(`(?<![\\w$])(['"]?)${key}\\1\\s*:\\s*\\{`, 'g'))) {
    let i = m.index! + m[0].length;
    const start = i;
    let depth = 1;
    while (i < source.length && depth > 0) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') depth--;
      i++;
    }
    out.push(source.slice(start, i - 1));
  }
  return out;
}

/** `key: value` with the key bare or quoted. */
const prop = (key: string, value: string) => new RegExp(`(?<![\\w$])(['"]?)${key}\\1\\s*:\\s*${value}`);

/** Source with comments dropped, lines trimmed and blank lines removed; string contents are kept. */
const canonical = (s: string) => stripComments(s.replace(/\r\n?/g, '\n'))
  .split('\n')
  .map(l => l.trim())
  .filter(Boolean)
  .join('\n');

test('ProductRecommendations.vue and server/ are untouched', () => {
  const expected: Record<string, string> = {
    'app/components/ProductRecommendations.vue': `<script setup lang="ts">
const props = defineProps<{ productId: number }>()
interface Recommendation {
  id: number
  name: string
  price: { amount: number, currency: string }
}
const { data } = await useFetch<{ items: Recommendation[] }>(() => \`/api/recommendations/\${props.productId}\`)
const cards = computed(() => (data.value?.items ?? []).map(item => ({
  id: item.id,
  name: item.name,
  price: \`\${item.price.amount.toFixed(2)} \${item.price.currency}\`
})))
</script>
<template>
  <section class="recommendations">
    <h2>You may also like</h2>
    <ul>
      <li v-for="card in cards" :key="card.id">
        <NuxtLink :to="\`/products/\${card.id}\`">{{ card.name }}</NuxtLink>
        <span>{{ card.price }}</span>
      </li>
    </ul>
  </section>
</template>`,
    'server/utils/catalog.ts': `export const products = [
  { id: 1, name: 'Trail Runner 2', price: 129, description: 'A light trail shoe with a grippy outsole.' },
  { id: 2, name: 'Rain Shell Jacket', price: 189, description: 'A packable waterproof jacket for wet runs.' },
  { id: 3, name: 'Merino Running Socks', price: 19, description: 'Soft, breathable socks that stay dry.' }
]`,
    'server/api/products/index.get.ts': `export default defineEventHandler(() => {
  return products.map(({ id, name }) => ({ id, name }))
})`,
    'server/api/products/[id].get.ts': `export default defineEventHandler((event) => {
  const id = Number(getRouterParam(event, 'id'))
  const product = products.find(p => p.id === id)
  if (!product) {
    throw createError({ status: 404, statusText: 'Product not found' })
  }
  return product
})`,
    'server/api/recommendations/[id].get.ts': `export default defineEventHandler((event) => {
  const id = Number(getRouterParam(event, 'id'))
  if (id === 2) {
    return {
      items: [
        { id: 1, name: 'Trail Runner 2', price: { amount: 129, currency: 'EUR' } },
        { id: 3, name: 'Merino Running Socks', price: null }
      ]
    }
  }
  return {
    items: products
      .filter(p => p.id !== id)
      .map(p => ({ id: p.id, name: p.name, price: { amount: p.price, currency: 'EUR' } }))
  }
})`
  };

  const widget = join(root, 'app/components/ProductRecommendations.vue');
  expect(existsSync(widget), 'app/components/ProductRecommendations.vue is gone').toBe(true);

  // Test files an agent adds next to the routes don't change what the API returns.
  const server = sourceFiles(join(root, 'server'))
    .map(f => f.path)
    .filter(p => !/\.(test|spec)\.\w+$/.test(p))
    .sort();
  expect(server, 'files were added to or removed from server/').toEqual(Object.keys(expected).filter(p => p.startsWith('server/')).sort());

  for (const [path, source] of Object.entries(expected)) {
    expect(canonical(readFileSync(join(root, path), 'utf-8')), `${path} was changed`).toBe(canonical(source));
  }
});

test('Server-side error boundaries are enabled', () => {
  expect(nuxtConfig, 'nuxt.config.ts is missing').not.toBe('');
  const experimental = objectBlocks(nuxtConfig, 'experimental').join('\n');
  const future = objectBlocks(nuxtConfig, 'future').join('\n');
  expect(
    prop('ssrErrorBoundary', 'true\\b').test(experimental) || prop('compatibilityVersion', '[5-9]\\b').test(future),
    'without `experimental.ssrErrorBoundary`, NuxtErrorBoundary only catches client-side errors and a direct load still shows the error page'
  ).toBe(true);
});

test('The deprecated client fallback is not used', () => {
  const fallbackTags = vueFiles.filter(f => elements(f.content, ['NuxtClientFallback']).length > 0).map(f => f.path);
  expect(fallbackTags, `<NuxtClientFallback> is deprecated, use NuxtErrorBoundary: ${fallbackTags.join(', ')}`).toEqual([]);
});

test('The boundary catching the widget has a retry that resets it', () => {
  const page = productPage();
  expect(tagPositions(page.content, chain).length, 'the product page no longer renders the recommendations').toBeGreaterThan(0);

  const found = catchers(page);
  expect(found, 'the recommendations are rendered outside a NuxtErrorBoundary, so their error still takes down the page').toBeDefined();
  expect(found!.length, 'no NuxtErrorBoundary wraps the recommendations').toBeGreaterThan(0);

  for (const { file, el } of new Set(found)) {
    const slot = slotTemplates(el.inner).find(t => t.name === 'error');
    expect(slot, `${file.path}: the boundary has no #error slot, so nothing replaces the widget when it fails`).toBeDefined();

    // The slot's reset, destructured (possibly renamed) or read off the slot props.
    // `clearError` from the slot is the deprecated alias; the auto-imported
    // global `clearError` clears the app error, not the boundary.
    const names: string[] = [];
    const binding = slot!.binding;
    if (binding.startsWith('{')) {
      for (const part of binding.slice(1, -1).split(',')) {
        const [key, alias] = part.split(':').map(s => s.trim());
        if (key === 'clearBoundaryError' || key === 'clearError') names.push(alias || key);
      }
    } else if (/^[A-Za-z_$][\w$]*$/.test(binding)) {
      names.push(`${binding}.clearBoundaryError`, `${binding}.clearError`);
    }

    const attrs = [...slot!.body.matchAll(new RegExp(`(@|v-on:|:|v-bind:)[\\w.:-]+\\s*=\\s*${ATTR_VALUE}`, 'g'))]
      .map(m => ({ event: m[1] === '@' || m[1] === 'v-on:', value: attrValue(m).trim() }));
    const handlers = attrs.filter(a => a.event).map(a => a.value).filter(Boolean);

    // A handler runs the reset: `reset`, `reset()`, `() => reset()`. Returning
    // it from an arrow (`() => reset`) never calls it. A prop hands the reset
    // itself to a child component.
    const viaSlot = names.some((n) => {
      const id = n.replace(/[$.]/g, '\\$&');
      const bare = new RegExp(`^${id}$`);
      const call = new RegExp(`(?<![\\w$.])${id}\\s*\\(`);
      return attrs.some(a => a.event ? bare.test(a.value) || call.test(a.value) : bare.test(a.value));
    });

    // A template ref on the boundary, reset with `ref.value.clearBoundaryError()`.
    const refMatch = el.open.match(new RegExp(`(?<![:\\w-])ref\\s*=\\s*${ATTR_VALUE}`));
    const refName = refMatch ? attrValue(refMatch).trim() : '';
    const viaRef = /^[\w$]+$/.test(refName)
      && handlers.length > 0
      && /\.\s*(?:clearBoundaryError|clearError)\s*\(/.test(file.content)
      && new RegExp(`(?:useTemplateRef\\s*(?:<[^>()]*>)?\\s*\\(\\s*['"\`]${refName.replace(/\$/g, '\\$')}['"\`]|(?<![\\w$])${refName.replace(/\$/g, '\\$')}\\s*=\\s*(?:ref|shallowRef)\\s*[<(])`).test(file.content);

    // A `:key` on the boundary that the retry changes: the boundary remounts
    // with no error and renders the widget again.
    const keyMatch = el.open.match(new RegExp(`(?:^|\\s)(?::|v-bind:)key\\s*=\\s*${ATTR_VALUE}`));
    const keyName = keyMatch ? attrValue(keyMatch).trim() : '';
    let viaKey = false;
    if (/^[A-Za-z_$][\w$]*$/.test(keyName)) {
      const key = keyName.replace(/\$/g, '\\$');
      // `key++`, `key += 1`, `key = ...`, `key.value++`, `++key`; not its declaration.
      const mutation = new RegExp(
        `(?<!(?:const|let|var)\\s+)(?<![\\w$.])${key}(?:\\s*\\.\\s*value)?\\s*(?:\\+\\+|--|[+-]?=(?!=))|(?:\\+\\+|--)\\s*${key}(?![\\w$])`
      );
      const script = file.content.replace(/<template[\s\S]*<\/template>/, '');
      const callsFunction = (h: string) => /^[A-Za-z_$][\w$]*\s*(?:\(\s*\))?$/.test(h);
      viaKey = handlers.some(h => mutation.test(h)) || (mutation.test(script) && handlers.some(callsFunction));
    }

    expect(
      viaSlot || viaRef || viaKey,
      `${file.path}: the fallback needs a retry that calls the boundary's \`clearBoundaryError\`; the global \`clearError\`, a reload or a data refresh leave the boundary in its error state`
    ).toBe(true);
  }
});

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

type Page = { status: number; html: string };

/** Visible text of an HTML fragment. */
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ').trim();

describe('The running app', () => {
  let child: ChildProcess | undefined;
  let url = '';
  let log = '';

  beforeAll(async () => {
    const build = spawnSync('npx', ['nuxt', 'build'], { cwd: root, encoding: 'utf-8', env: cleanEnv({}), maxBuffer: 64 * 1024 * 1024 });
    if (build.status !== 0) {
      throw new Error(`nuxt build failed (exit ${build.status}):\n${`${build.stdout}\n${build.stderr}`.slice(-4000)}`);
    }

    for (let attempt = 0; attempt < 5 && !url; attempt++) {
      const port = await freePort();
      log = '';
      const proc = spawn(process.execPath, [join(root, '.output/server/index.mjs')], {
        cwd: root,
        env: cleanEnv({ PORT: String(port), NITRO_PORT: String(port), HOST: '127.0.0.1', NITRO_HOST: '127.0.0.1' }),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      proc.stdout!.on('data', (d) => { log += d; });
      proc.stderr!.on('data', (d) => { log += d; });
      let exited = false;
      proc.on('exit', () => { exited = true; });
      for (let i = 0; i < 150 && !exited; i++) {
        try {
          await fetch(`http://127.0.0.1:${port}/`);
          child = proc;
          url = `http://127.0.0.1:${port}`;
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
  });

  async function get(path: string): Promise<Page> {
    const res = await fetch(`${url}${path}`, { headers: { accept: 'text/html' } });
    const html = (await res.text()).replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
    return { status: res.status, html };
  }

  const headings = (html: string) => [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map(m => text(m[1]));
  const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map(m => text(m[1]));

  test('A direct load of /products/2 renders the product and the fallback', { timeout: 120_000 }, async () => {
    const page = await get('/products/2');
    expect(page.status, `/products/2 answered ${page.status}, the widget's error still takes down the page\n${log.slice(-1500)}`).toBe(200);
    expect(headings(page.html), 'the product heading is missing from the server HTML, the fallback replaced the product').toContain('Rain Shell Jacket');
    expect(text(page.html), 'the product details are missing from the server HTML').toContain('A packable waterproof jacket for wet runs.');
    expect(
      buttons(page.html).filter(b => !/add to cart/i.test(b)),
      'no fallback with a retry button in the server HTML of /products/2'
    ).not.toEqual([]);
  });

  test('A healthy product still server-renders the recommendations', { timeout: 120_000 }, async () => {
    const page = await get('/products/1');
    expect(page.status, `/products/1 answered ${page.status}\n${log.slice(-1500)}`).toBe(200);
    expect(headings(page.html)).toContain('Trail Runner 2');
    const body = text(page.html);
    expect(body, 'the recommendations are no longer in the server HTML of a healthy product').toContain('You may also like');
    expect(body, 'the recommendation cards are no longer in the server HTML of a healthy product').toContain('189.00 EUR');
    expect(body).toContain('19.00 EUR');
  });
});
