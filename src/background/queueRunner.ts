import { listQueueItems, loadSettings, saveAudit, saveQueueItem } from '../shared/db';
import type { QueueStateBroadcast } from '../shared/messaging';
import type { QueueItem, QueueRunnerState } from '../shared/types';
import {
  analyzeAuditWithGemini,
  attachCapturedPageToAudit,
  captureLinksForAudit,
  captureUrlInQuietTab,
  fetchMachineReadableFiles,
  getOrCreateAudit,
  mergeDiscoveredLinks,
  sleep,
} from './orchestrator';

let runnerState: QueueRunnerState = {
  running: false,
  paused: false,
  processedCount: 0,
  totalCount: 0,
};

let stopRequested = false;
let pauseRequested = false;

export function getQueueRunnerState(): QueueRunnerState {
  return { ...runnerState };
}

async function broadcastState(includeItems = false): Promise<void> {
  const payload: QueueStateBroadcast = {
    type: 'QUEUE_STATE_UPDATED',
    state: getQueueRunnerState(),
    queueItems: includeItems ? await listQueueItems() : undefined,
  };
  chrome.runtime.sendMessage(payload).catch(() => {
    // Ignore when no UI pages are currently listening
  });
}

export function pauseQueue(): QueueRunnerState {
  if (runnerState.running) {
    pauseRequested = true;
    runnerState.paused = true;
    runnerState.pausedReason = 'Paused by researcher.';
    void broadcastState();
  }
  return getQueueRunnerState();
}

export function stopQueue(): QueueRunnerState {
  stopRequested = true;
  pauseRequested = false;
  runnerState.running = false;
  runnerState.paused = false;
  runnerState.pausedReason = undefined;
  runnerState.currentStepMessage = 'Stopped.';
  void broadcastState(true);
  return getQueueRunnerState();
}

export async function resumeQueue(): Promise<QueueRunnerState> {
  if (runnerState.running && runnerState.paused) {
    pauseRequested = false;
    runnerState.paused = false;
    runnerState.pausedReason = undefined;
    await broadcastState();
    return getQueueRunnerState();
  }
  return startQueue();
}

async function waitWhilePaused(): Promise<void> {
  while (pauseRequested && !stopRequested) {
    await sleep(500);
  }
}

