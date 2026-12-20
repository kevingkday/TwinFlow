/**
 * Company Trigger Scout ("Reverse News-to-Lead")
 *
 * Given a target company name (and optional website/location/industry/notes),
 * actively hunts across 4 outreach-trigger channels in parallel:
 *   1. company_news   — Direct company mentions in Google News (SerpAPI + Firecrawl)
 *   2. website_update — Recent developments on the company's website (homepage + news/blog/press/careers)
 *   3. contact_news   — Key decision-makers (Apollo) + news/updates mentioning those executives
 *   4. industry_news  — Related industry / local market news affecting that business
 *
 * Synthesizes all findings with OpenAI gpt-4o-mini (with deterministic fallback) into:
 *   - Ranked outreach reasons ("excuses to reach out") tagged by channel
 *   - Best primary outreach angle & cold intro hook
 *   - Grounded executive summary bullets & tailored cold outreach email
 */

import { searchTargetedSerpNews, type SerpArticle } from './serpNews';
import { crawlArticle } from './firecrawl';
import {
  resolveSignalContacts,
  searchApolloOrganization,
  enrichApolloOrganization,
  type ResolvedContact,
} from './apollo';
import { usableCompanyDomain } from './signalQuality';

export type TriggerChannel =
  | 'company_news'
  | 'website_update'
  | 'contact_news'
  | 'industry_news';

export interface OutreachReason {
  channel: TriggerChannel;
  channelLabel: string;
  headline: string;
  summary: string;
  whyItMatters: string;
  sourceUrl: string;
  sourceLabel: string;
  publishedAt: string;
  verbatimQuote?: string;
  contactName?: string;
}

export interface ChannelScanStatus {
  channel: TriggerChannel;
  label: string;
  checked: boolean;
  foundCount: number;
  note?: string;
}

export interface CompanyScoutInput {
  companyName: string;
  website?: string;
  industry?: string;
  location?: string;
  notes?: string;
  /** Seller context for tailoring the pitch and "why it matters" */
  sellerContext?: {
    userName?: string;
    userOrganization?: string;
    servicesOffered?: string[];
    valueProp?: string;
    userMission?: string;
    targetIndustries?: string[];
    buyerRoles?: string[];
    userIntent?: string;
    gl?: string;
    apolloLocations?: string[];
  };
  apiKeys: {
    serpApiKey?: string;
    firecrawlApiKey?: string;
    openAiApiKey?: string;
    apolloApiKey?: string;
  };
}

export interface CompanyScoutResult {
  companyName: string;
  companyDomain: string | null;
  resolvedIndustry: string | null;
  resolvedLocation: string | null;
  bestReason: OutreachReason;
  reasons: OutreachReason[];
  channelsChecked: ChannelScanStatus[];
  contacts: ResolvedContact[];
  signalTitle: string;
  signalType: string;
  industryTags: string[];
  summaryBullets: string[];
  articleSummary: string;
  whyMatched: string;
  triggerSentence: string | null;
  fitScore: number;
  sourceSnapshot: string;
  draft: {
    subject: string;
    body: string;
  };
}

interface WebsiteFinding {
  url: string;
  pageLabel: string;
  title: string;
  markdown: string;
  publishedAt?: string | null;
}

const CHANNEL_LABELS: Record<TriggerChannel, string> = {
  company_news: 'Company in the News',
  website_update: 'Website Development',
  contact_news: 'Key Contact Update',
  industry_news: 'Related Industry News',
};

function hasUsableOpenAiKey(apiKey?: string): boolean {
  const clean = (apiKey || '').trim();
  return Boolean(clean && !clean.includes('your_') && clean.startsWith('sk-'));
}

export function normalizeWebsiteDomain(raw?: string | null): string | null {
  const value = (raw || '').trim();
  if (!value) return null;
  try {
    const withProto = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    const host = new URL(withProto).hostname.replace(/^www\./i, '').toLowerCase();
    return usableCompanyDomain(host);
  } catch {
    return usableCompanyDomain(value);
  }
}

