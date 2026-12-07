import { isVerifiedEmailStatus } from './signalQuality';

/**
 * Apollo Contact Matching Service Adapter
 * Takes extracted person's name, role, and company domain to query Apollo for a verified
 * business email and LinkedIn URL. Gracefully falls back if no exact match is found.
 */

export interface ApolloContactResult {
  email?: string;
  linkedinUrl?: string;
  avatarUrl?: string;
  companyDomain?: string;
  apolloPersonId?: string;
  matched: boolean;
  status: 'verified' | 'inferred' | 'fallback';
}

export function stripLegalSuffix(companyName: string): string {
  return (companyName || '')
    .replace(/,?\s*\b(inc|incorporated|corp|corporation|ltd|limited|llc|llp|lp|co|company|plc|gmbh|sa|ulc)\.?$/i, '')
    .trim();
}

export async function findApolloContact(
  name: string,
  role: string,
  companyDomain: string,
  apiKey?: string,
  organizationName?: string
): Promise<ApolloContactResult> {
  const cleanKey = (apiKey || '').trim();

  // Clean honorifics / titles from name so search and fallback email are clean
  const cleanFullName = name.replace(/^(dr|mr|mrs|ms|prof|hon)\.?\s+/i, '').trim() || name.trim();
  const nameParts = cleanFullName.split(/\s+/);
  const firstName = nameParts[0] || 'Executive';
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';
  const cleanDomain = (companyDomain || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').trim();
  const cleanOrgName = (organizationName || '').trim();

  // If live Apollo key is supplied and we have a domain or organization name, query Apollo People Match
  if (cleanKey && !cleanKey.includes('your_') && cleanKey.length > 10 && (cleanDomain || cleanOrgName)) {
    try {
      const payload: Record<string, string> = {
        first_name: firstName,
        last_name: lastName,
      };
      if (cleanDomain) payload.domain = cleanDomain;
      if (cleanOrgName) payload.organization_name = cleanOrgName;
      if (role) payload.title = role;

      const response = await fetch('https://api.apollo.io/api/v1/people/match', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          'X-Api-Key': cleanKey,
        },
        body: JSON.stringify(payload),
      });

      if (response.ok) {
        const json = (await response.json()) as {
          person?: {
            email?: string;
            email_status?: string;
            linkedin_url?: string;
            photo_url?: string;
            id?: string;
            organization?: { primary_domain?: string };
          };
        };

        let avatarUrl: string | undefined;
        if (json.person?.photo_url) {
          const p = json.person.photo_url.trim();
          // Filter out LinkedIn / social default silhouette placeholder SVGs
          const isPlaceholder =
            p.includes('licdn.com/aero-v1/sc/h/') ||
            p.includes('ghost_person') ||
            p.includes('default-avatar') ||
            p.includes('static.licdn.com');
          if (!isPlaceholder && p.startsWith('http')) {
            avatarUrl = p;
          }
        }

        const resolvedDomain = json.person?.organization?.primary_domain || cleanDomain || undefined;

        if (json.person?.email && isVerifiedEmailStatus(json.person.email_status)) {
          return {
            email: json.person.email,
            linkedinUrl: json.person.linkedin_url,
            avatarUrl,
            companyDomain: resolvedDomain,
            apolloPersonId: json.person.id,
            matched: true,
            status: 'verified',
          };
        }

        if (json.person?.linkedin_url || avatarUrl || resolvedDomain) {
          return {
            linkedinUrl: json.person?.linkedin_url,
            avatarUrl,
            companyDomain: resolvedDomain,
            apolloPersonId: json.person?.id,
            matched: false,
            status: 'fallback',
          };
        }
      }
    } catch (err) {
      console.warn(`Apollo match failed for ${name} @ ${cleanDomain || cleanOrgName}, falling back gracefully:`, err);
    }
  }

  // Do not invent an email or LinkedIn URL. A guessed address is not a reachable contact.
  return {
    matched: false,
    status: 'fallback',
  };
}

/* ------------------------------------------------------------------ */
/* Contact discovery waterfall: article -> company -> lookalike -> related */
/* ------------------------------------------------------------------ */

const APOLLO_BASE = 'https://api.apollo.io/api/v1';

/** Default buyer titles when the profile has none. */
export const DEFAULT_BUYER_TITLES = [
  'CEO',
  'Founder',
  'Co-Founder',
  'President',
  'Owner',
  'Managing Director',
  'COO',
  'CFO',
  'CTO',
];

