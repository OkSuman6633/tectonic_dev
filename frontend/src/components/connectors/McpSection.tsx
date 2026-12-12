import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Globe,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
  Unplug,
  Wrench,
} from 'lucide-react';
import { connectMcpServer, importMcpConfigJson, testMcpServer } from '../../services/connectorsApi';
import { useConnectorsStore } from '../../store/useConnectorsStore';
import type { McpServerSummary, McpToolInfo, McpTransport } from '../../types/connectors';
import { Button, Chip, ErrorNote, StatusPill } from '../platform/ui';

type KV = { key: string; value: string };

const TRANSPORT_META: Record<McpTransport, { label: string; short: string; icon: React.ComponentType<{ className?: string }> }> = {
  streamable_http: { label: 'Streamable HTTP', short: 'HTTP', icon: Globe },
  sse: { label: 'HTTP + SSE', short: 'SSE', icon: Server },
  stdio: { label: 'Local Stdio', short: 'STDIO', icon: Terminal },
};

const EXAMPLE_JSON = `{
  "mcpServers": {
    "example-http": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}`;

function kvListToRecord(rows: KV[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (k && r.value !== '') out[k] = r.value;
  }
  return out;
}

function McpServerCard({ server }: { server: McpServerSummary }) {
  const { toggleMcp, refreshMcp, disconnectMcp, reconnectMcp } = useConnectorsStore();
  const [expanded, setExpanded] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [editUrl, setEditUrl] = useState(server.url || '');
  const [editCommand, setEditCommand] = useState(server.command || '');
  const [editArgs, setEditArgs] = useState((server.args || []).join(' '));
  const [secretUpdates, setSecretUpdates] = useState<Record<string, string>>({});
  const [removedKeys, setRemovedKeys] = useState<string[]>([]);
  const [newKvRows, setNewKvRows] = useState<KV[]>([]);
  const [busy, setBusy] = useState<'toggle' | 'refresh' | 'disconnect' | 'reconnect' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const meta = TRANSPORT_META[server.transport] ?? TRANSPORT_META.streamable_http;
  const Icon = meta.icon;
  const ok = server.enabled && server.status === 'connected';
  const targetSummary =
    server.transport === 'stdio'
      ? `${server.command} ${server.args.join(' ')}`.trim()
      : server.url;
  const savedHints = server.transport === 'stdio' ? server.env_hints || {} : server.header_hints || {};
  const savedKeys = Object.keys(savedHints).filter((k) => !removedKeys.includes(k));

  const openReconnect = () => {
    setEditUrl(server.url || '');
    setEditCommand(server.command || '');
    setEditArgs((server.args || []).join(' '));
    setSecretUpdates({});
    setRemovedKeys([]);
    setNewKvRows([]);
    setErr(null);
    setReconnecting((v) => !v);
  };

  const handleReconnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('reconnect');
    setErr(null);
    try {
      const updatedSecrets: Record<string, string> = {};
      for (const [k, v] of Object.entries(secretUpdates)) {
        const cleanK = k.trim();
        if (cleanK && v !== '') updatedSecrets[cleanK] = v;
      }
      for (const row of newKvRows) {
        const cleanK = row.key.trim();
        if (cleanK && row.value !== '') {
          updatedSecrets[cleanK] =
            server.transport !== 'stdio' &&
            cleanK.toLowerCase() === 'authorization' &&
            !row.value.trim().toLowerCase().startsWith('bearer ')
              ? `Bearer ${row.value.trim()}`
              : row.value;
        }
      }
      if (server.transport !== 'stdio' && updatedSecrets.Authorization && !updatedSecrets.Authorization.toLowerCase().startsWith('bearer ')) {
        updatedSecrets.Authorization = `Bearer ${updatedSecrets.Authorization.trim()}`;
      }

      const payload: Parameters<typeof reconnectMcp>[1] = {
        enabled: true,
        merge_secrets: true,
      };
      if (server.transport === 'stdio') {
        payload.command = editCommand.trim();
        payload.args = editArgs.trim().split(/\s+/).filter(Boolean);
        if (Object.keys(updatedSecrets).length > 0) payload.env = updatedSecrets;
        if (removedKeys.length > 0) payload.remove_env_keys = removedKeys;
      } else {
        payload.url = editUrl.trim();
        if (Object.keys(updatedSecrets).length > 0) payload.headers = updatedSecrets;
        if (removedKeys.length > 0) payload.remove_header_keys = removedKeys;
      }

      await reconnectMcp(server.id, payload);
      setSecretUpdates({});
      setRemovedKeys([]);
      setNewKvRows([]);
      setReconnecting(false);
    } catch (e: any) {
      setErr(e?.message || 'Reconnect failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-xl border border-studio-border bg-black/20 p-3">
      <div className="flex flex-wrap items-start gap-2.5">
        <div
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
            !server.enabled
              ? 'bg-white/[0.06] text-slate-400'
              : ok
              ? 'bg-emerald-500/15 text-emerald-300'
              : 'bg-rose-500/15 text-rose-300'
          }`}
        >
          <Icon className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12.5px] font-semibold text-[var(--studio-text)]">{server.name}</span>
            <Chip tone="cyan">{meta.short}</Chip>
            <StatusPill
              status={!server.enabled ? 'warn' : ok ? 'good' : 'bad'}
              label={!server.enabled ? 'Paused' : ok ? 'Connected' : 'Error'}
            />
            {server.tool_prefix && <Chip tone="violet">{server.tool_prefix}_*</Chip>}
          </div>
          <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--studio-text-muted)]" title={targetSummary}>
            {targetSummary}
          </div>
          {(Object.keys(server.header_hints || {}).length > 0 || Object.keys(server.env_hints || {}).length > 0) && (
            <div className="mt-1 flex flex-wrap gap-1">
              {Object.entries(server.header_hints || {}).map(([k, v]) => (
                <span key={k} className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9.5px] text-slate-400">
                  {k}: {v}
                </span>
              ))}
              {Object.entries(server.env_hints || {}).map(([k, v]) => (
                <span key={k} className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9.5px] text-slate-400">
                  {k}={v}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant={server.status === 'error' ? 'primary' : 'default'}
            disabled={!!busy}
            onClick={openReconnect}
            title="Update endpoint or re-enter credentials"
          >
            <KeyRound className="h-3 w-3" /> Reconnect
          </Button>
          <Button
            busy={busy === 'refresh'}
            disabled={!!busy}
            onClick={async () => {
              setBusy('refresh');
              setErr(null);
              try {
                await refreshMcp(server.id);
              } catch (e: any) {
                setErr(e?.message || 'Refresh failed');
              } finally {
                setBusy(null);
              }
            }}
            title="Test connection & refresh tools"
          >
            <RefreshCw className="h-3 w-3" />
          </Button>
          <Button
            busy={busy === 'toggle'}
            disabled={!!busy}
            onClick={async () => {
              setBusy('toggle');
              setErr(null);
              try {
                await toggleMcp(server.id, !server.enabled);
              } catch (e: any) {
                setErr(e?.message || 'Update failed');
              } finally {
                setBusy(null);
              }
            }}
            title={server.enabled ? 'Pause MCP server temporarily' : 'Enable MCP server'}
          >
            {server.enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          </Button>
          <Button
            variant="danger"
            busy={busy === 'disconnect'}
            disabled={!!busy}
            onClick={async () => {
              setBusy('disconnect');
              setErr(null);
              try {
                await disconnectMcp(server.id);
              } catch (e: any) {
                setErr(e?.message || 'Disconnect failed');
              } finally {
                setBusy(null);
              }
            }}
            title="Disconnect and remove this MCP server"
          >
            <Unplug className="h-3 w-3" /> Disconnect
          </Button>
        </div>
      </div>

      {server.last_error && (
        <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
          {server.last_error}
        </div>
      )}
      <ErrorNote error={err} />

      {reconnecting && (
        <form onSubmit={handleReconnect} className="mt-2.5 space-y-2.5 rounded-lg border border-sky-500/25 bg-black/30 p-2.5">
          <div className="text-[11px] font-medium text-sky-200">
            Reconnect {server.name} — enter new credentials only where needed (blank keeps saved secrets).
          </div>
          {server.transport === 'stdio' ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-[10.5px] text-[var(--studio-text-secondary)]">
                Command *
                <input
                  required
                  value={editCommand}
                  onChange={(e) => setEditCommand(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/10 bg-studio-surface px-2 py-1 font-mono text-[11px] text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </label>
              <label className="text-[10.5px] text-[var(--studio-text-secondary)]">
                Arguments
                <input
                  value={editArgs}
                  onChange={(e) => setEditArgs(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/10 bg-studio-surface px-2 py-1 font-mono text-[11px] text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </label>
            </div>
          ) : (
            <label className="block text-[10.5px] text-[var(--studio-text-secondary)]">
              MCP Endpoint URL *
              <input
                required
                value={editUrl}
                onChange={(e) => setEditUrl(e.target.value)}
                className="mt-1 w-full rounded-lg border border-white/10 bg-studio-surface px-2 py-1 font-mono text-[11px] text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </label>
          )}

          {savedKeys.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[10.5px] text-[var(--studio-text-secondary)]">
                Saved {server.transport === 'stdio' ? 'Environment Variables' : 'Headers'}
              </div>
              {savedKeys.map((k) => (
                <div key={k} className="flex items-center gap-1.5">
                  <span className="w-36 shrink-0 truncate rounded border border-white/10 bg-white/[0.04] px-2 py-1 font-mono text-[10.5px] text-slate-300" title={k}>
                    {k}
                  </span>
                  <input
                    type="password"
                    value={secretUpdates[k] ?? ''}
                    onChange={(e) => setSecretUpdates((prev) => ({ ...prev, [k]: e.target.value }))}
                    placeholder={`Saved (${savedHints[k]}) — blank keeps current`}
                    autoComplete="new-password"
                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-studio-surface px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setRemovedKeys((prev) => [...prev, k])}
                    className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
                    title={`Remove ${k}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px] text-[var(--studio-text-secondary)]">
              <span>{server.transport === 'stdio' ? 'Add Environment Variable' : 'Add Header / Bearer Token'}</span>
              <button
                type="button"
                onClick={() => setNewKvRows((prev) => [...prev, { key: '', value: '' }])}
                className="text-[10.5px] text-sky-300 hover:text-sky-200"
              >
                + Add {server.transport === 'stdio' ? 'Env Var' : 'Header'}
              </button>
            </div>
            {newKvRows.map((row, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <input
                  value={row.key}
                  onChange={(e) => setNewKvRows((prev) => prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)))}
                  placeholder={server.transport === 'stdio' ? 'API_KEY' : 'Authorization'}
                  className="w-36 shrink-0 rounded-lg border border-white/10 bg-studio-surface px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
                <input
                  type="password"
                  value={row.value}
                  onChange={(e) => setNewKvRows((prev) => prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))}
                  placeholder="Secret value"
                  autoComplete="new-password"
                  className="min-w-0 flex-1 rounded-lg border border-white/10 bg-studio-surface px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setNewKvRows((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
                  title="Remove row"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2">
            <Button disabled={busy === 'reconnect'} onClick={() => setReconnecting(false)}>Cancel</Button>
            <Button type="submit" variant="primary" busy={busy === 'reconnect'} disabled={!!busy}>
              Save &amp; Reconnect
            </Button>
          </div>
        </form>
      )}

      <div className="mt-2">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-1 text-[11px] font-medium text-sky-300 hover:text-sky-200"
        >
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <Wrench className="h-3 w-3" />
          {server.tool_count} tool{server.tool_count === 1 ? '' : 's'} available to agents
        </button>

        {expanded && (
          <div className="mt-2 max-h-44 space-y-1 overflow-y-auto rounded-lg border border-white/10 bg-black/25 p-2">
            {server.tools.length === 0 ? (
              <div className="text-[11px] text-slate-400">No tools advertised by this MCP server yet. Click Refresh to re-probe.</div>
            ) : (
              server.tools.map((t) => (
                <div key={t.name} className="rounded border border-white/[0.06] bg-white/[0.02] px-2 py-1">
                  <div className="font-mono text-[11px] text-cyan-300">
                    {server.tool_prefix ? `${server.tool_prefix}_${t.name}` : t.name}
                  </div>
                  {t.description && <div className="text-[10.5px] text-slate-400">{t.description}</div>}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export const McpSection: React.FC = () => {
  const { mcpServers, load } = useConnectorsStore();
  const [mode, setMode] = useState<'none' | 'form' | 'json'>('none');

  // Form fields
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<McpTransport>('streamable_http');
  const [url, setUrl] = useState('');
  const [bearerToken, setBearerToken] = useState('');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [kvRows, setKvRows] = useState<KV[]>([]);
  const [jsonText, setJsonText] = useState(EXAMPLE_JSON);

  const [busy, setBusy] = useState<'test' | 'save' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probeTools, setProbeTools] = useState<McpToolInfo[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const inputClass =
    'mt-1 w-full rounded-lg border border-white/10 bg-studio-surface px-2.5 py-1.5 text-[11.5px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none';

  const buildPayload = () => {
    const kv = kvListToRecord(kvRows);
    const parsedArgs = argsText
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (transport === 'stdio') {
      return {
        name: name.trim(),
        transport,
        command: command.trim(),
        args: parsedArgs,
        env: kv,
      };
    }
    const headers = { ...kv };
    const hasAuthHeader = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
    if (bearerToken.trim() && !hasAuthHeader) {
      headers.Authorization = bearerToken.trim().toLowerCase().startsWith('bearer ')
        ? bearerToken.trim()
        : `Bearer ${bearerToken.trim()}`;
    }
    return {
      name: name.trim(),
      transport,
      url: url.trim(),
      headers,
    };
  };

  const resetForm = () => {
    setName('');
    setUrl('');
    setBearerToken('');
    setCommand('');
    setArgsText('');
    setKvRows([]);
    setProbeTools(null);
    setError(null);
  };

  const handleTest = async () => {
    setBusy('test');
    setError(null);
    setNotice(null);
    setProbeTools(null);
    try {
      const payload = buildPayload();
      const res = await testMcpServer(payload);
      setProbeTools(res.tools);
      setNotice(`Handshake succeeded (${res.transport}): discovered ${res.tool_count} tool(s).`);
    } catch (e: any) {
      setError(e?.message || 'Connection test failed');
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const srv = await connectMcpServer(buildPayload());
      resetForm();
      setMode('none');
      setNotice(`Connected "${srv.name}" (${srv.tool_count} tool(s)). Saved persistently until you disconnect.`);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Could not connect MCP server');
    } finally {
      setBusy(null);
    }
  };

  const handleImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('import');
    setError(null);
    setNotice(null);
    try {
      const res = await importMcpConfigJson(jsonText);
      const count = res.servers?.length ?? 0;
      const errMsg = res.errors?.length ? ` (${res.errors.length} skipped: ${res.errors[0].message})` : '';
      setNotice(`Connected ${count} MCP server(s)${errMsg}.`);
      if (count > 0 && (!res.errors || res.errors.length === 0)) setMode('none');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Could not import MCP JSON config');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-cyan-500/25 bg-cyan-500/[0.04] p-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-semibold text-[var(--studio-text)]">MCP Servers (Model Context Protocol)</h3>
            <Chip tone="cyan">{mcpServers.filter((s) => s.enabled && s.status === 'connected').length} active</Chip>
          </div>
          <p className="text-[11.5px] leading-snug text-[var(--studio-text-secondary)]">
            Connect any number of remote HTTP/SSE or local Stdio MCP servers. Connections persist across restarts and
            work automatically inside Agent Builder and all generated agents until you disconnect.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant={mode === 'json' ? 'primary' : 'default'}
            onClick={() => {
              setMode(mode === 'json' ? 'none' : 'json');
              setError(null);
              setNotice(null);
            }}
          >
            <Code2 className="h-3 w-3" /> Paste JSON
          </Button>
          <Button
            variant={mode === 'form' ? 'default' : 'primary'}
            onClick={() => {
              setMode(mode === 'form' ? 'none' : 'form');
              setError(null);
              setNotice(null);
            }}
          >
            <Plus className="h-3 w-3" /> Add MCP Server
          </Button>
        </div>
      </header>

      {notice && !error && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-200">
          {notice}
        </div>
      )}
      <ErrorNote error={error} />

      {mode === 'form' && (
        <form onSubmit={handleSave} className="space-y-3 rounded-xl border border-studio-border bg-studio-card p-3">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="text-[11px] font-medium text-[var(--studio-text-secondary)]">
              Server Name *
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. GitHub, Context7, Local Files"
                className={inputClass}
              />
            </label>
            <div className="text-[11px] font-medium text-[var(--studio-text-secondary)]">
              Transport
              <div className="mt-1 grid grid-cols-3 gap-1">
                {(['streamable_http', 'sse', 'stdio'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setTransport(t);
                      setProbeTools(null);
                      setError(null);
                    }}
                    className={`rounded-lg border px-2 py-1.5 text-[10.5px] font-medium transition-colors ${
                      transport === t
                        ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                        : 'border-white/10 bg-white/[0.03] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {TRANSPORT_META[t].short}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {transport !== 'stdio' ? (
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="text-[11px] font-medium text-[var(--studio-text-secondary)]">
                MCP Endpoint URL *
                <input
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={transport === 'sse' ? 'http://localhost:8000/sse' : 'https://mcp.example.com/mcp'}
                  className={`${inputClass} font-mono`}
                />
              </label>
              <label className="text-[11px] font-medium text-[var(--studio-text-secondary)]">
                Bearer Token / API Key (optional)
                <input
                  type="password"
                  value={bearerToken}
                  onChange={(e) => setBearerToken(e.target.value)}
                  placeholder="Optional Authorization token (encrypted at rest)"
                  className={`${inputClass} font-mono`}
                />
              </label>
            </div>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="text-[11px] font-medium text-[var(--studio-text-secondary)]">
                Command *
                <input
                  required
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx, uvx, python, or executable path"
                  className={`${inputClass} font-mono`}
                />
              </label>
              <label className="text-[11px] font-medium text-[var(--studio-text-secondary)]">
                Arguments
                <input
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder="-y @modelcontextprotocol/server-memory"
                  className={`${inputClass} font-mono`}
                />
              </label>
            </div>
          )}

          {/* Optional custom headers or env vars */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--studio-text-secondary)]">
              <span>{transport === 'stdio' ? 'Environment Variables (optional, encrypted)' : 'Custom HTTP Headers (optional, encrypted)'}</span>
              <button
                type="button"
                onClick={() => setKvRows((prev) => [...prev, { key: '', value: '' }])}
                className="text-[11px] text-sky-300 hover:text-sky-200"
              >
                + Add {transport === 'stdio' ? 'Env Var' : 'Header'}
              </button>
            </div>
            {kvRows.map((row, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <input
                  value={row.key}
                  onChange={(e) =>
                    setKvRows((prev) => prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)))
                  }
                  placeholder={transport === 'stdio' ? 'API_KEY' : 'X-API-Key'}
                  className={`${inputClass} mt-0 font-mono`}
                />
                <input
                  type="password"
                  value={row.value}
                  onChange={(e) =>
                    setKvRows((prev) => prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))
                  }
                  placeholder="Secret value"
                  className={`${inputClass} mt-0 font-mono`}
                />
                <button
                  type="button"
                  onClick={() => setKvRows((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15"
                  title="Remove row"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          {probeTools && (
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-2">
              <div className="text-[11px] font-semibold text-emerald-300">
                Discovered {probeTools.length} tool(s):
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {probeTools.map((t) => (
                  <Chip key={t.name} tone="cyan">{t.name}</Chip>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button onClick={() => { setMode('none'); setError(null); }}>Cancel</Button>
            <Button busy={busy === 'test'} disabled={!!busy} onClick={handleTest}>
              Test Connection
            </Button>
            <Button type="submit" variant="primary" busy={busy === 'save'} disabled={!!busy || !name.trim()}>
              Connect &amp; Save
            </Button>
          </div>
        </form>
      )}

      {mode === 'json' && (
        <form onSubmit={handleImportJson} className="space-y-2.5 rounded-xl border border-studio-border bg-studio-card p-3">
          <div className="text-[11px] text-[var(--studio-text-secondary)]">
            Paste any Claude Desktop / Claude Code / VS Code <code className="font-mono text-sky-300">mcpServers</code> JSON config:
          </div>
          <textarea
            rows={7}
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            className="w-full rounded-lg border border-white/10 bg-black/40 p-2.5 font-mono text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setMode('none')}>Cancel</Button>
            <Button type="submit" variant="primary" busy={busy === 'import'} disabled={!!busy || !jsonText.trim()}>
              Import &amp; Connect All
            </Button>
          </div>
        </form>
      )}

      {mcpServers.length === 0 ? (
        mode === 'none' && (
          <div className="rounded-lg border border-dashed border-white/15 px-3 py-4 text-center text-[11.5px] text-[var(--studio-text-secondary)]">
            No MCP servers connected yet. Add any HTTP, SSE, or Stdio MCP server to give Tectonic agents live external tools.
          </div>
        )
      ) : (
        <div className="space-y-2">
          {mcpServers.map((srv) => (
            <McpServerCard key={srv.id} server={srv} />
          ))}
        </div>
      )}
    </section>
  );
};
