import React, { useEffect, useState } from 'react';
import {
  X,
  Building2,
  Newspaper,
  Globe,
  Users,
  TrendingUp,
  Sparkles,
  Loader2,
  ExternalLink,
  CheckCircle2,
  Mail,
  ArrowRight,
  RotateCcw,
} from 'lucide-react';
import type { Campaign } from '../types/campaign';
import { authFetch } from '../utils/api';

type TriggerChannel =
  | 'company_news'
  | 'website_update'
  | 'contact_news'
  | 'industry_news';

interface OutreachReason {
  channel: TriggerChannel;
  channelLabel: string;
  headline: string;
  summary: string;
  whyItMatters: string;
  sourceUrl: string;
  sourceLabel: string;
  publishedAt: string;
  verbatimQuote?: string;
  contactName?: string;
}

interface ChannelScanStatus {
  channel: TriggerChannel;
  label: string;
  checked: boolean;
  foundCount: number;
  note?: string;
}

interface ScoutCompanyResponse {
  success: boolean;
  error?: string;
  message?: string;
  signalId?: string;
  campaignId?: string | null;
  campaignName?: string | null;
  companyName?: string;
  companyDomain?: string | null;
  resolvedIndustry?: string | null;
  signalTitle?: string;
  signalType?: string;
  fitScore?: number;
  bestReason?: OutreachReason;
  reasons?: OutreachReason[];
  channelsChecked?: ChannelScanStatus[];
  contacts?: Array<{
    name: string;
    title: string;
    email?: string | null;
    linkedinUrl?: string | null;
  }>;
  draft?: {
    subject: string;
    body: string;
  };
}

interface AddCompanyModalProps {
  isOpen: boolean;
  onClose: () => void;
  campaigns: Campaign[];
  activeCampaignId: string;
  onAdded: (result: {
    signalId?: string;
    companyName?: string;
    campaignId?: string | null;
    message: string;
  }) => Promise<void> | void;
}

const CHANNEL_META: Record<
  TriggerChannel,
  { icon: React.ReactNode; badgeClass: string }
