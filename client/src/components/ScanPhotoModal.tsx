import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Cloud,
  Cpu,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type { Campaign } from '../types/campaign';
import { authFetch } from '../utils/api';
import { downscaleImageToMaxEdge } from '../utils/imageCapture';
import {
  analyzePhotoLocally,
  checkLocalVisionCapability,
  downloadLocalVisionModel,
  formatBytes,
  type LocalModelDownloadProgress,
  type LocalVisionCapability,
  type ScannedContactFields,
} from '../utils/localVision';

interface ScanPhotoModalProps {
  isOpen: boolean;
  onClose: () => void;
  campaigns: Campaign[];
  activeCampaignId: string;
  onSaved: (result: { message: string; status: 'approved' | 'queued' }) => Promise<void> | void;
}

const EMPTY_FIELDS: ScannedContactFields = {
  companyName: '',
  companyDomain: '',
  contactName: '',
  contactTitle: '',
  email: '',
  phone: '',
  website: '',
  notes: '',
};

export const ScanPhotoModal: React.FC<ScanPhotoModalProps> = ({
  isOpen,
  onClose,
  campaigns,
  activeCampaignId,
  onSaved,
}) => {
  const [engineMode, setEngineMode] = useState<'cloud' | 'local'>('cloud');
  const [localCap, setLocalCap] = useState<LocalVisionCapability | null>(null);
  const [downloadingModel, setDownloadingModel] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<LocalModelDownloadProgress | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedDataUrl, setCapturedDataUrl] = useState<string | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [userNotes, setUserNotes] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [hasExtracted, setHasExtracted] = useState(false);

  const [fields, setFields] = useState<ScannedContactFields>(EMPTY_FIELDS);
  const [selectedCampaignId, setSelectedCampaignId] = useState(activeCampaignId);
  const [addToContacts, setAddToContacts] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (isOpen) {
      setSelectedCampaignId(activeCampaignId);
      setAnalyzeError(null);
      setSaveError(null);
      setCameraError(null);
      void checkLocalVisionCapability().then(setLocalCap);
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [isOpen, activeCampaignId]);

  if (!isOpen) return null;

  const startLiveCamera = async () => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Live camera is unavailable in this browser. Use Upload / Snap Photo instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      });
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Camera access denied or unavailable: ${err.message}`
          : 'Camera access denied or unavailable.'
      );
    }
  };

  const handleImageReady = async (rawBlob: Blob) => {
    setAnalyzeError(null);
    setSaveError(null);
    try {
      const { blob, dataUrl } = await downscaleImageToMaxEdge(rawBlob, 1024);
      setCapturedBlob(blob);
      setCapturedDataUrl(dataUrl);
      setPreviewUrl(dataUrl);
      await runAnalysis(blob, dataUrl);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to process image.');
    }
  };

  const snapFromLiveCamera = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    stopCamera();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9)
    );
    if (blob) {
      await handleImageReady(blob);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    stopCamera();
    await handleImageReady(file);
  };

  const handleDownloadLocalModel = async () => {
    setDownloadingModel(true);
    setAnalyzeError(null);
    try {
      await downloadLocalVisionModel((progress) => setDownloadProgress(progress));
      const updated = await checkLocalVisionCapability();
      setLocalCap(updated);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to download local model.');
    } finally {
      setDownloadingModel(false);
    }
  };

  const runAnalysis = async (blob = capturedBlob, dataUrl = capturedDataUrl) => {
    if (!blob || !dataUrl) return;
    setAnalyzing(true);
    setAnalyzeError(null);

    try {
      let extracted: ScannedContactFields;

      if (engineMode === 'local') {
        if (localCap?.state !== 'opfs_cached') {
          throw new Error('Local WebGPU model is not cached yet. Download it or switch to Cloud.');
        }
        extracted = await analyzePhotoLocally(blob, userNotes);
      } else {
        const res = await authFetch('/api/contacts/scan-photo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageDataUrl: dataUrl, notes: userNotes }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Cloud photo analysis failed.');
        }
        extracted = data.extracted;
      }

      setFields({
        companyName: extracted.companyName || '',
        companyDomain: extracted.companyDomain || '',
        contactName: extracted.contactName || '',
        contactTitle: extracted.contactTitle || '',
        email: extracted.email || '',
        phone: extracted.phone || '',
        website: extracted.website || '',
        notes: extracted.notes || userNotes || '',
      });
      setHasExtracted(true);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to analyze photo.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fields.companyName.trim() && !fields.contactName.trim() && !fields.email.trim()) {
      setSaveError('Please enter at least a company name, contact name, or email.');
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      const res = await authFetch('/api/contacts/from-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...fields,
          campaignId: selectedCampaignId || undefined,
          addToContacts,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save lead.');
      }

      setPreviewUrl(null);
      setCapturedBlob(null);
      setCapturedDataUrl(null);
      setFields(EMPTY_FIELDS);
      setUserNotes('');
      setHasExtracted(false);

      await onSaved({
        message: data.message || 'Lead saved.',
        status: data.status === 'queued' ? 'queued' : 'approved',
      });
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save lead.');
    } finally {
      setSaving(false);
    }
  };

  const updateField = (key: keyof ScannedContactFields, value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center">
              <Camera className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">Scan Card or Signage</h2>
              <p className="text-xs text-slate-500">
                Take a picture to extract company info, contact, and email
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {/* Engine Mode Selector */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <Sparkles className="w-3.5 h-3.5 text-blue-600" />
              <span>Analysis Engine:</span>
            </div>
            <div className="flex items-center gap-1 bg-white p-1 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setEngineMode('cloud')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  engineMode === 'cloud'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Cloud className="w-3.5 h-3.5" />
                Cloud (Default)
              </button>
              <button
                type="button"
                onClick={() => setEngineMode('local')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  engineMode === 'local'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Cpu className="w-3.5 h-3.5" />
                Local WebGPU
              </button>
            </div>
          </div>

          {/* Local Model Status / Download Prompt */}
          {engineMode === 'local' && localCap && (
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs flex flex-col gap-2">
              {localCap.state === 'opfs_cached' && (
                <div className="flex items-center gap-2 text-emerald-700 font-medium">
                  <HardDrive className="w-4 h-4 shrink-0" />
                  <span>
                    On-device model ready ({formatBytes(localCap.cachedSizeBytes)} cached in OPFS).
                  </span>
                </div>
              )}
              {localCap.state === 'ready_to_download' && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-600">{localCap.reason}</span>
                  <button
                    type="button"
                    onClick={handleDownloadLocalModel}
                    disabled={downloadingModel}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium disabled:opacity-60 cursor-pointer"
                  >
                    {downloadingModel ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Downloading {downloadProgress ? `${downloadProgress.percent}%` : '...'}
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        Download Local Model
                      </>
                    )}
                  </button>
                </div>
              )}
              {localCap.state === 'unsupported' && (
                <div className="text-amber-700">
                  {localCap.reason}
                </div>
              )}
            </div>
          )}

          {/* Camera / Upload Area */}
          <div className="space-y-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={handleFileChange}
            />

            {cameraActive ? (
              <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-200">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full max-h-64 object-cover"
                />
                <div className="absolute bottom-3 inset-x-0 flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={snapFromLiveCamera}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-lg cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    Capture Photo
                  </button>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-full bg-slate-800/80 hover:bg-slate-800 text-white text-xs font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={startLiveCamera}
                  disabled={analyzing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Video className="w-3.5 h-3.5" />
                  Take Photo (Camera)
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={analyzing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-xs transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-blue-600" />
                  Upload / Mobile Snap
                </button>
                {previewUrl && (
                  <button
                    type="button"
                    onClick={() => runAnalysis()}
                    disabled={analyzing}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
                    Re-analyze
                  </button>
                )}
              </div>
            )}

            {cameraError && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {cameraError}
              </p>
            )}

            {previewUrl && (
              <div className="flex items-center gap-3 p-2.5 rounded-xl border border-slate-200 bg-slate-50">
                <img
                  src={previewUrl}
                  alt="Captured preview"
                  className="w-24 h-16 object-cover rounded-lg border border-slate-200 shrink-0"
                />
                <div className="flex-1 min-w-0">
                  {analyzing ? (
                    <div className="flex items-center gap-2 text-xs font-medium text-blue-700">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>
                        Extracting company & contact via{' '}
                        {engineMode === 'local' ? 'Local WebGPU' : 'Cloud Vision'}...
                      </span>
                    </div>
                  ) : hasExtracted ? (
                    <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                      <Check className="w-4 h-4" />
                      <span>Extracted fields below. Review or edit before saving.</span>
                    </div>
                  ) : (
                    <span className="text-xs text-slate-500">Photo ready for extraction.</span>
                  )}
                </div>
              </div>
            )}

            {analyzeError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {analyzeError}
              </p>
            )}
          </div>

          {/* Optional context notes */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Optional Context Notes
            </label>
            <input
              type="text"
              value={userNotes}
              onChange={(e) => setUserNotes(e.target.value)}
              placeholder="e.g., Met at Vancouver Tech Expo, interested in Q1 rollout"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
            />
          </div>

          {/* Extracted / Editable Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Company Name</label>
              <input
                type="text"
                value={fields.companyName}
                onChange={(e) => updateField('companyName', e.target.value)}
                placeholder="Acme Corp"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Company Domain</label>
              <input
                type="text"
                value={fields.companyDomain}
                onChange={(e) => updateField('companyDomain', e.target.value)}
                placeholder="acme.com"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Contact Name</label>
              <input
                type="text"
                value={fields.contactName}
                onChange={(e) => updateField('contactName', e.target.value)}
                placeholder="Jane Doe"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Title / Role</label>
              <input
                type="text"
                value={fields.contactTitle}
                onChange={(e) => updateField('contactTitle', e.target.value)}
                placeholder="VP of Operations"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
              <input
                type="email"
                value={fields.email}
                onChange={(e) => updateField('email', e.target.value)}
                placeholder="jane@acme.com"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
              <input
                type="text"
                value={fields.phone}
                onChange={(e) => updateField('phone', e.target.value)}
                placeholder="+1 (604) 555-0199"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Website</label>
              <input
                type="text"
                value={fields.website}
                onChange={(e) => updateField('website', e.target.value)}
                placeholder="https://acme.com"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Campaign</label>
              <select
                value={selectedCampaignId}
                onChange={(e) => setSelectedCampaignId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              >
                <option value="">No specific campaign</option>
                {campaigns.map((camp) => (
                  <option key={camp.id} value={camp.id}>
                    {camp.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Captured Notes</label>
            <textarea
              rows={2}
              value={fields.notes}
              onChange={(e) => updateField('notes', e.target.value)}
              placeholder="Any additional notes from the card or conversation..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={addToContacts}
              onChange={(e) => setAddToContacts(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span>Save directly to Contacts (uncheck to queue in Swipe Deck instead)</span>
          </label>

          {saveError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {saveError}
            </p>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || analyzing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs disabled:opacity-50 cursor-pointer"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Save Lead & Draft
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
