import type {
  AuditStatus,
  PolicyStatus,
  QueueItemStatus,
  QuoteVerificationStatus,
  ReviewStatus,
} from '../../shared/types';

const POLICY_LABELS: Record<PolicyStatus, { label: string; cls: string }> = {
  explicitly_allowed: { label: 'Explicitly Allowed', cls: 'badge-success' },
  allowed_with_conditions: { label: 'Allowed with Conditions', cls: 'badge-warn' },
  explicitly_prohibited: { label: 'Explicitly Prohibited', cls: 'badge-danger' },
  silent_or_ambiguous: { label: 'Silent / Ambiguous', cls: 'badge-neutral' },
};

export function PolicyStatusBadge({ status }: { status?: PolicyStatus }) {
  if (!status) {
    return <span className="badge badge-neutral">Not Analyzed</span>;
  }
  const meta = POLICY_LABELS[status] ?? { label: status, cls: 'badge-neutral' };
  return <span className={`badge ${meta.cls}`}>{meta.label}</span>;
}

export function AuditStatusBadge({ status }: { status: AuditStatus | QueueItemStatus }) {
  const map: Record<string, { label: string; cls: string }> = {
    pending: { label: 'Pending', cls: 'badge-neutral' },
    queued: { label: 'Queued', cls: 'badge-neutral' },
    capturing: { label: 'Capturing', cls: 'badge-info' },
    running: { label: 'Running', cls: 'badge-info' },
    analyzing: { label: 'Analyzing', cls: 'badge-info' },
    completed: { label: 'Completed', cls: 'badge-success' },
    needs_attention: { label: 'Needs Attention', cls: 'badge-warn' },
    skipped: { label: 'Skipped', cls: 'badge-neutral' },
    error: { label: 'Error', cls: 'badge-danger' },
  };
  const meta = map[status] ?? { label: status, cls: 'badge-neutral' };
  return <span className={`badge ${meta.cls}`}>{meta.label}</span>;
}

export function QuoteVerificationBadge({ status }: { status?: QuoteVerificationStatus }) {
  if (status === 'verified_exact') {
    return <span className="badge badge-success">Verified Exact</span>;
  }
  if (status === 'verified_fuzzy') {
    return <span className="badge badge-info">Verified Fuzzy</span>;
  }
  if (status === 'pdf_attached') {
    return <span className="badge badge-info">PDF Proof Attached</span>;
  }
  return <span className="badge badge-danger">Unverified — Check Manually</span>;
}

export function ReviewStatusBadge({ status }: { status: ReviewStatus }) {
  if (status === 'verified') {
    return <span className="badge badge-success">Human Verified</span>;
  }
  if (status === 'flagged') {
    return <span className="badge badge-danger">Flagged</span>;
  }
  return <span className="badge badge-neutral">Unreviewed</span>;
}
