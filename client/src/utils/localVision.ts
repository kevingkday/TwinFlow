export interface ScannedContactFields {
  companyName: string;
  companyDomain: string;
  contactName: string;
  contactTitle: string;
  email: string;
  phone: string;
  website: string;
  notes: string;
}

export type LocalVisionState = 'unsupported' | 'ready_to_download' | 'opfs_cached';

export interface LocalVisionCapability {
  state: LocalVisionState;
  reason: string;
  cachedSizeBytes: number;
}

export interface LocalModelDownloadProgress {
  loadedBytes: number;
  totalBytes: number | null;
  percent: number;
}

export const LOCAL_VISION_MODEL = {
  filename: 'gemma-4-E2B-it-gpu.litertlm',
  downloadUrl:
    'https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it-gpu.litertlm',
  minValidBytes: 50 * 1024 * 1024,
  minMemoryGb: 4,
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export async function checkLocalVisionCapability(): Promise<LocalVisionCapability> {
  const hasOpfs =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage && typeof navigator.storage.getDirectory === 'function');

  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          gpu?: { requestAdapter: () => Promise<unknown | null> };
          deviceMemory?: number;
        })
      : undefined;

  if (!nav?.gpu || !hasOpfs) {
    return {
      state: 'unsupported',
      reason: !nav?.gpu
        ? 'WebGPU is unavailable in this browser. Use Cloud Vision instead.'
        : 'OPFS storage is unavailable in this browser. Use Cloud Vision instead.',
      cachedSizeBytes: 0,
    };
  }

  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory < LOCAL_VISION_MODEL.minMemoryGb) {
    return {
      state: 'unsupported',
      reason: `Device memory (${nav.deviceMemory} GB) is below ${LOCAL_VISION_MODEL.minMemoryGb} GB for local WebGPU.`,
      cachedSizeBytes: 0,
    };
  }

  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return {
        state: 'unsupported',
        reason: 'No WebGPU hardware adapter detected.',
        cachedSizeBytes: 0,
      };
    }
  } catch {
    return {
      state: 'unsupported',
      reason: 'WebGPU adapter probe failed.',
      cachedSizeBytes: 0,
    };
  }

  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(LOCAL_VISION_MODEL.filename, { create: false });
    const file = await handle.getFile();
    if (file.size >= LOCAL_VISION_MODEL.minValidBytes) {
      return {
        state: 'opfs_cached',
        reason: 'Local WebGPU model cached in OPFS.',
        cachedSizeBytes: file.size,
      };
    }
  } catch {
    // not cached yet
  }

  return {
    state: 'ready_to_download',
    reason: 'WebGPU ready. Download the on-device model to OPFS to run locally.',
    cachedSizeBytes: 0,
  };
}

export async function downloadLocalVisionModel(
  onProgress?: (progress: LocalModelDownloadProgress) => void,
  signal?: AbortSignal
): Promise<number> {
  const resp = await fetch(LOCAL_VISION_MODEL.downloadUrl, { signal });
  if (!resp.ok || !resp.body) {
    throw new Error(`Model download failed (HTTP ${resp.status}).`);
  }

  const totalHeader = resp.headers.get('content-length');
  const totalBytes = totalHeader ? Number(totalHeader) : null;
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(LOCAL_VISION_MODEL.filename, { create: true });
  const writable = await handle.createWritable();

  let loadedBytes = 0;
  try {
    const reader = resp.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        await writable.write(value);
        loadedBytes += value.byteLength;
        onProgress?.({
          loadedBytes,
          totalBytes,
          percent: totalBytes ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0,
        });
      }
    }
    await writable.close();
    return loadedBytes;
  } catch (err) {
    try {
      await writable.abort();
      await root.removeEntry(LOCAL_VISION_MODEL.filename);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

let workerInstance: Worker | null = null;
let seq = 0;

export async function analyzePhotoLocally(
  imageBlob: Blob,
  notes = ''
): Promise<ScannedContactFields> {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('../workers/localVisionWorker.ts', import.meta.url), {
      type: 'module',
    });
  }

  const imageBuffer = await imageBlob.arrayBuffer();
  const requestId = ++seq;

  return new Promise<ScannedContactFields>((resolve, reject) => {
    const worker = workerInstance!;
    const handleMessage = (ev: MessageEvent) => {
      const { requestId: respId, ok, result, error } = ev.data || {};
      if (respId !== requestId) return;
      cleanup();
      if (ok) {
        resolve(result as ScannedContactFields);
      } else {
        reject(new Error(error || 'Local WebGPU vision analysis failed.'));
      }
    };
    const handleError = (ev: ErrorEvent) => {
      cleanup();
      reject(new Error(ev.message || 'Local vision worker crashed.'));
    };
    const cleanup = () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
    };

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    worker.postMessage(
      {
        requestId,
        type: 'scan_photo',
        payload: {
          wasmBaseUrl: '/wasm/',
          modelFilename: LOCAL_VISION_MODEL.filename,
          notes,
          imageBuffer,
        },
      },
      [imageBuffer]
    );
  });
}
