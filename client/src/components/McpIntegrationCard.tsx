import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import type { UserProfile } from '../types/lead';
import { authFetch } from '../utils/api';

interface McpIntegrationCardProps {
  user: UserProfile | null;
}

const MCP_TOOLS = [
  {
    name: 'get_profile_and_campaigns',
    description: 'Profile, credits, CRM/Gmail status & campaigns',
  },
  {
    name: 'update_profile_or_campaign',
    description: 'Update offerings/profile or switch active campaign',
  },
  {
    name: 'get_lead_deck',
    description: 'Inspect queued leads, contacts & outreach drafts',
  },
  {
    name: 'quick_add_prospect',
    description: 'Ingest an article URL or text into the Lead Deck',
  },
  {
    name: 'triage_lead',
    description: 'Approve (sync to CRM) or pass a queued lead',
  },
  {
    name: 'scout_signals',
    description: 'Run a live signal scout for fresh B2B leads',
  },
  {
    name: 'generate_research_brief',
    description: 'Create or fetch an evidence-verified company brief',
  },
  {
    name: 'publish_company_news',
    description: 'Draft & broadcast announcements to connected social channels',
  },
] as const;

export function getTwinFlowMcpUrl(): string {
  if (
    typeof window !== 'undefined' &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1'
  ) {
    return `${window.location.origin}/mcp`;
  }
  return 'https://www.twinflow.co/mcp';
}

