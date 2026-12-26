import { getProofHtmlFilename } from './exporter';
import type {
  BrokerAudit,
  CapturedPageRecord,
  CapturedPdfRecord,
  ExtensionSettings,
  QueueItem,
} from './types';

export interface LocalServerHealth {
  reachable: boolean;
  dataDir?: string;
  auditCount?: number;
  pageCount?: number;
  pdfCount?: number;
  queueCount?: number;
  error?: string;
}

function getBaseUrl(settings: ExtensionSettings): string {
  return (settings.localServerUrl || 'http://127.0.0.1:8787').replace(/\/+$/, '');
}

async function postJson(baseUrl: string, path: string, body: unknown, timeoutMs = 8000): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export async function checkLocalServerHealth(settings: ExtensionSettings): Promise<LocalServerHealth> {
  const baseUrl = getBaseUrl(settings);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      return { reachable: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      dataDir?: string;
      auditCount?: number;
      pageCount?: number;
      pdfCount?: number;
      queueCount?: number;
    };
    return {
      reachable: true,
      dataDir: data.dataDir,
      auditCount: data.auditCount,
      pageCount: data.pageCount,
      pdfCount: data.pdfCount,
      queueCount: data.queueCount,
    };
  } catch (err) {
    return {
      reachable: false,
      error: err instanceof Error ? err.message : 'Local server unreachable',
    };
  }
}

export async function syncAuditToLocalServer(
  audit: BrokerAudit,
  settings: ExtensionSettings,
): Promise<boolean> {
  if (!settings.enableLocalServerSync) return false;
  return postJson(getBaseUrl(settings), '/api/sync/audit', { audit });
}

export async function syncHtmlProofToLocalServer(
  audit: BrokerAudit,
  page: CapturedPageRecord,
  pageIndex: number,
  html: string,
  settings: ExtensionSettings,
): Promise<boolean> {
  if (!settings.enableLocalServerSync) return false;
  const filename = getProofHtmlFilename(page, pageIndex);
  return postJson(
    getBaseUrl(settings),
    '/api/sync/html',
    {
      auditId: audit.id,
      primaryDomain: audit.primaryDomain,
      pageId: page.id,
      filename,
      html,
    },
    15_000,
  );
}

export async function syncPdfProofToLocalServer(
  audit: BrokerAudit,
  pdf: CapturedPdfRecord,
  base64Data: string,
  settings: ExtensionSettings,
): Promise<boolean> {
  if (!settings.enableLocalServerSync) return false;
  return postJson(
    getBaseUrl(settings),
    '/api/sync/pdf',
    {
      auditId: audit.id,
      primaryDomain: audit.primaryDomain,
      pdfId: pdf.id,
      filename: pdf.filename,
      base64Data,
    },
    15_000,
  );
}

export async function syncQueueToLocalServer(
  items: QueueItem[],
  settings: ExtensionSettings,
): Promise<boolean> {
  if (!settings.enableLocalServerSync) return false;
  return postJson(getBaseUrl(settings), '/api/sync/queue', { items });
}

export async function deleteAuditFromLocalServer(
  auditId: string,
  settings: ExtensionSettings,
): Promise<boolean> {
  if (!settings.enableLocalServerSync) return false;
  try {
    const res = await fetch(
      `${getBaseUrl(settings)}/api/sync/audit/${encodeURIComponent(auditId)}`,
      { method: 'DELETE' },
    );
    return res.ok;
  } catch {
    return false;
  }
}
