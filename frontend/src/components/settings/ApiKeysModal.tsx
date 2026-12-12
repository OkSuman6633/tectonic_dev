import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  BookText,
  Building2,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { getUser } from '../../services/auth';
import { useIsLightTheme } from '../../hooks/useIsLightTheme';
import type { ApiKeyRecord, ApiUsageSummary } from '../../types/agent';
import { SdkDocsSection } from './SdkDocsSection';

type Tab = 'keys' | 'enterprise' | 'sdk' | 'docs' | 'usage';
type SnippetLang = 'tectonic_sdk' | 'openai_py' | 'curl' | 'python' | 'node' | 'headers';

function fmtTime(epoch: number | null | undefined): string {
  if (!epoch) return 'Never';
  return new Date(epoch * 1000).toLocaleString();
}

function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const ApiKeysModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const isLight = useIsLightTheme();
  const signedIn = getUser();

  const [tab, setTab] = useState<Tab>('keys');
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [enterpriseKeys, setEnterpriseKeys] = useState<ApiKeyRecord[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [rbacRole, setRbacRole] = useState<'super_admin' | 'org_admin' | 'employee'>('employee');
  const [usageScope, setUsageScope] = useState<'personal' | 'enterprise'>('personal');
  const [usage, setUsage] = useState<ApiUsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Instant 1-step key generation state (session-authenticated, no password/scopes/expiry forms)
  const [showCreate, setShowCreate] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Enterprise table search & status filter
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'revoked'>('all');

  // Revealed newly created/rotated plaintext key + live verification
  const [revealedKey, setRevealedKey] = useState<{ secret: string; record: ApiKeyRecord } | null>(null);
  const [verifyState, setVerifyState] = useState<{ status: 'idle' | 'checking' | 'ok' | 'err'; message?: string }>({
    status: 'idle',
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [snippetLang, setSnippetLang] = useState<SnippetLang>('tectonic_sdk');

  // Rename / Rotate / Revoke confirmation state
  const [renameTarget, setRenameTarget] = useState<ApiKeyRecord | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [rotateTarget, setRotateTarget] = useState<ApiKeyRecord | null>(null);
  const [rotateGrace, setRotateGrace] = useState('0');
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const rawOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://your-tectonic-host';
  // Vite dev server (:5173) only hosts the frontend UI; external SDKs and scripts must target the backend (:8000).
  const origin =
    typeof window !== 'undefined' && window.location.port === '5173'
      ? `${window.location.protocol}//${window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.hostname}:8000`
      : rawOrigin;

  const loadAll = useCallback(async (overrideUsageScope?: 'personal' | 'enterprise') => {
    setLoading(true);
    setError(null);
    try {
      const targetScope = overrideUsageScope ?? usageScope;
      const [keyRes, usageRes] = await Promise.all([
        api.listApiKeys(),
        api.getApiUsage(undefined, 50, targetScope),
      ]);
      setKeys(keyRes.keys || []);
      setEnterpriseKeys(keyRes.enterprise_keys || []);
      setIsAdmin(!!keyRes.is_admin);
      if (keyRes.rbac_role) setRbacRole(keyRes.rbac_role);
      setUsage(usageRes);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load API key data');
    } finally {
      setLoading(false);
    }
  }, [usageScope]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const copyText = (text: string, tag: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(tag);
    setTimeout(() => setCopiedId((prev) => (prev === tag ? null : prev)), 1800);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await api.createApiKey({
        name: keyName.trim() || 'API Key',
      });
      setRevealedKey({ secret: res.key, record: res.api_key });
      setVerifyState({ status: 'idle' });
      setKeyName('');
      setShowCreate(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate key');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyKey = async () => {
    if (!revealedKey) return;
    setVerifyState({ status: 'checking' });
    try {
      const res = await fetch('/v1/models', {
        headers: { Authorization: `Bearer ${revealedKey.secret}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setVerifyState({ status: 'err', message: data.detail || `Verification failed (${res.status})` });
        return;
      }
      const count = Array.isArray(data?.data) ? data.data.length : 0;
      setVerifyState({ status: 'ok', message: `Verified live (${count} reachable agent${count === 1 ? '' : 's'})` });
    } catch {
      setVerifyState({ status: 'err', message: 'Network error testing API key' });
    }
  };

  const handleRotate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rotateTarget) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await api.rotateApiKey(rotateTarget.id, {
        grace_seconds: Number(rotateGrace || 0),
      });
      setRevealedKey({ secret: res.key, record: res.api_key });
      setVerifyState({ status: 'idle' });
      setRotateTarget(null);
      setNotice(`Rotated "${res.api_key.name}" cleanly.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to rotate key');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.updateApiKey(renameTarget.id, { name: renameValue.trim() });
      setRenameTarget(null);
      setRenameValue('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to rename key');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (k: ApiKeyRecord) => {
    if (confirmRevokeId !== k.id) {
      setConfirmRevokeId(k.id);
      return;
    }
    setConfirmRevokeId(null);
    setError(null);
    try {
      await api.revokeApiKey(k.id);
      setNotice(`Revoked key "${k.name}" (${k.key_prefix}).`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revoke key');
    }
  };

  const filteredEnterpriseKeys = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enterpriseKeys.filter((k) => {
      if (statusFilter !== 'all' && k.status !== statusFilter) return false;
      if (!q) return true;
      return (
        k.name.toLowerCase().includes(q) ||
        k.key_prefix.toLowerCase().includes(q) ||
        (k.owner_username || '').toLowerCase().includes(q) ||
        (k.owner_email || '').toLowerCase().includes(q) ||
        (k.created_by_username || '').toLowerCase().includes(q) ||
        (k.org_name || '').toLowerCase().includes(q) ||
        (k.org_id || '').toLowerCase().includes(q)
      );
    });
  }, [enterpriseKeys, searchQuery, statusFilter]);

  const exportEnterpriseCsv = () => {
    const headers = [
      'Key ID',
      'Name',
      'Prefix',
      'Status',
      'Created By',
      'Owner Email',
      'Owner Role',
      'Organization',
      'Created At',
      'Last Used At',
      'Last Used IP',
      'Total Requests',
      'Total Tokens',
      'Revoked By',
    ];
    const lines = [headers.join(',')];
    for (const k of filteredEnterpriseKeys) {
      lines.push(
        [
          k.id,
          k.name,
          k.key_prefix,
          k.status,
          k.created_by_username || k.owner_username || k.user_id,
          k.owner_email || '',
          k.owner_role || '',
          k.org_name || k.org_id || 'default',
          fmtTime(k.created_at),
          fmtTime(k.last_used_at),
          k.last_used_ip || '',
          k.total_requests,
          k.total_tokens,
          k.revoked_by || '',
        ]
          .map(csvEscape)
          .join(',')
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tectonic-enterprise-api-keys-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const kpiSource = tab === 'enterprise' ? enterpriseKeys : keys;
  const activeCount = kpiSource.filter((k) => k.status === 'active').length;
  const totalRequestsCount = kpiSource.reduce((acc, k) => acc + (k.total_requests || 0), 0);
  const totalTokensCount = kpiSource.reduce((acc, k) => acc + (k.total_tokens || 0), 0);
  const latestUsedEpoch = kpiSource.reduce<number | null>(
    (best, k) => (k.last_used_at && (!best || k.last_used_at > best) ? k.last_used_at : best),
    null
  );

  const demoKey = revealedKey?.secret ?? 'tec_live_YOUR_API_KEY';

  const snippets: Record<SnippetLang, { label: string; code: string }> = {
    tectonic_sdk: {
      label: 'Tectonic Python SDK',
      code: `# pip install tectonic-sdk
from tectonic import Tectonic

client = Tectonic(
    api_key="${demoKey}",
    base_url="${origin}",
)

# List agents & run any agent synchronously
agents = client.agents.list()
result = client.agents.run(
    "social_media_content_ideation",
    "Build 5 Reel ideas for an eco coffee brand",
)
print(result.reply)

# Launch a tracked run and wait for completion
run = client.runs.create(
    "social_media_content_ideation",
    "Draft a Q3 launch campaign calendar",
    wait=True,
)
print(run.status, run.reply)`,
    },
    openai_py: {
      label: 'OpenAI Python SDK',
      code: `from openai import OpenAI

client = OpenAI(
    base_url="${origin}/v1",
    api_key="${demoKey}",
)

resp = client.chat.completions.create(
    model="agent_builder",  # or any workspace agent name
    messages=[{"role": "user", "content": "Build content ideas for an eco coffee brand"}],
)
print(resp.choices[0].message.content)`,
    },
    curl: {
      label: 'cURL',
      code: `# Run any agent (Agent Builder or custom workspace agent)
curl -X POST "${origin}/v1/chat/completions" \\
  -H "Authorization: Bearer ${demoKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"agent_builder","messages":[{"role":"user","content":"Analyze competitors for Notion"}]}'

# Invoke any Tectonic runtime module
curl -X POST "${origin}/v1/modules/guardrails/check_input" \\
  -H "x-api-key: ${demoKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"Hello Tectonic"}'`,
    },
    python: {
      label: 'Python (REST)',
      code: `import requests

BASE = "${origin}/v1"
HEADERS = {"Authorization": f"Bearer ${demoKey}"}

# List all workspace agents
agents = requests.get(f"{BASE}/agents", headers=HEADERS).json()

# Build a multi-agent workflow
build = requests.post(f"{BASE}/agents/build", headers=HEADERS, json={
    "prompt": "Create a stock market analyst agent with web search"
}).json()`,
    },
    node: {
      label: 'Node / TypeScript',
      code: `const res = await fetch("${origin}/v1/agents/agent_builder/run", {
  method: "POST",
  headers: {
    "Authorization": "Bearer ${demoKey}",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    message: "Create 8 campaign concepts for an AI launch",
    stream: false,
  }),
});
const data = await res.json();
console.log(data.reply, data.trace);`,
    },
    headers: {
      label: 'Auth Headers',
      code: `# Supported authentication headers:
Authorization: Bearer ${demoKey}
x-api-key: ${demoKey}
x-goog-api-key: ${demoKey}`,
    },
  };

  const inputClass = `w-full rounded-lg border px-3 py-2 text-xs focus:border-sky-500 focus:outline-none ${
    isLight
      ? 'border-slate-300 bg-white text-slate-800 placeholder:text-slate-400'
      : 'border-white/10 bg-studio-surface text-slate-200 placeholder:text-slate-500'
  }`;

  const tabs: Array<{ id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'keys', label: `My API Keys (${keys.length})`, icon: KeyRound },
    ...(isAdmin
      ? [{ id: 'enterprise' as const, label: `${rbacRole === 'super_admin' ? 'All Enterprise Keys' : 'Org Keys'} (${enterpriseKeys.length})`, icon: Building2 }]
      : []),
    { id: 'sdk', label: 'Python SDK Docs', icon: BookText },
    { id: 'docs', label: 'Quickstart Snippets', icon: Code2 },
    { id: 'usage', label: 'Usage & Audit Logs', icon: Activity },
  ];

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-150 ${
        isLight ? 'bg-slate-950/45' : 'bg-black/70'
      }`}
    >
      <div
        className={`flex flex-col overflow-hidden rounded-2xl border border-studio-border bg-studio-card shadow-2xl transition-all ${
          expanded ? 'h-[94vh] w-full max-w-[96vw]' : 'max-h-[92vh] w-full max-w-6xl'
        }`}
      >
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-studio-border px-6 py-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                isLight ? 'bg-sky-100 text-sky-700' : 'bg-sky-500/15 text-sky-400'
              }`}
            >
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-[var(--studio-text)]">Tectonic API Keys Portal</h2>
                {signedIn && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium text-slate-300">
                    <UserCheck className="h-3 w-3 text-emerald-400" />
                    {signedIn.username}
                    {signedIn.org_name ? ` · ${signedIn.org_name}` : ''}
                  </span>
                )}
                {isAdmin && (
                  <span className="rounded-md bg-sky-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase text-sky-300">
                    {rbacRole === 'super_admin' ? 'Super Admin' : 'Org Admin'}
                  </span>
                )}
              </div>
              <p className="text-xs text-[var(--studio-text-secondary)]">
                Instant 1-click key generation for signed-in sessions • OpenAI-compatible &amp; full Tectonic REST API
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setExpanded((prev) => !prev)}
              className="flex items-center gap-1.5 rounded-lg border border-studio-border px-2.5 py-1.5 text-xs font-medium text-[var(--studio-text-secondary)] hover:bg-white/5 hover:text-[var(--studio-text)]"
              title={expanded ? 'Compact view' : 'Expand documentation view'}
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              {expanded ? 'Compact' : 'Wide View'}
            </button>
            <a
              href={`${origin}/v1/docs`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-lg border border-studio-border px-2.5 py-1.5 text-xs font-medium text-sky-400 hover:bg-white/5"
            >
              <BookOpen className="h-3.5 w-3.5" />
              Interactive Docs
              <ExternalLink className="h-3 w-3" />
            </a>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--studio-text-secondary)] hover:bg-white/10 hover:text-[var(--studio-text)]"
              title="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-studio-border px-6">
          <div className="flex flex-wrap gap-1">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium transition-colors ${
                  tab === id
                    ? isLight
                      ? 'border-sky-600 text-sky-700 font-semibold'
                      : 'border-sky-400 text-sky-400'
                    : 'border-transparent text-[var(--studio-text-secondary)] hover:text-[var(--studio-text)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 py-1.5">
            <button
              onClick={() => loadAll()}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--studio-text-secondary)] hover:bg-white/5 hover:text-[var(--studio-text)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              onClick={() => {
                setTab('keys');
                setShowCreate(true);
                setError(null);
              }}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                isLight ? 'bg-sky-600 text-white hover:bg-sky-700' : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              New API Key
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Quick KPI Summary Strip */}
          {(tab === 'keys' || tab === 'enterprise') && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                <div className="text-[11px] text-slate-400">{tab === 'enterprise' ? 'Org Active Keys' : 'My Active Keys'}</div>
                <div className="mt-1 font-mono text-lg font-semibold text-emerald-300">{activeCount}</div>
              </div>
              <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                <div className="text-[11px] text-slate-400">Total API Calls</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--studio-text)]">{totalRequestsCount.toLocaleString()}</div>
              </div>
              <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                <div className="text-[11px] text-slate-400">Total Tokens</div>
                <div className="mt-1 font-mono text-lg font-semibold text-sky-300">{totalTokensCount.toLocaleString()}</div>
              </div>
              <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                <div className="text-[11px] text-slate-400">Latest Activity</div>
                <div className="mt-1 truncate text-xs font-medium text-slate-200">{fmtTime(latestUsedEpoch)}</div>
              </div>
            </div>
          )}

          {notice && !error && (
            <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
              <span className="flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0" />
                {notice}
              </span>
              <button onClick={() => setNotice(null)} className="text-emerald-200 hover:underline">
                Dismiss
              </button>
            </div>
          )}

          {error && (
            <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {error}
              </span>
              <button onClick={() => setError(null)} className="text-rose-200 hover:underline">
                Dismiss
              </button>
            </div>
          )}

          {/* One-Time Key Reveal + Live Verification */}
          {revealedKey && (
            <div
              className={`space-y-3 rounded-xl border p-4 ${
                isLight ? 'border-emerald-300 bg-emerald-50' : 'border-emerald-500/40 bg-emerald-500/10'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className={`flex items-center gap-2 text-sm font-semibold ${isLight ? 'text-emerald-900' : 'text-emerald-300'}`}>
                    <ShieldCheck className="h-4 w-4" />
                    Secret key ready: {revealedKey.record.name}
                  </div>
                  <p className={`mt-0.5 text-xs ${isLight ? 'text-emerald-800' : 'text-emerald-200/80'}`}>
                    Copy and store this key now. For security, it will never be shown in full again.
                  </p>
                </div>
                <button
                  onClick={() => setRevealedKey(null)}
                  className={`rounded p-1 ${
                    isLight ? 'text-emerald-800 hover:bg-emerald-200/60' : 'text-emerald-200 hover:bg-emerald-500/20'
                  }`}
                  title="Dismiss"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code
                  className={`min-w-[240px] flex-1 overflow-x-auto rounded-lg border px-3 py-2 font-mono text-xs ${
                    isLight
                      ? 'border-emerald-300 bg-white text-emerald-950'
                      : 'border-emerald-500/30 bg-black/40 text-emerald-200'
                  }`}
                >
                  {revealedKey.secret}
                </code>
                <button
                  onClick={() => copyText(revealedKey.secret, 'revealed')}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold ${
                    isLight
                      ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                      : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                  }`}
                >
                  {copiedId === 'revealed' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === 'revealed' ? 'Copied Secret' : 'Copy Secret'}
                </button>
                <button
                  onClick={() => copyText(`TECTONIC_API_KEY=${revealedKey.secret}`, 'env_line')}
                  className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium ${
                    isLight
                      ? 'border-emerald-300 bg-white text-emerald-900 hover:bg-emerald-100'
                      : 'border-emerald-400/40 bg-black/25 text-emerald-200 hover:bg-black/40'
                  }`}
                >
                  {copiedId === 'env_line' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === 'env_line' ? 'Copied .env' : 'Copy .env'}
                </button>
                <button
                  onClick={handleVerifyKey}
                  disabled={verifyState.status === 'checking'}
                  className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium disabled:opacity-50 ${
                    isLight
                      ? 'border-sky-300 bg-white text-sky-800 hover:bg-sky-100'
                      : 'border-sky-400/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                  }`}
                >
                  {verifyState.status === 'checking' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  Test Key Live
                </button>
              </div>
              {verifyState.status !== 'idle' && verifyState.message && (
                <div
                  className={`text-xs font-medium ${
                    verifyState.status === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {verifyState.message}
                </div>
              )}
            </div>
          )}

          {/* Effortless 1-Step Create Key Form */}
          {showCreate && tab === 'keys' && (
            <form
              onSubmit={handleCreate}
              className={`space-y-3 rounded-xl border p-5 ${
                isLight ? 'border-sky-300 bg-slate-50' : 'border-sky-500/30 bg-white/[0.03]'
              }`}
            >
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--studio-text)]">
                  <Sparkles className="h-4 w-4 text-sky-400" />
                  Create API Key
                  {signedIn && <span className="text-xs font-normal text-slate-400">as {signedIn.username}</span>}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className={`text-xs ${isLight ? 'text-slate-600 hover:text-slate-950' : 'text-slate-400 hover:text-white'}`}
                >
                  Cancel
                </button>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  required
                  autoFocus
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  placeholder="Enter a key name (e.g. Production SDK, Slack Bot, CI Runner)"
                  className={`${inputClass} flex-1`}
                />
                <button
                  disabled={submitting || !keyName.trim()}
                  type="submit"
                  className={`flex shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50 ${
                    isLight ? 'bg-sky-600 text-white hover:bg-sky-700' : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                  }`}
                >
                  {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  Generate API Key
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                <span>Quick labels:</span>
                {['Production SDK', 'CI/CD Pipeline', 'Staging App', 'Local Dev'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setKeyName(preset)}
                    className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/10"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </form>
          )}

          {/* Instant Rotation Confirmation (no password prompt) */}
          {rotateTarget && (
            <form onSubmit={handleRotate} className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-amber-300">
                  Rotate Key Secret: {rotateTarget.name} ({rotateTarget.key_prefix})
                </div>
                <button type="button" onClick={() => setRotateTarget(null)} className="text-xs text-amber-200 hover:underline">
                  Cancel
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <select value={rotateGrace} onChange={(e) => setRotateGrace(e.target.value)} className={`${inputClass} max-w-xs`}>
                  <option value="0">Revoke old secret immediately</option>
                  <option value="3600">Keep old secret valid for 1 hour</option>
                  <option value="86400">Keep old secret valid for 24 hours</option>
                </select>
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Generate New Secret
                </button>
              </div>
            </form>
          )}

          {/* Inline Rename Form */}
          {renameTarget && (
            <form
              onSubmit={handleSaveRename}
              className={`flex flex-wrap items-center gap-2 rounded-xl border p-3.5 ${
                isLight ? 'border-indigo-300 bg-indigo-50' : 'border-indigo-500/40 bg-indigo-500/10'
              }`}
            >
              <span className="text-xs font-semibold text-indigo-300">Rename key:</span>
              <input
                required
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                className={`${inputClass} max-w-xs`}
              />
              <button
                type="submit"
                disabled={submitting}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  isLight ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-indigo-400 text-slate-950'
                }`}
              >
                Save
              </button>
              <button type="button" onClick={() => setRenameTarget(null)} className="text-xs text-slate-300 hover:underline">
                Cancel
              </button>
            </form>
          )}

          {/* TAB 1: Personal API Keys */}
          {tab === 'keys' && (
            <div className="space-y-3">
              {loading && keys.length === 0 ? (
                <div className="flex items-center justify-center py-12 text-xs text-slate-400">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading API keys...
                </div>
              ) : keys.length === 0 ? (
                <div
                  className={`rounded-xl border border-dashed p-8 text-center ${
                    isLight ? 'border-slate-300 bg-slate-50/70' : 'border-white/15'
                  }`}
                >
                  <KeyRound className="mx-auto mb-2 h-7 w-7 text-sky-400" />
                  <div className="text-sm font-medium text-[var(--studio-text)]">No API keys created yet</div>
                  <p className="mt-1 text-xs text-[var(--studio-text-secondary)]">
                    Click <span className="font-semibold text-sky-300">New API Key</span> above to generate a key in one click.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-studio-border">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-studio-border bg-white/[0.03] text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5">Key Name &amp; Prefix</th>
                        <th className="px-4 py-2.5">Created</th>
                        <th className="px-4 py-2.5">Last Used</th>
                        <th className="px-4 py-2.5">Requests &amp; Tokens</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-studio-border">
                      {keys.map((k) => (
                        <tr key={k.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3">
                            <div className="font-medium text-[var(--studio-text)]">{k.name}</div>
                            <div className="mt-0.5 font-mono text-[11px] text-slate-400">{k.key_prefix}</div>
                          </td>
                          <td className="px-4 py-3 text-[11px] text-slate-300">{fmtTime(k.created_at)}</td>
                          <td className="px-4 py-3 text-[11px] text-slate-400">
                            <div>{fmtTime(k.last_used_at)}</div>
                            {k.last_used_ip && <div className="font-mono text-[10px] text-slate-500">{k.last_used_ip}</div>}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-300">
                            <div>{k.total_requests.toLocaleString()} req</div>
                            <div className="text-[10px] text-slate-500">{k.total_tokens.toLocaleString()} tok</div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                k.status === 'active'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-rose-500/20 text-rose-300'
                              }`}
                            >
                              {k.status}
                            </span>
                            {k.revoked_by && (
                              <div className="mt-0.5 text-[10px] text-slate-500">by {k.revoked_by}</div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {k.status === 'active' && (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  onClick={() => {
                                    setRenameTarget(k);
                                    setRenameValue(k.name);
                                  }}
                                  className={`rounded p-1.5 ${
                                    isLight
                                      ? 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                                      : 'text-slate-400 hover:bg-white/10 hover:text-white'
                                  }`}
                                  title="Rename Key"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  onClick={() => setRotateTarget(k)}
                                  className="rounded p-1.5 text-amber-400 hover:bg-amber-500/15"
                                  title="Rotate Key Secret"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  onClick={() => handleRevoke(k)}
                                  className={`rounded px-2 py-1 text-[11px] font-medium ${
                                    confirmRevokeId === k.id
                                      ? 'bg-rose-500 text-white'
                                      : 'text-rose-400 hover:bg-rose-500/15'
                                  }`}
                                  title="Revoke Key"
                                >
                                  {confirmRevokeId === k.id ? 'Confirm?' : <Trash2 className="h-3.5 w-3.5" />}
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2 (ADMIN ONLY): Full Enterprise / Organization API Keys Audit Table */}
          {tab === 'enterprise' && isAdmin && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative min-w-[240px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by key name, prefix, creator username, email, or organization..."
                    className={`${inputClass} pl-8`}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                    className={`${inputClass} w-auto`}
                  >
                    <option value="all">All Statuses</option>
                    <option value="active">Active Only</option>
                    <option value="revoked">Revoked Only</option>
                  </select>
                  <button
                    type="button"
                    onClick={exportEnterpriseCsv}
                    className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium ${
                      isLight
                        ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                        : 'border-studio-border bg-white/[0.04] text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-400" />
                    Export CSV
                  </button>
                </div>
              </div>

              {filteredEnterpriseKeys.length === 0 ? (
                <div
                  className={`rounded-xl border border-dashed p-8 text-center text-xs ${
                    isLight ? 'border-slate-300 bg-slate-50/70 text-slate-600' : 'border-white/15 text-slate-400'
                  }`}
                >
                  No matching enterprise API keys found.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-studio-border">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-studio-border bg-white/[0.03] text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5">Key Name &amp; Prefix</th>
                        <th className="px-4 py-2.5">Created By</th>
                        <th className="px-4 py-2.5">Organization</th>
                        <th className="px-4 py-2.5">Created When</th>
                        <th className="px-4 py-2.5">Last Used</th>
                        <th className="px-4 py-2.5">Usage</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Admin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-studio-border">
                      {filteredEnterpriseKeys.map((k) => (
                        <tr key={k.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3">
                            <div className="font-medium text-[var(--studio-text)]">{k.name}</div>
                            <div className="mt-0.5 font-mono text-[11px] text-slate-400">{k.key_prefix}</div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5 font-medium text-slate-200">
                              <span>{k.created_by_username || k.owner_username || k.user_id}</span>
                              {k.owner_role && (
                                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] uppercase text-slate-300">
                                  {k.owner_role}
                                </span>
                              )}
                            </div>
                            {k.owner_email && <div className="font-mono text-[10px] text-slate-400">{k.owner_email}</div>}
                          </td>
                          <td className="px-4 py-3 text-[11px] text-slate-300">
                            <div>{k.org_name || k.org_id || 'default'}</div>
                            {k.org_id && k.org_name !== k.org_id && (
                              <div className="font-mono text-[10px] text-slate-500">{k.org_id}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-[11px] text-slate-300">{fmtTime(k.created_at)}</td>
                          <td className="px-4 py-3 text-[11px] text-slate-400">
                            <div>{fmtTime(k.last_used_at)}</div>
                            {k.last_used_ip && <div className="font-mono text-[10px] text-slate-500">{k.last_used_ip}</div>}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-300">
                            <div>{k.total_requests.toLocaleString()} req</div>
                            <div className="text-[10px] text-slate-500">{k.total_tokens.toLocaleString()} tok</div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                k.status === 'active'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-rose-500/20 text-rose-300'
                              }`}
                            >
                              {k.status}
                            </span>
                            {k.revoked_at && (
                              <div className="mt-0.5 text-[10px] text-slate-500">
                                {k.revoked_by ? `by ${k.revoked_by}` : fmtTime(k.revoked_at)}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {k.status === 'active' && (
                              <button
                                onClick={() => handleRevoke(k)}
                                className={`rounded px-2 py-1 text-[11px] font-medium ${
                                  confirmRevokeId === k.id
                                    ? 'bg-rose-500 text-white'
                                    : 'text-rose-400 hover:bg-rose-500/15'
                                }`}
                                title="Revoke Enterprise Key"
                              >
                                {confirmRevokeId === k.id ? 'Confirm Revoke?' : 'Revoke'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Full Tectonic Python SDK Documentation */}
          {tab === 'sdk' && <SdkDocsSection origin={origin} demoKey={demoKey} />}

          {/* TAB 3: SDK & Quickstart Docs */}
          {tab === 'docs' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(snippets) as SnippetLang[]).map((id) => (
                    <button
                      key={id}
                      onClick={() => setSnippetLang(id)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        snippetLang === id
                          ? isLight
                            ? 'border-sky-300 bg-sky-100 text-sky-900 font-semibold'
                            : 'border-sky-400/50 bg-sky-500/20 text-sky-300'
                          : isLight
                          ? 'border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200 hover:text-slate-950'
                          : 'border-transparent bg-white/5 text-slate-400 hover:text-white'
                      }`}
                    >
                      {snippets[id].label}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => copyText(snippets[snippetLang].code, 'snippet')}
                  className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    isLight
                      ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                      : 'border-studio-border text-slate-300 hover:bg-white/5'
                  }`}
                >
                  {copiedId === 'snippet' ? (
                    <Check className={`h-3.5 w-3.5 ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`} />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedId === 'snippet' ? 'Copied' : 'Copy Snippet'}
                </button>
              </div>

              <pre
                className={`overflow-x-auto rounded-xl border p-4 font-mono text-xs leading-relaxed ${
                  isLight
                    ? 'border-slate-200 bg-white text-slate-900 shadow-sm'
                    : 'border-studio-border bg-black/50 text-slate-200'
                }`}
              >
                <code>{snippets[snippetLang].code}</code>
              </pre>

              <div className="grid gap-3 text-xs md:grid-cols-2 lg:grid-cols-4">
                <div
                  className={`rounded-xl border p-3.5 ${
                    isLight ? 'border-slate-200 bg-slate-50' : 'border-studio-border bg-white/[0.02]'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-sky-300">
                    <Shield className="h-3.5 w-3.5" /> Base URL &amp; OpenAI SDK
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Point OpenAI SDKs to{' '}
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      {origin}/v1
                    </code>{' '}
                    with your{' '}
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      tec_live_...
                    </code>{' '}
                    key and any agent name as{' '}
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      model
                    </code>
                    .
                  </p>
                </div>
                <div
                  className={`rounded-xl border p-3.5 ${
                    isLight ? 'border-slate-200 bg-slate-50' : 'border-studio-border bg-white/[0.02]'
                  }`}
                >
                  <div className="mb-1 font-semibold text-indigo-300">Full Capability Endpoints</div>
                  <p className="text-[11px] text-slate-400">
                    Every agent (
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      /v1/agents/*
                    </code>
                    ), Builder (
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      /v1/agents/build
                    </code>
                    ), module (
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      /v1/modules/*
                    </code>
                    ), connector, image, &amp; conversation route accepts API keys.
                  </p>
                </div>
                <div
                  className={`rounded-xl border p-3.5 ${
                    isLight ? 'border-slate-200 bg-slate-50' : 'border-studio-border bg-white/[0.02]'
                  }`}
                >
                  <div className="mb-1 font-semibold text-emerald-300">Rate &amp; Security Headers</div>
                  <p className="text-[11px] text-slate-400">
                    Every response returns{' '}
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      X-Request-Id
                    </code>{' '}
                    and{' '}
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      X-RateLimit-*
                    </code>{' '}
                    headers; exceeded limits return HTTP{' '}
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      429
                    </code>{' '}
                    +{' '}
                    <code className={isLight ? 'rounded bg-slate-200/80 px-1 py-0.5 text-slate-900' : 'text-slate-200'}>
                      Retry-After
                    </code>
                    .
                  </p>
                </div>
                <div
                  className={`rounded-xl border p-3.5 ${
                    isLight ? 'border-slate-200 bg-slate-50' : 'border-studio-border bg-white/[0.02]'
                  }`}
                >
                  <div className="mb-1 font-semibold text-amber-300">Organization Policy Inherited</div>
                  <p className="text-[11px] text-slate-400">
                    API calls inherit the key owner&apos;s organization model allowlist, smart router, and enforced communication tone automatically.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: Usage & Audit Logs */}
          {tab === 'usage' && usage && (
            <div className="space-y-4">
              {isAdmin && (
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400">Audit Scope</span>
                  <div className="inline-flex rounded-lg border border-studio-border bg-white/[0.03] p-0.5 text-xs">
                    {(['personal', 'enterprise'] as const).map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => {
                          setUsageScope(sc);
                          loadAll(sc);
                        }}
                        className={`rounded-md px-3 py-1 font-medium capitalize transition-colors ${
                          usageScope === sc ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sc === 'enterprise' ? 'Full Enterprise / Org' : 'My Usage'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                  <div className="text-[11px] text-slate-400">Total Requests</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-[var(--studio-text)]">{usage.total_requests}</div>
                </div>
                <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                  <div className="text-[11px] text-slate-400">Error Responses</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-rose-300">{usage.error_requests}</div>
                </div>
                <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                  <div className="text-[11px] text-slate-400">Avg Latency</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-sky-300">{usage.avg_latency_ms} ms</div>
                </div>
                <div className="rounded-xl border border-studio-border bg-white/[0.02] p-3">
                  <div className="text-[11px] text-slate-400">Logged Tokens</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-emerald-300">{usage.total_tokens}</div>
                </div>
              </div>

              {usage.recent.length === 0 ? (
                <div
                  className={`rounded-xl border border-dashed p-6 text-center text-xs ${
                    isLight ? 'border-slate-300 bg-slate-50/70 text-slate-600' : 'border-white/15 text-slate-400'
                  }`}
                >
                  No API calls logged yet. Requests authenticated with a <code className="font-mono">tec_live_...</code> key appear here in real time.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-studio-border">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-studio-border bg-white/[0.03] text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Time</th>
                        {usageScope === 'enterprise' && <th className="px-3 py-2">User / Key</th>}
                        <th className="px-3 py-2">Method &amp; Path</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Latency</th>
                        <th className="px-3 py-2">IP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-studio-border font-mono text-[11px]">
                      {usage.recent.map((row) => (
                        <tr key={row.id}>
                          <td className="px-3 py-2 text-slate-400">{fmtTime(row.created_at)}</td>
                          {usageScope === 'enterprise' && (
                            <td className="px-3 py-2 text-slate-300">
                              <div>{row.owner_username || '—'}</div>
                              {row.key_prefix && <div className="text-[10px] text-slate-500">{row.key_prefix}</div>}
                            </td>
                          )}
                          <td className="px-3 py-2 text-slate-200">
                            <span className="mr-1.5 text-sky-400">{row.method}</span>
                            {row.path}
                          </td>
                          <td className="px-3 py-2">
                            <span className={row.status_code >= 400 ? 'text-rose-400' : 'text-emerald-400'}>
                              {row.status_code}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-slate-400">{row.latency_ms} ms</td>
                          <td className="px-3 py-2 text-slate-500">{row.ip ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