function escapeQuotes(text: string): string {
  return text.replace(/"/g, '').trim();
}

function buildCompanyNewsQuery(companyName: string, location?: string): string {
  const cleanName = escapeQuotes(companyName);
  const quoted = `"${cleanName}"`;
  const cleanLoc = (location || '').trim();
  if (cleanLoc) {
    const cityPart = cleanLoc.split(',')[0].trim();
    if (cityPart && cityPart.length >= 3) {
      return `${quoted} "${escapeQuotes(cityPart)}"`;
    }
  }
  return quoted;
}

function buildContactNewsQuery(contactName: string, companyName: string): string {
  return `"${escapeQuotes(contactName)}" "${escapeQuotes(companyName)}"`;
}

function buildIndustryNewsQuery(industry: string, location?: string): string {
  const cleanIndustry = escapeQuotes(industry);
  const cleanLoc = (location || '').trim();
  const cityPart = cleanLoc ? cleanLoc.split(',')[0].trim() : '';
  const locClause = cityPart && cityPart.length >= 3 ? ` "${escapeQuotes(cityPart)}"` : '';
  return `"${cleanIndustry}"${locClause} (expansion OR growth OR regulation OR market OR trend OR investment OR launch)`;
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return 'Source';
  }
}

function firstMeaningfulSentence(text: string, maxLen = 220): string {
  const cleaned = text
    .replace(/[#*_`>\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const match = cleaned.match(/[^.!?]{25,220}[.!?]/);
  return (match ? match[0] : cleaned.slice(0, maxLen)).trim();
}

/**
 * Probes the company's homepage plus high-signal update subpages (/news, /blog, /press, /careers)
 * in parallel with tight bounds so we stay fast inside Cloudflare Workers.
 */
async function scanCompanyWebsite(
  domain: string,
  firecrawlApiKey?: string
): Promise<WebsiteFinding[]> {
  const base = `https://${domain}`;
  const candidates: Array<{ url: string; label: string }> = [
    { url: base, label: 'Homepage' },
    { url: `${base}/news`, label: 'Newsroom' },
    { url: `${base}/blog`, label: 'Blog' },
    { url: `${base}/press`, label: 'Press Releases' },
  ];

  const settled = await Promise.allSettled(
    candidates.map(async (target) => {
      const res = await crawlArticle(target.url, firecrawlApiKey, '');
      if (!res.success || !res.markdown || res.markdown.trim().length < 120) {
        return null;
      }
      // Reject obvious 404/not-found soft pages on subpaths
      if (target.label !== 'Homepage') {
        const lowerHead = `${res.title || ''} ${res.markdown.slice(0, 300)}`.toLowerCase();
        if (
          /\b404\b|page not found|cannot be found|doesn't exist|not found/i.test(lowerHead)
        ) {
          return null;
        }
      }
      return {
        url: target.url,
        pageLabel: target.label,
        title: (res.title || `${domain} — ${target.label}`).trim(),
        markdown: res.markdown.trim().slice(0, 3500),
        publishedAt: res.publishedAt || null,
      } satisfies WebsiteFinding;
    })
  );

  const findings: WebsiteFinding[] = [];
  const seenText = new Set<string>();
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled' && outcome.value) {
      const fingerprint = outcome.value.markdown.slice(0, 200).toLowerCase();
      if (seenText.has(fingerprint)) continue;
      seenText.add(fingerprint);
      findings.push(outcome.value);
    }
  }
  return findings;
}

interface SynthesizedPayload {
  signalTitle: string;
  signalType: string;
  resolvedIndustry: string;
  industryTags: string[];
  summaryBullets: string[];
  articleSummary: string;
  whyMatched: string;
  triggerSentence: string;
  fitScore: number;
  reasons: Array<{
    channel: TriggerChannel;
    headline: string;
    summary: string;
    whyItMatters: string;
    sourceUrl: string;
    sourceLabel: string;
    publishedAt: string;
    verbatimQuote?: string;
    contactName?: string;
  }>;
  draft: {
    subject: string;
    body: string;
  };
}

