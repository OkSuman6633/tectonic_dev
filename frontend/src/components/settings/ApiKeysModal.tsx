import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  BookText,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { getUser } from '../../services/auth';
import { useAgentStudioStore } from '../../store/useAgentStudioStore';
import { useIsLightTheme } from '../../hooks/useIsLightTheme';
import type { ApiKeyRecord, ApiUsageSummary } from '../../types/agent';
import { SdkDocsSection } from './SdkDocsSection';

type Tab = 'keys' | 'sdk' | 'docs' | 'usage';
type SnippetLang = 'tectonic_sdk' | 'openai_py' | 'curl' | 'python' | 'node' | 'headers';

const PRESET_LABELS: Record<string, { title: string; desc: string }> = {
  full: { title: 'Full Tectonic Access', desc: 'All agents, Builder, modules, files, connectors, images & conversations (*)' },
  runner: { title: 'Agent Runner', desc: 'List & run agents, read media, read/write conversations' },
  modules: { title: 'Platform Modules Only', desc: 'Invoke Guardrails, RAG, Memory, Vector DB, Audit & FinOps' },
  readonly: { title: 'Read-Only', desc: 'Read agents, files metadata, modules, connectors & conversations' },
};

function fmtTime(epoch: number | null): string {
  if (!epoch) return 'Never';
  return new Date(epoch * 1000).toLocaleString();
}

export const ApiKeysModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const isLight = useIsLightTheme();
  const createdAgents = useAgentStudioStore((s) => s.createdAgents);
  const signedIn = getUser();

  const [tab, setTab] = useState<Tab>('keys');
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [allScopes, setAllScopes] = useState<string[]>([]);
  const [presets, setPresets] = useState<Record<string, string[]>>({});
  const [planDefaultRpm, setPlanDefaultRpm] = useState(20);
  const [usage, setUsage] = useState<ApiUsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create key state
  const [showCreate, setShowCreate] = useState(false);
  const [credIdentifier, setCredIdentifier] = useState(signedIn?.username ?? '');
  const [credPassword, setCredPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [scopeMode, setScopeMode] = useState<'full' | 'runner' | 'modules' | 'readonly' | 'custom'>('full');
  const [customScopes, setCustomScopes] = useState<string[]>(['*']);
  const [agentScopeMode, setAgentScopeMode] = useState<'all' | 'selected'>('all');
  const [selectedAgents, setSelectedAgents] = useState<string[]>(['social_media_content_ideation']);
  const [rpmInput, setRpmInput] = useState('');
  const [expiryDays, setExpiryDays] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // Revealed newly created/rotated plaintext key
  const [revealedKey, setRevealedKey] = useState<{ secret: string; record: ApiKeyRecord } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [snippetLang, setSnippetLang] = useState<SnippetLang>('tectonic_sdk');

  // Rotate / Edit state
  const [rotateTarget, setRotateTarget] = useState<ApiKeyRecord | null>(null);
  const [rotateIdent, setRotateIdent] = useState(signedIn?.username ?? '');
  const [rotatePass, setRotatePass] = useState('');
  const [rotateGrace, setRotateGrace] = useState('0');

  const [editTarget, setEditTarget] = useState<ApiKeyRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editScopes, setEditScopes] = useState<string[]>([]);
  const [editRpm, setEditRpm] = useState('');

  const rawOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://your-tectonic-host';
  // Vite dev server (:5173) only hosts the frontend UI; external SDKs and scripts must target the backend (:8000).
  const origin =
    typeof window !== 'undefined' && window.location.port === '5173'
      ? `${window.location.protocol}//${window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.hostname}:8000`
      : rawOrigin;

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [keyRes, usageRes] = await Promise.all([api.listApiKeys(), api.getApiUsage(undefined, 50)]);
      setKeys(keyRes.keys);
      setAllScopes(keyRes.scopes);
      setPresets(keyRes.presets);
      setPlanDefaultRpm(keyRes.plan_default_rpm);
      setUsage(usageRes);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load API key data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const copyText = (text: string, tag: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(tag);
    setTimeout(() => setCopiedId((prev) => (prev === tag ? null : prev)), 1800);
  };

  const resolvedScopes = useMemo(() => {
    if (scopeMode === 'custom') return customScopes.length ? customScopes : ['*'];
    return presets[scopeMode] ?? ['*'];
  }, [scopeMode, customScopes, presets]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.createApiKey({
        username: credIdentifier.trim(),
        password: credPassword,
        name: keyName.trim() || 'API Key',
        scopes: resolvedScopes,
        allowed_agents: agentScopeMode === 'all' ? ['*'] : selectedAgents,
        rate_limit_rpm: rpmInput.trim() ? Number(rpmInput) : null,
        expires_in_days: expiryDays ? Number(expiryDays) : null,
      });
      setRevealedKey({ secret: res.key, record: res.api_key });
      setCredPassword('');
      setKeyName('');
      setShowCreate(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create key');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRotate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rotateTarget) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.rotateApiKey(rotateTarget.id, {
        username: rotateIdent.trim(),
        password: rotatePass,
        grace_seconds: Number(rotateGrace || 0),
      });
      setRevealedKey({ secret: res.key, record: res.api_key });
      setRotateTarget(null);
      setRotatePass('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to rotate key');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setError(null);
    setSubmitting(true);
    try {
      await api.updateApiKey(editTarget.id, {
        name: editName.trim(),
        scopes: editScopes.length ? editScopes : ['*'],
        rate_limit_rpm: editRpm.trim() ? Number(editRpm) : null,
      });
      setEditTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update key');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (k: ApiKeyRecord) => {
    setError(null);
    try {
      await api.revokeApiKey(k.id);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revoke key');
    }
  };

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
    model="social_media_content_ideation",  # or "agent_builder" / any custom agent
    messages=[{"role": "user", "content": "Build content ideas for an eco coffee brand"}],
)
print(resp.choices[0].message.content)`,
    },
    curl: {
      label: 'cURL (Full API)',
      code: `# 1. Generate key using your user ID / username & password
