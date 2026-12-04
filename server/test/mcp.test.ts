import { describe, expect, it } from 'vitest';
import app from '../src/index';
import { createTestDatabase } from './d1';
import { validateTwoSentenceOutreach } from '../src/routes/mcp';
import { hashPassword } from '../src/services/auth';

const NOW = '2026-11-30T12:00:00.000Z';

function seedMcpFixtures() {
  const { sqlite, DB } = createTestDatabase();

  const insertUser = sqlite.prepare(
    `INSERT INTO users (
       id, email, name, role, organization, credit_balance, ingest_token,
       active_campaign_id, created_at, updated_at, onboarding_completed
     ) VALUES (?, ?, ?, 'user', ?, ?, ?, ?, ?, ?, 1)`
  );
  insertUser.run(
    'user_a',
    'alice@twinflow.test',
    'Alice Operator',
    'Apex Roofing',
    500,
    'tf_alice_secret_token_001',
    'camp_a',
    NOW,
    NOW
  );
  insertUser.run(
    'user_b',
    'bob@twinflow.test',
    'Bob Competitor',
    'Beta Builders',
    350,
    'tf_bob_secret_token_002',
    'camp_b',
    NOW,
    NOW
  );

  const insertCampaign = sqlite.prepare(
    `INSERT INTO campaigns (
       id, user_id, name, organization, status, is_default, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'active', 1, ?, ?)`
  );
  insertCampaign.run('camp_a', 'user_a', 'PNW Commercial Roofing', 'Apex Roofing', NOW, NOW);
  insertCampaign.run('camp_b', 'user_b', 'Texas Industrial', 'Beta Builders', NOW, NOW);

  const insertSignal = sqlite.prepare(
    `INSERT INTO signals (
       id, user_id, campaign_id, title, source_url, published_at, summary_bullets,
       article_summary, company_name, signal_type, fit_score, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  // User A queued signal (should be returned by get_lead_deck for User A)
  insertSignal.run(
    'sig_a_queued',
    'user_a',
    'camp_a',
    'Cascade Logistics breaks ground on 120k sq ft Seattle warehouse',
    'https://news.example.test/cascade-warehouse',
    NOW,
    JSON.stringify(['120k sq ft warehouse breaking ground in Q1', 'Needs commercial roof assembly']),
    'Cascade Logistics is constructing a 120,000 sq ft distribution hub in Seattle.',
    'Cascade Logistics',
    'Facility / Branch Opening',
    94,
    'queued',
    NOW,
    NOW
  );

  // User A already-approved signal (should NOT be returned by get_lead_deck)
  insertSignal.run(
    'sig_a_approved',
    'user_a',
    'camp_a',
    'Already Approved Lead',
    'https://news.example.test/already-approved',
    NOW,
    JSON.stringify(['Approved bullet']),
    'Approved summary',
    'Approved Corp',
    'Funding & Growth',
    88,
    'approved',
    NOW,
    NOW
  );

  // User B queued signal (must NEVER leak to User A)
  insertSignal.run(
    'sig_b_secret',
    'user_b',
    'camp_b',
    'Lone Star Manufacturing private expansion',
    'https://news.example.test/lone-star-secret',
    NOW,
    JSON.stringify(['Confidential Texas facility expansion']),
    'Lone Star Manufacturing is expanding in Austin.',
    'Lone Star Manufacturing',
    'Commercial Expansion',
    97,
    'queued',
    NOW,
    NOW
  );

  const insertContact = sqlite.prepare(
    `INSERT INTO contacts (
       id, signal_id, name, title, email, linkedin_url, company, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertContact.run(
    'ct_a_1',
    'sig_a_queued',
    'Dana Mercer',
    'VP Operations',
    'dana@cascadelogistics.test',
    'https://linkedin.com/in/dana-mercer',
    'Cascade Logistics',
    NOW,
    NOW
  );
  insertContact.run(
    'ct_b_1',
    'sig_b_secret',
    'Victor Private',
    'COO',
    'victor@lonestar.test',
    'https://linkedin.com/in/victor-private',
    'Lone Star Manufacturing',
    NOW,
    NOW
  );

  const insertDraft = sqlite.prepare(
    `INSERT INTO outreach_drafts (
       id, signal_id, contact_id, subject, body, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`
  );
  insertDraft.run(
    'dr_a_1',
    'sig_a_queued',
    'ct_a_1',
    're: Seattle warehouse build',
    'Hi Dana,\n\nI saw the news about Cascade Logistics breaking ground on the new Seattle warehouse. Would you be open to a quick chat about commercial roofing options for the project?\n\nBest,\nAlice',
    NOW,
    NOW
  );
  insertDraft.run(
    'dr_b_1',
    'sig_b_secret',
    'ct_b_1',
    'secret bob subject',
    'Secret Bob outreach body',
    NOW,
    NOW
  );

  return { sqlite, env: { DB } };
}

function mcpPost(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  path = '/mcp'
) {
  return {
    path,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify(body),
    },
  };
}

describe('TwinFlow Remote MCP Server (/mcp)', () => {
  it('returns 401 JSON-RPC error for unauthenticated POST /mcp requests', async () => {
    const { env } = seedMcpFixtures();
    const req = mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'vitest', version: '1.0.0' },
      },
    });

    const res = await app.request(req.path, req.init, env);
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get('WWW-Authenticate') || '';
    expect(wwwAuth).toContain('Bearer realm="TwinFlow MCP"');
    expect(wwwAuth).toContain('resource_metadata="http://localhost/.well-known/oauth-protected-resource"');
    const payload = (await res.json()) as { jsonrpc: string; error?: { code: number; message: string } };
    expect(payload.jsonrpc).toBe('2.0');
    expect(payload.error?.code).toBe(-32001);

    // Invalid token should also be rejected with 401
    const badAuthReq = mcpPost(
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { Authorization: 'Bearer tf_invalid_token_999' }
    );
    const badRes = await app.request(badAuthReq.path, badAuthReq.init, env);
    expect(badRes.status).toBe(401);
  });

  it('initializes an MCP session with valid ingestToken and lists all 8 registered tools', async () => {
    const { env } = seedMcpFixtures();
    const authHeaders = { Authorization: 'Bearer tf_alice_secret_token_001' };

    const initReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'claude-desktop', version: '1.0.0' },
        },
      },
      authHeaders
    );
    const initRes = await app.request(initReq.path, initReq.init, env);
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      jsonrpc: string;
      id: number;
      result?: { serverInfo?: { name: string; version: string } };
    };
    expect(initJson.result?.serverInfo).toEqual({
      name: 'twinflow',
      version: '1.0.0',
    });

    const listReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      },
      authHeaders
    );
    const listRes = await app.request(listReq.path, listReq.init, env);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      result?: { tools: Array<{ name: string }> };
    };
    const toolNames = (listJson.result?.tools || []).map((t) => t.name).sort();
    expect(toolNames).toEqual([
      'generate_research_brief',
      'get_lead_deck',
      'get_profile_and_campaigns',
      'publish_company_news',
      'quick_add_prospect',
      'scout_signals',
      'triage_lead',
      'update_profile_or_campaign',
    ]);
  });

  it('returns strictly tenant-isolated queued signals for get_lead_deck', async () => {
    const { env } = seedMcpFixtures();
    const callReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_lead_deck',
          arguments: { limit: 10 },
        },
      },
      { Authorization: 'Bearer tf_alice_secret_token_001' }
    );

    const res = await app.request(callReq.path, callReq.init, env);
    expect(res.status).toBe(200);
    const rpc = (await res.json()) as {
      result?: { content: Array<{ type: string; text: string }>; isError?: boolean };
    };
    expect(rpc.result?.isError).toBeFalsy();
    const text = rpc.result?.content?.[0]?.text || '';
    const parsed = JSON.parse(text) as {
      count: number;
      approvedCount: number;
      signals: Array<{
        id: string;
        companyName: string;
        fitScore: number;
        decisionMaker: { name: string; email: string } | null;
        outreachDraft: { subject: string; body: string } | null;
      }>;
    };

    expect(parsed.count).toBe(1);
    expect(parsed.approvedCount).toBe(1);
    expect(parsed.signals[0].id).toBe('sig_a_queued');
    expect(parsed.signals[0].companyName).toBe('Cascade Logistics');
    expect(parsed.signals[0].fitScore).toBe(94);
    expect(parsed.signals[0].decisionMaker?.name).toBe('Dana Mercer');
    expect(parsed.signals[0].decisionMaker?.email).toBe('dana@cascadelogistics.test');
    expect(parsed.signals[0].outreachDraft?.subject).toBe('re: Seattle warehouse build');

    // Tenant isolation: User B's queued signal and draft must never appear
    expect(text).not.toContain('sig_b_secret');
    expect(text).not.toContain('Lone Star Manufacturing');
    expect(text).not.toContain('victor@lonestar.test');
    expect(text).not.toContain('Secret Bob outreach body');
  });

  it('supports x-api-key header and enforces the 2-sentence plain-spoken outreach rule', async () => {
    const { env } = seedMcpFixtures();
    const callReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'get_profile_and_campaigns',
          arguments: {},
        },
      },
      { 'x-api-key': 'tf_alice_secret_token_001' }
    );
    const res = await app.request(callReq.path, callReq.init, env);
    expect(res.status).toBe(200);
    const rpc = (await res.json()) as {
      result?: { content: Array<{ type: string; text: string }> };
    };
    const data = JSON.parse(rpc.result?.content?.[0]?.text || '{}') as {
      profile: { name: string; organization: string; creditBalance: number };
      activeCampaign: { id: string; name: string } | null;
    };
    expect(data.profile.name).toBe('Alice Operator');
    expect(data.profile.organization).toBe('Apex Roofing');
    expect(data.profile.creditBalance).toBe(500);
    expect(data.activeCampaign?.id).toBe('camp_a');

    // Validate 2-sentence rule helper
    expect(
      validateTwoSentenceOutreach(
        're: Seattle warehouse',
        'Hi Dana,\n\nI saw the news about your new Seattle warehouse. Would you be open to a quick call about commercial roofing?\n\nBest,\nAlice'
      ).valid
    ).toBe(true);

    expect(
      validateTwoSentenceOutreach(
        're: Seattle warehouse',
        'Hi Dana,\n\nFirst paragraph.\n\nSecond paragraph of AI fluff.\n\nBest,\nAlice'
      ).valid
    ).toBe(false);

    expect(
      validateTwoSentenceOutreach(
        're: Seattle warehouse',
        'I saw your news. We can supercharge your synergy today.'
      ).valid
    ).toBe(false);
  });

  it('serves RFC 9728 / RFC 8414 OAuth discovery metadata and completes full PKCE OAuth 2.1 flow for in-chatbot auth', async () => {
    const { sqlite, env } = seedMcpFixtures();
    const pwHash = await hashPassword('SuperSecure123!');
    sqlite.prepare(`UPDATE users SET password_hash = ? WHERE id = 'user_a'`).run(pwHash);

    // 1. Discovery metadata
    const prmRes = await app.request('/.well-known/oauth-protected-resource', {}, env);
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
    expect(prm.resource).toBe('http://localhost/mcp');
    expect(prm.authorization_servers).toEqual(['http://localhost']);

    const asRes = await app.request('/.well-known/oauth-authorization-server', {}, env);
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
    };
    expect(asMeta.authorization_endpoint).toBe('http://localhost/oauth/authorize');
    expect(asMeta.token_endpoint).toBe('http://localhost/oauth/token');
    expect(asMeta.registration_endpoint).toBe('http://localhost/oauth/register');
    expect(asMeta.code_challenge_methods_supported).toContain('S256');

    // 2. Dynamic Client Registration (RFC 7591)
    const regRes = await app.request(
      '/oauth/register',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Claude Desktop',
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
          token_endpoint_auth_method: 'none',
        }),
      },
      env
    );
    expect(regRes.status).toBe(201);
    const reg = (await regRes.json()) as { client_id: string };
    expect(reg.client_id).toMatch(/^tf_client_/);

    // 3. PKCE challenge
    const codeVerifier = 'twinflow_pkce_verifier_secret_value_0123456789abcdef';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    const codeChallenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const state = 'xyz_state_123';

    // 4. GET /oauth/authorize renders TwinFlow consent screen
    const authGetRes = await app.request(
      `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256&state=${state}`,
      {},
      env
    );
    expect(authGetRes.status).toBe(200);
    const consentHtml = await authGetRes.text();
    expect(consentHtml).toContain('Authorize Claude Desktop');
    expect(consentHtml).toContain('TwinFlow MCP');

    // 5. POST /oauth/authorize signs in and redirects with authorization code
    const form = new URLSearchParams({
      client_id: reg.client_id,
      redirect_uri: redirectUri,
      scope: 'leads:read leads:write',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      action: 'allow',
      email: 'alice@twinflow.test',
      password: 'SuperSecure123!',
    });
    const authPostRes = await app.request(
      '/oauth/authorize',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      },
      env
    );
    expect(authPostRes.status).toBe(302);
    const location = authPostRes.headers.get('Location') || '';
    const redirectUrl = new URL(location);
    expect(redirectUrl.origin + redirectUrl.pathname).toBe(redirectUri);
    expect(redirectUrl.searchParams.get('state')).toBe(state);
    const authCode = redirectUrl.searchParams.get('code') || '';
    expect(authCode).toMatch(/^tf_code_/);

    // 6. Exchange code + PKCE verifier for OAuth Bearer access_token & refresh_token
    const tokenRes = await app.request(
      '/oauth/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: reg.client_id,
          code: authCode,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }).toString(),
      },
      env
    );
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
    };
    expect(tokenJson.token_type).toBe('Bearer');
    expect(tokenJson.access_token).toMatch(/^tf_oauth_/);
    expect(tokenJson.refresh_token).toMatch(/^tf_rt_/);

    // 7. Call /mcp using the OAuth access_token
    const mcpCall = mcpPost(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'get_lead_deck', arguments: { limit: 5 } },
      },
      { Authorization: `Bearer ${tokenJson.access_token}` }
    );
    const mcpRes = await app.request(mcpCall.path, mcpCall.init, env);
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as {
      result?: { content: Array<{ text: string }> };
    };
    expect(mcpJson.result?.content?.[0]?.text).toContain('Cascade Logistics');
    expect(mcpJson.result?.content?.[0]?.text).not.toContain('Lone Star Manufacturing');

    // 8. Refresh token rotation
    const refreshRes = await app.request(
      '/oauth/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: reg.client_id,
          refresh_token: tokenJson.refresh_token,
        }).toString(),
      },
      env
    );
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(refreshed.access_token).toMatch(/^tf_oauth_/);
    expect(refreshed.refresh_token).not.toBe(tokenJson.refresh_token);

    // Reusing the old rotated refresh token must fail
    const replayRes = await app.request(
      '/oauth/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: reg.client_id,
          refresh_token: tokenJson.refresh_token,
        }).toString(),
      },
      env
    );
    expect(replayRes.status).toBe(400);
  });

  it('files quick_add_prospect into dedicated Manual Leads campaign by default and supports explicit campaignId override', async () => {
    const { env } = seedMcpFixtures();
    const authHeaders = { Authorization: 'Bearer tf_alice_secret_token_001' };

    // 1. Add prospect WITHOUT campaignId -> lands in dedicated "Manual Leads" campaign
    const defaultAddReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: {
          name: 'quick_add_prospect',
          arguments: {
            title: 'Harbor BioTech raises $18M Series A',
            text: 'Harbor BioTech announced an $18M Series A funding round led by CEO Elena Park to expand its Vancouver lab.',
          },
        },
      },
      authHeaders
    );
    const defaultAddRes = await app.request(defaultAddReq.path, defaultAddReq.init, env);
    expect(defaultAddRes.status).toBe(200);
    const defaultAddRpc = (await defaultAddRes.json()) as {
      result?: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(defaultAddRpc.result?.isError).toBeFalsy();
    const defaultAddData = JSON.parse(defaultAddRpc.result?.content?.[0]?.text || '{}') as {
      success: boolean;
      campaignId: string;
      campaignName: string;
      signalId: string;
    };
    expect(defaultAddData.success).toBe(true);
    expect(defaultAddData.campaignName).toBe('Manual Leads');
    expect(defaultAddData.campaignId).toBe('cmp_manual_user_a');

    // Active campaign deck (camp_a) remains unpolluted (still only 1 lead: Cascade Logistics)
    const activeDeckReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: { name: 'get_lead_deck', arguments: { limit: 10 } },
      },
      authHeaders
    );
    const activeDeckRes = await app.request(activeDeckReq.path, activeDeckReq.init, env);
    const activeDeckJson = JSON.parse(
      ((await activeDeckRes.json()) as { result?: { content: Array<{ text: string }> } }).result?.content?.[0]?.text || '{}'
    ) as { count: number; signals: Array<{ id: string }> };
    expect(activeDeckJson.count).toBe(1);
    expect(activeDeckJson.signals[0].id).toBe('sig_a_queued');

    // Inspecting the Manual Leads campaign deck shows the newly added prospect
    const manualDeckReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: {
          name: 'get_lead_deck',
          arguments: { limit: 10, campaignId: defaultAddData.campaignId },
        },
      },
      authHeaders
    );
    const manualDeckRes = await app.request(manualDeckReq.path, manualDeckReq.init, env);
    const manualDeckJson = JSON.parse(
      ((await manualDeckRes.json()) as { result?: { content: Array<{ text: string }> } }).result?.content?.[0]?.text || '{}'
    ) as { count: number; campaignId: string; signals: Array<{ id: string }> };
    expect(manualDeckJson.count).toBe(1);
    expect(manualDeckJson.campaignId).toBe('cmp_manual_user_a');
    expect(manualDeckJson.signals[0].id).toBe(defaultAddData.signalId);

    // 2. Add prospect WITH explicit campaignId: 'camp_a' -> lands directly in camp_a
    const explicitAddReq = mcpPost(
      {
        jsonrpc: '2.0',
        id: 23,
        method: 'tools/call',
        params: {
          name: 'quick_add_prospect',
          arguments: {
            title: 'Pacific Cold Storage constructs new Tacoma roofed depot',
            text: 'Pacific Cold Storage is building a 90,000 sq ft refrigerated warehouse in Tacoma.',
            campaignId: 'camp_a',
          },
        },
      },
      authHeaders
    );
    const explicitAddRes = await app.request(explicitAddReq.path, explicitAddReq.init, env);
    expect(explicitAddRes.status).toBe(200);
    const explicitAddData = JSON.parse(
      ((await explicitAddRes.json()) as { result?: { content: Array<{ text: string }> } }).result?.content?.[0]?.text || '{}'
    ) as { success: boolean; campaignId: string; campaignName: string };
    expect(explicitAddData.success).toBe(true);
    expect(explicitAddData.campaignId).toBe('camp_a');
    expect(explicitAddData.campaignName).toBe('PNW Commercial Roofing');
  });
});
