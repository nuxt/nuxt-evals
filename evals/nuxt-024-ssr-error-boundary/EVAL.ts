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
 * well. Accepted shapes, each built and checked on 4.7.1 (200, fallback in
 * the SSR HTML, Retry shows the recommendations after a browser-side
 * recovery, healthy product still server-renders the box):
 *   - boundary in the page, in a component wrapping the widget (nested
 *     component dirs included), or in a generic wrapper around `<slot />`
 *   - retry through `clearBoundaryError` destructured, renamed, read off the
 *     slot props, passed to a child component, or through a template ref; the
 *     slot's deprecated `clearError` alias works the same and is accepted
 *   - a retry that changes a `:key` on the boundary, inline (`recsKey++`) or
 *     through a function: the boundary remounts clean. A `:key` the retry
 *     never changes stays in the error state and is rejected
 *   - an outer boundary around the whole product plus an inner one around
 *     the widget: the inner one catches it, so the product still renders.
 *     Only the innermost boundary around the widget needs the retry
 *   - `retry-on-client`, kebab-case tags, single-quoted attributes,
 *     `<LazyProductRecommendations>`, an extra boundary in app.vue, an unused
 *     `experimental.clientFallback`
 *   - `future.compatibilityVersion: 5` instead of the flag, only together
 *     with `experimental.nitroAutoImports: true`. Version 5 does enable the
 *     server boundary, but it also turns off server auto-imports, so every
 *     route in server/ throws `defineEventHandler is not defined` and both
 *     product pages 404. The build still passes. Fixing that by adding imports
 *     would mean editing server/, which the prompt forbids.
 *
 * Rejected, because they build fine and still break:
 *   - boundary without the flag (or with it forced off): still 500, the
 *     boundary only catches client-side errors
 *   - flag without a boundary: still 500
 *   - a boundary around the whole product or only around `<NuxtPage>` in
 *     app.vue: 200, but the fallback replaces the product
 *   - the widget also rendered outside the boundary: still 500
 *   - `<ClientOnly>` around the widget or the boundary, or a boundary gated on
 *     `mounted`: the healthy product page loses its server-rendered box
 *   - `<NuxtClientFallback>`: deprecated in 4.7 and has no retry
 *   - a hand-rolled `onErrorCaptured` wrapper: 200, but the SSR HTML holds the
 *     widget cut off mid-render (unclosed `<section><ul>`), no fallback, and
 *     the browser logs a hydration mismatch
 *   - a retry that calls the auto-imported global `clearError`, reloads the
 *     app or refreshes data: the boundary stays in its error state (the
 *     prompt also asks for no reload)
 *   - an error slot without a retry, or `@error` without an error slot (the
 *     box is just empty)
 *   - editing or copying the widget, or changing server/ (the prompt rules
 *     both out)
 */

import { expect, test } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'fs';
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

/** The innermost element in `els` whose default slot contains `pos`: the boundary that catches an error there. */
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

function boundaryRanges(f: SourceFile): [number, number][] {
  return elements(f.content, boundaries).flatMap(defaultRanges);
}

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

/** Components that render the widget outside any boundary, so an error in it escapes. */
function unprotectedChain(): string[] {
  const names = new Set([WIDGET]);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of components) {
      if (componentNames(f).every(n => names.has(n))) continue;
      const ranges = boundaryRanges(f);
      if (tagPositions(f.content, [...names]).some(t => !inRanges(t.index, ranges))) {
        componentNames(f).forEach(n => names.add(n));
        grew = true;
      }
    }
  }
  return [...names];
}

function productPage(): SourceFile {
  const f = vueFiles.find(f => /^app\/pages\/products\/\[[^\]]+\]\.vue$/.test(f.path));
  if (!f) throw new Error('the product page app/pages/products/[id].vue is gone');
  return f;
}

