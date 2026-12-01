import { Hono, type Context } from 'hono';
import { eq } from 'drizzle-orm';
import type { Bindings } from '../db';
import { getDb, schema } from '../db';
import { verifyPassword } from '../services/auth';
import { getSessionUser } from './auth';

export const MCP_OAUTH_SCOPES = [
  'leads:read',
  'leads:write',
  'profile:read',
  'profile:write',
  'research:write',
  'social:write',
] as const;

const ACCESS_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const AUTH_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function getOrigin(urlStr: string): string {
  return new URL(urlStr).origin;
}

function applyOAuthCors(headers: Headers) {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateRandomHex(bytesLength = 24): string {
  const bytes = crypto.getRandomValues(new Uint8Array(bytesLength));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function generateId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${generateRandomHex(6)}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isValidRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.protocol === 'https:') return true;
    if (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
    ) {
      return true;
    }
    // Allow custom schemes used by desktop MCP clients (e.g. cursor://, claude://)
    if (/^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && u.protocol !== 'javascript:' && u.protocol !== 'data:') {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function renderAuthorizePage(opts: {
  clientName: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  signedInUser: { name: string; email: string } | null;
  errorMessage?: string;
}): string {
  const scopeList = (opts.scope || MCP_OAUTH_SCOPES.join(' '))
    .split(/\s+/)
    .filter(Boolean);

  const scopeItems = scopeList
    .map((s) => `<li><code>${escapeHtml(s)}</code></li>`)
    .join('');

  const authFields = opts.signedInUser
    ? `<div class="user-box">
         Signed in as <strong>${escapeHtml(opts.signedInUser.name)}</strong> (${escapeHtml(opts.signedInUser.email)})
       </div>`
    : `<div class="field">
         <label for="email">TwinFlow Email</label>
         <input id="email" name="email" type="email" autocomplete="email" placeholder="you@company.com" />
       </div>
       <div class="field">
         <label for="password">Password</label>
         <input id="password" name="password" type="password" autocomplete="current-password" />
       </div>
       <div class="divider"><span>or if you use Google Sign-In</span></div>
       <div class="field">
         <label for="ingest_token">Personal TwinFlow Token (from Settings)</label>
         <input id="ingest_token" name="ingest_token" type="password" autocomplete="off" placeholder="tf_..." />
       </div>`;

  const errorBanner = opts.errorMessage
    ? `<div class="error">${escapeHtml(opts.errorMessage)}</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Authorize ${escapeHtml(opts.clientName)} — TwinFlow</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0B1120; color: #E2E8F0; margin: 0; padding: 24px; display: flex; min-height: 100vh; align-items: center; justify-content: center; }
    .card { background: #111827; border: 1px solid #1E293B; border-radius: 14px; max-width: 440px; width: 100%; padding: 28px; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45); }
    .brand { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #38BDF8; margin-bottom: 8px; }
    h1 { font-size: 20px; margin: 0 0 8px; color: #F8FAFC; }
    p { font-size: 13px; color: #94A3B8; line-height: 1.5; margin: 0 0 16px; }
    .scopes { background: #0F172A; border: 1px solid #1E293B; border-radius: 8px; padding: 12px 14px; margin-bottom: 18px; font-size: 12px; color: #CBD5E1; }
    .scopes ul { margin: 6px 0 0; padding-left: 18px; }
    .scopes li { margin: 3px 0; }
    .scopes code { color: #7DD3FC; }
    .user-box { background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.35); color: #6EE7B7; border-radius: 8px; padding: 10px 12px; font-size: 12px; margin-bottom: 16px; }
    .error { background: rgba(239, 68, 68, 0.14); border: 1px solid rgba(239, 68, 68, 0.4); color: #FCA5A5; border-radius: 8px; padding: 10px 12px; font-size: 12px; margin-bottom: 16px; }
    .field { margin-bottom: 12px; }
    .field label { display: block; font-size: 12px; font-weight: 600; color: #CBD5E1; margin-bottom: 5px; }
    .field input { width: 100%; box-sizing: border-box; padding: 9px 11px; background: #0F172A; color: #F8FAFC; border: 1px solid #334155; border-radius: 8px; font-size: 13px; }
    .field input:focus { outline: none; border-color: #38BDF8; }
    .divider { display: flex; align-items: center; text-align: center; margin: 14px 0 12px; color: #64748B; font-size: 11px; }
    .divider::before, .divider::after { content: ''; flex: 1; border-bottom: 1px solid #1E293B; }
    .divider span { padding: 0 10px; }
    .actions { display: flex; gap: 10px; margin-top: 18px; }
    button { flex: 1; padding: 10px 14px; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; border: 1px solid transparent; }
    .btn-primary { background: #0284C7; color: #fff; }
    .btn-primary:hover { background: #0369A1; }
    .btn-secondary { background: #1E293B; color: #CBD5E1; border-color: #334155; }
    .btn-secondary:hover { background: #334155; }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">TwinFlow MCP</div>
    <h1>Authorize ${escapeHtml(opts.clientName)}</h1>
    <p><strong>${escapeHtml(opts.clientName)}</strong> is requesting permission to connect to your TwinFlow account via MCP (Lead Deck, Research Briefs, GoHighLevel sync, and campaigns).</p>
    <div class="scopes">
      <strong>Requested permissions:</strong>
      <ul>${scopeItems}</ul>
    </div>
    ${errorBanner}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(opts.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(opts.redirectUri)}" />
      <input type="hidden" name="scope" value="${escapeHtml(opts.scope)}" />
      <input type="hidden" name="state" value="${escapeHtml(opts.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(opts.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(opts.codeChallengeMethod)}" />
      ${authFields}
      <div class="actions">
        <button type="submit" name="action" value="deny" class="btn-secondary" formnovalidate>Deny</button>
        <button type="submit" name="action" value="allow" class="btn-primary">${opts.signedInUser ? 'Authorize' : 'Sign in & Authorize'}</button>
      </div>
    </form>
  </div>
</body>
</html>`;
}

// ============================================================================
// /.well-known Discovery Routes (RFC 9728 + RFC 8414)
// ============================================================================

export const mcpOAuthDiscoveryRouter = new Hono<{ Bindings: Bindings }>();

mcpOAuthDiscoveryRouter.options('/*', () => {
  const res = new Response(null, { status: 204 });
  applyOAuthCors(res.headers);
  return res;
});

function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: [...MCP_OAUTH_SCOPES],
  };
}

