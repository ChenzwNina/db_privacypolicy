import { extractUrlsFromCell, isMultiUrlString, parseBrokerSeedCsv } from '../shared/csv';
import {
  clearQueueItems,
  deleteAudit,
  deleteQueueItem,
  getAuditById,
  getFrozenHtml,
  getFrozenPdf,
  getLatestAuditByDomain,
  listAudits,
  listQueueItems,
  loadSettings,
  saveAudit,
  saveQueueItems,
  saveSettings,
} from '../shared/db';
import { generateId, normalizeDomain, normalizeUrl } from '../shared/hash';
import {
  checkLocalServerHealth,
  deleteAuditFromLocalServer,
  syncAuditToLocalServer,
  syncHtmlProofToLocalServer,
  syncPdfProofToLocalServer,
  syncQueueToLocalServer,
} from '../shared/localSync';
import type {
  ActiveTabContextResponse,
  BackgroundRequest,
  BackgroundResponse,
} from '../shared/messaging';
import type { QueueItem } from '../shared/types';
import { listAvailableGeminiModels } from './gemini';
import {
  analyzeAuditWithGemini,
  attachCapturedPageToAudit,
  captureLinksForAudit,
  capturePdfProofForAudit,
  captureTab,
  downloadFrozenHtmlFile,
  downloadFrozenPdfFile,
  ensureContentScript,
  fetchMachineReadableFiles,
  getOrCreateAudit,
  inspectTab,
  isPdfUrl,
  mergeDiscoveredLinks,
  persistAuditAndSyncUi,
} from './orchestrator';
import {
  getQueueRunnerState,
  pauseQueue,
  resumeQueue,
  startQueue,
  stopQueue,
} from './queueRunner';

// Open Side Panel automatically when clicking the toolbar icon
chrome.sidePanel
  ?.setPanelBehavior?.({ openPanelOnActionClick: true })
  .catch(() => {});

