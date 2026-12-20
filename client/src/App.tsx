import React, { useState, useEffect, useCallback, useRef } from 'react';
import confetti from 'canvas-confetti';
import { INITIAL_LEADS } from './data/mockLeads';
import type {
  LeadCardData,
  SwipeAction,
  SwipeStats,
  ApiDeckResponse,
  ApiActionResponse,
  ApiSignalItem,
  SignalCategory,
  UserProfile,
  DecisionMaker,
  PipelineTrace,
} from './types/lead';
import type { Campaign, CampaignsResponse } from './types/campaign';
import { Header } from './components/Header';
import { StatsBar } from './components/StatsBar';
import { DeckView } from './components/DeckView';
import { ActionControls } from './components/ActionControls';
import { DeckQueueList } from './components/DeckQueueList';
import { LeadDetailPane } from './components/LeadDetailPane';
import { PitchEditorModal } from './components/PitchEditorModal';
import { HelpModal } from './components/HelpModal';
import { AdminModal } from './components/AdminModal';
import { UpgradeModal } from './components/UpgradeModal';
import { GhlSettingsModal } from './components/GhlSettingsModal';
import { BranchOutModal } from './components/BranchOutModal';
import { AuthModal } from './components/AuthModal';
import { OnboardingModal } from './components/OnboardingModal';
import { LandingPage } from './components/LandingPage';
import { ProfilePage } from './components/ProfilePage';
import { ContactsPage } from './components/ContactsPage';
import { EmailsPage } from './components/EmailsPage';
import { MakeNewsModal } from './components/MakeNewsModal';
import { PipelineInspectorModal } from './components/PipelineInspectorModal';
import { AddArticleModal } from './components/AddArticleModal';
import { AddCompanyModal } from './components/AddCompanyModal';
import { ScanPhotoModal } from './components/ScanPhotoModal';
import { playSound } from './utils/audio';
import { authFetch } from './utils/api';
import { Radio, Check, AlertCircle } from 'lucide-react';
import { LegalPage } from './components/LegalPage';
import { articleSourceLabel, formatPublishedAgo } from './utils/publishedAt';
import { ErrorBoundary } from './components/ErrorBoundary';

function mapApiSignalToLead(item: ApiSignalItem): LeadCardData {
  const hostname = articleSourceLabel(item.sourceUrl, 'Market Wire');

  const bodyWords = item.outreachDraft?.body ? item.outreachDraft.body.split(/\s+/).length : 50;
  const readSeconds = Math.max(25, Math.ceil((bodyWords / 180) * 60));

  const cleanCompany = (item.companyName || '')
    .replace(/^(?:news|press\s*release|media\s*release|release|update|announcement)\s*[|:\-\u2013\u2014]\s*/i, '')
    .trim() || item.companyName;

  const primaryContact: DecisionMaker = {
    id: item.contact?.id || `dm-${item.id}`,
    name: item.contact?.name || '',
    title: item.contact?.title || '',
    company: cleanCompany,
    email: item.contact?.email || undefined,
    linkedinUrl: item.contact?.linkedinUrl || undefined,
    avatarUrl: item.contact?.avatarUrl || undefined,
    isEnriched: Boolean(item.contact?.email || item.contact?.linkedinUrl),
  };

  const allContacts: DecisionMaker[] = (item.contacts && item.contacts.length > 0)
    ? item.contacts.map((c) => ({
        id: c.id,
        name: c.name,
        title: c.title,
        company: item.companyName,
        email: c.email || undefined,
        linkedinUrl: c.linkedinUrl || undefined,
        avatarUrl: c.avatarUrl || undefined,
        isEnriched: Boolean(c.email || c.linkedinUrl || c.isEnriched),
      }))
    : [primaryContact];

  const defaultSummary = item.summaryBullets && item.summaryBullets.length > 0
    ? `${item.companyName} reported a key ${item.signalType.toLowerCase()} milestone: ${item.summaryBullets[0]}. This operational catalyst triggers immediate strategic outreach.`
    : `${item.signalType} catalyst reported for ${item.companyName}.`;

  return {
    id: item.id,
    parentSignalId: item.parentSignalId || null,
    headline: item.title,
    companyName: cleanCompany,
    source: hostname,
    sourceUrl: item.sourceUrl,
    publishedAgo: item.parentSignalId ? 'Branched Lead' : formatPublishedAgo(item.publishedAt),
    category: item.signalType as SignalCategory,
    fitScore: typeof item.fitScore === 'number' ? item.fitScore : 75,
    whyMatched: item.whyMatched || undefined,
    summaryBullets:
      item.summaryBullets && item.summaryBullets.length > 0
        ? item.summaryBullets
        : [
            'Significant executive or market trigger detected',
            'Substantial operational scaling underway',
            'Immediate outbound pipeline opportunity',
          ],
    articleSummary: item.articleSummary || defaultSummary,
    decisionMaker: primaryContact,
    contacts: allContacts,
    emailDraft: {
      id: item.outreachDraft?.id,
      subject: item.outreachDraft?.subject || `quick question re: ${item.companyName}`,
      body: (
        item.outreachDraft?.body ||
        `Hi ${primaryContact.name && !/^(verified|executive|decision|target|unknown)$/i.test(primaryContact.name.split(' ')[0]) ? primaryContact.name.split(' ')[0] : 'there'},\n\nI saw the recent news regarding ${item.companyName}'s ${item.signalType.toLowerCase()} milestone ("${item.title.slice(0, 70)}"). Would you be open to a brief conversation on how we can support your team as this unfolds?\n\nBest regards,`
      )
        .replace(/\\r\\n/g, '\n')
        .replace(/\\n/g, '\n'),
      cta: 'Connect re: offerings',
      estimatedReadTime: `${readSeconds} sec read`,
    },
    rawSignalSummary: `${item.signalType} trigger for ${item.companyName}. Verified decision-maker: ${item.contact?.name || 'Key Executive'}.`,
    tags: [
      item.signalType,
      item.companyName,
      item.parentSignalId ? 'Branched Node' : 'Live Trigger',
      'Verified',
    ],
    industryTags: item.industryTags || [],
  };
}