mcpOAuthDiscoveryRouter.get('/oauth-protected-resource', (c) => {
  const origin = getOrigin(c.req.url);
  const res = c.json(protectedResourceMetadata(origin));
  applyOAuthCors(res.headers);
  return res;
});

mcpOAuthDiscoveryRouter.get('/oauth-protected-resource/mcp', (c) => {
  const origin = getOrigin(c.req.url);
  const res = c.json(protectedResourceMetadata(origin));
  applyOAuthCors(res.headers);
  return res;
});

mcpOAuthDiscoveryRouter.get('/oauth-authorization-server', (c) => {
  const origin = getOrigin(c.req.url);
  const res = c.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    scopes_supported: [...MCP_OAUTH_SCOPES],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
  });
  applyOAuthCors(res.headers);
  return res;
});

// ============================================================================
// /oauth Endpoints (DCR, Authorize Consent UI, PKCE Token Exchange & Refresh)
// ============================================================================

export const mcpOAuthRouter = new Hono<{ Bindings: Bindings }>();

mcpOAuthRouter.options('/*', () => {
  const res = new Response(null, { status: 204 });
  applyOAuthCors(res.headers);
  return res;
});

mcpOAuthRouter.post('/register', async (c) => {
  if (!c.env?.DB) {
    const res = c.json({ error: 'server_error', error_description: 'Database unavailable' }, 500);
    applyOAuthCors(res.headers);
    return res;
  }

  const db = getDb(c.env.DB);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    const res = c.json({ error: 'invalid_client_metadata', error_description: 'Invalid JSON body' }, 400);
    applyOAuthCors(res.headers);
    return res;
  }

  const rawRedirectUris = Array.isArray((body as Record<string, unknown>).redirect_uris)
    ? ((body as Record<string, unknown>).redirect_uris as unknown[])
    : [];
  const redirectUris = rawRedirectUris.filter(
    (u): u is string => typeof u === 'string' && isValidRedirectUri(u)
  );

  if (redirectUris.length === 0) {
    const res = c.json(
      {
        error: 'invalid_redirect_uri',
        error_description: 'At least one valid https:// or localhost redirect_uri is required.',
      },
      400
    );
    applyOAuthCors(res.headers);
    return res;
  }

  const rawName = (body as Record<string, unknown>).client_name;
  const clientName =
    typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 100) : 'MCP Client';

  const requestedAuthMethod = (body as Record<string, unknown>).token_endpoint_auth_method;
  const tokenEndpointAuthMethod =
    requestedAuthMethod === 'client_secret_post' || requestedAuthMethod === 'client_secret_basic'
      ? requestedAuthMethod
      : 'none';

  const clientId = `tf_client_${generateRandomHex(12)}`;
  const rawSecret =
    tokenEndpointAuthMethod === 'none' ? null : `tf_secret_${generateRandomHex(24)}`;
  const clientSecretHash = rawSecret ? await sha256Hex(rawSecret) : null;
  const now = Date.now();

  await db.insert(schema.mcpOauthClients).values({
    id: generateId('oac'),
    clientId,
    clientSecretHash,
    clientName,
    redirectUrisJson: JSON.stringify(redirectUris),
    tokenEndpointAuthMethod,
    createdAt: now,
  });

  const res = c.json(
    {
      client_id: clientId,
      ...(rawSecret ? { client_secret: rawSecret } : {}),
      client_id_issued_at: Math.floor(now / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: tokenEndpointAuthMethod,
    },
    201
  );
  applyOAuthCors(res.headers);
  return res;
});

