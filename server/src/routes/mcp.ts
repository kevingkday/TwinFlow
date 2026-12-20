import { Hono, type Context } from 'hono';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Bindings, Database } from '../db';
import { getDb, schema } from '../db';
import { getSessionUser } from './auth';
import { sha256Hex } from './mcpOAuth';
import { getUserProfileData, updateUserProfileAndCampaign } from './user';
import { listUserCampaigns, activateCampaignForUser } from './campaigns';
import {
  getQueuedLeadDeckForUser,
  ingestManualArticleForUser,
  triageSignalForUser,
  runSynchronousScoutForUser,
} from './signals';
import { generateOrGetResearchBriefForUser } from './contacts';
import {
  getUserSocialAccounts,
  generateAnnouncementDraft,
  publishAnnouncementForUser,
} from './social';
import {
  APPROVAL_CREDIT_COST,
  RESEARCH_BRIEF_CREDIT_COST,
  SCOUT_RUN_CREDIT_COST,
} from '../services/credits';

export const mcpRouter = new Hono<{ Bindings: Bindings }>();

const BANNED_OUTREACH_BUZZWORDS = [
  'synergy',
  'game-changer',
  'delighted',
  'streamlining',
  'frictionless',
  'hyper-tailored',
  'leverage',
  'exponential',
  "in today's fast-paced environment",
  'supercharge',
  'unleash',
  'triage deck',
];

function jsonRpcError(
  code: number,
  message: string,
  status: 401 | 500 = 401,
  extraHeaders?: Record<string, string>
) {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      error: { code, message },
      id: null,
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
        ...extraHeaders,
      },
    }
  );
}

/**
 * Authenticates an MCP request using:
 * 1. `Authorization: Bearer <token>` (OAuth 2.1 access token, personal `ingestToken`, or session token)
 * 2. `x-api-key: <token>`
 * 3. `?token=<token>` query parameter
 */
async function authenticateMcpRequest(
  c: Context<{ Bindings: Bindings }>
): Promise<typeof schema.users.$inferSelect | null> {
  if (!c.env?.DB) return null;
  const db = getDb(c.env.DB);

  const authHeader = c.req.header('Authorization') || '';
  let token = '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  }
  if (!token) {
    token = (c.req.header('x-api-key') || '').trim();
  }
  if (!token) {
    token = (c.req.query('token') || '').trim();
  }

  if (token) {
    // 1. Check OAuth 2.1 access tokens (hashed in mcp_oauth_tokens)
    if (token.startsWith('tf_oauth_')) {
      const tokenHash = await sha256Hex(token);
      const oauthToken = await db.query.mcpOauthTokens.findFirst({
        where: eq(schema.mcpOauthTokens.tokenHash, tokenHash),
      });
      const nowMs = Date.now();
      if (oauthToken && oauthToken.revokedAt === null && oauthToken.expiresAt > nowMs) {
        const oauthUser = await db.query.users.findFirst({
          where: eq(schema.users.id, oauthToken.userId),
        });
        if (oauthUser) {
          await db
            .update(schema.mcpOauthTokens)
            .set({ lastUsedAt: nowMs })
            .where(eq(schema.mcpOauthTokens.id, oauthToken.id));
          return oauthUser;
        }
      }
      return null;
    }

    // 2. Check personal TwinFlow ingestToken
    const byIngestToken = await db.query.users.findFirst({
      where: eq(schema.users.ingestToken, token),
    });
    if (byIngestToken) return byIngestToken;

    // 3. Fall back to direct session token lookup
    const session = await db.query.sessions.findFirst({
      where: eq(schema.sessions.id, token),
    });
    if (session && session.expiresAt > new Date().toISOString()) {
      const sessionUser = await db.query.users.findFirst({
        where: eq(schema.users.id, session.userId),
      });
      if (sessionUser) return sessionUser;
    }
  }

  // Final fallback to standard session resolution (Bearer / x-session-token / cookie)
  return getSessionUser(c);
}

/**
 * Enforces TwinFlow's strict 2-sentence plain-spoken outreach rule on custom drafts.
 */
