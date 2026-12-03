const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');

const root = new URL('../', pathToFileURL(__filename));
const apex = 'https://supplement-intelligence.com';
const upstream = 'https://content.example/';
const worker = readFile(new URL('worker.js', root), 'utf8');

async function loadWorker({ fetchOrigin = () => assert.fail('Unexpected origin request'), files = {} } = {}) {
  let onFetch;
  vm.runInNewContext(await worker, {
    URL, Response,
    CONTENT_BASE: upstream,
    addEventListener(event, handler) {
      assert.equal(event, 'fetch');
      onFetch = handler;
    },
    async fetch(request) {
      if (typeof request !== 'string' || !request.startsWith(upstream)) return fetchOrigin(request);
      const path = new URL(request).pathname.slice(1);
      return new Response(files[path] ?? await readFile(new URL(path, root), 'utf8'));
    },
  });
  return request => new Promise(resolve => onFetch({ request, respondWith: resolve }));
}

test('www redirects HTTP and HTTPS before routing and preserves the serialized path and query', async () => {
  const fetch = await loadWorker();
  const suffix = '/Ingredients/%62erberine//?q=a%2Fb&q=a+b&empty=&x=%7e';
  for (const protocol of ['http', 'https']) {
    const result = await fetch(new Request(`${protocol}://www.supplement-intelligence.com${suffix}`));
    assert.equal(result.status, 301);
    assert.equal(result.headers.get('location'), apex + suffix);
  }
  const emptyQuery = await fetch(new Request('http://www.supplement-intelligence.com:8080/?'));
  assert.equal(emptyQuery.headers.get('location'), `${apex}/?`);
});

test('following the www redirect reaches the apex without a host redirect loop', async () => {
  const fetch = await loadWorker();
  const response = await fetch(new Request('https://www.supplement-intelligence.com/ingredients?x=1'));
  const apexResponse = await fetch(new Request(response.headers.get('location')));
  assert.equal(apexResponse.status, 200);
  assert.equal(apexResponse.headers.get('location'), null);
});

test('requests to other hosts continue to the existing origin routing', async () => {
  const originResponse = new Response('origin response');
  let forwarded;
  const fetch = await loadWorker({
    fetchOrigin(request) {
      forwarded = request;
      return originResponse;
    },
  });
  for (const origin of [apex, 'http://supplement-intelligence.com', 'https://preview.example']) {
    const request = new Request(`${origin}/origin-file.txt?q=1`);
    assert.equal(await fetch(request), originResponse);
    assert.equal(forwarded, request);
  }
});

test('canonicals come from the served route even when the template omits or duplicates them', async () => {
  const templates = [
    '',
    '<link href="https://www.supplement-intelligence.com/about" rel="canonical"><link rel=canonical href="/old-about">',
  ];
  for (const links of templates) {
    const fetch = await loadWorker({
      files: { 'site/about.html': `<html><head>${links}</head><body><h1>About</h1></body></html>` },
    });
    const response = await fetch(new Request(`${apex}/about?ref=test`));
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal(html.match(/rel=["']?canonical/g)?.length, 1);
    assert.match(html, /<link rel="canonical" href="https:\/\/supplement-intelligence\.com\/about">/);
  }
});

test('the five landing paths render HTTPS apex canonicals and one tracked inline CTA', async () => {
  const fetch = await loadWorker();
  const pages = [
    ['/ingredients/dandelion', 'dandelion'],
    ['/glp-1/glp-1-supplements', 'glp-1-supplements'],
    ['/products/v-daily', 'v-daily-all-in-one-nutrition-adults', '/pages/v-daily-all-in-one-nutrition-adults'],
    ['/products/genius-shake-kids', 'genius-shake-kids-benefits', '/articles/genius-shake-kids-benefits'],
    ['/ingredients/magnesium-glycinate-vs-citrate', 'magnesium-glycinate-vs-citrate'],
  ];

  for (const [path, slug, legacyPath] of pages) {
    if (legacyPath) {
      const redirect = await fetch(new Request(apex + legacyPath));
      assert.equal(redirect.status, 301, legacyPath);
      assert.equal(redirect.headers.get('location'), apex + path, legacyPath);
    }
    const response = await fetch(new Request(`${apex}${path}?q=1`));
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.deepEqual(html.match(/<link rel="canonical"[^>]+>/g), [`<link rel="canonical" href="${apex}${path}">`], path);

    const title = html.match(/<title>([^<]*)<\/title>/)[1];
    const description = html.match(/<meta name="description" content="([^"]*)">/)[1];
    assert.ok(title.length >= 50 && title.length <= 60, `${path} title length: ${title.length}`);
    assert.ok(description.length >= 140 && description.length <= 155, `${path} description length: ${description.length}`);

    const links = [...html.matchAll(/href="(https:\/\/supplementintel\.beehiiv\.com\/subscribe[^"]*)"/g)];
    const inlineUrl = `https://supplementintel.beehiiv.com/subscribe?utm_source=site&utm_medium=inline_cta&utm_campaign=top5_ctr_fix&utm_content=${slug}`;
    assert.deepEqual(links.map(([, url]) => url.replaceAll('&amp;', '&')), [inlineUrl, 'https://supplementintel.beehiiv.com/subscribe'], path);
    assert.ok(html.indexOf('class="si-verdict"') < html.indexOf(links[0][0]), path);
    assert.ok(html.indexOf(links[0][0]) < html.indexOf('</main>'), path);
  }
});

test('retired product URLs preserve campaign parameters through to the canonical product', async () => {
  const fetch = await loadWorker();
  const query = '?utm_source=release%20check&utm_medium=email&tag=a%2Bb&tag=c%2Fd&empty=';
  const aliases = [
    ['/pages/v-daily-all-in-one-nutrition-adults', '/products/v-daily'],
    ['/articles/genius-shake-kids-benefits', '/products/genius-shake-kids'],
  ];
  for (const [legacy, target] of aliases) {
    for (const suffix of ['', '.html']) {
      const path = legacy + suffix;
      const www = await fetch(new Request('https://www.supplement-intelligence.com' + path + query));
      assert.equal(www.status, 301);
      assert.equal(www.headers.get('location'), apex + path + query);
      const result = await fetch(new Request(www.headers.get('location')));
      assert.equal(result.status, 301);
      assert.equal(result.headers.get('location'), apex + target + query);
      const final = await fetch(new Request(result.headers.get('location')));
      assert.equal(final.status, 200);
      assert.equal(final.headers.get('location'), null);
    }
  }
});

test('404 pages do not get a homepage canonical or an inline signup', async () => {
  const fetch = await loadWorker();
  const response = await fetch(new Request(`${apex}/ingredients/unknown-ingredient`));
  assert.equal(response.status, 404);
  const html = await response.text();
  assert.doesNotMatch(html, /rel="canonical"|utm_medium=inline_cta/);
});
