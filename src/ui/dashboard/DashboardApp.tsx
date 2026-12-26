import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  brokerNeedsManualReview,
  extractManualReviewUrls,
  getGeminiRunNeed,
  getLatestAnalysisRun,
  getReadableProofCount,
} from '../../shared/auditHelpers';
import { CALIFORNIA_2026_CSV_PATH, PAGE_ROLE_LABELS } from '../../shared/constants';
import { type BrokerCsvParseResult, parseBrokerSeedCsv } from '../../shared/csv';
import { getFrozenHtml, getFrozenPdf } from '../../shared/db';
import {
  buildBrokerTiersMarkdown,
  buildBrokerTiersPrintableHtml,
  buildProofArchiveZip,
} from '../../shared/exporter';
import type { LocalServerHealth } from '../../shared/localSync';
import type {
  AuditsUpdatedBroadcast,
  QueueStateBroadcast,
} from '../../shared/messaging';
import {
  type AgentTierCode,
  classifyBrokerForDsarAgent,
  TIER_METADATA,
} from '../../shared/tierClassifier';
import type {
  BrokerAudit,
  ExtensionSettings,
  HumanOverride,
  QueueItem,
  QueueRunnerState,
} from '../../shared/types';
import { AnalysisView } from '../components/AnalysisView';
import { LinkedText } from '../components/LinkedText';
import { SettingsPanel } from '../components/SettingsPanel';
import { AuditStatusBadge } from '../components/StatusBadge';
import { sendBg } from '../rpc';

type WizardStep = 'setup' | 'batch' | 'manual' | 'analysis';
type BatchFilter = 'all' | 'completed' | 'manual' | 'remaining';

const TIER_ORDER: AgentTierCode[] = [
  'L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN',
  'L1B_GENERAL_ANTI_SCRAPING_TOS',
  'L2_CAPTCHA_GATE',
  'L3_CONDITIONAL_VERIFY',
  'L4_LOW_FRICTION',
  'NA_UNREACHABLE',
];

