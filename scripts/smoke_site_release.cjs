const assert = require('node:assert/strict');
const vm = require('node:vm');

const site = 'https://supplement-intelligence.com';

function renderSearch(script, query, data) {
  // Give the served script a small DOM and a copy of the API response.
  const context = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });
  const evaluate = code => vm.runInContext(code, context, { timeout: 1000 });
  evaluate(`
    const data = JSON.parse(${JSON.stringify(JSON.stringify(data))});
    const requests = [];
    function fetch(path) {
      requests.push(path);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
    }
    const window = { fetch };
    function element(tag) {
      let text = '';
      return {
        tag, children: [],
        get textContent() { return text; },
        set textContent(value) { text = value; this.children.length = 0; },
        appendChild(child) { this.children.push(child); },
        getAttribute(name) { return name === 'href' ? this.href : null; },
      };
    }
    let submit;
    const results = element('div');
    const nodes = {
      'si-search': { addEventListener(event, callback) { if (event === 'submit') submit = callback; } },
      'si-q': { value: ${JSON.stringify(query)} },
      'si-results': results,
    };
    const document = { createElement: element, getElementById: id => nodes[id] };
  `);
  evaluate(script);
  evaluate('submit({ preventDefault() {} });');
  return JSON.parse(evaluate(`JSON.stringify({
    requests,
    links: results.children.find(child => child.tag === 'ul')?.children.map(item =>
      item.children.find(child => child.tag === 'a')?.href) ?? [],
    notices: results.children.filter(child => child.tag === 'p').map(child => child.textContent),
  })`));
}

async function verifySite(request = fetch) {
  async function get(path) {
    const response = await request(new URL(path, site), {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    assert.equal(response.status, 200, `${path} should return HTTP 200`);
    return response;
  }

  const home = await (await get('/')).text();
  assert.match(home, /<form\b[^>]*\bid="si-search"/i, 'homepage search form');
  for (const id of ['si-q', 'si-results']) assert.ok(home.includes(`id="${id}"`), `${id} element`);
  const script = [...home.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .find(([, code]) => code.includes("getElementById('si-search')"));
  assert.ok(script, 'homepage search script');

  for (const [query, expectedPath] of [
    ['magnesium glycinate vs citrate', '/ingredients/magnesium-glycinate-vs-citrate'],
    ['magnes', '/ingredients/magnesium'],
  ]) {
    const path = '/api/v1/search?q=' + encodeURIComponent(query);
    const data = await (await get(path)).json();
    assert.equal(data.query, query, 'search response query');
    assert.ok(Array.isArray(data.results) && data.results.length, `${query} should return results`);
    const { requests, links, notices } = renderSearch(script[1], query, data);
    const shown = Math.min(data.results.length, 12);
    assert.deepEqual(requests, [path], `${query} should call the public search endpoint`);
    assert.equal(links.length, shown, `${query} should render ${shown} result links (${notices.join('; ')})`);
    assert.ok(links.includes(expectedPath), `${query} should link to ${expectedPath}`);
    if (query !== 'magnes') assert.equal(links[0], expectedPath, 'exact guide should rank first');
    if (data.results.length > shown) {
      assert.ok(notices.some(text => text.includes(`Showing ${shown} of ${data.results.length} matches`)), 'expected the result count notice');
    }
    console.log(`Homepage search for ${JSON.stringify(query)} rendered ${shown} result links`);
  }
}

if (require.main === module) {
  verifySite().catch(error => {
    console.error('Website release smoke failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { verifySite };
