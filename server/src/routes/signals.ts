import { Hono } from 'hono';
import type { Bindings } from '../db';
import { getDb, schema } from '../db';
import { eq, desc, and, sql, inArray } from 'drizzle-orm';
import { fetchSerpNews, fetchWideNetCandidates, WIDE_NET_POOL_SIZE } from '../services/serpNews';
import { crawlArticle } from '../services/firecrawl';
import {
  enrichSignalWithLLM,
  extractProspectsFromArticle,
  generateHeuristicCompetitors,
  generateHeuristicPeerRoles,
  rankCandidatesForJudge,
  triageCandidates,
  adaptPitchForContact,
  hardRejectReason,
  isPlaceholderCompanyName,
} from '../services/llmEnricher';
import { generateAlgorithmicQueryPlan, generateCandidateQueries, inferGoogleCountry, type LocationLock } from '../services/aiQueryPlanner';
import { generateCustomerModel, type CustomerModel } from '../services/customerModel';
import {
  MAX_ARTICLES_JUDGED_PER_SCOUT,
  MAX_QUERIES_PER_SCOUT,
  buildQueryVariant,
  recordQueryRun,
  recordQuerySignalOutcome,
  retireAndReplaceQueries,
  seedCampaignQueries,
  selectQueriesForScout,
} from '../services/queryOptimizer';
import { findApolloContact, resolveSignalContacts } from '../services/apollo';
import { upsertContact, createNote, createOpportunity, listAgencySubaccounts } from '../services/ghl';
import { resolveUserGhlCredentials } from '../services/ghlOAuth';
import { getSessionUser } from './auth';
import { publicDemoSignals } from '../data/demoSignals';
import { isLowYieldArticle, isNonBuyerRole, isSportsArticle, usableCompanyDomain } from '../services/signalQuality';
import { judgeArticleRelevance } from '../services/relevanceJudge';
import { APPROVAL_CREDIT_COST, BRANCH_SCOUT_CREDIT_COST, DEV_REPLENISH_CREDITS, SCOUT_RUN_CREDIT_COST } from '../services/credits';
import { scoutCompanyTriggers } from '../services/companyTriggerScout';

export const signalsRouter = new Hono<{ Bindings: Bindings }>();

export interface AuditLogEntry {
  index: number;
  title: string;
  publisher: string;
  url: string;
  publishedAt?: string;
  sourceTier?: 'news' | 'pr_wire';
  status: 'ingested' | 'filtered';
  reason: string;
  companyName?: string;
  contact?: {
    name: string;
    title: string;
    email?: string | null;
    company?: string;
    source: string;
    trail: string[];
  } | null;
}

const LAST_PIPELINE_TRACE: Record<
  string,
  {
    timestamp: string;
    query: string;
    queries?: string[];
    location: string;
    telemetry: any;
    auditLog: AuditLogEntry[];
  }
> = {};

function authenticationRequired(c: { json: (body: unknown, status?: number) => Response }) {
  return c.json({ success: false, error: 'Authentication required' }, 401);
}

function ownsSignal(signal: { userId: string | null } | null | undefined, userId: string): boolean {
  return Boolean(signal?.userId) && signal!.userId === userId;
}

/** Placeholder company names from the heuristic enricher, not a real operating company. */
const GENERIC_COMPANY = /^(enterprise tech|unknown|n\/a|company|the company|)$/i;

/** Enricher industry tags that describe the event, not the industry (useless as Apollo keyword tags). */
const SIGNAL_TYPE_TAG =
  /\b(milestone|funding|growth|expansion|appointment|leadership|acquisition|merger|contract|investment|opening|launch|b2b|high growth)\b/i;

const GL_COUNTRY: Record<string, string> = { ca: 'Canada', us: 'United States', gb: 'United Kingdom', au: 'Australia' };

/** Apollo `organization_locations` for the service area (province/state preferred, it contains the city). */
function apolloLocations(lock: LocationLock, gl: string): string[] | undefined {
  if (!lock.enforced) return undefined;
  const country = GL_COUNTRY[gl] || '';
  const place = lock.region || lock.city;
  return place ? [[place, country].filter(Boolean).join(', ')] : undefined;
}

// Helper to ensure related branches exist for any signal in D1
async function ensureBranchesForSignal(
  db: ReturnType<typeof getDb>,
  signal: { id: string; companyName: string; signalType: string; [key: string]: any }
) {
  const existing = await db.query.relatedEntities.findMany({
    where: eq(schema.relatedEntities.signalId, signal.id),
  });

  if (existing.length > 0) {
    return existing;
  }

  const now = new Date().toISOString();
  const comps = generateHeuristicCompetitors(signal.companyName, signal.signalType);
  const peers = generateHeuristicPeerRoles(signal.signalType);
  const created: (typeof schema.relatedEntities.$inferSelect)[] = [];

  for (const comp of comps) {
    const item = {
      id: `rel_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      signalId: signal.id,
      entityType: 'competitor' as const,
      name: comp.name,
      domain: comp.domain || null,
      reason: comp.reason,
      status: 'unexplored' as const,
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(schema.relatedEntities).values(item);
    created.push(item);
  }

  for (const peer of peers) {
    const item = {
      id: `rel_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      signalId: signal.id,
      entityType: 'internal_peer' as const,
      name: peer.title,
      domain: `${signal.companyName.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`,
      reason: peer.reason,
      status: 'unexplored' as const,
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(schema.relatedEntities).values(item);
    created.push(item);
  }

  return created;
}

export async function seedStarterSignalsForUser(
  db: ReturnType<typeof getDb>,
  userId: string,
  campaignId?: string | null
): Promise<number> {
  const demos = publicDemoSignals().slice(0, 5);
  const now = new Date().toISOString();
  let count = 0;

  for (let idx = 0; idx < demos.length; idx++) {
    const d = demos[idx];
    const uniqueSuffix = `${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 6)}`;
    const sigId = `sig_${uniqueSuffix}`;
    const cntId = `cnt_${uniqueSuffix}`;
    const drfId = `drf_${uniqueSuffix}`;

    await db.insert(schema.signals).values({
      id: sigId,
      userId,
      campaignId: campaignId || null,
      parentSignalId: null,
      title: d.title,
      sourceUrl: d.sourceUrl,
      publishedAt: d.publishedAt || now,
      summaryBullets: JSON.stringify(d.summaryBullets),
      articleSummary: d.articleSummary || null,
      companyName: d.companyName,
      signalType: d.signalType,
      industryTags: JSON.stringify(d.industryTags || []),
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    });

    if (d.contact) {
      await db.insert(schema.contacts).values({
        id: cntId,
        signalId: sigId,
        name: d.contact.name,
        title: d.contact.title,
        email: d.contact.email || null,
        linkedinUrl: d.contact.linkedinUrl || null,
        avatarUrl: d.contact.avatarUrl || null,
        ghlContactId: null,
        createdAt: now,
        updatedAt: now,
      });

      if (d.outreachDraft) {
        await db.insert(schema.outreachDrafts).values({
          id: drfId,
          signalId: sigId,
          contactId: cntId,
          subject: d.outreachDraft.subject,
          body: d.outreachDraft.body,
          status: 'draft',
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    count++;
  }
  return count;
}

/**
 * GET /api/signals/deck
 * Returns up to 10 unreviewed signals ('queued') with extracted contact and initial draft,
 * along with the current operator user stats (credits, streak, points).
 */
export async function getQueuedLeadDeckForUser(
  db: ReturnType<typeof getDb>,
  user: typeof schema.users.$inferSelect,
  options?: { campaignId?: string | null; limit?: number }
) {
  // Only this account's queued signals. Other users' rows, including
  // unassigned campaign rows, are excluded in the D1 query.
  const targetCampaignId = options?.campaignId !== undefined ? options.campaignId : user.activeCampaignId;
  const limit = Math.max(1, Math.min(options?.limit ?? 100, 100));
  const deckConditions = [
    eq(schema.signals.status, 'queued'),
    eq(schema.signals.userId, user.id),
  ];
  if (targetCampaignId) {
    deckConditions.push(eq(schema.signals.campaignId, targetCampaignId));
  }

  const queuedSignals = await db.query.signals.findMany({
    where: and(...deckConditions),
    limit,
    orderBy: [desc(schema.signals.createdAt)],
    with: {
      contacts: {
        with: {
          outreachDrafts: true,
        },
      },
      outreachDrafts: true,
    },
  });

  const approvedCountRes = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.signals)
    .where(and(eq(schema.signals.status, 'approved'), eq(schema.signals.userId, user.id)));
  const approvedCount = Number(approvedCountRes[0]?.count || 0);

  const dismissedCountRes = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.signals)
    .where(and(eq(schema.signals.status, 'dismissed'), eq(schema.signals.userId, user.id)));
  const dismissedCount = Number(dismissedCountRes[0]?.count || 0);

  // Keep demo leads out of the real queue: filter out any legacy seeded demo rows.
  const demoUrlSet = new Set(publicDemoSignals().map((d) => d.sourceUrl));
  const realQueuedSignals = queuedSignals.filter((sig) => !demoUrlSet.has(sig.sourceUrl));

  // Format cards for the frontend deck & MCP clients
  const formattedCards = realQueuedSignals.map((sig) => {
    let bullets: string[] = [];
    try {
      bullets = JSON.parse(sig.summaryBullets);
    } catch {
      bullets = sig.summaryBullets ? [sig.summaryBullets] : [];
    }

    const primaryContact = sig.contacts?.[0] || null;
    const primaryDraft = sig.outreachDrafts?.[0] || primaryContact?.outreachDrafts?.[0] || null;

    const allContacts = (sig.contacts && sig.contacts.length > 0)
      ? sig.contacts.map((c: any) => ({
          id: c.id,
          name: c.name,
          title: c.title,
          company: sig.companyName,
          email: c.email || undefined,
          linkedinUrl: c.linkedinUrl || undefined,
          avatarUrl: c.avatarUrl || null,
          isEnriched: Boolean(c.email || c.linkedinUrl),
        }))
      : (primaryContact ? [{
          id: primaryContact.id,
          name: primaryContact.name,
          title: primaryContact.title,
          company: sig.companyName,
          email: primaryContact.email || undefined,
          linkedinUrl: primaryContact.linkedinUrl || undefined,
          avatarUrl: primaryContact.avatarUrl || null,
          isEnriched: Boolean(primaryContact.email || primaryContact.linkedinUrl),
        }] : []);

    const fallbackSummary = bullets.length > 0
      ? `${sig.companyName} reported a key ${sig.signalType.toLowerCase()} milestone: ${bullets[0]}. This operational catalyst triggers immediate strategic outreach.`
      : `${sig.signalType} catalyst reported for ${sig.companyName}.`;

    return {
      id: sig.id,
      parentSignalId: sig.parentSignalId || null,
      title: sig.title,
      sourceUrl: sig.sourceUrl,
      publishedAt: sig.publishedAt,
      summaryBullets: bullets,
      articleSummary: sig.articleSummary || fallbackSummary,
      companyName: sig.companyName,
      signalType: sig.signalType,
      industryTags: sig.industryTags ? (JSON.parse(sig.industryTags) as string[]) : [],
      fitScore: typeof sig.fitScore === 'number' ? sig.fitScore : null,
      whyMatched: sig.whyMatched || null,
      triggerSentence: sig.triggerSentence || null,
      status: sig.status,
      contacts: allContacts,
      contact: primaryContact
        ? {
            id: primaryContact.id,
            name: primaryContact.name,
            title: primaryContact.title,
            company: sig.companyName,
            email: primaryContact.email,
            linkedinUrl: primaryContact.linkedinUrl,
            avatarUrl: primaryContact.avatarUrl || null,
            isEnriched: Boolean(primaryContact.email || primaryContact.linkedinUrl),
            ghlContactId: primaryContact.ghlContactId,
          }
        : null,
      outreachDraft: primaryDraft
        ? {
            id: primaryDraft.id,
            subject: primaryDraft.subject,
            body: primaryDraft.body,
            status: primaryDraft.status,
          }
        : null,
    };
  });

  const demoSignals =
    formattedCards.length === 0 && approvedCount + dismissedCount === 0
      ? publicDemoSignals()
      : [];

  return {
    count: formattedCards.length,
    signals: formattedCards,
    demoSignals,
    approvedCount,
    dismissedCount,
  };
}

signalsRouter.get('/deck', async (c) => {
  try {
    const sessionUser = c.env?.DB ? await getSessionUser(c) : null;

    // Guests only receive the static fake deck. This path does not read D1.
    if (!sessionUser) {
      const signals = publicDemoSignals();
      return c.json({
        success: true,
        isDemo: true,
        count: signals.length,
        signals,
        approvedCount: 0,
        user: {
          id: 'demo_operator',
          name: 'Demo Visitor',
          email: 'demo@twinflow.co',
          creditBalance: 500,
          streakCount: 0,
          totalPoints: 0,
          isDemo: true,
        },
      });
    }

    if (!c.env?.DB) {
      return c.json({ success: false, error: 'Cloudflare D1 binding (DB) is missing.' }, 500);
    }

    const db = getDb(c.env.DB);
    const user = sessionUser;

    const targetCampaignId = c.req.query('campaignId') || user.activeCampaignId;
    const deck = await getQueuedLeadDeckForUser(db, user, { campaignId: targetCampaignId, limit: 100 });

    // Surface any running manual_multi contact-enrichment job so the UI can auto-resume polling
    // (critical for email-forwarded articles, Apple Shortcuts, or refreshed tabs).
    const runningJobs = await db
      .select({
        id: schema.scoutJobs.id,
        message: schema.scoutJobs.message,
        progress: schema.scoutJobs.progress,
        stateJson: schema.scoutJobs.stateJson,
      })
      .from(schema.scoutJobs)
      .where(and(eq(schema.scoutJobs.userId, user.id), eq(schema.scoutJobs.status, 'running')))
      .orderBy(desc(schema.scoutJobs.updatedAt))
      .limit(5);

    const activeEnrichmentRow = runningJobs.find((j) => {
      try {
        const parsed = JSON.parse(j.stateJson || '{}') as { mode?: string };
        return parsed.mode === 'manual_multi';
      } catch {
        return false;
      }
    });

    return c.json({
      success: true,
      count: deck.count,
      signals: deck.signals,
      demoSignals: deck.demoSignals,
      approvedCount: deck.approvedCount,
      activeEnrichmentJob: activeEnrichmentRow
        ? {
            id: activeEnrichmentRow.id,
            message: activeEnrichmentRow.message,
            progress: activeEnrichmentRow.progress,
          }
        : null,
      user: {
        id: user.id,
        email: user.email,
        creditBalance: user.creditBalance,
        streakCount: user.streakCount,
        totalPoints: user.totalPoints,
      },
    });
  } catch (error) {
    console.error('Error fetching signal deck from D1:', error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to query signals deck',
      },
      500
    );
  }
});

/**
 * POST /api/signals/reset
 * Resets the demo/starter batch for the current operator, loading fresh signals into D1.
 */
signalsRouter.post('/reset', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'Database binding unavailable' }, 500);
  }
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);

  const db = getDb(c.env.DB);
  const targetCampaignId = c.req.query('campaignId') || user.activeCampaignId;

  // Clear queued signals for this user to avoid stale duplicates
  await db
    .delete(schema.signals)
    .where(
      and(
        eq(schema.signals.userId, user.id),
        eq(schema.signals.status, 'queued')
      )
    );

  const count = await seedStarterSignalsForUser(db, user.id, targetCampaignId);

  return c.json({
    success: true,
    message: `Reset demo batch successfully. ${count} signals loaded into queue.`,
  });
});

/**
 * POST /api/signals/ingest
 * Accepts { query?: string, limit?: number } (default limit 3).
 * Wide-Net Search + Fast Batch Triage:
 *   SerpAPI (num=40, location-locked) -> D1 URL dedupe -> gpt-4o-mini batch
 *   headline/snippet triage -> Firecrawl -> OpenAI enrichment -> Apollo.
 * Only triage winners (at most `limit`) reach Firecrawl, enrichment, and Apollo.
 * Inserts completed records into D1 signals, contacts, and outreach_drafts tables.
 * Deduplicates by article URL or company name to avoid duplicate cards.
 */
interface PersistedScoutState {
  nextIndex: number;
  limit: number;
  activeCampaignId: string | null;
  activeCampaignOrg: string | null;
  activeCampaignLoc: string | null;
  activeCampaignServiceArea: string | null;
  location: string;
  userIntent: string;
  userMission: string;
  valueProp: string;
  companyDescription: string;
  servicesOffered: string[];
  targetIndustries: string[];
  targetTriggers: string[];
  buyerIndustries: string[];
  buyerRoles: string[];
  serviceArea: 'local' | 'national';
  customerModel?: CustomerModel;
  locationLock: LocationLock;
  gl: string;
  queryLabel: string;
  selectedQueries: Array<{ id: string | null; queryText: string }>;
  queryStats: Record<string, { articlesReturned: number; relevantCount: number }>;
  winners: Array<any>;
  fresh: Array<any>;
  existingPoolUrls: Array<any>;
  triageReasoning: Record<number, string>;
  telemetry: Record<string, any>;
  ingestedSignals: Array<any>;
  auditLog: AuditLogEntry[];
  now: string;
}

