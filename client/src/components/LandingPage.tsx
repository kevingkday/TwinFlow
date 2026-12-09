import React, { useState } from 'react';
import {
  Zap,
  Radio,
  Sparkles,
  ArrowRight,
  ArrowDown,
  CheckCircle2,
  ShieldCheck,
  Mail,
  Network,
  RotateCcw,
  Check,
  Flame,
  Trophy,
  ChevronRight,
  ChevronDown,
  Layers,
  Database,
  DollarSign,
  Copy,
  Terminal,
} from 'lucide-react';
import type { LeadCardData, SwipeAction, SwipeStats, UserProfile } from '../types/lead';
import { INITIAL_LEADS } from '../data/mockLeads';
import { SwipeCard } from './SwipeCard';
import { ActionControls } from './ActionControls';
import { getTwinFlowMcpUrl } from './McpIntegrationCard';

interface LandingPageProps {
  onLaunchDeck: () => void;
  onOpenAuth: (mode?: 'signup' | 'login') => void;
  onOpenUpgrade?: () => void;
  user?: UserProfile | null;
  leads: LeadCardData[];
  onSwipe: (action: SwipeAction) => void;
  onOpenPitchEditor: (lead: LeadCardData) => void;
  onOpenBranchOut?: (lead: LeadCardData) => void;
  onReset: () => void;
  stats: SwipeStats;
  isCrmConnected?: boolean;
  onOpenCrmSettings?: () => void;
  onNavigateProfile?: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  onLaunchDeck,
  onOpenAuth,
  onOpenUpgrade,
  user,
  leads,
  onSwipe,
  onOpenPitchEditor,
  onOpenBranchOut,
  onReset,
  stats,
  isCrmConnected = false,
  onOpenCrmSettings,
  onNavigateProfile,
}) => {
  const [activeFaq, setActiveFaq] = useState<number | null>(null);
  const [copiedMcpUrl, setCopiedMcpUrl] = useState(false);
  const [demoDeck, setDemoDeck] = useState<LeadCardData[]>(INITIAL_LEADS);
  const [demoApproved, setDemoApproved] = useState(0);
  const [demoPassed, setDemoPassed] = useState(0);
  const mcpServerUrl = getTwinFlowMcpUrl();

  const handleCopyMcpUrl = () => {
    navigator.clipboard.writeText(mcpServerUrl);
    setCopiedMcpUrl(true);
    setTimeout(() => setCopiedMcpUrl(false), 1800);
  };

  // Always use static fictional demo cards in the landing page simulator so live
  // user leads/contacts can never be exposed on the public homepage.
  const activeDemoLead = demoDeck[0] || null;

  const handleDemoSwipe = (action: SwipeAction) => {
    setDemoDeck((prev) => prev.slice(1));
    if (action === 'approve') {
      setDemoApproved((c) => c + 1);
    } else if (action === 'pass') {
      setDemoPassed((c) => c + 1);
    }
  };

  const handleDemoReset = () => {
    setDemoDeck(INITIAL_LEADS);
    setDemoApproved(0);
    setDemoPassed(0);
  };

  // Preserve props compatibility without leaking live deck state into the public demo
  void leads;
  void onSwipe;
  void onReset;
  void stats;

  const toggleFaq = (index: number) => {
    setActiveFaq(activeFaq === index ? null : index);
  };

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col selection:bg-blue-100 selection:text-blue-900">
      <div className="relative z-10 flex-1 flex flex-col">
        {/* =========================================================================
            HERO SECTION
           ========================================================================= */}
        <section className="relative overflow-hidden w-full">
          {/* Subtle architectural dot-grid texture behind hero only */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              backgroundImage: 'radial-gradient(#94A3B8 1px, transparent 1px)',
              backgroundSize: '20px 20px',
              maskImage: 'linear-gradient(to bottom, rgba(0, 0, 0, 0.9) 65%, transparent 100%)',
              WebkitMaskImage: 'linear-gradient(to bottom, rgba(0, 0, 0, 0.9) 65%, transparent 100%)',
            }}
          />

          <div className="relative pt-12 pb-16 sm:pt-20 sm:pb-24 px-4 sm:px-6 max-w-7xl mx-auto w-full">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
              {/* Left Column: Editorial Copy & Actions */}
              <div className="lg:col-span-7 text-left">
                {/* Editorial Eyebrow */}
                <div className="inline-flex items-center gap-3 mb-6">
                  <span className="relative flex h-2 w-2" aria-hidden="true">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-500 opacity-60" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-600" />
                  </span>
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-600">
                    Signal-Based Outreach
                  </span>
                  <span className="h-px w-8 bg-slate-300" aria-hidden="true" />
                </div>

                {/* Main Headline */}
                <h1 className="text-4xl sm:text-5xl lg:text-[3.5rem] font-extrabold text-slate-900 font-display tracking-tight leading-[1.08] mb-6">
                  <span className="block">
                    Find companies{' '}
                    <span className="relative inline-block">
                      making moves.
                      <span
                        aria-hidden="true"
                        className="absolute left-0 right-0 bottom-0.5 sm:bottom-1 h-[2px] bg-blue-600/80 rounded-full"
                      />
                    </span>
                  </span>
                  <span className="block font-semibold text-slate-900/85 mt-1">
                    Email the people behind them.
                  </span>
                </h1>

                {/* Subheadline */}
                <p className="text-base sm:text-lg text-slate-600 max-w-xl leading-relaxed mb-8">
                  TwinFlow tracks local and industry business news, finds the decision-makers
                  involved, and drafts a short, human email you can send in seconds.
                </p>

                {/* Primary CTA + Secondary Ghost Link */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6">
                  {user ? (
                    <button
                      type="button"
                      onClick={onLaunchDeck}
                      className="w-full sm:w-auto px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-semibold text-sm transition-all shadow-xs flex items-center justify-center gap-2"
                    >
                      <Zap className="w-4 h-4 text-white fill-white" />
                      <span>Launch Lead Deck</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenAuth('signup')}
                      className="w-full sm:w-auto px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-semibold text-sm transition-all shadow-xs flex items-center justify-center gap-2"
                    >
                      <Zap className="w-4 h-4 text-white fill-white" />
                      <span>Launch Lead Deck</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => scrollToSection('demo-section')}
                    className="group inline-flex items-center justify-center sm:justify-start gap-2 py-2.5 text-sm font-semibold text-slate-700 hover:text-slate-900 transition-colors"
                  >
                    <span className="border-b border-slate-300 group-hover:border-slate-900 pb-0.5 transition-colors">
                      Try Interactive Demo
                    </span>
                    <ArrowDown className="w-4 h-4 text-slate-400 group-hover:text-slate-900 group-hover:translate-y-0.5 transition-all" />
                  </button>
                </div>

                {/* Compact 3-Item Horizontal Proof Strip */}
                <div className="mt-10 pt-6 border-t border-slate-200/90 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-0 sm:divide-x sm:divide-slate-200 text-xs sm:text-[13px] font-medium text-slate-600">
                  <div className="flex items-center gap-2 sm:pr-4">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600 shrink-0" aria-hidden="true" />
                    <span>Live business news</span>
                  </div>
                  <div className="flex items-center gap-2 sm:px-4">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600 shrink-0" aria-hidden="true" />
                    <span>Verified decision-makers</span>
                  </div>
                  <div className="flex items-center gap-2 sm:pl-4">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-600 shrink-0" aria-hidden="true" />
                    <span>2-sentence human drafts</span>
                  </div>
                </div>
              </div>

              {/* Right Column: Tactile "Signal → Email" Visual Preview Card */}
              <div className="lg:col-span-5">
                <div className="relative">
                  {/* Subtle stacked paper offset */}
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 translate-x-2 translate-y-2 rounded-2xl bg-white/80 border border-slate-200/90"
                  />

                  {/* Main Preview Card */}
                  <div className="relative rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden text-left">
                    {/* Top Half: The Signal */}
                    <div className="p-5">
                      <div className="flex items-center justify-between gap-2 mb-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            Signal
                          </span>
                          <span className="text-slate-300">/</span>
                          <span className="text-[11px] font-medium text-slate-600 truncate">
                            Business in Vancouver
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">
                          2h ago
                        </span>
                      </div>

                      <h2 className="text-[15px] font-bold text-slate-900 leading-snug mb-1.5">
                        Northline Foods expands Vancouver production facility
                      </h2>
                      <p className="text-xs text-slate-500 leading-relaxed">
                        Regional food producer signs 45,000 sq ft lease in Mount Pleasant to double
                        fulfillment capacity.
                      </p>
                    </div>

                    {/* Connector */}
                    <div className="relative flex items-center justify-center py-2.5 px-5 bg-slate-50 border-y border-slate-200/80">
                      <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-slate-500">
                        <ArrowDown className="w-3.5 h-3.5 text-blue-600" />
                        <span>Matched in 4s</span>
                      </div>
                    </div>

                    {/* Bottom Half: The Outreach */}
                    <div className="p-5 space-y-4">
                      {/* Extracted Contact Row */}
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-full bg-slate-900 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                            MC
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-900 truncate">
                              Maya Chen
                            </div>
                            <div className="text-xs text-slate-500 truncate">
                              VP of Operations · Northline Foods
                            </div>
                          </div>
                        </div>

                        <div className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200/80 text-[11px] font-medium text-emerald-700 shrink-0">
                          <Check className="w-3 h-3" />
                          <span>Verified</span>
                        </div>
                      </div>

                      {/* Email Draft Preview */}
                      <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200/70 text-[11px]">
                          <div className="flex items-center gap-1.5 text-slate-500 min-w-0">
                            <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="font-mono text-slate-700 truncate">
                              maya@northlinefoods.example
                            </span>
                          </div>
                          <span className="font-mono text-[10px] uppercase tracking-wider text-blue-600 font-semibold shrink-0">
                            Ready
                          </span>
                        </div>

                        <div className="text-[11px] font-semibold text-slate-800">
                          Subject: Congrats on the Mount Pleasant facility
                        </div>

                        <p className="text-xs text-slate-600 leading-relaxed">
                          Hi Maya — saw the news about Northline Foods&apos; new Vancouver
                          production space. As you double fulfillment capacity this quarter, happy
                          to share a quick look at how we help ops teams streamline new-site vendor
                          rollout.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* =========================================================================
            INTERACTIVE LIVE DEMO SECTION
           ========================================================================= */}
        <section
          id="demo-section"
          className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200 bg-white scroll-mt-12 rounded-3xl my-6 shadow-xs"
        >
          <div className="text-center max-w-2xl mx-auto mb-10">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold mb-3">
              <Zap className="w-3.5 h-3.5" />
              <span>Interactive Lead Triage Simulator</span>
            </div>
            <h2 className="text-2xl sm:text-4xl font-extrabold text-slate-900 font-display mb-3">
              Experience the Swipe-to-Pipeline Flow
            </h2>
            <p className="text-sm text-slate-600">
              Drag right to approve and queue into your CRM, or drag left to pass. You can also edit pitches
              or branch out to explore competitor intelligence.
            </p>
          </div>

          <div className="max-w-4xl mx-auto flex flex-col items-center">
            {activeDemoLead ? (
              <div className="w-full flex flex-col items-center">
                {/* Embedded Card Container */}
                <div className="relative w-full max-w-4xl mb-4">
                  {demoDeck[1] && (
                    <div
                      className="absolute inset-0 w-full rounded-2xl bg-slate-100 border border-slate-200 opacity-60 scale-[0.98] translate-y-3.5 pointer-events-none transition-all duration-300 shadow-xs"
                      aria-hidden="true"
                    />
                  )}

                  <SwipeCard
                    key={activeDemoLead.id}
                    lead={activeDemoLead}
                    isFront={true}
                    onSwipe={handleDemoSwipe}
                    onOpenPitchEditor={onOpenPitchEditor}
                    onOpenBranchOut={onOpenBranchOut}
                  />
                </div>

                {/* Demo Action Buttons */}
                <div className="w-full max-w-4xl mt-3">
                  <ActionControls
                    onAction={handleDemoSwipe}
                    onEditPitch={() => onOpenPitchEditor(activeDemoLead)}
                    disabled={false}
                    creditBalance={500}
                    onUpgradePrompt={onOpenUpgrade}
                    isCrmConnected={isCrmConnected}
                    isDemo={true}
                    onOpenCrmSettings={onOpenCrmSettings}
                  />
                </div>
              </div>
            ) : (
              <div className="w-full max-w-md h-[420px] rounded-2xl bg-slate-50 flex flex-col items-center justify-center p-8 text-center border border-slate-200 shadow-xs">
                <div className="w-16 h-16 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center mb-4 text-emerald-600">
                  <CheckCircle2 className="w-8 h-8" />
                </div>
                <h3 className="text-xl font-bold text-slate-900 font-display mb-2">Demo Batch Cleared!</h3>
                <p className="text-xs text-slate-600 mb-6 max-w-xs leading-relaxed">
                  You just experienced the triage velocity. In production, TwinFlow streams continuous new signals
                  matching your targeting profile directly into your deck.
                </p>
                <div className="flex flex-col sm:flex-row items-center gap-3">
                  <button
                    type="button"
                    onClick={handleDemoReset}
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold transition-all active:scale-95 shadow-2xs"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
                    <span>Reset Demo Cards</span>
                  </button>
                  <button
                    type="button"
                    onClick={onLaunchDeck}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white text-xs font-semibold shadow-xs transition-all active:scale-95"
                  >
                    <Zap className="w-3.5 h-3.5 text-white" />
                    <span>Open Full Workspace</span>
                  </button>
                </div>
              </div>
            )}

            {/* Quick Helper below demo */}
            <div className="mt-6 flex items-center justify-between w-full max-w-4xl px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              <span className="flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5 text-blue-600" />
                <span>Reviewed: <strong className="text-slate-900">{demoApproved + demoPassed}</strong></span>
              </span>
              <span className="flex items-center gap-1.5">
                <Trophy className="w-3.5 h-3.5 text-emerald-600" />
                <span>Approved: <strong className="text-slate-900">{demoApproved}</strong></span>
              </span>
              <button
                type="button"
                onClick={onLaunchDeck}
                className="text-blue-600 hover:text-blue-700 font-semibold flex items-center gap-1 transition-colors"
              >
                <span>Launch Deck</span>
                <ChevronRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        </section>

        {/* =========================================================================
            OLD WAY VS TWINFLOW COMPARISON
           ========================================================================= */}
        <section className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-display mb-3">
              Why Cold Outbound is Broken — And How Catalysts Win
            </h2>
            <p className="text-sm text-slate-600">
              Buying static contact lists produces sub-1% response rates. Reaching out right after a public
              catalyst creates urgent, welcome conversations.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl mx-auto">
            {/* The Old Way */}
            <div className="p-6 rounded-2xl bg-white border border-rose-200 flex flex-col justify-between shadow-xs">
              <div>
                <div className="flex items-center gap-2 text-rose-700 font-bold text-xs uppercase tracking-wider mb-4">
                  <span className="w-2 h-2 rounded-full bg-rose-500" />
                  <span>The Legacy Way (Static B2B Databases)</span>
                </div>
                <ul className="space-y-3.5 text-xs text-slate-700">
                  <li className="flex items-start gap-2.5">
                    <span className="text-rose-500 font-bold">✕</span>
                    <span><strong>Stale data:</strong> Contacts who left companies 6-12 months ago.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="text-rose-500 font-bold">✕</span>
                    <span><strong>Generic spray & pray:</strong> "Hope you're having a good week" templates that hit spam folders.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="text-rose-500 font-bold">✕</span>
                    <span><strong>Zero timing:</strong> Reaching out with no trigger or reason why they should buy right now.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="text-rose-500 font-bold">✕</span>
                    <span><strong>Manual CRM entry:</strong> Tedious copy-pasting across browser tabs and CSV spreadsheets.</span>
                  </li>
                </ul>
              </div>
              <div className="mt-6 pt-4 border-t border-rose-100 text-[11px] text-rose-700 font-medium">
                Average reply rate: <strong>0.5% - 1.2%</strong>
              </div>
            </div>

            {/* The TwinFlow Way */}
            <div className="p-6 rounded-2xl bg-white border-2 border-blue-600 flex flex-col justify-between shadow-md relative">
              <div className="absolute top-0 right-0 px-2.5 py-0.5 bg-blue-600 text-[10px] font-bold text-white uppercase rounded-bl">
                Recommended
              </div>
              <div>
                <div className="flex items-center gap-2 text-blue-700 font-bold text-xs uppercase tracking-wider mb-4">
                  <span className="w-2 h-2 rounded-full bg-blue-600" />
                  <span>The TwinFlow Way (Live Catalyst Engine)</span>
                </div>
                <ul className="space-y-3.5 text-xs text-slate-800">
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span><strong>Real-time breaking triggers:</strong> Commercial expansions, office relocations, hiring surges, and funding events.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span><strong>Context-tailored pitches:</strong> High-converting drafts referencing the exact catalyst and executive milestone.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span><strong>Verified key executives:</strong> Direct emails and LinkedIn URLs auto-discovered for immediate outreach.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span><strong>1-swipe CRM synchronization:</strong> Seamlessly transfers contacts, notes, and custom fields to your CRM.</span>
                  </li>
                </ul>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-100 text-[11px] text-blue-700 font-medium">
                Reply rate depends on your offer and list. TwinFlow does not publish a measured reply-rate figure.
              </div>
            </div>
          </div>
        </section>

        {/* =========================================================================
            HOW IT WORKS (3-STEP PIPELINE)
           ========================================================================= */}
        <section className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200 bg-white">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold mb-3">
              <Layers className="w-3.5 h-3.5" />
              <span>Three-Step Workflow</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-display mb-3">
              How TwinFlow Works
            </h2>
            <p className="text-sm text-slate-600">
              From fresh news trigger to scheduled outbound in your CRM within 60 seconds.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
            {/* Step 1 */}
            <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col justify-between">
              <div>
                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center font-bold text-sm mb-4">
                  01
                </div>
                <h3 className="text-base font-bold text-slate-900 mb-2 font-display">Define Your Radar</h3>
                <p className="text-xs text-slate-600 leading-relaxed mb-4">
                  Select your target industries (Healthcare, Construction, SaaS, Manufacturing, etc.)
                  and specify your geographic target — local metro, state, or nationwide.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-white border border-slate-200 text-[11px] text-blue-700 font-mono">
                AI crafts calibrated 3-6 word semantic news queries.
              </div>
            </div>

            {/* Step 2 */}
            <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col justify-between">
              <div>
                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center font-bold text-sm mb-4">
                  02
                </div>
                <h3 className="text-base font-bold text-slate-900 mb-2 font-display">Autonomous AI Scouting</h3>
                <p className="text-xs text-slate-600 leading-relaxed mb-4">
                  Our pipeline crawls local business journals and news outlets, extracts the company milestone,
                  finds the verified decision-maker, and drafts a customized outreach pitch.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-white border border-slate-200 text-[11px] text-blue-700 font-mono">
                Verified email, LinkedIn & bullet point dossier ready.
              </div>
            </div>

            {/* Step 3 */}
            <div className="p-6 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col justify-between">
              <div>
                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center font-bold text-sm mb-4">
                  03
                </div>
                <h3 className="text-base font-bold text-slate-900 mb-2 font-display">Review, Branch & Sync</h3>
                <p className="text-xs text-slate-600 leading-relaxed mb-4">
                  Review cards in the executive deck. Swipe right or click approve to automatically push the contact and pitch into
                  your CRM pipeline. One-click Branch Out exposes sister executives & market rivals.
                </p>
              </div>
              <div className="p-3 rounded-xl bg-white border border-slate-200 text-[11px] text-emerald-700 font-mono">
                100% automated CRM sync with custom tags.
              </div>
            </div>
          </div>
        </section>

        {/* =========================================================================
            FEATURE PILLARS GRID
           ========================================================================= */}
        <section className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-display mb-3">
              Engineered for Modern Revenue Teams
            </h2>
            <p className="text-sm text-slate-600">
              Everything you need to turn raw public intelligence into warm, inbound-like sales conversations.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 max-w-5xl mx-auto">
            {/* Feature 1 */}
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs hover:border-blue-400 transition-all group">
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-3">
                <Radio className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900 mb-1.5 font-display">Hyper-Local Market Radar</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Filter news signals down to specific cities, metropolitan areas, or regional economic zones.
              </p>
            </div>

            {/* Feature 2 */}
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs hover:border-blue-400 transition-all group">
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-3">
                <Sparkles className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900 mb-1.5 font-display">Bespoke Outbound Copy</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                AI produces contextual cold emails that cite the exact news event, reading like 30 minutes of human research.
              </p>
            </div>

            {/* Feature 3 */}
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs hover:border-blue-400 transition-all group">
              <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-3">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900 mb-1.5 font-display">Verified Contact Enrichment</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Auto-enriches decision-maker names, titles, direct emails, and LinkedIn links to ensure zero bounce rates.
              </p>
            </div>

            {/* Feature 4 */}
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs hover:border-blue-400 transition-all group">
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-3">
                <Database className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900 mb-1.5 font-display">Dedicated CRM Workspaces</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Connect your CRM private token to push contacts, dossiers, and generated pitches directly into your pipelines.
              </p>
            </div>

            {/* Feature 5 */}
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs hover:border-blue-400 transition-all group">
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-3">
                <Network className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900 mb-1.5 font-display">Branch Out Knowledge Graph</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Instantly discover peer competitors or additional internal stakeholders with one click from any card.
              </p>
            </div>

            {/* Feature 6 */}
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs hover:border-blue-400 transition-all group">
              <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center mb-3">
                <Flame className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900 mb-1.5 font-display">High-Velocity Workflow</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Streamlined gestures, tactile shortcuts, and responsive triage turn account review into an executive routine.
              </p>
            </div>
          </div>
        </section>

        {/* =========================================================================
            TARGET SECTORS SHOWCASE
           ========================================================================= */}
        <section className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200 bg-white">
          <div className="text-center max-w-2xl mx-auto mb-10">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-display mb-3">
              Broad Industry & Localized Coverage
            </h2>
            <p className="text-sm text-slate-600">
              TwinFlow works for any business hunting for local or national growth signals.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 max-w-4xl mx-auto">
            {[
              'Commercial Real Estate',
              'General Contracting & Construction',
              'Healthcare & Medical Practices',
              'Legal & Law Firms',
              'Accounting & CPA Practices',
              'Advanced Manufacturing',
              'Logistics & Supply Chain',
              'B2B SaaS & Tech',
              'HVAC & Specialty Trades',
              'Wealth & Asset Management',
              'Franchise & Retail Expansion',
              'Biotech & Life Sciences',
            ].map((sector) => (
              <span
                key={sector}
                className="px-3.5 py-1.5 rounded-full bg-slate-50 border border-slate-200 text-xs text-slate-700 font-medium hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-all cursor-default"
              >
                {sector}
              </span>
            ))}
          </div>
        </section>

        {/* =========================================================================
            PRICING / CREDITS SECTION
           ========================================================================= */}
        <section className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold mb-3">
              <DollarSign className="w-3.5 h-3.5" />
              <span>Transparent Credit Pricing</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-display mb-3">
              Pay Only When You Find Signal
            </h2>
            <p className="text-sm text-slate-600">
              Start with 500 free credits upon registration. Only 10 credits per approved lead pushed to CRM.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto items-stretch">
            {/* Starter Plan */}
            <div className="p-6 rounded-2xl bg-white border border-slate-200 shadow-xs flex flex-col justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 mb-1">Starter Tier</h3>
                <p className="text-xs text-slate-500 mb-4">Ideal for individual SDRs or testing local signals.</p>
                <div className="flex items-baseline gap-1 mb-6">
                  <span className="text-3xl font-extrabold text-slate-900 font-display">$0</span>
                  <span className="text-xs text-slate-500">/ free on signup</span>
                </div>
                <ul className="space-y-2.5 text-xs text-slate-700">
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>500 Starter Credits included</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Live AI news scouting</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Direct CRM subaccount sync</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Verified decision-maker dossiers</span>
                  </li>
                </ul>
              </div>
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="mt-6 w-full py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-xs font-semibold text-slate-700 transition-all active:scale-95"
              >
                Claim 500 Credits Free
              </button>
            </div>

            {/* Growth Plan (Popular) */}
            <div className="p-6 rounded-2xl bg-white border-2 border-blue-600 relative flex flex-col justify-between shadow-md">
              <div className="absolute -top-3 right-6 px-3 py-0.5 rounded-full bg-blue-600 text-[10px] font-bold text-white uppercase tracking-wider shadow-xs">
                Most Popular
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 mb-1">Growth Operator</h3>
                <p className="text-xs text-slate-500 mb-4">For active founders, agencies & outbound teams.</p>
                <div className="flex items-baseline gap-1 mb-6">
                  <span className="text-3xl font-extrabold text-slate-900 font-display">$49</span>
                  <span className="text-xs text-slate-500">/ month</span>
                </div>
                <ul className="space-y-2.5 text-xs text-slate-800">
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span><strong>2,500 Credits</strong> per month</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Continuous automated background radar</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Unlimited Branch Out competitor graphs</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Custom CRM pipeline routing</span>
                  </li>
                </ul>
              </div>
              <button
                type="button"
                onClick={onOpenUpgrade}
                className="mt-6 w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-xs font-semibold text-white shadow-xs transition-all active:scale-95"
              >
                Upgrade to Growth
              </button>
            </div>

            {/* Agency / Enterprise */}
            <div className="p-6 rounded-2xl bg-white border border-slate-200 shadow-xs flex flex-col justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 mb-1">Agency Scale</h3>
                <p className="text-xs text-slate-500 mb-4">Multi-client subaccount routing and custom webhooks.</p>
                <div className="flex items-baseline gap-1 mb-6">
                  <span className="text-3xl font-extrabold text-slate-900 font-display">$149</span>
                  <span className="text-xs text-slate-500">/ month</span>
                </div>
                <ul className="space-y-2.5 text-xs text-slate-700">
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span><strong>10,000 Credits</strong> per month</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Multi-subaccount CRM routing</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Dedicated priority intelligence feeds</span>
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>Team seats & shared signal decks</span>
                  </li>
                </ul>
              </div>
              <button
                type="button"
                onClick={onOpenUpgrade}
                className="mt-6 w-full py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-xs font-semibold text-slate-700 transition-all active:scale-95"
              >
                Upgrade to Agency
              </button>
            </div>
          </div>
        </section>

        {/* =========================================================================
            REMOTE MCP SERVER SECTION
           ========================================================================= */}
        <section
          id="mcp-section"
          className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200 scroll-mt-12"
        >
          <div className="max-w-4xl mx-auto rounded-3xl bg-white border border-slate-200 p-6 sm:p-10 shadow-xs">
            <div className="text-center max-w-2xl mx-auto mb-8">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold mb-3">
                <Terminal className="w-3.5 h-3.5" />
                <span>Model Context Protocol (MCP)</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-display mb-3">
                Use TwinFlow Inside Claude, ChatGPT, Cursor &amp; Antigravity
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                Connect your AI assistant directly to TwinFlow&apos;s live remote MCP server with
                built-in OAuth 2.1 auto-discovery — no local CLI or extra setup required.
              </p>
            </div>

            <div className="max-w-2xl mx-auto space-y-5">
              {/* Copyable Endpoint Box */}
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <div className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white border border-slate-200 font-mono text-xs text-slate-900 truncate select-all">
                  {mcpServerUrl}
                </div>
                <button
                  type="button"
                  onClick={handleCopyMcpUrl}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer shrink-0"
                >
                  {copiedMcpUrl ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Copied URL</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy MCP URL</span>
                    </>
                  )}
                </button>
              </div>

              {/* Highlights */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-1">
                  <div className="font-bold text-slate-900">1-Click OAuth 2.1 Auto-Discovery</div>
                  <p className="text-slate-600 leading-relaxed">
                    Clients discover{' '}
                    <code className="font-mono text-[11px] text-blue-700">
                      /.well-known/oauth-protected-resource
                    </code>{' '}
                    automatically and prompt you to authorize access.
                  </p>
                </div>
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-1">
                  <div className="font-bold text-slate-900">8 Live Pipeline Tools</div>
                  <p className="text-slate-600 leading-relaxed">
                    Inspect your Lead Deck, run Live Scouts, approve &amp; sync to CRM, generate
                    Research Briefs, and broadcast Social News.
                  </p>
                </div>
              </div>

              {/* Primary Action */}
              <div className="flex justify-center pt-1">
                {user ? (
                  <button
                    type="button"
                    onClick={() => onNavigateProfile?.()}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer"
                  >
                    <Terminal className="w-4 h-4 text-blue-400" />
                    <span>View MCP Setup &amp; Personal Token</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenAuth('login')}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer"
                  >
                    <Terminal className="w-4 h-4 text-blue-400" />
                    <span>Sign In for MCP Setup</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* =========================================================================
            FAQ ACCORDION
           ========================================================================= */}
        <section className="py-16 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200 bg-white">
          <div className="text-center max-w-2xl mx-auto mb-10">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 font-display mb-3">
              Frequently Asked Questions
            </h2>
            <p className="text-sm text-slate-600">
              Clear answers to how TwinFlow fits into your outbound sales workflow.
            </p>
          </div>

          <div className="max-w-3xl mx-auto space-y-3">
            {[
              {
                q: 'What is a "Market Signal" or "Catalyst"?',
                a: 'A market signal is any public business event indicating growth, change, or capital availability — such as a company expanding into a new office, securing funding, winning a major contract, or hiring new executive leadership. Reaching out immediately after a catalyst yields 10x higher response rates than random cold outreach.',
              },
              {
                q: 'How does TwinFlow find these signals?',
                a: 'TwinFlow continuously scans thousands of regional and local news sources, business journals, industry periodicals, and press releases using advanced AI search calibration tailored to your exact industry and location.',
              },
              {
                q: 'What happens when I click "Approve" (swipe right)?',
                a: 'When you approve a card, TwinFlow pushes the company, the verified decision-maker (name, direct email, LinkedIn), and the customized AI outreach pitch straight into your CRM workspace as an active contact/opportunity. It deducts 10 credits and advances you to the next signal.',
              },
              {
                q: 'How do I connect my CRM?',
                a: 'You can connect your CRM in seconds by adding your Private Integration Token in the CRM Setup modal. Once added, every approved lead is immediately synced to your designated pipeline stage.',
              },
              {
                q: 'Can I target specific local cities or industries?',
                a: 'Yes! The setup wizard allows you to select your target sectors (from commercial real estate to healthcare and legal) and your target geography (from a specific metro area to nationwide).',
              },
              {
                q: 'What does the "Branch Out" feature do?',
                a: 'Branch Out uses our knowledge graph to discover sister decision-makers inside the same company or peer competitors in the same market, multiplying each signal into multiple warm pipeline opportunities.',
              },
              {
                q: 'Can I add TwinFlow as an MCP server in Claude, ChatGPT, or Cursor?',
                a: 'Yes! TwinFlow hosts a live remote MCP server at https://www.twinflow.co/mcp with OAuth 2.1 auto-discovery. Sign in and open Profile → Connect AI Assistants (MCP) to copy the MCP URL, JSON config, and your Personal TwinFlow Token (also used on the OAuth sign-in screen for Google Sign-In accounts).',
              },
            ].map((faq, idx) => (
              <div
                key={idx}
                className="rounded-xl bg-slate-50 border border-slate-200 overflow-hidden transition-colors"
              >
                <button
                  type="button"
                  onClick={() => toggleFaq(idx)}
                  className="w-full p-4 text-left flex items-center justify-between gap-4 hover:bg-slate-100/70"
                >
                  <span className="text-sm font-semibold text-slate-900">{faq.q}</span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-500 transition-transform duration-200 ${
                      activeFaq === idx ? 'rotate-180 text-blue-600' : ''
                    }`}
                  />
                </button>
                {activeFaq === idx && (
                  <div className="p-4 pt-0 text-xs text-slate-600 leading-relaxed border-t border-slate-200/50 bg-white">
                    {faq.a}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* =========================================================================
            BOTTOM CALL TO ACTION
           ========================================================================= */}
        <section className="py-20 px-4 sm:px-6 max-w-7xl mx-auto w-full text-center border-t border-slate-200">
          <div className="max-w-3xl mx-auto p-8 sm:p-12 rounded-3xl bg-blue-600 text-white shadow-xl relative overflow-hidden">
            <h2 className="text-2xl sm:text-4xl font-extrabold text-white font-display mb-4">
              Ready to Accelerate Your Outbound Pipeline?
            </h2>
            <p className="text-sm text-blue-100 max-w-xl mx-auto mb-8 leading-relaxed">
              Join founders, SDRs, and agencies using real-time market catalysts to book more meetings with less effort.
            </p>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => onOpenAuth('signup')}
                className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-white hover:bg-slate-50 text-blue-700 font-bold text-sm shadow-sm transition-all active:scale-95 flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4 text-blue-600" />
                <span>Create Free Account (+500 Credits)</span>
              </button>

              <button
                type="button"
                onClick={onLaunchDeck}
                className="w-full sm:w-auto px-7 py-3.5 rounded-xl bg-blue-700 hover:bg-blue-800 border border-blue-500 text-white font-semibold text-sm transition-all active:scale-95 flex items-center justify-center gap-2"
              >
                <Zap className="w-4 h-4 text-white" />
                <span>Launch Lead Deck</span>
              </button>
            </div>
          </div>
        </section>

        {/* =========================================================================
            FOOTER
           ========================================================================= */}
        <footer className="py-8 px-4 sm:px-6 max-w-7xl mx-auto w-full border-t border-slate-200 bg-white flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 rounded-lg bg-blue-600 flex items-center justify-center text-white">
              <Zap className="w-3.5 h-3.5 fill-white" />
            </div>
            <span className="font-bold text-slate-900 font-display">Twin<span className="text-blue-600">Flow</span></span>
            <span className="text-slate-300">•</span>
            <span>Autonomous Market Signal Intelligence & CRM Orchestration</span>
          </div>

          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={onLaunchDeck}
              className="hover:text-slate-900 transition-colors"
            >
              Lead Deck
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('demo-section')}
              className="hover:text-slate-900 transition-colors"
            >
              Live Demo
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('mcp-section')}
              className="hover:text-slate-900 transition-colors"
            >
              MCP Server
            </button>
            {onOpenCrmSettings && (
              <button
                type="button"
                onClick={onOpenCrmSettings}
                className="hover:text-slate-900 transition-colors"
              >
                CRM Setup
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="hover:text-slate-900 transition-colors"
            >
              Sign In
            </button>
            <a href="/privacy" className="hover:text-slate-900 transition-colors">
              Privacy
            </a>
            <a href="/terms" className="hover:text-slate-900 transition-colors">
              Terms
            </a>
          </div>
        </footer>
      </div>
    </div>
  );
};