mcpOAuthRouter.get('/authorize', async (c) => {
  if (!c.env?.DB) {
    return c.text('Database unavailable.', 500);
  }
  const db = getDb(c.env.DB);

  const responseType = c.req.query('response_type') || '';
  const clientId = c.req.query('client_id') || '';
  const redirectUri = c.req.query('redirect_uri') || '';
  const scope = c.req.query('scope') || MCP_OAUTH_SCOPES.join(' ');
  const state = c.req.query('state') || '';
  const codeChallenge = c.req.query('code_challenge') || '';
  const codeChallengeMethod = c.req.query('code_challenge_method') || '';

  if (responseType !== 'code') {
    return c.text('Unsupported response_type. Expected "code".', 400);
  }
  if (!clientId || !redirectUri) {
    return c.text('Missing client_id or redirect_uri.', 400);
  }
  if (!codeChallenge || codeChallengeMethod !== 'S256') {
    return c.text('PKCE with code_challenge_method=S256 is required.', 400);
  }

  const client = await db.query.mcpOauthClients.findFirst({
    where: eq(schema.mcpOauthClients.clientId, clientId),
  });
  if (!client) {
    return c.text('Unknown OAuth client_id.', 400);
  }

  let registeredUris: string[] = [];
  try {
    registeredUris = JSON.parse(client.redirectUrisJson);
  } catch {
    registeredUris = [];
  }
  if (!registeredUris.includes(redirectUri)) {
    return c.text('Invalid redirect_uri for this client.', 400);
  }

  const sessionUser = await getSessionUser(c);

  return c.html(
    renderAuthorizePage({
      clientName: client.clientName,
      clientId,
      redirectUri,
      scope,
      state,
      codeChallenge,
      codeChallengeMethod,
      signedInUser: sessionUser ? { name: sessionUser.name, email: sessionUser.email } : null,
    })
  );
});