/** Balanced `{ ... }` bodies that follow `key:` in an object literal. */
function objectBlocks(source: string, key: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(new RegExp(`(?<![\\w$])${key}\\s*:\\s*\\{`, 'g'))) {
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

test('ProductRecommendations.vue and server/ are untouched', () => {
  const normalize = (s: string) => stripComments(s).replace(/\s+|;/g, '').replace(/"/g, "'");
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
    expect(normalize(readFileSync(join(root, path), 'utf-8')), `${path} was changed`).toBe(normalize(source));
  }
});

test('Server-side error boundaries are enabled', () => {
  expect(nuxtConfig, 'nuxt.config.ts is missing').not.toBe('');

  const experimental = objectBlocks(nuxtConfig, 'experimental').join('\n');
  const future = objectBlocks(nuxtConfig, 'future').join('\n');
  const flag = /(?<![\w$])ssrErrorBoundary\s*:\s*true\b/.test(experimental);
  const v5 = /(?<![\w$])compatibilityVersion\s*:\s*[5-9]\b/.test(future);

  expect(
    /(?<![\w$])ssrErrorBoundary\s*:\s*false\b/.test(nuxtConfig),
    '`experimental.ssrErrorBoundary` is turned off, so the boundary only catches client-side errors'
  ).toBe(false);
  expect(
    flag || v5,
    'without `experimental.ssrErrorBoundary`, NuxtErrorBoundary only catches client-side errors and a direct load still shows the error page'
  ).toBe(true);

  // compatibilityVersion 5 also turns off server auto-imports, so every
  // route in server/ throws `defineEventHandler is not defined`.
  if (v5) {
    expect(
      /(?<![\w$])nitroAutoImports\s*:\s*true\b/.test(experimental),
      '`compatibilityVersion: 5` disables server auto-imports, so the API routes no longer load and the product page 404s'
    ).toBe(true);
  }
});

test('The deprecated client fallback is not used', () => {
  const fallbackTags = vueFiles.filter(f => elements(f.content, ['NuxtClientFallback']).length > 0).map(f => f.path);
  expect(fallbackTags, `<NuxtClientFallback> is deprecated, use NuxtErrorBoundary: ${fallbackTags.join(', ')}`).toEqual([]);
});

test('The widget renders inside an error boundary on the product page', () => {
  const page = productPage();
  const chain = widgetChain();
  const unprotected = unprotectedChain();
  const ranges = boundaryRanges(page);

  const uses = tagPositions(page.content, chain);
  expect(uses.length, 'the product page no longer renders the recommendations').toBeGreaterThan(0);

  const exposed = tagPositions(page.content, unprotected).filter(t => !inRanges(t.index, ranges));
  expect(
    exposed.map(t => t.open),
    'the recommendations are still rendered outside an error boundary, so their error still takes down the page'
  ).toEqual([]);

  // The product must stay outside the boundary that catches the widget's
  // error (the innermost one around it), or the fallback replaces it. An
  // outer boundary around the whole page is fine.
  const pageBoundaries = elements(page.content, boundaries);
  const catching = tagPositions(page.content, unprotected)
    .map(t => nearest(pageBoundaries, t.index))
    .filter((el): el is Element => !!el);
  const title = [...page.content.matchAll(/product\s*\??\.\s*name/g)].map(m => m.index!);
  expect(title.length, 'the product page no longer renders the product').toBeGreaterThan(0);
  expect(
    title.some(i => !catching.some(el => i >= el.start && i < el.end)),
    'the product is inside the error boundary that catches the widget, so the fallback hides it'
  ).toBe(true);
});

test('The recommendations stay server-rendered', () => {
  const chain = widgetChain();
  const clientOnly = ['ClientOnly', 'DevOnly'];
  const files = [productPage(), ...components.filter(f => componentNames(f).some(n => chain.includes(n)))];

  for (const f of files) {
    const hidden = elements(f.content, clientOnly).filter(el => tagPositions(el.inner, [...chain, BOUNDARY]).length > 0);
    expect(hidden.length, `${f.path} wraps the recommendations in <ClientOnly>, they are no longer server-rendered`).toBe(0);

    const gated = [...tagPositions(f.content, [...chain, ...boundaries])]
      .filter(t => [...t.open.matchAll(new RegExp(`\\bv-(?:if|show)\\s*=\\s*${ATTR_VALUE}`, 'g'))]
        .some(m => /mount|hydrat|client|ready/i.test(attrValue(m))));
    expect(gated.map(t => t.open), `${f.path} only renders the recommendations after hydration`).toEqual([]);
  }

  const clientComponents = components
    .filter(f => /\.client\.vue$/.test(f.path) && componentNames(f).some(n => chain.includes(n)))
    .map(f => f.path);
  expect(clientComponents, `client-only components render the recommendations: ${clientComponents.join(', ')}`).toEqual([]);
});

test('The boundary shows a fallback with a retry that resets it', () => {
  const chain = widgetChain();
  // The innermost boundary around each widget use (or around a wrapper's
  // `<slot />`) is the one that catches the error, so it needs the fallback.
  // Wrapper components are checked in their own file.
  const protecting = vueFiles.flatMap((f) => {
    const els = elements(f.content, boundaries);
    const positions = [
      ...tagPositions(f.content, chain).map(t => t.index),
      ...[...f.content.matchAll(DEFAULT_SLOT)].map(s => s.index!)
    ];
    const catching = new Set(positions.map(p => nearest(els, p)).filter((el): el is Element => !!el && isBoundaryTag(el.open)));
    return [...catching].map(el => ({ file: f, el }));
  });
  expect(protecting.length, 'no NuxtErrorBoundary wraps the recommendations').toBeGreaterThan(0);

  for (const { file, el } of protecting) {
    const slot = slotTemplates(el.inner).find(t => t.name === 'error');
    expect(slot, `${file.path}: the boundary has no #error slot, so nothing replaces the widget when it fails`).toBeDefined();

    // The slot's clear function, destructured (possibly renamed) or read off the slot props.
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

    const bindings = [...slot!.body.matchAll(new RegExp(`(?:@|v-on:|:|v-bind:)[\\w.:-]+\\s*=\\s*${ATTR_VALUE}`, 'g'))].map(attrValue);
    const hasHandler = bindings.some(b => b.trim().length > 0);
    const viaSlot = names.some(n => {
      const re = new RegExp(`(?<![\\w$.])${n.replace(/[$.]/g, '\\$&')}(?![\\w$])`);
      return bindings.some(b => re.test(b));
    });

    // A template ref on the boundary, reset with `ref.value.clearBoundaryError()`.
    const refMatch = el.open.match(new RegExp(`(?<![:\\w-])ref\\s*=\\s*${ATTR_VALUE}`));
    const refName = refMatch ? attrValue(refMatch).trim() : undefined;
    const viaRef = !!refName && /^[\w$]+$/.test(refName)
      && hasHandler
      && new RegExp(`\\.\\s*(?:clearBoundaryError|clearError)\\s*\\(`).test(file.content)
      && new RegExp(`(?:useTemplateRef\\s*(?:<[^>()]*>)?\\s*\\(\\s*['"\`]${refName}['"\`]|(?<![\\w$])${refName}\\s*=\\s*(?:ref|shallowRef)\\s*[<(])`).test(file.content);

    // A `:key` on the boundary that the retry changes: the boundary remounts
    // with no error and renders the widget again.
    const keyMatch = el.open.match(new RegExp(`(?:^|\\s)(?::|v-bind:)key\\s*=\\s*${ATTR_VALUE}`));
    const keyName = keyMatch ? attrValue(keyMatch).trim() : '';
    const key = keyName.replace(/\$/g, '\\$');
    // `key++`, `key += 1`, `key = ...`, `key.value++`, `++key`; not its declaration.
    const mutation = new RegExp(
      `(?<!(?:const|let|var)\\s+)(?<![\\w$.])${key}(?:\\s*\\.\\s*value)?\\s*(?:\\+\\+|--|[+-]?=(?!=))|(?:\\+\\+|--)\\s*${key}(?![\\w$])`
    );
    const script = file.content.replace(/<template[\s\S]*<\/template>/, '');
    const callsFunction = (b: string) => /^\s*[A-Za-z_$][\w$]*\s*(?:\(\s*\))?\s*$/.test(b);
    const viaKey = /^[A-Za-z_$][\w$]*$/.test(keyName)
      && (bindings.some(b => mutation.test(b)) || (mutation.test(script) && bindings.some(callsFunction)));

    expect(
      viaSlot || viaRef || viaKey,
      `${file.path}: the fallback needs a retry that calls the boundary's \`clearBoundaryError\`; the global \`clearError\`, a reload or a data refresh leave the boundary in its error state`
    ).toBe(true);
  }
});
