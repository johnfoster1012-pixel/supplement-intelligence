// Offline regression checks. No network, analytics, or outbound redirects.
// Run node tests/catalog-pause.cjs for counts, --enforce to require the pause.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const read = file => fs.readFileSync(new URL('../'+file, require('node:url').pathToFileURL(__filename)), 'utf8');
const products = Object.values(JSON.parse(read('products-data.json')).products);
const ingredients = Object.keys(JSON.parse(read('ingredient-evidence.json')).ingredients);
const paused = products.filter(p=>new URL(p.shopUrl).hostname === 'vitalhealthglobal.com');
const active = products.filter(p=>!paused.includes(p));
const marker = new RegExp(['vitalhealthglobal','vital health','nourish\\+','performance\\+', ...paused.map(p=>p.name.replace(/[- ]/g,'[- ]?'))].join('|'),'i');
async function audit(source=read('worker.js'), file=read, enforce=false) {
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
  const report={paused:paused.length,retained:active.length,ingredients:ingredients.length,blocked:0,checked:0,exposed:[],legacyXML:0};
  const paths=['/','/products','/ingredients','/about','/authors/john-foster','/glp-1/berberine-vs-ozempic','/api/v1/products','/api/v1/ingredients','/sitemap.xml',
    ...ingredients.flatMap(s=>['/ingredients/'+s,'/api/v1/ingredients/'+s]), ...active.flatMap(p=>[p.url,'/api/v1'+p.url])];
  for(const path of paths){
    const r=await page(path);assert.equal(r.status,200,path);
    const body=await r.text();if(marker.test(body))report.exposed.push(path);
  }
  for(const p of paused){
    for(const path of [p.url,p.url.toUpperCase()+'/?utm_source=test','/go/'+p.slug,'/api/v1'+p.url,'/'+p.slug+'/','/articles/'+p.slug+'-benefits.html']){
      const r=await page(path);report.checked++;
      if([404,410].includes(r.status)&&!r.headers.has('location')&&!marker.test(await r.text()))report.blocked++;
    }
  }
  for(const p of ['/sitemap_index.xml','/sitemap-vitalpro.xml','/sitemap-glutathione-plus.xml','/feed.xml','/sitemap%2Dvitalpro.xml']){
    if((await page(p)).status===200)report.legacyXML++;
  }
  for(const p of ['/products/%76italpro','/products//vitalpro','/products/vitalpro.html']){
    assert.ok([404,410].includes((await page(p)).status),p);
  }
  const results=async q=>(await (await page('/api/v1/search?q='+q)).json()).results;
  report.search=(await results('vitalpro')).length;
  assert.ok((await results('creatine')).some(x=>x.slug==='creatine-monohydrate'));
  assert.ok((await results('paracleanse')).some(x=>x.slug==='zilara-paracleanse'));
  const news=await (await page('/newsletter?utm_source=test')).text();
  assert.equal(news.split('https://supplementintel.beehiiv.com/subscribe?utm_source=test').length-1,3);
  const counts=await (await page('/api/v1')).json();
  assert.equal(counts.ingredients,ingredients.length);
  report.publicProducts=counts.products;
  if(enforce){
    assert.equal(counts.products,active.length);assert.deepEqual(report.exposed,[]);
    assert.equal(report.checked,report.blocked);assert.equal(report.search+report.legacyXML,0);
  }
  return {report,page};
}
module.exports={audit};
if(require.main===module)audit(undefined,undefined,process.argv.includes('--enforce')).then(({report})=>console.log(report));
