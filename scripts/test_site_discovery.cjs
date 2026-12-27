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

async function openWorker({ catalog, content, now = Date.now } = {}) {
  let handler;
  vm.runInNewContext(await worker, {
    URL, URLSearchParams, Response, CONTENT_BASE: origin,
    Date: class extends Date { static now() { return now(); } },
    addEventListener(event, fn) { assert.equal(event, 'fetch'); handler = fn; },
    async fetch(request, init) {
      if (catalog && typeof request === 'string' && request.startsWith(origin + 'ingredient-evidence.json')) {
        return catalog(init);
      }
      if (content && typeof request === 'string' && request.startsWith(origin)) {
        const answer = await content(request, init);
        if (answer) return answer;
      }
      if (typeof request === 'string' && request.startsWith(origin)) {
        return new Response(await readFile(new URL(new URL(request).pathname.slice(1), root), 'utf8'));
      }
      const path = new URL(request.url).pathname;
      if (['/this-page-should-not-exist', '/api/v1/not-a-real-route', '/index.html'].includes(path)) {
        return new Response(null, { status: 302, headers: {
          Location: 'https://test.cloudflareaccess.com/cdn-cgi/access/login/site.invalid',
          'Set-Cookie': 'test=placeholder',
        } });
      }
      if (path === '/other-origin-redirect') return new Response(null, { status: 302, headers: { Location: '/public-file' } });
      return new Response('<a href="/newsletter">Unchanged origin</a>', {
        headers: { 'Content-Type': 'text/plain' },
      });
    },
  });
  return (url, method = 'GET') => new Promise(resolve => handler({
    request: new Request(new URL(url, apex), { method }), respondWith: resolve,
  }));
}

test('www redirects to the HTTPS apex without re-encoding paths or dropping an empty query', async () => {
  const page = await openWorker();
  for (const scheme of ['http', 'https']) {
    for (const suffix of ['/Ingredients/%62erberine//?q=a%2Fb&q=a+b&empty=&x=%7e', '/ingredients?', '/ingredients']) {
      const response = await page(scheme + '://www.supplement-intelligence.com:8080' + suffix);
      assert.equal(response.status, 301);
      assert.equal(response.headers.get('location'), apex + suffix);
    }
  }
  const first = await page('https://www.supplement-intelligence.com/ingredients?utm_source=test');
  const next = await page(first.headers.get('location'));
  assert.equal(next.status, 200);
  assert.equal(next.headers.get('location'), null);
});

test('each sitemap page has one HTTPS apex canonical with no campaign parameters', async () => {
  const page = await openWorker();
  const sitemap = await (await page('/sitemap.xml')).text();
  const urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  assert.ok(urls.length);
  for (const url of urls) {
    const path = new URL(url).pathname;
    const html = await (await page(path + '?utm_source=test')).text();
    const links = html.match(/<link\b[^>]*\srel=["']?canonical\b[^>]*>/gi) || [];
    assert.deepEqual(links, ['<link rel="canonical" href="' + apex + path + '">'], path);
  }
  const missing = await page('/ingredients/unknown-ingredient');
  assert.equal(missing.status, 404);
  assert.doesNotMatch(await missing.text(), /rel="canonical"|aria-label="Newsletter"/);
});

test('private origin sign-in stays off the public site, preserving the index alias', async () => {
  const page = await openWorker();
  for (const path of ['/this-page-should-not-exist', '/api/v1/not-a-real-route']) {
    const missing = await page(path);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('location'), null);
    assert.equal(missing.headers.get('set-cookie'), null);
  }
  const index = await page('/index.html?utm_source=test');
  assert.equal(index.status, 308);
  assert.equal(index.headers.get('location'), '/?utm_source=test');
  const unrelated = await page('/other-origin-redirect');
  assert.equal(unrelated.status, 302);
  assert.equal(unrelated.headers.get('location'), '/public-file');
});

function hrefs(html) {
  return Array.from(html.matchAll(/<a\b[^>]*?\shref="([^"]+)"/gi),
                    ([, href]) => href.replaceAll('&amp;', '&'));
}

