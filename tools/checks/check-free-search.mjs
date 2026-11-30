import assert from "node:assert/strict";
import { searchApi } from "../search-api.mjs";
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const originalFetch = globalThis.fetch;
const input = (extra = {}, name = "web_search") => ({ config: { search_provider: "free", free_use_searxng: false, ...extra }, name, args: { query: "Tauri documentation", count: 5 } });
const json = data => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
function responses(url) {
  const host = new URL(url).hostname;
  if (host.includes("wikipedia")) return json({ query: { search: Array.from({ length: 5 }, (_, i) => ({ title: "Wiki " + i, snippet: "reference" })) } });
  if (host.includes("github")) return json({ items: [{ full_name: "tauri-apps/tauri", html_url: "https://github.com/tauri-apps/tauri", description: "Official repository" }] });
  if (host.includes("stackexchange")) return json({ items: [{ title: "Tauri question", link: "https://stackoverflow.com/questions/1" }] });
  return json({ hits: [{ title: "Discussion", url: "https://news.ycombinator.com/item?id=1" }] });
}
try {
  globalThis.fetch = async url => responses(url);
  let result = await searchApi(input());
  const hosts = new Set(result.results.map(item => new URL(item.url).hostname));
  assert.equal(result.results.length, 5);
  assert(hosts.has("github.com") && hosts.has("stackoverflow.com") && hosts.has("en.wikipedia.org"));
  assert.equal(result.results[0].url, "https://github.com/tauri-apps/tauri");

  globalThis.fetch = async () => new Response("", { status: 503 });
  await assert.rejects(() => searchApi(input({ free_use_searxng: true })), /Поиск недоступен/);
  await assert.rejects(() => searchApi(input({ free_use_searxng: true, free_use_open_apis: false })), /Укажите URL/);

  globalThis.fetch = async url => {
    if (String(url).includes("github")) return responses(url);
    return new Response("", { status: 503 });
  };
  result = await searchApi(input());
  assert.equal(result.results.length, 1);
  assert(result.warnings.length >= 1);

  globalThis.fetch = async () => json({ query: { search: [] }, hits: [], items: [] });
  result = await searchApi(input());
  assert.deepEqual(result.results, []);
  assert.equal(result.warnings, undefined);

  globalThis.fetch = async () => json({ results: [{ title: "News", url: "https://example.org/news", content: "Story", publishedDate: "2026-11-25" }] });
  result = await searchApi(input({ free_use_searxng: true, free_use_open_apis: false, searxng_url: "https://example.org" }, "news_search"));
  assert.equal(result.results[0].published, "2026-11-25");

  globalThis.fetch = async url => String(url).includes("api.gdeltproject.org")
    ? json({articles:[{title:"News",url:"https://example.org/news",seendate:"20261125T100000Z",domain:"example.org"}]})
    : json({ hits: [] });
  result = await searchApi(input({}, "news_search"));
  assert.equal(result.results[0].published, "2026-11-25T10:00:00Z");
  let pending = 0, searxRequests = 0, openStartedDuringSearx = false;
  globalThis.fetch = (url, options) => {
    if (new URL(url).pathname === "/search") {
      searxRequests++; pending++;
      return new Promise((_, reject) => {
        const abort = () => { pending--; reject(new DOMException("Aborted", "AbortError")); };
        if (options.signal.aborted) abort();
        else options.signal.addEventListener("abort", abort, { once: true });
      });
    }
    openStartedDuringSearx ||= pending > 0;
    return Promise.resolve(responses(url));
  };
  const started = Date.now();
  result = await searchApi(input({ free_use_searxng: true, searxng_url: "https://fixture.example" }));
  assert(openStartedDuringSearx, "fallback sources must start without waiting for SearXNG");
  assert(Date.now() - started < 10000, "SearXNG must obey the shared 6-second deadline");
  assert(searxRequests <= 3);
  assert.equal(pending, 0, "timed-out SearXNG fetches must be aborted");
  assert(result.results.length > 0 && result.warnings.length > 0);
  console.log("PASS fallback starts immediately; SearXNG deadline cancels outstanding requests");
  console.log("PASS source diversity, total failure, partial failure, valid empty search, SearXNG and GDELT dates");
  globalThis.fetch = async () => json({query:{pages:{1:{title:'File:Example.jpg',imageinfo:[{url:'https://example.org/image.jpg',descriptionurl:'https://commons.wikimedia.org/wiki/File:Example.jpg',extmetadata:{Artist:{value:'<a href="https://example.org/artist">Alice</a>'},Credit:{value:'Original photograph'},LicenseShortName:{value:'CC BY-SA 4.0'},LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'}}}]}}}});
  result = await searchApi(input({}, 'image_search'));
  assert.equal(result.results[0].author, 'Alice');
  assert.equal(result.results[0].attribution, 'Original photograph');
  assert.equal(result.results[0].license, 'CC BY-SA 4.0');
  assert.equal(result.results[0].license_url, 'https://creativecommons.org/licenses/by-sa/4.0/');
  let called = false;
  globalThis.fetch = async () => { called = true; return json({results:[]}); };
  await assert.rejects(() => searchApi(input({search_provider:'brave',brave_storage_allowed:false})), /правом хранения/);
  assert.equal(called, false);
  const originalTavily = process.env.COSMOCODE_TAVILY_KEY;
  try {
    process.env.COSMOCODE_TAVILY_KEY = 'synthetic-test-key';
    globalThis.fetch = async (_url, options) => { const body=JSON.parse(options.body);assert.equal(body.include_answer,false);assert.equal(body.include_raw_content,false);return json({results:[]}); };
    await searchApi(input({search_provider:'tavily'}));
  } finally { if(originalTavily===undefined)delete process.env.COSMOCODE_TAVILY_KEY;else process.env.COSMOCODE_TAVILY_KEY=originalTavily; }
  const directory=path.resolve('tests/.search-runtime',randomUUID());await mkdir(directory,{recursive:true});
  const originalCache=process.env.COSMOCODE_SEARCH_CACHE;
  try {
    process.env.COSMOCODE_SEARCH_CACHE=directory;
    const {stackExchangeRequest}=await import('../search-state.mjs');
    let requests=0;const request=async()=>{requests++;return {items:[],backoff:30};};
    await stackExchangeRequest('https://api.stackexchange.com/2.3/search/advanced?q=one',request);
    const fresh=await import('../search-state.mjs?fresh='+randomUUID());
    await fresh.stackExchangeRequest('https://api.stackexchange.com/2.3/search/advanced?q=one',request);
    assert.equal(requests,1);
    await assert.rejects(()=>fresh.stackExchangeRequest('https://api.stackexchange.com/2.3/search/advanced?q=two',request),/пауза/);
    assert.equal(requests,1);
  } finally { if(originalCache===undefined)delete process.env.COSMOCODE_SEARCH_CACHE;else process.env.COSMOCODE_SEARCH_CACHE=originalCache; }
  console.log('PASS image attribution and license survive normalization; Brave storage gate, Tavily flags, persistent query cache and backoff');
} finally { globalThis.fetch = originalFetch; }