function buildDeterministicFallback(params: {
  companyName: string;
  companyDomain: string | null;
  resolvedIndustry: string | null;
  resolvedLocation: string | null;
  notes?: string;
  companyNews: SerpArticle[];
  websiteFindings: WebsiteFinding[];
  contactNews: Array<{ contact: ResolvedContact; article: SerpArticle }>;
  industryNews: SerpArticle[];
  contacts: ResolvedContact[];
  sellerContext?: CompanyScoutInput['sellerContext'];
}): SynthesizedPayload {
  const {
    companyName,
    companyDomain,
    resolvedIndustry,
    notes,
    companyNews,
    websiteFindings,
    contactNews,
    industryNews,
    contacts,
    sellerContext,
  } = params;

  const nowIso = new Date().toISOString();
  const reasons: SynthesizedPayload['reasons'] = [];

  for (const art of companyNews.slice(0, 3)) {
    reasons.push({
      channel: 'company_news',
      headline: art.title,
      summary: art.snippet || art.title,
      whyItMatters: `Direct recent press coverage gives a natural, timely reason to reach out to ${companyName}.`,
      sourceUrl: art.url,
      sourceLabel: art.publisher || extractHostname(art.url),
      publishedAt: art.publishedAt || nowIso,
      verbatimQuote: firstMeaningfulSentence(art.snippet || art.title),
    });
  }

  for (const item of contactNews.slice(0, 2)) {
    reasons.push({
      channel: 'contact_news',
      headline: item.article.title,
      summary: item.article.snippet || item.article.title,
      whyItMatters: `${item.contact.name} (${item.contact.title || 'Leader'}) was recently featured, creating a warm executive-level conversation starter.`,
      sourceUrl: item.article.url,
      sourceLabel: item.article.publisher || extractHostname(item.article.url),
      publishedAt: item.article.publishedAt || nowIso,
      verbatimQuote: firstMeaningfulSentence(item.article.snippet || item.article.title),
      contactName: item.contact.name,
    });
  }

  for (const site of websiteFindings.slice(0, 2)) {
    const excerpt = firstMeaningfulSentence(site.markdown, 200);
    reasons.push({
      channel: 'website_update',
      headline: `${companyName} ${site.pageLabel}: ${site.title}`.slice(0, 140),
      summary: excerpt || `Active content found on ${companyName}'s ${site.pageLabel.toLowerCase()}.`,
      whyItMatters: `Recent positioning and updates on ${companyName}'s website reveal current priorities you can tie your outreach to.`,
      sourceUrl: site.url,
      sourceLabel: `${companyDomain || companyName} (${site.pageLabel})`,
      publishedAt: site.publishedAt || nowIso,
      verbatimQuote: excerpt || undefined,
    });
  }

  for (const art of industryNews.slice(0, 2)) {
    reasons.push({
      channel: 'industry_news',
      headline: art.title,
      summary: art.snippet || art.title,
      whyItMatters: `Relevant ${resolvedIndustry || 'industry'} trend you can reference as a proactive insight for ${companyName}.`,
      sourceUrl: art.url,
      sourceLabel: art.publisher || extractHostname(art.url),
      publishedAt: art.publishedAt || nowIso,
      verbatimQuote: firstMeaningfulSentence(art.snippet || art.title),
    });
  }

  if (reasons.length === 0) {
    reasons.push({
      channel: 'website_update',
      headline: `Targeted Outreach Opportunity: ${companyName}`,
      summary:
        notes?.trim() ||
        `No recent public press hits were found for ${companyName}; lead with a direct, value-focused introduction tailored to their business.`,
      whyItMatters: `Proactive direct outreach works well for low-press companies that competitors overlook.`,
      sourceUrl: companyDomain ? `https://${companyDomain}` : '',
      sourceLabel: companyDomain || 'Direct Target',
      publishedAt: nowIso,
    });
  }

  const best = reasons[0];
  const primaryContact = contacts[0];
  const firstName =
    primaryContact?.name && !/^(primary|unknown|contact)/i.test(primaryContact.name)
      ? primaryContact.name.split(' ')[0]
      : 'there';
  const senderName = sellerContext?.userName || 'Our Team';
  const senderOrg = sellerContext?.userOrganization || '';
  const offerLine =
    sellerContext?.valueProp ||
    (sellerContext?.servicesOffered?.length
      ? `helping teams with ${sellerContext.servicesOffered.slice(0, 2).join(' and ')}`
      : 'supporting growing teams in your space');

  const signalTypeMap: Record<TriggerChannel, string> = {
    company_news: 'Company News',
    contact_news: 'Executive Update',
    website_update: 'Website Development',
    industry_news: 'Industry Catalyst',
  };

  const summaryBullets = reasons.slice(0, 3).map((r) => `[${CHANNEL_LABELS[r.channel]}] ${r.headline}`);
  if (summaryBullets.length < 2 && notes) {
    summaryBullets.push(`User context: ${notes}`);
  }

  const subject =
    best.channel === 'company_news'
      ? `Congrats on the recent news at ${companyName}`
      : best.channel === 'contact_news'
      ? `Saw your recent feature — quick note for ${companyName}`
      : best.channel === 'website_update'
      ? `Quick note after reviewing ${companyName}'s updates`
      : `Quick ${resolvedIndustry || 'industry'} note for ${companyName}`;

  const introLine =
    best.channel === 'company_news'
      ? `I saw the recent coverage on ${companyName} ("${best.headline.slice(0, 90)}") and wanted to reach out.`
      : best.channel === 'contact_news'
      ? `I came across the recent mention featuring ${best.contactName || 'your leadership team'} ("${best.headline.slice(0, 90)}") and wanted to connect.`
      : best.channel === 'website_update'
      ? `I was reviewing ${companyName}'s website (${best.sourceLabel}) and noticed your focus around "${best.headline.slice(0, 85)}".`
      : `I noticed a timely development in ${resolvedIndustry || 'your market'} ("${best.headline.slice(0, 90)}") that directly impacts teams like ${companyName}.`;

  const body = `Hi ${firstName},\n\n${introLine}\n\n${
    senderOrg ? `At ${senderOrg}, we specialize in ${offerLine}.` : `We focus on ${offerLine}.`
  } Given what's happening right now, I'd love to share a couple of quick ideas tailored to ${companyName}.\n\nOpen to a brief 10-minute chat next week?\n\nBest,\n${senderName}`;

  return {
    signalTitle: best.headline,
    signalType: signalTypeMap[best.channel],
    resolvedIndustry: resolvedIndustry || 'B2B Services',
    industryTags: [resolvedIndustry, signalTypeMap[best.channel]].filter((t): t is string => Boolean(t)),
    summaryBullets,
    articleSummary: best.summary,
    whyMatched: best.whyItMatters,
    triggerSentence: best.verbatimQuote || best.headline,
    fitScore: best.channel === 'company_news' || best.channel === 'contact_news' ? 92 : best.channel === 'website_update' ? 85 : 78,
    reasons,
    draft: { subject, body },
  };
}

