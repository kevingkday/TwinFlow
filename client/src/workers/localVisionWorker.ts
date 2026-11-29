/**
 * Off-main-thread Web Worker running `@litert-lm/core` with a LiteRT-LM model
 * cached in OPFS. Executes stateless single-turn multimodal extraction for
 * business cards, signage, and badges.
 */
import { Backend, Engine, loadLiteRtLm, type ContentPart } from '@litert-lm/core';

const DEFAULT_MODEL_FILENAME = 'gemma-4-E2B-it-gpu.litertlm';

interface WorkerRequest {
  requestId: number;
  type: 'scan_photo';
  payload: {
    wasmBaseUrl?: string;
    modelFilename?: string;
    notes?: string;
    imageBuffer: ArrayBuffer;
  };
}

let wasmLoaded = false;
let enginePromise: Promise<Engine> | null = null;
let engineInstance: Engine | null = null;

async function ensureWasmLoaded(wasmBaseUrl = '/wasm/'): Promise<void> {
  if (wasmLoaded) return;

  const normalizedBase = wasmBaseUrl.endsWith('/') ? wasmBaseUrl : `${wasmBaseUrl}/`;
  const scope = self as unknown as {
    importScripts?: (...urls: string[]) => void;
    Module?: { locateFile?: (file: string) => string };
  };

  const origImportScripts = scope.importScripts;
  scope.Module = {
    locateFile: (file: string) =>
      new URL(file, new URL(normalizedBase, self.location.href)).href,
  };
  scope.importScripts = (...urls: string[]) => {
    for (const rawUrl of urls) {
      const resolved = new URL(rawUrl, self.location.href).href;
      const xhr = new XMLHttpRequest();
      xhr.open('GET', resolved, false);
      xhr.send(null);
      if (xhr.status < 200 || xhr.status >= 300) {
        throw new Error(`Failed to load WASM loader script ${resolved} (HTTP ${xhr.status})`);
      }
      (0, eval)(
        `${xhr.responseText}\n;if(typeof ModuleFactory!=="undefined")globalThis.ModuleFactory=ModuleFactory;`
      );
    }
  };

  try {
    await loadLiteRtLm(normalizedBase);
    wasmLoaded = true;
  } finally {
    if (origImportScripts) {
      scope.importScripts = origImportScripts;
    }
  }
}

async function getOrCreateEngine(
  wasmBaseUrl = '/wasm/',
  modelFilename = DEFAULT_MODEL_FILENAME
): Promise<Engine> {
  if (engineInstance) return engineInstance;
  if (enginePromise) return enginePromise;

  enginePromise = (async () => {
    await ensureWasmLoaded(wasmBaseUrl);
    const root = await navigator.storage.getDirectory();
    const fileHandle = await root.getFileHandle(modelFilename, { create: false });
    const modelFile = await fileHandle.getFile();

    try {
      engineInstance = await Engine.create({
        model: modelFile,
        backend: Backend.GPU,
        visionBackend: Backend.GPU,
        mainExecutorSettings: {
          maxNumTokens: 2048,
          maxNumImages: 1,
        },
      });
    } catch {
      engineInstance = await Engine.create({
        model: modelFile,
        backend: Backend.GPU,
        visionBackend: Backend.CPU,
        mainExecutorSettings: {
          maxNumTokens: 2048,
          maxNumImages: 1,
        },
      });
    }
    return engineInstance;
  })().catch((err) => {
    enginePromise = null;
    throw err;
  });

  return enginePromise;
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return {};
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const { requestId, type, payload } = ev.data || {};
  if (type !== 'scan_photo') return;

  try {
    const engine = await getOrCreateEngine(payload.wasmBaseUrl, payload.modelFilename);
    const conversation = await engine.createConversation();
    try {
      const prompt = `Extract company info and contact details from this photo (business card, sign, or badge).${
        payload.notes ? ` User notes: ${payload.notes}` : ''
      }
Return ONLY valid JSON with these exact string keys:
{
  "companyName": "",
  "companyDomain": "",
  "contactName": "",
  "contactTitle": "",
  "email": "",
  "phone": "",
  "website": "",
  "notes": ""
}
Leave unknown fields as "". Do not invent an email or name.`;

      const parts: ContentPart[] = [
        { type: 'image', data: new Uint8Array(payload.imageBuffer) },
        { type: 'text', text: prompt },
      ];

      const responseMsg = await conversation.sendMessage({
        role: 'user',
        content: parts,
      });

      const rawContent = responseMsg?.content;
      const rawText = (
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
            ? rawContent.map((part) => (part.type === 'text' ? part.text : '')).join('')
            : ''
      ).trim();

      const parsed = extractJsonObject(rawText);
      const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      self.postMessage({
        requestId,
        ok: true,
        result: {
          companyName: str(parsed.companyName),
          companyDomain: str(parsed.companyDomain),
          contactName: str(parsed.contactName),
          contactTitle: str(parsed.contactTitle),
          email: str(parsed.email),
          phone: str(parsed.phone),
          website: str(parsed.website),
          notes: str(parsed.notes) || payload.notes || '',
        },
      });
    } finally {
      await conversation.delete();
    }
  } catch (err) {
    self.postMessage({
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