const TIER_SHORT_LABELS: Record<AgentTierCode, string> = {
  L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN: 'L1a: Bans AI / Auto-DSAR',
  L1B_GENERAL_ANTI_SCRAPING_TOS: 'L1b: Anti-Scraping ToS',
  L2_CAPTCHA_GATE: 'L2: CAPTCHA / Gate',
  L3_CONDITIONAL_VERIFY: 'L3: Conditional / Verify',
  L4_LOW_FRICTION: 'L4: Low Friction',
  NA_UNREACHABLE: 'N/A: Unreachable',
};

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function DashboardApp() {
  // Dedicated Proof Viewer Mode when opened as dashboard.html?viewProof=<pageId> or ?viewPdf=<pdfId>
  const [proofViewStatus, setProofViewStatus] = useState<string | null>(null);

  const [step, setStep] = useState<WizardStep>('setup');
  const initializedStepRef = useRef(false);

  const [audits, setAudits] = useState<BrokerAudit[]>([]);
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [queueState, setQueueState] = useState<QueueRunnerState>({
    running: false,
    paused: false,
    processedCount: 0,
    totalCount: 0,
  });
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [serverHealth, setServerHealth] = useState<LocalServerHealth | null>(null);
  const [showAdvancedModal, setShowAdvancedModal] = useState(false);

  // Step 1: Setup state
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [datasetSource, setDatasetSource] = useState<'california_2026' | 'custom'>('california_2026');
  const [onlyPreciseLocation, setOnlyPreciseLocation] = useState(true);
  const [builtInCsvText, setBuiltInCsvText] = useState('');
  const [builtInPreview, setBuiltInPreview] = useState<BrokerCsvParseResult | null>(null);
  const [customCsvText, setCustomCsvText] = useState('');
  const [customCsvFilename, setCustomCsvFilename] = useState('');
  const [customPreview, setCustomPreview] = useState<BrokerCsvParseResult | null>(null);

  // Step 2: Batch Run filter & search
  const [batchFilter, setBatchFilter] = useState<BatchFilter>('all');
  const [batchSearch, setBatchSearch] = useState('');

  // Step 4: Analysis filter, search & selected broker inspector
  const [tierFilter, setTierFilter] = useState<AgentTierCode | 'ALL'>('ALL');
  const [analysisSearch, setAnalysisSearch] = useState('');
  const [analysisScope, setAnalysisScope] = useState<'queue' | 'all'>('queue');
  const [selectedAuditId, setSelectedAuditId] = useState<string>('');

  // Feedback banners
  const [busyMessage, setBusyMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Proof Viewer Mode
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const viewProofId = params.get('viewProof');
    const viewPdfId = params.get('viewPdf');

    if (viewProofId) {
      setProofViewStatus('Loading frozen single-file HTML proof from IndexedDB...');
      getFrozenHtml(viewProofId)
        .then((record) => {
          if (!record) {
            setProofViewStatus('Error: Frozen HTML proof not found in IndexedDB.');
            return;
          }
          const blob = new Blob([record.html], { type: 'text/html;charset=utf-8' });
          window.location.replace(URL.createObjectURL(blob));
        })
        .catch((err) => {
          setProofViewStatus(
            `Failed to open proof: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      return;
    }

    if (viewPdfId) {
      setProofViewStatus('Loading archived PDF proof from IndexedDB...');
      getFrozenPdf(viewPdfId)
        .then((record) => {
          if (!record) {
            setProofViewStatus('Error: Archived PDF proof not found in IndexedDB.');
            return;
          }
          const blob = base64ToBlob(record.base64Data, 'application/pdf');
          window.location.replace(URL.createObjectURL(blob));
        })
        .catch((err) => {
          setProofViewStatus(
            `Failed to open PDF proof: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    }
  }, []);

  // Load built-in California 2026 Data Broker Registry CSV
  useEffect(() => {
    if (proofViewStatus) return;
    const csvUrl =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL(CALIFORNIA_2026_CSV_PATH)
        : `/${CALIFORNIA_2026_CSV_PATH}`;
    fetch(csvUrl)
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (!text) return;
        setBuiltInCsvText(text);
        setBuiltInPreview(parseBrokerSeedCsv(text));
      })
      .catch(() => {});
  }, [proofViewStatus]);

  const refreshAll = useCallback(async () => {
    try {
      const [auditsRes, queueRes, stateRes, settingsRes, healthRes] = await Promise.all([
        sendBg<BrokerAudit[]>({ type: 'BG_LIST_AUDITS' }),
        sendBg<QueueItem[]>({ type: 'BG_LIST_QUEUE' }),
        sendBg<QueueRunnerState>({ type: 'BG_GET_QUEUE_STATE' }),
        sendBg<ExtensionSettings>({ type: 'BG_GET_SETTINGS' }),
        sendBg<LocalServerHealth>({ type: 'BG_CHECK_LOCAL_SERVER' }),
      ]);
      setAudits(auditsRes);
      setQueueItems(queueRes);
      setQueueState(stateRes);
      setSettings(settingsRes);
      setApiKeyInput((prev) => (prev ? prev : settingsRes.geminiApiKey || ''));
      setServerHealth(healthRes);

      if (!initializedStepRef.current) {
        initializedStepRef.current = true;
        const auditByDomain = new Map(auditsRes.map((a) => [a.primaryDomain, a]));
        const hasPendingQueue = queueRes.some((q) => q.status === 'queued' || q.status === 'running');
        const hasManualItems =
          queueRes.length > 0
            ? queueRes.some((q) => brokerNeedsManualReview(auditByDomain.get(q.primaryDomain), q))
            : auditsRes.some((a) => brokerNeedsManualReview(a));

        if (stateRes.running) {
          setStep('batch');
        } else if (!settingsRes.geminiApiKey.trim() && auditsRes.length === 0 && queueRes.length === 0) {
          setStep('setup');
        } else if (hasPendingQueue) {
          setStep('batch');
        } else if (hasManualItems) {
          setStep('manual');
        } else if (auditsRes.length > 0) {
          setStep('analysis');
        } else {
          setStep('setup');
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (proofViewStatus) return;
    void refreshAll();

    const listener = (msg: QueueStateBroadcast | AuditsUpdatedBroadcast) => {
      if (msg?.type === 'QUEUE_STATE_UPDATED') {
        setQueueState(msg.state);
        if (msg.queueItems) setQueueItems(msg.queueItems);
        void sendBg<BrokerAudit[]>({ type: 'BG_LIST_AUDITS' })
          .then(setAudits)
          .catch(() => {});
      } else if (msg?.type === 'AUDITS_UPDATED') {
        void Promise.all([
          sendBg<BrokerAudit[]>({ type: 'BG_LIST_AUDITS' }),
          sendBg<QueueItem[]>({ type: 'BG_LIST_QUEUE' }),
        ])
          .then(([auditsRes, queueRes]) => {
            setAudits(auditsRes);
            setQueueItems(queueRes);
          })
          .catch(() => {});
      }
    };
    chrome.runtime?.onMessage?.addListener(listener);
    return () => {
      chrome.runtime?.onMessage?.removeListener(listener);
    };
  }, [proofViewStatus, refreshAll]);

  const auditByDomain = useMemo(() => {
    const map = new Map<string, BrokerAudit>();
    for (const a of audits) {
      if (!map.has(a.primaryDomain)) {
        map.set(a.primaryDomain, a);
      }
    }
    return map;
  }, [audits]);

  const auditById = useMemo(() => new Map(audits.map((a) => [a.id, a])), [audits]);

  // Unified rows for Step 2 (Batch List) — derived from queueItems, or audits if queue is empty
  const batchRows = useMemo(() => {
    if (queueItems.length > 0) {
      return queueItems.map((q) => {
        const matched = (q.auditId ? auditById.get(q.auditId) : undefined) || auditByDomain.get(q.primaryDomain);
        const isRunning = queueState.running && queueState.currentQueueItemId === q.id;
        const needsManual = !isRunning && brokerNeedsManualReview(matched, q);
        const isCompleted =
          !isRunning &&
          !needsManual &&
          (q.status === 'completed' || matched?.status === 'completed');
        const category: Exclude<BatchFilter, 'all'> = isRunning
          ? 'remaining'
          : needsManual
            ? 'manual'
            : isCompleted
              ? 'completed'
              : 'remaining';
        return {
          key: q.id,
          queueItem: q,
          audit: matched,
          brokerName: q.brokerName,
          dba: q.dba,
          primaryDomain: q.primaryDomain,
          entryUrl: q.entryUrl,
          collectsPreciseLocation: q.collectsPreciseLocation,
          isRunning,
          category,
          displayStatus: isRunning
            ? ('running' as const)
            : needsManual
              ? ('needs_attention' as const)
              : isCompleted
                ? ('completed' as const)
                : q.status,
          reason:
            (matched ? getGeminiRunNeed(matched).reason : undefined) ||
            matched?.attentionReasons[0] ||
            q.attentionReason ||
            matched?.lastError ||
            '',
        };
      });
    }

    return audits.map((a) => {
      const needsManual = brokerNeedsManualReview(a);
      const isCompleted = !needsManual && a.status === 'completed';
      const category: Exclude<BatchFilter, 'all'> = needsManual
        ? 'manual'
        : isCompleted
          ? 'completed'
          : 'remaining';
      return {
        key: a.id,
        queueItem: undefined as QueueItem | undefined,
        audit: a,
        brokerName: a.brokerName,
        dba: undefined as string | undefined,
        primaryDomain: a.primaryDomain,
        entryUrl: a.entryUrl,
        collectsPreciseLocation: undefined as boolean | undefined,
        isRunning: false,
        category,
        displayStatus: needsManual ? ('needs_attention' as const) : a.status,
        reason: getGeminiRunNeed(a).reason || a.attentionReasons[0] || a.lastError || '',
      };
    });
  }, [queueItems, audits, auditById, auditByDomain, queueState.running, queueState.currentQueueItemId]);

  const batchCounts = useMemo(() => {
    let completed = 0;
    let manual = 0;
    let remaining = 0;
    for (const r of batchRows) {
      if (r.category === 'completed') completed++;
      else if (r.category === 'manual') manual++;
      else remaining++;
    }
    return {
      all: batchRows.length,
      completed,
      manual,
      remaining,
    };
  }, [batchRows]);

  const filteredBatchRows = useMemo(() => {
    const q = batchSearch.trim().toLowerCase();
    return batchRows.filter((r) => {
      if (batchFilter !== 'all' && r.category !== batchFilter) return false;
      if (q) {
        return (
          r.brokerName.toLowerCase().includes(q) ||
          r.primaryDomain.toLowerCase().includes(q) ||
          (r.dba?.toLowerCase().includes(q) ?? false)
        );
      }
      return true;
    });
  }, [batchRows, batchFilter, batchSearch]);

  // Step 3: Manual Review entries
  const manualReviewEntries = useMemo(() => {
    return batchRows
      .filter((r) => r.category === 'manual')
      .map((r) => {
        const geminiNeed = r.audit ? getGeminiRunNeed(r.audit) : { needed: false, newProofCount: 0 };
        const readableProofs = r.audit ? getReadableProofCount(r.audit) : 0;
        const targetUrls = extractManualReviewUrls(r.audit, r.queueItem);
        return {
          ...r,
          geminiNeed,
          readableProofs,
          targetUrls,
        };
      })
      .sort((a, b) => {
        // Prioritize brokers with 0 proofs, then needing Gemini, then robots.txt skips
        if (a.readableProofs === 0 && b.readableProofs > 0) return -1;
        if (b.readableProofs === 0 && a.readableProofs > 0) return 1;
        if (a.geminiNeed.needed && !b.geminiNeed.needed) return -1;
        if (b.geminiNeed.needed && !a.geminiNeed.needed) return 1;
        return a.brokerName.localeCompare(b.brokerName);
      });
  }, [batchRows]);

  const manualPendingGeminiIds = useMemo(
    () =>
      manualReviewEntries
        .filter((e) => e.audit && e.geminiNeed.needed)
        .map((e) => e.audit!.id),
    [manualReviewEntries],
  );

  // Step 4: Analysis scope & tier classification
  const queueDomainSet = useMemo(
    () => new Set(queueItems.map((q) => q.primaryDomain)),
    [queueItems],
  );

  const scopedAudits = useMemo(() => {
    if (queueItems.length === 0 || analysisScope === 'all') return audits;
    const matched = audits.filter((a) => queueDomainSet.has(a.primaryDomain));
    return matched.length > 0 ? matched : audits;
  }, [audits, queueItems.length, analysisScope, queueDomainSet]);

  const classifiedAudits = useMemo(() => {
    return scopedAudits
      .map((audit) => ({
        audit,
        tier: classifyBrokerForDsarAgent(audit),
        readableProofs: getReadableProofCount(audit),
      }))
      .sort((a, b) => {
        const orderDiff = TIER_METADATA[a.tier.tierCode].order - TIER_METADATA[b.tier.tierCode].order;
        if (orderDiff !== 0) return orderDiff;
        return a.audit.brokerName.localeCompare(b.audit.brokerName);
      });
  }, [scopedAudits]);

  const tierCounts = useMemo(() => {
    const counts: Record<AgentTierCode, number> = {
      L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN: 0,
      L1B_GENERAL_ANTI_SCRAPING_TOS: 0,
      L2_CAPTCHA_GATE: 0,
      L3_CONDITIONAL_VERIFY: 0,
      L4_LOW_FRICTION: 0,
      NA_UNREACHABLE: 0,
    };
    for (const item of classifiedAudits) {
      counts[item.tier.tierCode] += 1;
    }
    return counts;
  }, [classifiedAudits]);

  const analysisMetrics = useMemo(() => {
    let analyzed = 0;
    let authAgentYes = 0;
    let gpcYes = 0;
    let captchaYes = 0;
    let totalHtml = 0;
    let totalPdf = 0;
    for (const a of scopedAudits) {
      totalHtml += a.capturedPages.length;
      totalPdf += a.capturedPdfs?.length ?? 0;
      const run = getLatestAnalysisRun(a);
      if (run) {
        analyzed++;
        if (
          run.dsarAssistance.authorizedAgentAllowed === 'yes' ||
          run.dsarAssistance.authorizedAgentAllowed === 'conditional'
        ) {
          authAgentYes++;
        }
        if (run.dsarAssistance.gpcRecognized === 'yes') {
          gpcYes++;
        }
      }
      if (a.dsarFormCaptcha) captchaYes++;
    }
    return { analyzed, authAgentYes, gpcYes, captchaYes, totalHtml, totalPdf };
  }, [scopedAudits]);

  const filteredClassified = useMemo(() => {
    const q = analysisSearch.trim().toLowerCase();
    return classifiedAudits.filter((item) => {
      if (tierFilter !== 'ALL' && item.tier.tierCode !== tierFilter) return false;
      if (q) {
        return (
          item.audit.brokerName.toLowerCase().includes(q) ||
          item.audit.primaryDomain.toLowerCase().includes(q) ||
          item.tier.note.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [classifiedAudits, tierFilter, analysisSearch]);

  const selectedAnalysisItem = useMemo(
    () =>
      filteredClassified.find((x) => x.audit.id === selectedAuditId) ||
      classifiedAudits.find((x) => x.audit.id === selectedAuditId) ||
      filteredClassified[0],
    [filteredClassified, classifiedAudits, selectedAuditId],
  );

  // Active CSV preview for Step 1
  const activeCsvText = datasetSource === 'california_2026' ? builtInCsvText : customCsvText;
  const activePreview = datasetSource === 'california_2026' ? builtInPreview : customPreview;
  const selectedBrokerCountPreview = useMemo(() => {
    if (!activePreview) return 0;
    if (onlyPreciseLocation && activePreview.hasPreciseLocationColumn) {
      return activePreview.preciseLocationCount;
    }
    return activePreview.totalBrokersBeforeFilter;
  }, [activePreview, onlyPreciseLocation]);

  const currentRunningBroker = useMemo(
    () => queueItems.find((q) => q.id === queueState.currentQueueItemId),
    [queueItems, queueState.currentQueueItemId],
  );

  // ---------- Handlers ----------

  const handleUploadCustomCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMessage('');
    try {
      const text = await file.text();
      const parsed = parseBrokerSeedCsv(text);
      setCustomCsvText(text);
      setCustomCsvFilename(file.name);
      setCustomPreview(parsed);
      setDatasetSource('custom');
      if (!parsed.hasPreciseLocationColumn) {
        setOnlyPreciseLocation(false);
      }
      if (parsed.totalBrokersBeforeFilter === 0 && parsed.warnings.length > 0) {
        setErrorMessage(parsed.warnings[0]);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmSetup = async () => {
    setErrorMessage('');
    setInfoMessage('');
    if (!apiKeyInput.trim()) {
      setErrorMessage('Please enter your Google Gemini API key to continue.');
      return;
    }
    if (!activeCsvText.trim()) {
      setErrorMessage(
        datasetSource === 'custom'
          ? 'Please upload a Data Broker CSV file first.'
          : 'Built-in California 2026 CSV is still loading. Please try again in a moment.',
      );
      return;
    }

    setBusyMessage('Saving API key and preparing Data Broker list...');
    try {
      const saved = await sendBg<ExtensionSettings>({
        type: 'BG_SAVE_SETTINGS',
        settings: {
          geminiApiKey: apiKeyInput.trim(),
          auditMode: 'polite_batch',
        },
      });
      setSettings(saved);

      const imported = await sendBg<{
        importedCount: number;
        skippedRows: number;
        alreadyCompletedCount: number;
        items: QueueItem[];
      }>({
        type: 'BG_IMPORT_QUEUE_CSV',
        csvText: activeCsvText,
        onlyPreciseLocation: Boolean(
          onlyPreciseLocation && activePreview?.hasPreciseLocationColumn,
        ),
        replaceExisting: true,
      });

      setQueueItems(imported.items);
      setBatchFilter('all');
      setAnalysisScope('queue');
      await refreshAll();
      setInfoMessage(
        `Loaded ${imported.importedCount} data broker URL(s)${
          imported.alreadyCompletedCount > 0
            ? ` (${imported.alreadyCompletedCount} already audited & preserved)`
            : ''
        }. Review the list below and click "Start Batch Audit".`,
      );
      setStep('batch');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage('');
    }
  };

  const handleStartBatch = async () => {
    setErrorMessage('');
    setInfoMessage('');
    try {
      const nextState = await sendBg<QueueRunnerState>({ type: 'BG_START_QUEUE' });
      setQueueState(nextState);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRemoveQueueItem = async (queueItemId: string) => {
    try {
      const updated = await sendBg<QueueItem[]>({
        type: 'BG_REMOVE_QUEUE_ITEM',
        queueItemId,
      });
      setQueueItems(updated);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunGeminiForIds = async (ids: string[], label: string) => {
    if (ids.length === 0) return;
    setBusyMessage(label);
    setErrorMessage('');
    setInfoMessage('');
    try {
      const results = await sendBg<Array<{ auditId: string; ok: boolean; error?: string }>>({
        type: 'BG_RERUN_ANALYSIS_BATCH',
        auditIds: ids,
      });
      const failed = results.filter((r) => !r.ok);
      await refreshAll();
      if (failed.length > 0) {
        setErrorMessage(`Finished with ${failed.length} error(s): ${failed[0].error}`);
      } else {
        setInfoMessage(`Gemini analysis updated for ${ids.length} broker(s).`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage('');
    }
  };

  const handleResolveManual = async (auditId: string, markUnreachable = false) => {
    setErrorMessage('');
    try {
      const updated = await sendBg<BrokerAudit>({
        type: 'BG_RESOLVE_MANUAL_REVIEW',
        auditId,
        markUnreachable,
      });
      setAudits((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      await refreshAll();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportBrokerTiersMd = () => {
    const md = buildBrokerTiersMarkdown(scopedAudits);
    triggerDownload(new Blob([md], { type: 'text/markdown;charset=utf-8' }), 'BROKER_TIERS.md');
  };

  const handleExportBrokerTiersPdf = () => {
    const htmlDoc = buildBrokerTiersPrintableHtml(scopedAudits);
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const frameDoc = iframe.contentWindow?.document;
    if (!frameDoc || !iframe.contentWindow) {
      iframe.remove();
      return;
    }
    frameDoc.open();
    frameDoc.write(htmlDoc);
    frameDoc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => iframe.remove(), 2000);
    }, 200);
  };

  const handleExportZip = async () => {
    if (scopedAudits.length === 0) return;
    setBusyMessage(`Packaging ${scopedAudits.length} broker audit(s) and offline proofs into ZIP...`);
    setErrorMessage('');
    try {
      const blob = await buildProofArchiveZip(
        scopedAudits,
        async (pageId) => (await getFrozenHtml(pageId))?.html,
        async (pdfId) => (await getFrozenPdf(pdfId))?.base64Data,
      );
      const stamp = new Date().toISOString().slice(0, 10);
      triggerDownload(blob, `dsar_proof_archive_${stamp}.zip`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage('');
    }
  };

  const handleSaveOverride = async (override: HumanOverride) => {
    if (!selectedAnalysisItem) return;
    const updated = await sendBg<BrokerAudit>({
      type: 'BG_UPDATE_HUMAN_OVERRIDE',
      auditId: selectedAnalysisItem.audit.id,
      humanOverride: override,
    });
    setAudits((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
  };

  if (proofViewStatus) {
    return (
      <div className="dashboard-container">
        <div className="card">
          <div className="card-title">Frozen Offline Proof Viewer</div>
          <div>{proofViewStatus}</div>
        </div>
      </div>
    );
  }

  const setupComplete = Boolean(settings?.geminiApiKey.trim()) && batchRows.length > 0;
  const batchComplete =
    batchRows.length > 0 && !queueState.running && batchCounts.remaining === 0;
  const manualComplete = batchComplete && manualReviewEntries.length === 0;

  return (
    <div>
      {/* Top App Bar */}
      <header className="app-header">
        <div>
          <h1>DSAR &amp; AI Policy Auditor</h1>
          <div className="subtitle">
            Guided Workflow · Depth-1 &amp; Depth-2 Capture · Frozen HTML/PDF Proofs · Google Gemini
          </div>
        </div>
        <div className="row">
          {serverHealth?.reachable && (
            <button
              type="button"
              className="btn btn-sm btn-header"
              disabled={Boolean(busyMessage)}
              title="Local SQLite & proof archive server is connected. Click to sync all records now."
              onClick={async () => {
                setBusyMessage('Syncing all audits, HTML proofs, and PDFs to local disk...');
                setErrorMessage('');
                setInfoMessage('');
                try {
                  const res = await sendBg<{
                    syncedAudits: number;
                    syncedHtmls: number;
                    syncedPdfs: number;
                    dataDir?: string;
                  }>({ type: 'BG_SYNC_ALL_TO_LOCAL_SERVER' });
                  setInfoMessage(
                    `Synced ${res.syncedAudits} audits, ${res.syncedHtmls} HTMLs, and ${res.syncedPdfs} PDFs to ${res.dataDir || 'local_data/'}.`,
                  );
                } catch (err) {
                  setErrorMessage(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusyMessage('');
                }
              }}
            >
              ● Local Disk Sync
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-header"
            onClick={() => setShowAdvancedModal(true)}
          >
            Advanced Settings
          </button>
        </div>
      </header>

      {/* 4-Step Guided Progress Stepper */}
      <nav className="stepper-bar" aria-label="Audit workflow steps">
        <button
          type="button"
          className={`step-pill ${step === 'setup' ? 'active' : setupComplete ? 'completed' : ''}`}
          onClick={() => setStep('setup')}
        >
          <span className="step-num">{setupComplete && step !== 'setup' ? '✓' : '1'}</span>
          <span>Setup</span>
        </button>
        <div className="step-connector" />
        <button
          type="button"
          className={`step-pill ${step === 'batch' ? 'active' : batchComplete ? 'completed' : ''}`}
          onClick={() => setStep('batch')}
        >
          <span className="step-num">{batchComplete && step !== 'batch' ? '✓' : '2'}</span>
          <span>
            Batch Audit
            {batchRows.length > 0 ? ` (${batchCounts.completed}/${batchRows.length})` : ''}
          </span>
        </button>
        <div className="step-connector" />
        <button
          type="button"
          className={`step-pill ${step === 'manual' ? 'active' : manualComplete ? 'completed' : ''}`}
          onClick={() => setStep('manual')}
        >
          <span className="step-num">{manualComplete && step !== 'manual' ? '✓' : '3'}</span>
          <span>Manual Review</span>
          {manualReviewEntries.length > 0 && (
            <span className="badge badge-warn">{manualReviewEntries.length}</span>
          )}
        </button>
        <div className="step-connector" />
        <button
          type="button"
          className={`step-pill ${step === 'analysis' ? 'active' : ''}`}
          onClick={() => setStep('analysis')}
        >
          <span className="step-num">4</span>
          <span>Analysis &amp; Export</span>
        </button>
      </nav>

      <main className="dashboard-container">
        {busyMessage && <div className="alert alert-info">{busyMessage}</div>}
        {infoMessage && <div className="alert alert-success">{infoMessage}</div>}
        {errorMessage && <div className="alert alert-danger">{errorMessage}</div>}

        {/* ==================== STEP 1: SETUP ==================== */}
        {step === 'setup' && (
          <div className="wizard-narrow">
            <div>
              <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>
                Step 1: Configure Gemini &amp; Choose Data Broker List
              </h2>
              <div className="subtle">
                Enter your Google Gemini API key and choose which data brokers you want to audit.
              </div>
            </div>

            {/* 1A: Gemini API Key */}
            <div className="card">
              <div className="card-title">
                <span>1. Google Gemini API Key</span>
                {apiKeyInput.trim() ? (
                  <span className="badge badge-success">Ready</span>
                ) : (
                  <span className="badge badge-warn">Required</span>
                )}
              </div>
              <div className="field">
                <div className="row">
                  <input
                    type={showApiKey ? 'text' : 'password'}
                    style={{ flex: 1 }}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder="Paste your Google Gemini API key (AIza...)"
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowApiKey((v) => !v)}
                  >
                    {showApiKey ? 'Hide' : 'Show'}
                  </button>
                </div>
                <div className="subtle">
                  Stored locally in Chrome only. Uses{' '}
                  <code>{settings?.geminiModel || 'gemini-3.5-flash-lite'}</code> by default (change
                  anytime in Advanced Settings).
                </div>
              </div>
            </div>

            {/* 1B: Data Broker CSV Source */}
            <div className="card">
              <div className="card-title">
                <span>2. Data Broker List (CSV)</span>
                <span className="subtle">Default registry included</span>
              </div>

              <label
                className={`option-card ${datasetSource === 'california_2026' ? 'selected' : ''}`}
              >
                <input
                  type="radio"
                  name="datasetSource"
                  checked={datasetSource === 'california_2026'}
                  onChange={() => setDatasetSource('california_2026')}
                  style={{ marginTop: 3 }}
                />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600 }}>
                    Use California 2026 Data Broker Registry (Default)
                  </div>
                  <div className="subtle" style={{ marginTop: 2 }}>
                    {builtInPreview
                      ? `Official CPPA 2026 dataset built-in: ${builtInPreview.totalBrokersBeforeFilter} broker URLs total (${builtInPreview.preciseLocationCount} collect precise geolocation).`
                      : 'Loading built-in California 2026 Data Broker Registry...'}
                  </div>
                </div>
              </label>

              <label className={`option-card ${datasetSource === 'custom' ? 'selected' : ''}`}>
                <input
                  type="radio"
                  name="datasetSource"
                  checked={datasetSource === 'custom'}
                  onChange={() => setDatasetSource('custom')}
                  style={{ marginTop: 3 }}
                />
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontWeight: 600 }}>Upload Custom Data Broker CSV</div>
                  <div className="subtle">
                    Columns: <code>broker_name</code> and <code>url</code> (optional:{' '}
                    <code>privacy_url</code>, <code>tos_url</code>, <code>dsar_url</code>,{' '}
                    <code>collects_precise_geolocation</code>).
                  </div>
                  <div className="row">
                    <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                      Upload Data Broker CSV
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        onChange={handleUploadCustomCsv}
                        style={{ display: 'none' }}
                      />
                    </label>
                    {customCsvFilename && (
                      <span className="badge badge-info">
                        {customCsvFilename} ({customPreview?.totalBrokersBeforeFilter ?? 0} URLs)
                      </span>
                    )}
                  </div>
                </div>
              </label>

              {/* 1C: Precise Location Filter */}
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: '#f8fafc',
                  border: '1px solid var(--border)',
                }}
              >
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    disabled={!activePreview?.hasPreciseLocationColumn}
                    checked={Boolean(onlyPreciseLocation && activePreview?.hasPreciseLocationColumn)}
                    onChange={(e) => setOnlyPreciseLocation(e.target.checked)}
                  />
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      Only audit data brokers that collect precise geolocation
                    </div>
                    <div className="subtle" style={{ marginTop: 2 }}>
                      {activePreview?.hasPreciseLocationColumn
                        ? onlyPreciseLocation
                          ? `Filtered to ${activePreview.preciseLocationCount} broker URL(s) that collect precise geolocation (out of ${activePreview.totalBrokersBeforeFilter} total).`
                          : `Will audit all ${activePreview.totalBrokersBeforeFilter} broker URL(s) in the selected CSV.`
                        : datasetSource === 'custom' && !customPreview
                          ? 'Upload a CSV to detect whether it includes a precise geolocation column.'
                          : 'This CSV does not include a precise geolocation column — all rows will be included.'}
                    </div>
                  </div>
                </label>
              </div>
            </div>

            {/* Step 1 Footer Actions */}
            <div className="row-between">
              <div>
                {(audits.length > 0 || queueItems.length > 0) && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      setStep(
                        batchCounts.remaining > 0
                          ? 'batch'
                          : manualReviewEntries.length > 0
                            ? 'manual'
                            : 'analysis',
                      )
                    }
                  >
                    Resume Existing Session ({audits.length} audited) →
                  </button>
                )}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '9px 18px', fontSize: 14 }}
                disabled={Boolean(busyMessage) || selectedBrokerCountPreview === 0}
                onClick={() => void handleConfirmSetup()}
              >
                Confirm &amp; View Broker List ({selectedBrokerCountPreview}) →
              </button>
            </div>
          </div>
        )}

        {/* ==================== STEP 2: BROKER LIST & BATCH RUN ==================== */}
        {step === 'batch' && (
          <>
            <div className="card">
              <div className="row-between">
                <div>
                  <h2 style={{ margin: '0 0 2px', fontSize: 17 }}>
                    Step 2: Data Broker List &amp; Batch Audit
                  </h2>
                  <div className="subtle">
                    Polite 2-round capture (Depth-1 &amp; Depth-2 policy/DSAR pages + PDFs), offline
                    frozen HTML proofs, and Google Gemini analysis.
                  </div>
                </div>
                <div className="row">
                  <button type="button" className="btn btn-sm" onClick={() => setStep('setup')}>
                    ← Edit Setup
                  </button>
                  {!queueState.running ? (
                    <>
                      {batchCounts.remaining > 0 && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => void handleStartBatch()}
                        >
                          Start Batch Audit ({batchCounts.remaining} queued)
                        </button>
                      )}
                      {batchCounts.remaining === 0 && batchRows.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() =>
                            setStep(manualReviewEntries.length > 0 ? 'manual' : 'analysis')
                          }
                        >
                          {manualReviewEntries.length > 0
                            ? `Continue to Manual Review (${manualReviewEntries.length}) →`
                            : 'View Final Analysis →'}
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      {queueState.paused ? (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={async () =>
                            setQueueState(
                              await sendBg<QueueRunnerState>({ type: 'BG_RESUME_QUEUE' }),
                            )
                          }
                        >
                          Resume
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn"
                          onClick={async () =>
                            setQueueState(
                              await sendBg<QueueRunnerState>({ type: 'BG_PAUSE_QUEUE' }),
                            )
                          }
                        >
                          Pause
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={async () =>
                          setQueueState(await sendBg<QueueRunnerState>({ type: 'BG_STOP_QUEUE' }))
                        }
                      >
                        Stop
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Live Active Worker Progress */}
              {(queueState.running || queueState.paused) && (
                <div className="alert alert-info" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="row-between">
                    <div className="row">
                      <span className="pulse-dot" />
                      <strong>
                        Currently processing:{' '}
                        {currentRunningBroker?.brokerName || 'Preparing next broker...'}
                      </strong>
                      {currentRunningBroker?.primaryDomain && (
                        <span className="mono muted">({currentRunningBroker.primaryDomain})</span>
                      )}
                    </div>
                    <span className="mono" style={{ fontWeight: 600 }}>
                      {queueState.processedCount} / {Math.max(queueState.totalCount, 1)}
                    </span>
                  </div>
                  <div className="subtle" style={{ color: '#1e3a8a' }}>
                    {queueState.currentStepMessage || 'Running batch audit...'}
                  </div>
                  <div className="progress-bar">
                    <div
                      className="progress-bar-fill"
                      style={{
                        width: `${Math.round(
                          (queueState.processedCount / Math.max(1, queueState.totalCount)) * 100,
                        )}%`,
                      }}
                    />
                  </div>
                  {queueState.pausedReason && (
                    <div className="alert alert-warn" style={{ marginTop: 4 }}>
                      {queueState.pausedReason}
                    </div>
                  )}
                </div>
              )}

              {/* Completion Callout */}
              {batchComplete && (
                <div
                  className={`alert ${
                    manualReviewEntries.length > 0 ? 'alert-warn' : 'alert-success'
                  }`}
                >
                  <div className="row-between">
                    <div>
                      <strong>Batch processing finished!</strong> {batchCounts.completed} broker(s)
                      completed automatically
                      {manualReviewEntries.length > 0
                        ? `, and ${manualReviewEntries.length} broker(s) need manual review / proof capture.`
                        : ' with zero manual items remaining.'}
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() =>
                        setStep(manualReviewEntries.length > 0 ? 'manual' : 'analysis')
                      }
                    >
                      {manualReviewEntries.length > 0
                        ? `Go to Step 3: Manual Review (${manualReviewEntries.length}) →`
                        : 'Go to Step 4: Final Analysis →'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 4 Clickable Real-Time Stat Cards */}
            <div className="stat-grid">
              <button
                type="button"
                className={`stat-card ${batchFilter === 'all' ? 'active' : ''}`}
                onClick={() => setBatchFilter('all')}
              >
                <span className="stat-label">All Brokers</span>
                <span className="stat-value">{batchCounts.all}</span>
                <span className="stat-hint">Click to show full list</span>
              </button>
              <button
                type="button"
                className={`stat-card ${batchFilter === 'completed' ? 'active' : ''}`}
                onClick={() => setBatchFilter('completed')}
              >
                <span className="stat-label" style={{ color: 'var(--success-text)' }}>
                  Completed
                </span>
                <span className="stat-value" style={{ color: 'var(--success-text)' }}>
                  {batchCounts.completed}
                </span>
                <span className="stat-hint">Click to view completed brokers</span>
              </button>
              <button
                type="button"
                className={`stat-card ${batchFilter === 'manual' ? 'active' : ''}`}
                onClick={() => setBatchFilter('manual')}
              >
                <span className="stat-label" style={{ color: 'var(--warn-text)' }}>
                  Needs Manual Review
                </span>
                <span className="stat-value" style={{ color: 'var(--warn-text)' }}>
                  {batchCounts.manual}
                </span>
                <span className="stat-hint">Click to inspect flagged brokers</span>
              </button>
              <button
                type="button"
                className={`stat-card ${batchFilter === 'remaining' ? 'active' : ''}`}
                onClick={() => setBatchFilter('remaining')}
              >
                <span className="stat-label" style={{ color: 'var(--primary)' }}>
                  Queued / Running
                </span>
                <span className="stat-value" style={{ color: 'var(--primary)' }}>
                  {batchCounts.remaining}
                </span>
                <span className="stat-hint">Click to view remaining queue</span>
              </button>
            </div>

            {/* Broker List Table */}
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              <div
                className="row-between"
                style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)' }}
              >
                <strong>
                  {batchFilter === 'all'
                    ? `All Brokers (${filteredBatchRows.length})`
                    : batchFilter === 'completed'
                      ? `Completed Brokers (${filteredBatchRows.length})`
                      : batchFilter === 'manual'
                        ? `Needs Manual Review (${filteredBatchRows.length})`
                        : `Queued / Running (${filteredBatchRows.length})`}
                </strong>
                <input
                  type="text"
                  placeholder="Search broker name or domain..."
                  value={batchSearch}
                  onChange={(e) => setBatchSearch(e.target.value)}
                  style={{
                    width: 240,
                    padding: '5px 8px',
                    border: '1px solid var(--border-strong)',
                    borderRadius: 6,
                  }}
                />
              </div>

              {filteredBatchRows.length === 0 ? (
                <div style={{ padding: 16 }} className="subtle">
                  {batchRows.length === 0
                    ? 'No data brokers loaded yet. Go back to Step 1 to select California 2026 or upload a CSV.'
                    : 'No brokers match this filter.'}
                </div>
              ) : (
                <div className="table-wrap" style={{ maxHeight: 540, overflowY: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Data Broker</th>
                        <th>Website</th>
                        <th>Status</th>
                        <th>Proofs</th>
                        <th>Details</th>
                        <th style={{ width: 130 }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBatchRows.map((row) => (
                        <tr
                          key={row.key}
                          style={{ background: row.isRunning ? '#eff6ff' : undefined }}
                        >
                          <td>
                            <div style={{ fontWeight: 600 }}>{row.brokerName}</div>
                            <div className="row" style={{ gap: 4, marginTop: 2 }}>
                              {row.dba && <span className="subtle">DBA: {row.dba}</span>}
                              {row.collectsPreciseLocation && (
                                <span className="badge badge-info">Precise Location</span>
                              )}
                            </div>
                          </td>
                          <td className="mono muted" style={{ wordBreak: 'break-all' }}>
                            {row.entryUrl}
                          </td>
                          <td>
                            <AuditStatusBadge status={row.displayStatus} />
                          </td>
                          <td>
                            {row.audit ? (
                              <span className="subtle">
                                {row.audit.capturedPages.length} HTML
                                {(row.audit.capturedPdfs?.length ?? 0) > 0
                                  ? ` + ${row.audit.capturedPdfs!.length} PDF`
                                  : ''}
                              </span>
                            ) : (
                              <span className="subtle">—</span>
                            )}
                          </td>
                          <td className="subtle" style={{ maxWidth: 320 }}>
                            {row.reason ? <LinkedText text={row.reason} /> : '—'}
                          </td>
                          <td>
                            <div className="row" style={{ gap: 4 }}>
                              {row.category === 'completed' && row.audit && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => {
                                    setSelectedAuditId(row.audit!.id);
                                    setStep('analysis');
                                  }}
                                >
                                  Inspect
                                </button>
                              )}
                              {row.category === 'manual' && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setStep('manual')}
                                >
                                  Review →
                                </button>
                              )}
                              {row.category === 'remaining' &&
                                row.queueItem &&
                                !queueState.running && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => void handleRemoveQueueItem(row.queueItem!.id)}
                                  >
                                    Remove
                                  </button>
                                )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}

        {/* ==================== STEP 3: MANUAL REVIEW ==================== */}
        {step === 'manual' && (
          <>
            <div className="card">
              <div className="row-between">
                <div>
                  <h2 style={{ margin: '0 0 2px', fontSize: 17 }}>
                    Step 3: Manual Review &amp; Proof Capture ({manualReviewEntries.length}{' '}
                    remaining)
                  </h2>
                  <div className="subtle">
                    For each broker below, open the listed URL(s), pass any verification check, then
                    click <strong>Save Proof &amp; Re-Analyze</strong> in the Chrome Side Panel.
                  </div>
                </div>
                <div className="row">
                  {manualPendingGeminiIds.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={Boolean(busyMessage)}
                      onClick={() =>
                        void handleRunGeminiForIds(
                          manualPendingGeminiIds,
                          `Running Gemini on ${manualPendingGeminiIds.length} broker(s) with new proofs...`,
                        )
                      }
                    >
                      Run Gemini on Updated ({manualPendingGeminiIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn ${manualReviewEntries.length === 0 ? 'btn-primary' : ''}`}
                    onClick={() => setStep('analysis')}
                  >
                    {manualReviewEntries.length === 0
                      ? 'View Final Analysis →'
                      : 'Continue to Analysis →'}
                  </button>
                </div>
              </div>
            </div>

            {manualReviewEntries.length === 0 ? (
              <div className="card" style={{ alignItems: 'center', padding: 32, textAlign: 'center' }}>
                <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--success-text)' }}>
                  All brokers are resolved!
                </div>
                <div className="subtle">
                  Zero brokers require manual proof capture or pending Gemini analysis.
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ marginTop: 8 }}
                  onClick={() => setStep('analysis')}
                >
                  Proceed to Step 4: Final Analysis &amp; Export →
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {manualReviewEntries.map((entry) => (
                  <div key={entry.key} className="card">
                    <div className="row-between">
                      <div>
                        <div className="row">
                          <strong style={{ fontSize: 15 }}>{entry.brokerName}</strong>
                          <span className="mono muted">{entry.primaryDomain}</span>
                          {entry.geminiNeed.needed && (
                            <span className="badge badge-info">Needs Gemini Run</span>
                          )}
                          {entry.readableProofs === 0 ? (
                            <span className="badge badge-danger">0 Readable Proofs</span>
                          ) : (
                            <span className="badge badge-success">
                              {entry.readableProofs} Proof(s) Saved
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="row">
                        {entry.audit && entry.geminiNeed.needed && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={Boolean(busyMessage)}
                            onClick={() =>
                              void handleRunGeminiForIds(
                                [entry.audit!.id],
                                `Running Gemini for ${entry.brokerName}...`,
                              )
                            }
                          >
                            Run Gemini Now
                          </button>
                        )}
                        {entry.audit && entry.readableProofs === 0 && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={Boolean(busyMessage)}
                            title="Confirm this domain cannot be loaded manually and classify as N/A: Unreachable"
                            onClick={() => void handleResolveManual(entry.audit!.id, true)}
                          >
                            Mark Unreachable (N/A)
                          </button>
                        )}
                        {entry.audit && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={Boolean(busyMessage)}
                            title="Clear warnings and mark this broker as manually verified"
                            onClick={() => void handleResolveManual(entry.audit!.id, false)}
                          >
                            Mark Resolved ✓
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Why manual review is needed */}
                    {entry.audit && entry.audit.attentionReasons.length > 0 && (
                      <div className="alert alert-warn">
                        <strong>Why Manual Review is Needed:</strong>
                        <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                          {entry.audit.attentionReasons.map((reason, idx) => (
                            <li key={idx}>
                              <LinkedText text={reason} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {entry.geminiNeed.needed && entry.geminiNeed.reason && (
                      <div className="alert alert-info">
                        <strong>Pending AI Analysis:</strong> {entry.geminiNeed.reason}. Click{' '}
                        <strong>Run Gemini Now</strong> above to update results.
                      </div>
                    )}

                    {/* Exact URLs to visit manually */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div className="subtle" style={{ fontWeight: 600 }}>
                        URL(s) for Manual Proof Capture:
                      </div>
                      {entry.targetUrls.map((t) => (
                        <div key={t.url} className="manual-url-row">
                          <div style={{ flex: 1, minWidth: 240 }}>
                            <div className="row" style={{ gap: 6 }}>
                              <span className="badge badge-neutral">{t.label}</span>
                              <span className="mono" style={{ wordBreak: 'break-all' }}>
                                {t.url}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() =>
                              void sendBg({
                                type: 'BG_OPEN_URL_FOR_MANUAL_REVIEW',
                                url: t.url,
                              })
                            }
                          >
                            Open URL &amp; Side Panel ↗
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* ==================== STEP 4: ANALYSIS & EXPORT ==================== */}
        {step === 'analysis' && (
          <>
            <div className="card">
              <div className="row-between">
                <div>
                  <h2 style={{ margin: '0 0 2px', fontSize: 17 }}>
                    Step 4: AI DSAR Agent Feasibility Analysis ({scopedAudits.length} Brokers)
                  </h2>
                  <div className="subtle">
                    Authorized Agent Permitted: {analysisMetrics.authAgentYes}/
                    {analysisMetrics.analyzed} · GPC Recognized: {analysisMetrics.gpcYes}/
                    {analysisMetrics.analyzed} · Inline DSAR CAPTCHA: {analysisMetrics.captchaYes}/
                    {scopedAudits.length} · Offline Proofs: {analysisMetrics.totalHtml} HTML +{' '}
                    {analysisMetrics.totalPdf} PDF
                  </div>
                </div>
                <div className="row">
                  {queueItems.length > 0 && audits.length > scopedAudits.length && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setAnalysisScope((s) => (s === 'queue' ? 'all' : 'queue'))}
                    >
                      {analysisScope === 'queue'
                        ? `Showing Current List (${scopedAudits.length}) · Show All (${audits.length})`
                        : `Showing All (${audits.length}) · Show Current List`}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={scopedAudits.length === 0}
                    onClick={handleExportBrokerTiersMd}
                  >
                    Export .md
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={scopedAudits.length === 0}
                    onClick={handleExportBrokerTiersPdf}
                  >
                    Export .pdf
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={Boolean(busyMessage) || scopedAudits.length === 0}
                    onClick={() => void handleExportZip()}
                  >
                    Export Proofs (.zip)
                  </button>
                </div>
              </div>
            </div>

            {/* Clickable Tier KPI Cards */}
            <div className="stat-grid">
              <button
                type="button"
                className={`stat-card ${tierFilter === 'ALL' ? 'active' : ''}`}
                onClick={() => setTierFilter('ALL')}
              >
                <span className="stat-label">All Tiers</span>
                <span className="stat-value">{classifiedAudits.length}</span>
                <span className="stat-hint">Show all audited brokers</span>
              </button>
              {TIER_ORDER.map((code) => (
                <button
                  key={code}
                  type="button"
                  className={`stat-card ${tierFilter === code ? 'active' : ''}`}
                  onClick={() => setTierFilter(code)}
                >
                  <span className={`tier-pill tier-${code}`}>{TIER_SHORT_LABELS[code]}</span>
                  <span className="stat-value">{tierCounts[code]}</span>
                  <span className="stat-hint">
                    {classifiedAudits.length > 0
                      ? `${Math.round((tierCounts[code] / classifiedAudits.length) * 100)}% of total`
                      : '0%'}
                  </span>
                </button>
              ))}
            </div>

            {filteredClassified.length === 0 ? (
              <div className="card">
                <div className="subtle">
                  No broker audits match this tier filter yet. Run the batch workflow in Step 2 to
                  populate results.
                </div>
              </div>
            ) : (
              <div className="split-layout">
                {/* Left: Tiered Broker Table */}
                <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                  <div
                    className="row-between"
                    style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)' }}
                  >
                    <strong>
                      {tierFilter === 'ALL'
                        ? `All Brokers (${filteredClassified.length})`
                        : `${TIER_SHORT_LABELS[tierFilter]} (${filteredClassified.length})`}
                    </strong>
                    <input
                      type="text"
                      placeholder="Search broker, domain, or note..."
                      value={analysisSearch}
                      onChange={(e) => setAnalysisSearch(e.target.value)}
                      style={{
                        width: 230,
                        padding: '5px 8px',
                        border: '1px solid var(--border-strong)',
                        borderRadius: 6,
                      }}
                    />
                  </div>
                  <div className="table-wrap" style={{ maxHeight: 680, overflowY: 'auto' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Data Broker</th>
                          <th>Tier</th>
                          <th>Note</th>
                          <th>Proofs</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredClassified.map(({ audit, tier, readableProofs }) => {
                          const isSelected = selectedAnalysisItem?.audit.id === audit.id;
                          return (
                            <tr
                              key={audit.id}
                              onClick={() => setSelectedAuditId(audit.id)}
                              style={{
                                cursor: 'pointer',
                                background: isSelected ? '#eff6ff' : undefined,
                              }}
                            >
                              <td>
                                <div style={{ fontWeight: 600 }}>{audit.brokerName}</div>
                                <div className="mono muted">{audit.primaryDomain}</div>
                              </td>
                              <td>
                                <span className={`tier-pill tier-${tier.tierCode}`}>
                                  {TIER_SHORT_LABELS[tier.tierCode]}
                                </span>
                              </td>
                              <td className="subtle" style={{ maxWidth: 360 }}>
                                {tier.note}
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <span className="subtle">{readableProofs}</span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Right: Selected Broker Evidence Inspector */}
                {selectedAnalysisItem && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="card">
                      <div className="row-between">
                        <div>
                          <div className="row" style={{ gap: 8 }}>
                            <h3 style={{ margin: 0, fontSize: 16 }}>
                              {selectedAnalysisItem.audit.brokerName}
                            </h3>
                            <span className={`tier-pill tier-${selectedAnalysisItem.tier.tierCode}`}>
                              {TIER_SHORT_LABELS[selectedAnalysisItem.tier.tierCode]}
                            </span>
                          </div>
                          <div className="mono muted" style={{ marginTop: 2 }}>
                            {selectedAnalysisItem.audit.entryUrl}
                          </div>
                        </div>
                        <div className="row">
                          <a
                            className="btn btn-sm"
                            href={selectedAnalysisItem.audit.entryUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open Site ↗
                          </a>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={Boolean(busyMessage)}
                            onClick={() =>
                              void handleRunGeminiForIds(
                                [selectedAnalysisItem.audit.id],
                                `Re-running Gemini analysis for ${selectedAnalysisItem.audit.brokerName}...`,
                              )
                            }
                          >
                            Re-run Gemini
                          </button>
                        </div>
                      </div>
                      <div className="subtle">{selectedAnalysisItem.tier.note}</div>
                    </div>

                    <AnalysisView
                      audit={selectedAnalysisItem.audit}
                      onOpenProof={(pageId) =>
                        void sendBg({ type: 'BG_OPEN_FROZEN_PROOF', pageId })
                      }
                      onOpenPdf={(pdfId) => void sendBg({ type: 'BG_OPEN_FROZEN_PDF', pdfId })}
                      onSaveOverride={handleSaveOverride}
                    />

                    {/* Archived Proofs List */}
                    <details className="card">
                      <summary
                        className="card-title"
                        style={{ cursor: 'pointer', listStyle: 'revert' }}
                      >
                        <span>
                          Archived Offline Proofs (
                          {selectedAnalysisItem.audit.capturedPages.length} HTML,{' '}
                          {selectedAnalysisItem.audit.capturedPdfs?.length ?? 0} PDF)
                        </span>
                      </summary>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                        {selectedAnalysisItem.audit.capturedPages.map((p) => (
                          <div key={p.id} className="link-item" style={{ flexDirection: 'column' }}>
                            <div className="row-between" style={{ width: '100%' }}>
                              <div className="row" style={{ gap: 4 }}>
                                <span className="badge badge-info">{PAGE_ROLE_LABELS[p.role]}</span>
                                {p.depth && (
                                  <span className="badge badge-neutral">Depth {p.depth}</span>
                                )}
                              </div>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() =>
                                  void sendBg({ type: 'BG_OPEN_FROZEN_PROOF', pageId: p.id })
                                }
                              >
                                Open Offline HTML
                              </button>
                            </div>
                            <div className="mono muted" style={{ wordBreak: 'break-all' }}>
                              {p.finalUrl}
                            </div>
                          </div>
                        ))}
                        {(selectedAnalysisItem.audit.capturedPdfs ?? []).map((pdf) => (
                          <div key={pdf.id} className="link-item" style={{ flexDirection: 'column' }}>
                            <div className="row-between" style={{ width: '100%' }}>
                              <span className="badge badge-info">PDF Proof</span>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() =>
                                  void sendBg({ type: 'BG_OPEN_FROZEN_PDF', pdfId: pdf.id })
                                }
                              >
                                Open Archived PDF
                              </button>
                            </div>
                            <div className="mono muted" style={{ wordBreak: 'break-all' }}>
                              {pdf.url}
                            </div>
                          </div>
                        ))}
                      </div>
                    </details>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {/* Advanced Settings Modal */}
      {showAdvancedModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowAdvancedModal(false)}
        >
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="row-between">
              <h3 style={{ margin: 0, fontSize: 16 }}>Advanced Settings &amp; Guardrails</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowAdvancedModal(false)}
              >
                Close ✕
              </button>
            </div>
            <SettingsPanel
              onSaved={(next) => {
                setSettings(next);
                setApiKeyInput(next.geminiApiKey);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