export function validateTwoSentenceOutreach(
  customSubject?: string,
  customBody?: string
): { valid: true } | { valid: false; error: string } {
  if (customSubject !== undefined) {
    const trimmedSubject = customSubject.trim();
    if (!trimmedSubject) {
      return { valid: false, error: 'customSubject cannot be empty.' };
    }
    const wordCount = trimmedSubject.split(/\s+/).filter(Boolean).length;
    if (wordCount > 10 || trimmedSubject.length > 80) {
      return {
        valid: false,
        error:
          'customSubject violates TwinFlow plain-spoken outreach rules: keep it simple, casual, and concise (under 10 words / 80 characters).',
      };
    }
  }

  if (customBody !== undefined) {
    const normalized = customBody.replace(/\r\n/g, '\n').trim();
    if (!normalized) {
      return { valid: false, error: 'customBody cannot be empty.' };
    }

    const lower = normalized.toLowerCase();
    const matchedBuzzword = BANNED_OUTREACH_BUZZWORDS.find((word) => lower.includes(word));
    if (matchedBuzzword) {
      return {
        valid: false,
        error: `customBody violates TwinFlow plain-spoken outreach rules: avoid AI buzzwords/fluff ("${matchedBuzzword}").`,
      };
    }

    // Strip optional greeting paragraph and sign-off paragraph
    const paragraphs = normalized
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);

    const coreParagraphs = paragraphs.filter((p, idx) => {
      if (idx === 0 && /^(hi|hey|hello|dear)\b/i.test(p) && p.length < 60 && !/[.?!]/.test(p)) {
        return false;
      }
      if (
        idx === paragraphs.length - 1 &&
        /^(best|thanks|thank you|regards|cheers|warmly|sincerely)\b/i.test(p) &&
        p.length < 100
      ) {
        return false;
      }
      return true;
    });

    if (coreParagraphs.length === 0) {
      return { valid: false, error: 'customBody must include a 1-2 sentence message body.' };
    }
    if (coreParagraphs.length > 1) {
      return {
        valid: false,
        error:
          'customBody violates TwinFlow strict 2-sentence outreach rule: do not use multi-paragraph AI fluff. Keep the core message to a single paragraph of at most 2 plain-spoken sentences.',
      };
    }

    const coreText = coreParagraphs[0].replace(/\s+/g, ' ').trim();
    // Ignore common abbreviations when counting sentences
    const sanitizedForSentenceCount = coreText.replace(
      /\b(Mr|Mrs|Ms|Dr|Inc|Ltd|Corp|Co|Jr|Sr|St|vs|e\.g|i\.e)\./gi,
      '$1'
    );
    const sentences = sanitizedForSentenceCount
      .split(/[.!?]+(?:\s+|$)/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (sentences.length > 2) {
      return {
        valid: false,
        error: `customBody violates TwinFlow strict 2-sentence outreach rule (found ${sentences.length} sentences). Rewrite to literally 2 plain-spoken sentences: (1) acknowledge the news/trigger, (2) ask directly to connect.`,
      };
    }
  }

  return { valid: true };
}