mcpOAuthRouter.post('/authorize', async (c) => {
  if (!c.env?.DB) {
    return c.text('Database unavailable.', 500);
  }
  const db = getDb(c.env.DB);
  const form = await c.req.parseBody();

  const clientId = String(form.client_id || '');
  const redirectUri = String(form.redirect_uri || '');
  const scope = String(form.scope || MCP_OAUTH_SCOPES.join(' '));
  const state = String(form.state || '');
  const codeChallenge = String(form.code_challenge || '');
  const codeChallengeMethod = String(form.code_challenge_method || '');
  const action = String(form.action || 'allow');

  const client = await db.query.mcpOauthClients.findFirst({
    where: eq(schema.mcpOauthClients.clientId, clientId),
  });
  if (!client) {
    return c.text('Unknown OAuth client_id.', 400);
  }

  let registeredUris: string[] = [];
  try {
    registeredUris = JSON.parse(client.redirectUrisJson);
  } catch {
    registeredUris = [];
  }
  if (!registeredUris.includes(redirectUri)) {
    return c.text('Invalid redirect_uri for this client.', 400);
  }

  if (action === 'deny') {
    const target = new URL(redirectUri);
    target.searchParams.set('error', 'access_denied');
    if (state) target.searchParams.set('state', state);
    return c.redirect(target.toString(), 302);
  }

  if (!codeChallenge || codeChallengeMethod !== 'S256') {
    return c.text('PKCE with code_challenge_method=S256 is required.', 400);
  }

  let authorizedUser = await getSessionUser(c);

  if (!authorizedUser) {
    const ingestToken = String(form.ingest_token || '').trim();
    const email = String(form.email || '').trim().toLowerCase();
    const password = String(form.password || '');

    if (ingestToken) {
      const byToken = await db.query.users.findFirst({
        where: eq(schema.users.ingestToken, ingestToken),
      });
      if (!byToken) {
        return c.html(
          renderAuthorizePage({
            clientName: client.clientName,
            clientId,
            redirectUri,
            scope,
            state,
            codeChallenge,
            codeChallengeMethod,
            signedInUser: null,
            errorMessage: 'Invalid personal TwinFlow token.',
          }),
          401
        );
      }
      authorizedUser = byToken;
    } else {
      if (!email || !password) {
        return c.html(
          renderAuthorizePage({
            clientName: client.clientName,
            clientId,
            redirectUri,
            scope,
            state,
            codeChallenge,
            codeChallengeMethod,
            signedInUser: null,
            errorMessage:
              'Enter your TwinFlow email and password, or paste your personal TwinFlow token.',
          }),
          401
        );
      }

      const u = await db.query.users.findFirst({
        where: eq(schema.users.email, email),
      });
      const valid = u?.passwordHash ? await verifyPassword(password, u.passwordHash) : false;

      if (!u || !valid) {
        return c.html(
          renderAuthorizePage({
            clientName: client.clientName,
            clientId,
            redirectUri,
            scope,
            state,
            codeChallenge,
            codeChallengeMethod,
            signedInUser: null,
            errorMessage:
              u && !u.passwordHash
                ? 'This account uses Google Sign-In. Paste your personal TwinFlow token from Settings below.'
                : 'Invalid email or password.',
          }),
          401
        );
      }

      authorizedUser = u;
    }
  }

  const rawCode = `tf_code_${generateRandomHex(24)}`;
  const codeHash = await sha256Hex(rawCode);
  const now = Date.now();

  await db.insert(schema.mcpOauthCodes).values({
    id: generateId('ocd'),
    codeHash,
    clientId,
    userId: authorizedUser.id,
    redirectUri,
    scope,
    codeChallenge,
    codeChallengeMethod,
    expiresAt: now + AUTH_CODE_TTL_MS,
    usedAt: null,
    createdAt: now,
  });

  const target = new URL(redirectUri);
  target.searchParams.set('code', rawCode);
  if (state) target.searchParams.set('state', state);
  return c.redirect(target.toString(), 302);
});