signalsRouter.get('/ingest/status/:jobId', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'Database unavailable' }, 500);
  }
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);

  const db = getDb(c.env.DB);
  const jobId = c.req.param('jobId');
  const job = await db.query.scoutJobs.findFirst({
    where: and(eq(schema.scoutJobs.id, jobId), eq(schema.scoutJobs.userId, user.id)),
  });
  if (!job) {
    return c.json({ success: false, error: 'Scout job not found' }, 404);
  }

  if (job.status === 'completed' || job.status === 'failed') {
    return c.json({
      success: true,
      job: {
        id: job.id,
        status: job.status,
        stage: job.stage,
        message: job.message,
        progress: job.progress,
        result: job.resultJson ? JSON.parse(job.resultJson) : undefined,
        error: job.error || undefined,
      },
    });
  }

  // Advance 1 winner article per poll request (or 5 manual multi-prospects) so no Worker call exceeds 30s
  try {
    const rawState = JSON.parse(job.stateJson || '{}') as any;
    if (rawState.mode === 'manual_multi') {
      const stepResult = await advanceManualMultiJob(db, c.env, user, job.id, rawState, 3);
      return c.json({ success: true, job: stepResult });
    }

    const state = rawState as PersistedScoutState;
    if (state.nextIndex < state.winners.length && state.ingestedSignals.length < state.limit) {
      const article = state.winners[state.nextIndex];
      await processWinnerArticle(db, c.env, user, state, article);
      state.nextIndex += 1;
    }

    const isDone = state.nextIndex >= state.winners.length || state.ingestedSignals.length >= state.limit;
    if (isDone) {
      const finalResult = await finalizeScoutState(db, user, state);
      await db
        .update(schema.scoutJobs)
        .set({
          status: 'completed',
          stage: 'done',
          progress: 100,
          message: String(finalResult.message || 'Scout complete'),
          stateJson: null,
          resultJson: JSON.stringify(finalResult),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(schema.scoutJobs.id, job.id));

      return c.json({
        success: true,
        job: {
          id: job.id,
          status: 'completed',
          stage: 'done',
          progress: 100,
          message: String(finalResult.message || 'Scout complete'),
          result: finalResult,
        },
      });
    }

    const total = Math.max(1, state.winners.length);
    const progress = Math.min(95, 40 + Math.round((state.nextIndex / total) * 55));
    const message = `Scoring & enriching lead ${state.nextIndex + 1} of ${total}...`;

    await db
      .update(schema.scoutJobs)
      .set({
        stage: 'enriching',
        progress,
        message,
        stateJson: JSON.stringify(state),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.scoutJobs.id, job.id));

    return c.json({
      success: true,
      job: {
        id: job.id,
        status: 'running',
        stage: 'enriching',
        progress,
        message,
      },
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Scout step failed';
    await db
      .update(schema.scoutJobs)
      .set({
        status: 'failed',
        stage: 'error',
        error: errMsg,
        message: errMsg,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.scoutJobs.id, job.id));

    return c.json({
      success: true,
      job: {
        id: job.id,
        status: 'failed',
        stage: 'error',
        progress: job.progress,
        message: errMsg,
        error: errMsg,
      },
    });
  }
});

export async function runSynchronousScoutForUser(
  db: ReturnType<typeof getDb>,
  env: Bindings,
  user: typeof schema.users.$inferSelect,
  options?: { query?: string; limit?: number }
) {
  if (user.creditBalance < SCOUT_RUN_CREDIT_COST) {
    return {
      success: false as const,
      status: 402,
      insufficientCredits: true,
      error: `Insufficient credits. Scouting requires ${SCOUT_RUN_CREDIT_COST} credits (current balance: ${user.creditBalance}).`,
      creditBalance: user.creditBalance,
    };
  }

  const customQuery = options?.query?.trim() || '';
  const limit = Math.max(1, Math.min(options?.limit || 3, 10));

  const state = await prepareScoutState(env, user, customQuery, limit);
  while (state.nextIndex < state.winners.length && state.ingestedSignals.length < state.limit) {
    await processWinnerArticle(db, env, user, state, state.winners[state.nextIndex]);
    state.nextIndex += 1;
  }
  return finalizeScoutState(db, user, state);
}

signalsRouter.post('/ingest', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'Cloudflare D1 binding (DB) is missing.' }, 500);
  }

  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);

  let body: { query?: string; limit?: number; async?: boolean } = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }

  if (user.creditBalance < SCOUT_RUN_CREDIT_COST) {
    return c.json(
      {
        success: false,
        insufficientCredits: true,
        error: `Insufficient credits. Scouting requires ${SCOUT_RUN_CREDIT_COST} credits (current balance: ${user.creditBalance}).`,
        creditBalance: user.creditBalance,
      },
      402
    );
  }

  const customQuery = body.query?.trim() || '';
  const limit = Math.max(1, Math.min(body.limit || 3, 10));

  if (body.async) {
    try {
      const db = getDb(c.env.DB);
      const state = await prepareScoutState(c.env, user, customQuery, limit);
      const jobId = `scout_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const nowIso = new Date().toISOString();

      if (state.winners.length === 0) {
        const finalResult = await finalizeScoutState(db, user, state);
        await db.insert(schema.scoutJobs).values({
          id: jobId,
          userId: user.id,
          campaignId: state.activeCampaignId,
          status: 'completed',
          stage: 'done',
          message: String(finalResult.message || 'Scout complete'),
          progress: 100,
          limitCount: limit,
          stateJson: null,
          resultJson: JSON.stringify(finalResult),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        return c.json({
          success: true,
          async: true,
          jobId,
          status: 'completed',
          stage: 'done',
          message: String(finalResult.message || 'Scout complete'),
          progress: 100,
          result: finalResult,
        });
      }

      const initMsg = `Scoring & enriching lead 1 of ${state.winners.length}...`;
      await db.insert(schema.scoutJobs).values({
        id: jobId,
        userId: user.id,
        campaignId: state.activeCampaignId,
        status: 'running',
        stage: 'enriching',
        message: initMsg,
        progress: 40,
        limitCount: limit,
        stateJson: JSON.stringify(state),
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      return c.json({
        success: true,
        async: true,
        jobId,
        status: 'running',
        stage: 'enriching',
        message: initMsg,
        progress: 40,
      });
    } catch (error) {
      console.error('Error initializing async scout:', error);
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to start scout',
        },
        500
      );
    }
  }

  try {
    const db = getDb(c.env.DB);
    const result = await runSynchronousScoutForUser(db, c.env, user, {
      query: customQuery,
      limit,
    });
    if (!result.success) {
      return c.json(result, (result.status || 402) as 402);
    }
    return c.json(result);
  } catch (error) {
    console.error('Error during signal ingestion pipeline:', error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Ingestion pipeline failed',
      },
      500
    );
  }
});

async function prepareScoutState(
  env: Bindings,
  user: typeof schema.users.$inferSelect,
  customQuery: string,
  limit: number
): Promise<PersistedScoutState> {
  const db = getDb(env.DB);

    // 0. Resolve targeting from the active campaign (falls back to the user profile).
    const activeCampaign = user.activeCampaignId
      ? await db.query.campaigns.findFirst({
          where: and(eq(schema.campaigns.id, user.activeCampaignId), eq(schema.campaigns.userId, user.id)),
        })
      : null;
    const target = activeCampaign || user;
    const asList = (value?: string | null): string[] => {
      if (!value) return [];
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
      } catch {
        return [];
      }
    };
    const location =
      target.targetLocation?.trim() ||
      [target.city, target.state].map((part) => (part || '').trim()).filter(Boolean).join(', ');
    const serviceArea: 'local' | 'national' = target.serviceArea === 'national' ? 'national' : 'local';
    const targetIndustries = asList(target.targetIndustries);
    const targetTriggers = asList(target.targetTriggers);
    const buyerIndustries = asList(target.buyerIndustries);
    const buyerRoles = asList(target.buyerRoles);
    const buyerCompanySize = (['smb', 'midmarket', 'enterprise', 'any'] as const).find(
      (size) => size === target.buyerCompanySize
    );
    const userIntent = target.userIntent || user.userIntent || 'sales_client_acquisition';
    const userMission = target.userMission || user.userMission || '';
    const valueProp = target.valueProp || user.valueProp || '';
    const servicesOffered = asList(target.servicesOffered || user.servicesOffered);
    const productsOffered = asList(target.productsOffered || user.productsOffered);
    const companyDescription = target.companyDescription || user.companyDescription || '';
    const savedIcpQuery = (target.icpQuery || user.icpQuery || '').trim();

    let customerModel: CustomerModel | undefined;
    const rawCustomerModel = target.customerModel || user.customerModel;
    if (rawCustomerModel) {
      try {
        const parsed = JSON.parse(rawCustomerModel) as CustomerModel;
        if (Array.isArray(parsed?.idealCustomerTypes) && parsed.idealCustomerTypes.length > 0) {
          customerModel = parsed;
        }
      } catch {
        customerModel = undefined;
      }
    }
    if (!customerModel) {
      customerModel = await generateCustomerModel(
        {
          location,
          userIntent,
          userMission,
          companyDescription,
          servicesOffered,
          productsOffered,
          targetIndustries,
          targetTriggers,
          valueProp,
          serviceArea,
          buyerIndustries,
        },
        env.OPENAI_API_KEY
      );
    }

    const plan = generateAlgorithmicQueryPlan({
      location,
      userIntent,
      userMission,
      companyDescription,
      servicesOffered,
      productsOffered,
      targetIndustries,
      targetTriggers,
      valueProp,
      defaultGl: inferGoogleCountry(location),
      serviceArea,
      buyerIndustries,
      buyerRoles,
      buyerCompanySize,
    });
    const locationLock = plan.locationLock;

    // 1. Adaptive multi-query selection from campaign_queries (capped at MAX_QUERIES_PER_SCOUT = 4)
    let selectedQueries: Array<{ id: string | null; queryText: string }> = [];
    const isAdHocOverride = Boolean(customQuery) && customQuery !== savedIcpQuery;
    if (isAdHocOverride) {
      selectedQueries = [{ id: null, queryText: customQuery }];
    } else if (activeCampaign) {
      let allCampaignQueries = await db.query.campaignQueries.findMany({
        where: and(eq(schema.campaignQueries.campaignId, activeCampaign.id), eq(schema.campaignQueries.status, 'active')),
      });
      if (allCampaignQueries.length === 0) {
        const candidateSpecs = await generateCandidateQueries(
          {
            location,
            userIntent,
            userMission,
            companyDescription,
            servicesOffered,
            productsOffered,
            targetIndustries,
            targetTriggers,
            valueProp,
            serviceArea,
            buyerIndustries,
          },
          env.OPENAI_API_KEY,
          customerModel
        );
        allCampaignQueries = await seedCampaignQueries(db, activeCampaign.id, user.id, candidateSpecs);
      }
      selectedQueries = selectQueriesForScout(allCampaignQueries, MAX_QUERIES_PER_SCOUT).map((q) => ({
        id: q.id,
        queryText: q.queryText,
      }));
    }
    if (selectedQueries.length === 0) {
      selectedQueries = [{ id: null, queryText: savedIcpQuery || plan.primaryQuery }];
    }

    const queryLabel = selectedQueries.map((q) => q.queryText).join(' | ');
    const queryStatsMap = new Map<string, { articlesReturned: number; relevantCount: number }>();
    for (const q of selectedQueries) {
      if (q.id) queryStatsMap.set(q.id, { articlesReturned: 0, relevantCount: 0 });
    }

    // 1b. Run up to MAX_QUERIES_PER_SCOUT (15) queries in parallel batches of 5, deduplicating by URL and normalized title
    const combinedCandidates: Array<Awaited<ReturnType<typeof fetchWideNetCandidates>>['candidates'][number] & { queryId: string | null }> = [];
    const seenCandidateUrls = new Set<string>();
    const seenCandidateTitles = new Set<string>();
    const executedQueries: string[] = [];
    let rawCountTotal = 0;
    let searchSource: 'serpapi' | 'sample' | 'none' = 'none';
    let searchError: string | undefined;
    let staleDroppedCount = 0;
    let lowYieldDroppedCount = 0;

    for (let i = 0; i < selectedQueries.length; i += 5) {
      if (combinedCandidates.length >= MAX_ARTICLES_JUDGED_PER_SCOUT) break;
      const batch = selectedQueries.slice(i, i + 5);
      const batchResults = await Promise.all(
        batch.map((sq) =>
          fetchWideNetCandidates({
            apiKey: env.SERP_API_KEY,
            gl: plan.geographicFocus.gl,
            ladder: plan.queryLadder,
            locationLock,
            keywords: sq.queryText,
            poolSize: 20,
            maxQueries: 1,
            skipPrWire: true,
            allowSampleFallback: !env.SERP_API_KEY,
          }).then((wideNet) => ({ sq, wideNet }))
        )
      );

      for (const { sq, wideNet } of batchResults) {
        if (wideNet.source !== 'none') searchSource = wideNet.source;
        if (wideNet.error && !searchError) searchError = wideNet.error;
        if (wideNet.dropStats) {
          staleDroppedCount += wideNet.dropStats.dateRejected + wideNet.dropStats.dateUnparsed;
          lowYieldDroppedCount += wideNet.dropStats.filtered;
        }
        rawCountTotal += wideNet.rawCount;
        executedQueries.push(...wideNet.queries);
        console.log(`[Scout] query="${sq.queryText}" raw=${wideNet.rawCount} candidates=${wideNet.candidates.length}${wideNet.error ? ` error="${wideNet.error}"` : ''}`);
        if (sq.id) {
          const st = queryStatsMap.get(sq.id)!;
          st.articlesReturned += wideNet.candidates.length;
        }
        for (const cand of wideNet.candidates) {
          if (combinedCandidates.length >= MAX_ARTICLES_JUDGED_PER_SCOUT) break;
          const normUrl = cand.url.trim().toLowerCase().replace(/\/+$/, '');
          const normTitle = cand.title.trim().toLowerCase().replace(/\s+/g, ' ');
          if (seenCandidateUrls.has(normUrl) || seenCandidateTitles.has(normTitle)) continue;
          seenCandidateUrls.add(normUrl);
          seenCandidateTitles.add(normTitle);
          combinedCandidates.push({
            ...cand,
            index: combinedCandidates.length,
            queryId: sq.id,
          });
        }
      }
    }

    // 1c. If fewer than 5 candidates came back, widen 1 step (city -> region or drop 1 term) on the first query
    if (combinedCandidates.length < 5 && selectedQueries.length > 0 && !isAdHocOverride) {
      const existingSet = new Set(selectedQueries.map((q) => q.queryText.toLowerCase()));
      const widenedText = buildQueryVariant(selectedQueries[0].queryText, location, serviceArea, existingSet);
      if (widenedText) {
        const wideNet = await fetchWideNetCandidates({
          apiKey: env.SERP_API_KEY,
          gl: plan.geographicFocus.gl,
          ladder: plan.queryLadder,
          locationLock,
          keywords: widenedText,
          poolSize: 15,
          maxQueries: 1,
          skipPrWire: true,
          allowSampleFallback: !env.SERP_API_KEY,
        });
        rawCountTotal += wideNet.rawCount;
        executedQueries.push(...wideNet.queries);
        console.log(`[Scout] widened="${widenedText}" raw=${wideNet.rawCount} candidates=${wideNet.candidates.length}`);
        for (const cand of wideNet.candidates) {
          if (combinedCandidates.length >= MAX_ARTICLES_JUDGED_PER_SCOUT) break;
          const normUrl = cand.url.trim().toLowerCase().replace(/\/+$/, '');
          const normTitle = cand.title.trim().toLowerCase().replace(/\s+/g, ' ');
          if (seenCandidateUrls.has(normUrl) || seenCandidateTitles.has(normTitle)) continue;
          seenCandidateUrls.add(normUrl);
          seenCandidateTitles.add(normTitle);
          combinedCandidates.push({
            ...cand,
            index: combinedCandidates.length,
            queryId: selectedQueries[0].id,
          });
        }
        if (selectedQueries[0].id && queryStatsMap.has(selectedQueries[0].id)) {
          queryStatsMap.get(selectedQueries[0].id)!.articlesReturned += wideNet.candidates.length;
        }
      }
    }

    const wideNet = {
      candidates: combinedCandidates,
      queries: executedQueries,
      rawCount: rawCountTotal,
      source: searchSource,
    };
    const pool: typeof wideNet.candidates = [];
    for (const article of wideNet.candidates) {
      if (isSportsArticle(article.title, article.publisher)) {
        lowYieldDroppedCount += 1;
        console.log(`[PreFilter] dropped sports "${article.title}" (${article.publisher})`);
        continue;
      }
      if (isLowYieldArticle(article.title, article.publisher, article.url)) {
        lowYieldDroppedCount += 1;
        console.log(`[PreFilter] dropped low-yield "${article.title}" (${article.publisher})`);
        continue;
      }
      pool.push(article);
    }

    // Deduplicate the pool against URLs this user already has in D1 (one query).
    const poolUrls = [...new Set(pool.map((article) => article.url))];
    const existingRows = poolUrls.length
      ? await db
          .select({ sourceUrl: schema.signals.sourceUrl })
          .from(schema.signals)
          .where(and(eq(schema.signals.userId, user.id), inArray(schema.signals.sourceUrl, poolUrls)))
      : [];
    const existingUrls = new Set(existingRows.map((row) => row.sourceUrl));
    const fresh = pool.filter((article) => !existingUrls.has(article.url));

    // 2. Send up to 200 fresh, deduped articles to Jev batch triage, using keywords only to sort (never drop).
    const triageBatch = fresh.slice(0, 200);
    const triageCap = Math.min(25, Math.max(limit * 4, 15));
    const triage = await triageCandidates(
      triageBatch.map(({ index, title, snippet, publisher, url, publishedAt }) => ({ index, title, snippet, publisher, url, publishedAt })),
      {
        offering: [servicesOffered.join(', '), valueProp, userMission].filter(Boolean).join(' — ') || undefined,
        targetIndustries,
        buyerIndustries: buyerIndustries.length ? buyerIndustries : customerModel.idealCustomerTypes,
        targetTriggers,
        userIntent,
        serviceArea,
        location,
        locationLock,
        customerModel,
      },
      triageCap,
      {
        apiKey: env.TYPESAFE_AI_API_KEY || env.TYPESAFE_API_KEY,
        model: env.TYPESAFE_MODEL,
        baseUrl: env.TYPESAFE_BASE_URL,
      }
    );
    const freshByIndex = new Map(triageBatch.map((article) => [article.index, article]));
    const selectedSet = new Set<number>(triage.selectedIndices);
    const mergedReasoning: Record<number, string> = { ...triage.reasoning };

    // Top up with sort-only keyword ranking so Jev never starves the judge
    const minForJudge = Math.min(triageBatch.length, Math.max(limit * 2, 6));
    if (selectedSet.size < minForJudge) {
      const sorted = rankCandidatesForJudge(
        triageBatch.map(({ index, title, snippet, publisher, url, publishedAt }) => ({ index, title, snippet, publisher, url, publishedAt })),
        {
          offering: [servicesOffered.join(', '), valueProp, userMission].filter(Boolean).join(' — ') || undefined,
          targetIndustries,
          buyerIndustries: buyerIndustries.length ? buyerIndustries : customerModel.idealCustomerTypes,
          targetTriggers,
          userIntent,
          serviceArea,
          location,
          locationLock,
          customerModel,
        },
        triageCap
      );
      for (const idx of sorted.selectedIndices) {
        if (selectedSet.size >= minForJudge) break;
        if (!selectedSet.has(idx)) {
          selectedSet.add(idx);
          mergedReasoning[idx] = sorted.reasoning[idx];
        }
      }
    }

    const winners = [...selectedSet]
      .map((index) => freshByIndex.get(index))
      .filter((article): article is (typeof fresh)[number] => Boolean(article));

    for (const art of triageBatch) {
      if (!selectedSet.has(art.index)) {
        const dropReason = hardRejectReason(art) || 'Ranked below triage cutoff';
        console.log(`[Triage] dropped before judge "${art.title}": ${dropReason}`);
      }
    }

    const telemetry = {
      fetchedCount: wideNet.candidates.length,
      rawCount: wideNet.rawCount,
      searchError: searchError || null,
      staleDroppedCount,
      lowYieldDroppedCount,
      queries: wideNet.queries,
      serpQueries: wideNet.queries,
      prWireFetchedCount: wideNet.candidates.filter((candidate) => candidate.sourceTier === 'pr_wire').length,
      prWireSelectedCount: winners.filter((winner) => winner.sourceTier === 'pr_wire').length,
      searchSource: wideNet.source,
      alreadyIngestedCount: pool.length - fresh.length,
      freshCount: fresh.length,
      sentToJevCount: triageBatch.length,
      keptByJevCount: triage.selectedIndices.length,
      triageInputCount: fresh.length,
      triagedWinnerCount: winners.length,
      triageModel: triage.modelUsed,
      locationLock: locationLock.enforced ? locationLock.clause : null,
      judgedCount: 0,
      rejectedByJudge: 0,
      rejectedDuplicateCompany: 0,
      /** How each ingested signal got its contact: article | company | lookalike | related | none. */
      contactSources: {} as Record<string, number>,
      signalsWithoutContact: 0,
      ingestedCount: 0,
    };

    const ingestedSignals: Array<any> = [];
    const auditLog: AuditLogEntry[] = [];
    const now = new Date().toISOString();

    return {
      nextIndex: 0,
      limit,
      activeCampaignId: activeCampaign?.id || null,
      activeCampaignOrg: activeCampaign?.organization || null,
      activeCampaignLoc: activeCampaign?.targetLocation || null,
      activeCampaignServiceArea: activeCampaign?.serviceArea || null,
      location,
      userIntent,
      userMission,
      valueProp,
      companyDescription,
      servicesOffered,
      targetIndustries,
      targetTriggers,
      buyerIndustries,
      buyerRoles,
      serviceArea,
      customerModel,
      locationLock,
      gl: plan.geographicFocus.gl,
      queryLabel,
      selectedQueries,
      queryStats: Object.fromEntries(queryStatsMap.entries()),
      winners,
      fresh,
      existingPoolUrls: pool.filter((article) => existingUrls.has(article.url)),
      triageReasoning: mergedReasoning,
      telemetry,
      ingestedSignals,
      auditLog,
      now,
    };
}

async function processWinnerArticle(
  db: ReturnType<typeof getDb>,
  env: Bindings,
  user: typeof schema.users.$inferSelect,
  state: PersistedScoutState,
  article: any
): Promise<void> {
  const {
    location,
    userIntent,
    userMission,
    valueProp,
    companyDescription,
    servicesOffered,
    targetIndustries,
    targetTriggers,
    buyerIndustries,
    buyerRoles,
    serviceArea,
    locationLock,
    gl,
    telemetry,
    auditLog,
    ingestedSignals,
    now,
  } = state;

      // 3a. Firecrawl Scrape / Crawl (6s timeout)
      const crawled = await crawlArticle(article.url, env.FIRECRAWL_API_KEY, article.snippet);
      telemetry.judgedCount = (telemetry.judgedCount || 0) + 1;

      // 3b. Run OpenAI Enrichment & Relevance Judge in parallel so each article takes ~2-4s
      const [enriched, judgment] = await Promise.all([
        enrichSignalWithLLM(
          article.title,
          crawled.markdown,
          article.publisher,
          env.OPENAI_API_KEY,
          [servicesOffered.join(', '), valueProp, userMission].filter(Boolean).join(' — ') || undefined,
          userIntent || undefined
        ),
        judgeArticleRelevance(
          {
            location: location || undefined,
            userIntent: userIntent || undefined,
            userMission: userMission || undefined,
            servicesOffered,
            targetIndustries,
            targetTriggers,
            valueProp: valueProp || undefined,
            companyDescription: companyDescription || undefined,
            serviceArea,
            allowNationalSearch: serviceArea === 'national',
            buyerIndustries,
          },
          { title: article.title, publisher: article.publisher, text: `${article.snippet}\n${crawled.markdown}` },
          env.OPENAI_API_KEY,
          state.customerModel
        ),
      ]);
      console.log(
        `[Judge] "${article.title}" score=${judgment.fitScore} trigger=${judgment.triggerType} relevant=${judgment.relevant} local=${judgment.locationMatch} buyer=${judgment.buyerPersonaMatch} model=${judgment.modelUsed} reason="${judgment.whyMatched || judgment.relevantReason}"`
      );
      if (!judgment.relevant) {
        telemetry.rejectedByJudge += 1;
        auditLog.push({
          index: article.index,
          title: article.title,
          publisher: article.publisher,
          url: article.url,
          publishedAt: article.publishedAt,
          sourceTier: article.sourceTier,
          status: 'filtered',
          reason: `Rejected (fit ${judgment.fitScore}%, trigger=${judgment.triggerType}, model=${judgment.modelUsed}): ${judgment.whyMatched || judgment.locationReason || judgment.relevantReason}`,
        });
        return;
      }
      const articlePerson =
        enriched.decisionMaker?.name && !isNonBuyerRole(enriched.decisionMaker.role || '')
          ? { name: enriched.decisionMaker.name, role: enriched.decisionMaker.role || '' }
          : null;
      const hasRealCompany = Boolean(enriched.companyName) && !GENERIC_COMPANY.test(enriched.companyName);

      // Deduplicate by company name if already queued
      if (hasRealCompany) {
        const existingByCompany = await db.query.signals.findFirst({
          where: and(eq(schema.signals.companyName, enriched.companyName), eq(schema.signals.userId, user.id)),
        });
        if (existingByCompany && existingByCompany.status === 'queued') {
          telemetry.rejectedDuplicateCompany += 1;
          auditLog.push({
            index: article.index,
            title: article.title,
            publisher: article.publisher,
            url: article.url,
            publishedAt: article.publishedAt,
            status: 'filtered',
            reason: `Company "${enriched.companyName}" is already active in your Lead Deck queue.`,
            companyName: enriched.companyName,
          });
          return;
        }
      }

      // 3c. Apollo contact waterfall: article person -> article company -> lookalikes -> related companies.
      const companyDomain = usableCompanyDomain(enriched.companyDomain);
      const resolution = await resolveSignalContacts(
        {
          articlePerson,
          companyName: hasRealCompany ? enriched.companyName : '',
          companyDomain,
          buyerTitles: buyerRoles.length ? buyerRoles : undefined,
          industries: [
            ...buyerIndustries,
            ...targetIndustries,
            ...enriched.industryTags.filter((tag) => !SIGNAL_TYPE_TAG.test(tag)),
          ],
          locations: apolloLocations(locationLock, gl),
        },
        env.APOLLO_API_KEY
      );
      telemetry.contactSources[resolution.source] = (telemetry.contactSources[resolution.source] || 0) + 1;
      if (resolution.source === 'none') telemetry.signalsWithoutContact += 1;
      console.log(`[Ingest] contacts "${article.title}" -> ${resolution.source} (${resolution.trail.join(' > ')})`);

      // Generate distinct deterministic/unique IDs
      const uniqueSuffix = Math.random().toString(36).substring(2, 8);
      const signalId = `sig_${Date.now()}_${uniqueSuffix}`;
      const draftId = `dr_${Date.now()}_${uniqueSuffix}`;

      const sourceExcerptsList = (enriched.verbatimQuotes || []).map((quote) => ({
        quote,
        context: 'Article excerpt',
      }));
      const sourceSnapshot = crawled.markdown ? crawled.markdown.trim().slice(0, 6000) : null;

      // Insert into D1 signals
      const articleQueryId = (article as { queryId?: string | null }).queryId || null;
      if (articleQueryId && state.queryStats[articleQueryId]) {
        state.queryStats[articleQueryId].relevantCount += 1;
      }
      await db.insert(schema.signals).values({
        id: signalId,
        userId: user.id,
        campaignId: user.activeCampaignId || null,
        parentSignalId: null,
        title: article.title,
        sourceUrl: article.url,
        publishedAt: article.publishedAt || now,
        summaryBullets: JSON.stringify(enriched.summaryBullets),
        articleSummary: enriched.articleSummary || null,
        sourceExcerpts: sourceExcerptsList.length > 0 ? JSON.stringify(sourceExcerptsList) : null,
        sourceSnapshot,
        companyName: enriched.companyName,
        signalType: enriched.signalType,
        industryTags: JSON.stringify(enriched.industryTags),
        fitScore: judgment.fitScore,
        whyMatched: judgment.whyMatched,
        queryId: articleQueryId,
        triggerSentence: judgment.triggerSentence || null,
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      });

      // Insert into D1 related_entities for knowledge graph branching
      for (const comp of enriched.competitors) {
        await db.insert(schema.relatedEntities).values({
          id: `rel_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          signalId,
          entityType: 'competitor',
          name: comp.name,
          domain: comp.domain || null,
          reason: comp.reason,
          status: 'unexplored',
          createdAt: now,
          updatedAt: now,
        });
      }

      for (const peer of enriched.suggestedPeerRoles) {
        await db.insert(schema.relatedEntities).values({
          id: `rel_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          signalId,
          entityType: 'internal_peer',
          name: peer.title,
          domain: enriched.companyDomain,
          reason: peer.reason,
          status: 'unexplored',
          createdAt: now,
          updatedAt: now,
        });
      }

      // Insert into D1 contacts (primary first) and a draft addressed to the primary contact.
      const primary = resolution.contacts[0];
      let primaryContactId: string | null = null;
      for (const [position, contact] of resolution.contacts.entries()) {
        const contactId = `ct_${Date.now()}_${uniqueSuffix}_${position}`;
        if (position === 0) primaryContactId = contactId;
        await db.insert(schema.contacts).values({
          id: contactId,
          signalId,
          name: contact.name || '',
          title: contact.title || '',
          email: contact.email || null,
          linkedinUrl: contact.linkedinUrl || null,
          avatarUrl: contact.avatarUrl || null,
          company: contact.company || enriched.companyName,
          companyDomain: contact.companyDomain || null,
          source: contact.source,
          createdAt: now,
          updatedAt: now,
        });
      }

      const draft = primary
        ? adaptPitchForContact(enriched, primary, {
            publisher: article.publisher,
            userOrganization: state.activeCampaignOrg || user.organization || user.legalBusinessName || undefined,
            userName: user.name || undefined,
            userServices: servicesOffered,
            valueProp: valueProp || undefined,
            userMission: userMission || undefined,
            userIntent,
            city: locationLock.city || user.city || undefined,
            triggerSentence: judgment.triggerSentence || undefined,
            whyMatched: judgment.whyMatched || undefined,
          })
        : null;
      if (primaryContactId && draft) {
        await db.insert(schema.outreachDrafts).values({
          id: draftId,
          signalId,
          contactId: primaryContactId,
          subject: draft.subject,
          body: draft.body,
          status: 'draft',
          createdAt: now,
          updatedAt: now,
        });
      }

      auditLog.push({
        index: article.index,
        title: article.title,
        publisher: article.publisher,
        url: article.url,
        publishedAt: article.publishedAt,
        sourceTier: article.sourceTier,
        status: 'ingested',
        reason: state.triageReasoning[article.index] || 'Qualified commercial trigger in target geography',
        companyName: enriched.companyName,
        contact: primary
          ? {
              name: primary.name,
              title: primary.title,
              email: primary.email,
              company: primary.company || enriched.companyName,
              source: resolution.source,
              trail: resolution.trail,
            }
          : null,
      });

      ingestedSignals.push({
        id: signalId,
        title: article.title,
        companyName: enriched.companyName,
        signalType: enriched.signalType,
        contactSource: resolution.source,
        contact: primary
          ? { name: primary.name, title: primary.title, company: primary.company, email: primary.email }
          : null,
        draft: draft ? { subject: draft.subject } : null,
        triageReason: state.triageReasoning[article.index] || null,
      });
}

async function finalizeScoutState(
  db: ReturnType<typeof getDb>,
  user: typeof schema.users.$inferSelect,
  state: PersistedScoutState
) {
    const {
      telemetry,
      auditLog,
      ingestedSignals,
      selectedQueries,
      queryStats,
      locationLock,
      queryLabel,
      now,
    } = state;

    // Capture non-winning candidate decisions for complete audit transparency
    const processedIndices = new Set(auditLog.map((item) => item.index));
    for (const article of state.fresh) {
      if (!processedIndices.has(article.index)) {
        auditLog.push({
          index: article.index,
          title: article.title,
          publisher: article.publisher,
          url: article.url,
          publishedAt: article.publishedAt,
          sourceTier: article.sourceTier,
          status: 'filtered',
          reason: state.triageReasoning[article.index] || hardRejectReason(article) || 'Ranked below batch triage cutoff (general commercial news)',
        });
      }
    }

    for (const article of state.existingPoolUrls) {
      auditLog.push({
        index: article.index,
        title: article.title,
        publisher: article.publisher,
        url: article.url,
        publishedAt: article.publishedAt,
        sourceTier: article.sourceTier,
        status: 'filtered',
        reason: 'Already ingested into your deck in a previous scout session.',
      });
    }

    telemetry.ingestedCount = ingestedSignals.length;
    const fullTelemetry = {
      ...telemetry,
      auditLog,
    };
    console.log(`[Ingest] telemetry user=${user.id} ${JSON.stringify(telemetry)}`);

    // Cache pipeline trace in memory for fast UI inspection
    LAST_PIPELINE_TRACE[user.id] = {
      timestamp: now,
      query: queryLabel,
      queries: telemetry.queries || [],
      location: locationLock.enforced ? [locationLock.city, locationLock.region].filter(Boolean).join(' / ') : 'National',
      telemetry: fullTelemetry,
      auditLog,
    };

    const summaryDetail = `(${telemetry.rawCount} raw -> ${telemetry.fetchedCount} fetched [${telemetry.staleDroppedCount || 0} stale/unparsed dropped, ${telemetry.lowYieldDroppedCount || 0} low-yield dropped], ${telemetry.freshCount ?? telemetry.triageInputCount} fresh after dedupe, ${telemetry.sentToJevCount ?? telemetry.triageInputCount} sent to Jev, ${telemetry.keptByJevCount ?? 0} kept by Jev, ${telemetry.judgedCount || 0} judged, ${ingestedSignals.length} saved)`;

    // Update per-query stats & retire/replace zero-hit queries
    const queryBreakdown: Array<{ query: string; returned: number; relevant: number }> = [];
    for (const sq of selectedQueries) {
      const st = sq.id ? queryStats[sq.id] : null;
      queryBreakdown.push({
        query: sq.queryText,
        returned: st?.articlesReturned ?? telemetry.fetchedCount,
        relevant: st?.relevantCount ?? ingestedSignals.length,
      });
      if (sq.id && st) {
        await recordQueryRun(db, sq.id, st.articlesReturned, st.relevantCount);
      }
    }
    if (state.activeCampaignId) {
      await retireAndReplaceQueries(db, {
        id: state.activeCampaignId,
        userId: user.id,
        targetLocation: state.activeCampaignLoc,
        serviceArea: state.activeCampaignServiceArea,
      });
    }

    const querySummary = queryBreakdown
      .map((qb) => `"${qb.query}" (${qb.returned} hits, ${qb.relevant} kept)`)
      .join(', ');

    // Deduct scout run credits ONLY when at least 1 lead was returned (A.5)
    const creditsDeducted = ingestedSignals.length > 0 ? SCOUT_RUN_CREDIT_COST : 0;
    const newCreditBalance = Math.max(0, user.creditBalance - creditsDeducted);
    if (creditsDeducted > 0) {
      await db
        .update(schema.users)
        .set({ creditBalance: newCreditBalance, updatedAt: new Date().toISOString() })
        .where(eq(schema.users.id, user.id));
      await db.insert(schema.creditTransactions).values({
        id: `tx_scout_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        userId: user.id,
        amount: -creditsDeducted,
        balanceAfter: newCreditBalance,
        type: 'scout_run',
        referenceId: user.activeCampaignId || null,
        description: `AI Scout run (${ingestedSignals.length} new leads) (-${creditsDeducted} credits)`,
        createdAt: new Date().toISOString(),
      });
    }

    return {
      success: true as const,
      ingestedCount: ingestedSignals.length,
      creditsDeducted,
      creditBalance: newCreditBalance,
      queryBreakdown,
      signals: ingestedSignals,
      telemetry: { ...fullTelemetry, queryBreakdown },
      message:
        telemetry.searchError && telemetry.fetchedCount === 0
          ? `Search provider error: ${telemetry.searchError}`
          : ingestedSignals.length > 0
          ? `Found ${ingestedSignals.length} new lead${ingestedSignals.length === 1 ? '' : 's'} — ${querySummary}. ${summaryDetail}`.trim()
          : `No relevant leads found (0 credits charged) — ${querySummary}. ${summaryDetail}`.trim(),
    };
}

