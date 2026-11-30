# Search service review

Reviewed on 2026-11-28 for a free, MIT-licensed Windows desktop application. CosmoCode has no hosted search proxy, shared API key, central result database, or bundled search index. Requests go from the user's device to the selected service. Results may remain in that user's conversations and exports.

## Services and conditions

| Service | Current use | Conditions carried into the client |
| --- | --- | --- |
| SearXNG | JSON Search API at a user-configured, authorized URL | No automatic public-instance pool. The server is not bundled. Operators control access, formats, quotas, and their own rules. Errors and disabled JSON endpoints are respected; no CAPTCHA or HTML-scraping bypass is implemented. |
| Wikipedia / Wikimedia Commons | Action API, short search extracts, image metadata | Requests identify CosmoCode and its repository. Preserve source links, authors, and supplied license metadata. Commons files have individual licenses; public availability does not establish reuse rights. |
| GitHub | Public repository search metadata | Preserve repository links and respect API limits. A repository's appearance in search does not license its code for incorporation. |
| Stack Exchange | Question titles, links, scores, answer counts, and supplied attribution | Preserve author and license metadata. Native app requests cache repeated queries for one minute and retain API-requested backoff across adapter processes. |
| Hacker News / Algolia | Public search metadata and discussion links | Preserve original and discussion links. Returned content remains subject to its authors' rights. |
| GDELT DOC 2.0 | Article-list JSON: headline, publisher domain, link, and date; English search keywords | Preserve the GDELT citation and link. GDELT permits free dataset use, including commercial use. This permission does not license linked articles; this integration fetches no article text or images. |
| Tavily | User's own API key; generated answers and raw page content disabled | The API terms and the user's plan apply. Current official guidance permits retaining returned results; underlying publisher rights still apply. |
| Brave Search API | User's own API key | Calls require explicit confirmation that the plan permits result storage, because conversations retain results. General API access does not itself provide storage rights or publisher-content rights. |

Search tools return bounded results with source URLs. The client keeps image author, credit, license, and license URL when supplied, through serialization and in the source display. Missing metadata remains unknown. A public-domain mark is not converted to CC0. Arbitrary website content read afterwards has separate terms.

The previous default public SearXNG pool was removed: public access to a website is not authorization for its JSON API, and PrivAU documents separately issued API keys. Google News RSS was replaced because its published robots rules do not permit the previous `/rss/search` path. The open news backend now uses GDELT's documented article-list API, with Hacker News as another source. Service failures remain visible; availability is not guaranteed.

## Distribution decision

The source and native libraries are covered by the application's dependency inventory. This client does not include SearXNG server code, search-engine software, or a licensed corpus of third-party search results. Service access is performed under the user's own access rights and configuration. The documented service conditions above are continuing use obligations, not a missing application software license.

For this free desktop distribution, the earlier generic service-review item is addressed by this source-linked review and the client controls above. This does not certify every query, export, public repost, public-instance policy, or future service change. A hosted search product, shared credentials, centralized result redistribution, or a paid contractual offering requires a new review before launch.

`search-review.json` binds the reviewed implementation and this document to hashes. The license audit reopens the check when either changes. Future commercial seller/contact requirements are recorded separately and do not describe the current free desktop distribution.

## Primary sources

- [SearXNG Search API](https://docs.searxng.org/dev/search_api.html)
- [SearXNG project and license](https://github.com/searxng/searxng)
- [MediaWiki API etiquette](https://www.mediawiki.org/wiki/API:Etiquette)
- [Wikimedia content reuse](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)
- [GitHub API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
- [Stack Exchange throttles](https://api.stackexchange.com/docs/throttle)
- [Hacker News Search API](https://hn.algolia.com/api)
- [Google terms](https://policies.google.com/terms)
- [Google News robots rules](https://news.google.com/robots.txt)
- [PrivAU API access](https://priv.au/api)
- [GDELT DOC 2.0 API](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/)
- [GDELT terms of use](https://www.gdeltproject.org/about.html#termsofuse)
- [Tavily terms](https://www.tavily.com/terms)
- [Tavily storage guidance](https://help.tavily.com/articles/1612400809-storing-caching-retaining-output)
- [Brave API terms](https://api-dashboard.search.brave.com/terms-of-service)
- [Brave storage-rights guidance](https://brave.com/search/api/)