async function synthesizeWithOpenAI(params: {
  companyName: string;
  companyDomain: string | null;
  resolvedIndustry: string | null;
  resolvedLocation: string | null;
  notes?: string;
  companyNews: Array<SerpArticle & { crawledExcerpt?: string }>;
  websiteFindings: WebsiteFinding[];
  contactNews: Array<{ contact: ResolvedContact; article: SerpArticle }>;
  industryNews: SerpArticle[];
  contacts: ResolvedContact[];
  sellerContext?: CompanyScoutInput['sellerContext'];
  openAiApiKey: string;
}): Promise<SynthesizedPayload | null> {
  const {
    companyName,
    companyDomain,
    resolvedIndustry,
    resolvedLocation,
    notes,
    companyNews,
    websiteFindings,
    contactNews,
    industryNews,
    contacts,
    sellerContext,
    openAiApiKey,
  } = params;

  const evidenceBlock = {
    targetCompany: {
      name: companyName,
      domain: companyDomain,
      industryHint: resolvedIndustry,
      locationHint: resolvedLocation,
      userNotes: notes || null,
    },
    sellerProfile: {
      senderName: sellerContext?.userName || null,
      senderOrganization: sellerContext?.userOrganization || null,
      servicesOffered: sellerContext?.servicesOffered || [],
      valueProp: sellerContext?.valueProp || null,
      mission: sellerContext?.userMission || null,
      intent: sellerContext?.userIntent || 'b2b_sales',
    },
    discoveredContacts: contacts.slice(0, 4).map((c) => ({
      name: c.name,
      title: c.title,
      email: Boolean(c.email),
    })),
    evidence: {
      company_news: companyNews.map((a) => ({
        title: a.title,
        publisher: a.publisher,
        url: a.url,
        publishedAt: a.publishedAt,
        snippet: a.snippet,
        articleExcerpt: a.crawledExcerpt?.slice(0, 1200) || null,
      })),
      website_update: websiteFindings.map((w) => ({
        pageLabel: w.pageLabel,
        title: w.title,
        url: w.url,
        publishedAt: w.publishedAt || null,
        excerpt: w.markdown.slice(0, 1400),
      })),
      contact_news: contactNews.map((cn) => ({
        contactName: cn.contact.name,
        contactTitle: cn.contact.title,
        title: cn.article.title,
        publisher: cn.article.publisher,
        url: cn.article.url,
        publishedAt: cn.article.publishedAt,
        snippet: cn.article.snippet,
      })),
      industry_news: industryNews.map((a) => ({
        title: a.title,
        publisher: a.publisher,
        url: a.url,
        publishedAt: a.publishedAt,
        snippet: a.snippet,
      })),
    },
  };

  const systemPrompt = `You are a senior B2B sales intelligence analyst running "reverse news-to-lead" research.
The user specifically wants to reach out to a target company and needs the strongest, most authentic, grounded reason ("excuse") to start a conversation right now.

STRICT GROUNDING RULES:
- Use ONLY facts present in the provided evidence JSON. NEVER invent press releases, funding rounds, quotes, or URLs.
- Every item in "reasons" MUST cite an actual sourceUrl from the provided evidence (or the company domain if summarizing a website page).
- Rank "reasons" from strongest outreach trigger to weakest (generally: direct company_news > contact_news > website_update > industry_news, unless a website development or executive news is clearly stronger/more recent).
- Write a crisp, human, non-spammy cold email draft referencing the #1 best reason and connecting it naturally to the seller's offering. Keep the email under 110 words.

Return ONLY valid JSON matching this schema:
{
  "signalTitle": "string (concise headline of the #1 best outreach trigger)",
  "signalType": "Company News" | "Website Development" | "Executive Update" | "Industry Catalyst" | "Target Account",
  "resolvedIndustry": "string (concise industry name for this company)",
  "industryTags": ["string", "string"],
  "summaryBullets": ["bullet 1", "bullet 2", "bullet 3"],
  "articleSummary": "2-3 sentence synthesis of the strongest outreach context found across channels",
  "whyMatched": "1-2 sentence explanation of why this is a great excuse to reach out right now",
  "triggerSentence": "verbatim or tightly grounded trigger fact from the #1 source",
  "fitScore": 70-98,
  "reasons": [
    {
      "channel": "company_news" | "website_update" | "contact_news" | "industry_news",
      "headline": "string",
      "summary": "1-2 sentence factual summary",
      "whyItMatters": "1 sentence explaining how the seller can use this as an outreach angle",
      "sourceUrl": "exact URL from evidence",
      "sourceLabel": "publisher or website page label",
      "publishedAt": "ISO date string",
      "verbatimQuote": "short verbatim phrase from evidence (optional)",
      "contactName": "person name if channel is contact_news (optional)"
    }
  ],
  "draft": {
    "subject": "short, natural subject line",
    "body": "personalized cold email addressed to the primary contact (or 'Hi there,')"
  }
}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    let res: Response;
    try {
      res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openAiApiKey.trim()}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.25,
          max_tokens: 1400,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify(evidenceBlock) },
          ],
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      console.warn(`[CompanyTriggerScout] OpenAI synthesis HTTP ${res.status}`);
      return null;
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = json.choices?.[0]?.message?.content;
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<SynthesizedPayload>;
    if (!parsed.signalTitle || !Array.isArray(parsed.reasons) || parsed.reasons.length === 0) {
      return null;
    }

    const validChannels = new Set<TriggerChannel>([
      'company_news',
      'website_update',
      'contact_news',
      'industry_news',
    ]);
    const cleanedReasons = parsed.reasons
      .filter((r) => r && validChannels.has(r.channel) && typeof r.headline === 'string' && r.headline.trim())
      .map((r) => ({
        channel: r.channel,
        headline: r.headline.trim(),
        summary: (r.summary || r.headline).trim(),
        whyItMatters: (r.whyItMatters || '').trim(),
        sourceUrl: (r.sourceUrl || '').trim(),
        sourceLabel: (r.sourceLabel || extractHostname(r.sourceUrl || '')).trim(),
        publishedAt: r.publishedAt || new Date().toISOString(),
        verbatimQuote: r.verbatimQuote?.trim() || undefined,
        contactName: r.contactName?.trim() || undefined,
      }));

    if (cleanedReasons.length === 0) return null;

    return {
      signalTitle: parsed.signalTitle.trim(),
      signalType: (parsed.signalType || 'Company News').trim(),
      resolvedIndustry: (parsed.resolvedIndustry || resolvedIndustry || 'B2B Services').trim(),
      industryTags: Array.isArray(parsed.industryTags)
        ? parsed.industryTags.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
        : [resolvedIndustry || 'Target Account'],
      summaryBullets: Array.isArray(parsed.summaryBullets) && parsed.summaryBullets.length > 0
        ? parsed.summaryBullets.map((b) => String(b).trim()).filter(Boolean).slice(0, 4)
        : cleanedReasons.slice(0, 3).map((r) => r.headline),
      articleSummary: (parsed.articleSummary || cleanedReasons[0].summary).trim(),
      whyMatched: (parsed.whyMatched || cleanedReasons[0].whyItMatters).trim(),
      triggerSentence: (parsed.triggerSentence || cleanedReasons[0].verbatimQuote || cleanedReasons[0].headline).trim(),
      fitScore: typeof parsed.fitScore === 'number' ? Math.max(60, Math.min(99, Math.round(parsed.fitScore))) : 88,
      reasons: cleanedReasons,
      draft: {
        subject: parsed.draft?.subject?.trim() || `Quick note for ${companyName}`,
        body: parsed.draft?.body?.trim() || '',
      },
    };
  } catch (err) {
    console.warn('[CompanyTriggerScout] OpenAI synthesis failed, using fallback:', err);
    return null;
  }
}

/**
 * Main entry point: runs all 4 reverse-scouting radars for a target company and synthesizes
 * the best reasons to reach out + contacts + tailored outreach draft.
 */
export async function scoutCompanyTriggers(
  input: CompanyScoutInput
): Promise<CompanyScoutResult> {
  const companyName = input.companyName.trim();
  const gl = input.sellerContext?.gl || 'us';
  const { serpApiKey, firecrawlApiKey, openAiApiKey, apolloApiKey } = input.apiKeys;

  let companyDomain = normalizeWebsiteDomain(input.website);
  let resolvedIndustry = (input.industry || '').trim() || null;
  const resolvedLocation = (input.location || '').trim() || null;

  // Phase 1: Run Company News + Apollo Org/Contact Discovery in parallel
  const companyNewsQuery = buildCompanyNewsQuery(companyName, resolvedLocation || undefined);

  const [companyNewsRaw, apolloOrg, contactResolution] = await Promise.all([
    searchTargetedSerpNews(companyNewsQuery, serpApiKey, {
      limit: 5,
      gl,
      maxAgeDays: 180,
      tbs: 'qdr:m6',
    }),
    companyDomain
      ? enrichApolloOrganization(companyDomain, apolloApiKey).catch(() => null)
      : searchApolloOrganization(
          companyName,
          input.sellerContext?.apolloLocations,
          apolloApiKey
        ).catch(() => null),
    resolveSignalContacts(
      {
        companyName,
        companyDomain: companyDomain || undefined,
        buyerTitles: input.sellerContext?.buyerRoles?.length
          ? input.sellerContext.buyerRoles
          : undefined,
        industries: [
          ...(resolvedIndustry ? [resolvedIndustry] : []),
          ...(input.sellerContext?.targetIndustries || []),
        ],
        locations: input.sellerContext?.apolloLocations,
      },
      apolloApiKey
    ).catch(() => ({ contacts: [], trail: [] })),
  ]);

  if (!companyDomain && apolloOrg?.domain) {
    companyDomain = normalizeWebsiteDomain(apolloOrg.domain);
  }
  if (!companyDomain && contactResolution.contacts[0]?.companyDomain) {
    companyDomain = normalizeWebsiteDomain(contactResolution.contacts[0].companyDomain);
  }
  if (!resolvedIndustry && apolloOrg?.industry) {
    resolvedIndustry = apolloOrg.industry;
  }

  // Fallback industry from user's target industries if still unknown
  const industryForSearch =
    resolvedIndustry || input.sellerContext?.targetIndustries?.[0] || null;

  // Phase 2: In parallel, run:
  //   - Firecrawl on top 1 company news article (for deeper quotes)
  //   - Firecrawl on company website (homepage + /news, /blog, /press)
  //   - Key contact news search (top 2 named decision-makers)
  //   - Related industry/local news search
  const topNamedContacts = contactResolution.contacts
    .filter((c) => c.name && c.name.trim().split(/\s+/).length >= 2)
    .slice(0, 2);

  const [topArticleCrawl, websiteFindings, contactNewsBatches, industryNewsRaw] =
    await Promise.all([
      companyNewsRaw[0]?.url
        ? crawlArticle(companyNewsRaw[0].url, firecrawlApiKey, companyNewsRaw[0].snippet).catch(
            () => null
          )
        : Promise.resolve(null),
      companyDomain
        ? scanCompanyWebsite(companyDomain, firecrawlApiKey).catch(() => [])
        : Promise.resolve([]),
      Promise.all(
        topNamedContacts.map(async (contact) => {
          const articles = await searchTargetedSerpNews(
            buildContactNewsQuery(contact.name, companyName),
            serpApiKey,
            { limit: 2, gl, maxAgeDays: 180 }
          );
          return articles.map((article) => ({ contact, article }));
        })
      ),
      industryForSearch
        ? searchTargetedSerpNews(
            buildIndustryNewsQuery(industryForSearch, resolvedLocation || undefined),
            serpApiKey,
            { limit: 3, gl, maxAgeDays: 45, tbs: 'qdr:m' }
          )
        : Promise.resolve([]),
    ]);

  const companyNews = companyNewsRaw.map((art, idx) => ({
    ...art,
    crawledExcerpt:
      idx === 0 && topArticleCrawl?.success && topArticleCrawl.markdown
        ? topArticleCrawl.markdown.slice(0, 2500)
        : undefined,
  }));

  // Deduplicate contact news against company news URLs
  const companyNewsUrls = new Set(companyNews.map((a) => a.url));
  const contactNews = contactNewsBatches
    .flat()
    .filter((item) => !companyNewsUrls.has(item.article.url));

  // Deduplicate industry news against company & contact news
  const seenUrls = new Set([
    ...companyNewsUrls,
    ...contactNews.map((item) => item.article.url),
  ]);
  const industryNews = industryNewsRaw.filter((art) => !seenUrls.has(art.url));

  const channelsChecked: ChannelScanStatus[] = [
    {
      channel: 'company_news',
      label: CHANNEL_LABELS.company_news,
      checked: true,
      foundCount: companyNews.length,
      note: companyNews.length
        ? `Found ${companyNews.length} recent news mention${companyNews.length === 1 ? '' : 's'}`
        : serpApiKey
        ? 'No recent direct press mentions'
        : 'SerpAPI key not configured',
    },
    {
      channel: 'website_update',
      label: CHANNEL_LABELS.website_update,
      checked: Boolean(companyDomain),
      foundCount: websiteFindings.length,
      note: !companyDomain
        ? 'No website domain provided or discovered'
        : websiteFindings.length
        ? `Scanned ${websiteFindings.map((w) => w.pageLabel).join(', ')}`
        : 'Website unreachable or no recent updates detected',
    },
    {
      channel: 'contact_news',
      label: CHANNEL_LABELS.contact_news,
      checked: topNamedContacts.length > 0,
      foundCount: contactNews.length,
      note:
        topNamedContacts.length === 0
          ? 'No named contacts found yet to check news'
          : contactNews.length
          ? `Found ${contactNews.length} update${contactNews.length === 1 ? '' : 's'} for ${topNamedContacts.map((c) => c.name).join(', ')}`
          : `Checked ${topNamedContacts.map((c) => c.name).join(', ')} — no recent press`,
    },
    {
      channel: 'industry_news',
      label: CHANNEL_LABELS.industry_news,
      checked: Boolean(industryForSearch),
      foundCount: industryNews.length,
      note: !industryForSearch
        ? 'Add an industry hint to scan related sector news'
        : industryNews.length
        ? `Found ${industryNews.length} timely ${industryForSearch} article${industryNews.length === 1 ? '' : 's'}`
        : 'No recent industry news hits',
    },
  ];

  // Phase 3: Synthesize with OpenAI (or deterministic fallback)
  const fallback = buildDeterministicFallback({
    companyName,
    companyDomain,
    resolvedIndustry,
    resolvedLocation,
    notes: input.notes,
    companyNews,
    websiteFindings,
    contactNews,
    industryNews,
    contacts: contactResolution.contacts,
    sellerContext: input.sellerContext,
  });

  const hasAnyEvidence =
    companyNews.length > 0 ||
    websiteFindings.length > 0 ||
    contactNews.length > 0 ||
    industryNews.length > 0;

  const synthesized =
    hasAnyEvidence && hasUsableOpenAiKey(openAiApiKey)
      ? (await synthesizeWithOpenAI({
          companyName,
          companyDomain,
          resolvedIndustry,
          resolvedLocation,
          notes: input.notes,
          companyNews,
          websiteFindings,
          contactNews,
          industryNews,
          contacts: contactResolution.contacts,
          sellerContext: input.sellerContext,
          openAiApiKey: openAiApiKey!,
        })) || fallback
      : fallback;

  const finalReasons: OutreachReason[] = synthesized.reasons.map((r) => ({
    ...r,
    channelLabel: CHANNEL_LABELS[r.channel],
  }));

  const bestReason = finalReasons[0];

  // Build combined source snapshot for downstream Research Brief & auditability
  const snapshotParts: string[] = [];
  for (const a of companyNews.slice(0, 2)) {
    snapshotParts.push(
      `[Company News] ${a.title} (${a.publisher}, ${a.publishedAt})\n${a.crawledExcerpt || a.snippet}`
    );
  }
  for (const w of websiteFindings.slice(0, 2)) {
    snapshotParts.push(`[Website: ${w.pageLabel}] ${w.title} (${w.url})\n${w.markdown.slice(0, 1500)}`);
  }
  for (const cn of contactNews.slice(0, 2)) {
    snapshotParts.push(
      `[Key Contact: ${cn.contact.name}] ${cn.article.title} (${cn.article.publisher})\n${cn.article.snippet}`
    );
  }
  for (const ind of industryNews.slice(0, 2)) {
    snapshotParts.push(`[Industry News] ${ind.title} (${ind.publisher})\n${ind.snippet}`);
  }

  return {
    companyName,
    companyDomain,
    resolvedIndustry: synthesized.resolvedIndustry || resolvedIndustry,
    resolvedLocation,
    bestReason,
    reasons: finalReasons,
    channelsChecked,
    contacts: contactResolution.contacts,
    signalTitle: synthesized.signalTitle,
    signalType: synthesized.signalType,
    industryTags: synthesized.industryTags,
    summaryBullets: synthesized.summaryBullets,
    articleSummary: synthesized.articleSummary,
    whyMatched: synthesized.whyMatched,
    triggerSentence: synthesized.triggerSentence || null,
    fitScore: synthesized.fitScore,
    sourceSnapshot: snapshotParts.join('\n\n---\n\n').slice(0, 6000),
    draft: {
      subject: synthesized.draft.subject || fallback.draft.subject,
      body: synthesized.draft.body || fallback.draft.body,
    },
  };
}
