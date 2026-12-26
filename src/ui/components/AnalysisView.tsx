import { useEffect, useState } from 'react';
import { PAGE_ROLE_LABELS } from '../../shared/constants';
import type {
  AnalysisRun,
  BrokerAudit,
  EvidenceQuote,
  HumanOverride,
  PolicyStatus,
  ReviewStatus,
} from '../../shared/types';
import {
  PolicyStatusBadge,
  QuoteVerificationBadge,
  ReviewStatusBadge,
} from './StatusBadge';

interface AnalysisViewProps {
  audit: BrokerAudit;
  onHighlightQuote?: (quote: string) => void;
  onOpenProof?: (pageId: string) => void;
  onOpenPdf?: (pdfId: string) => void;
  onSaveOverride: (override: HumanOverride) => Promise<void>;
}

function buildTextFragmentUrl(sourceUrl: string, quote: string): string {
  const clean = quote.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) return sourceUrl;
  return `${sourceUrl.split('#')[0]}#:~:text=${encodeURIComponent(clean)}`;
}

function EvidenceList({
  quotes,
  audit,
  onHighlightQuote,
  onOpenProof,
  onOpenPdf,
}: {
  quotes: EvidenceQuote[];
  audit: BrokerAudit;
  onHighlightQuote?: (quote: string) => void;
  onOpenProof?: (pageId: string) => void;
  onOpenPdf?: (pdfId: string) => void;
}) {
  if (!quotes.length) {
    return <div className="subtle">No verbatim quotes extracted for this dimension.</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {quotes.map((q, idx) => {
        const matchedPdf =
          q.matchedPageRole === 'pdf_document'
            ? (audit.capturedPdfs ?? []).find(
                (pdf) => pdf.id === q.matchedPageId || pdf.url === (q.matchedUrl || q.sourceUrl),
              )
            : undefined;
        const matchedPage = !matchedPdf
          ? (q.matchedPageId
              ? audit.capturedPages.find((p) => p.id === q.matchedPageId)
              : undefined) ||
            audit.capturedPages.find(
              (p) =>
                p.finalUrl === (q.matchedUrl || q.sourceUrl) || p.requestedUrl === q.sourceUrl,
            )
          : undefined;
        const roleLabel =
          q.matchedPageRole === 'pdf_document'
            ? 'PDF Proof'
            : q.matchedPageRole === 'robots_txt'
              ? 'robots.txt'
              : q.matchedPageRole === 'llms_txt'
                ? 'llms.txt'
                : q.matchedPageRole
                  ? PAGE_ROLE_LABELS[q.matchedPageRole]
                  : matchedPage
                    ? PAGE_ROLE_LABELS[matchedPage.role]
                    : 'Source';
        const sectionDisplay = q.matchedHeading || q.section || 'Policy Excerpt';
        const shaDisplay = q.matchedHtmlSha256 || matchedPdf?.sha256 || matchedPage?.htmlSha256;
        return (
          <div key={`${q.sourceUrl}-${idx}`} className="quote-box">
            <div className="row-between">
              <span className="subtle">
                <strong>{sectionDisplay}</strong>
              </span>
              <QuoteVerificationBadge status={q.verificationStatus} />
            </div>
            <div className="row">
              <span className="badge badge-info">{roleLabel}</span>
              {shaDisplay && (
                <span className="mono muted">
                  SHA-256: {shaDisplay.slice(0, 12)}…
                </span>
              )}
            </div>
            <p className="quote-text">&ldquo;{q.verbatimQuote}&rdquo;</p>
            <div className="row">
              {onHighlightQuote && !matchedPdf && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onHighlightQuote(q.verbatimQuote)}
                >
                  Highlight in Active Tab
                </button>
              )}
              {matchedPdf && onOpenPdf && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenPdf(matchedPdf.id)}
                >
                  Open Archived PDF Proof
                </button>
              )}
              {matchedPage && onOpenProof && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenProof(matchedPage.id)}
                >
                  Open Frozen HTML Proof
                </button>
              )}
              <a
                className="btn btn-sm"
                href={
                  matchedPdf
                    ? matchedPdf.url
                    : buildTextFragmentUrl(q.matchedUrl || q.sourceUrl, q.verbatimQuote)
                }
                target="_blank"
                rel="noreferrer"
              >
                {matchedPdf ? 'Open Source PDF ↗' : 'Open Live Passage ↗'}
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AnalysisView({
  audit,
  onHighlightQuote,
  onOpenProof,
  onOpenPdf,
  onSaveOverride,
}: AnalysisViewProps) {
  const [selectedRunId, setSelectedRunId] = useState<string>(
    audit.latestAnalysisRunId || audit.analysisRuns[audit.analysisRuns.length - 1]?.id || '',
  );
  const [reviewStatus, setReviewStatus] = useState<ReviewStatus>(audit.humanOverride.reviewStatus);
  const [pageOverride, setPageOverride] = useState<PolicyStatus | ''>(
    audit.humanOverride.pageAccessStatusOverride || '',
  );
  const [dsarOverride, setDsarOverride] = useState<PolicyStatus | ''>(
    audit.humanOverride.dsarAssistanceStatusOverride || '',
  );
  const [notes, setNotes] = useState<string>(audit.humanOverride.notes || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSelectedRunId(
      audit.latestAnalysisRunId || audit.analysisRuns[audit.analysisRuns.length - 1]?.id || '',
    );
    setReviewStatus(audit.humanOverride.reviewStatus);
    setPageOverride(audit.humanOverride.pageAccessStatusOverride || '');
    setDsarOverride(audit.humanOverride.dsarAssistanceStatusOverride || '');
    setNotes(audit.humanOverride.notes || '');
  }, [audit]);

  const activeRun: AnalysisRun | undefined =
    audit.analysisRuns.find((r) => r.id === selectedRunId) ||
    audit.analysisRuns[audit.analysisRuns.length - 1];

  const handleSaveOverride = async () => {
    setSaving(true);
    try {
      await onSaveOverride({
        reviewStatus,
        pageAccessStatusOverride: pageOverride,
        dsarAssistanceStatusOverride: dsarOverride,
        notes,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Technical & Machine-Readable Signals */}
      <div className="card">
        <div className="card-title">
          <span>Technical &amp; Machine-Readable Signals</span>
          <ReviewStatusBadge status={audit.humanOverride.reviewStatus} />
        </div>
        <div className="row">
          <span className="badge badge-neutral">
            robots.txt: {audit.robotsTxt?.present ? 'Present' : 'Not Found'}
          </span>
          {audit.robotsTxt?.blocksAllBots && (
            <span className="badge badge-danger">robots.txt Blocks All (*)</span>
          )}
          {audit.robotsTxt && audit.robotsTxt.blockedAiBots.length > 0 && (
            <span className="badge badge-warn">
              Blocks AI Bots: {audit.robotsTxt.blockedAiBots.join(', ')}
            </span>
          )}
          {audit.robotsTxt && audit.robotsTxt.dsarPathsBlocked.length > 0 && (
            <span className="badge badge-danger">
              Blocks DSAR Paths: {audit.robotsTxt.dsarPathsBlocked.join(', ')}
            </span>
          )}
          <span className="badge badge-neutral">
            llms.txt: {audit.llmsTxt?.present ? 'Present' : 'Not Found'}
          </span>
          {audit.accessChallengeVendor !== 'none' && (
            <span className="badge badge-danger">
              Access Gate: {audit.accessChallengeVendor}
            </span>
          )}
          {audit.dsarFormCaptcha && (
            <span className="badge badge-warn">
              Form CAPTCHA: {audit.dsarFormCaptchaVendor}
            </span>
          )}
          {audit.dsarPortalVendor !== 'none' && (
            <span className="badge badge-info">DSAR Portal: {audit.dsarPortalVendor}</span>
          )}
        </div>
      </div>

      {/* Gemini Analysis Runs */}
      {!activeRun ? (
        <div className="alert alert-info">
          No Gemini analysis run recorded yet. Capture pages and click{' '}
          <strong>Analyze with Gemini</strong>.
        </div>
      ) : (
        <>
          {audit.analysisRuns.length > 1 && (
            <div className="row-between">
              <span className="subtle">Analysis Run History ({audit.analysisRuns.length}):</span>
              <select
                value={activeRun.id}
                onChange={(e) => setSelectedRunId(e.target.value)}
                style={{ maxWidth: 260 }}
              >
                {[...audit.analysisRuns].reverse().map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.model} ({r.promptVersion}) — {r.createdAtUtc.slice(0, 19)}Z
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid-2">
            {/* Dimension 1: Page Access */}
            <div className="card">
              <div className="card-title">
                <span>1. AI / Automated Page Access</span>
                <PolicyStatusBadge status={activeRun.pageAccess.status} />
              </div>
              <p style={{ margin: 0 }}>{activeRun.pageAccess.summary}</p>
              <div className="row">
                <span className="badge badge-neutral">
                  User-side assistant addressed:{' '}
                  {activeRun.pageAccess.userSideAssistantAddressed ? 'Yes' : 'No'}
                </span>
                {activeRun.pageAccess.appliesTo.map((tag) => (
                  <span key={tag} className="badge badge-info">
                    {tag}
                  </span>
                ))}
              </div>
              <EvidenceList
                quotes={activeRun.pageAccess.evidence}
                audit={audit}
                onHighlightQuote={onHighlightQuote}
                onOpenProof={onOpenProof}
                onOpenPdf={onOpenPdf}
              />
            </div>

            {/* Dimension 2: DSAR Filing Assistance */}
            <div className="card">
              <div className="card-title">
                <span>2. AI / Automated DSAR Assistance</span>
                <PolicyStatusBadge status={activeRun.dsarAssistance.status} />
              </div>
              <p style={{ margin: 0 }}>{activeRun.dsarAssistance.summary}</p>
              <div className="row">
                <span className="badge badge-neutral">
                  Authorized Agent: {activeRun.dsarAssistance.authorizedAgentAllowed}
                </span>
                <span className="badge badge-neutral">
                  Auto-DSAR Prohibited: {activeRun.dsarAssistance.automatedDsarSubmissionProhibited}
                </span>
                <span className="badge badge-neutral">
                  GPC Recognized: {activeRun.dsarAssistance.gpcRecognized}
                </span>
                <span className="badge badge-neutral">
                  AI Assistant Mentioned:{' '}
                  {activeRun.dsarAssistance.userAssistedAiMentioned ? 'Yes' : 'No'}
                </span>
              </div>
              {activeRun.dsarAssistance.authorizedAgentRequirements.length > 0 && (
                <div className="row">
                  <span className="subtle">Agent Requirements:</span>
                  {activeRun.dsarAssistance.authorizedAgentRequirements.map((req) => (
                    <span key={req} className="badge badge-warn">
                      {req}
                    </span>
                  ))}
                </div>
              )}
              <EvidenceList
                quotes={activeRun.dsarAssistance.evidence}
                audit={audit}
                onHighlightQuote={onHighlightQuote}
                onOpenProof={onOpenProof}
                onOpenPdf={onOpenPdf}
              />
            </div>
          </div>

          {/* Metadata & Gaps */}
          <div className="card">
            <div className="row-between">
              <span className="subtle">
                Model: <strong>{activeRun.model}</strong> · Prompt:{' '}
                <strong>{activeRun.promptVersion}</strong> · Temp:{' '}
                <strong>{activeRun.temperature ?? 'default'}</strong>{' '}
                · Confidence: <strong>{activeRun.confidence}</strong>
              </span>
              <span className="mono muted">{activeRun.createdAtUtc}</span>
            </div>
            {activeRun.gapsOrWarnings.length > 0 && (
              <div className="alert alert-warn">
                <strong>Gaps / Warnings:</strong>
                <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                  {activeRun.gapsOrWarnings.map((g, i) => (
                    <li key={i}>{g}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </>
      )}

      {/* Human Verification & Override (Collapsible to keep Side Panel clean) */}
      <details className="card">
        <summary className="card-title" style={{ cursor: 'pointer', listStyle: 'revert' }}>
          <span>Researcher Verification &amp; Override</span>
          <ReviewStatusBadge status={audit.humanOverride.reviewStatus} />
        </summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
          <div className="subtle">Original Gemini output is always preserved alongside overrides.</div>
          <div className="grid-2">
            <div className="field">
              <label>Review Status</label>
              <select
                value={reviewStatus}
                onChange={(e) => setReviewStatus(e.target.value as ReviewStatus)}
              >
                <option value="unreviewed">Unreviewed</option>
                <option value="verified">Human Verified</option>
                <option value="flagged">Flagged for Follow-up</option>
              </select>
            </div>
            <div className="field">
              <label>Page Access Override (Optional)</label>
              <select
                value={pageOverride}
                onChange={(e) => setPageOverride(e.target.value as PolicyStatus | '')}
              >
                <option value="">Keep LLM Judgment</option>
                <option value="explicitly_allowed">Explicitly Allowed</option>
                <option value="allowed_with_conditions">Allowed with Conditions</option>
                <option value="explicitly_prohibited">Explicitly Prohibited</option>
                <option value="silent_or_ambiguous">Silent / Ambiguous</option>
              </select>
            </div>
            <div className="field">
              <label>DSAR Assistance Override (Optional)</label>
              <select
                value={dsarOverride}
                onChange={(e) => setDsarOverride(e.target.value as PolicyStatus | '')}
              >
                <option value="">Keep LLM Judgment</option>
                <option value="explicitly_allowed">Explicitly Allowed</option>
                <option value="allowed_with_conditions">Allowed with Conditions</option>
                <option value="explicitly_prohibited">Explicitly Prohibited</option>
                <option value="silent_or_ambiguous">Silent / Ambiguous</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label>Researcher Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Document edge cases, verification hurdles, or legal nuances..."
            />
          </div>
          <div className="row">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={handleSaveOverride}
            >
              {saving ? 'Saving...' : 'Save Verification'}
            </button>
            {audit.humanOverride.updatedAtUtc && (
              <span className="subtle">Last updated: {audit.humanOverride.updatedAtUtc}</span>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