curl -X POST "${origin}/v1/keys" \\
  -H "Content-Type: application/json" \\
  -d '{"username":"${signedIn?.username ?? 'YOUR_USER_ID'}","password":"YOUR_PASSWORD","name":"CLI Key"}'

# 2. Run any agent (Builder, social_media_content_ideation, or custom)
curl -X POST "${origin}/v1/chat/completions" \\
  -H "Authorization: Bearer ${demoKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"social_media_content_ideation","messages":[{"role":"user","content":"Analyze competitors for Notion"}]}'

# 3. Invoke any Tectonic runtime module directly
curl -X POST "${origin}/v1/modules/guardrails/check_input" \\
  -H "x-api-key: ${demoKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"Hello Tectonic"}'`,
    },
    python: {
      label: 'Python (Full Tectonic)',
      code: `import requests

BASE = "${origin}/v1"
HEADERS = {"Authorization": f"Bearer ${demoKey}"}

# List all workspace agents & sub-agents
agents = requests.get(f"{BASE}/agents", headers=HEADERS).json()

# Build a new multi-agent workflow via Agent Builder
build = requests.post(f"{BASE}/agents/build", headers=HEADERS, json={
    "prompt": "Create a stock market analyst agent with web search"
}).json()

# Read generated files or invoke runtime modules
modules = requests.get(f"{BASE}/modules", headers=HEADERS).json()`,
    },
    node: {
      label: 'Node / TypeScript',
      code: `const res = await fetch("${origin}/v1/agents/social_media_content_ideation/run", {
  method: "POST",
  headers: {
    "Authorization": "Bearer ${demoKey}",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    message: "Create 8 Reel & YouTube content ideas for Figma",
    stream: false,
  }),
});
const data = await res.json();
console.log(data.reply, data.trace);`,
    },
    headers: {
      label: 'Auth Headers',
      code: `# All three industry-standard header styles are supported identically:
Authorization: Bearer ${demoKey}     # OpenAI style
x-api-key: ${demoKey}                # Anthropic Claude style
x-goog-api-key: ${demoKey}           # Google Gemini style`,
    },
  };

  const agentOptions = useMemo(() => {
    const base = ['agent_builder', 'social_media_content_ideation', ...createdAgents.map((a) => a.name)];
    return Array.from(new Set(base));
  }, [createdAgents]);

  const inputClass = `w-full rounded-lg border px-3 py-2 text-xs focus:border-sky-500 focus:outline-none ${
    isLight
      ? 'border-slate-300 bg-white text-slate-800 placeholder:text-slate-400'
      : 'border-white/10 bg-studio-surface text-slate-200 placeholder:text-slate-500'
  }`;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in duration-150 ${
        isLight ? 'bg-slate-950/45' : 'bg-black/70'
      }`}
    >
      <div
        className={`flex flex-col overflow-hidden rounded-2xl border border-studio-border bg-studio-card shadow-2xl transition-all ${
          expanded ? 'h-[94vh] w-full max-w-[96vw]' : 'max-h-[92vh] w-full max-w-5xl'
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
              <h2 className="text-base font-semibold text-[var(--studio-text)]">Tectonic Developer API & Key Management</h2>
              <p className="text-xs text-[var(--studio-text-secondary)]">
                OpenAI-compatible & full Tectonic platform REST/SSE API • User ID & password required to mint keys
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
        <div className="flex items-center justify-between border-b border-studio-border px-6">
          <div className="flex gap-1">
            {([
              { id: 'keys', label: 'API Keys', icon: KeyRound },
              { id: 'sdk', label: 'Python SDK Docs', icon: BookText },
              { id: 'docs', label: 'Quickstart Snippets', icon: Code2 },
              { id: 'usage', label: 'Usage & Audit Logs', icon: Activity },
            ] as const).map(({ id, label, icon: Icon }) => (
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
              onClick={loadAll}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--studio-text-secondary)] hover:bg-white/5 hover:text-[var(--studio-text)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              onClick={() => {
                setTab('keys');
                setShowCreate(true);
              }}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                isLight ? 'bg-sky-600 text-white hover:bg-sky-700' : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              Create API Key
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-6">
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

          {/* One-Time Key Reveal */}
          {revealedKey && (
            <div
              className={`space-y-3 rounded-xl border p-4 ${
                isLight ? 'border-emerald-300 bg-emerald-50' : 'border-emerald-500/40 bg-emerald-500/10'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className={`text-sm font-semibold ${isLight ? 'text-emerald-900' : 'text-emerald-300'}`}>
                    Save your secret API key now ({revealedKey.record.name})
                  </div>
                  <p className={`text-xs ${isLight ? 'text-emerald-800' : 'text-emerald-200/80'}`}>
                    For security, we never store or show the raw secret again. Keep your User ID & password safe to mint or rotate keys.
                  </p>
                </div>
                <button
                  onClick={() => setRevealedKey(null)}
                  className={`rounded p-1 ${
                    isLight ? 'text-emerald-800 hover:bg-emerald-200/60' : 'text-emerald-200 hover:bg-emerald-500/20'
                  }`}
                  title="Hide"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <code
                  className={`flex-1 overflow-x-auto rounded-lg border px-3 py-2 font-mono text-xs ${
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
                  {copiedId === 'revealed' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}

          {/* Create API Key Form */}
          {showCreate && tab === 'keys' && (
            <form
              onSubmit={handleCreate}
              className={`space-y-4 rounded-xl border p-5 ${
                isLight ? 'border-sky-300 bg-slate-50' : 'border-sky-500/30 bg-white/[0.03]'
              }`}
            >
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--studio-text)]">
                  <Lock className="h-4 w-4 text-sky-400" />
                  Generate New API Key (Password Confirmation Required)
                </h3>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className={`text-xs ${isLight ? 'text-slate-600 hover:text-slate-950' : 'text-slate-400 hover:text-white'}`}
                >
                  Cancel
                </button>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--studio-text-secondary)]">
                    User ID / Username / Email *
                  </label>
                  <input
                    required
                    value={credIdentifier}
                    onChange={(e) => setCredIdentifier(e.target.value)}
                    placeholder="username or u_..."
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--studio-text-secondary)]">
                    Account Password *
                  </label>
                  <div className="relative">
                    <input
                      required
                      type={showPass ? 'text' : 'password'}
                      value={credPassword}
                      onChange={(e) => setCredPassword(e.target.value)}
                      placeholder="Confirm password"
                      className={`${inputClass} pr-8`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass(!showPass)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
                    >
                      {showPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--studio-text-secondary)]">
                    Key Name *
                  </label>
                  <input
                    required
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                    placeholder="e.g. Production SDK / CI Bot"
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--studio-text-secondary)]">
                    Permission Preset
                  </label>
                  <select
                    value={scopeMode}
                    onChange={(e) => {
                      const mode = e.target.value as typeof scopeMode;
                      setScopeMode(mode);
                      if (mode !== 'custom' && presets[mode]) setCustomScopes(presets[mode]);
                    }}
                    className={inputClass}
                  >
                    <option value="full">Full Access (All Agents & Modules)</option>
                    <option value="runner">Agent Runner Only</option>
                    <option value="modules">Platform Modules Only</option>
                    <option value="readonly">Read-Only</option>
                    <option value="custom">Custom Scopes...</option>
                  </select>
                  {scopeMode !== 'custom' && PRESET_LABELS[scopeMode] && (
                    <p className="mt-1 text-[11px] text-slate-400">{PRESET_LABELS[scopeMode].desc}</p>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--studio-text-secondary)]">
                    Rate Limit (RPM, Plan Default: {planDefaultRpm})
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={planDefaultRpm}
                    value={rpmInput}
                    onChange={(e) => setRpmInput(e.target.value)}
                    placeholder={`${planDefaultRpm} (default)`}
                    className={inputClass}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--studio-text-secondary)]">
                    Expiration
                  </label>
                  <select value={expiryDays} onChange={(e) => setExpiryDays(e.target.value)} className={inputClass}>
                    <option value="">Never expire</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="365">1 year</option>
                  </select>
                </div>
              </div>

              {scopeMode === 'custom' && (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-[var(--studio-text-secondary)]">Select Scopes</div>
                  <div className="flex flex-wrap gap-1.5">
                    {allScopes.map((sc) => {
                      const active = customScopes.includes(sc);
                      return (
                        <button
                          key={sc}
                          type="button"
                          onClick={() =>
                            setCustomScopes((prev) =>
                              prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]
                            )
                          }
                          className={`rounded-md border px-2 py-1 font-mono text-[11px] ${
                            active
                              ? isLight
                                ? 'border-sky-300 bg-sky-100 text-sky-900 font-semibold'
                                : 'border-sky-400 bg-sky-500/20 text-sky-300'
                              : isLight
                              ? 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                              : 'border-white/10 bg-white/5 text-slate-400'
                          }`}
                        >
                          {sc}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center gap-3 text-xs font-medium text-[var(--studio-text-secondary)]">
                  <span>Agent Access:</span>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input type="radio" checked={agentScopeMode === 'all'} onChange={() => setAgentScopeMode('all')} />
                    All workspace agents (*)
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input type="radio" checked={agentScopeMode === 'selected'} onChange={() => setAgentScopeMode('selected')} />
                    Specific agents only
                  </label>
                </div>
                {agentScopeMode === 'selected' && (
                  <div className="flex flex-wrap gap-1.5">
                    {agentOptions.map((ag) => {
                      const active = selectedAgents.includes(ag);
                      return (
                        <button
                          key={ag}
                          type="button"
                          onClick={() =>
                            setSelectedAgents((prev) =>
                              prev.includes(ag) ? prev.filter((x) => x !== ag) : [...prev, ag]
                            )
                          }
                          className={`rounded-md border px-2 py-1 font-mono text-[11px] ${
                            active
                              ? isLight
                                ? 'border-indigo-300 bg-indigo-100 text-indigo-900 font-semibold'
                                : 'border-indigo-400 bg-indigo-500/20 text-indigo-300'
                              : isLight
                              ? 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                              : 'border-white/10 bg-white/5 text-slate-400'
                          }`}
                        >
                          {ag}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  disabled={submitting}
                  type="submit"
                  className="flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Verify Password & Generate Key
                </button>
              </div>
            </form>
          )}

          {/* Password-gated Rotation Modal */}
          {rotateTarget && (
            <form onSubmit={handleRotate} className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-amber-300">
                  Rotate Key: {rotateTarget.name} ({rotateTarget.key_prefix})
                </div>
                <button type="button" onClick={() => setRotateTarget(null)} className="text-xs text-amber-200 hover:underline">
                  Cancel
                </button>
              </div>
              <div className="grid gap-3 md:grid-cols-3">
                <input
                  required
                  value={rotateIdent}
                  onChange={(e) => setRotateIdent(e.target.value)}
                  placeholder="User ID / username"
                  className={inputClass}
                />
                <input
                  required
                  type="password"
                  value={rotatePass}
                  onChange={(e) => setRotatePass(e.target.value)}
                  placeholder="Account password"
                  className={inputClass}
                />
                <select value={rotateGrace} onChange={(e) => setRotateGrace(e.target.value)} className={inputClass}>
                  <option value="0">Revoke old key immediately</option>
                  <option value="3600">Keep old key valid for 1 hour</option>
                  <option value="86400">Keep old key valid for 24 hours</option>
                </select>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                >
                  {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Rotate Secret
                </button>
              </div>
            </form>
          )}

          {/* Inline Edit Permissions Modal */}
          {editTarget && (
            <form onSubmit={handleSaveEdit} className="space-y-3 rounded-xl border border-indigo-500/40 bg-indigo-500/10 p-4">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-indigo-300">Edit Key: {editTarget.name}</div>
                <button type="button" onClick={() => setEditTarget(null)} className="text-xs text-indigo-200 hover:underline">
                  Cancel
                </button>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Key name" className={inputClass} />
                <input
                  type="number"
                  min={1}
                  max={planDefaultRpm}
                  value={editRpm}
                  onChange={(e) => setEditRpm(e.target.value)}
                  placeholder={`RPM limit (blank = ${planDefaultRpm})`}
                  className={inputClass}
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {allScopes.map((sc) => {
                  const active = editScopes.includes(sc);
                  return (
                    <button
                      key={sc}
                      type="button"
                      onClick={() =>
                        setEditScopes((prev) =>
                          prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]
                        )
                      }
                      className={`rounded-md border px-2 py-1 font-mono text-[11px] ${
                        active
                          ? isLight
                            ? 'border-indigo-300 bg-indigo-100 text-indigo-900 font-semibold'
                            : 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                          : isLight
                          ? 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                          : 'border-white/10 bg-white/5 text-slate-400'
                      }`}
                    >
                      {sc}
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-end">
                <button type="submit" disabled={submitting} className="rounded-lg bg-indigo-400 px-3 py-1.5 text-xs font-semibold text-slate-950">
                  Save Changes
                </button>
              </div>
            </form>
          )}

          {/* TAB 1: Keys List */}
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
                    Create a key with your User ID & password to access every Tectonic agent, module, and tool via REST/SSE or OpenAI SDKs.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-studio-border">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-studio-border bg-white/[0.03] text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5">Name & Key</th>
                        <th className="px-4 py-2.5">Access / Scopes</th>
                        <th className="px-4 py-2.5">RPM</th>
                        <th className="px-4 py-2.5">Requests</th>
                        <th className="px-4 py-2.5">Last Used</th>
                        <th className="px-4 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-studio-border">
                      {keys.map((k) => (
                        <tr key={k.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2 font-medium text-[var(--studio-text)]">
                              <span>{k.name}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                  k.status === 'active'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : k.status === 'revoked'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : 'bg-amber-500/20 text-amber-300'
                                }`}
                              >
                                {k.status}
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-slate-400">{k.key_prefix}</div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-1">
                              {k.scopes.map((sc) => (
                                <span key={sc} className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                  {sc === '*' ? 'full (*)' : sc}
                                </span>
                              ))}
                            </div>
                            <div className="mt-1 text-[10px] text-slate-500">
                              Agents: {k.allowed_agents.includes('*') ? 'All (*)' : k.allowed_agents.join(', ')}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-300">{k.effective_rpm}</td>
                          <td className="px-4 py-3 font-mono text-slate-300">{k.total_requests}</td>
                          <td className="px-4 py-3 text-[11px] text-slate-400">
                            <div>{fmtTime(k.last_used_at)}</div>
                            {k.last_used_ip && <div className="font-mono text-[10px] text-slate-500">{k.last_used_ip}</div>}
                          </td>
                          <td className="px-4 py-3">
                            {k.status === 'active' && (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  onClick={() => {
                                    setEditTarget(k);
                                    setEditName(k.name);
                                    setEditScopes(k.scopes);
                                    setEditRpm(k.rate_limit_rpm ? String(k.rate_limit_rpm) : '');
                                  }}
                                  className={`rounded p-1.5 ${
                                    isLight
                                      ? 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                                      : 'text-slate-400 hover:bg-white/10 hover:text-white'
                                  }`}
                                  title="Edit Scopes & Limits"
                                >
                                  <SlidersHorizontal className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  onClick={() => {
                                    setRotateTarget(k);
                                    setRotateIdent(signedIn?.username ?? '');
                                    setRotatePass('');
                                  }}
                                  className="rounded p-1.5 text-amber-400 hover:bg-amber-500/15"
                                  title="Rotate Key (Password Required)"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  onClick={() => handleRevoke(k)}
                                  className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15"
                                  title="Revoke Key"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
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

          {/* TAB 2: Full Tectonic Python SDK Documentation */}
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

              <div className="grid gap-3 md:grid-cols-3 text-xs">
                <div
                  className={`rounded-xl border p-3.5 ${
                    isLight ? 'border-slate-200 bg-slate-50' : 'border-studio-border bg-white/[0.02]'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-sky-300">
                    <Shield className="h-3.5 w-3.5" /> Base URL & OpenAI SDK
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
                    ), connector, image, & conversation route accepts API keys.
                  </p>
                </div>
                <div
                  className={`rounded-xl border p-3.5 ${
                    isLight ? 'border-slate-200 bg-slate-50' : 'border-studio-border bg-white/[0.02]'
                  }`}
                >
                  <div className="mb-1 font-semibold text-emerald-300">Rate & Security Headers</div>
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
              </div>
            </div>
          )}

          {/* TAB 3: Usage & Audit Logs */}
          {tab === 'usage' && usage && (
            <div className="space-y-4">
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
                        <th className="px-3 py-2">Method & Path</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Latency</th>
                        <th className="px-3 py-2">IP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-studio-border font-mono text-[11px]">
                      {usage.recent.map((row) => (
                        <tr key={row.id}>
                          <td className="px-3 py-2 text-slate-400">{fmtTime(row.created_at)}</td>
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