/** Credit-costing reveals (people/match by id) per signal. Search itself is free. */
export const APOLLO_MAX_REVEALS_PER_SIGNAL = 1;
/** Maximum reveal attempts to find a contact with a verified email when top hit lacks one. */
const APOLLO_MAX_REVEAL_ATTEMPTS = 3;

export type ContactSource = 'article' | 'company' | 'lookalike' | 'related';

export interface ApolloPersonHit {
  id: string;
  firstName: string;
  title: string;
  organizationName: string;
  hasEmail: boolean;
}

export interface ApolloPeopleSearchParams {
  organizationDomains?: string[];
  organizationIds?: string[];
  organizationName?: string;
  /** Undocumented (beta) but verified: people at companies similar to these Apollo org ids. */
  lookalikeOrganizationIds?: string[];
  /** Undocumented (beta) but verified: people similar to these Apollo person ids. */
  lookalikePersonIds?: string[];
  organizationLocations?: string[];
  organizationKeywordTags?: string[];
  personTitles?: string[];
  perPage?: number;
}

export interface ApolloOrganization {
  id: string;
  name: string;
  domain: string;
  industry?: string;
}

export interface ResolvedContact {
  name: string;
  title: string;
  company: string;
  companyDomain?: string;
  email?: string;
  linkedinUrl?: string;
  avatarUrl?: string;
  source: ContactSource;
  apolloPersonId?: string;
  emailVerified: boolean;
}

export interface ContactResolutionInput {
  /** Decision maker printed in the article, if any. */
  articlePerson?: { name: string; role: string } | null;
  /** Subject company of the article, if any. */
  companyName?: string;
  companyDomain?: string;
  /** Buyer titles to target (profile buyerRoles). */
  buyerTitles?: string[];
  /** Industries for the related-company search (article tags + buyer industries). */
  industries?: string[];
  /** Apollo organization_locations for lookalike/related tiers, e.g. "British Columbia, Canada". */
  locations?: string[];
}

export interface ContactResolution {
  contacts: ResolvedContact[];
  source: ContactSource | 'none';
  /** Step-by-step trace for telemetry. */
  trail: string[];
}

function liveApolloKey(apiKey?: string): string | null {
  const key = (apiKey || '').trim();
  return key && !key.includes('your_') && key.length > 10 ? key : null;
}

