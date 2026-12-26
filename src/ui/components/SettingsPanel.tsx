import React, { useEffect, useState } from 'react';
import { GEMINI_MODEL_OPTIONS } from '../../shared/constants';
import type { LocalServerHealth } from '../../shared/localSync';
import type {
  AuditMode,
  ChallengeHandlingMode,
  ExtensionSettings,
} from '../../shared/types';
import { sendBg } from '../rpc';

interface SettingsPanelProps {
  onSaved?: (settings: ExtensionSettings) => void;
}

export function SettingsPanel({ onSaved }: SettingsPanelProps) {
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [liveModels, setLiveModels] = useState<Array<{ id: string; displayName: string }>>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState('');
  const [serverHealth, setServerHealth] = useState<LocalServerHealth | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');

  useEffect(() => {
    sendBg<ExtensionSettings>({ type: 'BG_GET_SETTINGS' })
      .then(setSettings)
      .catch(() => {});
    sendBg<LocalServerHealth>({ type: 'BG_CHECK_LOCAL_SERVER' })
      .then(setServerHealth)
      .catch(() => {});
  }, []);

  if (!settings) {
    return <div className="subtle">Loading settings...</div>;
  }

  const update = <K extends keyof ExtensionSettings>(key: K, value: ExtensionSettings[K]) => {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
    setSavedNotice('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice('');
    try {
      const updated = await sendBg<ExtensionSettings>({
        type: 'BG_SAVE_SETTINGS',
        settings,
      });
      setSettings(updated);
      setSavedNotice('Settings saved locally.');
      onSaved?.(updated);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card">
        <div className="card-title">Google Gemini Configuration</div>
        <div className="field">
          <label>Google Gemini API Key (stored locally in Chrome storage)</label>
          <input
            type="password"
            value={settings.geminiApiKey}
            onChange={(e) => update('geminiApiKey', e.target.value)}
            placeholder="AIza..."
          />
        </div>
        <div className="field">
          <div className="row-between">
            <label>Gemini Model</label>
            <button
              type="button"
              className="btn btn-sm"
              disabled={loadingModels || !settings.geminiApiKey.trim()}
              onClick={async () => {
                setLoadingModels(true);
                setModelsError('');
                try {
                  const list = await sendBg<Array<{ id: string; displayName: string }>>({
                    type: 'BG_LIST_GEMINI_MODELS',
                    apiKey: settings.geminiApiKey,
                  });
                  setLiveModels(list);
                } catch (err) {
                  setModelsError(err instanceof Error ? err.message : String(err));
                } finally {
                  setLoadingModels(false);
                }
              }}
            >
              {loadingModels ? 'Loading...' : 'Load Available Models'}
            </button>
          </div>
          <select
            value={
              (liveModels.length > 0
                ? liveModels.some((m) => m.id === settings.geminiModel)
                : GEMINI_MODEL_OPTIONS.some((m) => m.id === settings.geminiModel))
                ? settings.geminiModel
                : '__custom__'
            }
            onChange={(e) => {
              if (e.target.value !== '__custom__') {
                update('geminiModel', e.target.value);
              }
            }}
          >
            {liveModels.length > 0
              ? liveModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))
              : GEMINI_MODEL_OPTIONS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
            <option value="__custom__">Custom Model ID (enter below)</option>
          </select>
          {modelsError && <div className="alert alert-danger">{modelsError}</div>}
        </div>
        <div className="field">
          <label>Exact Model ID</label>
          <input
            type="text"
            value={settings.geminiModel}
            onChange={(e) => update('geminiModel', e.target.value)}
            placeholder="gemini-3.5-flash-lite"
          />
        </div>
        <div className="field">
          <label>Optional Researcher Prompt Addendum</label>
          <textarea
            rows={2}
            value={settings.customPromptNotes}
            onChange={(e) => update('customPromptNotes', e.target.value)}
            placeholder="Optional extra instructions appended to every Gemini analysis prompt..."
          />
        </div>
      </div>

      <div className="card">
        <div className="card-title">Research Ethics &amp; Capture Guardrails</div>

        <div className="field">
          <label>Queue Execution Mode</label>
          <select
            value={settings.auditMode}
            onChange={(e) => update('auditMode', e.target.value as AuditMode)}
          >
            <option value="manual_assisted">
              Manual-Assisted Checklist Mode (Zero automated crawling — researcher opens each URL)
            </option>
            <option value="polite_batch">
              Polite Batch Mode (Single-concurrency background tab capture with throttling)
            </option>
          </select>
        </div>

        <div className="field">
          <label>When Full-Page Bot Challenge (e.g., Cloudflare) is Detected</label>
          <select
            value={settings.challengeHandlingMode}
            onChange={(e) =>
              update('challengeHandlingMode', e.target.value as ChallengeHandlingMode)
            }
          >
            <option value="skip_and_queue">
              Skip &amp; Flag as Needs Attention (Best for unattended CSV runs)
            </option>
            <option value="pause_for_user">
              Pause Queue &amp; Bring Tab to Front for Manual Verification
            </option>
          </select>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.respectRobotsTxt}
            onChange={(e) => update('respectRobotsTxt', e.target.checked)}
          />
          <span>
            <strong>Respect robots.txt in automated mode</strong> — skip auto-opening paths
            disallowed for <code>User-agent: *</code> and flag them for optional manual review.
          </span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.stripFormValuesOnFreeze}
            onChange={(e) => update('stripFormValuesOnFreeze', e.target.checked)}
          />
          <span>
            <strong>Strip form input values when freezing HTML (No-PII safeguard)</strong> —
            prevents accidentally saving personal information typed into DSAR forms.
          </span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.autoDownloadHtml}
            onChange={(e) => update('autoDownloadHtml', e.target.checked)}
          />
          <span>
            <strong>Auto-download frozen single-file .html proofs</strong> to{' '}
            <code>Downloads/dsar-proofs/&lt;domain&gt;/</code> on every capture.
          </span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.includeLandingPageProof}
            onChange={(e) => update('includeLandingPageProof', e.target.checked)}
          />
          <span>
            <strong>Also save landing page HTML proof</strong> during batch runs (in addition to
            Privacy Policy, ToS, and DSAR pages).
          </span>
        </label>

        <div className="grid-2">
          <div className="field">
            <label>Max Relevant Subpages per Broker (Depth 1 + Depth 2)</label>
            <input
              type="number"
              min={1}
              max={20}
              value={settings.maxPagesPerBroker}
              onChange={(e) =>
                update('maxPagesPerBroker', Math.max(1, Math.min(20, Number(e.target.value) || 12)))
              }
            />
          </div>
          <div className="field">
            <label>Polite Delay Between Pages (ms)</label>
            <input
              type="number"
              min={500}
              max={30000}
              step={500}
              value={settings.politeDelayMs}
              onChange={(e) => update('politeDelayMs', Math.max(500, Number(e.target.value) || 3000))}
            />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>Local Disk &amp; SQLite Storage Sync</span>
          {serverHealth?.reachable ? (
            <span className="badge badge-success">Connected</span>
          ) : (
            <span className="badge badge-neutral">Offline</span>
          )}
        </div>
        <div className="subtle">
          Mirrors every captured HTML/PDF proof, SQLite database (<code>local_data/audits.db</code>),
          and live <code>summary.csv</code> directly to your repository folder. Start locally with{' '}
          <code>npm run server</code>.
        </div>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={settings.enableLocalServerSync}
            onChange={(e) => update('enableLocalServerSync', e.target.checked)}
          />
          <span>
            <strong>Auto-sync captures and analyses to local disk server</strong> (IndexedDB remains
            active as fallback if server is offline).
          </span>
        </label>
        <div className="field">
          <label>Local Storage Server URL</label>
          <div className="row">
            <input
              type="url"
              style={{ flex: 1 }}
              value={settings.localServerUrl}
              onChange={(e) => update('localServerUrl', e.target.value)}
              placeholder="http://127.0.0.1:8787"
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                const health = await sendBg<LocalServerHealth>({ type: 'BG_CHECK_LOCAL_SERVER' });
                setServerHealth(health);
              }}
            >
              Test Connection
            </button>
          </div>
        </div>
        {serverHealth?.reachable && (
          <div className="subtle mono">
            Dir: {serverHealth.dataDir} ({serverHealth.auditCount} audits, {serverHealth.pageCount}{' '}
            HTMLs, {serverHealth.pdfCount} PDFs)
          </div>
        )}
      </div>

      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
        {savedNotice && <span className="badge badge-success">{savedNotice}</span>}
      </div>
    </form>
  );
}