export const App: React.FC = () => {
  const [leads, setLeads] = useState<LeadCardData[]>(INITIAL_LEADS);
  const [demoLeads, setDemoLeads] = useState<LeadCardData[]>([]);
  const [history, setHistory] = useState<{ lead: LeadCardData; action: SwipeAction }[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [helpOpen, setHelpOpen] = useState(false);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [ghlSettingsOpen, setGhlSettingsOpen] = useState(false);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [editingLead, setEditingLead] = useState<LeadCardData | null>(null);
  const [mobileDetailLead, setMobileDetailLead] = useState<LeadCardData | null>(null);
  const [branchModalLead, setBranchModalLead] = useState<LeadCardData | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(() =>
    typeof window !== 'undefined' ? localStorage.getItem('twinflow_session_token') : null
  );
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'signup' | 'login'>('login');
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [activeCampaignId, setActiveCampaignId] = useState<string | null>(null);
  const [campaignModalOpen, setCampaignModalOpen] = useState(false);
  const [campaignModalMode, setCampaignModalMode] = useState<'create' | 'edit'>('create');
  const [selectedCampaignForEdit, setSelectedCampaignForEdit] = useState<Campaign | null>(null);
  const [serverOnline, setServerOnline] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isScouting, setIsScouting] = useState(false);
  const [isEnrichingMissing, setIsEnrichingMissing] = useState(false);
  const activePollJobRef = useRef<string | null>(null);
  const [pendingEnrichmentJob, setPendingEnrichmentJob] = useState<{ id: string; message: string } | null>(null);
  const [scoutToast, setScoutToast] = useState<{
    message: string;
    type: 'success' | 'info' | 'error';
    showInspect?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!scoutToast || isScouting) return;
    const timer = setTimeout(() => setScoutToast(null), 5000);
    return () => clearTimeout(timer);
  }, [scoutToast, isScouting]);
  const [makeNewsModalOpen, setMakeNewsModalOpen] = useState(false);
  const [addArticleOpen, setAddArticleOpen] = useState(false);
  const [addCompanyOpen, setAddCompanyOpen] = useState(false);
  const [scanPhotoOpen, setScanPhotoOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [pipelineTrace, setPipelineTrace] = useState<PipelineTrace | null>(null);
  const [isLoadingTrace, setIsLoadingTrace] = useState(false);

  const [stats, setStats] = useState<SwipeStats>({
    approvedCount: 0,
    passedCount: 0,
    remainingCount: INITIAL_LEADS.length,
    streak: 0,
    creditsRemaining: 500,
    totalPoints: 0,
    branchCombo: 0,
  });

  const [currentView, setCurrentView] = useState<'landing' | 'deck' | 'contacts' | 'emails' | 'profile'>(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash.split('?')[0];
      if (hash === '#deck') return 'deck';
      if (hash === '#contacts') return 'contacts';
      if (hash === '#emails') return 'emails';
      if (hash === '#profile') return 'profile';
      if (localStorage.getItem('twinflow_session_token')) return 'deck';
    }
    return 'landing';
  });

  const handleNavigate = useCallback(
    (view: 'landing' | 'deck' | 'contacts' | 'emails' | 'profile') => {
      const isSignedIn = Boolean(
        userProfile ||
          sessionToken ||
          (typeof window !== 'undefined' && localStorage.getItem('twinflow_session_token'))
      );
      const targetView = view === 'landing' && isSignedIn ? 'deck' : view;
      setCurrentView(targetView);
      if (typeof window !== 'undefined') {
        window.location.hash =
          targetView === 'deck'
            ? '#deck'
            : targetView === 'contacts'
            ? '#contacts'
            : targetView === 'emails'
            ? '#emails'
            : targetView === 'profile'
            ? '#profile'
            : '';
      }
    },
    [userProfile, sessionToken]
  );

  const handleLaunchDeck = useCallback(() => {
    handleNavigate('deck');
  }, [handleNavigate]);

  // Redirect signed-in users directly to the campaign / Lead Deck view instead of the landing page
  useEffect(() => {
    if (userProfile && currentView === 'landing') {
      setCurrentView('deck');
      if (typeof window !== 'undefined' && window.location.hash !== '#deck') {
        window.location.hash = '#deck';
      }
    }
  }, [userProfile, currentView]);

  useEffect(() => {
    const handleHash = () => {
      const hash = window.location.hash.split('?')[0];
      if (hash === '#deck') {
        setCurrentView('deck');
      } else if (hash === '#contacts') {
        setCurrentView('contacts');
      } else if (hash === '#emails') {
        setCurrentView('emails');
      } else if (hash === '#profile') {
        setCurrentView('profile');
      } else if (!hash || hash === '#home') {
        const isSignedIn = Boolean(
          sessionToken || localStorage.getItem('twinflow_session_token')
        );
        if (isSignedIn) {
          setCurrentView('deck');
          window.location.hash = '#deck';
        } else {
          setCurrentView('landing');
        }
      }
    };
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, [sessionToken]);

  // Fetch operator profile & CRM connection status
  const fetchUserProfile = useCallback(async () => {
    try {
      const token = sessionToken || localStorage.getItem('twinflow_session_token');
      if (!token) {
        setUserProfile(null);
        return;
      }
      const res = await authFetch('/api/user/profile');
      if (res.ok) {
        const data = (await res.json()) as { success: boolean; user?: UserProfile };
        if (data.success && data.user) {
          setUserProfile(data.user);
          setStats((prev) => ({
            ...prev,
            creditsRemaining: data.user!.creditBalance,
            streak: data.user!.streakCount,
            totalPoints: data.user!.totalPoints,
          }));
          if (!data.user.onboardingCompleted) {
            setSelectedCampaignForEdit(null);
            setCampaignModalMode('create');
            setCampaignModalOpen(true);
            setOnboardingOpen(true);
          }
        } else {
          setUserProfile(null);
        }
      } else {
        localStorage.removeItem('twinflow_session_token');
        setSessionToken(null);
        setUserProfile(null);
      }
    } catch {
      // Local fallback
    }
  }, [sessionToken]);

  // Handle HighLevel OAuth redirect callback query params (?ghl_oauth=connected or ?ghl_oauth=error)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const hashPart = window.location.hash.includes('?') ? window.location.hash.split('?')[1] : '';
    const hashParams = new URLSearchParams(hashPart);
    const ghlStatus = url.searchParams.get('ghl_oauth') || hashParams.get('ghl_oauth');
    const gmailStatus = url.searchParams.get('gmail_oauth') || hashParams.get('gmail_oauth');
    const oauthMsg = url.searchParams.get('message') || hashParams.get('message');

    if (ghlStatus === 'connected') {
      confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
      fetchUserProfile();
      setGhlSettingsOpen(true);
      setCurrentView('profile');
      const cleanUrl = window.location.origin + window.location.pathname + '#profile';
      window.history.replaceState({}, document.title, cleanUrl);
    } else if (ghlStatus === 'error') {
      alert(`HighLevel OAuth Error: ${oauthMsg || 'Failed to complete authorization'}`);
      setGhlSettingsOpen(true);
      setCurrentView('profile');
      const cleanUrl = window.location.origin + window.location.pathname + '#profile';
      window.history.replaceState({}, document.title, cleanUrl);
    } else if (gmailStatus === 'connected') {
      confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
      fetchUserProfile();
      setCurrentView('profile');
      const cleanUrl = window.location.origin + window.location.pathname + '#profile';
      window.history.replaceState({}, document.title, cleanUrl);
    } else if (gmailStatus === 'error') {
      alert(`Gmail OAuth Error: ${oauthMsg || 'Failed to connect Gmail account'}`);
      setCurrentView('profile');
      const cleanUrl = window.location.origin + window.location.pathname + '#profile';
      window.history.replaceState({}, document.title, cleanUrl);
    }
  }, [fetchUserProfile]);

  // Fetch user campaigns from GET /api/campaigns
  const fetchCampaigns = useCallback(async (customToken?: string) => {
    try {
      const res = await authFetch('/api/campaigns', {
        headers: customToken ? { Authorization: `Bearer ${customToken}` } : {},
      });
      if (!res.ok) return;
      const data = (await res.json()) as CampaignsResponse;
      if (data.success && Array.isArray(data.campaigns)) {
        setCampaigns(data.campaigns);
        const active =
          data.activeCampaignId ||
          data.campaigns.find((c) => c.isActive)?.id ||
          (data.campaigns[0] ? data.campaigns[0].id : null);
        setActiveCampaignId(active);
        const token = customToken || localStorage.getItem('twinflow_session_token');
        if (token && data.campaigns.length === 0) {
          setSelectedCampaignForEdit(null);
          setCampaignModalMode('create');
          setCampaignModalOpen(true);
          setOnboardingOpen(true);
        }
      }
    } catch (err) {
      console.warn('Could not fetch campaigns:', err);
    }
  }, []);

  // Fetch signals deck from GET /api/signals/deck
  const fetchDeck = useCallback(async (customToken?: string, campaignIdOverride?: string) => {
    setIsLoading(true);
    const targetCampId = campaignIdOverride !== undefined ? campaignIdOverride : activeCampaignId;
    try {
      const queryParam = targetCampId ? `?campaignId=${encodeURIComponent(targetCampId)}` : '';
      const res = await authFetch(`/api/signals/deck${queryParam}`, {
        headers: customToken ? { Authorization: `Bearer ${customToken}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: ApiDeckResponse = await res.json();

      if (data.success && Array.isArray(data.signals)) {
        if (data.signals.length > 0) {
          const mapped = data.signals.map(mapApiSignalToLead);
          setLeads(mapped);
          setDemoLeads([]);
          setServerOnline(true);
          if (data.user) {
            setStats((prev) => ({
              ...prev,
              remainingCount: mapped.length,
              creditsRemaining: data.user.creditBalance,
              streak: data.user.streakCount,
              totalPoints: data.user.totalPoints,
              ...(typeof data.approvedCount === 'number' ? { approvedCount: data.approvedCount } : {}),
            }));
          }
        } else {
          setLeads([]);
          setDemoLeads(Array.isArray(data.demoSignals) ? data.demoSignals.map(mapApiSignalToLead) : []);
          setServerOnline(true);
          if (data.user) {
            setStats((prev) => ({
              ...prev,
              remainingCount: 0,
              creditsRemaining: data.user.creditBalance,
              streak: data.user.streakCount,
              totalPoints: data.user.totalPoints,
              ...(typeof data.approvedCount === 'number' ? { approvedCount: data.approvedCount } : {}),
            }));
          }
        }
        if (data.activeEnrichmentJob?.id && activePollJobRef.current !== data.activeEnrichmentJob.id) {
          setPendingEnrichmentJob({
            id: data.activeEnrichmentJob.id,
            message: data.activeEnrichmentJob.message || 'Discovering contacts & emails...',
          });
        }
      } else {
        setServerOnline(true);
      }
    } catch (err) {
      console.warn('Backend /api/signals/deck unavailable or local fallback active:', err);
      setServerOnline(false);
    } finally {
      setIsLoading(false);
    }
  }, [activeCampaignId]);

  useEffect(() => {
    fetchDeck();
    fetchUserProfile();
    fetchCampaigns();
  }, [fetchDeck, fetchUserProfile, fetchCampaigns]);

  const triggerConfetti = () => {
    confetti({
      particleCount: 80,
      spread: 70,
      origin: { y: 0.7 },
      colors: ['#6366f1', '#10b981', '#a855f7', '#38bdf8'],
    });
  };

  const fetchPipelineTrace = async () => {
    try {
      setIsLoadingTrace(true);
      const res = await authFetch('/api/signals/pipeline-trace');
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.trace) {
          setPipelineTrace(data.trace);
        }
      }
    } catch (err) {
      console.error('Error fetching pipeline trace:', err);
    } finally {
      setIsLoadingTrace(false);
    }
  };

  const handleOpenInspector = () => {
    setInspectorOpen(true);
    fetchPipelineTrace();
  };

  const pollManualMultiJob = useCallback(async (jobId: string, initialMsg: string) => {
    if (activePollJobRef.current === jobId) return;
    activePollJobRef.current = jobId;
    setIsEnrichingMissing(true);
    setScoutToast({ message: initialMsg, type: 'info' });
    let consecutiveErrors = 0;
    try {
      for (let attempt = 0; attempt < 90; attempt += 1) {
        await new Promise((r) => setTimeout(r, 1200));
        const statusRes = await authFetch(`/api/signals/ingest/status/${jobId}`);
        if (!statusRes.ok) {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 3) break;
          continue;
        }
        consecutiveErrors = 0;
        const statusData = await statusRes.json();
        const job = statusData?.job;
        if (!job) break;
        if (job.status === 'completed') {
          await fetchDeck();
          setScoutToast({ message: job.message || 'All prospects enriched with contacts!', type: 'success' });
          return;
        }
        if (job.status === 'failed') {
          setScoutToast({ message: job.error || 'Contact enrichment failed.', type: 'error' });
          return;
        }
        if (job.message) {
          setScoutToast({ message: job.message, type: 'info' });
        }
        if (attempt > 0 && attempt % 3 === 0) {
          await fetchDeck();
        }
      }
      await fetchDeck();
    } finally {
      if (activePollJobRef.current === jobId) {
        activePollJobRef.current = null;
      }
      setIsEnrichingMissing(false);
    }
  }, [fetchDeck]);

  useEffect(() => {
    if (!pendingEnrichmentJob) return;
    const job = pendingEnrichmentJob;
    setPendingEnrichmentJob(null);
    void pollManualMultiJob(job.id, job.message);
  }, [pendingEnrichmentJob, pollManualMultiJob]);

  const handleEnrichMissingContacts = useCallback(async () => {
    if (isEnrichingMissing) return;
    setIsEnrichingMissing(true);
    setScoutToast({ message: 'Starting contact & email discovery for queued leads...', type: 'info' });
    try {
      const res = await authFetch('/api/signals/enrich-missing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaignId: activeCampaignId || undefined }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setScoutToast({ message: data?.message || data?.error || 'Could not start contact discovery.', type: 'error' });
        setIsEnrichingMissing(false);
        return;
      }
      await fetchDeck();
      if (data.async && data.jobId) {
        setIsEnrichingMissing(false);
        void pollManualMultiJob(data.jobId, data.message || 'Discovering contacts & emails...');
      } else {
        setScoutToast({ message: data.message || 'Contact discovery complete.', type: 'success' });
        setIsEnrichingMissing(false);
      }
    } catch (err) {
      console.error('Error enriching missing contacts:', err);
      setScoutToast({ message: 'Contact discovery failed. Please try again.', type: 'error' });
      setIsEnrichingMissing(false);
    }
  }, [activeCampaignId, fetchDeck, isEnrichingMissing, pollManualMultiJob]);

  // Handle PWA Web Share Target (?share=1&url=...&title=...&text=...) and Bookmarklet (?addUrl=...)
  useEffect(() => {
    if (typeof window === 'undefined' || !userProfile) return;
    const params = new URLSearchParams(window.location.search);
    const sharedUrl = (params.get('addUrl') || params.get('url') || '').trim();
    const sharedText = (params.get('text') || '').trim();
    const sharedTitle = (params.get('title') || '').trim();
    const isShare = params.get('share') === '1' || Boolean(params.get('addUrl'));
    if (!isShare || (!sharedUrl && !sharedText && !sharedTitle)) return;

    const extractedUrl = sharedUrl || (sharedText.match(/https?:\/\/\S+/)?.[0] || '');
    const cleanSearchUrl = new URL(window.location.href);
    ['share', 'addUrl', 'url', 'title', 'text'].forEach((k) => cleanSearchUrl.searchParams.delete(k));
    window.history.replaceState({}, '', `${cleanSearchUrl.pathname}${cleanSearchUrl.search}${cleanSearchUrl.hash}`);

    setCurrentView('deck');
    setScoutToast({ message: 'Adding shared article to your Lead Deck...', type: 'info' });
    authFetch('/api/signals/quick-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: extractedUrl || undefined,
        title: sharedTitle || undefined,
        text: extractedUrl ? undefined : sharedText || undefined,
        sourceLabel: params.get('addUrl') ? 'Bookmarklet' : 'Mobile Share',
      }),
    })
      .then((r) => r.json())
      .then(async (data) => {
        if (data?.success) {
          await fetchDeck();
          if (data.async && data.jobId) {
            await pollManualMultiJob(data.jobId, data.message);
          } else {
            setScoutToast({ message: data.message || 'Added shared prospect!', type: data.duplicate ? 'info' : 'success' });
          }
        } else {
          setScoutToast({ message: data?.message || data?.error || 'Could not add shared article.', type: 'error' });
        }
      })
      .catch(() => {
        setScoutToast({ message: 'Network error adding shared article.', type: 'error' });
      });
  }, [userProfile, fetchDeck]);

  // Trigger real ingestion pipeline (AI Search & Enrichment)
  const handleScoutNews = async (batchLimit?: number) => {
    if (isScouting) return;
    setIsScouting(true);
    const limit = batchLimit && Number.isFinite(batchLimit) ? Math.max(1, Math.min(batchLimit, 10)) : 3;
    setScoutToast({
      message: `Scouting market signals via AI Search & Enrichment (${limit} leads)...`,
      type: 'info',
    });

    try {
      const activeQuery =
        userProfile?.icpQuery ||
        campaigns.find((c) => c.id === activeCampaignId)?.icpQuery ||
        '';
      const res = await authFetch('/api/signals/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          limit,
          async: true,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      let data = await res.json();

      // Poll D1-backed scout job (each poll advances 1 winner article cleanly under Worker limits)
      if (data.async && data.status === 'completed' && data.result) {
        data = data.result;
      } else if (data.async && data.jobId) {
        const jobId = data.jobId;
        let completed = false;
        for (let attempt = 0; attempt < 90; attempt++) {
          await new Promise((r) => setTimeout(r, 1200));
          const statusRes = await authFetch(`/api/signals/ingest/status/${jobId}`);
          if (!statusRes.ok) continue;
          const statusData = await statusRes.json();
          const job = statusData.job;
          if (!job) continue;
          if (job.status === 'running') {
            setScoutToast({
              message: `${job.message || 'Scouting...'} (${job.progress || 40}%)`,
              type: 'info',
            });
            continue;
          }
          if (job.status === 'failed') {
            throw new Error(job.error || 'Scouting failed');
          }
          if (job.status === 'completed' && job.result) {
            data = job.result;
            completed = true;
            break;
          }
        }
        if (!completed) {
          throw new Error('Scout timed out waiting for completion.');
        }
      }

      if (data.success) {
        if (typeof data.creditBalance === 'number') {
          setStats((prev) => ({ ...prev, creditsRemaining: data.creditBalance }));
        }
        if (data.telemetry?.auditLog) {
          setPipelineTrace({
            timestamp: new Date().toISOString(),
            query: activeQuery,
            location: userProfile?.targetLocation || 'Target Market',
            telemetry: data.telemetry,
            auditLog: data.telemetry.auditLog,
          });
        }
        if (data.ingestedCount > 0) {
          setScoutToast({
            message: data.message || `AI Scout successfully enriched ${data.ingestedCount} new signals!`,
            type: 'success',
            showInspect: true,
          });
          if (soundEnabled) playSound('streak');
          triggerConfetti();
        } else {
          setScoutToast({
            message:
              data.message ||
              'Scout complete: No new unread articles matching this query.',
            type: 'info',
            showInspect: true,
          });
        }
        await fetchDeck();
        await fetchCampaigns();
      } else {
        setScoutToast({
          message: data.error || 'Signal ingestion encountered an issue.',
          type: 'error',
          showInspect: true,
        });
      }
    } catch (err) {
      console.error('Error scouting news signals:', err);
      setScoutToast({
        message: 'Could not connect to backend ingestion pipeline.',
        type: 'error',
      });
    } finally {
      setIsScouting(false);
      setTimeout(() => setScoutToast(null), 6000);
    }
  };

  // Top-up dev credits
  const handleReplenishDevCredits = async (amount: number) => {
    try {
      const res = await authFetch('/api/signals/credits/replenish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          setStats((prev) => ({
            ...prev,
            creditsRemaining: data.creditBalance,
          }));
          setScoutToast({
            message: `Added +${amount} credits! New balance: ${data.creditBalance}`,
            type: 'success',
          });
          if (soundEnabled) playSound('streak');
          triggerConfetti();
          setUpgradeModalOpen(false);
        }
      }
    } catch (err) {
      console.error('Replenish credits error:', err);
    }
  };

  const handleAuthSuccess = (user: UserProfile, token: string) => {
    localStorage.setItem('twinflow_session_token', token);
    setSessionToken(token);
    setUserProfile(user);
    setStats((prev) => ({
      ...prev,
      creditsRemaining: user.creditBalance,
      streak: user.streakCount,
      totalPoints: user.totalPoints,
    }));
    setScoutToast({
      message: `Signed in as ${user.name || user.email}!`,
      type: 'success',
    });
    setCurrentView('deck');
    if (typeof window !== 'undefined') {
      window.location.hash = '#deck';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (!user.onboardingCompleted) {
      setSelectedCampaignForEdit(null);
      setCampaignModalMode('create');
      setCampaignModalOpen(true);
      setOnboardingOpen(true);
    }
    fetchCampaigns(token);
    fetchDeck(token);
  };

  const handleLogout = async () => {
    const token = localStorage.getItem('twinflow_session_token');
    if (token) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    localStorage.removeItem('twinflow_session_token');
    setSessionToken(null);
    setUserProfile(null);
    setCampaigns([]);
    setActiveCampaignId(null);
    setCurrentView('landing');
    if (typeof window !== 'undefined') {
      window.location.hash = '';
      if (window.location.search || window.location.pathname !== '/') {
        window.history.pushState(null, '', '/');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setStats({
      approvedCount: 0,
      passedCount: 0,
      remainingCount: INITIAL_LEADS.length,
      streak: 0,
      creditsRemaining: 500,
      totalPoints: 0,
      branchCombo: 0,
    });
    setLeads(INITIAL_LEADS);
    setScoutToast({
      message: 'You have been signed out.',
      type: 'info',
    });
  };

  const handleSelectCampaign = async (campaignId: string) => {
    setActiveCampaignId(campaignId);
    setCampaigns((prev) =>
      prev.map((c) => ({ ...c, isActive: c.id === campaignId }))
    );
    try {
      const res = await authFetch(`/api/campaigns/${campaignId}/activate`, {
        method: 'POST',
      });
      if (res.ok) {
        const data = await res.json();
        if (data.user) {
          setUserProfile(data.user);
        }
      }
    } catch (err) {
      console.warn('Failed to persist active campaign:', err);
    }
    await fetchDeck(undefined, campaignId);
    const selected = campaigns.find((c) => c.id === campaignId);
    if (selected) {
      setScoutToast({
        message: `Campaign switched to: "${selected.name}"`,
        type: 'info',
      });
    }
  };

  const handleOpenCreateCampaign = () => {
    setSelectedCampaignForEdit(null);
    setCampaignModalMode('create');
    setCampaignModalOpen(true);
  };

  const handleOpenEditCampaign = (campaign: Campaign) => {
    setSelectedCampaignForEdit(campaign);
    setCampaignModalMode('edit');
    setCampaignModalOpen(true);
  };

  const handleCampaignModalComplete = async (
    updatedUser: UserProfile,
    savedCampaign?: Campaign
  ) => {
    setUserProfile(updatedUser);
    setCampaignModalOpen(false);
    setOnboardingOpen(false);
    setStats((prev) => ({
      ...prev,
      creditsRemaining: updatedUser.creditBalance,
    }));
    const token = localStorage.getItem('twinflow_session_token') || undefined;
    await fetchCampaigns(token);
    if (savedCampaign) {
      setActiveCampaignId(savedCampaign.id);
      await fetchDeck(token, savedCampaign.id);
      setScoutToast({
        message:
          campaignModalMode === 'edit'
            ? `Campaign "${savedCampaign.name}" updated!`
            : `Campaign "${savedCampaign.name}" created and loaded!`,
        type: 'success',
      });
    } else {
      await fetchDeck(token);
      setScoutToast({
        message: 'Targeting calibrated! Initialized signal deck.',
        type: 'success',
      });
    }
    setCurrentView('deck');
    if (typeof window !== 'undefined') {
      window.location.hash = '#deck';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    triggerConfetti();
  };

  // Branch Out Scout multiplier handler
  const handleBranchScouted = (
    newCard: ApiSignalItem,
    pointsAwarded: number,
    creditsDeducted: number,
    combo: number
  ) => {
    const mapped = mapApiSignalToLead(newCard);
    setLeads((prev) => [mapped, ...prev]);
    setStats((prev) => ({
      ...prev,
      creditsRemaining: Math.max(0, prev.creditsRemaining - creditsDeducted),
      totalPoints: prev.totalPoints + pointsAwarded,
      branchCombo: combo,
      remainingCount: prev.remainingCount + 1,
    }));
    setScoutToast({
      message: `Branch Scouted: "${newCard.companyName}" added to top of deck (-${creditsDeducted} credits, +${pointsAwarded} XP)!`,
      type: 'success',
    });
    if (soundEnabled) playSound('streak');
    triggerConfetti();
  };

  const handleSwipe = useCallback(
    async (action: SwipeAction) => {
      if (leads.length === 0) return;

      const swipedLead = leads[0];

      // Pre-flight checks for approval
      if (action === 'approve') {
        if (!userProfile) {
          // Demo Mode: simulate interactive swipe without debiting real account or pushing to CRM
          const remaining = leads.slice(1);
          if (soundEnabled) playSound('approve');
          setHistory((prev) => [...prev, { lead: swipedLead, action }]);
          setLeads(remaining);

          setStats((prev) => {
            const newStreak = prev.streak + 1;
            if (newStreak > 0 && newStreak % 3 === 0) {
              if (soundEnabled) playSound('streak');
              triggerConfetti();
            }
            return {
              ...prev,
              approvedCount: prev.approvedCount + 1,
              remainingCount: remaining.length,
              streak: newStreak,
              creditsRemaining: Math.max(0, prev.creditsRemaining - 10),
              totalPoints: prev.totalPoints + 50,
            };
          });

          setScoutToast({
            message: 'Demo: Lead Approved (+50 XP)! Sign up or log in to sync real leads with your CRM.',
            type: 'success',
          });

          if (remaining.length === 0) {
            triggerConfetti();
          }
          return;
        }

        if (!userProfile.hasCustomGhlKey && !userProfile.isGhlConnected) {
          setScoutToast({
            message: 'CRM Private Token required. Please configure your key in CRM Settings before approving.',
            type: 'error',
          });
          setGhlSettingsOpen(true);
          return;
        }

        if (stats.creditsRemaining < 10) {
          setScoutToast({
            message: 'Out of credits! Minimum 10 credits required to approve & push to CRM.',
            type: 'error',
          });
          setUpgradeModalOpen(true);
          return;
        }
      }

      const remaining = leads.slice(1);

      if (soundEnabled) {
        playSound(action);
      }

      setHistory((prev) => [...prev, { lead: swipedLead, action }]);
      setLeads(remaining);

      // Trigger animated toast immediately
      if (action === 'approve') {
        setScoutToast({
          message: 'Lead Pushed to CRM (-10 credits)',
          type: 'success',
        });
      }

      // Optimistic client update
      setStats((prev) => {
        const isApproved = action === 'approve';
        const newApproved = isApproved ? prev.approvedCount + 1 : prev.approvedCount;
        const newPassed = !isApproved ? prev.passedCount + 1 : prev.passedCount;
        const newStreak = isApproved ? prev.streak + 1 : 0;
        const newCredits = isApproved ? Math.max(0, prev.creditsRemaining - 10) : prev.creditsRemaining;
        const newPoints = isApproved ? prev.totalPoints + 50 : prev.totalPoints;

        if (isApproved && newStreak > 0 && newStreak % 3 === 0) {
          if (soundEnabled) playSound('streak');
          triggerConfetti();
        }

        return {
          ...prev,
          approvedCount: newApproved,
          passedCount: newPassed,
          remainingCount: remaining.length,
          streak: newStreak,
          creditsRemaining: newCredits,
          totalPoints: newPoints,
        };
      });

      if (remaining.length === 0) {
        triggerConfetti();
      }

      // Hit POST /api/signals/:id/action
      try {
        const res = await authFetch(`/api/signals/${swipedLead.id}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            customSubject: swipedLead.emailDraft.subject,
            customBody: swipedLead.emailDraft.body,
          }),
        });

        if (res.ok) {
          const data: ApiActionResponse = await res.json();
          if (data.success && data.user) {
            // Update dynamic streak and points directly from database
            setStats((prev) => ({
              ...prev,
              creditsRemaining: data.user.creditBalance,
              streak: data.user.streakCount,
              totalPoints: data.user.totalPoints,
            }));
            if (data.message) {
              setScoutToast({
                message: data.message,
                type: 'success',
              });
            }
          }
        } else {
          const errData = await res.json().catch(() => ({}));
          if (errData.insufficientCredits) {
            setScoutToast({
              message: 'Insufficient credits. Upgrade to continue approving.',
              type: 'error',
            });
            setUpgradeModalOpen(true);
          } else if (errData.crmNotConnected) {
            setScoutToast({
              message: 'CRM integration required before approving leads.',
              type: 'error',
            });
            setGhlSettingsOpen(true);
          } else {
            setScoutToast({
              message: errData.error || 'Failed to sync lead to CRM.',
              type: 'error',
            });
          }
        }
      } catch (err) {
        console.warn(`Could not sync action to /api/signals/${swipedLead.id}/action:`, err);
      }
    },
    [leads, soundEnabled, stats.creditsRemaining]
  );

  const handleUndo = useCallback(() => {
    if (history.length === 0) return;

    const last = history[history.length - 1];
    const newHistory = history.slice(0, history.length - 1);

    if (soundEnabled) {
      playSound('undo');
    }

    setLeads((prev) => [last.lead, ...prev]);
    setHistory(newHistory);

    setStats((prev) => {
      const wasApproved = last.action === 'approve';
      return {
        ...prev,
        approvedCount: wasApproved ? Math.max(0, prev.approvedCount - 1) : prev.approvedCount,
        passedCount: !wasApproved ? Math.max(0, prev.passedCount - 1) : prev.passedCount,
        remainingCount: prev.remainingCount + 1,
        streak: wasApproved ? Math.max(0, prev.streak - 1) : prev.streak,
        creditsRemaining: wasApproved ? prev.creditsRemaining + 10 : prev.creditsRemaining,
        totalPoints: wasApproved ? Math.max(0, prev.totalPoints - 50) : prev.totalPoints,
      };
    });
  }, [history, soundEnabled]);

  const handleReset = async () => {
    try {
      const res = await authFetch('/api/signals/reset', { method: 'POST' });
      if (res.ok) {
        setScoutToast({
          message: 'Reset demo cards! Fresh signals loaded into queue.',
          type: 'success',
        });
        if (soundEnabled) playSound('streak');
      }
    } catch {
      // Local fallback
    }
    await fetchDeck();
    setHistory([]);
    setStats((prev) => ({
      ...prev,
      approvedCount: 0,
      passedCount: 0,
    }));
  };

  const handleUpdateDraft = (leadId: string, subject: string, body: string) => {
    setLeads((prev) =>
      prev.map((lead) => {
        if (lead.id === leadId) {
          return {
            ...lead,
            emailDraft: {
              ...lead.emailDraft,
              subject,
              body,
            },
          };
        }
        return lead;
      })
    );
  };

  const handleSaveAndApprove = (leadId: string, subject: string, body: string) => {
    handleUpdateDraft(leadId, subject, body);
    handleSwipe('approve');
  };

  const handleSelectContact = (leadId: string, contact: DecisionMaker) => {
    setLeads((prev) =>
      prev.map((lead) => {
        if (lead.id !== leadId) return lead;
        const firstName = contact.name.split(' ')[0] || 'there';
        let newBody = lead.emailDraft.body;
        if (/^Hi\s+[A-Za-z]+,/i.test(newBody)) {
          newBody = newBody.replace(/^Hi\s+[A-Za-z]+,/i, `Hi ${firstName},`);
        }
        return {
          ...lead,
          decisionMaker: contact,
          emailDraft: {
            ...lead.emailDraft,
            body: newBody,
          },
        };
      })
    );
  };

  const handleEnrichContact = async (leadId: string, contact: DecisionMaker) => {
    setScoutToast({
      message: `Enriching ${contact.name} via Apollo & AI search...`,
      type: 'info',
    });
    try {
      const res = await authFetch(`/api/signals/${leadId}/enrich-contact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contactId: contact.id,
          name: contact.name,
          title: contact.title,
        }),
      });
      const data = await res.json();
      if (data.success && data.contact) {
        setLeads((prev) =>
          prev.map((lead) => {
            if (lead.id !== leadId) return lead;
            const updatedContacts = (lead.contacts || []).map((c) =>
              c.id === contact.id || c.name === contact.name
                ? { ...c, ...data.contact, isEnriched: true }
                : c
            );
            return {
              ...lead,
              decisionMaker: { ...data.contact, isEnriched: true },
              contacts: updatedContacts,
              emailDraft: data.outreachDraft || lead.emailDraft,
            };
          })
        );
        setScoutToast({
          message: `Enriched ${data.contact.name}! Verified contact dossier active.`,
          type: 'success',
        });
        if (soundEnabled) playSound('streak');
        triggerConfetti();
      } else {
        setScoutToast({
          message: data.error || 'Contact enrichment could not find verified match.',
          type: 'error',
        });
      }
    } catch (err) {
      console.error('Error enriching contact:', err);
      setScoutToast({
        message: 'Could not connect to enrichment service.',
        type: 'error',
      });
    }
  };

  // Keyboard Navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleSwipe('approve');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleSwipe('pass');
      } else if (e.key === 'u' || e.key === 'U') {
        e.preventDefault();
        handleUndo();
      } else if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        if (leads.length > 0) {
          setEditingLead(leads[0]);
        }
      } else if (e.key === 'r' || e.key === 'R') {
        if (leads.length === 0) {
          handleReset();
        }
      } else if (e.key === '?') {
        setHelpOpen((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSwipe, handleUndo, leads]);

  const activeLead = leads[0] || null;
  const legalPath = typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') : '';
  if (legalPath === '/privacy' || legalPath === '/terms') {
    return <LegalPage page={legalPath === '/privacy' ? 'privacy' : 'terms'} />;
  }

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 relative">
      {/* Toast Notification */}
      {scoutToast && (
        <div className="fixed top-20 right-6 z-50 animate-bounce transition-all">
          <div
            className={`flex items-center gap-2.5 px-4 py-2.5 rounded-xl border shadow-lg text-xs font-medium ${
              scoutToast.type === 'success'
                ? 'bg-white border-emerald-300 text-emerald-800'
                : scoutToast.type === 'error'
                ? 'bg-white border-rose-300 text-rose-800'
                : 'bg-white border-blue-300 text-slate-800'
            }`}
          >
            {scoutToast.type === 'success' ? (
              <Check className="w-4 h-4 text-emerald-600" />
            ) : scoutToast.type === 'info' ? (
              <Radio className="w-4 h-4 text-blue-600 animate-spin" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600" />
            )}
            <span>{scoutToast.message}</span>
            {scoutToast.showInspect && (
              <button
                onClick={handleOpenInspector}
                className="ml-1 text-blue-600 hover:text-blue-800 underline font-bold shrink-0 cursor-pointer"
              >
                Inspect
              </button>
            )}
            <button
              type="button"
              onClick={() => setScoutToast(null)}
              className="ml-1 text-slate-400 hover:text-slate-600 shrink-0 cursor-pointer"
              aria-label="Dismiss notification"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* Top Navbar */}
      <Header
        stats={stats}
        soundEnabled={soundEnabled}
        onToggleSound={() => setSoundEnabled((prev) => !prev)}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenUpgrade={() => setUpgradeModalOpen(true)}
        onOpenGhlSettings={() => setGhlSettingsOpen(true)}
        onOpenAdmin={() => setAdminModalOpen(true)}
        onOpenMakeNews={() => setMakeNewsModalOpen(true)}
        isGhlConnected={userProfile?.isGhlConnected}
        onScoutNews={handleScoutNews}
        onOpenAddCompany={() => setAddCompanyOpen(true)}
        onOpenAddArticle={() => setAddArticleOpen(true)}
        onOpenScanPhoto={() => setScanPhotoOpen(true)}
        onOpenInspector={handleOpenInspector}
        isScouting={isScouting}
        serverOnline={serverOnline}
        user={userProfile}
        onOpenAuth={(mode = 'login') => {
          setAuthModalMode(mode);
          setAuthModalOpen(true);
        }}
        onLogout={handleLogout}
        onOpenOnboarding={() => {
          const current = campaigns.find((c) => c.id === activeCampaignId) || campaigns[0] || null;
          if (current) {
            handleOpenEditCampaign(current);
          } else {
            handleOpenCreateCampaign();
          }
        }}
        currentView={currentView}
        onNavigate={handleNavigate}
        leadsCount={leads.length}
        contactsCount={stats.approvedCount}
      />

      {currentView === 'landing' ? (
        <LandingPage
          onLaunchDeck={handleLaunchDeck}
          onOpenAuth={(mode = 'signup') => {
            setAuthModalMode(mode);
            setAuthModalOpen(true);
          }}
          onOpenUpgrade={() => setUpgradeModalOpen(true)}
          user={userProfile}
          leads={leads}
          onSwipe={handleSwipe}
          onOpenPitchEditor={(lead) => setEditingLead(lead)}
          onOpenBranchOut={(lead) => setBranchModalLead(lead)}
          onReset={handleReset}
          stats={stats}
          isCrmConnected={Boolean(userProfile?.hasCustomGhlKey || userProfile?.isGhlConnected)}
          onOpenCrmSettings={() => setGhlSettingsOpen(true)}
          onNavigateProfile={() => handleNavigate('profile')}
        />
      ) : currentView === 'profile' ? (
        <ProfilePage
          user={userProfile}
          campaigns={campaigns}
          activeCampaignId={activeCampaignId}
          onSelectCampaign={handleSelectCampaign}
          onCreateNewCampaign={handleOpenCreateCampaign}
          onProfileUpdated={(updated) => {
            setUserProfile((prev) => (prev ? { ...prev, ...updated } : updated));
            fetchCampaigns();
            fetchUserProfile();
          }}
          onOpenCrmSettings={() => setGhlSettingsOpen(true)}
          onOpenMakeNews={() => setMakeNewsModalOpen(true)}
          onNavigateDeck={() => handleNavigate('deck')}
        />
      ) : currentView === 'contacts' ? (
        <ContactsPage
          user={userProfile}
          campaigns={campaigns}
          activeCampaignId={activeCampaignId}
          onNavigateDeck={handleLaunchDeck}
          onOpenCrmSettings={() => setGhlSettingsOpen(true)}
        />
      ) : currentView === 'emails' ? (
        <EmailsPage
          user={userProfile}
          campaigns={campaigns}
          activeCampaignId={activeCampaignId}
          onNavigateDeck={handleLaunchDeck}
          onNavigateProfile={() => handleNavigate('profile')}
        />
      ) : (
        <>
          {/* Progress & Deck Status HUD */}
          <StatsBar
            stats={stats}
            canUndo={history.length > 0}
            onUndo={handleUndo}
            onReset={handleReset}
            totalCards={Math.max(leads.length + stats.approvedCount + stats.passedCount, 1)}
            campaigns={campaigns}
            activeCampaignId={activeCampaignId || undefined}
            onSelectCampaign={handleSelectCampaign}
            onCreateNewCampaign={handleOpenCreateCampaign}
            onEditCampaign={handleOpenEditCampaign}
            onNavigateToContacts={() => handleNavigate('contacts')}
          />

          {/* Main Content Area */}
          <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 flex flex-col">
            {isLoading && (
              <div className="flex items-center justify-center py-2 text-xs text-slate-500 gap-2">
                <span className="w-2 h-2 rounded-full bg-blue-600 animate-ping"></span>
                Syncing cards from Cloudflare D1 deck...
              </div>
            )}

            {stats.creditsRemaining < 10 && (
              <div className="mb-4 p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 text-amber-900">
                  <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                  <span>
                    <strong>Low Credit Balance:</strong> You have {stats.creditsRemaining} credits left (minimum 10 credits required per approved lead).
                  </span>
                </div>
                <button
                  onClick={() => setUpgradeModalOpen(true)}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold transition-all shadow-xs"
                >
                  Top Up
                </button>
              </div>
            )}

            <div className="flex-1 w-full max-w-6xl mx-auto flex flex-col items-center">
              <DeckView
                leads={leads}
                demoLeads={demoLeads}
                user={userProfile}
                hasCampaigns={campaigns.length > 0}
                onCreateCampaign={handleOpenCreateCampaign}
                onSwipe={handleSwipe}
                onOpenPitchEditor={(lead) => setEditingLead(lead)}
                onSelectForDetail={(lead) => setMobileDetailLead(lead)}
                onReset={handleReset}
                onScoutNews={handleScoutNews}
                isScouting={isScouting}
                onOpenBranchOut={(lead) => setBranchModalLead(lead)}
                onSelectContact={handleSelectContact}
                onEnrichContact={handleEnrichContact}
              />

              {/* Deck Action Controls */}
              {leads.length > 0 && (
                <>
                  <div className="w-full max-w-6xl mt-4">
                    <ActionControls
                      onAction={handleSwipe}
                      onEditPitch={() => activeLead && setEditingLead(activeLead)}
                      disabled={leads.length === 0}
                      creditBalance={stats.creditsRemaining}
                      onUpgradePrompt={() => setUpgradeModalOpen(true)}
                      isCrmConnected={Boolean(userProfile?.hasCustomGhlKey || userProfile?.isGhlConnected)}
                      isDemo={!userProfile}
                      onOpenCrmSettings={() => setGhlSettingsOpen(true)}
                    />
                  </div>

                  <DeckQueueList
                    leads={leads}
                    onEnrichMissing={userProfile ? handleEnrichMissingContacts : undefined}
                    isEnrichingMissing={isEnrichingMissing}
                    onSelectLead={(leadId) => {
                      setLeads((prev) => {
                        const target = prev.find((item) => item.id === leadId);
                        if (!target) return prev;
                        return [target, ...prev.filter((item) => item.id !== leadId)];
                      });
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    onDismissLead={async (leadId) => {
                      const target = leads.find((item) => item.id === leadId);
                      if (!target) return;
                      const remaining = leads.filter((item) => item.id !== leadId);
                      setLeads(remaining);
                      setHistory((prev) => [...prev, { lead: target, action: 'pass' }]);
                      setStats((prev) => ({
                        ...prev,
                        passedCount: prev.passedCount + 1,
                        remainingCount: remaining.length,
                        streak: 0,
                      }));
                      if (userProfile) {
                        try {
                          await authFetch(`/api/signals/${leadId}/action`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ action: 'pass' }),
                          });
                        } catch (err) {
                          console.error('Failed to dismiss queued lead:', err);
                        }
                      }
                    }}
                  />
                </>
              )}
            </div>
          </main>
        </>
      )}

      {/* Mobile Drawer/Modal for Full Context Details */}
      {mobileDetailLead && (
        <div className="fixed inset-0 z-50 md:hidden bg-slate-900/60 backdrop-blur-xs p-4 flex flex-col justify-end">
          <div className="h-[85vh] w-full">
            <LeadDetailPane
              lead={mobileDetailLead}
              user={userProfile}
              onSwipe={(action) => {
                handleSwipe(action);
                setMobileDetailLead(null);
              }}
              onUpdateDraft={handleUpdateDraft}
              onCloseMobileModal={() => setMobileDetailLead(null)}
              isMobileModal={true}
              creditBalance={stats.creditsRemaining}
              onUpgradePrompt={() => setUpgradeModalOpen(true)}
              onOpenBranchOut={(lead) => setBranchModalLead(lead)}
              isCrmConnected={Boolean(userProfile?.hasCustomGhlKey || userProfile?.isGhlConnected)}
              onOpenCrmSettings={() => setGhlSettingsOpen(true)}
            />
          </div>
        </div>
      )}

      {/* Quick Pitch Customization Modal */}
      <PitchEditorModal
        lead={editingLead}
        user={userProfile}
        isOpen={!!editingLead}
        onClose={() => setEditingLead(null)}
        onSaveAndApprove={handleSaveAndApprove}
        onUpdateDraft={handleUpdateDraft}
      />

      {/* Credit Upgrade & Top-Up Modal */}
      <UpgradeModal
        isOpen={upgradeModalOpen}
        onClose={() => setUpgradeModalOpen(false)}
        currentCredits={stats.creditsRemaining}
        onReplenishDevCredits={handleReplenishDevCredits}
      />

      {/* CRM Sub-Account Configuration Modal */}
      <GhlSettingsModal
        isOpen={ghlSettingsOpen}
        onClose={() => setGhlSettingsOpen(false)}
        userProfile={userProfile}
        onProfileUpdated={(updated) => {
          setUserProfile((prev) => (prev ? { ...prev, ...updated } : updated));
          setStats((prev) => ({
            ...prev,
            creditsRemaining: updated.creditBalance,
            streak: updated.streakCount,
            totalPoints: updated.totalPoints,
          }));
        }}
      />

      {/* Make News & Multi-Channel Social Broadcast Modal */}
      <MakeNewsModal
        isOpen={makeNewsModalOpen}
        onClose={() => setMakeNewsModalOpen(false)}
        user={userProfile}
        onNewsPublished={() => {
          fetchDeck(undefined, activeCampaignId || undefined);
          fetchUserProfile();
        }}
      />

      {/* Branch Out Knowledge Graph & Lead Multiplier Modal */}
      <BranchOutModal
        lead={branchModalLead}
        isOpen={!!branchModalLead}
        onClose={() => setBranchModalLead(null)}
        creditBalance={stats.creditsRemaining}
        onBranchScouted={handleBranchScouted}
        onOpenUpgrade={() => setUpgradeModalOpen(true)}
      />

      {/* Authentication Modal (Sign In & Register) */}
      <AuthModal
        isOpen={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        onAuthSuccess={handleAuthSuccess}
      />

      {/* ICP Targeting & Multi-Campaign Modal */}
      <OnboardingModal
        isOpen={campaignModalOpen || onboardingOpen}
        user={userProfile}
        campaign={selectedCampaignForEdit}
        mode={campaignModalMode}
        onComplete={handleCampaignModalComplete}
        onClose={() => {
          setCampaignModalOpen(false);
          setOnboardingOpen(false);
        }}
      />

      {/* Help & Keyboard Shortcuts Modal */}
      <HelpModal isOpen={helpOpen} onClose={() => setHelpOpen(false)} />

      {/* System Administrator Console */}
      <AdminModal
        isOpen={adminModalOpen}
        onClose={() => setAdminModalOpen(false)}
        currentUserEmail={userProfile?.email}
      />

      {/* AI Radar Pipeline Inspector Modal */}
      <PipelineInspectorModal
        isOpen={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        trace={pipelineTrace}
        isLoading={isLoadingTrace}
        onScoutWithLimit={handleScoutNews}
        isScouting={isScouting}
      />

      {/* Manual Add Article & Mobile Share Modal */}
      <AddArticleModal
        isOpen={addArticleOpen}
        onClose={() => setAddArticleOpen(false)}
        campaigns={campaigns}
        activeCampaignId={activeCampaignId || ''}
        onAdded={async (res) => {
          await fetchDeck();
          setCurrentView('deck');
          if (res.async && res.jobId) {
            void pollManualMultiJob(res.jobId, res.message);
          } else {
            setScoutToast({
              message: res.message,
              type: res.duplicate ? 'info' : 'success',
            });
          }
        }}
      />

      {/* Reverse News-to-Lead: Add Target Company & Find Outreach Trigger Modal */}
      <AddCompanyModal
        isOpen={addCompanyOpen}
        onClose={() => setAddCompanyOpen(false)}
        campaigns={campaigns}
        activeCampaignId={activeCampaignId || ''}
        onAdded={async (res) => {
          await fetchDeck(undefined, res.campaignId || activeCampaignId || undefined);
          await fetchCampaigns();
          setCurrentView('deck');
          setScoutToast({
            message: res.message,
            type: 'success',
          });
          setTimeout(() => setScoutToast(null), 6000);
        }}
      />

      {/* Scan Photo / Business Card Modal */}
      <ScanPhotoModal
        isOpen={scanPhotoOpen}
        onClose={() => setScanPhotoOpen(false)}
        campaigns={campaigns}
        activeCampaignId={activeCampaignId || ''}
        onSaved={async (res) => {
          await fetchDeck();
          if (res.status === 'approved') {
            setCurrentView('contacts');
          } else {
            setCurrentView('deck');
          }
          setScoutToast({
            message: res.message,
            type: 'success',
          });
        }}
      />
    </div>
  </ErrorBoundary>
  );
};

export default App;
