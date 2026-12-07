import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { eq } from 'drizzle-orm';
import type { Bindings } from './db';
import { getDb, schema } from './db';
import { resolveAllowedOrigin } from './cors';
import { healthRouter } from './routes/health';
import { signalsRouter, ingestManualArticleForUser, drainManualMultiJob } from './routes/signals';
import { userRouter } from './routes/user';
import { authRouter } from './routes/auth';
import { onboardingRouter } from './routes/onboarding';
import { adminRouter } from './routes/admin';
import { campaignsRouter } from './routes/campaigns';
import { socialRouter } from './routes/social';
import { contactsRouter } from './routes/contacts';
import { stripeRouter } from './routes/stripe';
import { ghlOAuthRouter } from './routes/ghlOAuth';
import { gmailOAuthRouter } from './routes/gmailOAuth';
import { mcpRouter } from './routes/mcp';
import { mcpOAuthDiscoveryRouter, mcpOAuthRouter } from './routes/mcpOAuth';

const app = new Hono<{ Bindings: Bindings }>();

// Redirect www.twinflow.co to apex twinflow.co (301) to prevent duplicate-host indexing
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if (url.hostname === 'www.twinflow.co') {
    url.hostname = 'twinflow.co';
    return c.redirect(url.toString(), 301);
  }
  await next();
});

// Global middlewares
app.use('*', logger());
app.use(
  '*',
  cors({
    origin: (origin) => resolveAllowedOrigin(origin),
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'x-session-token',
      'x-api-key',
      'mcp-session-id',
      'mcp-protocol-version',
      'last-event-id',
      'Stripe-Signature',
    ],
    credentials: true,
    maxAge: 600,
  })
);

// Health check endpoint (GET /api/health)
app.route('/api/health', healthRouter);

// Authentication endpoints (/api/auth/signup, /api/auth/login, /api/auth/google, /api/auth/me, /api/auth/logout)
app.route('/api/auth', authRouter);

// GoHighLevel OAuth 2.0 & Auto-Provisioning endpoints (/api/oauth/ghl/start, /callback, /status, /disconnect)
app.route('/api/oauth/ghl', ghlOAuthRouter);

// Gmail OAuth 2.0 & Direct Email Sending endpoints (/api/oauth/gmail/start, /callback, /status, /disconnect, /send)
app.route('/api/oauth/gmail', gmailOAuthRouter);

// Campaigns management endpoints (/api/campaigns)
app.route('/api/campaigns', campaignsRouter);

// User onboarding questionnaire & signal trigger
app.route('/api/user/onboarding', onboardingRouter);

// User profile & GHL settings endpoint (GET /api/user/profile, POST /api/user/ghl-config)
app.route('/api/user', userRouter);

// Signals & Outbound Pipeline endpoint
app.route('/api/signals', signalsRouter);

// Approved Contacts & Organizations Pipeline endpoint
app.route('/api/contacts', contactsRouter);

// Social Media Posting & News Broadcast endpoints (/api/social/accounts, /api/social/publish, /api/social/ai-draft)
app.route('/api/social', socialRouter);

// Admin Management Console (/api/admin/stats, /api/admin/users)
app.route('/api/admin', adminRouter);

// Stripe webhooks. Signature is required; the handler does not mint credits.
app.route('/api/stripe', stripeRouter);

// Remote MCP (Model Context Protocol) Streamable HTTP endpoint (stateless)
app.route('/mcp', mcpRouter);

// OAuth 2.1 Discovery & Authorization Server for one-click in-chatbot MCP sign-in
app.route('/.well-known', mcpOAuthDiscoveryRouter);
app.route('/oauth', mcpOAuthRouter);

const SPA_PAGE_META: Record<string, { title: string; canonical: string }> = {
  '/privacy': {
    title: 'Privacy Policy | TwinFlow',
    canonical: 'https://twinflow.co/privacy',
  },
  '/terms': {
    title: 'Terms of Use | TwinFlow',
    canonical: 'https://twinflow.co/terms',
  },
};

