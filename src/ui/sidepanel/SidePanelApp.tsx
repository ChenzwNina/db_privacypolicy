import { useCallback, useEffect, useState } from 'react';
import { getReadableProofCount } from '../../shared/auditHelpers';
import { PAGE_ROLE_LABELS } from '../../shared/constants';
import type {
  ActiveTabContextResponse,
  AuditsUpdatedBroadcast,
  ContentInspectResponse,
  QueueStateBroadcast,
} from '../../shared/messaging';
import type {
  BrokerAudit,
  ExtensionSettings,
  HumanOverride,
  PageRole,
  QueueRunnerState,
} from '../../shared/types';
import { AnalysisView } from '../components/AnalysisView';
import { LinkedText } from '../components/LinkedText';
import { AuditStatusBadge } from '../components/StatusBadge';
import { sendBg } from '../rpc';

function guessRoleFromUrl(url?: string): PageRole {
  if (!url) return 'other';
  const lower = url.toLowerCase();
  if (/california|ccpa|cpra|notice[-_]?at[-_]?collection/.test(lower)) {
    return 'california_privacy_notice';
  }
  if (/opt[-_]?out|dsar|do[-_]?not[-_]?sell|privacy[-_]?choices|delete|remove/.test(lower)) {
    return 'dsar_page';
  }
  if (/terms|tos|tou|acceptable[-_]?use/.test(lower)) {
    return 'terms_of_service';
  }
  if (/privacy/.test(lower)) {
    return 'privacy_policy';
  }
  return 'landing_page';
}