test('Directory and label reports link only to approved sites and show no prices', async () => {
  const page = await openWorker();
  const allowed = new Set([
    'supplement-intelligence.com', 'dsld.od.nih.gov', 'ods.od.nih.gov', 'nccih.nih.gov',
    'pubmed.ncbi.nlm.nih.gov', 'ijclinicaltrials.com', 'supplementintel.beehiiv.com', 'x.com',
  ]);
  for (const path of ['/glp-1/supplement-directory', '/glp-1/supplement-label-report', '/ingredients/magnesium-label-report']) {
    const response = await page(path);
    assert.equal(response.status, 200, path);
    const html = (await response.text()).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    const links = html.matchAll(/<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi);
    for (const [, double, single, bare] of links) {
      const url = new URL(double ?? single ?? bare, apex + path);
      assert.ok(['https:', 'http:'].includes(url.protocol) && allowed.has(url.hostname.replace(/^www\./, '')),
        path + ' links to ' + url.href);
    }
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' ');
    assert.doesNotMatch(text, /(?:[$€£¥]|&(?:dollar|#0*36|#x0*24);|\bUSD)\s*\d|\d\s*(?:USD|dollars?|cents?)\b/i, path);
  }
});

test('ingredient titles and descriptions name no disease', async () => {
  const page = await openWorker();
  const sitemap = await (await page('/sitemap.xml')).text();
  const banned = /\b(?:UTIs?|urinary tract|infections?|cold sores?|colds|anxiety|depression|insomnia|diabet(?:es|ic)|neuropathy|heart failure|(?:osteo)?arthritis|liver disease|cancer)\b/i;
  for (const [, url] of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const path = new URL(url).pathname;
    if (!/^\/ingredients\//.test(path)) continue;
    const html = await (await page(path)).text();
    const title = html.match(/<title>([^<]*)<\/title>/)[1];
    const descriptions = Array.from(html.matchAll(/<meta (?:name|property)="(?:og:|twitter:)?description" content="([^"]*)"/g), m => m[1]);
    assert.ok(descriptions.length, path);
    for (const text of [title, ...descriptions]) assert.doesNotMatch(text, banned, path);
  }
});

test('each ingredient page and comparison guide has main-content links from two other sitemap pages', async () => {
  const page = await openWorker();
  const sitemap = await (await page('/sitemap.xml')).text();
  const paths = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), m => new URL(m[1]).pathname);
  assert.ok(paths.includes('/') && paths.includes('/ingredients'));
  const inbound = new Map(paths.filter(path => /^\/ingredients\/[^/]+$/.test(path))
    .map(path => [path, new Set()]));
  assert.equal(inbound.size, 42); // 37 ingredients, four comparison guides and one label report

  for (const source of paths) {
    const response = await page(source);
    assert.equal(response.status, 200, source);
    const main = (await response.text()).match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
    assert.ok(main, source);
    const content = main[1].replace(/<(script|style|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    for (const href of hrefs(content)) {
      const target = new URL(href, apex + source);
      if (target.origin === apex && target.pathname !== source) {
        inbound.get(target.pathname)?.add(source);
      }
    }
  }
  for (const [target, sources] of inbound) {
    assert.ok(sources.size >= 2, target + ' linked from: ' + [...sources].join(', '));
  }
});

test('every sitemap page shows the affiliation disclosure once in the footer with a link to About', async () => {
  const page = await openWorker();
  const sitemap = await (await page('/sitemap.xml')).text();
  const urls = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  assert.ok(urls.length > 0);
  const line = '<p>John Foster, who runs this site, is an <a href="/about">affiliate</a> of several supplement companies, including Zilara and Orygn. This site has no affiliate links.</p>';
  for (const url of urls) {
    const response = await page(url);
    assert.equal(response.status, 200, url);
    const html = await response.text();
    const footer = html.match(/<footer class="si-footer">[\s\S]*?<\/footer>/)?.[0];
    assert.ok(footer?.includes(line), url);
    assert.equal(html.split(line).length - 1, 1, url);
  }
});

test('the exact comparison finds the live guide first', async () => {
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

test('broader terms find evidence, product lookups stay empty and unknown terms stay empty', async () => {
  const page = await openWorker();
  async function results(q) {
    return (await (await page('/api/v1/search?q=' + encodeURIComponent(q))).json()).results;
  }
  assert.equal((await results('magnesium'))[0].slug, 'magnesium');
  assert.equal((await results('magnesium glycinate'))[0].type, 'guide');
  assert.ok((await results('better sleep')).some(r => r.type !== 'product'));
  assert.deepEqual(await results('V-DAILY'), []);
  assert.deepEqual(await results('ParaCleanse'), []);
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

test('partial ingredient searches return evidence without products', async () => {
  const page = await openWorker();
  for (const [query, slug] of [['berb', 'berberine'], ['creat', 'creatine-monohydrate'], ['magnes', 'magnesium']]) {
    const { results } = await (await page('/api/v1/search?q=' + query)).json();
    assert.ok(results.some(r => r.type === 'ingredient' && r.slug === slug), query);
    assert.ok(results.every(r => r.type !== 'product'), query);
  }
});

function searchElement(tagName, attributes = {}) {
  const children = [];
  let text = '';
  return {
    tagName, children,
    appendChild(child) { children.push(child); },
    get textContent() { return text; },
    set textContent(value) { text = value; children.length = 0; },
    get href() { return new URL(attributes.href, apex).href; },
    set href(value) { attributes.href = value; },
    getAttribute(name) { return attributes[name] ?? null; },
  };
}

function homepageSearchClient(page, html) {
  const campaign = html.match(/data-newsletter-campaign="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .find(([, code]) => code.includes("getElementById('si-search')"));
  assert.ok(script, 'homepage search form script');
  let submit;
  const results = searchElement('div', { 'data-newsletter-campaign': campaign });
  const form = { addEventListener(event, handler) { assert.equal(event, 'submit'); submit = handler; } };
  const field = { value: '' };
  const doc = {
    getElementById(id) { return { 'si-search': form, 'si-q': field, 'si-results': results }[id]; },
    createElement: searchElement,
  };
  vm.runInNewContext(script[1], {
    document: doc, window: { fetch: page }, fetch: page, URL, URLSearchParams,
  });
  return {
    campaign,
    input(value) { field.value = value; field.oninput?.(); },
    submit() { return submit({ preventDefault() {} }); },
    links() {
      const list = results.children.find(child => child.tagName === 'ul');
      return list?.children.map(item => item.children.find(child => child.tagName === 'a')) ?? [];
    },
    notices() { return results.children.filter(child => child.tagName === 'p').map(child => child.textContent); },
  };
}

async function renderHomepageSearch(page, html, query) {
  const client = homepageSearchClient(page, html);
  client.input(query);
  await client.submit();
  return { campaign: client.campaign, links: client.links(), notices: client.notices() };
}

test('homepage search links carry the tagged campaign on to the guide signup', async () => {
  const page = await openWorker();
  const campaign = '?utm_source=facebook&utm_medium=organic_social&utm_campaign=claim_check';
  const html = await (await page('/' + campaign + '&fbclid=exclude')).text();
  const results = await renderHomepageSearch(page, html, 'magnesium glycinate vs citrate');
  const guidePath = results.links[0].getAttribute('href');
  assert.equal(results.campaign, campaign.slice(1));
  assert.equal(guidePath, '/ingredients/magnesium-glycinate-vs-citrate' + campaign);
  assert.ok(hrefs(await (await page(guidePath)).text()).includes(external + campaign));
});

test('tagged and untagged partial homepage searches keep 12 visible results beside the count notice', async () => {
  const page = await openWorker();
  for (const campaign of ['', '?utm_source=facebook&utm_medium=organic_social&utm_campaign=claim_check']) {
    const html = await (await page('/' + campaign)).text();
    const { links, notices } = await renderHomepageSearch(page, html, 'ma');
    const n = (await (await page('/api/v1/search?q=ma')).json()).results.length;
    assert.ok(n > 12);
    assert.deepEqual(notices, [`Showing 12 of ${n} matches. Try a more specific term.`]);
    assert.equal(links.length, 12, campaign || 'untagged');
    const magnesium = links.find(link => link.textContent === 'Magnesium');
    assert.equal(magnesium?.getAttribute('href'), '/ingredients/magnesium' + campaign);
  }
});

test('campaigns cannot reopen retired pages or change unrelated redirects', async () => {
  const page = await openWorker();
  const tags = '?utm_source=facebook&utm_medium=organic_social&utm_campaign=legacy';
  for (const path of ['/pages/v-daily-all-in-one-nutrition-adults.html', '/articles/genius-shake-kids-benefits',
                      '/articles/zilara-paracleanse-benefits', '/articles/orygn-ignyt-benefits']) {
    const response = await page(path + tags);
    assert.equal(response.status, 410);
    assert.equal(response.headers.get('location'), null);
  }
  const response = await page('/database/berberine-studies' + tags);
  assert.equal(response.status, 301);
  assert.equal(response.headers.get('location'), apex + '/ingredients/berberine');
  assert.ok(hrefs(await (await page('/ingredients/berberine' + tags)).text()).includes(external + tags));
});

test('the full retired route matrix and all remaining sitemap pages pass', async () => {
  const { report } = await require('../tests/catalog-pause.cjs').audit();
  assert.equal(report.blocked, 39 * 6);
  assert.equal(report.publicProducts, 0);
});

test('retired routes stop before host redirects and product API methods stay read-only', async () => {
  const page = await openWorker();
  for (const method of ['GET', 'HEAD', 'POST']) {
    for (const path of ['/products', '/go/unknown', '/go/orygn-ignyt', '/articles/zilara-cocoblue-benefits',
                        '/pages/v-daily-all-in-one-nutrition-adults', '/articles/genius-shake-kids-benefits',
                        '/products/v-daily', '/products/genius-shake-kids']) {
      const r = await page('https://www.supplement-intelligence.com' + path + '?utm_source=test', method);
      assert.equal(r.status, 410);
      assert.equal(r.headers.get('location'), null);
    }
  }
  for (const path of ['/api/v1/products', '/api/v1/products/orygn-ignyt']) {
    assert.equal((await page(path, 'OPTIONS')).status, 204);
    assert.equal((await page(path, 'POST')).status, 405);
    assert.equal((await page(path, 'HEAD')).status, path.endsWith('/products') ? 200 : 404);
  }
});

test('only individual review dates appear in ingredient bylines and structured data', async () => {
  const page = await openWorker();
  const data = JSON.parse(await readFile(new URL('ingredient-evidence.json', root), 'utf8'));
  assert.equal(data.methodology_url, '/how-we-grade-evidence');
  assert.equal((await page(data.methodology_url)).status, 200);
  for (const [slug, record] of Object.entries(data.ingredients)) {
    const html = await (await page('/ingredients/' + slug)).text();
    const nodes = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map(m => JSON.parse(m[1])).flatMap(x => x['@graph'] || [x]);
    const metadata = nodes.find(x => x['@type'] === 'MedicalWebPage');
    assert.equal(metadata.lastReviewed, record.last_reviewed_at, slug);
    assert.equal(html.includes('Last reviewed '), !!record.last_reviewed_at, slug);
  }
});

test('cold catalog failures are retryable and never cached as missing ingredients or partial results', async () => {
  const paths = ['/api/v1', '/api/v1/ingredients', '/api/v1/ingredients/magnesium', '/api/v1/search?q=magnesium'];
  for (const catalog of [
    () => new Response(null, { status: 503 }),
    () => new Response('invalid JSON'),
    () => Response.json({ ingredients: { magnesium: { name: 'Magnesium', posture: 'Incomplete' } } }),
  ]) {
    const page = await openWorker({ catalog });
    for (const path of paths) {
      const response = await page(path);
      assert.equal(response.status, 503, path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('retry-after'), '60');
      assert.match((await response.json()).error, /unavailable/i);
    }
  }
  const page = await openWorker();
  assert.equal((await page('/api/v1/ingredients/not-in-catalog')).status, 404);
  const invalid = await page('/api/v1/search?q=..');
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('cache-control'), 'no-store');
});

test('a failed refresh preserves the last good snapshot and allows the next request to retry', async () => {
  const data = await readFile(new URL('ingredient-evidence.json', root), 'utf8');
  let time = 100;
  const attempts = [];
  const page = await openWorker({
    now: () => time,
    catalog(init) {
      attempts.push(init.cf);
      return attempts.length === 2 ? Response.json({ ingredients: {} }) : new Response(data);
    },
  });
  const load = async () => (await page('/api/v1/ingredients')).json();
  const first = await load();
  assert.ok(first.count > 0);
  assert.deepEqual(await load(), first);
  assert.equal(attempts.length, 1);
  time += 3600001;
  assert.deepEqual(await load(), first);
  assert.deepEqual(await load(), first);
  assert.equal(attempts.length, 3);
  assert.equal(attempts[0].cacheTtlByStatus['300-599'], -1);
});

const contentPaths = ['/ingredients', '/ingredients/magnesium', '/glp-1/oral-glp-1', '/corrections', '/robots.txt',
  '/images/og/supplement-intelligence-default.png', '/api/v1/ingredients'];

test('a file that GitHub refuses once is asked for again and the visitor sees the page', async () => {
  for (const refuse of [() => new Response('busy', { status: 503 }), () => { throw new Error('connection lost'); }]) {
    for (const path of contentPaths) {
      const asked = new Map();
      const page = await openWorker({
        content(url) {
          const file = new URL(url).pathname;
          asked.set(file, [...(asked.get(file) || []), url]);
          return asked.get(file).length === 1 ? refuse() : null;
        },
      });
      const response = await page(path);
      assert.equal(response.status, 200, path);
      assert.doesNotMatch(await response.text(), /Temporarily unavailable/);
      assert.ok(asked.size > 0, path);
      for (const urls of asked.values()) {
        assert.equal(urls.length, 2, path);
        assert.notEqual(urls[0], urls[1], 'a retry must not reuse an address that may hold a saved refusal');
      }
    }
  }
});

test('repeated refusals stop after three tries and nobody saves the error page', async () => {
  for (const path of contentPaths) {
    const asked = new Map();
    const page = await openWorker({
      content(url) {
        const file = new URL(url).pathname;
        asked.set(file, (asked.get(file) || 0) + 1);
        return new Response('busy', { status: 503 });
      },
    });
    const response = await page(path);
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get('cache-control'), 'no-store', path);
    assert.deepEqual([...new Set(asked.values())], [3], path);
  }
});

test('a missing file is not asked for again', async () => {
  let asked = 0;
  const page = await openWorker({ content() { asked += 1; return new Response('404: Not Found', { status: 404 }); } });
  await page('/images/og/not-in-the-repo.png');
  assert.equal(asked, 1);
});

test('Cloudflare is told to save good copies of pages and images, and never a refusal', async () => {
  for (const [path, seconds] of [['/ingredients', 3600], ['/glp-1/oral-glp-1', 3600], ['/images/og/supplement-intelligence-default.png', 86400]]) {
    const settings = [];
    const page = await openWorker({ content(url, init) { settings.push(init.cf); return null; } });
    assert.equal((await page(path)).status, 200);
    assert.ok(settings.length > 0, path);
    for (const cf of settings) {
      assert.equal(cf.cacheTtl, undefined, 'a plain cacheTtl saves refusals too');
      assert.equal(cf.cacheEverything, true, path);
      assert.equal(cf.cacheTtlByStatus['200-299'], seconds, path);
      assert.equal(cf.cacheTtlByStatus['300-599'], -1, path);
    }
  }
});

test('late results and errors cannot overwrite a new search or cleared input', async () => {
  const page = await openWorker();
  const pending = new Map();
  const client = homepageSearchClient(url => new Promise(resolve => pending.set(url, resolve)), await (await page('/')).text());
  client.input('magnesium');
  const earlier = client.submit();
  client.input('creatine');
  const later = client.submit();
  const finish = async q => pending.get('/api/v1/search?q=' + q)(await page('/api/v1/search?q=' + q));
  await finish('creatine');
  await later;
  await finish('magnesium');
  await earlier;
  assert.match(client.links()[0].textContent, /creatine/i);
  client.input('magnesium');
  const cleared = client.submit();
  client.input('');
  pending.get('/api/v1/search?q=magnesium')(new Response(null, { status: 503 }));
  await cleared;
  assert.deepEqual(client.notices(), []);
  assert.deepEqual(client.links(), []);
});

test('homepage separates invalid, unavailable and valid empty results', async () => {
  const page = await openWorker();
  const html = await (await page('/')).text();
  const client = homepageSearchClient(async url => {
    if (url.endsWith('offline')) return Response.json({ error: 'Unavailable' }, { status: 503 });
    if (url.endsWith('malformed')) return Response.json({});
    if (url.endsWith('network')) throw new Error('Offline');
    return page(url);
  }, html);
  for (const [q, message] of [
    ['a'.repeat(121), /Enter 2 to 120/], ['..', /Enter 2 to 120/],
    ['offline', /unavailable/], ['malformed', /unavailable/], ['network', /unavailable/],
    ['unmatchedxyz', /No matches/],
  ]) {
    client.input(q);
    await client.submit();
    assert.match(client.notices()[0], message, q);
  }
});

test('search resolves D3 and magnesium sleep queries and skips embedded acronyms', async () => {
  const page = await openWorker();
  const search = async q => (await (await page('/api/v1/search?q=' + encodeURIComponent(q))).json()).results;
  for (const alias of ['D3', 'vitamin D3', 'cholecalciferol']) {
    assert.equal((await search(alias))[0].slug, 'vitamin-d', alias);
  }
  for (const alias of ['magnesium sleep', 'magnesium for sleep']) {
    assert.equal((await search(alias))[0].slug, 'magnesium-glycinate-vs-citrate', alias);
  }
  assert.ok(!(await search('NAC')).some(x => x.slug === 'echinacea'));
  assert.ok((await search('mag')).some(x => x.slug === 'magnesium'));
});

test('OpenAPI describes success and retry behavior for all four evidence endpoints', async () => {
  const page = await openWorker();
  const spec = await (await page('/openapi.json')).json();
  for (const path of ['/api/v1', '/api/v1/ingredients', '/api/v1/ingredients/{slug}', '/api/v1/search']) {
    const responses = spec.paths[path].get.responses;
    const ref = responses['200'].content['application/json'].schema.$ref;
    assert.ok(spec.components.schemas[ref.split('/').pop()], path);
    assert.equal(responses['503'].$ref, '#/components/responses/TemporarilyUnavailable', path);
  }
  const { headers } = spec.components.responses.TemporarilyUnavailable;
  assert.equal(headers['Cache-Control'].schema.const, 'no-store');
  assert.ok(headers['Retry-After']);
});