> = {
  company_news: {
    icon: <Newspaper className="w-3.5 h-3.5" />,
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  website_update: {
    icon: <Globe className="w-3.5 h-3.5" />,
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  contact_news: {
    icon: <Users className="w-3.5 h-3.5" />,
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200',
  },
  industry_news: {
    icon: <TrendingUp className="w-3.5 h-3.5" />,
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
  },
};

export const AddCompanyModal: React.FC<AddCompanyModalProps> = ({
  isOpen,
  onClose,
  campaigns,
  activeCampaignId,
  onAdded,
}) => {
  const [companyName, setCompanyName] = useState('');
  const [website, setWebsite] = useState('');
  const [location, setLocation] = useState('');
  const [industry, setIndustry] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedCampaignId, setSelectedCampaignId] = useState(activeCampaignId);

  const [isScouting, setIsScouting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScoutCompanyResponse | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedCampaignId(activeCampaignId);
      setError(null);
    }
  }, [isOpen, activeCampaignId]);

  if (!isOpen) return null;

  const resetForm = () => {
    setCompanyName('');
    setWebsite('');
    setLocation('');
    setIndustry('');
    setNotes('');
    setResult(null);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyName.trim() || companyName.trim().length < 2) {
      setError('Enter a company name to research.');
      return;
    }

    setIsScouting(true);
    setError(null);
    setResult(null);

    try {
      const res = await authFetch('/api/signals/scout-company', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: companyName.trim(),
          website: website.trim() || undefined,
          location: location.trim() || undefined,
          industry: industry.trim() || undefined,
          notes: notes.trim() || undefined,
          campaignId: selectedCampaignId || undefined,
        }),
      });

      const data = (await res.json()) as ScoutCompanyResponse;
      if (!res.ok || !data.success) {
        setError(data.error || data.message || 'Could not scout company triggers.');
        return;
      }

      setResult(data);
      await onAdded({
        signalId: data.signalId,
        companyName: data.companyName,
        campaignId: data.campaignId,
        message: data.message || `Added ${data.companyName} to your Lead Deck.`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error scouting company.');
    } finally {
      setIsScouting(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !isScouting) onClose();
      }}
      className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden text-slate-800"
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs">
              <Building2 className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Add Target Company &amp; Find Outreach Trigger
              </h2>
              <p className="text-xs text-slate-500">
                Reverse news-to-lead: enter a company and TwinFlow hunts for a timely reason to reach out
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isScouting}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-4 sm:p-5 space-y-4">
          {!result ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* 4 Radar Indicators */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { channel: 'company_news', label: 'Company News' },
                    { channel: 'website_update', label: 'Website Updates' },
                    { channel: 'contact_news', label: 'Key Contacts' },
                    { channel: 'industry_news', label: 'Industry News' },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.channel}
                    className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-[11px] font-semibold transition-all ${
                      isScouting
                        ? 'bg-blue-50/70 border-blue-200 text-blue-700 animate-pulse'
                        : 'bg-slate-50 border-slate-200/80 text-slate-600'
                    }`}
                  >
                    {CHANNEL_META[item.channel].icon}
                    <span className="truncate">{item.label}</span>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Company Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    disabled={isScouting}
                    placeholder="e.g. Apex Commercial Partners or Pinnacle Orthopedic"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Website / Domain <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    disabled={isScouting}
                    placeholder="e.g. apexcommercial.com"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    City / Location <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    disabled={isScouting}
                    placeholder="e.g. Dallas, TX"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Industry <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    disabled={isScouting}
                    placeholder="e.g. Commercial Real Estate, Logistics"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-50"
                  />
                </div>

                {campaigns.length > 0 && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Campaign
                    </label>
                    <select
                      value={selectedCampaignId}
                      onChange={(e) => setSelectedCampaignId(e.target.value)}
                      disabled={isScouting}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-50"
                    >
                      <option value="">Manual Leads (Default)</option>
                      {campaigns.map((camp) => (
                        <option key={camp.id} value={camp.id}>
                          {camp.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Your Goal / Notes <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    disabled={isScouting}
                    placeholder="e.g. Met their ops director at a conference, want a fresh reason to follow up about fleet maintenance..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 disabled:bg-slate-50 resize-none"
                  />
                </div>
              </div>

              {error && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
                  {error}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isScouting}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isScouting || !companyName.trim()}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isScouting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Hunting News, Website &amp; Contacts...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Find Reason to Reach Out</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Success Banner */}
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5">
                <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-900">
                  <p className="font-bold">
                    {result.companyName} added to your Lead Deck!
                  </p>
                  <p className="text-emerald-700 mt-0.5">{result.message}</p>
                </div>
              </div>

              {/* Channel Scan Summary */}
              {result.channelsChecked && result.channelsChecked.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {result.channelsChecked.map((ch) => (
                    <div
                      key={ch.channel}
                      className={`p-2.5 rounded-xl border text-xs ${
                        ch.foundCount > 0
                          ? 'bg-white border-slate-200 shadow-2xs'
                          : 'bg-slate-50/70 border-slate-100 text-slate-500'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span className="inline-flex items-center gap-1 font-semibold text-[11px]">
                          {CHANNEL_META[ch.channel].icon}
                          <span className="truncate">{ch.label.split(' ')[0]}</span>
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                            ch.foundCount > 0
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-slate-200/70 text-slate-500'
                          }`}
                        >
                          {ch.foundCount}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 line-clamp-2">{ch.note}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* Discovered Reasons to Reach Out */}
              {result.reasons && result.reasons.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Discovered Outreach Angles ({result.reasons.length})
                  </h3>
                  {result.reasons.map((reason, idx) => {
                    const meta = CHANNEL_META[reason.channel];
                    return (
                      <div
                        key={`${reason.channel}-${idx}`}
                        className={`p-3.5 rounded-xl border ${
                          idx === 0
                            ? 'bg-blue-50/40 border-blue-200 ring-1 ring-blue-100'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                          <div className="flex items-center gap-1.5">
                            {idx === 0 && (
                              <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white text-[10px] font-bold">
                                Best Angle
                              </span>
                            )}
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${meta.badgeClass}`}
                            >
                              {meta.icon}
                              {reason.channelLabel}
                            </span>
                          </div>
                          {reason.sourceUrl && /^https?:\/\//i.test(reason.sourceUrl) && (
                            <a
                              href={reason.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline"
                            >
                              <span className="truncate max-w-[160px]">{reason.sourceLabel}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          )}
                        </div>
                        <p className="text-sm font-bold text-slate-900">{reason.headline}</p>
                        <p className="text-xs text-slate-600 mt-1">{reason.summary}</p>
                        {reason.whyItMatters && (
                          <p className="text-xs text-blue-800 bg-white/80 border border-blue-100 rounded-lg px-2.5 py-1.5 mt-2">
                            <span className="font-semibold">Why reach out: </span>
                            {reason.whyItMatters}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Key Contacts Found */}
              {result.contacts && result.contacts.length > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Key Contacts Found ({result.contacts.length})
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {result.contacts.slice(0, 4).map((ct, idx) => (
                      <div
                        key={`${ct.name}-${idx}`}
                        className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center gap-2"
                      >
                        <div>
                          <span className="font-semibold text-slate-900">{ct.name}</span>
                          {ct.title && (
                            <span className="text-slate-500"> · {ct.title}</span>
                          )}
                        </div>
                        {ct.email && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md"
                            title={ct.email}
                          >
                            <Mail className="w-2.5 h-2.5" />
                            Email
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Draft Preview */}
              {result.draft?.subject && (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Generated Outreach Draft
                  </div>
                  <p className="text-xs font-bold text-slate-900">
                    Subject: {result.draft.subject}
                  </p>
                  <p className="text-xs text-slate-600 whitespace-pre-line line-clamp-4">
                    {result.draft.body}
                  </p>
                </div>
              )}

              {/* Footer Actions */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={resetForm}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Scout Another Company
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm cursor-pointer"
                >
                  <span>View Lead in Deck</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