export const McpIntegrationCard: React.FC<McpIntegrationCardProps> = ({ user }) => {
  const mcpServerUrl = getTwinFlowMcpUrl();

  const [setupTab, setSetupTab] = useState<'oauth' | 'json'>('oauth');
  const [ingestToken, setIngestToken] = useState('');
  const [isLoadingToken, setIsLoadingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [copiedField, setCopiedField] = useState<'url' | 'json' | 'token' | null>(null);
  const [toolsExpanded, setToolsExpanded] = useState(false);

  useEffect(() => {
    if (!user?.id) {
      setIngestToken('');
      return;
    }

    let cancelled = false;
    setIsLoadingToken(true);
    setTokenError(null);

    authFetch('/api/user/ingest-token')
      .then((res) => res.json())
      .then((data: { success?: boolean; ingestToken?: string; error?: string }) => {
        if (cancelled) return;
        if (data.success && data.ingestToken) {
          setIngestToken(data.ingestToken);
        } else {
          setTokenError(data.error || 'Could not load Personal TwinFlow Token.');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTokenError('Could not load Personal TwinFlow Token.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingToken(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const handleCopy = (field: 'url' | 'json' | 'token', value: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    setCopiedField(field);
    setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 1800);
  };

  const handleRotateToken = async () => {
    if (
      !window.confirm(
        'Rotate your Personal TwinFlow Token? Existing Quick Add URLs, forwarding emails, and Bearer-token MCP configs using the old token will stop working.'
      )
    ) {
      return;
    }

    setIsRotating(true);
    setTokenError(null);
    try {
      const res = await authFetch('/api/user/ingest-token/rotate', {
        method: 'POST',
      });
      const data = (await res.json()) as {
        success?: boolean;
        ingestToken?: string;
        error?: string;
      };
      if (data.success && data.ingestToken) {
        setIngestToken(data.ingestToken);
        setShowToken(true);
      } else {
        setTokenError(data.error || 'Failed to rotate Personal TwinFlow Token.');
      }
    } catch {
      setTokenError('Network error while rotating Personal TwinFlow Token.');
    } finally {
      setIsRotating(false);
    }
  };

  const jsonSnippet = JSON.stringify(
    {
      mcpServers: {
        twinflow: {
          url: mcpServerUrl,
          headers: {
            Authorization: `Bearer ${showToken && ingestToken ? ingestToken : 'YOUR_TWINFLOW_TOKEN'}`,
          },
        },
      },
    },
    null,
    2
  );

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
      <div className="flex items-center justify-between pb-2 border-b border-slate-100 gap-2">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-blue-600" />
          <h2 className="text-sm font-bold text-slate-900">Connect AI Assistants (MCP)</h2>
        </div>
        <span className="text-xs font-semibold px-2 py-0.5 rounded-full flex items-center gap-1 bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          Live • OAuth 2.1
        </span>
      </div>

      <p className="text-[11px] leading-relaxed text-slate-600">
        Add TwinFlow as a remote MCP server in Claude, ChatGPT, Cursor, or Antigravity to inspect your Lead Deck, run live signal scouts, triage leads into your CRM, and generate research briefs.
      </p>

      {/* MCP Server URL */}
      <div className="space-y-1.5">
        <label className="block text-[11px] font-semibold text-slate-700">MCP Server URL</label>
        <div className="flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={mcpServerUrl}
            aria-label="MCP Server URL"
            className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 font-mono text-[11px] text-slate-800 select-all focus:outline-none"
          />
          <button
            type="button"
            onClick={() => handleCopy('url', mcpServerUrl)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer shrink-0"
          >
            {copiedField === 'url' ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Setup Tabs */}
      <div className="space-y-2.5">
        <div className="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200/80 gap-1">
          <button
            type="button"
            onClick={() => setSetupTab('oauth')}
            className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
              setupTab === 'oauth'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            OAuth (1-Click)
          </button>
          <button
            type="button"
            onClick={() => setSetupTab('json')}
            className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
              setupTab === 'json'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            JSON Config
          </button>
        </div>

        {setupTab === 'oauth' ? (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2 text-[11px] text-slate-700">
            <div className="font-semibold text-slate-900">
              Claude, ChatGPT, Cursor &amp; Antigravity Setup
            </div>
            <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
              <li>
                Add a Custom Connector / Remote MCP Server and paste{' '}
                <code className="px-1 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] text-blue-700">
                  {mcpServerUrl}
                </code>
                .
              </li>
              <li>
                Your AI client automatically discovers TwinFlow&apos;s OAuth 2.1 endpoints (
                <code className="font-mono text-[10px] text-slate-600">
                  /.well-known/oauth-protected-resource
                </code>
                ).
              </li>
              <li>
                Sign in with your TwinFlow email &amp; password — or if you use Google Sign-In,
                paste your Personal TwinFlow Token below.
              </li>
            </ol>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="relative">
              <pre className="p-3 rounded-xl bg-slate-900 text-slate-100 font-mono text-[11px] leading-relaxed overflow-x-auto">
                {jsonSnippet}
              </pre>
              <button
                type="button"
                onClick={() => handleCopy('json', jsonSnippet)}
                className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-[10px] font-semibold transition-colors cursor-pointer"
              >
                {copiedField === 'json' ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-400" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy JSON</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Personal TwinFlow Token */}
      <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold text-slate-800">Personal TwinFlow Token</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowToken((prev) => !prev)}
              disabled={!ingestToken}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              {showToken ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
              <span>{showToken ? 'Hide' : 'Show'}</span>
            </button>
            <button
              type="button"
              onClick={() => handleCopy('token', ingestToken)}
              disabled={!ingestToken}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              {copiedField === 'token' ? (
                <>
                  <Check className="w-3 h-3 text-emerald-600" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>Copy</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleRotateToken}
              disabled={isRotating || isLoadingToken || !user?.id}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-[10px] font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isRotating ? 'animate-spin' : ''}`} />
              <span>{isRotating ? 'Rotating...' : 'Rotate'}</span>
            </button>
          </div>
        </div>

        <div className="px-3 py-2 rounded-lg bg-white border border-slate-200 font-mono text-[11px] text-slate-800 flex items-center justify-between gap-2 overflow-x-auto">
          {isLoadingToken ? (
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <Loader2 className="w-3 h-3 animate-spin" />
              Loading token...
            </span>
          ) : ingestToken ? (
            <span className="truncate">
              {showToken ? ingestToken : '••••••••••••••••••••••••'}
            </span>
          ) : (
            <span className="text-slate-400">Sign in to view your token</span>
          )}
        </div>

        {tokenError && (
          <div className="text-[11px] font-medium text-red-600">{tokenError}</div>
        )}

        <p className="text-[10px] text-slate-500 leading-relaxed">
          Works both on the MCP OAuth sign-in screen (for Google Sign-In accounts) and as a direct{' '}
          <code className="font-mono text-slate-700">Authorization: Bearer</code> token.
        </p>
      </div>

      {/* Collapsible Available MCP Tools */}
      <div className="border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => setToolsExpanded((prev) => !prev)}
          className="w-full flex items-center justify-between text-xs font-semibold text-slate-700 hover:text-slate-900 transition-colors cursor-pointer"
        >
          <span>Available MCP Tools ({MCP_TOOLS.length})</span>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${
              toolsExpanded ? 'rotate-180 text-blue-600' : ''
            }`}
          />
        </button>

        {toolsExpanded && (
          <ul className="mt-2.5 space-y-1.5 text-[11px]">
            {MCP_TOOLS.map((tool) => (
              <li
                key={tool.name}
                className="p-2 rounded-lg bg-slate-50 border border-slate-200/70 flex flex-col gap-0.5"
              >
                <code className="font-mono font-semibold text-blue-700">{tool.name}</code>
                <span className="text-slate-600">{tool.description}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
