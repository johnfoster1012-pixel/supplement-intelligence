const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

const root = new URL('../', pathToFileURL(__filename));
const apex = 'https://supplement-intelligence.com';
const origin = 'https://content.example/';
const worker = readFile(new URL('worker.js', root), 'utf8');
const readRepo = (file) => readFile(new URL(file, root), 'utf8');
const loadJson = async (file) => JSON.parse(await readRepo(file));

async function openWorker() {
  let handler;
  let now = 100;
  const missing = new Set();
  const invalid = new Set();
  const calls = new Map();
  vm.runInNewContext(await worker, {
    URL, URLSearchParams, Response, CONTENT_BASE: origin,
    Date: class extends Date { static now() { return now; } },
    addEventListener(event, fn) { assert.equal(event, 'fetch'); handler = fn; },
    async fetch(request, init) {
      if (typeof request !== 'string' || !request.startsWith(origin)) return new Response(null, { status: 404 });
      const file = new URL(request).pathname.slice(1);
      calls.set(file, (calls.get(file) || 0) + 1);
      if (file.endsWith('.json')) assert.equal(init.cf.cacheTtlByStatus['300-599'], -1, file);
      if (missing.has(file)) return new Response(null, { status: 503 });
      if (invalid.has(file)) return new Response('{"unknown":true}');
      return new Response(await readRepo(file));
    },
  });
  const page = (url, method = 'GET') => new Promise(resolve => handler({
    request: new Request(new URL(url, apex), { method }), respondWith: resolve,
  }));
  return { page, missing, invalid, calls, advance(ms) { now += ms; } };
}

test('dates shown as last reviewed are sourced from individual ingredient records', async () => {
  const { page } = await openWorker();
  const catalog = await loadJson('ingredient-evidence.json');
  for (const [slug, record] of Object.entries(catalog.ingredients)) {
    if (record.last_reviewed_at && slug !== 'magnesium') continue;
    const html = await (await page('/ingredients/' + slug)).text();
    const metadata = Array.from(html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g), ([, json]) => JSON.parse(json));
    const webPage = metadata.flatMap(row => row['@graph'] || [row]).find(x => x?.['@type'] === 'MedicalWebPage');
    assert.ok(webPage, slug);
    if (record.last_reviewed_at) {
      assert.match(html, /Last reviewed [A-Z][a-z]+ \d+, 20\d{2}/, slug);
      assert.equal(webPage.lastReviewed, record.last_reviewed_at, slug);
    } else {
      assert.doesNotMatch(html, /Last reviewed [A-Z][a-z]+ \d+, 20\d{2}/, slug);
      assert.equal(webPage.lastReviewed, undefined, slug);
    }
  }
});

test('cold missing catalogs return retryable non-cacheable errors rather than not-found or partial success', async () => {
  const { page, missing, invalid } = await openWorker();
  const ingredientsFile = 'ingredient-evidence.json';
  const productsFile = 'products-data.json';
  missing.add(ingredientsFile);
  invalid.add(productsFile);
  for (const path of [
    '/api/v1', '/api/v1/products', '/api/v1/products/genius-shake-kids',
    '/api/v1/ingredients', '/api/v1/ingredients/magnesium',
    '/api/v1/search?q=creatine', '/products', '/products/genius-shake-kids',
  ]) {
    const response = await page(path);
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get('Cache-Control'), 'no-store', path);
    assert.equal(response.headers.get('Retry-After'), '60', path);
    if (path.startsWith('/api/')) assert.match((await response.json()).error, /unavailable/i, path);
  }

  invalid.delete(productsFile);
  assert.equal((await page('/api/v1/products/genius-shake-kids')).status, 200);
  assert.equal((await page('/api/v1/products/never-a-product')).status, 404);
  assert.equal((await page('/api/v1/search?q=creatine')).status, 503, 'search must not silently omit just one catalog');
  missing.delete(ingredientsFile);
  assert.equal((await page('/api/v1/search?q=creatine')).status, 200);
  assert.equal((await page('/api/v1/ingredients/never-an-ingredient')).status, 404);
});

test('successful ingredient refresh does not mask overdue product refresh or discard last known data', async () => {
  const { page, missing, calls, advance } = await openWorker();
  assert.equal((await page('/api/v1')).status, 200);
  advance(3600001);
  missing.add('products-data.json');
  assert.equal((await page('/api/v1/ingredients')).status, 200);
  assert.equal((await page('/api/v1/products/genius-shake-kids')).status, 200);
  assert.equal(calls.get('ingredient-evidence.json'), 2);
  assert.equal(calls.get('products-data.json'), 2, 'product refresh must not borrow the ingredient timestamp');
});

function el(tagName) {
  const children = [];
  let text = '', href;
  return {
    tagName, children,
    appendChild(child) { children.push(child); },
    get textContent() { return text; },
    set textContent(value) { text = value; children.length = 0; },
    get href() { return new URL(href, apex).href; },
    set href(value) { href = value; },
    getAttribute(name) { return name === 'href' ? href : null; },
  };
}