/**
 * GET /api/signals/pipeline-trace
 * Returns the most recent AI radar search & ingestion trace with article-level audit log.
 */
signalsRouter.get('/pipeline-trace', async (c) => {
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);
  const trace = LAST_PIPELINE_TRACE[user.id] || null;
  return c.json({ success: true, trace });
});

/**
 * POST /api/signals/:id/enrich-contact
 * Enriches a specific contact detected in the article (or creates/matches via Apollo).
 * Returns verified email, LinkedIn, avatar, and a tailored pitch draft.
 */
signalsRouter.post('/:id/enrich-contact', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'Cloudflare D1 binding (DB) is missing.' }, 500);
  }

  const signalId = c.req.param('id');
  const body = (await c.req.json().catch(() => ({}))) as {
    contactId?: string;
    name?: string;
    title?: string;
  };

  const user = c.env?.DB ? await getSessionUser(c) : null;
  if (!user) {
    if (signalId.startsWith('demo-')) {
      const demo = publicDemoSignals().find((signal) => signal.id === signalId);
      const contact =
        demo?.contacts.find((item) => item.id === body.contactId || item.name === body.name) ||
        demo?.contact ||
        null;
      if (!demo || !contact) {
        return c.json({ success: false, error: 'Signal not found' }, 404);
      }
      return c.json({
        success: true,
        isDemo: true,
        contact: { ...contact, isEnriched: true },
        outreachDraft: demo.outreachDraft,
      });
    }
    if (!c.env?.DB) {
      return c.json({ success: false, error: 'Cloudflare D1 binding (DB) is missing.' }, 500);
    }
    return authenticationRequired(c);
  }

  const db = getDb(c.env.DB);

  try {
    const signal = await db.query.signals.findFirst({
      where: eq(schema.signals.id, signalId),
      with: { contacts: true },
    });

    if (!signal || !ownsSignal(signal, user.id)) {
      return c.json({ success: false, error: 'Signal not found' }, 404);
    }

    const existingPrimary =
      signal.contacts?.find((ct: any) => ct.id === body.contactId) ||
      signal.contacts?.[0] ||
      null;
    const requestedName = (body.name || existingPrimary?.name || '').trim();
    const requestedTitle = (body.title || existingPrimary?.title || '').trim();
    const articlePerson =
      requestedName && !/^(executive|unknown|n\/a)$/i.test(requestedName)
        ? { name: requestedName, role: requestedTitle }
        : null;

    let buyerRoles: string[] = [];
    try {
      const parsed = JSON.parse(user.buyerRoles || '[]');
      if (Array.isArray(parsed)) {
        buyerRoles = parsed
          .filter((r): r is string => typeof r === 'string')
          .flatMap((r) => r.split('/'))
          .map((r) => r.replace(/\([^)]*\)/g, '').trim())
          .filter(Boolean);
      }
    } catch {
      buyerRoles = [];
    }

    // 1. Real Apollo contact & email discovery (never invent guessed emails or fake LinkedIn URLs)
    const resolution = await resolveSignalContacts(
      {
        articlePerson,
        companyName: signal.companyName,
        companyDomain: usableCompanyDomain(existingPrimary?.companyDomain || ''),
        buyerTitles: buyerRoles.length ? buyerRoles : undefined,
      },
      c.env.APOLLO_API_KEY
    );

    const resolved = resolution.contacts[0];
    if (!resolved) {
      return c.json({
        success: false,
        error: `No verified decision maker found in Apollo for ${signal.companyName}.`,
      }, 404);
    }

    const contactName = resolved.name || requestedName;
    const contactTitle = resolved.title || requestedTitle;
    const resolvedEmail = resolved.email || existingPrimary?.email || null;
    const resolvedLinkedin = resolved.linkedinUrl || existingPrimary?.linkedinUrl || null;
    const resolvedAvatar = resolved.avatarUrl || existingPrimary?.avatarUrl || null;
    const resolvedDomain = resolved.companyDomain || existingPrimary?.companyDomain || null;

    // 2. Update or insert contact in D1
    let existingContact = signal.contacts?.find(
      (ct: any) =>
        ct.id === body.contactId ||
        (contactName && ct.name.toLowerCase() === contactName.toLowerCase())
    );

    const now = new Date().toISOString();

    if (existingContact) {
      await db
        .update(schema.contacts)
        .set({
          name: contactName || existingContact.name,
          title: contactTitle || existingContact.title,
          email: resolvedEmail,
          linkedinUrl: resolvedLinkedin,
          avatarUrl: resolvedAvatar,
          company: resolved.company || existingContact.company || signal.companyName,
          companyDomain: resolvedDomain,
          source: resolved.source || existingContact.source,
          updatedAt: now,
        })
        .where(eq(schema.contacts.id, existingContact.id));
    } else {
      const newContactId = `ct_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      await db.insert(schema.contacts).values({
        id: newContactId,
        signalId: signal.id,
        name: contactName,
        title: contactTitle,
        email: resolvedEmail,
        linkedinUrl: resolvedLinkedin,
        avatarUrl: resolvedAvatar,
        company: resolved.company || signal.companyName,
        companyDomain: resolvedDomain,
        source: resolved.source,
        createdAt: now,
        updatedAt: now,
      });
      existingContact = {
        id: newContactId,
        signalId: signal.id,
        name: contactName,
        title: contactTitle,
        email: resolvedEmail,
        linkedinUrl: resolvedLinkedin,
        avatarUrl: resolvedAvatar,
      } as any;
    }

    // 3. Generate tailored outreach pitch
    const firstName = (contactName.split(/\s+/)[0] || 'there').trim();
    const tailoredSubject = `Scaling ${signal.companyName}'s pipeline around ${signal.signalType}`;
    const tailoredBody = `Hi ${firstName},\n\nSaw the announcement regarding "${signal.title}" — congratulations to you and the team at ${signal.companyName}!\n\nAs ${contactTitle || 'a leader on the team'}, navigating the operational shifts and strategic scaling that follow this catalyst is crucial. TwinFlow surfaces real-time market intelligence and automates high-intent pipeline before competitors even spot the announcement.\n\nWould you be open to a 10-minute workflow review next week to explore how this applies to ${signal.companyName}?`;

    return c.json({
      success: true,
      contact: {
        id: existingContact!.id,
        name: contactName,
        title: contactTitle,
        company: resolved.company || signal.companyName,
        companyDomain: resolvedDomain,
        email: resolvedEmail,
        linkedinUrl: resolvedLinkedin,
        avatarUrl: resolvedAvatar,
        isEnriched: Boolean(resolvedEmail),
      },
      outreachDraft: {
        subject: tailoredSubject,
        body: tailoredBody,
      },
    });
  } catch (error) {
    console.error('Error enriching contact:', error);
    return c.json({ success: false, error: 'Enrichment failed' }, 500);
  }
});

