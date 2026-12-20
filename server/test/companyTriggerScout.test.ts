import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/services/serpNews', () => ({
  searchTargetedSerpNews: vi.fn(),
}));

vi.mock('../src/services/firecrawl', () => ({
  crawlArticle: vi.fn(),
}));

vi.mock('../src/services/apollo', () => ({
  resolveSignalContacts: vi.fn(),
  searchApolloOrganization: vi.fn(),
  enrichApolloOrganization: vi.fn(),
}));

import {
  normalizeWebsiteDomain,
  scoutCompanyTriggers,
} from '../src/services/companyTriggerScout';
import { searchTargetedSerpNews } from '../src/services/serpNews';
import { crawlArticle } from '../src/services/firecrawl';
import {
  resolveSignalContacts,
  searchApolloOrganization,
  enrichApolloOrganization,
} from '../src/services/apollo';

describe('companyTriggerScout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('normalizes website URLs and bare domains cleanly', () => {
    expect(normalizeWebsiteDomain('https://www.AcmeLogistics.com/about')).toBe('acmelogistics.com');
    expect(normalizeWebsiteDomain('pinnaclehealth.org')).toBe('pinnaclehealth.org');
    expect(normalizeWebsiteDomain('   ')).toBeNull();
  });

  it('hunts across all 4 channels (company news, website, key contacts, industry news)', async () => {
    vi.mocked(enrichApolloOrganization).mockResolvedValue({
      id: 'org_123',
      name: 'Apex Commercial Partners',
      domain: 'apexcommercial.com',
      industry: 'Commercial Real Estate',
    });

    vi.mocked(resolveSignalContacts).mockResolvedValue({
      contacts: [
        {
          name: 'Jordan Patel',
          title: 'VP of Operations',
          email: 'jordan@apexcommercial.com',
          linkedinUrl: 'https://linkedin.com/in/jordanpatel',
          company: 'Apex Commercial Partners',
          companyDomain: 'apexcommercial.com',
          source: 'company',
        },
      ],
      trail: [],
    });

    vi.mocked(searchTargetedSerpNews).mockImplementation(async (query) => {
      if (query.includes('"Jordan Patel"')) {
        return [
          {
            title: 'Jordan Patel Named to Dallas Logistics Advisory Board',
            publisher: 'Dallas Business Journal',
            url: 'https://bizjournals.com/dallas/jordan-patel-board',
            snippet: 'Apex Commercial Partners VP Jordan Patel joins regional logistics board.',
            publishedAt: '2026-12-10T12:00:00.000Z',
          },
        ];
      }
      if (query.includes('Commercial Real Estate')) {
        return [
          {
            title: 'Dallas Industrial Leasing Surges 18% in Q4',
            publisher: 'Commercial Property Executive',
            url: 'https://cpexecutive.com/dallas-industrial-q4',
            snippet: 'Industrial developers across Dallas report record absorption rates.',
            publishedAt: '2026-12-12T12:00:00.000Z',
          },
        ];
      }
      return [
        {
          title: 'Apex Commercial Partners Breaks Ground on $65M Dallas Facility',
          publisher: 'GlobeSt',
          url: 'https://globest.com/apex-dallas-groundbreaking',
          snippet: 'Apex Commercial Partners starts construction on a 420,000 sq ft hub in South Dallas.',
          publishedAt: '2026-12-15T12:00:00.000Z',
        },
      ];
    });

    vi.mocked(crawlArticle).mockImplementation(async (url) => {
      if (url.includes('apexcommercial.com/news')) {
        return {
          success: true,
          sourceUrl: url,
          title: 'Apex Newsroom',
          markdown:
            'Apex Commercial Partners recently announced a new regional sustainability initiative and expanded its Texas project management division to handle three new industrial parks.',
        };
      }
      if (url.includes('globest.com')) {
        return {
          success: true,
          sourceUrl: url,
          title: 'Apex Groundbreaking',
          markdown:
            'Apex Commercial Partners has broken ground on its $65M Dallas distribution hub, targeting Q3 completion.',
        };
      }
      return { success: false, sourceUrl: url, markdown: '' };
    });

    const result = await scoutCompanyTriggers({
      companyName: 'Apex Commercial Partners',
      website: 'https://apexcommercial.com',
      location: 'Dallas, TX',
      sellerContext: {
        userName: 'Kevin',
        userOrganization: 'TwinFlow Solutions',
        servicesOffered: ['Commercial HVAC Maintenance'],
        buyerRoles: ['VP of Operations'],
      },
      apiKeys: {
        serpApiKey: 'test-serp-key-12345',
        firecrawlApiKey: 'test-fc-key-12345',
        apolloApiKey: 'test-apollo-key-12345',
      },
    });

    expect(result.companyName).toBe('Apex Commercial Partners');
    expect(result.companyDomain).toBe('apexcommercial.com');
    expect(result.bestReason.channel).toBe('company_news');
    expect(result.reasons.map((r) => r.channel)).toEqual(
      expect.arrayContaining(['company_news', 'contact_news', 'website_update', 'industry_news'])
    );
    expect(result.channelsChecked).toHaveLength(4);
    expect(result.channelsChecked.every((ch) => ch.foundCount >= 1)).toBe(true);
    expect(result.contacts[0]?.email).toBe('jordan@apexcommercial.com');
    expect(result.draft.subject).toContain('Apex Commercial Partners');
    expect(result.draft.body).toContain('Hi Jordan,');
  });

  it('gracefully falls back when no external press or website hits are found', async () => {
    vi.mocked(searchApolloOrganization).mockResolvedValue(null);
    vi.mocked(resolveSignalContacts).mockResolvedValue({ contacts: [], trail: [] });
    vi.mocked(searchTargetedSerpNews).mockResolvedValue([]);
    vi.mocked(crawlArticle).mockResolvedValue({ success: false, sourceUrl: '', markdown: '' });

    const result = await scoutCompanyTriggers({
      companyName: 'Quiet Local Plumbing Co',
      notes: 'Met owner at chamber mixer',
      apiKeys: {},
    });

    expect(result.companyName).toBe('Quiet Local Plumbing Co');
    expect(result.reasons.length).toBeGreaterThanOrEqual(1);
    expect(result.draft.body).toContain('Quiet Local Plumbing Co');
  });
});