async function homepageClient(page, fetch) {
  const html = await (await page('/')).text();
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .find(([, code]) => code.includes("getElementById('si-search')"));
  assert.ok(script);
  let submit;
  const results = el('div');
  const form = { addEventListener(event, handler) { assert.equal(event, 'submit'); submit = handler; } };
  const field = { value: '' };
  const doc = {
    getElementById(id) { return { 'si-search': form, 'si-q': field, 'si-results': results }[id]; },
    createElement: el,
  };
  vm.runInNewContext(script[1], { document: doc, window: { fetch }, fetch, URL, URLSearchParams });
  return {
    input(value) { field.value = value; field.oninput(); },
    submit() { submit({ preventDefault() {} }); },
    notices() { return results.children.filter(child => child.tagName === 'p').map(child => child.textContent); },
    links() { return results.children.find(child => child.tagName === 'ul')?.children.map(row => row.children[1].textContent) || []; },
  };
}

test('homepage ignores out-of-order search responses and late errors after input is cleared', async () => {
  const { page } = await openWorker();
  const pending = new Map();
  const client = await homepageClient(page, url => new Promise(resolve => pending.set(url, resolve)));
  const flush = () => new Promise(resolve => setImmediate(resolve));
  client.input('magnesium');
  client.submit();
  client.input('creatine');
  client.submit();

  const finish = async (q, resp) => { pending.get('/api/v1/search?q=' + q)(resp || await page('/api/v1/search?q=' + q)); await flush(); };
  await finish('creatine');
  assert.match(client.links()[0], /creatine/i);
  await finish('magnesium');
  assert.match(client.links()[0], /creatine/i, 'older response must not overwrite the latest query');

  client.input('magnesium');
  client.submit();
  client.input('');
  assert.deepEqual(client.notices(), []);
  await finish('magnesium', new Response('failed', { status: 503 }));
  assert.deepEqual(client.notices(), [], 'late error must not overwrite cleared input');
});

test('homepage separates invalid queries, healthy no-result searches, and transient errors', async () => {
  const { page } = await openWorker();
  const requests = [];
  const client = await homepageClient(page, async path => {
    requests.push(path);
    if (path === '/api/v1/search?q=magnesium') {
      return new Response('{"error":"Unavailable"}', { status: 503 });
    }
    return page(path);
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  client.input('a'.repeat(121));
  client.submit();
  assert.match(client.notices()[0], /Enter 2 to 120 characters/);
  assert.equal(requests.length, 0, 'overlong input should be rejected locally');
  client.input('..');
  client.submit();
  await flush();
  assert.match(client.notices()[0], /Enter 2 to 120 characters/);
  assert.equal(requests.length, 1);
  client.input('magnesium');
  client.submit();
  await flush();
  assert.match(client.notices()[0], /unavailable right now/i);
  client.input('zZ-no-such-research-query-XYZ');
  client.submit();
  await flush();
  assert.match(client.notices()[0], /No matches/);
});

test('site search prioritizes relevant evidence for known aliases and avoids partial acronym matches', async () => {
  const { page } = await openWorker();
  const search = async q => (await (await page('/api/v1/search?q=' + encodeURIComponent(q))).json()).results;
  const vit = await search('vitamin D3');
  assert.equal(vit[0].slug, 'vitamin-d');
  assert.equal(vit[0].type, 'ingredient');
  assert.ok(vit.some(x => x.type === 'product'), 'actual product matches remain available');
  const mag = await search('magnesium for sleep');
  assert.equal(mag[0].slug, 'magnesium-glycinate-vs-citrate');
  assert.equal(mag[0].type, 'guide');
  assert.ok(!(await search('NAC')).some(x => x.slug === 'echinacea'));
});

test('machine text tallies match catalog counts and the referenced methodology page loads', async () => {
  const { page } = await openWorker();
  const api = await (await page('/api/v1')).json();
  for (const route of ['/llm.txt', '/llms.txt']) {
    const text = await (await page(route)).text();
    assert.equal(Number(text.match(/(\d+) current product records/)?.[1]), api.products, route);
    assert.equal(Number(text.match(/(\d+) reviewed ingredient evidence records/)?.[1]), api.ingredients, route);
  }
  const evidence = await loadJson('ingredient-evidence.json');
  assert.equal((await page(evidence.methodology_url)).status, 200, evidence.methodology_url);
});

test('OpenAPI documents successful and retryable responses for every catalog read operation', async () => {
  const spec = await loadJson('openapi.json');
  for (const [url, operation] of Object.entries(spec.paths)) {
    const replies = operation.get.responses;
    assert.ok(replies['200'].content['application/json'].schema.$ref, url);
    assert.equal(replies['503'].$ref, '#/components/responses/TemporarilyUnavailable', url);
  }
  const unavailable = spec.components.responses.TemporarilyUnavailable;
  assert.equal(unavailable.headers['Cache-Control'].schema.const, 'no-store');
  assert.ok(unavailable.headers['Retry-After']);
});
