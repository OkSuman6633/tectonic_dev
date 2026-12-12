import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Building2, Check, Eye, EyeOff, KeyRound, Loader2, Lock, MessageSquareQuote, Save, Server, Shield, Sparkles, Trash2, UserPlus, UserRound, Users, X } from 'lucide-react';
import { api } from '../../services/api';
import { useAgentStudioStore } from '../../store/useAgentStudioStore';
import { useIsLightTheme } from '../../hooks/useIsLightTheme';
import type { BuilderModelOption, ModelMode, OrgMember, OrgPolicy, StudioSettings, TonePreset } from '../../types/agent';

const PROVIDERS = {
  anthropic: { title: 'Claude · Anthropic', name: 'Anthropic', accent: 'text-orange-300', accentLight: 'text-orange-700', accentDark: 'text-orange-300', ring: 'border-orange-400 bg-orange-500/15 text-orange-100' },
  google: { title: 'Gemini · Google', name: 'Google', accent: 'text-sky-300', accentLight: 'text-sky-700', accentDark: 'text-sky-300', ring: 'border-sky-400 bg-sky-500/15 text-sky-100' },
} as const;
type Provider = keyof typeof PROVIDERS;

const isClaude = (model: string) => /^(claude-|anthropic\/)/i.test(model.trim());
const providerOf = (model: string): Provider => (isClaude(model) ? 'anthropic' : 'google');
const labelOf = (s: StudioSettings | null, model: string) => s?.catalogue.find((m) => m.id === model)?.label ?? model;

const KeyField: React.FC<{
  label: string; status: React.ReactNode; placeholder: string;
  value: string; onChange: (v: string) => void; help: React.ReactNode; locked?: boolean; isLight?: boolean;
}> = ({ label, status, placeholder, value, onChange, help, locked, isLight }) => {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label className="mb-1 flex items-center justify-between text-slate-300 font-medium">
        <span className="flex items-center gap-1.5 font-mono text-[11px]"><KeyRound className="h-3 w-3" />{label}</span>
        <span className="text-[10px] font-mono">{status}</span>
      </label>
      <div className="relative">
        <input
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={locked}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          className={`w-full rounded-lg border px-3 py-2 pr-9 font-mono text-xs leading-none focus:border-sky-500 focus:outline-none disabled:opacity-50 ${
            isLight
              ? 'border-slate-300/90 bg-white text-slate-800 placeholder:text-slate-400 shadow-inner'
              : 'border-white/10 bg-studio-surface text-slate-200 placeholder:text-slate-500'
          }`}
        />
        <button type="button" onClick={() => setShow(!show)} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300" title={show ? 'Hide' : 'Show'}>
          {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      </div>
      <p className="mt-1 text-[10px] text-slate-500">{help}</p>
    </div>
  );
};

/** Catalogue cards grouped by provider, plus a free-text model id. */
const ModelPicker: React.FC<{ catalogue: BuilderModelOption[]; model: string; onChange: (m: string) => void; isLight?: boolean }> = ({ catalogue, model, onChange, isLight }) => {
  const groups = useMemo(
    () => (['anthropic', 'google'] as const).map((p) => ({ provider: p, models: catalogue.filter((m) => m.provider === p) })),
    [catalogue],
  );
  const known = catalogue.some((m) => m.id === model);
  return (
    <>
      {groups.map(({ provider, models }) => models.length > 0 && (
        <div key={provider}>
          <div className={`mb-1.5 text-[11px] font-semibold ${isLight ? PROVIDERS[provider].accentLight : PROVIDERS[provider].accentDark}`}>{PROVIDERS[provider].title}</div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {models.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onChange(m.id)}
                className={`rounded-lg border p-2 text-left transition-all ${model === m.id ? PROVIDERS[m.provider].ring : 'border-white/5 bg-studio-surface text-slate-300 hover:bg-white/5'}`}
                title={m.description}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold">{m.label}</span>
                  <span className="shrink-0 rounded bg-white/10 px-1 text-[9px] uppercase text-slate-400">{m.tag}</span>
                </div>
                <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-slate-400">{m.description}</div>
              </button>
            ))}
          </div>
        </div>
      ))}
      <div>
        <label className="mb-1 block text-[11px] text-slate-400">Or type any model id</label>
        <input
          type="text"
          value={model}
          onChange={(e) => onChange(e.target.value)}
          placeholder="claude-opus-5-5 or gemini-2.5-pro"
          spellCheck={false}
          className={`w-full rounded-lg border px-3 py-2 font-mono text-xs leading-none focus:border-sky-500 focus:outline-none ${
            isLight
              ? 'border-slate-300/90 bg-white text-slate-800 placeholder:text-slate-400 shadow-inner'
              : 'border-white/10 bg-studio-surface text-slate-200 placeholder:text-slate-500'
          }`}
        />
        {!known && model.trim() && (
          <p className="mt-1 text-[10px] text-slate-500">Custom model · provider: {PROVIDERS[providerOf(model)].name}</p>
        )}
      </div>
    </>
  );
};

