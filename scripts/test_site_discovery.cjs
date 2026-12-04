const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const root = new URL('../', pathToFileURL(__filename));
const apex = 'https://supplement-intelligence.com';
const external = 'https://supplementintel.beehiiv.com/subscribe';
const origin = 'https://content.example/';
const worker = readFile(new URL('worker.js', root), 'utf8');

async function openWorker() {
  let handler;
  vm.runInNewContext(await worker, {
    URL, URLSearchParams, Response, CONTENT_BASE: origin,
    addEventListener(event, fn) { assert.equal(event, 'fetch'); handler = fn; },
    async fetch(request) {
      if (typeof request === 'string' && request.startsWith(origin)) {
        return new Response(await readFile(new URL(new URL(request).pathname.slice(1), root), 'utf8'));
      }
      return new Response('<a href="/newsletter">Unchanged origin</a>', {
        headers: { 'Content-Type': 'text/plain' },
      });
    },
  });
  return (url, method = 'GET') => new Promise(resolve => handler({
    request: new Request(new URL(url, apex), { method }), respondWith: resolve,
  }));
}

function hrefs(html) {
  return Array.from(html.matchAll(/<a\b[^>]*?\shref="([^"]+)"/gi),
                    ([, href]) => href.replaceAll('&amp;', '&'));
}

test('the exact comparison finds the live guide above any product mention', async () => {
  const page = await openWorker();
  for (const query of ['magnesium glycinate vs citrate', 'Magnesium glycinate vs. citrate', 'citrate vs magnesium glycinate']) {
    const response = await page('/api/v1/search?q=' + encodeURIComponent(query));
    assert.equal(response.status, 200);
    const { results } = await response.json();
    assert.equal(results[0].type, 'guide');
    assert.equal(results[0].canonical_url, apex + '/ingredients/magnesium-glycinate-vs-citrate');
    assert.equal((await page(results[0].canonical_url)).status, 200);
  }
});

test('broader terms find evidence, product lookup still works and unknown terms stay empty', async () => {
  const page = await openWorker();
  async function results(q) {
    return (await (await page('/api/v1/search?q=' + encodeURIComponent(q))).json()).results;
  }
  assert.equal((await results('magnesium'))[0].slug, 'magnesium');
  assert.equal((await results('magnesium glycinate'))[0].type, 'guide');
  assert.ok((await results('better sleep')).some(r => r.type !== 'product'));
  assert.equal((await results('V-DAILY'))[0].slug, 'v-daily');
  assert.deepEqual(await results('unmatchedxyz'), []);
  assert.equal((await page('/api/v1/search?q=..')).status, 400);
  assert.equal((await page('/api/v1/search?q=' + 'a'.repeat(121))).status, 400);
});

test('tagged guide passes campaign to the newsletter navigation and every Beehiiv signup link', async () => {
  const page = await openWorker();
  const campaign = '?utm_source=facebook&utm_medium=organic_social&utm_campaign=claim_check&utm_content=magnesium+guide&utm_term=label';
  const guide = await page('/ingredients/magnesium-glycinate-vs-citrate' + campaign + '&email=exclude%40example.test');
  assert.equal(guide.status, 200);
  assert.equal(guide.headers.get('cache-control'), 'private, no-store');
  const body = await guide.text();
  assert.doesNotMatch(body, /exclude/);
  assert.match(body, /<link rel="canonical" href="https:\/\/supplement-intelligence\.com\/ingredients\/magnesium-glycinate-vs-citrate">/);
  const next = hrefs(body).find(path => path.startsWith('/newsletter?'));
  assert.equal(next, '/newsletter' + campaign);
  const newsletter = await page(next);
  assert.equal(newsletter.status, 200);
  assert.equal(newsletter.headers.get('cache-control'), 'private, no-store');
  const urls = hrefs(await newsletter.text()).filter(href => href.startsWith(external));
  assert.equal(urls.length, 3);
  assert.ok(urls.every(href => href === external + campaign));
});

test('campaigns stay isolated, untagged links stay default, and raw or origin routes stay unchanged', async () => {
  const page = await openWorker();
  for (const tag of ['first', 'second']) {
    const next = await page('/newsletter?utm_source=' + tag);
    assert.ok(hrefs(await next.text()).filter(href => href.startsWith(external)).every(href => href === external + '?utm_source=' + tag));
  }
  const untagged = await page('/newsletter?fbclid=exclude&utm_campaign=unsafe%40example.test');
  assert.match(untagged.headers.get('cache-control'), /^public/);
  const noTagUrls = hrefs(await untagged.text()).filter(href => href.startsWith(external));
  assert.equal(noTagUrls.length, 3);
  assert.ok(noTagUrls.every(href => href === external));
  const alias = await page('/newsletter.html?utm_source=facebook&email=exclude%40example.test');
  assert.equal(alias.status, 301);
  assert.equal(alias.headers.get('location'), apex + '/newsletter?utm_source=facebook');
  const api = await page('/api/v1/search?q=magnesium&utm_source=facebook');
  assert.match(api.headers.get('content-type'), /application\/json/);
  const fallback = await page('/origin-only-file.txt?utm_source=facebook');
  assert.equal(await fallback.text(), '<a href="/newsletter">Unchanged origin</a>');
});