async function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function handleRequest(request: BackgroundRequest): Promise<BackgroundResponse> {
  switch (request.type) {
    case 'BG_GET_ACTIVE_TAB_CONTEXT': {
      const tab = await getActiveTab();
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        return { ok: true, data: {} satisfies ActiveTabContextResponse };
      }

      const primaryDomain = normalizeDomain(tab.url);
      const existingAudit = await getLatestAuditByDomain(primaryDomain);
      let pageInspection;
      try {
        pageInspection = await inspectTab(tab.id);
      } catch {
        pageInspection = undefined;
      }

      const data: ActiveTabContextResponse = {
        tabId: tab.id,
        url: tab.url,
        title: tab.title,
        primaryDomain,
        existingAudit,
        pageInspection,
      };
      return { ok: true, data };
    }

    case 'BG_DISCOVER_ON_ACTIVE_TAB': {
      const tab = await getActiveTab();
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        return { ok: false, error: 'Active tab is not an HTTP/HTTPS webpage.' };
      }
      const settings = await loadSettings();
      const inspection = await inspectTab(tab.id);
      let audit = await getOrCreateAudit({
        entryUrl: tab.url,
        brokerName: normalizeDomain(tab.url),
      });

      const mr = await fetchMachineReadableFiles(tab.url);
      audit = {
        ...audit,
        robotsTxt: mr.robotsTxt ?? audit.robotsTxt,
        llmsTxt: mr.llmsTxt ?? audit.llmsTxt,
        discoveredLinks: mergeDiscoveredLinks(
          audit.discoveredLinks,
          inspection.discoveredLinks,
          audit.optionalSeedUrls,
          settings.maxPagesPerBroker,
        ),
        accessChallengeVendor: inspection.isInterstitialBlock
          ? inspection.challengeVendor
          : audit.accessChallengeVendor,
        dsarPortalVendor:
          audit.dsarPortalVendor !== 'none'
            ? audit.dsarPortalVendor
            : inspection.dsarPortalVendor,
        updatedAtUtc: new Date().toISOString(),
      };
      await saveAudit(audit);
      return { ok: true, data: { audit, inspection } };
    }

    case 'BG_CAPTURE_ACTIVE_TAB': {
      const tab = await getActiveTab();
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        return { ok: false, error: 'Active tab is not an HTTP/HTTPS webpage.' };
      }
      const settings = await loadSettings();
      let audit = await getOrCreateAudit({
        auditId: request.auditId,
        brokerName: request.brokerName,
        entryUrl: tab.url,
      });

      if (!audit.robotsTxt || !audit.llmsTxt) {
        const mr = await fetchMachineReadableFiles(audit.entryUrl);
        audit = {
          ...audit,
          robotsTxt: audit.robotsTxt ?? mr.robotsTxt,
          llmsTxt: audit.llmsTxt ?? mr.llmsTxt,
          updatedAtUtc: new Date().toISOString(),
        };
        await saveAudit(audit);
      }

      // If the active tab is a direct PDF document, archive the raw PDF bytes instead of HTML
      if (isPdfUrl(tab.url)) {
        const pdfRole =
          request.role === 'privacy_policy' ||
          request.role === 'terms_of_service' ||
          request.role === 'dsar_page'
            ? request.role
            : 'other';
        const pdfRes = await capturePdfProofForAudit(
          audit,
          {
            url: tab.url,
            text: tab.title || tab.url.split('/').pop() || 'Policy PDF',
            sourcePageUrl: audit.entryUrl,
            role: pdfRole,
          },
          settings,
          false,
        );
        if (pdfRes.error) {
          return { ok: false, error: pdfRes.error };
        }
        return { ok: true, data: { audit: pdfRes.audit, pdf: pdfRes.pdf } };
      }

      const capture = await captureTab(tab.id, settings.stripFormValuesOnFreeze);
      const method = request.auditId ? 'manual_attach' : 'active_tab';
      const result = await attachCapturedPageToAudit(
        audit,
        tab.url,
        request.role,
        capture,
        method,
        settings,
      );
      return { ok: true, data: result };
    }

    case 'BG_CAPTURE_DISCOVERED_LINKS': {
      const settings = await loadSettings();
      const result = await captureLinksForAudit(
        request.auditId,
        request.links,
        settings.challengeHandlingMode === 'pause_for_user',
      );
      return { ok: true, data: result.audit };
    }

    case 'BG_RESUME_BROKER_FROM_ACTIVE_TAB': {
      const tab = await getActiveTab();
      if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
        return { ok: false, error: 'Active tab is not an HTTP/HTTPS webpage.' };
      }
      const settings = await loadSettings();
      let audit = await getAuditById(request.auditId);
      if (!audit) return { ok: false, error: 'Audit record not found.' };

      const capture = await captureTab(tab.id, settings.stripFormValuesOnFreeze);
      if (capture.isInterstitialBlock) {
        return {
          ok: false,
          error: `Bot challenge (${capture.challengeVendor}) is still active on this tab. Please complete verification first.`,
        };
      }

      const attached = await attachCapturedPageToAudit(
        audit,
        tab.url,
        'landing_page',
        capture,
        'manual_attach',
        settings,
      );
      audit = attached.audit;

      const selectedLinks = audit.discoveredLinks
        .filter((l) => l.autoSelected)
        .slice(0, settings.maxPagesPerBroker)
        .map((l) => ({ url: l.url, role: l.role }));

      if (selectedLinks.length > 0) {
        const capRes = await captureLinksForAudit(audit.id, selectedLinks, false);
        audit = capRes.audit;
      }

      if (settings.geminiApiKey.trim()) {
        audit = await analyzeAuditWithGemini(audit.id);
      }

      return { ok: true, data: audit };
    }

    case 'BG_RUN_ANALYSIS': {
      const audit = await analyzeAuditWithGemini(request.auditId);
      return { ok: true, data: audit };
    }

    case 'BG_RERUN_ANALYSIS_BATCH': {
      const results: Array<{ auditId: string; ok: boolean; error?: string }> = [];
      for (const auditId of request.auditIds) {
        try {
          await analyzeAuditWithGemini(auditId);
          results.push({ auditId, ok: true });
        } catch (err) {
          results.push({
            auditId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return { ok: true, data: results };
    }

    case 'BG_LIST_AUDITS': {
      return { ok: true, data: await listAudits() };
    }

    case 'BG_GET_AUDIT': {
      const audit = await getAuditById(request.auditId);
      if (!audit) return { ok: false, error: 'Audit not found.' };
      return { ok: true, data: audit };
    }

    case 'BG_DELETE_AUDIT': {
      await deleteAudit(request.auditId);
      const settings = await loadSettings();
      if (settings.enableLocalServerSync) {
        void deleteAuditFromLocalServer(request.auditId, settings);
      }
      chrome.runtime.sendMessage({ type: 'AUDITS_UPDATED' }).catch(() => {});
      return { ok: true };
    }

    case 'BG_UPDATE_HUMAN_OVERRIDE': {
      const audit = await getAuditById(request.auditId);
      if (!audit) return { ok: false, error: 'Audit not found.' };
      const updated = {
        ...audit,
        humanOverride: {
          ...request.humanOverride,
          updatedAtUtc: new Date().toISOString(),
        },
        updatedAtUtc: new Date().toISOString(),
      };
      await persistAuditAndSyncUi(updated);
      return { ok: true, data: updated };
    }

    case 'BG_CLEAR_ATTENTION_REASONS': {
      const audit = await getAuditById(request.auditId);
      if (!audit) return { ok: false, error: 'Audit not found.' };
      const hasRun = audit.analysisRuns.length > 0;
      const updated = {
        ...audit,
        attentionReasons: [],
        lastError: undefined,
        status: hasRun ? ('completed' as const) : audit.status,
        updatedAtUtc: new Date().toISOString(),
      };
      await persistAuditAndSyncUi(updated);
      return { ok: true, data: updated };
    }

    case 'BG_RESOLVE_MANUAL_REVIEW': {
      const audit = await getAuditById(request.auditId);
      if (!audit) return { ok: false, error: 'Audit not found.' };
      const now = new Date().toISOString();
      const noteText =
        request.notes?.trim() ||
        (request.markUnreachable
          ? 'Confirmed unreachable during manual verification.'
          : audit.humanOverride.notes);
      const updated = {
        ...audit,
        status: 'completed' as const,
        attentionReasons: [],
        lastError: undefined,
        humanOverride: {
          ...audit.humanOverride,
          reviewStatus: 'verified' as const,
          notes: noteText,
          updatedAtUtc: now,
        },
        updatedAtUtc: now,
      };
      await persistAuditAndSyncUi(updated);
      return { ok: true, data: updated };
    }

    case 'BG_ADD_MANUAL_LINK': {
      const audit = await getAuditById(request.auditId);
      if (!audit) return { ok: false, error: 'Audit not found.' };
      const normalized = normalizeUrl(request.url);
      if (!normalized) return { ok: false, error: 'Invalid URL.' };

      const existingWithout = audit.discoveredLinks.filter((l) => l.url !== normalized);
      existingWithout.unshift({
        url: normalized,
        text: `Manual: ${normalized}`,
        role: request.role,
        score: 150,
        location: 'manual',
        autoSelected: true,
      });

      const updated = {
        ...audit,
        discoveredLinks: existingWithout,
        updatedAtUtc: new Date().toISOString(),
      };
      await saveAudit(updated);
      return { ok: true, data: updated };
    }

    case 'BG_OPEN_FROZEN_PROOF': {
      const record = await getFrozenHtml(request.pageId);
      if (!record) return { ok: false, error: 'Frozen HTML proof not found in local storage.' };
      const url = chrome.runtime.getURL(`dashboard.html?viewProof=${encodeURIComponent(request.pageId)}`);
      await chrome.tabs.create({ url });
      return { ok: true };
    }

    case 'BG_DOWNLOAD_FROZEN_PROOF': {
      const audit = await getAuditById(request.auditId);
      const record = await getFrozenHtml(request.pageId);
      const page = audit?.capturedPages.find((p) => p.id === request.pageId);
      if (!audit || !page || !record) {
        return { ok: false, error: 'Frozen HTML proof not found.' };
      }
      await downloadFrozenHtmlFile(audit, page, record.html);
      return { ok: true };
    }

    case 'BG_OPEN_FROZEN_PDF': {
      const record = await getFrozenPdf(request.pdfId);
      if (!record) return { ok: false, error: 'Frozen PDF proof not found in local storage.' };
      const url = chrome.runtime.getURL(`dashboard.html?viewPdf=${encodeURIComponent(request.pdfId)}`);
      await chrome.tabs.create({ url });
      return { ok: true };
    }

    case 'BG_DOWNLOAD_FROZEN_PDF': {
      const audit = await getAuditById(request.auditId);
      const record = await getFrozenPdf(request.pdfId);
      const pdf = audit?.capturedPdfs?.find((p) => p.id === request.pdfId);
      if (!audit || !pdf || !record) {
        return { ok: false, error: 'Frozen PDF proof not found.' };
      }
      await downloadFrozenPdfFile(audit, pdf, record.base64Data);
      return { ok: true };
    }

    case 'BG_CAPTURE_PDF_URL': {
      const settings = await loadSettings();
      const audit = await getAuditById(request.auditId);
      if (!audit) return { ok: false, error: 'Audit record not found.' };
      const pdfRes = await capturePdfProofForAudit(
        audit,
        {
          url: request.url,
          text: request.url.split('/').pop() || 'Policy PDF',
          sourcePageUrl: audit.entryUrl,
          role: request.role || 'other',
        },
        settings,
        false,
      );
      if (pdfRes.error) return { ok: false, error: pdfRes.error };
      return { ok: true, data: pdfRes.audit };
    }

    case 'BG_HIGHLIGHT_QUOTE_IN_ACTIVE_TAB': {
      const tab = await getActiveTab();
      if (!tab?.id) return { ok: false, error: 'No active tab.' };
      await ensureContentScript(tab.id);
      const res = await chrome.tabs.sendMessage(tab.id, {
        type: 'CONTENT_HIGHLIGHT_QUOTE',
        quote: request.quote,
      });
      return { ok: Boolean(res?.ok), data: res?.data };
    }

    case 'BG_GET_SETTINGS': {
      return { ok: true, data: await loadSettings() };
    }

    case 'BG_SAVE_SETTINGS': {
      return { ok: true, data: await saveSettings(request.settings) };
    }

    case 'BG_LIST_GEMINI_MODELS': {
      const settings = await loadSettings();
      const key = request.apiKey?.trim() || settings.geminiApiKey;
      const models = await listAvailableGeminiModels(key);
      return { ok: true, data: models };
    }

    case 'BG_IMPORT_QUEUE_CSV': {
      const parsed = parseBrokerSeedCsv(request.csvText, {
        onlyPreciseLocation: request.onlyPreciseLocation,
      });
      if (request.replaceExisting) {
        stopQueue();
        await clearQueueItems();
      }
      const existingAudits = await listAudits();
      const auditByDomain = new Map(existingAudits.map((a) => [a.primaryDomain, a]));

      let alreadyCompletedCount = 0;
      const itemsToSave = parsed.items.map((item) => {
        const existing = auditByDomain.get(item.primaryDomain);
        if (existing) {
          if (existing.status === 'completed') {
            alreadyCompletedCount++;
          }
          const mappedStatus =
            existing.status === 'completed'
              ? ('completed' as const)
              : existing.status === 'needs_attention'
                ? ('needs_attention' as const)
                : existing.status === 'error'
                  ? ('error' as const)
                  : ('queued' as const);
          return {
            ...item,
            status: mappedStatus,
            auditId: existing.id,
            attentionReason: existing.attentionReasons[0] || existing.lastError,
          };
        }
        return item;
      });

      if (itemsToSave.length > 0) {
        await saveQueueItems(itemsToSave);
      }
      const latestItems = await listQueueItems();
      const settings = await loadSettings();
      if (settings.enableLocalServerSync) {
        void syncQueueToLocalServer(latestItems, settings);
      }
      return {
        ok: true,
        data: {
          importedCount: itemsToSave.length,
          skippedRows: parsed.skippedRows,
          alreadyCompletedCount,
          hasPreciseLocationColumn: parsed.hasPreciseLocationColumn,
          totalBrokersBeforeFilter: parsed.totalBrokersBeforeFilter,
          preciseLocationCount: parsed.preciseLocationCount,
          warnings: parsed.warnings,
          items: latestItems,
        },
      };
    }

    case 'BG_REMOVE_QUEUE_ITEM': {
      await deleteQueueItem(request.queueItemId);
      const remaining = await listQueueItems();
      return { ok: true, data: remaining };
    }

    case 'BG_REPAIR_AND_SPLIT_QUEUE': {
      const [queueItems, existingAudits] = await Promise.all([listQueueItems(), listAudits()]);
      const completedByDomain = new Map(
        existingAudits
          .filter((a) => a.status === 'completed')
          .map((a) => [a.primaryDomain, a]),
      );
      const existingQueueDomains = new Set(queueItems.map((q) => q.primaryDomain));
      const newItems: QueueItem[] = [];
      let repairedOriginalCount = 0;
      const now = new Date().toISOString();

      for (const item of queueItems) {
        const entryIsMulti = isMultiUrlString(item.entryUrl);
        const seedIsMulti =
          isMultiUrlString(item.privacyUrl) ||
          isMultiUrlString(item.tosUrl) ||
          isMultiUrlString(item.dsarUrl);

        if (!entryIsMulti && !seedIsMulti) continue;

        repairedOriginalCount++;
        const splitEntries = extractUrlsFromCell(item.entryUrl);
        const privacyUrls = extractUrlsFromCell(item.privacyUrl || '');
        const tosUrls = extractUrlsFromCell(item.tosUrl || '');
        const dsarUrls = extractUrlsFromCell(item.dsarUrl || '');

        // Remove the broken mangled queue item and its empty error audit if applicable
        await deleteQueueItem(item.id);
        if (entryIsMulti && item.auditId) {
          const brokenAudit = await getAuditById(item.auditId);
          if (brokenAudit && brokenAudit.capturedPages.length === 0) {
            await deleteAudit(brokenAudit.id);
          }
        }

        for (const cleanEntryUrl of splitEntries) {
          const dom = normalizeDomain(cleanEntryUrl);
          if (!dom || !dom.includes('.')) continue;
          if (entryIsMulti && existingQueueDomains.has(dom)) continue;
          existingQueueDomains.add(dom);

          const alreadyDone = completedByDomain.get(dom);
          newItems.push({
            id: generateId('queue'),
            brokerName: item.brokerName,
            entryUrl: cleanEntryUrl,
            primaryDomain: dom,
            privacyUrl: privacyUrls[0],
            tosUrl: tosUrls[0],
            dsarUrl: dsarUrls[0],
            privacyUrls: privacyUrls.length > 0 ? privacyUrls : undefined,
            tosUrls: tosUrls.length > 0 ? tosUrls : undefined,
            dsarUrls: dsarUrls.length > 0 ? dsarUrls : undefined,
            status: alreadyDone ? 'completed' : 'queued',
            auditId: alreadyDone?.id,
            addedAtUtc: now,
            updatedAtUtc: now,
          });
        }
      }

      if (newItems.length > 0) {
        await saveQueueItems(newItems);
      }

      return {
        ok: true,
        data: {
          repairedOriginalCount,
          createdCount: newItems.length,
          queuedCount: newItems.filter((i) => i.status === 'queued').length,
          items: await listQueueItems(),
        },
      };
    }

    case 'BG_REQUEUE_FOR_DEPTH2': {
      const [queueItems, audits] = await Promise.all([listQueueItems(), listAudits()]);
      const auditByDomain = new Map(audits.map((a) => [a.primaryDomain, a]));
      const now = new Date().toISOString();
      const updatedItems: QueueItem[] = [];
      let requeuedCount = 0;
      let skippedManualCount = 0;
      let skippedUnreachableCount = 0;

      for (const item of queueItems) {
        const audit = auditByDomain.get(item.primaryDomain);
        const hasManualProof = Boolean(
          audit?.capturedPages.some(
            (p) => p.captureMethod === 'active_tab' || p.captureMethod === 'manual_attach',
          ),
        );
        const isHumanVerified = audit?.humanOverride.reviewStatus === 'verified';
        const isKnownUnreachable = Boolean(
          audit &&
            audit.capturedPages.length === 0 &&
            audit.attentionReasons.some((r) => r.includes('Failed to load entry URL')),
        );

        if (hasManualProof || isHumanVerified) {
          skippedManualCount++;
          updatedItems.push(item);
          continue;
        }
        if (isKnownUnreachable) {
          skippedUnreachableCount++;
          updatedItems.push(item);
          continue;
        }

        requeuedCount++;
        updatedItems.push({
          ...item,
          status: 'queued',
          attentionReason: undefined,
          updatedAtUtc: now,
        });
      }

      if (updatedItems.length > 0) {
        await saveQueueItems(updatedItems);
      }
      const settings = await loadSettings();
      if (settings.enableLocalServerSync) {
        void syncQueueToLocalServer(updatedItems, settings);
      }

      return {
        ok: true,
        data: {
          requeuedCount,
          skippedManualCount,
          skippedUnreachableCount,
          items: updatedItems,
        },
      };
    }

    case 'BG_CHECK_LOCAL_SERVER': {
      const settings = await loadSettings();
      const health = await checkLocalServerHealth(settings);
      return { ok: true, data: health };
    }

    case 'BG_SYNC_ALL_TO_LOCAL_SERVER': {
      const settings = await loadSettings();
      const health = await checkLocalServerHealth(settings);
      if (!health.reachable) {
        return {
          ok: false,
          error: `Local storage server is not reachable at ${settings.localServerUrl}. Start it with "npm run server" first.`,
        };
      }

      const forceSettings = { ...settings, enableLocalServerSync: true };
      const [audits, queueItems] = await Promise.all([listAudits(), listQueueItems()]);
      let syncedAudits = 0;
      let syncedHtmls = 0;
      let syncedPdfs = 0;

      for (const audit of audits) {
        for (let i = 0; i < audit.capturedPages.length; i++) {
          const page = audit.capturedPages[i];
          const htmlBlob = await getFrozenHtml(page.id);
          if (htmlBlob?.html) {
            const okHtml = await syncHtmlProofToLocalServer(
              audit,
              page,
              i,
              htmlBlob.html,
              forceSettings,
            );
            if (okHtml) syncedHtmls++;
          }
        }
        for (const pdf of audit.capturedPdfs ?? []) {
          const pdfBlob = await getFrozenPdf(pdf.id);
          if (pdfBlob?.base64Data) {
            const okPdf = await syncPdfProofToLocalServer(
              audit,
              pdf,
              pdfBlob.base64Data,
              forceSettings,
            );
            if (okPdf) syncedPdfs++;
          }
        }
        const okAudit = await syncAuditToLocalServer(audit, forceSettings);
        if (okAudit) syncedAudits++;
      }

      await syncQueueToLocalServer(queueItems, forceSettings);

      return {
        ok: true,
        data: {
          syncedAudits,
          syncedHtmls,
          syncedPdfs,
          queueCount: queueItems.length,
          dataDir: health.dataDir,
        },
      };
    }

    case 'BG_LIST_QUEUE': {
      const [queueItems, audits] = await Promise.all([listQueueItems(), listAudits()]);
      const auditById = new Map(audits.map((a) => [a.id, a]));
      const auditByDomain = new Map(audits.map((a) => [a.primaryDomain, a]));
      const reconciled: QueueItem[] = [];
      const toPersist: QueueItem[] = [];

      for (const item of queueItems) {
        const matched =
          (item.auditId ? auditById.get(item.auditId) : undefined) ||
          auditByDomain.get(item.primaryDomain);
        if (matched && item.status !== 'running') {
          const desiredStatus =
            matched.status === 'completed'
              ? 'completed'
              : matched.status === 'needs_attention'
                ? 'needs_attention'
                : matched.status === 'error'
                  ? 'error'
                  : item.status;
          const desiredReason = matched.attentionReasons[0] || matched.lastError;
          if (
            item.status !== desiredStatus ||
            item.auditId !== matched.id ||
            item.attentionReason !== desiredReason
          ) {
            const next: QueueItem = {
              ...item,
              auditId: matched.id,
              status: desiredStatus,
              attentionReason: desiredReason,
            };
            reconciled.push(next);
            toPersist.push(next);
            continue;
          }
        }
        reconciled.push(item);
      }

      if (toPersist.length > 0) {
        await saveQueueItems(toPersist);
      }
      return { ok: true, data: reconciled };
    }

    case 'BG_CLEAR_QUEUE': {
      stopQueue();
      await clearQueueItems();
      return { ok: true };
    }

    case 'BG_GET_QUEUE_STATE': {
      return { ok: true, data: getQueueRunnerState() };
    }

    case 'BG_START_QUEUE': {
      const currentSettings = await loadSettings();
      if (currentSettings.auditMode === 'manual_assisted') {
        await saveSettings({ auditMode: 'polite_batch' });
      }
      return { ok: true, data: await startQueue() };
    }

    case 'BG_PAUSE_QUEUE': {
      return { ok: true, data: pauseQueue() };
    }

    case 'BG_RESUME_QUEUE': {
      return { ok: true, data: await resumeQueue() };
    }

    case 'BG_STOP_QUEUE': {
      return { ok: true, data: stopQueue() };
    }

    case 'BG_OPEN_QUEUE_ITEM_TAB': {
      const items = await listQueueItems();
      const target = items.find((i) => i.id === request.queueItemId);
      if (!target) return { ok: false, error: 'Queue item not found.' };
      await chrome.tabs.create({ url: target.entryUrl, active: true });
      return { ok: true };
    }

    case 'BG_OPEN_URL_FOR_MANUAL_REVIEW': {
      if (!/^https?:\/\//i.test(request.url)) {
        return { ok: false, error: 'Invalid URL.' };
      }
      const tab = await chrome.tabs.create({ url: request.url, active: true });
      if (tab.windowId !== undefined) {
        chrome.sidePanel?.open?.({ windowId: tab.windowId }).catch(() => {});
      }
      return { ok: true };
    }

    case 'BG_OPEN_DASHBOARD': {
      const url = chrome.runtime.getURL('dashboard.html');
      await chrome.tabs.create({ url });
      return { ok: true };
    }

    default:
      return { ok: false, error: 'Unsupported background request.' };
  }
}

chrome.runtime.onMessage.addListener((message: BackgroundRequest, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || !message.type.startsWith('BG_')) {
    return false;
  }

  handleRequest(message)
    .then((res) => sendResponse(res))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      } satisfies BackgroundResponse),
    );

  return true;
});