async function processSingleQueueItem(item: QueueItem): Promise<void> {
  const settings = await loadSettings();

  if (settings.auditMode === 'manual_assisted') {
    throw new Error(
      'Extension is currently in Manual-Assisted Checklist Mode. Switch to Polite Batch Mode in Settings to auto-run the CSV queue, or click "Open in Tab" for each broker manually.',
    );
  }

  const updateItem = async (patch: Partial<QueueItem>) => {
    const next: QueueItem = {
      ...item,
      ...patch,
      updatedAtUtc: new Date().toISOString(),
    };
    Object.assign(item, next);
    await saveQueueItem(next);
  };

  await updateItem({ status: 'running', attentionReason: undefined });
  runnerState.currentQueueItemId = item.id;
  runnerState.currentStepMessage = `[${item.brokerName}] Fetching robots.txt and llms.txt...`;
  await broadcastState(true);

  let audit = await getOrCreateAudit({
    auditId: item.auditId,
    brokerName: item.brokerName,
    entryUrl: item.entryUrl,
    optionalSeedUrls: {
      privacyUrl: item.privacyUrl,
      tosUrl: item.tosUrl,
      dsarUrl: item.dsarUrl,
      privacyUrls: item.privacyUrls,
      tosUrls: item.tosUrls,
      dsarUrls: item.dsarUrls,
    },
  });

  await updateItem({ auditId: audit.id });

  const { robotsTxt, llmsTxt } = await fetchMachineReadableFiles(item.entryUrl);
  audit = {
    ...audit,
    robotsTxt,
    llmsTxt,
    discoveredLinks: mergeDiscoveredLinks(
      audit.discoveredLinks,
      [],
      audit.optionalSeedUrls,
      settings.maxPagesPerBroker,
    ),
    updatedAtUtc: new Date().toISOString(),
  };
  await saveAudit(audit);

  if (stopRequested) return;
  await waitWhilePaused();
  if (stopRequested) return;

  // Step 1: Visit entry URL in a quiet tab to discover Privacy Policy, ToS, and DSAR links
  runnerState.currentStepMessage = `[${item.brokerName}] Opening entry URL to discover policy links...`;
  await broadcastState();

  const pauseOnChallenge = settings.challengeHandlingMode === 'pause_for_user';
  const entryCapture = await captureUrlInQuietTab(
    item.entryUrl,
    settings,
    robotsTxt,
    pauseOnChallenge,
  );

  if (entryCapture.skippedByRobots) {
    const reason = `Entry URL disallowed by robots.txt — manual visit optional.`;
    audit = {
      ...audit,
      status: 'needs_attention',
      manualInterventionRequired: true,
      attentionReasons: Array.from(new Set([...audit.attentionReasons, reason])),
      updatedAtUtc: new Date().toISOString(),
    };
    await saveAudit(audit);
    await updateItem({ status: 'needs_attention', attentionReason: reason });
    return;
  }

  if (entryCapture.error) {
    const reason = `Failed to load entry URL: ${entryCapture.error}`;
    audit = {
      ...audit,
      status: 'needs_attention',
      lastError: entryCapture.error,
      attentionReasons: Array.from(new Set([...audit.attentionReasons, reason])),
      updatedAtUtc: new Date().toISOString(),
    };
    await saveAudit(audit);
    await updateItem({ status: 'needs_attention', attentionReason: reason });
    return;
  }

  if (entryCapture.interstitialBlocked && entryCapture.captured) {
    const attached = await attachCapturedPageToAudit(
      audit,
      item.entryUrl,
      'blocked_page_proof',
      entryCapture.captured,
      'background_tab',
      settings,
    );
    audit = attached.audit;
    const reason = `Bot challenge (${entryCapture.challengeVendor || 'unknown'}) detected on entry page — manual visit required.`;
    await updateItem({ status: 'needs_attention', attentionReason: reason });

    if (pauseOnChallenge) {
      pauseRequested = true;
      runnerState.paused = true;
      runnerState.pausedReason = `${item.brokerName}: complete verification in the opened tab, capture via Side Panel, then click Resume.`;
      await broadcastState(true);
      await waitWhilePaused();
    }
    return;
  }

  if (entryCapture.captured) {
    // Merge discovered links from entry page
    audit = {
      ...audit,
      discoveredLinks: mergeDiscoveredLinks(
        audit.discoveredLinks,
        entryCapture.captured.discoveredLinks,
        audit.optionalSeedUrls,
        settings.maxPagesPerBroker,
      ),
      dsarPortalVendor:
        audit.dsarPortalVendor !== 'none'
          ? audit.dsarPortalVendor
          : entryCapture.captured.dsarPortalVendor,
      updatedAtUtc: new Date().toISOString(),
    };
    await saveAudit(audit);

    // Save landing page proof if configured or if it already looks like a DSAR form page
    if (
      settings.includeLandingPageProof ||
      entryCapture.captured.formDisclaimers.length > 0 ||
      audit.discoveredLinks.filter((l) => l.autoSelected).length === 0
    ) {
      const attached = await attachCapturedPageToAudit(
        audit,
        item.entryUrl,
        'landing_page',
        entryCapture.captured,
        'background_tab',
        settings,
      );
      audit = attached.audit;
    }
  }

  if (stopRequested) return;
  await waitWhilePaused();
  if (stopRequested) return;

  // Step 2: Capture auto-selected Privacy Policy, Terms of Service, DSAR, and State Privacy pages
  const selectedLinks = audit.discoveredLinks
    .filter((l) => l.autoSelected)
    .slice(0, settings.maxPagesPerBroker)
    .map((l) => ({ url: l.url, role: l.role }));

  if (selectedLinks.length > 0) {
    runnerState.currentStepMessage = `[${item.brokerName}] Running 2-round capture (Depth 1 + Depth 2, up to ${settings.maxPagesPerBroker} subpages)...`;
    await broadcastState();

    const capResult = await captureLinksForAudit(audit.id, selectedLinks, pauseOnChallenge);
    audit = capResult.audit;

    if (capResult.encounteredChallengeTabId !== undefined && pauseOnChallenge) {
      pauseRequested = true;
      runnerState.paused = true;
      runnerState.pausedReason = `${item.brokerName}: challenge encountered on a policy page — complete verification in the opened tab, then resume.`;
      await broadcastState(true);
      await waitWhilePaused();
    }
  } else {
    audit = {
      ...audit,
      attentionReasons: Array.from(
        new Set([
          ...audit.attentionReasons,
          'No Privacy Policy, Terms of Service, or DSAR links were auto-discovered.',
        ]),
      ),
      updatedAtUtc: new Date().toISOString(),
    };
    await saveAudit(audit);
  }

  if (stopRequested) return;
  await waitWhilePaused();
  if (stopRequested) return;

  // Step 3: Run Gemini structured analysis if API key is configured and readable content exists
  const hasReadablePages =
    audit.capturedPages.some(
      (p) => !p.isInterstitialBlock && p.role !== 'blocked_page_proof' && p.wordCount > 0,
    ) || (audit.capturedPdfs ?? []).length > 0;

  if (settings.geminiApiKey.trim() && (hasReadablePages || audit.robotsTxt?.present)) {
    runnerState.currentStepMessage = `[${item.brokerName}] Running Google Gemini policy analysis...`;
    await broadcastState();

    try {
      audit = await analyzeAuditWithGemini(audit.id);
    } catch (err) {
      await updateItem({
        status: 'error',
        attentionReason: err instanceof Error ? err.message : String(err),
      });
      return;
    }
  } else if (!settings.geminiApiKey.trim()) {
    audit = {
      ...audit,
      status: 'needs_attention',
      attentionReasons: Array.from(
        new Set([
          ...audit.attentionReasons,
          'HTML proofs captured, but Gemini API key is not configured yet.',
        ]),
      ),
      updatedAtUtc: new Date().toISOString(),
    };
    await saveAudit(audit);
  }

  await updateItem({
    status: audit.status === 'completed' ? 'completed' : 'needs_attention',
    attentionReason: audit.attentionReasons[0],
  });
}

