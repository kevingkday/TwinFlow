import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveSignalContacts } from '../src/services/apollo';
import { createTestDatabase } from './d1';
import app from '../src/index';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('Contact & email discovery waterfall', () => {
  it('matches an article-named contact via organization_name when domain is missing', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });

      if (url.includes('/people/match')) {
        return new Response(
          JSON.stringify({
            person: {
              id: 'p_kevin',
              name: 'Kevin Collins',
              title: 'CEO & Founder',
              email: 'kevin@chartm.io',
              email_status: 'verified',
              linkedin_url: 'https://linkedin.com/in/kevincollins',
              organization: { primary_domain: 'chartm.io' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const result = await resolveSignalContacts(
      {
        articlePerson: { name: 'Kevin Collins', role: 'CEO & Founder' },
        companyName: 'ChartM Inc.',
        companyDomain: '',
      },
      'apollo_live_test_key_12345'
    );

    expect(result.source).toBe('article');
    expect(result.contacts).toHaveLength(1);
    expect(result.contacts[0].email).toBe('kevin@chartm.io');
    expect(result.contacts[0].emailVerified).toBe(true);
    expect(result.contacts[0].companyDomain).toBe('chartm.io');
    expect(calls[0].body.organization_name).toBe('ChartM Inc.');
  });

  it('falls back from narrow buyer titles to default exec titles and resolves org domain via mixed_companies/search', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });

      if (url.includes('/mixed_people/api_search')) {
        // Direct q_organization_name returns empty; domain lookup succeeds on DEFAULT_BUYER_TITLES
        if (body?.q_organization_domains_list?.includes('milkmoovement.com')) {
          if (body?.person_titles?.includes('CEO')) {
            return new Response(
              JSON.stringify({
                people: [
                  {
                    id: 'p_no_email',
                    first_name: 'Pat',
                    title: 'CEO',
                    has_email: false,
                    organization: { name: 'Milk Moovement' },
                  },
                  {
                    id: 'p_with_email',
                    first_name: 'Robert',
                    title: 'Co-Founder & CEO',
                    has_email: true,
                    organization: { name: 'Milk Moovement' },
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ people: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ people: [] }), { status: 200 });
      }

      if (url.includes('/mixed_companies/search')) {
        return new Response(
          JSON.stringify({
            organizations: [
              {
                id: 'org_milk',
                name: 'Milk Moovement',
                primary_domain: 'milkmoovement.com',
                industry: 'software',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/people/match') && body?.id === 'p_with_email') {
        return new Response(
          JSON.stringify({
            person: {
              id: 'p_with_email',
              name: 'Robert Forsythe',
              title: 'Co-Founder & CEO',
              email: 'robert@milkmoovement.com',
              email_status: 'verified',
              linkedin_url: 'https://linkedin.com/in/robertforsythe',
              organization: { name: 'Milk Moovement', primary_domain: 'milkmoovement.com' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const result = await resolveSignalContacts(
      {
        articlePerson: null,
        companyName: 'Milk Moovement Inc.',
        buyerTitles: ['Chief Risk Officer'],
      },
      'apollo_live_test_key_12345'
    );

    expect(result.source).toBe('company');
    expect(result.contacts).toHaveLength(1);
    expect(result.contacts[0].name).toBe('Robert Forsythe');
    expect(result.contacts[0].email).toBe('robert@milkmoovement.com');
    expect(result.contacts[0].companyDomain).toBe('milkmoovement.com');
    expect(calls.some((c) => c.url.includes('/mixed_companies/search'))).toBe(true);
  });

  it('POST /api/signals/enrich-missing discovers contacts & emails for existing queued leads', async () => {
    const { sqlite, DB } = createTestDatabase();
    const env = {
      DB: DB as any,
      APOLLO_API_KEY: 'apollo_live_test_key_12345',
      JWT_SECRET: 'test-secret-key-for-contact-discovery',
    };

    try {
      // Register a user
      const regRes = await app.request(
        '/api/auth/register',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Test Operator',
            email: 'enrich-test@example.com',
            password: 'Password123!',
          }),
        },
        env as any
      );
      const regJson = (await regRes.json()) as any;
      const token = regJson.token;
      const userId = regJson.user.id;
      expect(token).toBeTruthy();

      // Insert a queued signal with NO contacts (simulating the canada.ca article leads)
      const now = new Date().toISOString();
      await DB
        .prepare(
          `INSERT INTO signals (id, user_id, title, source_url, published_at, company_name, signal_type, industry_tags, summary_bullets, fit_score, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          'sig_milk_1',
          userId,
          'Milk Moovement Inc. — Article',
          'https://canada.ca/news#milk-moovement',
          now,
          'Milk Moovement Inc.',
          'Funding & Expansion',
          '["Agriculture"]',
          '["Received federal funding for expansion"]',
          100,
          'queued',
          now,
          now
        )
        .run();

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (url.includes('/mixed_people/api_search')) {
          return new Response(
            JSON.stringify({
              people: [
                {
                  id: 'p_ceo_1',
                  first_name: 'Robert',
                  title: 'CEO',
                  has_email: true,
                  organization: { name: 'Milk Moovement Inc.' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/people/match') && body?.id === 'p_ceo_1') {
          return new Response(
            JSON.stringify({
              person: {
                id: 'p_ceo_1',
                name: 'Robert Forsythe',
                title: 'CEO',
                email: 'robert@milkmoovement.com',
                email_status: 'verified',
                linkedin_url: 'https://linkedin.com/in/robertforsythe',
                organization: { name: 'Milk Moovement Inc.', primary_domain: 'milkmoovement.com' },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }) as typeof fetch;

      const enrichRes = await app.request(
        '/api/signals/enrich-missing',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({}),
        },
        env as any
      );
      const enrichJson = (await enrichRes.json()) as any;
      expect(enrichRes.status).toBe(200);
      expect(enrichJson.success).toBe(true);
      expect(enrichJson.foundContacts).toBe(1);
      expect(enrichJson.foundEmails).toBe(1);

      // Verify the deck now returns the discovered contact & verified email
      const deckRes = await app.request(
        '/api/signals/deck',
        { headers: { Authorization: `Bearer ${token}` } },
        env as any
      );
      const deckJson = (await deckRes.json()) as any;
      expect(deckJson.success).toBe(true);
      expect(deckJson.signals[0].contacts[0].name).toBe('Robert Forsythe');
      expect(deckJson.signals[0].contacts[0].email).toBe('robert@milkmoovement.com');
    } finally {
      sqlite.close();
    }
  });
});