/**
 * POST /api/signals/:id/action
 * Accepts { action: 'approve' | 'pass', customSubject?: string, customBody?: string }
 *
 * Approval Workflow:
 * - Verifies user has at least 10 credits.
 * - Saves the approved lead/contact locally by updating signals.status to 'approved' and outreach_drafts.status to 'queued'.
 * - Optionally calls ghl.upsertContact and ghl.createNote (and optional opportunity) if the user has connected GoHighLevel.
 * - Debits 10 credits from users.credit_balance and logs to credit_transactions.
 * - Increments streak & awards gamified points.
 *
 * Pass Workflow:
 * - Marks signals.status to 'dismissed'.
 * - Resets streak to 0.
 */
export async function triageSignalForUser(
  db: ReturnType<typeof getDb>,
  env: Bindings,
  currentUser: typeof schema.users.$inferSelect,
  input: {
    signalId: string;
    action: 'approve' | 'pass';
    customSubject?: string;
    customBody?: string;
  }
): Promise<
  | {
      success: false;
      status: number;
      error: string;
      crmNotConnected?: boolean;
      insufficientCredits?: boolean;
      user?: {
        id: string;
        creditBalance: number;
        streakCount: number;
        totalPoints: number;
      };
    }
  | {
      success: true;
      action: 'approve' | 'pass';
      signal: { id: string; status: 'approved' | 'dismissed' };
      user: {
        id: string;
        creditBalance: number;
        streakCount: number;
        totalPoints: number;
      };
      ghl?: {
        contactId?: string;
        synced: boolean;
        mock?: boolean;
        error?: string;
      };
      creditsDeducted?: number;
      pointsAwarded?: number;
      message: string;
    }
