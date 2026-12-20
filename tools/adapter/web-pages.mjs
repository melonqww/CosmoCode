// Public-page DNS pinning, redirects, extraction and bounded responses.
import {Agent, fetch as pinnedFetch} from 'undici';
import {Readability} from '@mozilla/readability';
import {parseHTML} from 'linkedom';
import {lookup} from 'node:dns/promises';
function publicIp(ip) {
    if (ip.includes(":"))
        return /^2[0-9a-f]{3}:/i.test(ip) || /^3[0-9a-f]{3}:/i.test(ip);
    const p = ip.split(".").map(Number);
    return p.length === 4 && ![0, 10, 127].includes(p[0]) && p[0] < 224 && !(p[0] === 169 && p[1] === 254) && !(p[0] === 172 && p[1] >= 16 && p[1] <= 31) && !(p[0] === 192 && p[1] === 168) && !(p[0] === 100 && p[1] >= 64 && p[1] <= 127) && !(p[0] === 198 && [18, 19].includes(p[1]));
}
async function downloadPublic(address) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
        let url = new URL(address);
        for (let redirects = 0; redirects <= 5; redirects++) {
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port && !["80", "443"].includes(url.port))
                throw new Error("Допускаются только публичные HTTP/HTTPS страницы.");
            const host = url.hostname.toLowerCase(), route = url.pathname;
            const searchPage = (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/search(?:\/|$)/.test(route)) || ((host === 'bing.com' || host.endsWith('.bing.com')) && /^\/(?:search|news\/search|images\/search)(?:\/|$)/.test(route)) || ((host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) && (url.searchParams.has('q') || /^\/(?:html|lite)(?:\/|$)/.test(route))) || host === 'news.google.com';
            if (searchPage)
                throw new Error('HTML-выдача поисковиков недоступна. Используйте подключённый Tavily или Brave Search API.');
            const hosts = await lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true });
            if (!hosts.length || hosts.some(h => !publicIp(h.address)))
                throw new Error("Локальные и служебные адреса недоступны для веб-инструмента.");
            const fixed = hosts.find(h => h.family === 4) || hosts[0];
            const dispatcher = new Agent({ connect: { lookup: (_host, opts, callback) => opts?.all ? callback(null, [fixed]) : callback(null, fixed.address, fixed.family) } });
            try {
                const response = await pinnedFetch(url, { dispatcher, redirect: "manual", signal: controller.signal, headers: { "User-Agent": "CosmoCode/0.1", "Accept": "text/html,text/plain,application/json,application/rss+xml" } });
                if ([301, 302, 303, 307, 308].includes(response.status)) {
                    const next = response.headers.get("location");
                    await response.body?.cancel();
                    if (!next)
                        throw new Error("Перенаправление без адреса.");
                    url = new URL(next, url);
                    continue;
                }
                if (!response.ok) {
                    await response.body?.cancel();
                    throw new Error("Источник вернул HTTP " + response.status + (response.status === 429 ? " · ограничение запросов. Попробуйте позже." : ""));
                }
                const type = response.headers.get("content-type") || "";
                if (!/text\/|json|xml/i.test(type)) {
                    await response.body?.cancel();
                    throw new Error("Ссылка не является текстовой страницей.");
                }
                const reader = response.body.getReader();
                let length = 0;
                const chunks = [];
                for (;;) {
                    const item = await reader.read();
                    if (item.done)
                        break;
                    length += item.value.length;
                    if (length > 2 * 1024 * 1024) {
                        await reader.cancel();
                        throw new Error("Страница превышает 2 МБ.");
                    }
                    chunks.push(item.value);
                }
                const bytes = Buffer.concat(chunks);
                const charset = type.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1] ?? bytes.subarray(0, 4096).toString("ascii").match(/charset\s*=\s*["']?([a-z0-9_-]+)/i)?.[1] ?? "utf-8";
                let text;
                try {
                    text = new TextDecoder(charset).decode(bytes);
                }
                catch {
                    text = bytes.toString("utf8");
                }
                return { url: url.href, type, text };
            }
            finally {
                await dispatcher.close();
            }
        }
        throw new Error("Слишком много перенаправлений.");
    }
    finally {
        clearTimeout(timer);
    }
}
function readableText(root) {
    const copy = root.cloneNode(true);
    for (const element of copy.querySelectorAll("script,style,noscript,nav,footer,header,aside,form,button,svg,[hidden],[aria-hidden='true']"))
        element.remove();
    const document = copy.ownerDocument ?? copy;
    for (const element of copy.querySelectorAll("br"))
        element.replaceWith(document.createTextNode("\n"));
    for (const element of copy.querySelectorAll("td,th"))
        element.appendChild(document.createTextNode("\t"));
    for (const element of copy.querySelectorAll("p,div,section,article,h1,h2,h3,h4,h5,h6,li,pre,blockquote,tr")) {
        element.insertBefore(document.createTextNode("\n"), element.firstChild);
        element.appendChild(document.createTextNode("\n"));
    }
    return String(copy.textContent ?? copy.documentElement?.textContent ?? "").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function structuredArticle(document) {
    const texts = [];
    function visit(value, depth = 0) {
        if (!value || typeof value !== "object" || depth > 12)
            return;
        if (Array.isArray(value)) {
            for (const item of value)
                visit(item, depth + 1);
            return;
        }
        if (typeof value.articleBody === "string")
            texts.push(value.articleBody);
        if (value["@graph"])
            visit(value["@graph"], depth + 1);
        if (value.mainEntity)
            visit(value.mainEntity, depth + 1);
    }
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
            visit(JSON.parse(script.textContent));
        }
        catch { }
    }
    return texts.sort((a, b) => b.length - a.length)[0] ?? "";
}
export async function fetchPage(address) {
    const response = await downloadPublic(address);
    if (!/html/i.test(response.type))
        return { url: response.url, title: new URL(response.url).hostname, text: response.text.slice(0, 24000), truncated: response.text.length > 24000 };
    const { document } = parseHTML(response.text);
    Object.defineProperty(document, "documentURI", { value: response.url });
    Object.defineProperty(document, "URL", { value: response.url });
    for (const anchor of document.querySelectorAll("a[href]")) {
        try {
            anchor.setAttribute("href", new URL(anchor.getAttribute("href"), response.url).href);
        }
        catch { }
    }
    const structured = structuredArticle(document);
    const title = document.querySelector('meta[property="og:title"]')?.getAttribute("content") || document.title || new URL(response.url).hostname;
    let article;
    try {
        article = new Readability(document.cloneNode(true)).parse();
    }
    catch { }
    let text = article?.content ? readableText(parseHTML(article.content).document) : String(article?.textContent ?? "").trim();
    let extraction = "article";
    if (text.length < 200) {
        const main = document.querySelector("main,[role='main'],article,#content,.post-content,.entry-content");
        const fallback = readableText(main ?? document.body ?? document);
        const replacement = structured.length > fallback.length ? structured : fallback;
        if (replacement.length > text.length) {
            text = replacement;
            extraction = replacement === structured ? "structured" : "page";
        }
    }
    if (!text || text.length < 80 && /javascript|sign in|log in|войти|авторизац/i.test(text) || text.length < 2000 && /verify you are human|checking your browser|just a moment|access denied|проверка браузера/i.test(text))
        throw new Error("Не удалось прочитать содержимое: сайт требует JavaScript, вход или проверку браузера.");
    return { url: response.url, title: article?.title || title, text: text.slice(0, 24000), truncated: text.length > 24000, extraction };
}