async function parseTokenRequestBody(
  c: Context<{ Bindings: Bindings }>
): Promise<Record<string, string>> {
  const ct = (c.req.header('Content-Type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const json = await c.req.json().catch(() => ({}));
    const out: Record<string, string> = {};
    if (json && typeof json === 'object') {
      for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
        if (v !== undefined && v !== null) out[k] = String(v);
      }
    }
    return out;
  }
  const form = await c.req.parseBody().catch(() => ({}));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(form)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

mcpOAuthRouter.post('/token', async (c) => {
  if (!c.env?.DB) {
    const res = c.json({ error: 'server_error', error_description: 'Database unavailable' }, 500);
    applyOAuthCors(res.headers);
    return res;
  }
  const db = getDb(c.env.DB);
  const params = await parseTokenRequestBody(c);

  let clientId = params.client_id || '';
  let clientSecret = params.client_secret || '';

  const authHeader = c.req.header('Authorization') || '';
  if (authHeader.startsWith('Basic ')) {
    try {
      const decoded = atob(authHeader.slice(6).trim());
      const idx = decoded.indexOf(':');
      if (idx !== -1) {
        clientId = decodeURIComponent(decoded.slice(0, idx));
        clientSecret = decodeURIComponent(decoded.slice(idx + 1));
      }
    } catch {
      // ignore malformed Basic header
    }
  }

  const client = clientId
    ? await db.query.mcpOauthClients.findFirst({
        where: eq(schema.mcpOauthClients.clientId, clientId),
      })
    : undefined;

  if (!client) {
    const res = c.json({ error: 'invalid_client', error_description: 'Unknown client_id' }, 401);
    applyOAuthCors(res.headers);
    return res;
  }

  if (client.clientSecretHash) {
    const providedHash = clientSecret ? await sha256Hex(clientSecret) : '';
    if (!providedHash || !timingSafeEqualStr(providedHash, client.clientSecretHash)) {
      const res = c.json(
        { error: 'invalid_client', error_description: 'Invalid client_secret' },
        401
      );
      applyOAuthCors(res.headers);
      return res;
    }
  }

  const grantType = params.grant_type || '';
  const now = Date.now();

  if (grantType === 'authorization_code') {
    const code = params.code || '';
    const redirectUri = params.redirect_uri || '';
    const codeVerifier = params.code_verifier || '';

    if (!code || !redirectUri || !codeVerifier) {
      const res = c.json(
        {
          error: 'invalid_request',
          error_description: 'Missing code, redirect_uri, or code_verifier',
        },
        400
      );
      applyOAuthCors(res.headers);
      return res;
    }

    const codeHash = await sha256Hex(code);
    const authCode = await db.query.mcpOauthCodes.findFirst({
      where: eq(schema.mcpOauthCodes.codeHash, codeHash),
    });

    if (
      !authCode ||
      authCode.usedAt !== null ||
      authCode.expiresAt <= now ||
      authCode.clientId !== client.clientId ||
      authCode.redirectUri !== redirectUri
    ) {
      const res = c.json(
        { error: 'invalid_grant', error_description: 'Invalid or expired authorization code' },
        400
      );
      applyOAuthCors(res.headers);
      return res;
    }

    const computedChallenge = await sha256Base64Url(codeVerifier);
    if (!timingSafeEqualStr(computedChallenge, authCode.codeChallenge)) {
      const res = c.json(
        { error: 'invalid_grant', error_description: 'PKCE verification failed' },
        400
      );
      applyOAuthCors(res.headers);
      return res;
    }

    await db
      .update(schema.mcpOauthCodes)
      .set({ usedAt: now })
      .where(eq(schema.mcpOauthCodes.id, authCode.id));

    const rawAccessToken = `tf_oauth_${generateRandomHex(24)}`;
    const accessTokenHash = await sha256Hex(rawAccessToken);
    const rawRefreshToken = `tf_rt_${generateRandomHex(24)}`;
    const refreshTokenHash = await sha256Hex(rawRefreshToken);

    await db.insert(schema.mcpOauthTokens).values({
      id: generateId('oat'),
      tokenHash: accessTokenHash,
      clientId: client.clientId,
      userId: authCode.userId,
      scope: authCode.scope,
      expiresAt: now + ACCESS_TOKEN_TTL_SECONDS * 1000,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
    });

    await db.insert(schema.mcpOauthRefreshTokens).values({
      id: generateId('ort'),
      tokenHash: refreshTokenHash,
      clientId: client.clientId,
      userId: authCode.userId,
      scope: authCode.scope,
      expiresAt: now + REFRESH_TOKEN_TTL_MS,
      revokedAt: null,
      createdAt: now,
    });

    const res = c.json({
      access_token: rawAccessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: rawRefreshToken,
      scope: authCode.scope,
    });
    applyOAuthCors(res.headers);
    return res;
  }

  if (grantType === 'refresh_token') {
    const refreshToken = params.refresh_token || '';
    if (!refreshToken) {
      const res = c.json(
        { error: 'invalid_request', error_description: 'Missing refresh_token' },
        400
      );
      applyOAuthCors(res.headers);
      return res;
    }

    const rtHash = await sha256Hex(refreshToken);
    const rt = await db.query.mcpOauthRefreshTokens.findFirst({
      where: eq(schema.mcpOauthRefreshTokens.tokenHash, rtHash),
    });

    if (
      !rt ||
      rt.revokedAt !== null ||
      rt.expiresAt <= now ||
      rt.clientId !== client.clientId
    ) {
      const res = c.json(
        { error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' },
        400
      );
      applyOAuthCors(res.headers);
      return res;
    }

    await db
      .update(schema.mcpOauthRefreshTokens)
      .set({ revokedAt: now })
      .where(eq(schema.mcpOauthRefreshTokens.id, rt.id));

    const rawAccessToken = `tf_oauth_${generateRandomHex(24)}`;
    const accessTokenHash = await sha256Hex(rawAccessToken);
    const newRawRefreshToken = `tf_rt_${generateRandomHex(24)}`;
    const newRefreshTokenHash = await sha256Hex(newRawRefreshToken);

    await db.insert(schema.mcpOauthTokens).values({
      id: generateId('oat'),
      tokenHash: accessTokenHash,
      clientId: client.clientId,
      userId: rt.userId,
      scope: rt.scope,
      expiresAt: now + ACCESS_TOKEN_TTL_SECONDS * 1000,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
    });

    await db.insert(schema.mcpOauthRefreshTokens).values({
      id: generateId('ort'),
      tokenHash: newRefreshTokenHash,
      clientId: client.clientId,
      userId: rt.userId,
      scope: rt.scope,
      expiresAt: now + REFRESH_TOKEN_TTL_MS,
      revokedAt: null,
      createdAt: now,
    });

    const res = c.json({
      access_token: rawAccessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: newRawRefreshToken,
      scope: rt.scope,
    });
    applyOAuthCors(res.headers);
    return res;
  }

  const res = c.json({ error: 'unsupported_grant_type' }, 400);
  applyOAuthCors(res.headers);
  return res;
});