> {
  const { signalId, action, customSubject, customBody } = input;

  const existingSignal = await db.query.signals.findFirst({
    where: eq(schema.signals.id, signalId),
    with: {
      contacts: true,
      outreachDrafts: true,
    },
  });

  if (!existingSignal || !ownsSignal(existingSignal, currentUser.id)) {
    return { success: false, status: 404, error: `Signal "${signalId}" not found.` };
  }

  const now = new Date().toISOString();

  if (action === 'approve') {
    // 1. Verify user has enough credits
    if (currentUser.creditBalance < APPROVAL_CREDIT_COST) {
      return {
        success: false,
        status: 402,
        insufficientCredits: true,
        error: `Insufficient credits. Minimum ${APPROVAL_CREDIT_COST} credits required per approved lead.`,
        user: {
          id: currentUser.id,
          creditBalance: currentUser.creditBalance,
          streakCount: currentUser.streakCount,
          totalPoints: currentUser.totalPoints,
        },
      };
    }

    // 2. Prepare contact & draft information
    const primaryContact = existingSignal.contacts?.[0];
    const primaryDraft = existingSignal.outreachDrafts?.[0];

    const contactName = (primaryContact?.name || '').trim();
    const nameParts = contactName ? contactName.split(/\s+/) : [];
    const firstName = nameParts[0] || '';
    const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';
    const email = primaryContact?.email || null;
    const companyName = existingSignal.companyName;

    // 3. Optional CRM sync: push to HighLevel if connected, otherwise save locally only
    const creds = await resolveUserGhlCredentials(db, currentUser, env);
    const hasGhlConnection =
      creds.authMethod !== 'mock' &&
      Boolean(creds.token) &&
      creds.token.length > 10 &&
      !creds.token.includes('your_');

    let ghlResult: { contactId?: string; synced: boolean; mock?: boolean; error?: string } = {
      synced: false,
    };

    if (hasGhlConnection) {
      try {
        const subaccountId =
          creds.locationId || currentUser.ghlSubaccountId || env?.GHL_LOCATION_ID || 'y3KLRBUZzf2t45o7rzp9';
        const userGhlKey = creds.token;

        const ghlContact = await upsertContact(
          subaccountId,
          {
            firstName,
            lastName,
            email,
            companyName,
            sourceUrl: existingSignal.sourceUrl,
            signalTitle: existingSignal.title,
            tags: ['twinflow-signal', existingSignal.signalType],
          },
          userGhlKey
        );

        if (ghlContact.success) {
          // Format comprehensive intelligence note for GHL
          let bulletsFormatted = '';
          try {
            const bullets = JSON.parse(existingSignal.summaryBullets) as string[];
            bulletsFormatted = bullets.map((b, i) => `${i + 1}. ${b}`).join('\n');
          } catch {
            bulletsFormatted = existingSignal.summaryBullets;
          }

          const finalSubject = customSubject || primaryDraft?.subject || `Re: ${existingSignal.title}`;
          const finalBody = customBody || primaryDraft?.body || '';

          const noteContent = `🎯 TWINFLOW SIGNAL INTELLIGENCE
Headline: ${existingSignal.title}
Signal Type: ${existingSignal.signalType}
Source: ${existingSignal.sourceUrl}

KEY REASONS TO REACH OUT:
${bulletsFormatted}

----------------------------------------
GENERATED OUTREACH PITCH:
Subject: ${finalSubject}

${finalBody}`;

          await createNote(subaccountId, ghlContact.id, noteContent, userGhlKey);

          // Optional: Place lead in configured GHL pipeline stage
          if (env?.GHL_PIPELINE_ID && env?.GHL_STAGE_ID) {
            await createOpportunity(
              subaccountId,
              ghlContact.id,
              env.GHL_PIPELINE_ID,
              env.GHL_STAGE_ID,
              `${companyName} - Signal Lead`,
              userGhlKey
            );
          }

          // Update contacts table with ghl_contact_id
          if (primaryContact) {
            await db
              .update(schema.contacts)
              .set({ ghlContactId: ghlContact.id, updatedAt: now })
              .where(eq(schema.contacts.id, primaryContact.id));
          }

          ghlResult = {
            contactId: ghlContact.id,
            synced: true,
            mock: ghlContact.mock,
          };
        } else {
          console.warn(`[triageSignalForUser] GHL sync failed for signal ${signalId}:`, ghlContact.error);
          ghlResult = {
            synced: false,
            error: ghlContact.error || 'Failed to sync lead to CRM.',
          };
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        console.warn(`[triageSignalForUser] GHL sync exception for signal ${signalId}:`, errMsg);
        ghlResult = {
          synced: false,
          error: errMsg,
        };
      }
    }

    // 4. Update signals.status to 'approved' (saves lead/contact locally in TwinFlow Contacts)
    await db
      .update(schema.signals)
      .set({ status: 'approved', updatedAt: now })
      .where(eq(schema.signals.id, signalId));
    await recordQuerySignalOutcome(db, existingSignal.queryId, 'saved');

    // 5. Update outreach_drafts.status to 'queued'
    if (existingSignal.outreachDrafts && existingSignal.outreachDrafts.length > 0) {
      const draftUpdates: Partial<typeof schema.outreachDrafts.$inferInsert> = {
        status: 'queued',
        updatedAt: now,
      };
      if (customSubject) draftUpdates.subject = customSubject;
      if (customBody) draftUpdates.body = customBody;

      await db
        .update(schema.outreachDrafts)
        .set(draftUpdates)
        .where(eq(schema.outreachDrafts.signalId, signalId));
    }

    // 6. Debit 10 credits, increment streak (+1), add gamified points
    const newCreditBalance = currentUser.creditBalance - APPROVAL_CREDIT_COST;
    const newStreak = currentUser.streakCount + 1;
    const pointsEarned = 50 + Math.floor(newStreak / 3) * 25; // Bonus multiplier for streaks
    const newTotalPoints = currentUser.totalPoints + pointsEarned;

    await db
      .update(schema.users)
      .set({
        creditBalance: newCreditBalance,
        streakCount: newStreak,
        totalPoints: newTotalPoints,
        updatedAt: now,
      })
      .where(eq(schema.users.id, currentUser.id));

    // 7. Log credit transaction to audit ledger
    await db.insert(schema.creditTransactions).values({
      id: `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      userId: currentUser.id,
      amount: -APPROVAL_CREDIT_COST,
      balanceAfter: newCreditBalance,
      type: 'lead_approval',
      referenceId: signalId,
      description: `Approved lead: ${companyName} (-${APPROVAL_CREDIT_COST} credits)`,
      createdAt: now,
    });

    const message = ghlResult.synced
      ? `Lead Approved & Pushed to CRM (-${APPROVAL_CREDIT_COST} credits).`
      : hasGhlConnection && ghlResult.error
      ? `Lead Approved & Saved to Contacts (-${APPROVAL_CREDIT_COST} credits). CRM sync skipped — you can retry from Contacts.`
      : `Lead Approved & Saved to Contacts (-${APPROVAL_CREDIT_COST} credits).`;

    return {
      success: true,
      action: 'approve',
      signal: {
        id: signalId,
        status: 'approved',
      },
      user: {
        id: currentUser.id,
        creditBalance: newCreditBalance,
        streakCount: newStreak,
        totalPoints: newTotalPoints,
      },
      ghl: ghlResult,
      creditsDeducted: APPROVAL_CREDIT_COST,
      pointsAwarded: pointsEarned,
      message,
    };
  } else {
    // action === 'pass'
    // 1. Update signal status to 'dismissed'
    await db
      .update(schema.signals)
      .set({ status: 'dismissed', updatedAt: now })
      .where(eq(schema.signals.id, signalId));
    await recordQuerySignalOutcome(db, existingSignal.queryId, 'rejected');

    // 2. Reset streak to 0, credits and points remain unchanged
    await db
      .update(schema.users)
      .set({
        streakCount: 0,
        updatedAt: now,
      })
      .where(eq(schema.users.id, currentUser.id));

    return {
      success: true,
      action: 'pass',
      signal: {
        id: signalId,
        status: 'dismissed',
      },
      user: {
        id: currentUser.id,
        creditBalance: currentUser.creditBalance,
        streakCount: 0,
        totalPoints: currentUser.totalPoints,
      },
      message: 'Lead dismissed.',
    };
  }
}

signalsRouter.post('/:id/action', async (c) => {
  const signalId = c.req.param('id');

  let body: { action?: string; customSubject?: string; customBody?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ success: false, error: 'Invalid JSON body. Expected { action: "approve" | "pass" }' }, 400);
  }

  const action = (body.action || '').toLowerCase().trim();
  if (action !== 'approve' && action !== 'pass') {
    return c.json(
      { success: false, error: `Invalid action "${body.action}". Must be "approve" or "pass".` },
      400
    );
  }

  const sessionUser = c.env?.DB ? await getSessionUser(c) : null;
  if (!sessionUser) {
    // Guest demo swipes stay in memory. Real signal ids are not readable or writable.
    if (!signalId.startsWith('demo-')) {
      if (!c.env?.DB) {
        return c.json({ success: false, error: 'Cloudflare D1 binding (DB) is missing.' }, 500);
      }
      return authenticationRequired(c);
    }
    return c.json({
      success: true,
      isDemo: true,
      message:
        action === 'approve'
          ? 'Demo lead simulated as approved. Sign up or log in to sync real leads with your CRM.'
          : 'Demo lead passed.',
      user: {
        id: 'demo_operator',
        name: 'Demo Visitor',
        email: 'demo@twinflow.co',
        creditBalance: action === 'approve' ? 490 : 500,
        streakCount: action === 'approve' ? 1 : 0,
        totalPoints: action === 'approve' ? 50 : 0,
        isDemo: true,
      },
    });
  }

  if (!c.env?.DB) {
    return c.json({ success: false, error: 'Cloudflare D1 binding (DB) is missing.' }, 500);
  }

  try {
    const db = getDb(c.env.DB);
    const result = await triageSignalForUser(db, c.env, sessionUser, {
      signalId,
      action,
      customSubject: body.customSubject,
      customBody: body.customBody,
    });

    if (!result.success) {
      const { status, ...payload } = result;
      return c.json(payload, status as 400 | 402 | 404);
    }
    return c.json(result);
  } catch (error) {
    console.error(`Error processing action "${action}" on signal "${signalId}":`, error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update signal action',
      },
      500
    );
  }
});

/**
 * GET /api/signals/:id/branches
 * Returns knowledge-graph branches (competitor peers & internal decision-makers) for this signal.
 */
signalsRouter.get('/:id/branches', async (c) => {
  const signalId = c.req.param('id');
  const user = c.env?.DB ? await getSessionUser(c) : null;

  if (!user) {
    if (!signalId.startsWith('demo-')) {
      if (!c.env?.DB) {
        return c.json({ success: false, error: 'DB binding missing' }, 500);
      }
      return authenticationRequired(c);
    }
    const demo = publicDemoSignals().find((signal) => signal.id === signalId);
    return c.json({
      success: true,
      isDemo: true,
      signalId,
      companyName: demo?.companyName || 'Demo Company',
      parentSignalId: null,
      branches: [
        {
          id: `demo-branch-comp-${signalId}`,
          entityType: 'competitor',
          name: 'Example Competitor',
          domain: 'example-competitor.test',
          reason: 'Illustrative competitor for the public demo. No live account data.',
          status: 'unexplored',
        },
        {
          id: `demo-branch-peer-${signalId}`,
          entityType: 'internal_peer',
          name: 'Example Operations Lead',
          domain: 'example.test',
          reason: 'Illustrative peer for the public demo. No live account data.',
          status: 'unexplored',
        },
      ],
    });
  }

  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }

  try {
    const db = getDb(c.env.DB);
    const signal = await db.query.signals.findFirst({
      where: eq(schema.signals.id, signalId),
    });

    if (!signal || !ownsSignal(signal, user.id)) {
      return c.json({ success: false, error: `Signal "${signalId}" not found.` }, 404);
    }

    const branches = await ensureBranchesForSignal(db, signal);

    return c.json({
      success: true,
      signalId: signal.id,
      companyName: signal.companyName,
      parentSignalId: signal.parentSignalId,
      branches: branches.map((b) => ({
        id: b.id,
        entityType: b.entityType,
        name: b.name,
        domain: b.domain,
        reason: b.reason,
        status: b.status,
      })),
    });
  } catch (error) {
    console.error(`Error retrieving branches for signal "${signalId}":`, error);
    return c.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to load branches' },
      500
    );
  }
});

/**
 * POST /api/signals/:id/branch-scout
 * Explores a branch node (competitor or internal peer), debits 5 credits, awards +25 XP combo,
 * and generates a new linked signal card inserted at the top of the queue.
 */
signalsRouter.post('/:id/branch-scout', async (c) => {
  const signalId = c.req.param('id');
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }

  interface BranchScoutPayload {
    targetEntityName?: string;
    targetDomain?: string;
    entityType?: 'competitor' | 'internal_peer';
    entityId?: string;
  }

  const body = await c.req.json<BranchScoutPayload>().catch((): BranchScoutPayload => ({}));
  const targetEntityName = (body.targetEntityName || '').trim();
  const entityType = body.entityType;

  if (!targetEntityName || (entityType !== 'competitor' && entityType !== 'internal_peer')) {
    return c.json(
      {
        success: false,
        error: 'targetEntityName and valid entityType ("competitor" | "internal_peer") are required.',
      },
      400
    );
  }

  const user = c.env?.DB ? await getSessionUser(c) : null;
  if (!user) {
    if (signalId.startsWith('demo-')) {
      return c.json({
        success: true,
        isDemo: true,
        creditsDeducted: 0,
        pointsAwarded: 0,
        message: 'Demo branch simulated. Sign in to scout live accounts.',
        user: {
          id: 'demo_operator',
          email: 'demo@twinflow.co',
          creditBalance: 500,
          streakCount: 0,
          totalPoints: 0,
          isDemo: true,
        },
      });
    }
    if (!c.env?.DB) {
      return c.json({ success: false, error: 'DB binding missing' }, 500);
    }
    return authenticationRequired(c);
  }

  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }

  try {
    const db = getDb(c.env.DB);
    const parentSignal = await db.query.signals.findFirst({
      where: eq(schema.signals.id, signalId),
      with: { contacts: true, outreachDrafts: true },
    });

    if (!parentSignal || !ownsSignal(parentSignal, user.id)) {
      return c.json({ success: false, error: `Parent signal "${signalId}" not found.` }, 404);
    }

    const BRANCH_CREDIT_COST = BRANCH_SCOUT_CREDIT_COST;
    const COMBO_XP_AWARD = 25;

    // Credit Verification
    if (user.creditBalance < BRANCH_CREDIT_COST) {
      return c.json(
        {
          success: false,
          insufficientCredits: true,
          error: `Insufficient credits. Branch scouting requires ${BRANCH_CREDIT_COST} credits (current balance: ${user.creditBalance}).`,
          user: {
            id: user.id,
            creditBalance: user.creditBalance,
            streakCount: user.streakCount,
            totalPoints: user.totalPoints,
          },
        },
        402
      );
    }

    const now = new Date().toISOString();
    const newCreditBalance = user.creditBalance - BRANCH_CREDIT_COST;
    const newStreak = user.streakCount + 1;
    const newTotalPoints = user.totalPoints + COMBO_XP_AWARD;

    // 1. Debit credits and increment combo points
    await db
      .update(schema.users)
      .set({
        creditBalance: newCreditBalance,
        streakCount: newStreak,
        totalPoints: newTotalPoints,
        updatedAt: now,
      })
      .where(eq(schema.users.id, user.id));

    // 2. Audit log transaction
    await db.insert(schema.creditTransactions).values({
      id: `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      userId: user.id,
      amount: -BRANCH_CREDIT_COST,
      balanceAfter: newCreditBalance,
      type: 'branch_scout',
      referenceId: signalId,
      description: `Branch Scout on ${targetEntityName} (-${BRANCH_CREDIT_COST} credits, +${COMBO_XP_AWARD} XP Combo)`,
      createdAt: now,
    });

    // 3. Mark the branch node as explored in related_entities
    if (body.entityId) {
      await db
        .update(schema.relatedEntities)
        .set({ status: 'explored', updatedAt: now })
        .where(eq(schema.relatedEntities.id, body.entityId));
    } else {
      await db
        .update(schema.relatedEntities)
        .set({ status: 'explored', updatedAt: now })
        .where(eq(schema.relatedEntities.name, targetEntityName));
    }

    // 4. Generate the new branch signal card
    const uniqueSuffix = Math.random().toString(36).substring(2, 8);
    const newSignalId = `sig_br_${Date.now()}_${uniqueSuffix}`;
    const newContactId = `ct_br_${Date.now()}_${uniqueSuffix}`;
    const newDraftId = `dr_br_${Date.now()}_${uniqueSuffix}`;

    let createdSignalCard;

    if (entityType === 'competitor') {
      const targetComp = targetEntityName;
      const cleanDomain =
        body.targetDomain || `${targetComp.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`;

      let articleTitle = `${targetComp} Expands Enterprise Footprint Amid Parallel Operational Milestones`;
      let articleUrl = `https://techwire.io/signals/${targetComp.toLowerCase().replace(/[^a-z0-9]/g, '-')}-expansion`;
      let publisher = 'Market Intelligence Wire';
      let summaryBullets = [
        `Competitor intelligence branch scouted from ${parentSignal.companyName}.`,
        `${targetComp} operates directly in the ${parentSignal.signalType} category with comparable outbound pipeline needs.`,
        `Immediate opportunity to engage decision-makers before competitors lock in vendor agreements.`,
      ];
      let dmName = 'Sarah Jenkins';
      let dmRole = 'VP of Operations';
      let dmEmail = `s.jenkins@${cleanDomain}`;
      let pitchSubject = `quick question re: ${targetComp}`;
      let pitchBody = `Hi ${dmName.split(' ')[0] || 'there'},\n\nI saw the recent coverage regarding ${targetComp}'s expansion in the ${parentSignal.signalType} space. Given what we do in commercial services, would there be an opportunity to connect and see if we can present our services for your upcoming milestones?\n\nBest,`;

      // Live SerpAPI + Firecrawl + LLM attempt if key present
      if (c.env?.SERP_API_KEY) {
        try {
          const query = `${targetComp} (funding OR expansion OR partnership OR executive OR hired)`;
          const news = await fetchSerpNews(query, c.env.SERP_API_KEY, 1);
          if (news.length > 0) {
            const art = news[0];
            articleTitle = art.title;
            articleUrl = art.url;
            publisher = art.publisher || publisher;
            const crawled = await crawlArticle(art.url, c.env.FIRECRAWL_API_KEY);
            const enriched = await enrichSignalWithLLM(art.title, crawled.markdown, publisher, c.env.OPENAI_API_KEY);
            summaryBullets = enriched.summaryBullets;
            dmName = enriched.decisionMaker.name;
            dmRole = enriched.decisionMaker.role;
            pitchSubject = enriched.pitchSubject;
            pitchBody = enriched.pitchBody;

            const apollo = await findApolloContact(dmName, dmRole, cleanDomain, c.env.APOLLO_API_KEY);
            if (apollo.email) dmEmail = apollo.email;
          }
        } catch (err) {
          console.warn('[Branch Scout] SerpAPI query failed, falling back to synthesized competitor card:', err);
        }
      }

      await db.insert(schema.signals).values({
        id: newSignalId,
        userId: user.id,
        campaignId: parentSignal.campaignId || user.activeCampaignId || null,
        parentSignalId: parentSignal.id,
        title: articleTitle,
        sourceUrl: articleUrl,
        publishedAt: now,
        summaryBullets: JSON.stringify(summaryBullets),
        companyName: targetComp,
        signalType: 'Competitor Peer',
        industryTags: JSON.stringify([parentSignal.signalType, 'Competitor Branch']),
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      });

      await db.insert(schema.contacts).values({
        id: newContactId,
        signalId: newSignalId,
        name: dmName,
        title: dmRole,
        email: dmEmail,
        linkedinUrl: `https://linkedin.com/company/${targetComp.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        createdAt: now,
        updatedAt: now,
      });

      await db.insert(schema.outreachDrafts).values({
        id: newDraftId,
        signalId: newSignalId,
        contactId: newContactId,
        subject: pitchSubject,
        body: pitchBody,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      });

      // Seed branches for this new competitor signal as well
      await ensureBranchesForSignal(db, {
        id: newSignalId,
        userId: user.id,
        campaignId: parentSignal.campaignId || user.activeCampaignId || null,
        parentSignalId: parentSignal.id,
        title: articleTitle,
        sourceUrl: articleUrl,
        publishedAt: now,
        summaryBullets: JSON.stringify(summaryBullets),
        companyName: targetComp,
        signalType: 'Competitor Peer',
        industryTags: JSON.stringify([parentSignal.signalType, 'Competitor Branch']),
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      });

      createdSignalCard = {
        id: newSignalId,
        parentSignalId: parentSignal.id,
        title: articleTitle,
        sourceUrl: articleUrl,
        publishedAt: now,
        summaryBullets,
        companyName: targetComp,
        signalType: 'Competitor Peer',
        industryTags: [parentSignal.signalType, 'Competitor Branch'],
        status: 'queued',
        contact: {
          id: newContactId,
          name: dmName,
          title: dmRole,
          email: dmEmail,
          linkedinUrl: `https://linkedin.com/company/${targetComp.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        },
        outreachDraft: {
          id: newDraftId,
          subject: pitchSubject,
          body: pitchBody,
          status: 'draft',
        },
      };
    } else {
      // Internal Peer Branch Scout
      const peerRole = targetEntityName;
      const company = parentSignal.companyName;
      const cleanDomain = body.targetDomain || `${company.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`;

      let peerName = 'Alex Rivera, PhD';
      if (peerRole.toLowerCase().includes('engineer') || peerRole.toLowerCase().includes('tech')) {
        peerName = 'Alex Rivera, PhD';
      } else if (peerRole.toLowerCase().includes('product')) {
        peerName = 'Jordan Patel';
      } else if (peerRole.toLowerCase().includes('people') || peerRole.toLowerCase().includes('talent')) {
        peerName = 'Maya Chen';
      } else {
        peerName = 'David Miller';
      }

      let peerEmail = `${peerName.toLowerCase().replace(/[^a-z]/g, '.')}@${cleanDomain}`;
      let linkedinUrl = `https://linkedin.com/in/${peerName.toLowerCase().replace(/[^a-z]/g, '-')}`;

      if (c.env?.APOLLO_API_KEY) {
        try {
          const apollo = await findApolloContact(peerName, peerRole, cleanDomain, c.env.APOLLO_API_KEY);
          if (apollo.email) peerEmail = apollo.email;
          if (apollo.linkedinUrl) linkedinUrl = apollo.linkedinUrl;
        } catch (err) {
          console.warn('[Branch Scout] Apollo lookup for peer failed:', err);
        }
      }

      const title = `${parentSignal.title} [Peer Angle: ${peerRole}]`;
      const summaryBullets = [
        `Internal peer discovered at ${company} matching the "${peerRole}" functional role.`,
        `Key collaborator with ${parentSignal.contacts?.[0]?.name || 'executive leadership'} on expansion.`,
        `Multi-threaded outreach dramatically increases account engagement and reply velocity.`,
      ];

      const pitchSubject = `quick question re: ${company}`;
      const pitchBody = `Hi ${peerName.split(' ')[0] || 'there'},\n\nI saw the recent news regarding ${company}'s announcement on ${parentSignal.title.slice(0, 50).trim()}. Given our work in commercial services, would there be an opportunity to connect and see if we can present our offerings for your upcoming plans?\n\nBest,`;

      await db.insert(schema.signals).values({
        id: newSignalId,
        userId: user.id,
        parentSignalId: parentSignal.id,
        title,
        sourceUrl: parentSignal.sourceUrl,
        publishedAt: now,
        summaryBullets: JSON.stringify(summaryBullets),
        companyName: company,
        signalType: 'Internal Peer',
        industryTags: JSON.stringify([parentSignal.signalType, 'Multi-Thread']),
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      });

      await db.insert(schema.contacts).values({
        id: newContactId,
        signalId: newSignalId,
        name: peerName,
        title: peerRole,
        email: peerEmail,
        linkedinUrl,
        createdAt: now,
        updatedAt: now,
      });

      await db.insert(schema.outreachDrafts).values({
        id: newDraftId,
        signalId: newSignalId,
        contactId: newContactId,
        subject: pitchSubject,
        body: pitchBody,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      });

      createdSignalCard = {
        id: newSignalId,
        parentSignalId: parentSignal.id,
        title,
        sourceUrl: parentSignal.sourceUrl,
        publishedAt: now,
        summaryBullets,
        companyName: company,
        signalType: 'Internal Peer',
        industryTags: [parentSignal.signalType, 'Multi-Thread'],
        status: 'queued',
        contact: {
          id: newContactId,
          name: peerName,
          title: peerRole,
          email: peerEmail,
          linkedinUrl,
        },
        outreachDraft: {
          id: newDraftId,
          subject: pitchSubject,
          body: pitchBody,
          status: 'draft',
        },
      };
    }

    return c.json({
      success: true,
      newSignal: createdSignalCard,
      user: {
        id: user.id,
        email: user.email,
        creditBalance: newCreditBalance,
        streakCount: newStreak,
        totalPoints: newTotalPoints,
      },
      branchCombo: newStreak,
      creditsDeducted: BRANCH_CREDIT_COST,
      pointsAwarded: COMBO_XP_AWARD,
      message: `Branched lead on ${targetEntityName}! (-${BRANCH_CREDIT_COST} credits, +${COMBO_XP_AWARD} Combo XP)`,
    });
  } catch (error) {
    console.error(`Error executing branch scout on signal "${signalId}":`, error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to execute branch scout',
      },
      500
    );
  }
});

