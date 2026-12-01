import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { relations } from 'drizzle-orm';

/**
 * Users Table
 * Tracks account operator, GoHighLevel subaccount mapping, credits, and gamification metrics
 */
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull().default('Operator'),
  role: text('role').notNull().default('user'),
  organization: text('organization'),
  passwordHash: text('password_hash'),
  googleId: text('google_id'),
  avatarUrl: text('avatar_url'),
  ghlSubaccountId: text('ghl_subaccount_id'),
  ghlApiKey: text('ghl_api_key'),
  creditBalance: integer('credit_balance').notNull().default(500),
  streakCount: integer('streak_count').notNull().default(0),
  totalPoints: integer('total_points').notNull().default(0),
  activeCampaignId: text('active_campaign_id'),
  icpQuery: text('icp_query'),
  targetIndustries: text('target_industries'), // JSON array string e.g. ["B2B SaaS", "AI & Robotics"]
  targetTriggers: text('target_triggers'), // JSON array string e.g. ["Series A Funding", "Executive Hire"]
  targetRoles: text('target_roles'), // JSON array string e.g. ["CEO", "VP Sales"]
  targetLocation: text('target_location'),
  userIntent: text('user_intent'), // 'sales_client_acquisition' | 'job_seeking' | 'subcontractor_partners' | 'investing' | 'general'
  userMission: text('user_mission'), // Free-form statement of what they sell or what opportunity they seek
  valueProp: text('value_prop'),
  companyDescription: text('company_description'), // Detailed company / bio overview
  servicesOffered: text('services_offered'), // JSON array string e.g. ["Subcontractor Bidding", "Roofing Inspections"]
  productsOffered: text('products_offered'), // JSON array string e.g. ["Commercial Membranes", "Triage Software"]
  website: text('website'), // Company website e.g. https://example.com
  legalBusinessName: text('legal_business_name'),
  phone: text('phone'),
  streetAddress: text('street_address'),
  city: text('city'),
  state: text('state'),
  postalCode: text('postal_code'),
  country: text('country').default('CA'),
  timezone: text('timezone').default('America/Vancouver'),
  onboardingCompleted: integer('onboarding_completed', { mode: 'boolean' }).notNull().default(false),
  buyerIndustries: text('buyer_industries'),
  buyerRoles: text('buyer_roles'),
  buyerCompanySize: text('buyer_company_size'),
  customerModel: text('customer_model'),
  serviceArea: text('service_area', { enum: ['local', 'national'] }).notNull().default('local'),
  allowNationalSearch: integer('allow_national_search', { mode: 'boolean' }).notNull().default(false),
  ingestToken: text('ingest_token'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Campaigns Table
 * User-configured signal intelligence and outreach campaigns with dedicated targeting criteria
 */
export const campaigns = sqliteTable('campaigns', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  targetLocation: text('target_location'),
  userIntent: text('user_intent').default('sales_client_acquisition'),
  userMission: text('user_mission'),
  targetIndustries: text('target_industries'), // JSON array string
  targetTriggers: text('target_triggers'), // JSON array string
  targetRoles: text('target_roles'), // JSON array string
  valueProp: text('value_prop'),
  companyDescription: text('company_description'),
  organization: text('organization'),
  servicesOffered: text('services_offered'),
  productsOffered: text('products_offered'),
  website: text('website'),
  legalBusinessName: text('legal_business_name'),
  phone: text('phone'),
  streetAddress: text('street_address'),
  city: text('city'),
  state: text('state'),
  postalCode: text('postal_code'),
  country: text('country').default('CA'),
  timezone: text('timezone').default('America/Vancouver'),
  icpQuery: text('icp_query'),
  buyerIndustries: text('buyer_industries'),
  buyerRoles: text('buyer_roles'),
  buyerCompanySize: text('buyer_company_size'),
  customerModel: text('customer_model'),
  serviceArea: text('service_area', { enum: ['local', 'national'] }).notNull().default('local'),
  allowNationalSearch: integer('allow_national_search', { mode: 'boolean' }).notNull().default(false),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['active', 'archived'] }).notNull().default('active'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Campaign Queries Table
 * Tracks adaptive multi-query candidates and their per-query relevance & conversion hit rates
 */
export const campaignQueries = sqliteTable('campaign_queries', {
  id: text('id').primaryKey(),
  campaignId: text('campaign_id')
    .notNull()
    .references(() => campaigns.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  queryText: text('query_text').notNull(),
  tier: text('tier', { enum: ['specific', 'broad', 'variant', 'manual'] }).notNull().default('specific'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['active', 'retired'] }).notNull().default('active'),
  runs: integer('runs').notNull().default(0),
  articlesReturned: integer('articles_returned').notNull().default(0),
  relevantCount: integer('relevant_count').notNull().default(0),
  savedCount: integer('saved_count').notNull().default(0),
  rejectedCount: integer('rejected_count').notNull().default(0),
  lastRunAt: text('last_run_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Scout Jobs Table
 * Persists async background scout state in D1 so multi-step scouts survive isolate boundaries and 30s Worker limits
 */
export const scoutJobs = sqliteTable('scout_jobs', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  campaignId: text('campaign_id'),
  status: text('status', { enum: ['running', 'completed', 'failed'] }).notNull().default('running'),
  stage: text('stage').notNull().default('searching'),
  message: text('message').notNull().default('Searching Google News...'),
  progress: integer('progress').notNull().default(10),
  limitCount: integer('limit_count').notNull().default(3),
  stateJson: text('state_json'),
  resultJson: text('result_json'),
  error: text('error'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * User Sessions Table
 * Active authenticated login sessions (cookie or bearer token)
 */
export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * Credit Transactions Table
 * Audit ledger for credit expenditures, lead approvals, and replenishments
 */
export const creditTransactions = sqliteTable('credit_transactions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  amount: integer('amount').notNull(), // e.g. -10
  balanceAfter: integer('balance_after').notNull(),
  type: text('type').notNull(), // 'lead_approval', 'bonus', 'replenish'
  referenceId: text('reference_id'), // e.g. signalId
  description: text('description').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * Signals Table
 * Ingested market triggers, funding, hiring, or expansion signals
 */
export const signals = sqliteTable('signals', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
  parentSignalId: text('parent_signal_id'),
  title: text('title').notNull(),
  sourceUrl: text('source_url').notNull(),
  publishedAt: text('published_at').notNull(),
  summaryBullets: text('summary_bullets').notNull(), // JSON array string e.g. ["point 1", "point 2", "point 3"]
  articleSummary: text('article_summary'),
  sourceExcerpts: text('source_excerpts'), // JSON array of { quote: string, context: string }
  sourceSnapshot: text('source_snapshot'), // Clean, truncated Firecrawl markdown up to 6,000 chars
  companyName: text('company_name').notNull(),
  signalType: text('signal_type').notNull(),
  industryTags: text('industry_tags'), // JSON array string e.g. ["Fintech", "Series A"]
  fitScore: integer('fit_score'),
  whyMatched: text('why_matched'),
  queryId: text('query_id'),
  triggerSentence: text('trigger_sentence'),
  status: text('status', { enum: ['queued', 'approved', 'dismissed'] }).notNull().default('queued'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Related Entities Table
 * Discovered competitor peers and alternative internal decision-makers for knowledge graph branching
 */
export const relatedEntities = sqliteTable('related_entities', {
  id: text('id').primaryKey(),
  signalId: text('signal_id')
    .notNull()
    .references(() => signals.id, { onDelete: 'cascade' }),
  entityType: text('entity_type', { enum: ['competitor', 'internal_peer'] }).notNull(),
  name: text('name').notNull(),
  domain: text('domain'),
  reason: text('reason').notNull(),
  status: text('status', { enum: ['unexplored', 'explored'] }).notNull().default('unexplored'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Contacts Table
 * Extracted decision-maker profile corresponding to an ingested signal
 */
export const contacts = sqliteTable('contacts', {
  id: text('id').primaryKey(),
  signalId: text('signal_id')
    .notNull()
    .references(() => signals.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  title: text('title').notNull(),
  email: text('email'),
  linkedinUrl: text('linkedin_url'),
  avatarUrl: text('avatar_url'),
  ghlContactId: text('ghl_contact_id'),
  /** Employer of this contact. May differ from the signal company for related/lookalike contacts. */
  company: text('company'),
  companyDomain: text('company_domain'),
  /**
   * How the contact was found: named in the article, looked up at the article company,
   * at an Apollo lookalike of that company, or at a related company matching the buyer profile.
   */
  source: text('source', { enum: ['article', 'company', 'lookalike', 'related'] }).notNull().default('article'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Outreach Drafts Table
 * Pre-composed outreach pitch tailored to the specific signal and contact
 */
export const outreachDrafts = sqliteTable('outreach_drafts', {
  id: text('id').primaryKey(),
  signalId: text('signal_id')
    .notNull()
    .references(() => signals.id, { onDelete: 'cascade' }),
  contactId: text('contact_id')
    .notNull()
    .references(() => contacts.id, { onDelete: 'cascade' }),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  status: text('status', { enum: ['draft', 'queued', 'sent'] }).notNull().default('draft'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * GoHighLevel OAuth 2.0 Authorization States
 * Ephemeral cryptographically random state tokens for CSRF protection during OAuth code flow
 */
export const ghlOauthStates = sqliteTable('ghl_oauth_states', {
  state: text('state').primaryKey(),
  userId: text('user_id').notNull(),
  creatorId: text('creator_id'),
  userEmail: text('user_email').notNull(),
  redirectAfter: text('redirect_after'),
  expiresAt: integer('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * GoHighLevel OAuth 2.0 Connections & Auto-Provisioned Credentials
 * Stores encrypted access and refresh tokens, scopes, subaccount IDs,
 * and auto-provisioned HighLevel Sub-Account admin login credentials
 */
export const ghlOauthConnections = sqliteTable('ghl_oauth_connections', {
  userId: text('user_id').primaryKey(),
  creatorId: text('creator_id'),
  locationId: text('location_id').notNull(),
  companyId: text('company_id'),
  userType: text('user_type').default('Location'),
  scope: text('scope'),
  accessTokenEnc: text('access_token_enc'),
  refreshTokenEnc: text('refresh_token_enc'),
  expiresAt: integer('expires_at'),
  connectedByEmail: text('connected_by_email'),
  subaccountUserId: text('subaccount_user_id'),
  subaccountLoginEmail: text('subaccount_login_email'),
  subaccountTempPasswordEnc: text('subaccount_temp_password_enc'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Gmail OAuth 2.0 Authorization States
 * Ephemeral cryptographically random state tokens for CSRF protection during Gmail OAuth code flow
 */
export const gmailOauthStates = sqliteTable('gmail_oauth_states', {
  state: text('state').primaryKey(),
  userId: text('user_id').notNull(),
  redirectAfter: text('redirect_after'),
  expiresAt: integer('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * Gmail OAuth 2.0 Connections
 * Stores encrypted Google OAuth access and refresh tokens for sending emails via Gmail API
 */
export const gmailOauthConnections = sqliteTable('gmail_oauth_connections', {
  userId: text('user_id').primaryKey(),
  gmailEmail: text('gmail_email').notNull(),
  scope: text('scope'),
  accessTokenEnc: text('access_token_enc'),
  refreshTokenEnc: text('refresh_token_enc'),
  expiresAt: integer('expires_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Research Briefs Table
 * Source-verified, credit-gated organization teardowns separating verified facts from inferred opportunities
 */
export const researchBriefs = sqliteTable('research_briefs', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  organizationName: text('organization_name').notNull(),
  companyDomain: text('company_domain'),
  signalId: text('signal_id').references(() => signals.id, { onDelete: 'set null' }),
  briefTitle: text('brief_title').notNull(),
  verifiedFacts: text('verified_facts').notNull(), // JSON array of { statement, sourceUrl, sourceLabel, sourceDate, verbatimQuote }
  inferredOpportunities: text('inferred_opportunities').notNull(), // JSON array of { area, rationale, confidence: 'high' | 'medium' }
  investigationQuestions: text('investigation_questions').notNull(), // JSON array of strings
  verificationLog: text('verification_log'), // JSON summary of claims checked/corrected by Pass 2
  createdAt: text('created_at').notNull(),
});

/**
 * MCP OAuth 2.1 Dynamic Clients (RFC 7591)
 */
export const mcpOauthClients = sqliteTable('mcp_oauth_clients', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().unique(),
  clientSecretHash: text('client_secret_hash'),
  clientName: text('client_name').notNull(),
  redirectUrisJson: text('redirect_uris_json').notNull(),
  tokenEndpointAuthMethod: text('token_endpoint_auth_method').notNull().default('none'),
  createdAt: integer('created_at').notNull(),
});

/**
 * MCP OAuth 2.1 Authorization Codes (PKCE S256)
 */
export const mcpOauthCodes = sqliteTable('mcp_oauth_codes', {
  id: text('id').primaryKey(),
  codeHash: text('code_hash').notNull().unique(),
  clientId: text('client_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  scope: text('scope').notNull().default(''),
  codeChallenge: text('code_challenge').notNull(),
  codeChallengeMethod: text('code_challenge_method').notNull().default('S256'),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
  createdAt: integer('created_at').notNull(),
});

/**
 * MCP OAuth 2.1 Access Tokens (SHA-256 hashed)
 */
export const mcpOauthTokens = sqliteTable('mcp_oauth_tokens', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  clientId: text('client_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  scope: text('scope').notNull().default(''),
  expiresAt: integer('expires_at').notNull(),
  revokedAt: integer('revoked_at'),
  lastUsedAt: integer('last_used_at'),
  createdAt: integer('created_at').notNull(),
});

/**
 * MCP OAuth 2.1 Refresh Tokens (SHA-256 hashed, rotated on use)
 */
export const mcpOauthRefreshTokens = sqliteTable('mcp_oauth_refresh_tokens', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  clientId: text('client_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  scope: text('scope').notNull().default(''),
  expiresAt: integer('expires_at').notNull(),
  revokedAt: integer('revoked_at'),
  createdAt: integer('created_at').notNull(),
});

/**
 * Drizzle ORM Relations
 */
export const usersRelations = relations(users, ({ many, one }) => ({
  creditTransactions: many(creditTransactions),
  sessions: many(sessions),
  signals: many(signals),
  campaigns: many(campaigns),
  researchBriefs: many(researchBriefs),
  activeCampaign: one(campaigns, {
    fields: [users.activeCampaignId],
    references: [campaigns.id],
  }),
}));

export const campaignsRelations = relations(campaigns, ({ one, many }) => ({
  user: one(users, {
    fields: [campaigns.userId],
    references: [users.id],
  }),
  signals: many(signals),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const creditTransactionsRelations = relations(creditTransactions, ({ one }) => ({
  user: one(users, {
    fields: [creditTransactions.userId],
    references: [users.id],
  }),
}));

export const signalsRelations = relations(signals, ({ one, many }) => ({
  user: one(users, {
    fields: [signals.userId],
    references: [users.id],
  }),
  campaign: one(campaigns, {
    fields: [signals.campaignId],
    references: [campaigns.id],
  }),
  contacts: many(contacts),
  outreachDrafts: many(outreachDrafts),
  relatedEntities: many(relatedEntities),
  researchBriefs: many(researchBriefs),
  parentSignal: one(signals, {
    fields: [signals.parentSignalId],
    references: [signals.id],
    relationName: 'signalBranches',
  }),
  childBranches: many(signals, {
    relationName: 'signalBranches',
  }),
}));

export const relatedEntitiesRelations = relations(relatedEntities, ({ one }) => ({
  signal: one(signals, {
    fields: [relatedEntities.signalId],
    references: [signals.id],
  }),
}));

export const contactsRelations = relations(contacts, ({ one, many }) => ({
  signal: one(signals, {
    fields: [contacts.signalId],
    references: [signals.id],
  }),
  outreachDrafts: many(outreachDrafts),
}));

export const outreachDraftsRelations = relations(outreachDrafts, ({ one }) => ({
  signal: one(signals, {
    fields: [outreachDrafts.signalId],
    references: [signals.id],
  }),
  contact: one(contacts, {
    fields: [outreachDrafts.contactId],
    references: [contacts.id],
  }),
}));

export const ghlOauthConnectionsRelations = relations(ghlOauthConnections, ({ one }) => ({
  user: one(users, {
    fields: [ghlOauthConnections.userId],
    references: [users.id],
  }),
}));

export const gmailOauthConnectionsRelations = relations(gmailOauthConnections, ({ one }) => ({
  user: one(users, {
    fields: [gmailOauthConnections.userId],
    references: [users.id],
  }),
}));

export const researchBriefsRelations = relations(researchBriefs, ({ one }) => ({
  user: one(users, {
    fields: [researchBriefs.userId],
    references: [users.id],
  }),
  signal: one(signals, {
    fields: [researchBriefs.signalId],
    references: [signals.id],
  }),
}));

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export type Campaign = typeof campaigns.$inferSelect;
export type InsertCampaign = typeof campaigns.$inferInsert;

export type Session = typeof sessions.$inferSelect;
export type InsertSession = typeof sessions.$inferInsert;

export type CreditTransaction = typeof creditTransactions.$inferSelect;
export type InsertCreditTransaction = typeof creditTransactions.$inferInsert;

export type Signal = typeof signals.$inferSelect;
export type InsertSignal = typeof signals.$inferInsert;

export type RelatedEntity = typeof relatedEntities.$inferSelect;
export type InsertRelatedEntity = typeof relatedEntities.$inferInsert;

export type Contact = typeof contacts.$inferSelect;
export type InsertContact = typeof contacts.$inferInsert;

export type OutreachDraft = typeof outreachDrafts.$inferSelect;
export type InsertOutreachDraft = typeof outreachDrafts.$inferInsert;

export type GhlOauthState = typeof ghlOauthStates.$inferSelect;
export type InsertGhlOauthState = typeof ghlOauthStates.$inferInsert;

export type GhlOauthConnection = typeof ghlOauthConnections.$inferSelect;
export type InsertGhlOauthConnection = typeof ghlOauthConnections.$inferInsert;

export type GmailOauthState = typeof gmailOauthStates.$inferSelect;
export type InsertGmailOauthState = typeof gmailOauthStates.$inferInsert;

export type GmailOauthConnection = typeof gmailOauthConnections.$inferSelect;
export type InsertGmailOauthConnection = typeof gmailOauthConnections.$inferInsert;

export type ResearchBrief = typeof researchBriefs.$inferSelect;
export type InsertResearchBrief = typeof researchBriefs.$inferInsert;
