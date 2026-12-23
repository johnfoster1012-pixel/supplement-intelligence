// Offline regression checks. No network, analytics, or outbound redirects.
// Run node tests/catalog-pause.cjs. All checks are enforced by default.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const read = file => fs.readFileSync(new URL('../'+file, require('node:url').pathToFileURL(__filename)), 'utf8');
const products = Object.values(JSON.parse(read('products-data.json')).products);
const ingredients = Object.keys(JSON.parse(read('ingredient-evidence.json')).ingredients);
const paused = products.filter(p=>new URL(p.shopUrl).hostname === 'vitalhealthglobal.com');
const retired = products.filter(p=>!paused.includes(p));
const marker = new RegExp(['vitalhealthglobal','vital health','nourish\\+','performance\\+', ...paused.map(p=>p.name.replace(/[- ]/g,'[- ]?'))].join('|'),'i');
async function audit(source=read('worker.js'), file=read) {
  let handler;
  const base='https://test.invalid/';
  vm.runInNewContext(source,{
    URL, URLSearchParams, Response, CONTENT_BASE:base, addEventListener(_,f){handler=f},
    async fetch(req){
      if(typeof req==='string' && req.startsWith(base)) return new Response(file(new URL(req).pathname.slice(1)));
      if(new URL(req.url).pathname.endsWith('.xml')) return new Response('legacy XML',{headers:{'Content-Type':'text/xml'}});
      return new Response('legacy HTML',{headers:{'Content-Type':'text/html'}});
    }
  });
  const page=path=>new Promise(resolve=>handler({request:new Request(new URL(path,'https://supplement-intelligence.com')),respondWith:resolve}));
  assert.equal(paused.length, 31);
  assert.equal(retired.length, 8);
  const report = { paused: paused.length, retired: retired.length, ingredients: ingredients.length,
    checked: 0, blocked: 0, exposed: [] };
  const routes = [];
  async function expect(path, status, location = null) {
    const response = await page(path);
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get('location'), location, path);
    const body = await response.text();
    // Search echoes the input even when no product is returned.
    const output = path.startsWith('/api/v1/search?') ? JSON.stringify(JSON.parse(body).results) : body;
    if (marker.test(output)) report.exposed.push(path);
    routes.push({ path, status, location });
    return body;
  }

  const sitemap = await expect('/sitemap.xml', 200);
  const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]).pathname);
  assert.equal(paths.length, 68);
  assert.equal(new Set(paths).size, 68);
  assert.ok(!paths.some(path => path.startsWith('/products')));
  const disclosure = 'John Foster is an affiliate of several companies, including Zilara and Orygn. This site has no affiliate links.';
  for (const path of [...paths, '/ingredients', '/articles', '/disclaimer']) {
    const body = await expect(path, 200);
    // Allow only the newsletter's conditional policy, never referral links or credit.
    let checkedBody = body;
    if (path === '/newsletter') {
      const intro = 'Any sponsor or referral link is labeled and never changes a grade.';
      const answer = 'If an issue ever includes a sponsor or referral link, it will be labeled, and it will not change any grade.';
      assert.ok(body.includes(intro), path);
      assert.equal(body.split(answer).length - 1, 2, path); // visible FAQ and FAQPage
      checkedBody = body.replace(intro, '').replaceAll(answer, '');
    }
    assert.doesNotMatch(checkedBody, /href=["'](?:https?:\/\/(?:www\.)?supplement-intelligence\.com)?\/(?:products|go|formulary)(?:[/?#"' ]|$)|rel="sponsored|referral credit|referral links?|si-products-module|affiliate_click/i, path);
    assert.doesNotMatch(body, /(?:[?&](?:refid|affiliate|site|aff|ref)=|\.orygn\.co\/)/i, path);
    if (['/about', '/authors/john-foster'].includes(path)) assert.ok(body.includes(disclosure), path);
    if (path === '/privacy') {
      assert.doesNotMatch(body, /\/go\/|product link clicks/i);
      assert.ok(body.includes('Cloudflare, which hosts this site, may keep standard request logs under its own policies.'));
    }
    if (path === '/glp-1/glp-1-supplements') {
      assert.match(body, /the operator of this site is an affiliate of Orygn/);
      assert.doesNotMatch(body, /livemomentous\.com/i);
      assert.doesNotMatch(body, /The two products listed|Two Orygn products are listed/);
    }
  }
  for (const path of ['/llm.txt', '/llms.txt']) {
    assert.doesNotMatch(await expect(path, 200), /\/products|current product records/i);
  }

  const results = async query => JSON.parse(await expect('/api/v1/search?q=' + encodeURIComponent(query), 200)).results;
  for (const {slug, url} of products) {
    assert.equal(url, '/products/' + slug);
    for (const path of [url, url.toUpperCase() + '/?utm_source=test', '/go/' + slug,
                         '/api/v1' + url, '/' + slug + '/', '/articles/' + slug + '-benefits.html']) {
      const api = path.startsWith('/api/');
      const body = await expect(path, api ? 404 : 410);
      if (api) assert.deepEqual(JSON.parse(body), {error: 'Product not listed'});
      report.checked++;
      if (!marker.test(body)) report.blocked++;
    }
    for (const path of ['/' + slug, '/articles/' + slug + '-benefits', '/formulary/' + slug,
                        '/pages/' + slug + '.html', '/go/' + slug + '/?utm_source=test']) {
      await expect(path, 410);
    }
    assert.ok((await results(slug)).every(row => row.type !== 'product'), slug);
  }
  for (const slug of ['nourish-plus-kids-benefits', 'lions-mane-benefits', 'v-neurokafe-vs-coffee']) {
    for (const ext of ['', '.html']) await expect('/articles/' + slug + ext, 410);
  }
  for (const slug of ['bacopa-memory', 'best-nootropic-work', 'best-supplement-students', 'complete-guide',
                      'dosage-side-effects', 'l-theanine-focus', 'l-theanine-vs-caffeine', 'top-5-ingredients']) {
    for (const ext of ['', '.html']) {
      await expect('/articles/' + slug + ext, 301, 'https://supplement-intelligence.com/ingredients');
    }
  }
  await expect('/formulary', 301, 'https://supplement-intelligence.com/ingredients');
  for (const path of ['/products','/products/', '/products-data.json', '/product-template.html',
      '/go','/go/', '/go/unknown', '/GO//unknown.html', '/go/%', '/go/a/b', '/%67o%2Funknown',
      '/pages/v-daily-all-in-one-nutrition-adults', '/pages/v-daily-all-in-one-nutrition-adults.html',
      '/products/%76italpro', '/products//vitalpro', '/products/vitalpro.html', '/humans.txt',
      '/nourish-plus-kids', '/glutathione-plus', '/sitemap_index.xml', '/sitemap-vitalpro.xml',
      '/sitemap-glutathione-plus.xml', '/feed.xml', '/sitemap%2Dvitalpro.xml']) {
    await expect(path, 410);
  }
  for (const {slug} of paused) await expect('/sitemap-' + slug + '.xml', 410);
  assert.deepEqual(JSON.parse(await expect('/api/v1/products', 200)), {count: 0, products: []});
  await expect('/api/v1/products/unknown-product', 404);
  const counts = JSON.parse(await expect('/api/v1', 200));
  report.publicProducts = counts.products;
  assert.equal(counts.products, 0);
  assert.equal(counts.ingredients, ingredients.length);
  const index = JSON.parse(await expect('/api/v1/ingredients', 200));
  assert.equal(index.ingredients.length, ingredients.length);
  for (const row of index.ingredients) assert.deepEqual(row.related_products, []);
  for (const slug of ingredients) {
    const body = await expect('/api/v1/ingredients/' + slug, 200);
    assert.deepEqual(JSON.parse(body).products, []);
    assert.doesNotMatch(body, /\/products\/|\/go\/|shopUrl/i);
  }
  assert.deepEqual(await results('vitalpro'), []);
  assert.deepEqual(await results('paracleanse'), []);
  assert.ok((await results('creatine')).some(x => x.slug === 'creatine-monohydrate'));
  const news = await expect('/newsletter?utm_source=test', 200);
  assert.equal(news.split('https://supplementintel.beehiiv.com/subscribe?utm_source=test').length-1, 3);
  assert.equal(report.blocked, report.checked);
  assert.deepEqual(report.exposed, []);
  report.totalRequests = routes.length;
  return { report, page, routes };
}
module.exports = {audit};
if (require.main === module) audit().then(({report}) => console.log(report));