// GET /api/signals/credits - Get transaction history and current balance
signalsRouter.get('/credits', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);
  const db = getDb(c.env.DB);
  const transactions = await db.query.creditTransactions.findMany({
    where: eq(schema.creditTransactions.userId, user.id),
    orderBy: [desc(schema.creditTransactions.createdAt)],
    limit: 20,
  });

  return c.json({
    success: true,
    creditBalance: user.creditBalance,
    transactions,
  });
});

// POST /api/signals/credits/replenish - Quick dev replenishment
signalsRouter.post('/credits/replenish', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);
  // Ignore any client-supplied amount. The dev top-up is a fixed server grant.
  const amount = DEV_REPLENISH_CREDITS;
  const db = getDb(c.env.DB);
  const newBalance = user.creditBalance + amount;
  const now = new Date().toISOString();

  await db
    .update(schema.users)
    .set({ creditBalance: newBalance, updatedAt: now })
    .where(eq(schema.users.id, user.id));

  await db.insert(schema.creditTransactions).values({
    id: `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    userId: user.id,
    amount,
    balanceAfter: newBalance,
    type: 'replenish',
    description: `Manual dev top-up (+${amount} credits)`,
    createdAt: now,
  });

  return c.json({
    success: true,
    creditBalance: newBalance,
    message: `Added ${amount} credits. New balance: ${newBalance}`,
  });
});

// GET /api/signals/ghl/subaccounts - Lists subaccounts under the Agency
signalsRouter.get('/ghl/subaccounts', async (c) => {
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);

  const isAdmin = user.role === 'admin' || user.email.toLowerCase() === 'kevingkday@gmail.com';
  if (!isAdmin) {
    const ownId = user.ghlSubaccountId;
    const own = ownId
      ? [{ id: ownId, name: user.organization || user.name || 'Your workspace', email: user.email }]
      : [];
    return c.json({ success: true, count: own.length, subaccounts: own });
  }

  const agencyKey = c.env?.GHL_AGENCY_API_KEY || c.env?.GHL_API_KEY;
  const companyId = c.env?.GHL_COMPANY_ID;
  const subaccounts = await listAgencySubaccounts(agencyKey, companyId);
  return c.json({
    success: true,
    count: subaccounts.length,
    subaccounts,
  });
});

// GET /api/signals - Signals owned by the signed-in account
signalsRouter.get('/', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);
  const db = getDb(c.env.DB);
  const all = await db.query.signals.findMany({
    where: eq(schema.signals.userId, user.id),
    orderBy: [desc(schema.signals.createdAt)],
    with: { contacts: true, outreachDrafts: true },
  });
  return c.json({ success: true, count: all.length, signals: all });
});

export interface ManualArticleInput {
  url?: string;
  title?: string;
  text?: string;
  campaignId?: string;
  sourceLabel?: string;
}

export interface ManualMultiItem {
  signalId: string;
  companyName: string;
  companyDomain?: string;
  location?: string;
  industry?: string;
  triggerSummary: string;
  signalType: string;
  decisionMakerName?: string;
  decisionMakerRole?: string;
}

export interface ManualMultiContext {
  publisher: string;
  userOrganization?: string;
  userServices: string[];
  valueProp?: string;
  userMission?: string;
  userIntent: string;
  city?: string;
  buyerIndustries: string[];
  targetIndustries: string[];
  buyerRoles: string[];
  apolloLocations?: string[];
}

async function enrichManualProspectItem(
  db: ReturnType<typeof getDb>,
  env: Bindings,
  user: typeof schema.users.$inferSelect,
  ctx: ManualMultiContext,
  item: ManualMultiItem
): Promise<{ foundContact: boolean; foundEmail: boolean }> {
  const existingContacts = await db
    .select()
    .from(schema.contacts)
    .where(eq(schema.contacts.signalId, item.signalId));

  // If this signal already has a contact with an email, nothing to enrich.
  const alreadyHasEmail = existingContacts.some((ct) => Boolean((ct.email || '').trim()));
  if (alreadyHasEmail) {
    return { foundContact: true, foundEmail: true };
  }

  const existingNamed = existingContacts.find((ct) => Boolean((ct.name || '').trim()));
  const personName = item.decisionMakerName || existingNamed?.name || '';
  const personRole = item.decisionMakerRole || existingNamed?.title || '';
  const articlePerson =
    personName && !isNonBuyerRole(personRole)
      ? { name: personName, role: personRole }
      : null;

  const cleanTitles = ctx.buyerRoles
    .flatMap((r) => r.split('/'))
    .map((r) => r.replace(/\([^)]*\)/g, '').trim())
    .filter(Boolean);

  const itemLocations = item.location ? [item.location] : undefined;
  const companyDomain = usableCompanyDomain(item.companyDomain || existingNamed?.companyDomain || '');

  const resolution = await resolveSignalContacts(
    {
      articlePerson,
      companyName: item.companyName,
      companyDomain,
      buyerTitles: cleanTitles.length ? cleanTitles : undefined,
      industries: item.industry ? [item.industry] : [],
      locations: itemLocations,
    },
    env.APOLLO_API_KEY
  );

  // If an article-named person had no verified email in Apollo, also search the company for a
  // reachable decision maker with a verified email so the lead is still actionable.
  let contactsToSave = resolution.contacts;
  if (articlePerson && !resolution.contacts.some((ct) => Boolean(ct.email))) {
    const companyFallback = await resolveSignalContacts(
      {
        articlePerson: null,
        companyName: item.companyName,
        companyDomain: resolution.contacts[0]?.companyDomain || companyDomain,
        buyerTitles: cleanTitles.length ? cleanTitles : undefined,
        industries: item.industry ? [item.industry] : [],
        locations: itemLocations,
      },
      env.APOLLO_API_KEY
    );
    const fallbackWithEmail = companyFallback.contacts.find((ct) => Boolean(ct.email));
    if (fallbackWithEmail) {
      const samePerson =
        fallbackWithEmail.name.trim().toLowerCase() === articlePerson.name.trim().toLowerCase();
      contactsToSave = samePerson
        ? [fallbackWithEmail]
        : [fallbackWithEmail, ...resolution.contacts];
    }
  }

  const now = new Date().toISOString();
  const uniqueSuffix = Math.random().toString(36).substring(2, 8);
  const draftId = `dr_${Date.now()}_${uniqueSuffix}`;
  const primary = contactsToSave[0];
  let primaryContactId: string | null = null;

  for (const [position, contact] of contactsToSave.entries()) {
    const matchExisting = existingContacts.find(
      (ct) => ct.name.trim().toLowerCase() === (contact.name || '').trim().toLowerCase()
    );
    if (matchExisting) {
      if (position === 0) primaryContactId = matchExisting.id;
      await db
        .update(schema.contacts)
        .set({
          title: contact.title || matchExisting.title,
          email: contact.email || matchExisting.email || null,
          linkedinUrl: contact.linkedinUrl || matchExisting.linkedinUrl || null,
          avatarUrl: contact.avatarUrl || matchExisting.avatarUrl || null,
          company: contact.company || matchExisting.company || item.companyName,
          companyDomain: contact.companyDomain || matchExisting.companyDomain || null,
          source: contact.source || matchExisting.source,
          updatedAt: now,
        })
        .where(eq(schema.contacts.id, matchExisting.id));
    } else {
      const contactId = `ct_${Date.now()}_${uniqueSuffix}_${position}`;
      if (position === 0) primaryContactId = contactId;
      await db.insert(schema.contacts).values({
        id: contactId,
        signalId: item.signalId,
        name: contact.name || '',
        title: contact.title || '',
        email: contact.email || null,
        linkedinUrl: contact.linkedinUrl || null,
        avatarUrl: contact.avatarUrl || null,
        company: contact.company || item.companyName,
        companyDomain: contact.companyDomain || null,
        source: contact.source,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  const existingDrafts = await db
    .select({ id: schema.outreachDrafts.id })
    .from(schema.outreachDrafts)
    .where(eq(schema.outreachDrafts.signalId, item.signalId))
    .limit(1);

  if (primaryContactId && primary && existingDrafts.length === 0) {
    const draft = adaptPitchForContact(
      {
        companyName: item.companyName,
        companyDomain: primary.companyDomain || item.companyDomain || '',
        signalType: item.signalType,
        industryTags: item.industry ? [item.industry] : [],
        summaryBullets: [
          item.triggerSummary,
          item.industry ? `Sector: ${item.industry}` : 'Identified from manual article',
          item.location ? `Location: ${item.location}` : 'Direct prospect extraction',
        ],
        articleSummary: item.triggerSummary,
        verbatimQuotes: [item.triggerSummary],
        decisionMaker: { name: primary.name || '', role: primary.title || '', company: item.companyName },
        detectedContacts: [],
        coldIntroHook: item.triggerSummary,
        pitchSubject: '',
        pitchBody: '',
        competitors: [],
        suggestedPeerRoles: [],
      },
      primary,
      {
        publisher: ctx.publisher,
        userOrganization: ctx.userOrganization,
        userName: user.name || undefined,
        userServices: ctx.userServices,
        valueProp: ctx.valueProp,
        userMission: ctx.userMission,
        userIntent: ctx.userIntent,
        city: ctx.city,
        triggerSentence: item.triggerSummary,
        whyMatched: item.triggerSummary,
      }
    );

    await db.insert(schema.outreachDrafts).values({
      id: draftId,
      signalId: item.signalId,
      contactId: primaryContactId,
      subject: draft.subject,
      body: draft.body,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    });
  }

  return {
    foundContact: contactsToSave.length > 0,
    foundEmail: contactsToSave.some((ct) => Boolean(ct.email)),
  };
}

export async function advanceManualMultiJob(
  db: ReturnType<typeof getDb>,
  env: Bindings,
  user: typeof schema.users.$inferSelect,
  jobId: string,
  rawState: {
    mode: 'manual_multi';
    nextIndex?: number;
    foundContacts?: number;
    foundEmails?: number;
    items?: ManualMultiItem[];
    context: ManualMultiContext;
  },
  batchSize = 3
): Promise<{
  id: string;
  status: 'running' | 'completed';
  stage: string;
  progress: number;
  message: string;
  result?: { success: boolean; ingestedCount: number; foundContacts: number; foundEmails: number; message: string };
}> {
  const items = (rawState.items || []) as ManualMultiItem[];
  const startIdx = rawState.nextIndex || 0;
  const batchEnd = Math.min(items.length, startIdx + batchSize);
  let foundContacts = rawState.foundContacts || 0;
  let foundEmails = rawState.foundEmails || 0;

  for (let i = startIdx; i < batchEnd; i += 1) {
    if (i > startIdx) await new Promise((r) => setTimeout(r, 150));
    try {
      const stats = await enrichManualProspectItem(db, env, user, rawState.context, items[i]);
      if (stats.foundContact) foundContacts += 1;
      if (stats.foundEmail) foundEmails += 1;
    } catch (err) {
      console.warn(`[ManualMulti] enrich failed for ${items[i]?.companyName}:`, err);
    }
  }

  rawState.nextIndex = batchEnd;
  rawState.foundContacts = foundContacts;
  rawState.foundEmails = foundEmails;

  const done = rawState.nextIndex >= items.length;
  if (done) {
    const finalMsg = `Contact discovery complete: found ${foundContacts} contact${foundContacts === 1 ? '' : 's'} (${foundEmails} verified email${foundEmails === 1 ? '' : 's'}) across ${items.length} lead${items.length === 1 ? '' : 's'}.`;
    const finalResult = {
      success: true,
      ingestedCount: items.length,
      foundContacts,
      foundEmails,
      message: finalMsg,
    };
    await db
      .update(schema.scoutJobs)
      .set({
        status: 'completed',
        stage: 'done',
        progress: 100,
        message: finalMsg,
        stateJson: null,
        resultJson: JSON.stringify(finalResult),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.scoutJobs.id, jobId));
    return {
      id: jobId,
      status: 'completed',
      stage: 'done',
      progress: 100,
      message: finalMsg,
      result: finalResult,
    };
  }

  const progress = Math.min(95, 10 + Math.round((rawState.nextIndex / Math.max(1, items.length)) * 85));
  const msg = `Discovering contacts & emails (${rawState.nextIndex}/${items.length} — ${foundEmails} emails found)...`;
  await db
    .update(schema.scoutJobs)
    .set({
      stage: 'enriching',
      progress,
      message: msg,
      stateJson: JSON.stringify(rawState),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.scoutJobs.id, jobId));

  return {
    id: jobId,
    status: 'running',
    stage: 'enriching',
    progress,
    message: msg,
  };
}

/**
 * Runs a manual_multi enrichment job to completion in background execution (e.g. Cloudflare email() waitUntil).
 */
export async function drainManualMultiJob(
  db: ReturnType<typeof getDb>,
  env: Bindings,
  user: typeof schema.users.$inferSelect,
  jobId: string,
  maxBatches = 25
): Promise<void> {
  for (let step = 0; step < maxBatches; step += 1) {
    const job = await db.query.scoutJobs.findFirst({ where: eq(schema.scoutJobs.id, jobId) });
    if (!job || job.status !== 'running' || !job.stateJson) break;
    const rawState = JSON.parse(job.stateJson) as any;
    if (rawState.mode !== 'manual_multi') break;
    const res = await advanceManualMultiJob(db, env, user, jobId, rawState, 3);
    if (res.status === 'completed') break;
  }
}

export const MANUAL_LEADS_CAMPAIGN_NAME = 'Manual Leads';

/**
 * Lazily returns (or creates) the user's dedicated "Manual Leads" campaign
 * so ad-hoc manually submitted articles never pollute automated scout campaigns
 * unless the user explicitly selects a target campaign.
 */
export async function ensureManualLeadsCampaign(
  db: ReturnType<typeof getDb>,
  user: typeof schema.users.$inferSelect
): Promise<typeof schema.campaigns.$inferSelect> {
  const deterministicId = `cmp_manual_${user.id}`;
  const existing = await db.query.campaigns.findFirst({
    where: and(
      eq(schema.campaigns.userId, user.id),
      eq(schema.campaigns.status, 'active'),
      eq(schema.campaigns.id, deterministicId)
    ),
  });
  if (existing) return existing;

  const byName = await db.query.campaigns.findFirst({
    where: and(
      eq(schema.campaigns.userId, user.id),
      eq(schema.campaigns.status, 'active'),
      eq(schema.campaigns.name, MANUAL_LEADS_CAMPAIGN_NAME)
    ),
  });
  if (byName) return byName;

  const now = new Date().toISOString();
  const manualCampaign: typeof schema.campaigns.$inferInsert = {
    id: deterministicId,
    userId: user.id,
    name: MANUAL_LEADS_CAMPAIGN_NAME,
    organization: user.organization || null,
    website: user.website || null,
    targetLocation: user.targetLocation || null,
    userIntent: user.userIntent || 'sales_client_acquisition',
    userMission: user.userMission || null,
    companyDescription: user.companyDescription || null,
    servicesOffered: user.servicesOffered || '[]',
    productsOffered: user.productsOffered || '[]',
    targetIndustries: user.targetIndustries || '[]',
    targetTriggers: user.targetTriggers || '[]',
    targetRoles: user.targetRoles || '[]',
    valueProp: user.valueProp || null,
    icpQuery: user.icpQuery || null,
    buyerIndustries: user.buyerIndustries || '[]',
    buyerRoles: user.buyerRoles || '[]',
    buyerCompanySize: user.buyerCompanySize || 'any',
    serviceArea: user.serviceArea || 'local',
    allowNationalSearch: user.allowNationalSearch ?? false,
    customerModel: user.customerModel || null,
    isDefault: false,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(schema.campaigns).values(manualCampaign);
  return manualCampaign as typeof schema.campaigns.$inferSelect;
}

export async function ingestManualArticleForUser(
  db: ReturnType<typeof getDb>,
  env: Bindings,
  user: typeof schema.users.$inferSelect,
  input: ManualArticleInput
): Promise<{
  success: boolean;
  duplicate?: boolean;
  async?: boolean;
  jobId?: string;
  totalCount?: number;
  signalId?: string;
  campaignId?: string | null;
  campaignName?: string | null;
  companyName?: string;
  title?: string;
  fitScore?: number;
  scrapeDiagnostics?: string[];
  message: string;
}> {
  const cleanUrl = (input.url || '').trim();
  const rawTitle = (input.title || '').trim();
  const rawText = (input.text || '').trim();

  if (!cleanUrl && !rawTitle && !rawText) {
    return { success: false, message: 'Provide an article URL, headline, or article text.' };
  }

  if (cleanUrl) {
    const userSignals = await db
      .select({
        id: schema.signals.id,
        companyName: schema.signals.companyName,
        title: schema.signals.title,
        fitScore: schema.signals.fitScore,
        sourceUrl: schema.signals.sourceUrl,
      })
      .from(schema.signals)
      .where(eq(schema.signals.userId, user.id));
    const existing = userSignals.find(
      (s) => s.sourceUrl === cleanUrl || s.sourceUrl.startsWith(`${cleanUrl}#`)
    );
    if (existing) {
      return {
        success: true,
        duplicate: true,
        signalId: existing.id,
        companyName: existing.companyName,
        title: existing.title,
        fitScore: existing.fitScore ?? undefined,
        message: `"${existing.companyName}" is already in your Lead Deck.`,
      };
    }
  }

  const explicitCampaignId = (input.campaignId || '').trim();
  const matchedExplicitCampaign = explicitCampaignId
    ? await db.query.campaigns.findFirst({
        where: and(eq(schema.campaigns.id, explicitCampaignId), eq(schema.campaigns.userId, user.id)),
      })
    : null;
  const activeCampaign = matchedExplicitCampaign || (await ensureManualLeadsCampaign(db, user));
  const target = matchedExplicitCampaign || user;

  const asList = (value?: string | null): string[] => {
    if (!value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  };

  const location =
    target.targetLocation?.trim() ||
    [target.city, target.state].map((p) => (p || '').trim()).filter(Boolean).join(', ');
  const serviceArea: 'local' | 'national' = target.serviceArea === 'national' ? 'national' : 'local';
  const servicesOffered = asList(target.servicesOffered || user.servicesOffered);
  const targetIndustries = asList(target.targetIndustries);
  const targetTriggers = asList(target.targetTriggers);
  const buyerIndustries = asList(target.buyerIndustries);
  const buyerRoles = asList(target.buyerRoles);
  const userIntent = target.userIntent || user.userIntent || 'sales_client_acquisition';
  const userMission = target.userMission || user.userMission || '';
  const valueProp = target.valueProp || user.valueProp || '';
  const companyDescription = target.companyDescription || user.companyDescription || '';

  let customerModel: CustomerModel | undefined;
  if (target.customerModel || user.customerModel) {
    try {
      customerModel = JSON.parse((target.customerModel || user.customerModel) as string) as CustomerModel;
    } catch {
      customerModel = undefined;
    }
  }

  let crawledMarkdown = rawText;
  let crawledTitle = '';
  let crawledPublishedAt: string | null = null;
  let publisher = input.sourceLabel || 'Manual Share';
  let resolvedUrl = cleanUrl;
  if (cleanUrl) {
    try {
      const parsed = new URL(cleanUrl);
      publisher = parsed.hostname.replace(/^www\./, '');
    } catch {
      // keep default publisher
    }
    // If the user explicitly pasted article text (>= 40 chars), trust their pasted text instead of overwriting it with a scrape.
    if (rawText.length < 40) {
      const crawled = await crawlArticle(cleanUrl, env.FIRECRAWL_API_KEY, rawText, {
        firecrawlTimeoutMs: 15000,
        directTimeoutMs: 10000,
        jinaTimeoutMs: 12000,
        useJinaFallback: true,
      });
      if (crawled.success && crawled.markdown && crawled.markdown.trim().length > rawText.length) {
        crawledMarkdown = crawled.markdown.trim();
      }
      if (crawled.success && crawled.title) {
        crawledTitle = crawled.title.trim();
      }
      if (crawled.success && crawled.publishedAt) {
        crawledPublishedAt = crawled.publishedAt;
      }

      // Never silently fabricate a fake lead if scraping failed and the user did not paste article text.
      if (!crawled.success) {
        console.warn(`[QuickAdd] scrape failed for ${cleanUrl}:`, crawled.diagnostics);
        return {
          success: false,
          scrapeDiagnostics: crawled.diagnostics,
          message: `Could not read article content from ${publisher} (the site may be paywalled or blocking automated readers). Please paste the article text into the optional text box and try again.`,
        };
      }
    }
  }

  const firstHeadingLine = (crawledMarkdown || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find((l) => l.length >= 12 && l.length <= 180);
  const articleTitle = rawTitle || crawledTitle || firstHeadingLine || `Shared article from ${publisher}`;
  const articleBody = crawledMarkdown || articleTitle;
  const now = new Date().toISOString();
  const articlePublishedAt = crawledPublishedAt || now;

  // Manually added articles bypass Jev & relevance judge since the user already selected them.
  // Extract ALL prospects from the article (1 for standard articles, N for lists/backgrounders like 44-company announcements).
  const extractedProspects = await extractProspectsFromArticle(articleTitle, articleBody, publisher, env.OPENAI_API_KEY);
  console.log(`[QuickAdd] url=${cleanUrl} bodyLen=${articleBody.length} extracted=${extractedProspects.length}`);

  const plan = generateAlgorithmicQueryPlan({
    location,
    userIntent,
    userMission,
    companyDescription,
    servicesOffered,
    targetIndustries,
    targetTriggers,
    valueProp,
    defaultGl: inferGoogleCountry(location),
    serviceArea,
    buyerIndustries,
    buyerRoles,
  });

  if (extractedProspects.length > 1) {
    const multiItems: ManualMultiItem[] = [];
    for (let idx = 0; idx < extractedProspects.length; idx += 1) {
      const p = extractedProspects[idx];
      const suffix = `${idx}_${Math.random().toString(36).substring(2, 6)}`;
      const signalId = `sig_${Date.now()}_${suffix}`;
      const slug = p.companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || String(idx);
      await db.insert(schema.signals).values({
        id: signalId,
        userId: user.id,
        campaignId: activeCampaign?.id || null,
        parentSignalId: null,
        title: `${p.companyName} — ${articleTitle}`,
        sourceUrl: resolvedUrl ? `${resolvedUrl}#${slug}` : `manual://${signalId}`,
        publishedAt: articlePublishedAt,
        companyName: p.companyName,
        signalType: p.signalType || 'Manual Prospect',
        industryTags: JSON.stringify(p.industry ? [p.industry] : []),
        summaryBullets: JSON.stringify([p.triggerSummary]),
        articleSummary: p.triggerSummary,
        sourceExcerpts: JSON.stringify([{ quote: p.triggerSummary, context: 'Article excerpt' }]),
        sourceSnapshot: articleBody ? articleBody.trim().slice(0, 6000) : null,
        fitScore: 100,
        whyMatched: p.triggerSummary,
        triggerSentence: p.triggerSummary,
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      });
      multiItems.push({
        signalId,
        companyName: p.companyName,
        companyDomain: p.domain,
        location: p.location,
        industry: p.industry,
        triggerSummary: p.triggerSummary,
        signalType: p.signalType,
        decisionMakerName: p.decisionMakerName,
        decisionMakerRole: p.decisionMakerRole,
      });
    }

    const ctx: ManualMultiContext = {
      publisher,
      userOrganization: activeCampaign?.organization || user.organization || user.legalBusinessName || undefined,
      userServices: servicesOffered,
      valueProp: valueProp || undefined,
      userMission: userMission || undefined,
      userIntent,
      city: plan.locationLock.city || user.city || undefined,
      buyerIndustries,
      targetIndustries,
      buyerRoles,
      apolloLocations: apolloLocations(plan.locationLock, plan.geographicFocus.gl),
    };

    // Enrich first 2 immediately so initial cards have contacts right away without tripping Apollo rate limits
    const initialBatch = Math.min(2, multiItems.length);
    let initialFoundContacts = 0;
    let initialFoundEmails = 0;
    for (let i = 0; i < initialBatch; i += 1) {
      if (i > 0) await new Promise((r) => setTimeout(r, 150));
      const stats = await enrichManualProspectItem(db, env, user, ctx, multiItems[i]);
      if (stats.foundContact) initialFoundContacts += 1;
      if (stats.foundEmail) initialFoundEmails += 1;
    }

    if (multiItems.length > initialBatch) {
      const jobId = `scout_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const msg = `Extracted ${multiItems.length} prospects! Discovering contacts & emails (${initialBatch}/${multiItems.length})...`;
      await db.insert(schema.scoutJobs).values({
        id: jobId,
        userId: user.id,
        campaignId: activeCampaign?.id || null,
        status: 'running',
        stage: 'enriching',
        progress: Math.round((initialBatch / multiItems.length) * 90),
        message: msg,
        stateJson: JSON.stringify({
          mode: 'manual_multi',
          nextIndex: initialBatch,
          foundContacts: initialFoundContacts,
          foundEmails: initialFoundEmails,
          items: multiItems,
          context: ctx,
        }),
        createdAt: now,
        updatedAt: now,
      });
      return {
        success: true,
        async: true,
        jobId,
        totalCount: multiItems.length,
        signalId: multiItems[0].signalId,
        campaignId: activeCampaign?.id || null,
        campaignName: activeCampaign?.name || null,
        companyName: multiItems[0].companyName,
        title: articleTitle,
        fitScore: 100,
        message: msg,
      };
    }

    return {
      success: true,
      totalCount: multiItems.length,
      signalId: multiItems[0].signalId,
      campaignId: activeCampaign?.id || null,
      campaignName: activeCampaign?.name || null,
      companyName: multiItems[0].companyName,
      title: articleTitle,
      fitScore: 100,
      message: `Added ${multiItems.length} prospects to "${activeCampaign?.name || MANUAL_LEADS_CAMPAIGN_NAME}" with contacts and drafts!`,
    };
  }

  const enriched = await enrichSignalWithLLM(
    articleTitle,
    articleBody,
    publisher,
    env.OPENAI_API_KEY,
    [servicesOffered.join(', '), valueProp, userMission].filter(Boolean).join(' — ') || undefined,
    userIntent
  );

  const rawCompanyName = (enriched.companyName || '').trim();
  const companyName = isPlaceholderCompanyName(rawCompanyName) ? 'Shared Prospect' : rawCompanyName;
  const hasRealCompany = !isPlaceholderCompanyName(rawCompanyName);
  const companyDomain = hasRealCompany ? usableCompanyDomain(enriched.companyDomain) : '';
  const articlePerson =
    enriched.decisionMaker?.name && !isNonBuyerRole(enriched.decisionMaker.role || '')
      ? { name: enriched.decisionMaker.name, role: enriched.decisionMaker.role || '' }
      : null;

  // Never query Apollo with a placeholder company name (e.g. "Company name") — that returns unrelated random contacts.
  const resolution = hasRealCompany
    ? await resolveSignalContacts(
        {
          articlePerson,
          companyName,
          companyDomain,
          buyerTitles: buyerRoles.length ? buyerRoles : undefined,
          industries: [
            ...buyerIndustries,
            ...targetIndustries,
            ...enriched.industryTags.filter((tag) => !SIGNAL_TYPE_TAG.test(tag)),
          ],
          locations: apolloLocations(plan.locationLock, plan.geographicFocus.gl),
        },
        env.APOLLO_API_KEY
      )
    : { contacts: [], diagnostics: [] };

  // If the article-named person had no verified email in Apollo, also discover a company decision maker with an email
  let resolvedContacts = resolution.contacts;
  if (hasRealCompany && articlePerson && !resolution.contacts.some((ct) => Boolean(ct.email))) {
    const companyFallback = await resolveSignalContacts(
      {
        articlePerson: null,
        companyName,
        companyDomain: resolution.contacts[0]?.companyDomain || companyDomain,
        buyerTitles: buyerRoles.length ? buyerRoles : undefined,
        industries: [
          ...buyerIndustries,
          ...targetIndustries,
          ...enriched.industryTags.filter((tag) => !SIGNAL_TYPE_TAG.test(tag)),
        ],
        locations: apolloLocations(plan.locationLock, plan.geographicFocus.gl),
      },
      env.APOLLO_API_KEY
    );
    const fallbackWithEmail = companyFallback.contacts.find((ct) => Boolean(ct.email));
    if (fallbackWithEmail) {
      const samePerson =
        fallbackWithEmail.name.trim().toLowerCase() === articlePerson.name.trim().toLowerCase();
      resolvedContacts = samePerson ? [fallbackWithEmail] : [fallbackWithEmail, ...resolution.contacts];
    }
  }

  const uniqueSuffix = Math.random().toString(36).substring(2, 8);
  const signalId = `sig_${Date.now()}_${uniqueSuffix}`;
  const draftId = `dr_${Date.now()}_${uniqueSuffix}`;
  const triggerSentence = enriched.verbatimQuotes?.[0] || null;
  const whyMatched =
    enriched.coldIntroHook ||
    enriched.summaryBullets?.[0] ||
    `Manually added prospect (${input.sourceLabel || 'Direct'}) for ${companyName}.`;
  const sourceExcerptsList = (enriched.verbatimQuotes || []).map((quote) => ({
    quote,
    context: 'Article excerpt',
  }));
  const sourceSnapshot = articleBody ? articleBody.trim().slice(0, 6000) : null;

  await db.insert(schema.signals).values({
    id: signalId,
    userId: user.id,
    campaignId: activeCampaign?.id || null,
    parentSignalId: null,
    title: articleTitle,
    sourceUrl: resolvedUrl || `manual://${signalId}`,
    publishedAt: articlePublishedAt,
    companyName,
    signalType: enriched.signalType || 'Manual Prospect',
    industryTags: JSON.stringify(enriched.industryTags || []),
    summaryBullets: JSON.stringify(enriched.summaryBullets || []),
    articleSummary: enriched.articleSummary || null,
    sourceExcerpts: sourceExcerptsList.length > 0 ? JSON.stringify(sourceExcerptsList) : null,
    sourceSnapshot,
    fitScore: 100,
    whyMatched,
    triggerSentence,
    status: 'queued',
    createdAt: now,
    updatedAt: now,
  });

  const primary = resolvedContacts[0];
  let primaryContactId: string | null = null;
  for (const [position, contact] of resolvedContacts.entries()) {
    const contactId = `ct_${Date.now()}_${uniqueSuffix}_${position}`;
    if (position === 0) primaryContactId = contactId;
    await db.insert(schema.contacts).values({
      id: contactId,
      signalId,
      name: contact.name || '',
      title: contact.title || '',
      email: contact.email || null,
      linkedinUrl: contact.linkedinUrl || null,
      avatarUrl: contact.avatarUrl || null,
      company: contact.company || companyName,
      companyDomain: contact.companyDomain || null,
      source: contact.source,
      createdAt: now,
      updatedAt: now,
    });
  }

  const draft = primary
    ? adaptPitchForContact(enriched, primary, {
        publisher,
        userOrganization: activeCampaign?.organization || user.organization || user.legalBusinessName || undefined,
        userName: user.name || undefined,
        userServices: servicesOffered,
        valueProp: valueProp || undefined,
        userMission: userMission || undefined,
        userIntent,
        city: plan.locationLock.city || user.city || undefined,
        triggerSentence: triggerSentence || undefined,
        whyMatched,
      })
    : null;

  if (primaryContactId && draft) {
    await db.insert(schema.outreachDrafts).values({
      id: draftId,
      signalId,
      contactId: primaryContactId,
      subject: draft.subject,
      body: draft.body,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    });
  }

  return {
    success: true,
    totalCount: 1,
    signalId,
    campaignId: activeCampaign?.id || null,
    campaignName: activeCampaign?.name || null,
    companyName,
    title: articleTitle,
    fitScore: 100,
    message: `Added "${companyName}" to "${activeCampaign?.name || MANUAL_LEADS_CAMPAIGN_NAME}".`,
  };
}

// POST /api/signals/quick-add - Add a prospect manually via URL/text (session auth OR personal ingest token)
signalsRouter.post('/quick-add', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }
  const db = getDb(c.env.DB);

  let body: { url?: string; title?: string; text?: string; campaignId?: string; token?: string; sourceLabel?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }

  let user = await getSessionUser(c);
  if (!user) {
    const token = (c.req.query('token') || c.req.header('x-ingest-token') || body.token || '').trim();
    if (token) {
      user = (await db.query.users.findFirst({ where: eq(schema.users.ingestToken, token) })) || null;
    }
  }
  if (!user) return authenticationRequired(c);

  const url = (body.url || c.req.query('url') || '').trim();
  const title = (body.title || c.req.query('title') || '').trim();
  const text = (body.text || c.req.query('text') || '').trim();

  try {
    const result = await ingestManualArticleForUser(db, c.env, user, {
      url,
      title,
      text,
      campaignId: body.campaignId,
      sourceLabel: body.sourceLabel || 'Manual Add',
    });

    if (!result.success) {
      return c.json(result, 400);
    }
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[QuickAdd] unhandled error:', message, err);
    return c.json({ success: false, error: message, message }, 500);
  }
});

