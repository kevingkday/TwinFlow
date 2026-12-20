/**
 * Firecrawl Scraper Service Adapter
 * Takes an article URL, crawls it via Firecrawl API, and returns clean Markdown/text content.
 */

export interface ScrapedArticleResult {
  markdown: string;
  title?: string;
  sourceUrl: string;
  success: boolean;
  /** Original publication time from the source page, when the crawl reports one. */
  publishedAt?: string | null;
  /** Diagnostic trace of attempted scrape strategies (e.g. firecrawl:402, direct:403, jina:429). */
  diagnostics?: string[];
}

export interface CrawlArticleOptions {
  firecrawlTimeoutMs?: number;
  directTimeoutMs?: number;
  jinaTimeoutMs?: number;
  useJinaFallback?: boolean;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#038;/g, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#8217;|&#8216;/gi, "'")
    .replace(/&#8220;|&#8221;/g, '"')
    .replace(/&#8211;/g, '–')
    .replace(/&#8212;/g, '—')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function isBlockedPage(title: string, body: string): boolean {
  const t = title.toLowerCase();
  if (
    /just a moment|attention required|access denied|403 forbidden|404 not found|robot or human|verify you are human|cloudflare/i.test(
      t
    )
  ) {
    return true;
  }
  const b = body.slice(0, 600).toLowerCase();
  if (
    b.includes('enable javascript and cookies to continue') ||
    b.includes('checking if the site connection is secure') ||
    b.includes('cf-browser-verification')
  ) {
    return true;
  }
  return false;
}

function extractReadableTextFromHtml(html: string): {
  title?: string;
  publishedAt?: string | null;
  text: string;
} {
  const ogTitleMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const rawTitle = (ogTitleMatch?.[1] || titleMatch?.[1] || '').trim();
  const title = rawTitle ? decodeHtmlEntities(rawTitle) : undefined;

  const pubMatch =
    html.match(/<meta[^>]+property=["']article:published_time["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']article:published_time["']/i);
  const publishedAt = pubMatch?.[1]?.trim() || null;

  const cleanHtmlFragment = (fragment: string): string =>
    decodeHtmlEntities(
      fragment
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
        .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
        .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
        .replace(/<\/(p|li|h[1-6]|tr|div|section|article|blockquote)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n')
        .trim()
    );

  // Prefer semantic <article> or <main> container to avoid nav/header/sidebar noise
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (articleMatch?.[1]) {
    const articleText = cleanHtmlFragment(articleMatch[1]);
    if (articleText.length > 300) {
      return { title, publishedAt, text: articleText };
    }
  }

  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch?.[1]) {
    const mainText = cleanHtmlFragment(mainMatch[1]);
    if (mainText.length > 300) {
      return { title, publishedAt, text: mainText };
    }
  }

  const fullText = cleanHtmlFragment(html.replace(/<header[\s\S]*?<\/header>/gi, ' '));
  return { title, publishedAt, text: fullText };
}

export async function crawlArticle(
  url: string,
  apiKey?: string,
  fallbackSnippet = '',
  options?: CrawlArticleOptions
): Promise<ScrapedArticleResult> {
  const cleanKey = (apiKey || '').trim();
  const firecrawlTimeoutMs = options?.firecrawlTimeoutMs ?? 8000;
  const directTimeoutMs = options?.directTimeoutMs ?? 5000;
  const jinaTimeoutMs = options?.jinaTimeoutMs ?? 10000;
  const useJinaFallback = options?.useJinaFallback ?? false;
  const diagnostics: string[] = [];

  // 1. If live Firecrawl key is available, call Firecrawl API
  if (cleanKey && !cleanKey.includes('your_') && cleanKey.length > 10) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), firecrawlTimeoutMs);
      let response: Response;
      try {
        response = await fetch('https://api.firecrawl.dev/v2/scrape', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cleanKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            url,
            formats: ['markdown'],
            onlyMainContent: true,
            waitFor: 1000,
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (response.ok) {
        const json = (await response.json()) as {
          success?: boolean;
          data?: {
            markdown?: string;
            metadata?: {
              title?: string;
              publishedTime?: string;
              date?: string;
              [key: string]: unknown;
            };
          };
        };

        const md = (json.data?.markdown || '').trim();
        const metaTitle = json.data?.metadata?.title || '';
        if (md.length > 150 && !isBlockedPage(metaTitle, md)) {
          const meta = json.data?.metadata || {};
          const published =
            (typeof meta.publishedTime === 'string' && meta.publishedTime) ||
            (typeof meta['article:published_time'] === 'string' && (meta['article:published_time'] as string)) ||
            (typeof meta.date === 'string' && meta.date) ||
            null;
          diagnostics.push(`firecrawl:200(${md.length})`);
          return {
            markdown: md,
            title: metaTitle || undefined,
            sourceUrl: url,
            success: true,
            publishedAt: published,
            diagnostics,
          };
        }
        diagnostics.push(`firecrawl:200_rejected(len=${md.length},title=${metaTitle.slice(0, 40)})`);
      } else {
        diagnostics.push(`firecrawl:http_${response.status}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      diagnostics.push(`firecrawl:err(${msg.slice(0, 60)})`);
      console.warn(`Firecrawl scrape failed for ${url}, falling back to direct fetch:`, msg);
    }
  } else {
    diagnostics.push('firecrawl:skipped');
  }

  // 2. Direct HTTP fetch fallback for public HTML pages (e.g. government/news releases)
  if (/^https?:\/\//i.test(url)) {
    let directStatus = 0;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), directTimeoutMs);
      let res: Response;
      try {
        res = await fetch(url, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      directStatus = res.status;
      if (res.ok) {
        const html = await res.text();
        const extracted = extractReadableTextFromHtml(html);
        if (extracted.text.length > 200 && !isBlockedPage(extracted.title || '', extracted.text)) {
          diagnostics.push(`direct:200(${extracted.text.length})`);
          return {
            markdown: extracted.text,
            title: extracted.title,
            sourceUrl: url,
            success: true,
            publishedAt: extracted.publishedAt,
            diagnostics,
          };
        }
        diagnostics.push(`direct:200_rejected(len=${extracted.text.length},title=${(extracted.title || '').slice(0, 40)})`);
      } else {
        diagnostics.push(`direct:http_${res.status}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      diagnostics.push(`direct:err(${msg.slice(0, 60)})`);
      console.warn(`Direct HTTP fetch failed for ${url}:`, msg);
    }

    // 3. WordPress REST API fallback (works for Newspack / WP.com / self-hosted WordPress news sites)
    if (useJinaFallback && directStatus !== 404) {
      try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split('/').filter(Boolean);
        const slug = segments[segments.length - 1] || '';
        if (slug && /^[a-z0-9-]+$/i.test(slug) && slug.length >= 4) {
          const wpUrl = `${parsed.origin}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}&_fields=title,date,content`;
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), directTimeoutMs);
          let wpRes: Response;
          try {
            wpRes = await fetch(wpUrl, {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
                Accept: 'application/json',
              },
              signal: controller.signal,
            });
          } finally {
            clearTimeout(timer);
          }
          if (wpRes.ok) {
            const posts = (await wpRes.json()) as Array<{
              date?: string;
              title?: { rendered?: string };
              content?: { rendered?: string };
            }>;
            const post = Array.isArray(posts) ? posts[0] : null;
            const renderedHtml = post?.content?.rendered || '';
            const extracted = extractReadableTextFromHtml(`<article>${renderedHtml}</article>`);
            const wpTitle = post?.title?.rendered ? decodeHtmlEntities(post.title.rendered.replace(/<[^>]+>/g, '').trim()) : undefined;
            if (extracted.text.length > 200) {
              diagnostics.push(`wp-json:200(${extracted.text.length})`);
              return {
                markdown: extracted.text,
                title: wpTitle,
                sourceUrl: url,
                success: true,
                publishedAt: post?.date || null,
                diagnostics,
              };
            }
            diagnostics.push(`wp-json:200_empty`);
          } else {
            diagnostics.push(`wp-json:http_${wpRes.status}`);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        diagnostics.push(`wp-json:err(${msg.slice(0, 60)})`);
      }
    }

    // 4. Jina Reader fallback (enabled for manual article ingestion when direct fetch is blocked by WAF / Worker IP restrictions)
    if (useJinaFallback && directStatus !== 404) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), jinaTimeoutMs);
        let jinaRes: Response;
        try {
          jinaRes = await fetch(`https://r.jina.ai/${url}`, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
              Accept: 'text/plain, text/markdown',
              'X-Return-Format': 'markdown',
            },
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        if (jinaRes.ok) {
          const raw = await jinaRes.text();
          const titleMatch = raw.match(/^Title:\s*(.+)$/m);
          const pubMatch = raw.match(/^Published Time:\s*(.+)$/m);
          const contentIdx = raw.indexOf('Markdown Content:');
          const body = (contentIdx >= 0 ? raw.slice(contentIdx + 'Markdown Content:'.length) : raw).trim();
          const jinaTitle = titleMatch?.[1]?.trim();
          if (body.length > 200 && !isBlockedPage(jinaTitle || '', body)) {
            diagnostics.push(`jina:200(${body.length})`);
            return {
              markdown: body,
              title: jinaTitle || undefined,
              sourceUrl: url,
              success: true,
              publishedAt: pubMatch?.[1]?.trim() || null,
              diagnostics,
            };
          }
          diagnostics.push(`jina:200_rejected(len=${body.length},title=${(jinaTitle || '').slice(0, 40)})`);
        } else {
          diagnostics.push(`jina:http_${jinaRes.status}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        diagnostics.push(`jina:err(${msg.slice(0, 60)})`);
        console.warn(`Jina Reader fallback failed for ${url}:`, msg);
      }
    }
  }

  // Never fabricate fake article content on scrape failure — return only the real fallbackSnippet if provided.
  return {
    markdown: fallbackSnippet.trim(),
    sourceUrl: url,
    success: false,
    diagnostics,
  };
}