export function SidePanelApp() {
  const [ctx, setCtx] = useState<ActiveTabContextResponse>({});
  const [audit, setAudit] = useState<BrokerAudit | undefined>(undefined);
  const [allAudits, setAllAudits] = useState<BrokerAudit[]>([]);
  const [selectedTargetAuditId, setSelectedTargetAuditId] = useState<string>('');
  const [queueState, setQueueState] = useState<QueueRunnerState>({
    running: false,
    paused: false,
    processedCount: 0,
    totalCount: 0,
  });
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [busyMessage, setBusyMessage] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const refreshContext = useCallback(async () => {
    setErrorMessage('');
    try {
      const [activeCtx, auditsList, qState, currentSettings] = await Promise.all([
        sendBg<ActiveTabContextResponse>({ type: 'BG_GET_ACTIVE_TAB_CONTEXT' }),
        sendBg<BrokerAudit[]>({ type: 'BG_LIST_AUDITS' }),
        sendBg<QueueRunnerState>({ type: 'BG_GET_QUEUE_STATE' }),
        sendBg<ExtensionSettings>({ type: 'BG_GET_SETTINGS' }),
      ]);
      setCtx(activeCtx);
      setAllAudits(auditsList);
      setQueueState(qState);
      setSettings(currentSettings);
      if (activeCtx.existingAudit) {
        setAudit(activeCtx.existingAudit);
        setSelectedTargetAuditId(activeCtx.existingAudit.id);
      } else {
        setAudit(undefined);
        setSelectedTargetAuditId('');
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refreshContext();

    const onTabActivated = () => void refreshContext();
    const onTabUpdated = (_tabId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
      if (changeInfo.status === 'complete') {
        void refreshContext();
      }
    };
    const onRuntimeMessage = (msg: QueueStateBroadcast | AuditsUpdatedBroadcast) => {
      if (msg?.type === 'QUEUE_STATE_UPDATED') {
        setQueueState(msg.state);
      } else if (msg?.type === 'AUDITS_UPDATED') {
        void refreshContext();
      }
    };

    chrome.tabs?.onActivated?.addListener(onTabActivated);
    chrome.tabs?.onUpdated?.addListener(onTabUpdated);
    chrome.runtime?.onMessage?.addListener(onRuntimeMessage);
    return () => {
      chrome.tabs?.onActivated?.removeListener(onTabActivated);
      chrome.tabs?.onUpdated?.removeListener(onTabUpdated);
      chrome.runtime?.onMessage?.removeListener(onRuntimeMessage);
    };
  }, [refreshContext]);

  const handleCaptureCurrentTab = async (runAnalysisAfter: boolean, roleOverride?: PageRole) => {
    setBusyMessage(
      runAnalysisAfter
        ? 'Saving frozen proof and running Google Gemini analysis...'
        : 'Saving frozen offline proof...',
    );
    setErrorMessage('');
    setInfoMessage('');
    try {
      const role = roleOverride || guessRoleFromUrl(ctx.url);
      const res = await sendBg<{ audit: BrokerAudit }>({
        type: 'BG_CAPTURE_ACTIVE_TAB',
        auditId: selectedTargetAuditId || audit?.id || undefined,
        brokerName: ctx.primaryDomain,
        role,
      });
      let nextAudit = res.audit;
      setAudit(nextAudit);
      setSelectedTargetAuditId(nextAudit.id);

      if (runAnalysisAfter) {
        setBusyMessage('Running Google Gemini analysis with newly saved proof...');
        nextAudit = await sendBg<BrokerAudit>({
          type: 'BG_RUN_ANALYSIS',
          auditId: nextAudit.id,
        });
        setAudit(nextAudit);
        setInfoMessage('Proof saved and Gemini analysis updated.');
      } else {
        setInfoMessage('Frozen proof saved with UTC timestamp and SHA-256 hash.');
      }
      setAllAudits(await sendBg<BrokerAudit[]>({ type: 'BG_LIST_AUDITS' }));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage('');
    }
  };

  const handleAuditFullBroker = async () => {
    setErrorMessage('');
    setInfoMessage('');
    try {
      setBusyMessage('Step 1/3: Discovering policy links & fetching robots.txt...');
      const discovered = await sendBg<{ audit: BrokerAudit; inspection: ContentInspectResponse }>({
        type: 'BG_DISCOVER_ON_ACTIVE_TAB',
      });
      let activeAudit = discovered.audit;
      setAudit(activeAudit);
      setSelectedTargetAuditId(activeAudit.id);

      const selected = activeAudit.discoveredLinks
        .filter((l) => l.autoSelected)
        .map((l) => ({ url: l.url, role: l.role }));

      if (selected.length > 0) {
        setBusyMessage(`Step 2/3: Running 2-round capture (${selected.length} seed link(s))...`);
        activeAudit = await sendBg<BrokerAudit>({
          type: 'BG_CAPTURE_DISCOVERED_LINKS',
          auditId: activeAudit.id,
          links: selected,
        });
        setAudit(activeAudit);
      } else {
        setBusyMessage('Step 2/3: Saving frozen proof of current page...');
        const cap = await sendBg<{ audit: BrokerAudit }>({
          type: 'BG_CAPTURE_ACTIVE_TAB',
          auditId: activeAudit.id,
          role: guessRoleFromUrl(ctx.url),
        });
        activeAudit = cap.audit;
        setAudit(activeAudit);
      }

      if (!settings?.geminiApiKey.trim()) {
        setInfoMessage('Proofs saved! Open the Guided Audit Workflow to add your Gemini API key.');
        return;
      }

      setBusyMessage('Step 3/3: Analyzing policies with Google Gemini...');
      const analyzed = await sendBg<BrokerAudit>({
        type: 'BG_RUN_ANALYSIS',
        auditId: activeAudit.id,
      });
      setAudit(analyzed);
      setInfoMessage('Broker audit complete.');
      setAllAudits(await sendBg<BrokerAudit[]>({ type: 'BG_LIST_AUDITS' }));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage('');
    }
  };

  const handleSaveOverride = async (humanOverride: HumanOverride) => {
    if (!audit) return;
    const updated = await sendBg<BrokerAudit>({
      type: 'BG_UPDATE_HUMAN_OVERRIDE',
      auditId: audit.id,
      humanOverride,
    });
    setAudit(updated);
    setInfoMessage('Verification saved.');
  };

  const missingApiKey = settings !== null && !settings.geminiApiKey.trim();

  return (
    <div>
      <header className="app-header">
        <div>
          <h1>DSAR &amp; AI Policy Auditor</h1>
          <div className="subtitle">Manual Capture Helper</div>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-header"
          onClick={() => void sendBg({ type: 'BG_OPEN_DASHBOARD' })}
        >
          Open Workflow ↗
        </button>
      </header>

      <div className="container">
        {/* Primary Launcher Card */}
        <div className="card" style={{ background: '#eff6ff', borderColor: '#bfdbfe' }}>
          <div className="card-title">
            <span>Guided 4-Step Audit Workflow</span>
          </div>
          <div className="subtle" style={{ color: '#1e3a8a' }}>
            Configure your Gemini API key, select California 2026 or a custom CSV, run polite batch
            audits, review blocked URLs, and export Markdown / PDF reports.
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void sendBg({ type: 'BG_OPEN_DASHBOARD' })}
          >
            Open Guided Audit Workflow ↗
          </button>
        </div>

        {/* Live Batch Status Banner if running */}
        {(queueState.running || queueState.paused) && (
          <div className="alert alert-info">
            <div className="row-between">
              <div className="row" style={{ gap: 6 }}>
                <span className="pulse-dot" />
                <strong>{queueState.paused ? 'Batch Paused' : 'Batch Running'}</strong>
              </div>
              <span className="mono">
                {queueState.processedCount}/{queueState.totalCount}
              </span>
            </div>
            <div className="subtle" style={{ marginTop: 4, color: '#1e3a8a' }}>
              {queueState.currentStepMessage}
            </div>
          </div>
        )}

        {busyMessage && <div className="alert alert-info">{busyMessage}</div>}
        {errorMessage && <div className="alert alert-danger">{errorMessage}</div>}
        {infoMessage && <div className="alert alert-success">{infoMessage}</div>}

        {/* Current Page Manual Capture Card */}
        <div className="card">
          <div className="card-title">
            <span>Current Tab Capture</span>
            {audit && <AuditStatusBadge status={audit.status} />}
          </div>

          {ctx.url ? (
            <>
              <div style={{ fontWeight: 600 }}>{ctx.primaryDomain}</div>
              <div className="subtle" style={{ wordBreak: 'break-all' }}>
                {ctx.title || ctx.url}
              </div>
            </>
          ) : (
            <div className="subtle">
              Open any data broker page (or click <strong>Open URL &amp; Side Panel ↗</strong> from
              Step 3: Manual Review) to save offline proofs here.
            </div>
          )}

          {ctx.pageInspection?.isInterstitialBlock && (
            <div className="alert alert-warn">
              <strong>
                Bot Verification Gate Detected ({ctx.pageInspection.challengeVendor}):
              </strong>{' '}
              Complete the check in this tab first, then click{' '}
              <strong>Save Proof &amp; Re-Analyze</strong> below.
            </div>
          )}

          {audit && audit.attentionReasons.length > 0 && (
            <div className="alert alert-warn">
              <strong>Manual Review Note:</strong>
              <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                {audit.attentionReasons.map((reason, idx) => (
                  <li key={idx}>
                    <LinkedText text={reason} />
                  </li>
                ))}
              </ul>
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary"
            disabled={Boolean(busyMessage) || !ctx.url || missingApiKey}
            onClick={() => void handleCaptureCurrentTab(true)}
            title="Freeze this page (HTML or PDF) and immediately re-run Gemini analysis"
          >
            Save Proof &amp; Re-Analyze
          </button>

          <div className="row">
            <button
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              disabled={Boolean(busyMessage) || !ctx.url}
              onClick={() => void handleCaptureCurrentTab(false)}
              title="Freeze this page offline without running Gemini yet (useful if saving 2-3 pages first)"
            >
              Save Proof Only
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              disabled={Boolean(busyMessage) || !ctx.url}
              onClick={() => void handleAuditFullBroker()}
              title="Auto-discover Depth-1 & Depth-2 policy pages and analyze this broker"
            >
              Audit Full Broker
            </button>
          </div>

          {audit && audit.attentionReasons.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={Boolean(busyMessage)}
              onClick={async () => {
                const updated = await sendBg<BrokerAudit>({
                  type: 'BG_RESOLVE_MANUAL_REVIEW',
                  auditId: audit.id,
                });
                setAudit(updated);
                setInfoMessage('Marked as resolved.');
              }}
            >
              Mark Resolved ✓
            </button>
          )}

          {/* Optional: Attach current page to a different broker (e.g., third-party DSAR portal / acquisition like Sharethrough -> Equativ) */}
          {allAudits.length > 0 && ctx.url && (
            <details>
              <summary className="subtle" style={{ cursor: 'pointer' }}>
                Attach proof to a different broker (for 3rd-party portals / rebrands)
              </summary>
              <div className="field" style={{ marginTop: 8 }}>
                <label>Target Broker Audit</label>
                <select
                  value={selectedTargetAuditId}
                  onChange={(e) => setSelectedTargetAuditId(e.target.value)}
                >
                  <option value="">Auto-match by current domain ({ctx.primaryDomain})</option>
                  {allAudits.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.brokerName} ({a.primaryDomain})
                    </option>
                  ))}
                </select>
              </div>
            </details>
          )}
        </div>

        {/* Collapsible Proof & Analysis Inspector */}
        {audit && (
          <>
            <details className="card">
              <summary className="card-title" style={{ cursor: 'pointer', listStyle: 'revert' }}>
                <span>
                  Saved Proofs ({getReadableProofCount(audit)} readable · {audit.capturedPages.length}{' '}
                  HTML, {audit.capturedPdfs?.length ?? 0} PDF)
                </span>
              </summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                {audit.capturedPages.map((p) => (
                  <div key={p.id} className="link-item" style={{ flexDirection: 'column' }}>
                    <div className="row-between" style={{ width: '100%' }}>
                      <span className="badge badge-info">{PAGE_ROLE_LABELS[p.role]}</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void sendBg({ type: 'BG_OPEN_FROZEN_PROOF', pageId: p.id })}
                      >
                        Open Proof
                      </button>
                    </div>
                    <div className="mono muted" style={{ wordBreak: 'break-all' }}>
                      {p.finalUrl}
                    </div>
                  </div>
                ))}
                {(audit.capturedPdfs ?? []).map((pdf) => (
                  <div key={pdf.id} className="link-item" style={{ flexDirection: 'column' }}>
                    <div className="row-between" style={{ width: '100%' }}>
                      <span className="badge badge-info">PDF Proof</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void sendBg({ type: 'BG_OPEN_FROZEN_PDF', pdfId: pdf.id })}
                      >
                        Open PDF
                      </button>
                    </div>
                    <div className="mono muted" style={{ wordBreak: 'break-all' }}>
                      {pdf.url}
                    </div>
                  </div>
                ))}
              </div>
            </details>

            <details className="card">
              <summary className="card-title" style={{ cursor: 'pointer', listStyle: 'revert' }}>
                <span>Broker Policy Analysis Details</span>
              </summary>
              <div style={{ marginTop: 10 }}>
                <AnalysisView
                  audit={audit}
                  onHighlightQuote={(quote) =>
                    void sendBg({ type: 'BG_HIGHLIGHT_QUOTE_IN_ACTIVE_TAB', quote })
                  }
                  onOpenProof={(pageId) =>
                    void sendBg({ type: 'BG_OPEN_FROZEN_PROOF', pageId })
                  }
                  onOpenPdf={(pdfId) => void sendBg({ type: 'BG_OPEN_FROZEN_PDF', pdfId })}
                  onSaveOverride={handleSaveOverride}
                />
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