/**
 * Starts the polite single-concurrency batch queue runner over all queued CSV items.
 */
export async function startQueue(): Promise<QueueRunnerState> {
  if (runnerState.running) return getQueueRunnerState();

  const settings = await loadSettings();
  if (settings.auditMode === 'manual_assisted') {
    throw new Error(
      'Batch auto-run is disabled in Manual-Assisted Checklist Mode. Switch to Polite Batch Mode in Settings if you want automated queue capture.',
    );
  }

  const allItems = await listQueueItems();
  const pendingItems = allItems.filter((i) => i.status === 'queued' || i.status === 'running');
  if (pendingItems.length === 0) {
    return getQueueRunnerState();
  }

  stopRequested = false;
  pauseRequested = false;
  runnerState = {
    running: true,
    paused: false,
    processedCount: 0,
    totalCount: pendingItems.length,
    currentStepMessage: 'Starting polite batch queue...',
  };
  await broadcastState(true);

  void (async () => {
    try {
      for (const item of pendingItems) {
        if (stopRequested) break;
        await waitWhilePaused();
        if (stopRequested) break;

        try {
          await processSingleQueueItem(item);
        } catch (err) {
          await saveQueueItem({
            ...item,
            status: 'error',
            attentionReason: err instanceof Error ? err.message : String(err),
            updatedAtUtc: new Date().toISOString(),
          });
        }

        runnerState.processedCount += 1;
        await broadcastState(true);

        if (!stopRequested && settings.politeDelayMs > 0) {
          await sleep(settings.politeDelayMs);
        }
      }
    } finally {
      runnerState.running = false;
      runnerState.paused = false;
      runnerState.currentQueueItemId = undefined;
      runnerState.currentStepMessage = stopRequested
        ? 'Queue stopped by researcher.'
        : 'Batch queue completed.';
      await broadcastState(true);
    }
  })();

  return getQueueRunnerState();
}
