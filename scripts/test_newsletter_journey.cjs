const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

const root = new URL('../', pathToFileURL(__filename));
const apex = 'https://supplement-intelligence.com';
const beehiiv = 'https://supplementintel.beehiiv.com/subscribe';
const guidePath = '/ingredients/magnesium-glycinate-vs-citrate';
const campaign = '?utm_source=facebook&utm_medium=organic_social&utm_campaign=claim_check';
const worker = readFile(new URL('worker.js', root), 'utf8');

async function openWorker(extraGuideHtml = '') {
  const origin = 'https://content.example/';
  let handler;
  vm.runInNewContext(await worker, {
    URL, URLSearchParams, Response, CONTENT_BASE: origin,
    addEventListener(event, fn) { assert.equal(event, 'fetch'); handler = fn; },
    async fetch(request) {
      if (typeof request === 'string' && request.startsWith(origin)) {
        const path = new URL(request).pathname.slice(1);
        try {
          let value = await readFile(new URL(path, root), 'utf8');
          if (path === guidePath.slice(1) + '.html') {
            value = value.replace('</body>', extraGuideHtml + '</body>');
          }
          return new Response(value);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
      }
      return new Response('Not found', { status: 404 });
    },
  });
  return path => new Promise(resolve => handler({
    request: new Request(new URL(path, apex)), respondWith: resolve,
  }));
}

function hrefs(html) {
  return Array.from(html.matchAll(/<a\b[^>]*?\shref=(["'])([^"'<>]+)\1/gi),
                    ([, , href]) => href.replaceAll('&amp;', '&'));
}

async function verifyHtml(response, canonical, tagged) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('set-cookie'), null);
  if (tagged) assert.equal(response.headers.get('cache-control'), 'private, no-store');
  else assert.match(response.headers.get('cache-control'), /^public/);
  const html = await response.text();
  assert.ok(html.includes('<link rel="canonical" href="' + apex + canonical + '">'));
  assert.doesNotMatch(html, /exclude/);
  return hrefs(html);
}

test('featured homepage link carries the campaign through guide and newsletter to Beehiiv', async () => {
  const page = await openWorker();
  for (const tags of [campaign, '?utm_source=linkedin', '']) {
    const incoming = tags ? tags + '&fbclid=exclude&utm_term=exclude%40' :
      '?fbclid=exclude&utm_term=exclude%40';
    const home = await verifyHtml(await page('/' + incoming), '/', !!tags);
    assert.ok(home.includes(guidePath + tags));
    const guide = await verifyHtml(await page(guidePath + tags), guidePath, !!tags);
    assert.ok(guide.includes('/newsletter' + tags));
    const newsletter = await verifyHtml(await page('/newsletter' + tags), '/newsletter', !!tags);
    assert.deepEqual(newsletter.filter(href => href.startsWith(beehiiv)),
                     Array(3).fill(beehiiv + tags));
  }
});

test('ingredient navigation retains campaign labels without exposing the retired catalog', async () => {
  const page = await openWorker();
  const home = await verifyHtml(await page('/' + campaign), '/', true);
  assert.ok(home.includes('/ingredients' + campaign));
  const index = await verifyHtml(await page('/ingredients' + campaign), '/ingredients', true);
  assert.ok(index.includes('/ingredients/black-seed-oil' + campaign));
  const path = '/ingredients/black-seed-oil';
  const detail = await verifyHtml(await page(path + campaign), path, true);
  assert.ok(detail.includes('/newsletter' + campaign));
  for (const href of [...home, ...index, ...detail]) {
    assert.doesNotMatch(href, /^\/(?:products|go)(?:[/?]|$)/);
  }
  const retired = await page('/go/zilara-paracleanse' + campaign);
  assert.equal(retired.status, 410);
  assert.equal(retired.headers.get('location'), null);
});

test('verified aliases preserve only valid campaign labels, and tagged redirects are not cached', async () => {
  const page = await openWorker();
  for (const [alias, target] of [
    ['/formulary', '/ingredients'],
    ['/newsletter.html', '/newsletter'],
  ]) {
    const redirect = await page(alias + campaign + '&extra=exclude%40');
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get('location'), apex + target + campaign);
    assert.equal(redirect.headers.get('cache-control'), 'private, no-store');
    const next = await verifyHtml(await page(redirect.headers.get('location')), target, true);
    assert.ok(next.includes(beehiiv + campaign));
    const untagged = await page(alias + '?utm_campaign=exclude%40');
    assert.equal(untagged.headers.get('location'), apex + target);
    assert.match(untagged.headers.get('cache-control'), /^public/);
  }
});

test('existing link parameters and fragments survive; unrelated URLs are left alone', async () => {
  const links = [
    '<a href="/ingredients/magnesium?view=summary&amp;utm_source=house#sources">Ingredient</a>',
    "<a href='/glp-1#sources'>GLP-1</a>",
    '<a href="https://supplement-intelligence.com/peptides#sources">Peptides</a>',
    '<a href="https://other.example/ingredients/magnesium">Other site</a>',
    '<a href="//other.example/ingredients/magnesium">Protocol-relative other site</a>',
    '<a href="/api/v1/products">API</a>',
    '<a href="/privacy">Privacy</a>',
    '<a href="#sources">Same page</a>',
  ];
  const page = await openWorker(links.join(''));
  const href = await verifyHtml(await page(guidePath + campaign), guidePath, true);
  assert.ok(href.includes('/ingredients/magnesium?view=summary&utm_source=house&utm_medium=organic_social&utm_campaign=claim_check#sources'));
  assert.ok(href.includes('/glp-1' + campaign + '#sources'));
  assert.ok(href.includes(apex + '/peptides' + campaign + '#sources'));
  for (const link of links.slice(3)) {
    assert.ok(href.includes(link.match(/href="([^"]+)"/)[1]), link);
  }
});

test('each landing page has one newsletter link immediately after the summary, with or without tags', async () => {
  const page = await openWorker();
  for (const path of ['/glp-1/tirzepatide-side-effects', '/glp-1/oral-glp-1', '/glp-1/glp-1-supplements',
                      '/glp-1/berberine-vs-ozempic', '/ingredients/dandelion', guidePath]) {
    for (const tags of ['', campaign]) {
      const html = await (await page(path + tags)).text();
      const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
      assert.ok(main, path);
      const summary = main.match(/<div class="si-verdict">[\s\S]*?<\/div>/);
      assert.ok(summary, path);
      const after = main.slice(summary.index + summary[0].length).trimStart();
      const block = after.match(/^<aside\b[^>]*>[\s\S]*?<\/aside>/)?.[0];
      assert.ok(block, path);
      assert.match(block, /Sign up for Graded Claims/, path);
      assert.deepEqual(hrefs(block), ['/newsletter' + tags], path);
      assert.deepEqual(hrefs(main).filter(href => href.startsWith('/newsletter')), hrefs(block), path);
      assert.deepEqual(hrefs(html).filter(href => href.startsWith(beehiiv)), [beehiiv + tags], path);
    }
  }
});