const ErrorBox: React.FC<{ message: string; isLight?: boolean }> = ({ message, isLight }) => (
  <div className={`flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-[11px] ${isLight ? 'text-rose-700' : 'text-rose-200'}`}>
    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
    <span>{message}</span>
  </div>
);

/**
 * The model the Agent Builder runs on for this user: the platform default, or their own custom override
 * (any Claude or Gemini model, optionally with their own API key). The toggle switches between the two
 * without losing the saved override; saving a new override replaces the previous one.
 */
export const ModelSettingsModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { studioSettings: s, loadStudioSettings, saveStudioSettings, saveCustomModel, setModelMode, clearCustomModel } = useAgentStudioStore();
  const isLight = useIsLightTheme();
  const mode: ModelMode = s?.mode ?? 'default';
  const [view, setView] = useState<ModelMode>(mode);
  const [section, setSection] = useState<'models' | 'org'>('models');
  const [busy, setBusy] = useState<string>('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  // Organization tone, policy & RBAC state
  const [orgPolicy, setOrgPolicy] = useState<OrgPolicy | null>(s?.org_policy ?? null);
  const [tonePresets, setTonePresets] = useState<TonePreset[]>([]);
  const [canEditOrg, setCanEditOrg] = useState(false);
  const [callerRole, setCallerRole] = useState<'super_admin' | 'org_admin' | 'employee'>('employee');
  const [tonePreset, setTonePreset] = useState('professional');
  const [toneInstructions, setToneInstructions] = useState('');
  const [enforceTone, setEnforceTone] = useState(false);
  const [orgDefaultMode, setOrgDefaultMode] = useState<'default' | 'tectonic_chosen'>('default');
  const [allowUserOverride, setAllowUserOverride] = useState(true);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'employee' | 'org_admin'>('employee');

  // Custom override form
  const [customModel, setCustomModel] = useState(s?.custom?.model ?? 'claude-opus-5-5');
  const [customKey, setCustomKey] = useState('');
  // Platform default form (admin on a local server only)
  const [defaultModel, setDefaultModel] = useState(s?.default_model ?? s?.model ?? 'gemini-3.6-flash');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [googleKey, setGoogleKey] = useState('');

  const loadOrgData = useCallback(async () => {
    try {
      const orgRes = await api.getOrgSettings();
      setOrgPolicy(orgRes.policy);
      setTonePresets(orgRes.presets || []);
      setCanEditOrg(!!orgRes.can_edit);
      setCallerRole(orgRes.role);
      setTonePreset(orgRes.policy.tone_preset || 'professional');
      setToneInstructions(orgRes.policy.tone_instructions || '');
      setEnforceTone(!!orgRes.policy.enforce_tone);
      setOrgDefaultMode(orgRes.policy.default_model_mode || 'default');
      setAllowUserOverride(orgRes.policy.allow_user_model_override !== false);
      if (orgRes.can_edit) {
        const memRes = await api.getOrgMembers().catch(() => null);
        if (memRes?.members) setMembers(memRes.members);
      }
    } catch {
      // Unauthenticated or standalone local mode falls back gracefully.
    }
  }, []);

  useEffect(() => {
    loadStudioSettings();
    loadOrgData();
  }, [loadStudioSettings, loadOrgData]);
  useEffect(() => {
    if (!s) return;
    setView(s.mode ?? 'default');
    if (s.custom?.model) setCustomModel(s.custom.model);
    if (s.default_model) setDefaultModel(s.default_model);
  }, [s?.mode, s?.custom?.model, s?.default_model]); // eslint-disable-line react-hooks/exhaustive-deps

  const catalogue = s?.catalogue ?? [];
  const run = async (what: string, action: () => Promise<StudioSettings>, done: (r: StudioSettings) => string) => {
    setBusy(what);
    setError('');
    setNotice('');
    try {
      const result = await action();
      setNotice(done(result));
      return result;
    } catch (err: any) {
      setError(err.message || 'The request failed.');
      return null;
    } finally {
      setBusy('');
    }
  };

  // --- the toggle -----------------------------------------------------------------------------------
  const choose = async (next: ModelMode) => {
    setConfirmClear(false);
    setView(next);
    if (next === mode) return;
    if (next === 'default') {
      await run('mode', () => setModelMode('default'), (r) => `Switched to Tectonic default: ${labelOf(r, r.registry_default_model ?? r.model)}.`);
    } else if (next === 'tectonic_chosen') {
      await run('mode', () => setModelMode('tectonic_chosen'), () => 'Tectonic chosen enabled: the best allowed model is selected automatically per task.');
    } else if (s?.custom) {
      const r = await run('mode', () => setModelMode('custom'), (r) => `Switched to your user-chosen model: ${labelOf(r, r.model)}.`);
      if (!r) setView('custom'); // stay on the form so the user can fix the override (e.g. re-enter a key)
    }
    // No saved user model yet: show the User chosen form; saving it activates it.
  };

  // --- custom override ------------------------------------------------------------------------------
  const customProvider = providerOf(customModel);
  const platformHasKey = customProvider === 'anthropic' ? !!s?.has_anthropic_key : !!s?.has_google_key;
  const savedKeyUsable = !!(s?.custom?.has_own_key && s.custom.key_readable && s.custom.provider === customProvider);
  const keyRequired = !savedKeyUsable && !platformHasKey && !customKey.trim();

  const saveCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run('custom', () => saveCustomModel(customModel.trim(), customKey.trim() || undefined),
      (r) => `Saved. Running on user-chosen model ${labelOf(r, r.model)} (${r.active_key_source === 'user' ? 'your key' : "Tectonic's key"}).`);
    if (r) setCustomKey('');
  };

  const clearCustom = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    const r = await run('clear', () => clearCustomModel(), (r) => `User model removed. Switched to Tectonic default (${labelOf(r, r.model)}).`);
    if (r) setView('default');
  };

  // --- Tectonic default (admin on a local server) --------------------------------------------------
  const defaultClaude = isClaude(defaultModel);
  const defaultNeedsKey = defaultClaude ? !s?.has_anthropic_key && !anthropicKey.trim() : !s?.has_google_key && !googleKey.trim();
  const saveDefault = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run('default', () => saveStudioSettings(defaultModel.trim(), { anthropicApiKey: anthropicKey.trim(), googleApiKey: googleKey.trim() }),
      (r) => `Tectonic default is now ${labelOf(r, r.default_model ?? r.model)}.`);
    if (r) {
      setAnthropicKey('');
      setGoogleKey('');
    }
  };

  const saveOrgPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('org_policy');
    setError('');
    setNotice('');
    try {
      const res = await api.updateOrgSettings({
        tone_preset: tonePreset,
        tone_instructions: toneInstructions,
        enforce_tone: enforceTone,
        default_model_mode: orgDefaultMode,
        allow_user_model_override: allowUserOverride,
      });
      setOrgPolicy(res.policy);
      setNotice(
        `Saved policy for ${res.policy.org_name}: tone ${res.policy.enforce_tone ? `enforced (${res.policy.tone_preset})` : 'optional'}.`
      );
      await loadStudioSettings();
    } catch (err: any) {
      setError(err.message || 'Failed to save organization policy.');
    } finally {
      setBusy('');
    }
  };

  const addOrgMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim() || newPassword.length < 8) {
      setError('Username and an 8+ character password are required.');
      return;
    }
    setBusy('add_member');
    setError('');
    setNotice('');
    try {
      const res = await api.createOrgMember({
        username: newUsername.trim(),
        password: newPassword,
        email: newEmail.trim() || undefined,
        role: newRole,
      });
      setMembers((prev) => [...prev, res.member]);
      setNewUsername('');
      setNewEmail('');
      setNewPassword('');
      setNewRole('employee');
      setNotice(`Added ${res.member.username} (${res.member.rbac_role === 'org_admin' ? 'Org Admin' : 'Employee'}).`);
    } catch (err: any) {
      setError(err.message || 'Failed to add team member.');
    } finally {
      setBusy('');
    }
  };

  const patchMember = async (memberId: string, update: { role?: 'employee' | 'org_admin'; status?: 'active' | 'disabled' }) => {
    setBusy(`member_${memberId}`);
    setError('');
    setNotice('');
    try {
      const res = await api.updateOrgMember(memberId, update);
      setMembers((prev) => prev.map((m) => (m.id === memberId ? res.member : m)));
      setNotice(`Updated ${res.member.username}.`);
    } catch (err: any) {
      setError(err.message || 'Failed to update team member.');
    } finally {
      setBusy('');
    }
  };

  const tab = (value: ModelMode, icon: React.ReactNode, title: string, sub: string) => {
    const active = mode === value;
    const shown = view === value;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={active}
        disabled={!!busy || (value === 'custom' && s?.can_customize === false)}
        onClick={() => choose(value)}
        className={`flex flex-1 items-start gap-2 rounded-lg px-3 py-2 text-left transition-all disabled:opacity-50 ${shown ? 'bg-white/10 ring-1 ring-sky-400/60' : 'hover:bg-white/5'}`}
      >
        <span className="mt-0.5">{icon}</span>
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            {title}
            {active && <span className="rounded bg-emerald-500/20 px-1 text-[9px] uppercase text-emerald-300">Active</span>}
          </span>
          <span className="block truncate text-[10px] text-slate-400">{sub}</span>
        </span>
      </button>
    );
  };

  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center p-3 backdrop-blur-md sm:p-5 ${isLight ? 'bg-slate-900/35' : 'bg-black/75'}`}>
      <div
        className={`key-settings-in max-h-[94dvh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-[24px] border p-4 sm:space-y-5 sm:p-6 ${
          isLight
            ? 'border-emerald-600/20 bg-[linear-gradient(145deg,rgba(255,255,255,0.98),rgba(246,249,252,0.98)_52%,rgba(240,252,248,0.98))] shadow-[0_32px_80px_-24px_rgba(15,23,42,0.22),0_0_50px_-28px_rgba(16,185,129,0.25)]'
            : 'border-emerald-300/15 bg-[linear-gradient(145deg,rgba(24,30,34,0.98),rgba(17,19,28,0.98)_52%,rgba(17,25,26,0.98))] shadow-[0_32px_100px_-28px_rgba(0,0,0,0.9),0_0_60px_-32px_rgba(52,211,153,0.5)]'
        }`}
      >
        <div
          className={`relative isolate overflow-hidden rounded-[20px] border p-4 sm:p-5 ${
            isLight
              ? 'border-emerald-600/20 bg-[linear-gradient(115deg,rgba(16,185,129,0.12),rgba(255,255,255,0.85)_52%,rgba(6,184,230,0.09))]'
              : 'border-emerald-200/15 bg-[linear-gradient(115deg,rgba(52,211,153,0.11),rgba(255,255,255,0.035)_52%,rgba(45,212,255,0.08))]'
          }`}
        >
          <div aria-hidden="true" className={`pointer-events-none absolute -right-10 -top-20 h-52 w-52 rounded-full blur-3xl ${isLight ? 'bg-emerald-400/20' : 'bg-emerald-300/10'}`} />
          <div className="relative flex items-start gap-4 sm:gap-5">
            <div className="key-logo-float relative mt-0.5 h-[80px] w-[80px] shrink-0 sm:h-[92px] sm:w-[92px]">
              <span aria-hidden="true" className={`key-logo-halo absolute -inset-3 rounded-[28px] blur-xl ${isLight ? 'bg-emerald-400/25' : 'bg-emerald-300/20'}`} />
              <img
                src="/tectonic-key-shield.png"
                alt="Green shield with a silver key"
                className="absolute left-1/2 top-1/2 h-[180px] w-[180px] max-w-none -translate-x-1/2 -translate-y-1/2 object-contain drop-shadow-[0_12px_24px_rgba(16,185,129,0.42)] sm:h-[200px] sm:w-[200px]"
              />
            </div>
            <div>
              <h3 className="typo-panel-heading text-slate-100">Builder model</h3>
              <span className="font-mono text-[10px] text-sky-400">
                Now: {s
                  ? mode === 'tectonic_chosen'
                    ? `Tectonic chosen (Auto · fallback ${labelOf(s, s.registry_default_model ?? s.model)})`
                    : `${labelOf(s, s.model)} · ${mode === 'custom' ? 'User chosen' : 'Tectonic default'}`
                  : 'loading…'}
              </span>
            </div>
          </div>
          <button onClick={onClose} title="Close" className="absolute right-3 top-3 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-white"><X className="h-4 w-4" /></button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-white/10 bg-white/[0.04] p-1">
            <button
              type="button"
              onClick={() => { setSection('models'); setError(''); setNotice(''); }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${section === 'models' ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/40' : 'text-slate-400 hover:text-slate-200'}`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Models &amp; Routing
            </button>
            <button
              type="button"
              onClick={() => { setSection('org'); setError(''); setNotice(''); }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${section === 'org' ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40' : 'text-slate-400 hover:text-slate-200'}`}
            >
              <Building2 className="h-3.5 w-3.5" />
              Org Tone &amp; RBAC
            </button>
          </div>
          {orgPolicy && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 font-medium text-slate-300">
                Org: {orgPolicy.org_name}
              </span>
              <span className={`rounded-md px-2 py-1 font-semibold uppercase ${callerRole !== 'employee' ? 'bg-sky-500/20 text-sky-200' : 'bg-white/10 text-slate-300'}`}>
                {callerRole === 'super_admin' ? 'Super Admin' : callerRole === 'org_admin' ? 'Org Admin' : 'Employee'}
              </span>
            </div>
          )}
        </div>

        {section === 'org' ? (
          <div className="space-y-4 text-xs">
            {canEditOrg ? (
              <>
                <form onSubmit={saveOrgPolicy} className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.025] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-slate-100">
                      <MessageSquareQuote className="h-4 w-4 text-emerald-300" />
                      Organization Communication Tone
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-200">
                      <input
                        type="checkbox"
                        checked={enforceTone}
                        onChange={(e) => setEnforceTone(e.target.checked)}
                        className="h-3.5 w-3.5 accent-emerald-400"
                      />
                      <span>Enforce across all employees &amp; agents</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {tonePresets.map((preset) => {
                      const active = tonePreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setTonePreset(preset.id)}
                          className={`rounded-lg border p-2 text-left transition-all ${active ? 'border-emerald-400/70 bg-emerald-500/15 text-emerald-100' : 'border-white/10 bg-white/[0.02] text-slate-300 hover:bg-white/[0.05]'}`}
                        >
                          <div className="font-semibold text-[11px]">{preset.label}</div>
                          <div className="mt-0.5 line-clamp-2 text-[10px] text-slate-400">{preset.description}</div>
                        </button>
                      );
                    })}
                  </div>

                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-slate-300">
                      Additional Brand / Tone Instructions (applied to every run in {orgPolicy?.org_name ?? 'this org'})
                    </span>
                    <textarea
                      rows={3}
                      maxLength={2000}
                      value={toneInstructions}
                      onChange={(e) => setToneInstructions(e.target.value)}
                      placeholder="e.g., Always address customers politely as partners, avoid jargon, and include next-step bullets."
                      className={`w-full rounded-lg border px-3 py-2 text-xs focus:border-emerald-400 focus:outline-none ${isLight ? 'border-slate-300 bg-white text-slate-800' : 'border-white/10 bg-studio-surface text-slate-200'}`}
                    />
                  </label>

                  <div className="grid grid-cols-1 gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-2.5 sm:grid-cols-2">
                    <label className="block">
                      <span className="mb-1 block text-[10px] font-medium text-slate-400">Default Org Model Strategy</span>
                      <select
                        value={orgDefaultMode}
                        onChange={(e) => setOrgDefaultMode(e.target.value as 'default' | 'tectonic_chosen')}
                        className={`w-full rounded-lg border px-2.5 py-1.5 text-xs ${isLight ? 'border-slate-300 bg-white text-slate-800' : 'border-white/10 bg-studio-surface text-slate-200'}`}
                      >
                        <option value="default">Tectonic default (static)</option>
                        <option value="tectonic_chosen">Tectonic chosen (auto-route by task)</option>
                      </select>
                    </label>
                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-white/10 px-2.5 py-1.5 text-[11px] text-slate-200">
                      <span>Allow employees personal BYOK override</span>
                      <input
                        type="checkbox"
                        checked={allowUserOverride}
                        onChange={(e) => setAllowUserOverride(e.target.checked)}
                        className="h-3.5 w-3.5 accent-sky-400"
                      />
                    </label>
                  </div>

                  {error && <ErrorBox isLight={isLight} message={error} />}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={!!busy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-emerald-500 to-sky-500 px-4 py-1.5 text-xs font-semibold text-white shadow-md hover:from-emerald-400 hover:to-sky-400 disabled:opacity-50"
                    >
                      {busy === 'org_policy' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      Save Organization Policy
                    </button>
                  </div>
                </form>

                <div className="space-y-2.5 rounded-2xl border border-white/10 bg-white/[0.025] p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 font-semibold text-slate-100">
                      <Users className="h-4 w-4 text-sky-300" />
                      Organization Members &amp; Roles ({members.length})
                    </span>
                    <span className="text-[10px] text-slate-400">Scoped to {orgPolicy?.org_id}</span>
                  </div>

                  <form onSubmit={addOrgMember} className="grid grid-cols-1 gap-1.5 sm:grid-cols-5">
                    <input
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      placeholder="Username"
                      className={`rounded-lg border px-2.5 py-1.5 text-xs ${isLight ? 'border-slate-300 bg-white text-slate-800' : 'border-white/10 bg-studio-surface text-slate-200'}`}
                    />
                    <input
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder="Email (optional)"
                      className={`rounded-lg border px-2.5 py-1.5 text-xs ${isLight ? 'border-slate-300 bg-white text-slate-800' : 'border-white/10 bg-studio-surface text-slate-200'}`}
                    />
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Temp password (8+)"
                      className={`rounded-lg border px-2.5 py-1.5 text-xs ${isLight ? 'border-slate-300 bg-white text-slate-800' : 'border-white/10 bg-studio-surface text-slate-200'}`}
                    />
                    <select
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as 'employee' | 'org_admin')}
                      className={`rounded-lg border px-2 py-1.5 text-xs ${isLight ? 'border-slate-300 bg-white text-slate-800' : 'border-white/10 bg-studio-surface text-slate-200'}`}
                    >
                      <option value="employee">Employee</option>
                      <option value="org_admin">Org Admin</option>
                    </select>
                    <button
                      type="submit"
                      disabled={!!busy}
                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1.5 text-xs font-semibold text-sky-200 ring-1 ring-sky-400/40 hover:bg-sky-500/30 disabled:opacity-50"
                    >
                      {busy === 'add_member' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                      Add
                    </button>
                  </form>

                  <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                    {members.map((m) => (
                      <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 py-1.5">
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-200">{m.username}</div>
                          <div className="truncate font-mono text-[10px] text-slate-400">{m.email}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select
                            disabled={!!busy}
                            value={m.rbac_role === 'org_admin' || m.rbac_role === 'super_admin' ? 'org_admin' : 'employee'}
                            onChange={(e) => patchMember(m.id, { role: e.target.value as 'employee' | 'org_admin' })}
                            className="rounded border border-white/10 bg-studio-surface px-2 py-1 text-[11px] text-slate-200"
                          >
                            <option value="employee">Employee</option>
                            <option value="org_admin">Org Admin</option>
                          </select>
                          <button
                            type="button"
                            disabled={!!busy}
                            onClick={() => patchMember(m.id, { status: m.status === 'active' ? 'disabled' : 'active' })}
                            className={`rounded px-2 py-1 text-[10px] font-semibold ${m.status === 'active' ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25' : 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'}`}
                          >
                            {m.status === 'active' ? 'Active' : 'Disabled'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <div className="flex items-center gap-2 font-semibold text-slate-100">
                  <Shield className="h-4 w-4 text-emerald-300" />
                  Organization Policy ({orgPolicy?.org_name ?? 'Workspace'})
                </div>
                <p className="text-[11px] text-slate-300">
                  Communication tone:{' '}
                  <span className="font-semibold text-emerald-300">
                    {orgPolicy?.enforce_tone ? `${orgPolicy.tone_preset_label ?? orgPolicy.tone_preset} (Enforced by Org Admin)` : 'Not locked by organization'}
                  </span>
                </p>
                {orgPolicy?.enforce_tone && orgPolicy.effective_prompt_preview && (
                  <pre className="whitespace-pre-wrap rounded-xl border border-white/10 bg-black/30 p-3 font-mono text-[11px] text-slate-300">
                    {orgPolicy.effective_prompt_preview}
                  </pre>
                )}
                {orgPolicy && !orgPolicy.allow_user_model_override && (
                  <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                    <Lock className="h-3.5 w-3.5 shrink-0" />
                    <span>Model overrides are locked by your organization administrator.</span>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end border-t border-white/10 pt-3">
              <button type="button" onClick={onClose} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:bg-white/10">
                Close
              </button>
            </div>
          </div>
        ) : (
        <>
        <p className="text-xs leading-relaxed text-slate-300">
          Choose how your Builder, specialists, and generated agents pick their LLM: static{' '}
          <span className="font-semibold text-slate-100">Tectonic default</span>, automatic{' '}
          <span className="font-semibold text-slate-100">Tectonic chosen</span> per-task routing, or your{' '}
          <span className="font-semibold text-slate-100">User chosen</span> model.
        </p>

        <div role="radiogroup" aria-label="Model source" className="grid grid-cols-1 gap-1 rounded-xl border border-white/10 bg-studio-surface p-1 sm:grid-cols-3">
          {tab('default', <Server className="h-3.5 w-3.5 text-sky-300" />, 'Tectonic default', s ? labelOf(s, s.registry_default_model ?? s.default_model ?? s.model) : '…')}
          {tab('tectonic_chosen', <Sparkles className="h-3.5 w-3.5 text-amber-300" />, 'Tectonic chosen', 'Auto-route per task')}
          {tab('custom', <UserRound className="h-3.5 w-3.5 text-orange-300" />, 'User chosen',
            s?.can_customize === false
              ? (orgPolicy && !orgPolicy.allow_user_model_override ? 'Locked by Org Admin' : 'Sign in to choose')
              : s?.custom ? labelOf(s, s.custom.model) : 'Pick your own model')}
        </div>

        {s && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3 py-2 text-[11px]">
            <span className="text-slate-300">
              {mode === 'tectonic_chosen' ? (
                <>Auto-routing from <span className="font-semibold text-amber-200">{s.allowed_models?.length ?? 1} allowed models</span></>
              ) : (
                <>Running on <span className="font-semibold text-slate-100">{labelOf(s, s.model)}</span></>
              )}
            </span>
            <span className="flex items-center gap-1.5 font-mono text-emerald-300" title="First characters of the API key the running Builder actually sends">
              <KeyRound className="h-3 w-3" />
              {s.active_key_hint
                ? `${s.active_key_source === 'user' ? 'Your' : 'Tectonic'} ${(s.active_key_provider ?? s.provider) === 'anthropic' ? 'Anthropic' : 'Google'} key: ${s.active_key_hint}`
                : 'No key in use'}
            </span>
          </div>
        )}
        {s?.custom_error && (
          <ErrorBox isLight={isLight} message={`Your user-chosen model can't run, so Tectonic default is serving you: ${s.custom_error}`} />
        )}

        {view === 'tectonic_chosen' ? (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.06] p-3.5 text-[11px] leading-relaxed text-slate-200">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-amber-200">
                <Sparkles className="h-3.5 w-3.5" />
                Dynamic On-the-Go Model Selection
              </div>
              Tectonic inspects each incoming task and intelligently routes easy/lightweight work to fast small
              models and heavyweight coding or reasoning tasks to higher-end models from your allowlist,
              automatically falling back to{' '}
              <span className="font-mono font-semibold text-white">
                {s ? labelOf(s, s.registry_default_model ?? s.default_model ?? s.model) : 'Tectonic default'}
              </span>{' '}
              if needed.
            </div>
            {s?.allowed_models && s.allowed_models.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
                  <span>Admin-approved models ({s.allowed_models.length})</span>
                  <span className="font-mono text-[10px] text-slate-400">Fallback: {s.registry_default_model ?? s.default_model}</span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {s.allowed_models.map((m) => (
                    <div key={m.model_id} className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-[11px] font-semibold text-slate-100">{m.model_id}</span>
                        <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[9px] uppercase text-slate-300">{m.provider}</span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[10px] text-slate-400">{m.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {error && <ErrorBox isLight={isLight} message={error} />}
            <div className="flex justify-end border-t border-white/10 pt-3">
              <button type="button" onClick={onClose} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:bg-white/10">
                Close
              </button>
            </div>
          </div>
        ) : view === 'custom' ? (
          s?.can_customize === false ? (
            <p className="rounded-xl border border-white/10 p-3 text-xs text-slate-400">
              {orgPolicy && !orgPolicy.allow_user_model_override
                ? 'Model override is locked by your organization administrator.'
                : 'Sign in to save your own model and key.'}
            </p>
          ) : (
            <form onSubmit={saveCustom} className="space-y-4 text-xs">
              {s?.custom && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
                  <div className="text-[11px] text-slate-300">
                    Saved: <span className="font-semibold text-slate-100">{labelOf(s, s.custom.model)}</span>
                    <span className="ml-2 font-mono text-[10px] text-slate-400">
                      {!s.custom.key_readable ? 'saved key unreadable: enter it again'
                        : s.custom.has_own_key ? `your key ${s.custom.key_hint}` : "platform's key"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={clearCustom}
                    disabled={!!busy}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 text-[10px] transition-colors disabled:opacity-50 ${confirmClear ? 'bg-rose-500/20 text-rose-200' : 'text-slate-400 hover:bg-white/5 hover:text-rose-300'}`}
                  >
                    {busy === 'clear' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                    {confirmClear ? 'Click again to delete model and key' : 'Remove override'}
                  </button>
                </div>
              )}

              <ModelPicker catalogue={catalogue} model={customModel} onChange={setCustomModel} isLight={isLight} />

              <KeyField
                label={`Your ${PROVIDERS[customProvider].name} API key`}
                status={savedKeyUsable ? <span className="text-emerald-400">Saved ✓ {s?.custom?.key_hint}</span>
                  : keyRequired ? <span className="text-amber-300">Required</span>
                  : <span className="text-slate-500">Optional</span>}
                placeholder={savedKeyUsable ? 'Leave blank to keep your saved key'
                  : platformHasKey ? "Leave blank to use the platform's key"
                  : customProvider === 'anthropic' ? 'sk-ant-…' : 'Google AI Studio key'}
                value={customKey}
                onChange={setCustomKey}
                isLight={isLight}
                help={<>Used only for your Builder runs. Checked with {PROVIDERS[customProvider].name} before it is saved, stored encrypted,
                  and never shown again in full. Saving replaces your previous override.</>}
              />

              {error && <ErrorBox isLight={isLight} message={error} />}

              <div className="flex items-center justify-end gap-2 border-t border-white/10 pt-3">
                <button type="button" onClick={onClose} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:bg-white/10">
                  Close
                </button>
                <button
                  type="submit"
                  disabled={!!busy || !customModel.trim() || keyRequired}
                  title={keyRequired ? `Add your ${PROVIDERS[customProvider].name} API key first` : undefined}
                  className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-orange-500 to-indigo-500 px-4 py-1.5 text-xs font-semibold text-white shadow-md transition-all hover:from-orange-400 hover:to-indigo-400 disabled:opacity-50"
                >
                  {busy === 'custom' ? <><Loader2 className="h-3.5 w-3.5 animate-spin" />Checking & switching…</>
                    : <><Save className="h-3.5 w-3.5" />Save & use my model</>}
                </button>
              </div>
            </form>
          )
        ) : s?.can_edit_default ? (
          <form onSubmit={saveDefault} className="space-y-4 text-xs">
            <p className="text-[11px] text-slate-400">
              Admin: this changes Tectonic default for <span className="text-slate-200">every user</span> without a custom choice,
              and the keys generated agents use. Saved to this server's <code className="font-mono text-sky-300">.env</code>.
            </p>
            <ModelPicker catalogue={catalogue} model={defaultModel} onChange={setDefaultModel} isLight={isLight} />
            <KeyField
              label="ANTHROPIC_API_KEY"
              status={s.has_anthropic_key ? <span className="text-emerald-400">Saved ✓ {s.anthropic_key_hint}</span>
                : defaultClaude ? <span className="text-amber-300">Required for this model</span> : <span className="text-slate-500">Not set</span>}
              placeholder={s.has_anthropic_key ? 'Leave blank to keep the saved key' : 'sk-ant-…'}
              value={anthropicKey}
              onChange={setAnthropicKey}
              isLight={isLight}
              help={<>From the Anthropic Console → API keys. Checked with Anthropic before it is saved.</>}
            />
            <KeyField
              label="GOOGLE_API_KEY"
              status={s.has_google_key ? <span className="text-emerald-400">Saved ✓ {s.google_key_hint}</span>
                : !defaultClaude ? <span className="text-amber-300">Required for this model</span> : <span className="text-slate-500">Not set</span>}
              placeholder={s.has_google_key ? 'Leave blank to keep the saved key' : 'Google AI Studio key'}
              value={googleKey}
              onChange={setGoogleKey}
              isLight={isLight}
              help={<>Also used by generated agents and the platform's knowledge features.</>}
            />
            {error && <ErrorBox isLight={isLight} message={error} />}
            <div className="flex items-center justify-end gap-2 border-t border-white/10 pt-3">
              <button type="button" onClick={onClose} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:bg-white/10">
                Close
              </button>
              <button
                type="submit"
                disabled={!!busy || !defaultModel.trim() || defaultNeedsKey}
                className="flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-500 px-4 py-1.5 text-xs font-semibold text-white shadow-md transition-all hover:from-sky-400 hover:to-indigo-400 disabled:opacity-50"
              >
                {busy === 'default' ? <><Loader2 className="h-3.5 w-3.5 animate-spin" />Checking & switching…</>
                  : <><Save className="h-3.5 w-3.5" />Save Tectonic default</>}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="flex items-start gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-[11px] text-slate-300">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>
                {s?.default_managed_by === 'deployment'
                  ? <>Tectonic default is set by the deployment (Secret Manager and environment variables), not from the Studio.</>
                  : <>Only an admin can change the Tectonic default.</>}
                {' '}Want a different model? Switch to{' '}
                <button type="button" className="text-amber-300 underline-offset-2 hover:underline" onClick={() => choose('tectonic_chosen')}>Tectonic chosen</button>
                {' '}or pick a{' '}
                <button type="button" className="text-sky-300 underline-offset-2 hover:underline" onClick={() => choose('custom')}>User chosen model</button>.
              </span>
            </div>
            {error && <ErrorBox isLight={isLight} message={error} />}
            <div className="flex justify-end border-t border-white/10 pt-3">
              <button type="button" onClick={onClose} className="rounded-lg bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:bg-white/10">
                Close
              </button>
            </div>
          </div>
        )}
        </>
        )}

        {notice && !error && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-200">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
      </div>
    </div>
  );
};