// POST /api/signals/scout-company - "Reverse News-to-Lead": manually add a target company
// and hunt across company news, website developments, key contact updates, and related industry news.
signalsRouter.post('/scout-company', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }

  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);

  let body: {
    companyName?: string;
    website?: string;
    industry?: string;
    location?: string;
    notes?: string;
    campaignId?: string;
  } = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }

  const companyName = (body.companyName || '').trim();
  if (!companyName || companyName.length < 2) {
    return c.json(
      { success: false, error: 'Please enter a company name (at least 2 characters).' },
      400
    );
  }

  try {
    const db = getDb(c.env.DB);
    const explicitCampaignId = (body.campaignId || '').trim();
    const matchedExplicitCampaign = explicitCampaignId
      ? await db.query.campaigns.findFirst({
          where: and(
            eq(schema.campaigns.id, explicitCampaignId),
            eq(schema.campaigns.userId, user.id)
          ),
        })
      : null;
    const activeCampaign =
      matchedExplicitCampaign || (await ensureManualLeadsCampaign(db, user));
    const target = matchedExplicitCampaign || user;

    const asList = (value?: string | null): string[] => {
      if (!value) return [];
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed)
          ? parsed.filter((item): item is string => typeof item === 'string')
          : [];
      } catch {
        return [];
      }
    };

    const userLocation =
      (body.location || '').trim() ||
      target.targetLocation?.trim() ||
      [target.city, target.state]
        .map((p) => (p || '').trim())
        .filter(Boolean)
        .join(', ');
    const servicesOffered = asList(target.servicesOffered || user.servicesOffered);
    const targetIndustries = asList(target.targetIndustries);
    const buyerRoles = asList(target.buyerRoles);
    const valueProp = target.valueProp || user.valueProp || '';
    const userMission = target.userMission || user.userMission || '';
    const userIntent = target.userIntent || user.userIntent || 'sales_client_acquisition';
    const gl = inferGoogleCountry(userLocation || '') || 'us';

    const scouted = await scoutCompanyTriggers({
      companyName,
      website: (body.website || '').trim() || undefined,
      industry: (body.industry || '').trim() || undefined,
      location: userLocation || undefined,
      notes: (body.notes || '').trim() || undefined,
      sellerContext: {
        userName: user.name || undefined,
        userOrganization:
          activeCampaign?.organization || user.organization || user.legalBusinessName || undefined,
        servicesOffered,
        valueProp: valueProp || undefined,
        userMission: userMission || undefined,
        targetIndustries,
        buyerRoles,
        userIntent,
        gl,
        apolloLocations: userLocation ? [userLocation] : undefined,
      },
      apiKeys: {
        serpApiKey: c.env.SERP_API_KEY,
        firecrawlApiKey: c.env.FIRECRAWL_API_KEY,
        openAiApiKey: c.env.OPENAI_API_KEY,
        apolloApiKey: c.env.APOLLO_API_KEY,
      },
    });

    const now = new Date().toISOString();
    const uniqueSuffix = Math.random().toString(36).substring(2, 8);
    const signalId = `sig_co_${Date.now()}_${uniqueSuffix}`;
    const draftId = `dr_co_${Date.now()}_${uniqueSuffix}`;

    const primarySourceUrl =
      scouted.bestReason.sourceUrl ||
      (scouted.companyDomain ? `https://${scouted.companyDomain}` : `manual://company/${signalId}`);

    const sourceExcerptsList = scouted.reasons.map((r) => ({
      quote: r.verbatimQuote || r.summary || r.headline,
      context: `${r.channelLabel} — ${r.sourceLabel}${r.sourceUrl ? ` (${r.sourceUrl})` : ''}`,
    }));

    await db.insert(schema.signals).values({
      id: signalId,
      userId: user.id,
      campaignId: activeCampaign?.id || null,
      parentSignalId: null,
      title: scouted.signalTitle,
      sourceUrl: primarySourceUrl,
      publishedAt: scouted.bestReason.publishedAt || now,
      companyName: scouted.companyName,
      signalType: scouted.signalType,
      industryTags: JSON.stringify(scouted.industryTags),
      summaryBullets: JSON.stringify(scouted.summaryBullets),
      articleSummary: scouted.articleSummary,
      sourceExcerpts: sourceExcerptsList.length > 0 ? JSON.stringify(sourceExcerptsList) : null,
      sourceSnapshot: scouted.sourceSnapshot || null,
      fitScore: scouted.fitScore,
      whyMatched: scouted.whyMatched,
      triggerSentence: scouted.triggerSentence,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    });

    let primaryContactId: string | null = null;
    if (scouted.contacts.length > 0) {
      for (const [position, contact] of scouted.contacts.entries()) {
        const contactId = `ct_co_${Date.now()}_${uniqueSuffix}_${position}`;
        if (position === 0) primaryContactId = contactId;
        await db.insert(schema.contacts).values({
          id: contactId,
          signalId,
          name: contact.name || '',
          title: contact.title || '',
          email: contact.email || null,
          linkedinUrl: contact.linkedinUrl || null,
          avatarUrl: contact.avatarUrl || null,
          company: contact.company || scouted.companyName,
          companyDomain: contact.companyDomain || scouted.companyDomain || null,
          source: contact.source,
          createdAt: now,
          updatedAt: now,
        });
      }
    } else {
      primaryContactId = `ct_co_${Date.now()}_${uniqueSuffix}_0`;
      await db.insert(schema.contacts).values({
        id: primaryContactId,
        signalId,
        name: 'Primary Decision Maker',
        title: buyerRoles[0] || 'Leadership',
        email: null,
        linkedinUrl: null,
        avatarUrl: null,
        company: scouted.companyName,
        companyDomain: scouted.companyDomain || null,
        source: 'company',
        createdAt: now,
        updatedAt: now,
      });
    }

    if (primaryContactId && scouted.draft.body) {
      await db.insert(schema.outreachDrafts).values({
        id: draftId,
        signalId,
        contactId: primaryContactId,
        subject: scouted.draft.subject,
        body: scouted.draft.body,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      });
    }

    const totalHits = scouted.channelsChecked.reduce((sum, ch) => sum + ch.foundCount, 0);
    return c.json({
      success: true,
      signalId,
      campaignId: activeCampaign?.id || null,
      campaignName: activeCampaign?.name || null,
      companyName: scouted.companyName,
      companyDomain: scouted.companyDomain,
      resolvedIndustry: scouted.resolvedIndustry,
      signalTitle: scouted.signalTitle,
      signalType: scouted.signalType,
      fitScore: scouted.fitScore,
      bestReason: scouted.bestReason,
      reasons: scouted.reasons,
      channelsChecked: scouted.channelsChecked,
      contacts: scouted.contacts.map((ct) => ({
        name: ct.name,
        title: ct.title,
        email: ct.email || null,
        linkedinUrl: ct.linkedinUrl || null,
      })),
      draft: scouted.draft,
      message:
        totalHits > 0
          ? `Found ${totalHits} outreach trigger${totalHits === 1 ? '' : 's'} for ${scouted.companyName} and added to your deck.`
          : `Added ${scouted.companyName} to your deck with a direct outreach angle.`,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[ScoutCompany] unhandled error:', message, err);
    return c.json({ success: false, error: message, message }, 500);
  }
});

