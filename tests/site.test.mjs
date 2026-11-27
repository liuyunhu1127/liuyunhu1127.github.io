import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { runInNewContext } from 'node:vm';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dist=path.join(root,'dist');
const site=JSON.parse(await readFile(path.join(root,'content/site.json'),'utf8'));
const origin=new URL(process.env.SITE_URL || site.url || 'http://127.0.0.1:4317').origin;
const routes=['/','/work/','/journal/','/contact/','/privacy/',...Object.keys(site.projects).map(slug=>`/work/${slug}/`),...Object.keys(site.articles).map(slug=>`/journal/${slug}/`)];
const redirects=[['work',site.projects],['journal',site.articles]].flatMap(([kind,items])=>Object.entries(items).flatMap(([slug,item])=>(item.aliases || []).map(alias=>({from:`/${kind}/${alias}/`,to:`/${kind}/${slug}/`}))));
const xmlEscape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const xmlDecode=value=>value.replace(/&(amp|lt|gt|quot|#39);/g,(_match,name)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"}[name]));
async function walk(dir) { const files=[]; for(const item of await readdir(dir,{withFileTypes:true})) { const file=path.join(dir,item.name); if(item.isDirectory()) files.push(...await walk(file)); else files.push(file); } return files; }
const htmlFiles=(await walk(dist)).filter(file=>file.endsWith('.html'));
test('every internal link, asset and anchor resolves in the static output',async()=> {
  const expectedFiles=['404.html',...routes.map(route=>route.slice(1)+'index.html'),...redirects.map(item=>item.from.slice(1)+'index.html')].sort();
  assert.deepEqual(htmlFiles.map(file=>path.relative(dist,file).split(path.sep).join('/')).sort(),expectedFiles,'output must contain exactly the current content pages');
  for(const file of htmlFiles) {
    const html=await readFile(file,'utf8');
    const current='https://test.invalid/'+path.relative(dist,file).split(path.sep).join('/');
    for(const match of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
      const href=match[1].replaceAll('&amp;','&');
      const url=new URL(href,current);
      if(url.origin!=='https://test.invalid') continue;
      let target=path.join(dist,decodeURIComponent(url.pathname));
      if((await stat(target)).isDirectory()) target=path.join(target,'index.html');
      assert.ok((await stat(target)).isFile(),`${file}: missing ${href}`);
      if(url.hash) { const targetHtml=await readFile(target,'utf8'); assert.ok(targetHtml.includes(`id="${decodeURIComponent(url.hash.slice(1))}"`),`${file}: missing anchor ${href}`); }
    }
  }
});
test('old slug pages jump straight to current content and preserve query and fragment',async()=> {
  const sitemap=await readFile(path.join(dist,'sitemap.xml'),'utf8');
  const feed=await readFile(path.join(dist,'feed.xml'),'utf8');
  for (const redirect of redirects) {
    const html=await readFile(path.join(dist,redirect.from.slice(1),'index.html'),'utf8');
    assert.ok(html.includes(`<link rel="canonical" href="${origin+redirect.to}">`));
    assert.ok(html.includes('<meta name="robots" content="noindex,follow">'));
    assert.ok(html.includes(`<noscript><meta http-equiv="refresh" content="0;url=${redirect.to}"></noscript>`));
    assert.ok(html.includes(`href="${redirect.to}">前往新页面`));
    assert.ok(!sitemap.includes(`<loc>${origin+redirect.from}</loc>`));
    assert.ok(!feed.includes(`<link>${origin+redirect.from}</link>`));
    const script=html.match(/<script id="redirect-script">([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script,'redirect script must be present');
    for (const [search,hash] of [['',''],['?from=share&next=https%3A%2F%2Fexample.com%2F','#section-1']]) {
      const destinations=[];
      runInNewContext(script,{location:{search,hash,replace:value=>destinations.push(value)}},{timeout:1000});
      assert.deepEqual(destinations,[redirect.to+search+hash]);
      assert.equal(new URL(destinations[0],origin).origin,origin);
    }
  }
});
test('all pages have unique IDs, one h1, content, metadata and real identity',async()=> {
  for(const file of htmlFiles) {
    const html=await readFile(file,'utf8'); const ids=[...html.matchAll(/\sid="([^"]+)"/g)].map(x=>x[1]);
    assert.equal(new Set(ids).size,ids.length,`duplicate IDs in ${file}`);
    assert.equal((html.match(/<h1[ >]/g)||[]).length,1,`h1 count in ${file}`);
    assert.match(html,/<main id="main">/);assert.match(html,/<meta name="description" content="[^" ]/);
    assert.ok(html.includes(xmlEscape(site.author)),`author missing in ${file}`);assert.match(html,/lang="zh-CN"/);
    assert.doesNotMatch(html,/联系方式尚未配置|个人简介示例|尚未提供真实邮箱/);
    for(const match of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) assert.doesNotThrow(()=>JSON.parse(match[1]));
  }
});
test('contact card, RSS, sitemap and output are portable and self contained',async()=> {
  const card=await readFile(path.join(dist,'contact.vcf'),'utf8');assert.ok(card.includes(`FN:${site.author}\r\n`));
  if(site.email) assert.ok(card.includes(`EMAIL;TYPE=INTERNET:${site.email}\r\n`)); else assert.doesNotMatch(card,/^EMAIL[;:]/m);
  const feed=await readFile(path.join(dist,'feed.xml'),'utf8');
  const items=[...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(match=>match[1]);
  assert.equal(items.length,Object.keys(site.articles).length);
  for(const [slug,article] of Object.entries(site.articles)) {
    const item=items.find(item=>item.includes(`<link>${xmlEscape(origin+'/journal/'+slug+'/')}</link>`));
    assert.ok(item,`RSS entry missing: ${slug}`);
    assert.ok(item.includes(`<title>${xmlEscape(article.title)}</title>`));
    const summary=xmlDecode(item.match(/<description>([\s\S]*?)<\/description>/)[1]);
    assert.equal(summary,article.intro+(article.isExample===true?'（示例手记）':''));
  }
  const sitemap=await readFile(path.join(dist,'sitemap.xml'),'utf8');
  const locations=[...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(match=>xmlDecode(match[1]));
  assert.deepEqual(locations.sort(),routes.map(route=>origin+route).sort());
  const css=await readFile(path.join(dist,'styles.css'),'utf8');assert.doesNotMatch(css,/@import|fonts\.googleapis/);assert.match(css,/--accent:#b8ff24/);
  const home=await readFile(path.join(dist,'index.html'),'utf8');assert.doesNotMatch(home,/<button class="project|data-article=|data-project=/);
  for(const slug of Object.keys(site.projects).slice(0,3)) assert.ok(home.includes(`href="/work/${slug}/"`));
});
test('project status and archive notices follow isExample',async()=> {
  const archive=await readFile(path.join(dist,'work/index.html'),'utf8');
  const exampleCount=Object.values(site.projects).filter(item=>item.isExample===true).length;
  assert.equal(archive.includes('class="demo-note"'),exampleCount>0);
  for(const [slug,project] of Object.entries(site.projects)) {
    const detail=await readFile(path.join(dist,'work',slug,'index.html'),'utf8');
    const expected=project.document?'资料分享':project.isExample===true?'概念作品':'项目作品';
    assert.ok(detail.includes(`<div class="detail-meta"><span>${expected}</span>`),slug);
    const card=archive.match(new RegExp(`<a class="project[^\"]*"[^>]*href="/work/${slug}/"[\\s\\S]*?</a>`))?.[0];
    assert.ok(card?.includes(`data-example="${project.isExample===true}">${expected}</span>`),`status missing from card ${slug}`);
  }
});
test('PDF resources include the unchanged file, cover, author and reading actions',async()=> {
  for(const [slug,project] of Object.entries(site.projects)) {
    if(!project.document) continue;
    const doc=project.document;
    const source=await readFile(path.join(root,'public',doc.src.slice(1)));
    const deployed=await readFile(path.join(dist,doc.src.slice(1)));
    assert.equal(deployed.subarray(0,5).toString(),'%PDF-');
    assert.deepEqual(deployed,source,'published PDF must match the original asset');
    const html=await readFile(path.join(dist,'work',slug,'index.html'),'utf8');
    assert.ok(html.includes(`data-pdf-src="${doc.src}"`));
    assert.ok(html.includes('src="/pdf-reader.js"'));
    assert.ok((await stat(path.join(dist,'vendor/pdfjs/pdf.worker.mjs'))).size>0);
    assert.ok(html.includes(`href="${doc.src}" target="_blank"`));
    assert.ok(html.includes(`href="${doc.src}" download=`));
    if(doc.author) assert.ok(html.includes(`原作者：${xmlEscape(doc.author)}`));
    if(project.cover) assert.deepEqual(await readFile(path.join(dist,project.cover.slice(1))),await readFile(path.join(root,'public',project.cover.slice(1))));
  }
});
test('HTTP server handles deep routes, redirects, HEAD, 404, methods and traversal',async()=> {
  const child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:'0'},stdio:['ignore','pipe','pipe']});
  try {
    const base=await new Promise((resolve,reject)=> { let output=''; const timer=setTimeout(()=>reject(new Error('Server startup timed out')),5000); child.stdout.on('data',chunk=> { output+=chunk; const address=output.match(/Local: (http:\/\/127\.0\.0\.1:\d+)/); if(address) {clearTimeout(timer);resolve(address[1]);} }); child.once('error',error=>{clearTimeout(timer);reject(error);}); child.once('exit',code=> {clearTimeout(timer);reject(new Error('Server exited before ready: '+code));}); });
    for(const route of [...routes,...redirects.map(item=>item.from),'/feed.xml','/contact.vcf']) { const response=await fetch(base+route);assert.equal(response.status,200,route);assert.ok((await response.text()).length>20); }
    for(const project of Object.values(site.projects)) {
      if(!project.document) continue;
      const url=base+project.document.src;
      const response=await fetch(url);const bytes=Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get('content-type'),'application/pdf');
      assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
      const partial=await fetch(url,{headers:{Range:'bytes=0-4'}});
      assert.equal(partial.status,206);assert.equal(await partial.text(),'%PDF-');
      assert.equal(partial.headers.get('content-range'),`bytes 0-4/${bytes.length}`);
      const invalid=await fetch(url,{headers:{Range:`bytes=${bytes.length}-`}});assert.equal(invalid.status,416);
    }
    const redirect=await fetch(base+'/journal',{redirect:'manual'});assert.equal(redirect.status,308);assert.equal(redirect.headers.get('location'),'/journal/');
    const head=await fetch(base+(routes.find(route=>/^\/(work|journal)\/[^/]+\/$/.test(route)) || '/contact/'),{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
    const missing=await fetch(base+'/missing/');assert.equal(missing.status,404);assert.match(await missing.text(),/偶尔迷路/);
    assert.equal((await fetch(base+'/',{method:'POST'})).status,405);
    const rawStatus=await new Promise((resolve,reject)=> { http.get(base+'/%2e%2e%5ccontent%5csite.json',response=> { response.resume();resolve(response.statusCode); }).on('error',reject); });assert.ok([403,404].includes(rawStatus),'encoded traversal must never expose a source file on Windows or Linux');
  } finally { child.kill(); }
});