function apolloHeaders(key: string): Record<string, string> {
  return { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', 'X-Api-Key': key };
}

function cleanPhoto(url?: string): string | undefined {
  const p = (url || '').trim();
  if (!p.startsWith('http')) return undefined;
  if (/licdn\.com\/aero-v1\/sc\/h\/|ghost_person|default-avatar|static\.licdn\.com/.test(p)) return undefined;
  return p;
}

/**
 * Apollo People API Search (`mixed_people/api_search`). Free (no credits) and
 * returns obfuscated last names; use `revealApolloPerson` to get the full
 * record. Array filters use plain keys: the `[]` suffix is silently ignored.
 */
export async function searchApolloPeople(params: ApolloPeopleSearchParams, apiKey?: string): Promise<ApolloPersonHit[]> {
  const key = liveApolloKey(apiKey);
  if (!key) return [];
  const body: Record<string, unknown> = { page: 1, per_page: params.perPage ?? 10 };
  if (params.organizationDomains?.length) body.q_organization_domains_list = params.organizationDomains;
  if (params.organizationIds?.length) body.organization_ids = params.organizationIds;
  if (params.organizationName) body.q_organization_name = params.organizationName;
  if (params.lookalikeOrganizationIds?.length) body.lookalike_organization_ids = params.lookalikeOrganizationIds.slice(0, 5);
  if (params.lookalikePersonIds?.length) body.lookalike_person_ids = params.lookalikePersonIds.slice(0, 5);
  if (params.organizationLocations?.length) body.organization_locations = params.organizationLocations;
  if (params.organizationKeywordTags?.length) body.q_organization_keyword_tags = params.organizationKeywordTags;
  if (params.personTitles?.length) body.person_titles = params.personTitles;
  try {
    const response = await fetch(`${APOLLO_BASE}/mixed_people/api_search`, {
      method: 'POST',
      headers: apolloHeaders(key),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      console.warn(`[Apollo] people search status ${response.status}`);
      return [];
    }
    const json = (await response.json()) as {
      people?: Array<{ id?: string; first_name?: string; title?: string; has_email?: boolean; organization?: { name?: string } }>;
    };
    return (json.people || [])
      .filter((p) => p.id && p.first_name)
      .map((p) => ({
        id: p.id!,
        firstName: p.first_name!,
        title: p.title || '',
        organizationName: p.organization?.name || '',
        hasEmail: Boolean(p.has_email),
      }));
  } catch (err) {
    console.warn('[Apollo] people search failed:', err);
    return [];
  }
}

/** Search Apollo organizations by name to resolve canonical organization_id and primary_domain. */
export async function searchApolloOrganization(
  companyName: string,
  locations?: string[],
  apiKey?: string
): Promise<ApolloOrganization | null> {
  const key = liveApolloKey(apiKey);
  const cleanName = (companyName || '').trim();
  if (!key || !cleanName) return null;
  try {
    const body: Record<string, unknown> = {
      q_organization_name: cleanName,
      page: 1,
      per_page: 5,
    };
    if (locations?.length) body.organization_locations = locations;
    const response = await fetch(`${APOLLO_BASE}/mixed_companies/search`, {
      method: 'POST',
      headers: apolloHeaders(key),
      body: JSON.stringify(body),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      organizations?: Array<{ id?: string; name?: string; primary_domain?: string; industry?: string }>;
      accounts?: Array<{ id?: string; name?: string; primary_domain?: string; domain?: string; industry?: string }>;
    };
    const candidates = [
      ...(json.organizations || []),
      ...(json.accounts || []).map((a) => ({
        id: a.id,
        name: a.name,
        primary_domain: a.primary_domain || a.domain,
        industry: a.industry,
      })),
    ].filter((o) => o.id || o.primary_domain);
    if (candidates.length === 0) return null;

    const targetNorm = stripLegalSuffix(cleanName).toLowerCase();
    const scored = candidates
      .map((org) => {
        const orgNorm = stripLegalSuffix(org.name || '').toLowerCase();
        let score = 0;
        if (orgNorm === targetNorm) score += 10;
        else if (orgNorm.startsWith(targetNorm) || targetNorm.startsWith(orgNorm)) score += 6;
        else if (orgNorm.includes(targetNorm) || targetNorm.includes(orgNorm)) score += 3;
        if (org.primary_domain) score += 2;
        return { org, score };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0]?.org;
    if (!best || scored[0].score < 3) return null;
    return {
      id: best.id || '',
      name: best.name || cleanName,
      domain: best.primary_domain || '',
      industry: best.industry,
    };
  } catch (err) {
    console.warn(`[Apollo] organization search failed for ${cleanName}:`, err);
    return null;
  }
}

/** Organization Enrichment by domain (costs an Apollo credit). Supplies lookalike seed ids. */
export async function enrichApolloOrganization(domain: string, apiKey?: string): Promise<ApolloOrganization | null> {
  const key = liveApolloKey(apiKey);
  const clean = (domain || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').trim();
  if (!key || !clean) return null;
  try {
    const response = await fetch(`${APOLLO_BASE}/organizations/enrich?domain=${encodeURIComponent(clean)}`, {
      headers: apolloHeaders(key),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      organization?: { id?: string; name?: string; primary_domain?: string; industry?: string };
    };
    const org = json.organization;
    if (!org?.id) return null;
    return { id: org.id, name: org.name || clean, domain: org.primary_domain || clean, industry: org.industry };
  } catch (err) {
    console.warn(`[Apollo] organization enrich failed for ${clean}:`, err);
    return null;
  }
}

/** People Enrichment by Apollo person id (costs a credit). Returns the full name and a verified email only. */
export async function revealApolloPerson(personId: string, apiKey?: string): Promise<Omit<ResolvedContact, 'source'> | null> {
  const key = liveApolloKey(apiKey);
  if (!key || !personId) return null;
  try {
    const response = await fetch(`${APOLLO_BASE}/people/match`, {
      method: 'POST',
      headers: apolloHeaders(key),
      body: JSON.stringify({ id: personId }),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      person?: {
        id?: string;
        name?: string;
        first_name?: string;
        last_name?: string;
        title?: string;
        email?: string;
        email_status?: string;
        linkedin_url?: string;
        photo_url?: string;
        organization?: { name?: string; primary_domain?: string };
      };
    };
    const p = json.person;
    const name = (p?.name || [p?.first_name, p?.last_name].filter(Boolean).join(' ')).trim();
    if (!p || !name) return null;
    const verified = Boolean(p.email && isVerifiedEmailStatus(p.email_status));
    return {
      name,
      title: p.title || '',
      company: p.organization?.name || '',
      companyDomain: p.organization?.primary_domain || undefined,
      email: verified ? p.email : undefined,
      linkedinUrl: p.linkedin_url || undefined,
      avatarUrl: cleanPhoto(p.photo_url),
      apolloPersonId: p.id || personId,
      emailVerified: verified,
    };
  } catch (err) {
    console.warn(`[Apollo] reveal failed for ${personId}:`, err);
    return null;
  }
}

const WEAK_TITLE = /\b(office of|chief of staff|assistant|recruit|talent|intern|designer|coordinator|specialist|consultant|analyst|associate)\b/i;
const SENIOR_TITLE = /\b(ceo|chief executive|founder|co-founder|owner|president|managing director|managing partner|general manager|coo|cfo|cto|cmo|cro|chief [a-z]+ officer)\b/i;

/** Rank search hits: requested titles and senior roles first, weak "office of" roles last, emails preferred. */
export function rankApolloHits(hits: ApolloPersonHit[], buyerTitles: string[]): ApolloPersonHit[] {
  const wanted = buyerTitles.map((t) => t.toLowerCase()).filter(Boolean);
  const score = (hit: ApolloPersonHit) => {
    const title = hit.title.toLowerCase();
    let s = 0;
    if (wanted.some((w) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(title))) s += 4;
    if (SENIOR_TITLE.test(hit.title)) s += 3;
    if (WEAK_TITLE.test(hit.title)) s -= 6;
    if (hit.hasEmail) s += 5;
    return s;
  };
  return hits
    .map((hit, order) => ({ hit, order, s: score(hit) }))
    .sort((a, b) => b.s - a.s || a.order - b.order)
    .map((row) => row.hit);
}

async function revealTop(
  hits: ApolloPersonHit[],
  buyerTitles: string[],
  source: ContactSource,
  apiKey: string,
  fallbackCompany: string,
  fallbackDomain?: string
): Promise<ResolvedContact[]> {
  const ranked = rankApolloHits(hits, buyerTitles).filter((hit) => !WEAK_TITLE.test(hit.title) || hits.length === 1);
  const out: ResolvedContact[] = [];
  let bestWithoutEmail: ResolvedContact | null = null;
  let attempts = 0;

  for (const hit of ranked) {
    if (out.length >= APOLLO_MAX_REVEALS_PER_SIGNAL || attempts >= APOLLO_MAX_REVEAL_ATTEMPTS) break;
    // After trying one hit without email, only spend additional reveals on hits that report hasEmail
    if (attempts > 0 && !hit.hasEmail && bestWithoutEmail) continue;
    attempts += 1;
    const person = await revealApolloPerson(hit.id, apiKey);
    if (!person) continue;
    const resolved: ResolvedContact = {
      ...person,
      title: person.title || hit.title,
      company: person.company || hit.organizationName || fallbackCompany,
      companyDomain: person.companyDomain || fallbackDomain || undefined,
      source,
    };
    if (resolved.emailVerified && resolved.email) {
      out.push(resolved);
    } else if (!bestWithoutEmail) {
      bestWithoutEmail = resolved;
    }
  }
  if (out.length === 0 && bestWithoutEmail) {
    out.push(bestWithoutEmail);
  }
  return out;
}

/**
 * Always try to hand the user a contact:
 *  1. article  - person named in the article (People Match by name + company).
 *  2. company  - no named person: Apollo search at the article company for buyer titles.
 *  3. lookalike - company has nobody in Apollo: people at Apollo lookalikes of that company,
 *                 inside the service area (beta `lookalike_organization_ids`).
 *  4. related  - no company at all (or no seed): companies matching the buyer industries
 *                 inside the service area.
 */
export async function resolveSignalContacts(input: ContactResolutionInput, apiKey?: string): Promise<ContactResolution> {
  const trail: string[] = [];
  const key = liveApolloKey(apiKey);
  const titles = input.buyerTitles?.length ? input.buyerTitles : DEFAULT_BUYER_TITLES;
  const company = (input.companyName || '').trim();
  const domain = (input.companyDomain || '').trim();

  // 1. Person named in the article: match via domain and/or organization name so we find their verified email.
  if (input.articlePerson?.name) {
    const strippedCompany = stripLegalSuffix(company);
    let match: ApolloContactResult = { matched: false, status: 'fallback' };
    if (domain || company) {
      match = await findApolloContact(input.articlePerson.name, input.articlePerson.role, domain, apiKey, company);
      if (!match.matched && strippedCompany && strippedCompany !== company) {
        const retry = await findApolloContact(
          input.articlePerson.name,
          input.articlePerson.role,
          domain,
          apiKey,
          strippedCompany
        );
        if (retry.matched || (!match.linkedinUrl && retry.linkedinUrl)) {
          match = retry;
        }
      }
      if (!match.matched && !domain && key && (strippedCompany || company)) {
        const org = await searchApolloOrganization(strippedCompany || company, input.locations, key);
        if (org?.domain) {
          trail.push(`article_org:${org.domain}`);
          const orgMatch = await findApolloContact(
            input.articlePerson.name,
            input.articlePerson.role,
            org.domain,
            apiKey,
            org.name
          );
          if (orgMatch.matched || (!match.linkedinUrl && orgMatch.linkedinUrl)) {
            match = orgMatch;
          } else if (!match.companyDomain) {
            match = { ...match, companyDomain: org.domain };
          }
        }
      }
    }
    trail.push(`article:${match.status}`);
    return {
      source: 'article',
      trail,
      contacts: [
        {
          name: input.articlePerson.name,
          title: input.articlePerson.role,
          company,
          companyDomain: match.companyDomain || domain || undefined,
          email: match.email,
          linkedinUrl: match.linkedinUrl,
          avatarUrl: match.avatarUrl,
          apolloPersonId: match.apolloPersonId,
          source: 'article',
          emailVerified: match.status === 'verified',
        },
      ],
    };
  }

  if (!key) {
    trail.push('no_apollo_key');
    return { contacts: [], source: 'none', trail };
  }

  const STOP_CITIES = new Set([
    'vancouver', 'toronto', 'calgary', 'edmonton', 'montreal', 'ottawa', 'victoria', 'canada',
    'british columbia', 'ontario', 'alberta', 'morning', 'industry', 'business', 'the', 'new', 'city', 'enterprise'
  ]);
  const isRealCompany = company && !STOP_CITIES.has(company.toLowerCase()) && company.length >= 2;

  // Progressive title search for a specific company: custom buyer titles -> default exec titles -> any title.
  const customTitlesDiffer =
    Boolean(input.buyerTitles?.length) &&
    input.buyerTitles!.map((t) => t.toLowerCase()).join('|') !== DEFAULT_BUYER_TITLES.map((t) => t.toLowerCase()).join('|');

  const searchCompanyHits = async (
    baseParams: Omit<ApolloPeopleSearchParams, 'personTitles'>,
    label: string
  ): Promise<ApolloPersonHit[]> => {
    const primaryHits = await searchApolloPeople({ ...baseParams, personTitles: titles }, key);
    trail.push(`${label}:${primaryHits.length}`);
    if (primaryHits.length > 0) return primaryHits;

    if (customTitlesDiffer) {
      const execHits = await searchApolloPeople({ ...baseParams, personTitles: DEFAULT_BUYER_TITLES }, key);
      trail.push(`${label}_exec:${execHits.length}`);
      if (execHits.length > 0) return execHits;
    }

    const anyHits = await searchApolloPeople(baseParams, key);
    trail.push(`${label}_any:${anyHits.length}`);
    return anyHits;
  };

  // 2. Article company, no named person.
  if (isRealCompany || domain) {
    if (domain) {
      const domainHits = await searchCompanyHits({ organizationDomains: [domain] }, 'company_domain');
      if (domainHits.length > 0) {
        const contacts = await revealTop(domainHits, titles, 'company', key, company, domain);
        if (contacts.length > 0) return { contacts, source: 'company', trail };
      }
    }

    if (isRealCompany) {
      const strippedCompany = stripLegalSuffix(company);
      const localHits = await searchCompanyHits(
        { organizationName: company, organizationLocations: input.locations },
        'company_local'
      );
      if (localHits.length > 0) {
        const contacts = await revealTop(localHits, titles, 'company', key, company);
        if (contacts.length > 0) return { contacts, source: 'company', trail };
      }

      if (input.locations?.length) {
        const nationalHits = await searchCompanyHits({ organizationName: company }, 'company_any_loc');
        if (nationalHits.length > 0) {
          const contacts = await revealTop(nationalHits, titles, 'company', key, company);
          if (contacts.length > 0) return { contacts, source: 'company', trail };
        }
      }

      if (strippedCompany && strippedCompany !== company) {
        const strippedHits = await searchCompanyHits({ organizationName: strippedCompany }, 'company_stripped');
        if (strippedHits.length > 0) {
          const contacts = await revealTop(strippedHits, titles, 'company', key, company);
          if (contacts.length > 0) return { contacts, source: 'company', trail };
        }
      }

      // Resolve organization domain/id via Apollo Organizations Search as a final company-scoped lookup
      const org =
        (await searchApolloOrganization(strippedCompany || company, input.locations, key)) ||
        (input.locations?.length ? await searchApolloOrganization(strippedCompany || company, undefined, key) : null);
      if (org && (org.domain || org.id)) {
        trail.push(`company_org:${org.domain || org.id}`);
        const orgHits = await searchCompanyHits(
          org.domain ? { organizationDomains: [org.domain] } : { organizationIds: [org.id] },
          'company_org_people'
        );
        if (orgHits.length > 0) {
          const contacts = await revealTop(orgHits, titles, 'company', key, company, org.domain);
          if (contacts.length > 0) return { contacts, source: 'company', trail };
        }
      }
    }

    // Do not attach unrelated lookalike/related company contacts onto a named-company signal.
    return { contacts: [], source: 'none', trail };
  }

  // 4. Related companies matching the buyer profile in the service area.
  const tags = (input.industries || []).map((t) => t.trim()).filter(Boolean).slice(0, 5);
  if (tags.length > 0 || input.locations?.length) {
    const related = await searchApolloPeople(
      {
        ...(tags.length > 0 ? { organizationKeywordTags: tags } : {}),
        organizationLocations: input.locations,
        personTitles: titles,
      },
      key
    );
    trail.push(`related:${related.length}`);
    const contacts = await revealTop(related, titles, 'related', key, '');
    if (contacts.length > 0) return { contacts, source: 'related', trail };
  }

  return { contacts: [], source: 'none', trail };
}

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com',
  'live.com', 'aol.com', 'protonmail.com', 'proton.me', 'me.com', 'msn.com',
]);

/** Extract corporate domain from an email address, ignoring free webmail providers. */
export function extractBusinessDomain(email?: string | null): string | undefined {
  if (!email || !email.includes('@')) return undefined;
  const domain = email.split('@')[1]?.trim().toLowerCase();
  if (!domain || FREE_EMAIL_DOMAINS.has(domain)) return undefined;
  return domain;
}

export interface ApolloSeedResult {
  apolloPersonId?: string;
  apolloOrganizationId?: string;
  domain?: string;
  industry?: string;
}

/**
 * Resolve an Apollo person ID and organization ID seed for lookalike discovery.
 */
export async function findApolloPersonSeed(
  input: {
    email?: string | null;
    name?: string | null;
    companyName?: string | null;
    domain?: string | null;
  },
  apiKey?: string
): Promise<ApolloSeedResult | null> {
  const key = liveApolloKey(apiKey);
  if (!key) return null;

  const body: Record<string, unknown> = {};
  if (input.email) {
    body.email = input.email.trim();
  } else {
    const cleanFullName = (input.name || '').replace(/^(dr|mr|mrs|ms|prof|hon)\.?\s+/i, '').trim();
    const parts = cleanFullName.split(/\s+/).filter(Boolean);
    if (parts.length > 0) body.first_name = parts[0];
    if (parts.length > 1) body.last_name = parts.slice(1).join(' ');
    if (input.companyName) body.organization_name = input.companyName.trim();
    if (input.domain) body.domain = input.domain.trim();
  }

  if (Object.keys(body).length === 0) return null;

  try {
    const response = await fetch(`${APOLLO_BASE}/people/match`, {
      method: 'POST',
      headers: apolloHeaders(key),
      body: JSON.stringify(body),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      person?: {
        id?: string;
        organization_id?: string;
        organization?: { id?: string; primary_domain?: string; industry?: string };
      };
    };
    const p = json.person;
    if (!p?.id && !p?.organization_id && !p?.organization?.id) return null;
    return {
      apolloPersonId: p.id,
      apolloOrganizationId: p.organization_id || p.organization?.id,
      domain: p.organization?.primary_domain,
      industry: p.organization?.industry,
    };
  } catch (err) {
    console.warn('[Apollo] person seed lookup failed:', err);
    return null;
  }
}