function rewriteSpaHtml(html: string, pathname: string): string {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  const meta = SPA_PAGE_META[normalized];
  if (!meta) return html;
  return html
    .replace(/<title>[^<]*<\/title>/i, `<title>${meta.title}</title>`)
    .replace(
      /<link\s+rel=["']canonical["']\s+href=["'][^"']*["']\s*\/?>/i,
      `<link rel="canonical" href="${meta.canonical}" />`
    )
    .replace(
      /<meta\s+property=["']og:url["']\s+content=["'][^"']*["']\s*\/?>/i,
      `<meta property="og:url" content="${meta.canonical}" />`
    );
}

// Fallback to client-side static assets / SPA frontend
app.get('*', async (c) => {
  if (c.env.ASSETS) {
    const res = await c.env.ASSETS.fetch(c.req.raw);
    const pathname = new URL(c.req.url).pathname;
    const isFileRequest = /\.[a-z0-9]+$/i.test(pathname);
    if (res.status !== 404 || pathname.startsWith('/api/') || isFileRequest) {
      return res;
    }

    const indexUrl = new URL('/index.html', c.req.url);
    const indexRes = await c.env.ASSETS.fetch(new Request(indexUrl.toString(), { method: 'GET' }));
    if (!indexRes.ok) {
      return indexRes;
    }

    const html = rewriteSpaHtml(await indexRes.text(), pathname);
    const headers = new Headers(indexRes.headers);
    headers.set('Content-Type', 'text/html; charset=utf-8');
    return new Response(html, { status: 200, headers });
  }
  return c.json({
    app: 'TwinFlow Worker API',
    status: 'online',
    endpoints: {
      health: '/api/health',
      signals: '/api/signals',
      campaigns: '/api/campaigns',
      auth: '/api/auth',
    },
  });
});

function extractTokenFromEmailAddress(toAddress: string): string | null {
  const addr = (toAddress || '').trim().toLowerCase();
  const plusMatch = addr.match(/\+(tf_[a-z0-9]+)@/i);
  if (plusMatch) return plusMatch[1];
  const localMatch = addr.match(/^(tf_[a-z0-9]+)@/i);
  return localMatch ? localMatch[1] : null;
}

function decodeEmailBody(raw: string): string {
  // Unfold quoted-printable
  let text = raw.replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
  // Decode any base64 MIME blocks so URLs inside Gmail base64 parts are visible
  const b64Blocks = raw.match(/Content-Transfer-Encoding:\s*base64[\s\S]*?\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/gi) || [];
  for (const block of b64Blocks) {
    const b64 = block.split(/\r?\n\r?\n/).slice(1).join('').replace(/\s+/g, '');
    if (b64.length >= 16) {
      try {
        text += '\n' + atob(b64);
      } catch {
        // ignore invalid base64
      }
    }
  }
  return text;
}

function extractArticleFromRawEmail(raw: string): { title: string; url: string; text: string } {
  const unfolded = decodeEmailBody(raw);
  const subjectMatch = raw.match(/^Subject:\s*(.+)$/im);
  const title = subjectMatch ? subjectMatch[1].replace(/^(fwd:|re:)\s*/i, '').trim() : '';
  const urls = unfolded.match(/https?:\/\/[^\s<>"')]+/gi) || [];
  const articleUrl =
    urls.find((u) => !/unsubscribe|optout|preferences|mailto:|tracking|pixel|twinflow\.co|w3\.org|schema\.org/i.test(u)) || '';
  const bodyIdx = unfolded.search(/\r?\n\r?\n/);
  const bodyRaw = bodyIdx >= 0 ? unfolded.slice(bodyIdx).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return { title, url: articleUrl, text: bodyRaw.slice(0, 12000) };
}

export default {
  fetch: app.fetch,
  request: app.request.bind(app),
  async email(
    message: { to: string; from: string; raw: ReadableStream<Uint8Array> },
    env: Bindings,
    ctx: ExecutionContext
  ) {
    if (!env?.DB) return;
    const token = extractTokenFromEmailAddress(message.to);
    if (!token) {
      console.warn('[Email Ingest] No tf_ token found in recipient:', message.to);
      return;
    }
    const db = getDb(env.DB);
    const user = await db.query.users.findFirst({ where: eq(schema.users.ingestToken, token) });
    if (!user) {
      console.warn('[Email Ingest] Unknown ingest token:', token);
      return;
    }
    const rawText = await new Response(message.raw).text();
    const extracted = extractArticleFromRawEmail(rawText);
    console.log(`[Email Ingest] user=${user.email} to=${message.to} url="${extracted.url}" title="${extracted.title}" textLen=${extracted.text.length}`);
    try {
      const res = await ingestManualArticleForUser(db, env, user, {
        url: extracted.url || undefined,
        title: extracted.title || undefined,
        text: extracted.text || undefined,
        sourceLabel: 'Email Forward',
      });
      console.log('[Email Ingest] result:', JSON.stringify(res));
      if (res.async && res.jobId) {
        const drainPromise = drainManualMultiJob(db, env, user, res.jobId).catch((err) => {
          console.error('[Email Ingest] background contact enrichment failed:', err);
        });
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(drainPromise);
        } else {
          await drainPromise;
        }
      }
    } catch (err) {
      console.error('[Email Ingest] failed:', err);
    }
  },
};