function toolJson(data: unknown, isError = false) {
  return {
    ...(isError ? { isError: true } : {}),
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function createTwinFlowMcpServer(
  db: Database,
  env: Bindings,
  user: typeof schema.users.$inferSelect
): McpServer {
  const server = new McpServer({
    name: 'twinflow',
    version: '1.0.0',
  });

  // 1. get_profile_and_campaigns (Read-only)
  server.registerTool(
    'get_profile_and_campaigns',
    {
      title: 'Get Profile and Campaigns',
      description:
        "Returns the authenticated TwinFlow user's profile (name, organization, services/products offered, credit balance, GoHighLevel and Gmail connection status), active campaign details, and list of all active campaigns.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async () => {
      const freshUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;
      const profileData = await getUserProfileData(db, freshUser, env);
      const { activeCampaignId, campaigns } = await listUserCampaigns(db, freshUser);
      const activeCampaign = campaigns.find((cmp) => cmp.id === activeCampaignId) || null;

      return toolJson({
        profile: {
          id: profileData.id,
          email: profileData.email,
          name: profileData.name,
          organization: profileData.organization,
          website: profileData.website,
          companyDescription: profileData.companyDescription,
          servicesOffered: profileData.servicesOffered,
          productsOffered: profileData.productsOffered,
          creditBalance: profileData.creditBalance,
          streakCount: profileData.streakCount,
          totalPoints: profileData.totalPoints,
          isGhlConnected: profileData.isGhlConnected,
          isGmailConnected: profileData.isGmailConnected,
        },
        activeCampaignId,
        activeCampaign,
        campaigns,
      });
    }
  );

  // 2. update_profile_or_campaign
  server.registerTool(
    'update_profile_or_campaign',
    {
      title: 'Update Profile or Campaign',
      description:
        "Updates the user's TwinFlow profile and active campaign (servicesOffered, productsOffered, companyDescription, organization, website) and/or switches the active campaign via activeCampaignId. Recalibrates the AI search radar when profile fields change.",
      inputSchema: {
        servicesOffered: z.array(z.string()).optional().describe('List of services your company offers'),
        productsOffered: z.array(z.string()).optional().describe('List of products your company offers'),
        companyDescription: z.string().optional().describe('Detailed overview of your company and value proposition'),
        organization: z.string().optional().describe('Company or organization name'),
        website: z.string().optional().describe('Company website URL'),
        activeCampaignId: z.string().optional().describe('Campaign ID to activate as the current active campaign'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    async (args) => {
      let currentUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;

      let activationMessage: string | undefined;
      if (args.activeCampaignId) {
        const activated = await activateCampaignForUser(db, env, currentUser, args.activeCampaignId);
        if (!activated.success) {
          return toolJson({ success: false, error: activated.error }, true);
        }
        currentUser = activated.updatedUserRow;
        activationMessage = activated.message;
      }

      const hasProfileUpdates =
        args.servicesOffered !== undefined ||
        args.productsOffered !== undefined ||
        args.companyDescription !== undefined ||
        args.organization !== undefined ||
        args.website !== undefined;

      let updateMessage: string | undefined;
      if (hasProfileUpdates) {
        const updated = await updateUserProfileAndCampaign(db, env, currentUser, {
          servicesOffered: args.servicesOffered,
          productsOffered: args.productsOffered,
          companyDescription: args.companyDescription,
          organization: args.organization,
          website: args.website,
        });
        currentUser = updated.updatedUserRow;
        updateMessage = updated.message;
      }

      const profile = await getUserProfileData(db, currentUser, env);
      const { activeCampaignId, campaigns } = await listUserCampaigns(db, currentUser);
      const activeCampaign = campaigns.find((cmp) => cmp.id === activeCampaignId) || null;

      return toolJson({
        success: true,
        message: [activationMessage, updateMessage].filter(Boolean).join(' ') || 'No changes requested.',
        profile: {
          name: profile.name,
          organization: profile.organization,
          website: profile.website,
          companyDescription: profile.companyDescription,
          servicesOffered: profile.servicesOffered,
          productsOffered: profile.productsOffered,
          creditBalance: profile.creditBalance,
          isGhlConnected: profile.isGhlConnected,
          isGmailConnected: profile.isGmailConnected,
        },
        activeCampaignId,
        activeCampaign,
      });
    }
  );

  // 3. get_lead_deck (Read-only)
  server.registerTool(
    'get_lead_deck',
    {
      title: 'Get Lead Deck',
      description:
        "Returns queued prospect signals in the authenticated user's Lead Deck (defaults to the active campaign, or pass campaignId to inspect a specific campaign such as 'Manual Leads'). Includes company info, fit score, article summary, primary decision-maker contact details, and current outreach draft.",
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .default(10)
          .describe('Maximum number of queued signals to return (default 10, max 25)'),
        campaignId: z
          .string()
          .optional()
          .describe('Optional campaign ID to inspect instead of the active campaign (e.g. the Manual Leads campaign ID)'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (args) => {
      const freshUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;
      const limit = Math.max(1, Math.min(args.limit ?? 10, 25));
      const targetCampaignId = args.campaignId?.trim() || freshUser.activeCampaignId;
      const deck = await getQueuedLeadDeckForUser(db, freshUser, {
        campaignId: targetCampaignId,
        limit,
      });

      const leads = deck.signals.map((sig) => ({
        id: sig.id,
        companyName: sig.companyName,
        title: sig.title,
        sourceUrl: sig.sourceUrl,
        fitScore: sig.fitScore,
        articleSummary: sig.articleSummary,
        summaryBullets: sig.summaryBullets,
        decisionMaker: sig.contact
          ? {
              name: sig.contact.name,
              title: sig.contact.title,
              email: sig.contact.email || null,
              linkedinUrl: sig.contact.linkedinUrl || null,
            }
          : null,
        outreachDraft: sig.outreachDraft
          ? {
              subject: sig.outreachDraft.subject,
              body: sig.outreachDraft.body,
            }
          : null,
      }));

      return toolJson({
        count: leads.length,
        approvedCount: deck.approvedCount,
        creditBalance: freshUser.creditBalance,
        campaignId: targetCampaignId || null,
        activeCampaignId: freshUser.activeCampaignId || null,
        signals: leads,
      });
    }
  );

  // 4. quick_add_prospect
  server.registerTool(
    'quick_add_prospect',
    {
      title: 'Quick Add Prospect',
      description:
        "Ingests a manual article URL or pasted text into TwinFlow. Crawls, enriches decision-makers, scores the lead (100), generates a 2-sentence outreach draft, and queues the prospect(s). If you already have the article text or if crawling a URL fails due to paywalls/bot-blocking, pass the article text in `text` alongside `url`. By default, files the lead into the user's dedicated 'Manual Leads' campaign so automated scout campaigns stay clean—do NOT ask the user which campaign to pick unless they mention one. Pass campaignId only if the user explicitly names a target campaign or the article clearly belongs to a specific campaign.",
      inputSchema: {
        url: z.string().url().optional().describe('Public article or news URL to crawl and ingest'),
        text: z.string().optional().describe('Raw article text, press release, or notes to ingest'),
        title: z.string().optional().describe('Optional headline or title for the prospect article'),
        campaignId: z
          .string()
          .optional()
          .describe("Optional campaign ID to attach this lead to. Omit to automatically file into the dedicated 'Manual Leads' campaign."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    async (args) => {
      const url = args.url?.trim();
      const text = args.text?.trim();
      const title = args.title?.trim();
      const campaignId = args.campaignId?.trim() || undefined;

      if (!url && !text) {
        return toolJson(
          { success: false, error: 'Provide at least "url" or "text" to add a prospect.' },
          true
        );
      }

      const freshUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;

      const result = await ingestManualArticleForUser(db, env, freshUser, {
        url,
        text,
        title,
        campaignId,
        sourceLabel: 'MCP Quick Add',
      });

      return toolJson(result, !result.success);
    }
  );

  // 5. triage_lead
  server.registerTool(
    'triage_lead',
    {
      title: 'Triage Lead',
      description: `Approves or passes a queued signal in the Lead Deck. Approving debits ${APPROVAL_CREDIT_COST} credits, saves the lead/contact locally to TwinFlow Contacts, optionally syncs the contact + intelligence note to GoHighLevel if connected, updates signal status, and awards XP. If customSubject or customBody is supplied, TwinFlow's strict 2-sentence plain-spoken outreach rule (no multi-paragraph AI fluff or buzzwords) is enforced.`,
      inputSchema: {
        signalId: z.string().min(1).describe('ID of the queued signal to approve or pass'),
        action: z.enum(['approve', 'pass']).describe('Whether to approve (sync to GoHighLevel) or pass (dismiss)'),
        customSubject: z
          .string()
          .optional()
          .describe('Optional concise, casual subject line (under 10 words)'),
        customBody: z
          .string()
          .optional()
          .describe('Optional custom outreach body (strictly 2 plain-spoken sentences, no multi-paragraph AI fluff)'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    async (args) => {
      const validation = validateTwoSentenceOutreach(args.customSubject, args.customBody);
      if (!validation.valid) {
        return toolJson({ success: false, error: validation.error }, true);
      }

      const freshUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;

      // If custom outreach copy was provided, verify ownership and update outreach_drafts first
      if (args.customSubject !== undefined || args.customBody !== undefined) {
        const ownedSignal = await db.query.signals.findFirst({
          where: and(
            eq(schema.signals.id, args.signalId),
            eq(schema.signals.userId, freshUser.id)
          ),
        });
        if (!ownedSignal) {
          return toolJson({ success: false, error: `Signal "${args.signalId}" not found.` }, true);
        }

        const draftUpdates: Partial<typeof schema.outreachDrafts.$inferInsert> = {
          updatedAt: new Date().toISOString(),
        };
        if (args.customSubject !== undefined) draftUpdates.subject = args.customSubject.trim();
        if (args.customBody !== undefined) draftUpdates.body = args.customBody.trim();

        await db
          .update(schema.outreachDrafts)
          .set(draftUpdates)
          .where(eq(schema.outreachDrafts.signalId, args.signalId));
      }

      const result = await triageSignalForUser(db, env, freshUser, {
        signalId: args.signalId,
        action: args.action,
        customSubject: args.customSubject?.trim(),
        customBody: args.customBody?.trim(),
      });

      if (!result.success) {
        return toolJson(result, true);
      }

      return toolJson(result);
    }
  );

  // 6. scout_signals
  server.registerTool(
    'scout_signals',
    {
      title: 'Scout Signals',
      description: `Runs a synchronous wide-net signal scout for the user's active campaign to discover, judge, enrich, and queue fresh B2B leads. NOTE: Consumes search/enrichment credits (${SCOUT_RUN_CREDIT_COST} credits charged when at least 1 new lead is ingested).`,
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Optional override search query; defaults to active campaign ICP queries'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .default(3)
          .describe('Maximum number of new signals to ingest (default 3, max 5)'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    async (args) => {
      const freshUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;
      const limit = Math.max(1, Math.min(args.limit ?? 3, 5));

      const result = await runSynchronousScoutForUser(db, env, freshUser, {
        query: args.query,
        limit,
      });

      if (!result.success) {
        return toolJson(result, true);
      }

      const t = result.telemetry as Record<string, unknown>;
      return toolJson({
        success: true,
        ingestedCount: result.ingestedCount,
        creditsDeducted: result.creditsDeducted,
        creditBalance: result.creditBalance,
        message: result.message,
        funnelCounts: {
          rawCount: Number(t.rawCount ?? 0),
          fetchedCount: Number(t.fetchedCount ?? 0),
          freshCount: Number(t.freshCount ?? t.triageInputCount ?? 0),
          sentToJevCount: Number(t.sentToJevCount ?? t.triageInputCount ?? 0),
          keptByJevCount: Number(t.keptByJevCount ?? 0),
          judgedCount: Number(t.judgedCount ?? 0),
          ingestedCount: Number(t.ingestedCount ?? result.ingestedCount),
        },
        signals: result.signals,
      });
    }
  );

  // 7. generate_research_brief
  server.registerTool(
    'generate_research_brief',
    {
      title: 'Generate Research Brief',
      description: `Returns an existing evidence-verified Research Brief for organizationName if already generated, or generates a new one (requires and deducts ${RESEARCH_BRIEF_CREDIT_COST} credits, awards +15 XP). Separates source-verified facts (with verbatim quotes and URLs) from inferred strategic opportunities and investigation questions.`,
      inputSchema: {
        organizationName: z.string().min(1).describe('Target company / organization name'),
        companyDomain: z.string().optional().describe('Optional company domain (e.g. acme.com)'),
        signalId: z.string().optional().describe('Optional TwinFlow signal ID associated with this organization'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    async (args) => {
      const freshUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;

      const result = await generateOrGetResearchBriefForUser(db, env, freshUser, {
        organizationName: args.organizationName,
        companyDomain: args.companyDomain,
        signalId: args.signalId,
        reuseExisting: true,
      });

      if (!result.success) {
        return toolJson(result, true);
      }

      return toolJson({
        success: true,
        cached: result.cached,
        creditsDeducted: result.creditsDeducted,
        creditBalance: result.creditBalance,
        totalPoints: result.totalPoints,
        brief: result.brief,
      });
    }
  );

  // 8. publish_company_news
  server.registerTool(
    'publish_company_news',
    {
      title: 'Publish Company News',
      description:
        "Generates a clean company announcement post and publishes it to the user's connected GoHighLevel Social Planner channels (filtering by platforms if provided), recording the broadcast in TwinFlow.",
      inputSchema: {
        headline: z.string().min(1).describe('Main headline or topic of the company announcement'),
        announcementDetails: z.string().min(1).describe('Key details, milestones, or bullet points to include'),
        platforms: z
          .array(z.string())
          .optional()
          .describe('Optional list of target platforms (e.g. ["linkedin", "facebook", "twitter", "google"]). Defaults to all connected channels.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    async (args) => {
      const freshUser =
        (await db.query.users.findFirst({ where: eq(schema.users.id, user.id) })) || user;

      const social = await getUserSocialAccounts(db, env, freshUser);
      const requestedPlatforms = (args.platforms || [])
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean);

      const matchedAccounts =
        requestedPlatforms.length > 0
          ? social.accounts.filter((acc) => {
              const accPlatform = (acc.platform || '').toLowerCase();
              const accName = (acc.name || '').toLowerCase();
              return requestedPlatforms.some(
                (req) =>
                  accPlatform === req ||
                  (req === 'x' && accPlatform === 'twitter') ||
                  (req === 'twitter' && accPlatform === 'x') ||
                  accPlatform.includes(req) ||
                  accName.includes(req)
              );
            })
          : social.accounts;

      if (matchedAccounts.length === 0) {
        return toolJson(
          {
            success: false,
            error:
              requestedPlatforms.length > 0
                ? `No connected GoHighLevel social accounts matched platforms: ${requestedPlatforms.join(', ')}.`
                : 'No connected GoHighLevel social accounts found. Connect social channels in GoHighLevel Social Planner first.',
            availableAccounts: social.accounts.map((a) => ({
              id: a.id,
              name: a.name,
              platform: a.platform,
            })),
          },
          true
        );
      }

      const draft = await generateAnnouncementDraft(env, freshUser, {
        topic: args.headline,
        keyPoints: args.announcementDetails,
        companyName: freshUser.organization || freshUser.name,
      });

      const published = await publishAnnouncementForUser(db, env, freshUser, {
        title: draft.headline || args.headline,
        summary: draft.summary || args.announcementDetails,
        accountIds: matchedAccounts.map((a) => a.id),
        companyName: freshUser.organization || freshUser.name,
      });

      if (!published.success) {
        return toolJson(published, true);
      }

      return toolJson({
        success: true,
        headline: draft.headline || args.headline,
        summary: draft.summary || args.announcementDetails,
        channelsPushed: published.channelsPushed,
        publishedAccounts: matchedAccounts.map((a) => ({
          id: a.id,
          name: a.name,
          platform: a.platform,
        })),
        ghlResult: published.ghlResult,
        signalId: published.signalId,
        message: published.message,
      });
    }
  );

  return server;
}

mcpRouter.options('/', () => {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Authorization, x-api-key, mcp-session-id, mcp-protocol-version, last-event-id',
      'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
    },
  });
});

mcpRouter.on(['GET', 'POST', 'DELETE'], '/', async (c) => {
  if (!c.env?.DB) {
    return jsonRpcError(-32603, 'Database binding unavailable', 500);
  }

  const user = await authenticateMcpRequest(c);
  if (!user) {
    const origin = new URL(c.req.url).origin;
    return jsonRpcError(
      -32001,
      'Unauthorized: sign in via OAuth or provide a valid TwinFlow Bearer token.',
      401,
      {
        'WWW-Authenticate': `Bearer realm="TwinFlow MCP", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      }
    );
  }

  const db = getDb(c.env.DB);
  const server = createTwinFlowMcpServer(db, c.env, user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    const res = await transport.handleRequest(c.req.raw);
    const headers = new Headers(res.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  } catch (err) {
    console.error('[MCP] Request error:', err);
    return jsonRpcError(
      -32603,
      err instanceof Error ? err.message : 'Internal MCP server error',
      500
    );
  } finally {
    await server.close().catch(() => {});
  }
});