// POST /api/signals/enrich-missing - Discover contacts & verified emails for queued leads missing them
signalsRouter.post('/enrich-missing', async (c) => {
  if (!c.env?.DB) {
    return c.json({ success: false, error: 'DB binding missing' }, 500);
  }
  const db = getDb(c.env.DB);
  const user = await getSessionUser(c);
  if (!user) return authenticationRequired(c);

  let body: { campaignId?: string; signalIds?: string[] } = {};
  try {
    body = await c.req.json();
  } catch {
    body = {};
  }

  const targetCampaignId = (body.campaignId || '').trim() || undefined;
  const queuedSignals = await db.query.signals.findMany({
    where: and(
      eq(schema.signals.userId, user.id),
      eq(schema.signals.status, 'queued'),
      ...(targetCampaignId ? [eq(schema.signals.campaignId, targetCampaignId)] : [])
    ),
    orderBy: [desc(schema.signals.createdAt)],
    limit: 100,
    with: {
      contacts: true,
    },
  });

  const allowedIds = body.signalIds?.length ? new Set(body.signalIds) : null;
  const missingSignals = queuedSignals.filter((sig) => {
    if (allowedIds && !allowedIds.has(sig.id)) return false;
    const contacts = sig.contacts || [];
    const hasEmail = contacts.some((ct) => Boolean((ct.email || '').trim()));
    return !hasEmail;
  });

  if (missingSignals.length === 0) {
    return c.json({
      success: true,
      totalCount: 0,
      message: 'All queued leads already have contacts and emails.',
    });
  }

  const asList = (value?: string | null): string[] => {
    if (!value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  };

  const activeCampaign = targetCampaignId
    ? await db.query.campaigns.findFirst({
        where: and(eq(schema.campaigns.id, targetCampaignId), eq(schema.campaigns.userId, user.id)),
      })
    : null;
  const target = activeCampaign || user;

  const ctx: ManualMultiContext = {
    publisher: 'Article',
    userOrganization: activeCampaign?.organization || user.organization || user.legalBusinessName || undefined,
    userServices: asList(target.servicesOffered || user.servicesOffered),
    valueProp: target.valueProp || user.valueProp || undefined,
    userMission: target.userMission || user.userMission || undefined,
    userIntent: target.userIntent || user.userIntent || 'sales_client_acquisition',
    city: target.city || user.city || undefined,
    buyerIndustries: asList(target.buyerIndustries),
    targetIndustries: asList(target.targetIndustries),
    buyerRoles: asList(target.buyerRoles),
  };

  const items: ManualMultiItem[] = missingSignals.map((sig) => {
    const existingContact = sig.contacts?.[0];
    let firstIndustry = '';
    try {
      const tags = JSON.parse(sig.industryTags || '[]');
      if (Array.isArray(tags) && typeof tags[0] === 'string') firstIndustry = tags[0];
    } catch {
      firstIndustry = '';
    }
    return {
      signalId: sig.id,
      companyName: sig.companyName,
      companyDomain: existingContact?.companyDomain || '',
      industry: firstIndustry,
      triggerSummary: sig.triggerSentence || sig.articleSummary || sig.whyMatched || sig.title,
      signalType: sig.signalType || 'Manual Prospect',
      decisionMakerName: existingContact?.name || undefined,
      decisionMakerRole: existingContact?.title || undefined,
    };
  });

  const initialBatch = Math.min(2, items.length);
  let foundContacts = 0;
  let foundEmails = 0;
  for (let i = 0; i < initialBatch; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, 150));
    const stats = await enrichManualProspectItem(db, c.env, user, ctx, items[i]);
    if (stats.foundContact) foundContacts += 1;
    if (stats.foundEmail) foundEmails += 1;
  }

  if (items.length > initialBatch) {
    const now = new Date().toISOString();
    const jobId = `scout_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const msg = `Discovering contacts & emails (${initialBatch}/${items.length} — ${foundEmails} emails found)...`;
    await db.insert(schema.scoutJobs).values({
      id: jobId,
      userId: user.id,
      campaignId: targetCampaignId || null,
      status: 'running',
      stage: 'enriching',
      progress: Math.round((initialBatch / items.length) * 90),
      message: msg,
      stateJson: JSON.stringify({
        mode: 'manual_multi',
        nextIndex: initialBatch,
        foundContacts,
        foundEmails,
        items,
        context: ctx,
      }),
      createdAt: now,
      updatedAt: now,
    });
    return c.json({
      success: true,
      async: true,
      jobId,
      totalCount: items.length,
      message: msg,
    });
  }

  return c.json({
    success: true,
    totalCount: items.length,
    foundContacts,
    foundEmails,
    message: `Contact discovery complete: found ${foundContacts} contact${foundContacts === 1 ? '' : 's'} (${foundEmails} verified email${foundEmails === 1 ? '' : 's'}) across ${items.length} lead${items.length === 1 ? '' : 's'}.`,
  });
});
