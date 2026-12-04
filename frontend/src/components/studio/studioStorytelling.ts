import type { BuilderJourney } from '../../types/agent.ts';
import type { AgentMeta, ModuleCallRecord, ToolCallRecord } from '../../types/telemetry.ts';

export type MicroChipTone = 'safety' | 'code' | 'tool' | 'memory' | 'creative' | 'thinking';

export interface AgentMicroChip {
  text: string;
  tone: MicroChipTone;
}

export interface CodeDeliverable {
  kind: 'code';
  id: string;
  projectName: string;
  files: string[];
  verified: boolean;
  title: string;
  subtitle: string;
  timestamp: number;
}

export interface ImageDeliverable {
  kind: 'image';
  id: string;
  prompt: string;
  model: string;
  count: number;
  urls: string[];
  title: string;
  subtitle: string;
  timestamp: number;
}

export type LiveDeliverable = CodeDeliverable | ImageDeliverable;

export interface StudioProgressRibbon {
  label: string;
  badge: string | null;
  percent: number;
  verified: boolean;
  tone: 'build' | 'sim' | 'verified';
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function shortFile(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function formatToolActionChip(toolName: string, payload: unknown): AgentMicroChip {
  const lower = toolName.toLowerCase();
  const obj = asRecord(payload);

  if (/verify_python_ast|validate_python|verify_generated_project|scan_python/.test(lower)) {
    return { text: 'Scanning AST…', tone: 'code' };
  }
  if (/write_project_file|write_agent_file|write_file/.test(lower)) {
    const rawPath = typeof obj?.path === 'string' ? obj.path : typeof obj?.relative_path === 'string' ? obj.relative_path : '';
    const file = rawPath ? shortFile(rawPath) : 'code';
    return { text: `Writing ${file}…`, tone: 'code' };
  }
  if (/scaffold_project/.test(lower)) {
    return { text: 'Scaffolding project…', tone: 'code' };
  }
  if (/guardrail|sanitize|redact/.test(lower)) {
    return { text: 'Checking guardrails…', tone: 'safety' };
  }
  if (/save_agent_card|create_agent_card|update_agent_card|link_sub_agent|validate_agent/.test(lower)) {
    return { text: 'Updating Agent Card…', tone: 'code' };
  }
  if (/web_search/.test(lower)) {
    return { text: 'Searching web…', tone: 'tool' };
  }
  if (/image/.test(lower)) {
    return { text: 'Rendering visual…', tone: 'creative' };
  }
  if (/rag|knowledge|vector/.test(lower)) {
    return { text: 'Searching knowledge…', tone: 'memory' };
  }
  if (/memory|remember|recall/.test(lower)) {
    return { text: 'Syncing memory…', tone: 'memory' };
  }
  if (/vat|tax|calc|test|check/.test(lower)) {
    return { text: `Testing ${toolName.replace(/_/g, ' ')}…`, tone: 'tool' };
  }
  return { text: `Running ${toolName.replace(/_/g, ' ')}…`, tone: 'tool' };
}

function formatModuleActionChip(modId: string, call: ModuleCallRecord): AgentMicroChip {
  const op = call.operation.toLowerCase();
  const payload = asRecord(call.payload);

  if (modId === 'guardrails') {
    const summary = (call.summary ?? '').toLowerCase();
    if (summary.includes('redact') || op.includes('redact')) {
      return { text: 'Redacting PII', tone: 'safety' };
    }
    if (summary.includes('block')) {
      return { text: 'Blocked threat', tone: 'safety' };
    }
    return { text: op === 'check_output' ? 'Scanning output…' : 'Checking guardrails…', tone: 'safety' };
  }
  if (modId === 'intent_detection') {
    return { text: 'Classifying intent…', tone: 'tool' };
  }
  if (modId === 'short_term_memory' || modId === 'long_term_memory') {
    return { text: op === 'recall' ? 'Recalling memory…' : 'Saving memory…', tone: 'memory' };
  }
  if (modId === 'tool_orchestration') {
    const targetTool = typeof payload?.tool === 'string' ? payload.tool : 'tool';
    return { text: `Testing ${targetTool}…`, tone: 'tool' };
  }
  if (modId === 'agentic_rag' || modId === 'vector_db') {
    return { text: op === 'ingest' || op === 'index' ? 'Indexing vectors…' : 'Searching RAG…', tone: 'memory' };
  }
  if (modId === 'finops') {
    return { text: 'Metering spend…', tone: 'tool' };
  }
  if (modId === 'promptops') {
    return { text: 'Resolving prompt…', tone: 'creative' };
  }
  if (modId === 'auditability') {
    return { text: 'Hashing audit chain…', tone: 'safety' };
  }
  if (modId === 'image_generation') {
    return { text: 'Rendering visual…', tone: 'creative' };
  }
  if (modId === 'external_connectors') {
    return { text: 'Fetching connector…', tone: 'tool' };
  }
  return { text: `${modId.replace(/_/g, ' ')} · ${call.operation}`, tone: 'tool' };
}

/**
 * Resolves a concise floating speech/action micro-chip for an active 3D agent
 * strictly from live telemetry (active module calls, running tool calls, or recent state).
 */
export function resolveAgentMicroChip(
  agentId: string,
  agent: AgentMeta | undefined,
  toolCalls: Record<string, ToolCallRecord[]>,
  moduleCalls: Record<string, ModuleCallRecord[]>,
  activeMissionLabel?: string | null,
  nowMs: number = Date.now(),
): AgentMicroChip | null {
  if (!agent) return null;

  const nowSec = nowMs / 1000;

  // 1. Active or very recent module call by this agent
  let latestMod: { modId: string; call: ModuleCallRecord; priority: number } | null = null;
  for (const [modId, calls] of Object.entries(moduleCalls)) {
    for (let i = calls.length - 1; i >= Math.max(0, calls.length - 4); i--) {
      const c = calls[i];
      if (c.agentId !== agentId) continue;
      const running = c.status === 'running';
      const recent = nowSec - c.startedAt < 3.0;
      if (running || recent) {
        const priority = running ? 1000 + c.startedAt : c.startedAt;
        if (!latestMod || priority > latestMod.priority) {
          latestMod = { modId, call: c, priority };
        }
        break;
      }
    }
  }
  if (latestMod) {
    return formatModuleActionChip(latestMod.modId, latestMod.call);
  }

  // 2. Active tool call on this agent
  const agentTools = toolCalls[agentId] ?? [];
  const runningTool = [...agentTools].reverse().find((t) => t.status === 'running');
  if (runningTool) {
    return formatToolActionChip(runningTool.toolName, runningTool.payload);
  }

  // 3. Courier mission label if assigned
  if (activeMissionLabel) {
    return { text: activeMissionLabel, tone: 'tool' };
  }

  // 4. Recent completed tool call within last 2.4s while agent is active
  const recentTool = [...agentTools].reverse().find((t) => nowSec - t.startedAt < 2.4);
  if (recentTool && (agent.state === 'thinking' || agent.state === 'tool_execution' || agent.state === 'running')) {
    return formatToolActionChip(recentTool.toolName, recentTool.payload);
  }

  // 5. Fallback for active agent states
  if (agent.state === 'thinking') {
    if (agentId === 'intent_detection') return { text: 'Classifying intent…', tone: 'thinking' };
    if (agentId === 'requirement_understanding') return { text: 'Shaping requirements…', tone: 'thinking' };
    if (agentId === 'agent_card_manager') return { text: 'Designing Agent Card…', tone: 'code' };
    if (agentId === 'code_generator') return { text: 'Generating Python…', tone: 'code' };
    return { text: 'Drafting plan…', tone: 'thinking' };
  }
  if (agent.state === 'tool_execution' || agent.state === 'running') {
    return { text: agent.stateDetail ? `${agent.stateDetail.replace(/_/g, ' ')}…` : 'Executing task…', tone: 'tool' };
  }
  if (agent.state === 'waiting') {
    return { text: 'Awaiting input…', tone: 'thinking' };
  }
  return null;
}

/**
 * Extracts live deliverable cards when `code_generator` or `image_generation` completes work.
 */
export function extractLiveDeliverables(
  toolCalls: Record<string, ToolCallRecord[]>,
  moduleCalls: Record<string, ModuleCallRecord[]>,
): LiveDeliverable[] {
  const deliverables: LiveDeliverable[] = [];

  // 1. Code generation deliverables
  const codeCalls = toolCalls.code_generator ?? [];
  const filesByProject = new Map<string, { files: Set<string>; verified: boolean; latestTs: number; lastCallId: string }>();

  for (const call of codeCalls) {
    if (call.status !== 'success') continue;
    const payload = asRecord(call.payload);
    const result = asRecord(call.result);
    const name = call.toolName.toLowerCase();

    let project =
      (typeof payload?.project === 'string' && payload.project) ||
      (typeof payload?.project_name === 'string' && payload.project_name) ||
      '';
    const rawPath =
      (typeof payload?.path === 'string' && payload.path) ||
      (typeof payload?.relative_path === 'string' && payload.relative_path) ||
      '';
    if (!project && rawPath.includes('/')) {
      project = rawPath.split('/').filter(Boolean)[0] ?? '';
    }
    if (!project) project = 'generated_agent';

    const entry = filesByProject.get(project) ?? {
      files: new Set<string>(),
      verified: false,
      latestTs: call.startedAt,
      lastCallId: call.callId,
    };
    entry.latestTs = Math.max(entry.latestTs, call.startedAt);
    entry.lastCallId = call.callId;

    if (rawPath) {
      entry.files.add(shortFile(rawPath));
    }
    if (Array.isArray(result?.files_written)) {
      for (const f of result.files_written) {
        if (typeof f === 'string') entry.files.add(shortFile(f));
      }
    }
    if (/verify_python_ast|verify_generated_project/.test(name)) {
      entry.verified = result?.ok !== false && result?.status !== 'error';
    }
    filesByProject.set(project, entry);
  }

  for (const [projectName, info] of filesByProject.entries()) {
    if (info.files.size === 0 && !info.verified) continue;
    const files = Array.from(info.files);
    deliverables.push({
      kind: 'code',
      id: `code:${projectName}:${info.lastCallId}`,
      projectName,
      files,
      verified: info.verified,
      title: projectName,
      subtitle: info.verified
        ? `${files.length || 3} files · AST Verified`
        : `${files.length} file${files.length === 1 ? '' : 's'} written`,
      timestamp: info.latestTs,
    });
  }

  // 2. Image generation deliverables (module calls + tool calls)
  const imgModCalls = moduleCalls.image_generation ?? [];
  for (const call of imgModCalls) {
    if (call.status !== 'success' || call.operation !== 'generate') continue;
    const payload = asRecord(call.payload);
    const result = asRecord(call.result);
    const prompt = typeof payload?.prompt === 'string' ? payload.prompt : 'Generated visual asset';
    const model = typeof result?.model === 'string' ? result.model : 'gemini-2.5-flash-image';
    const rawImages = Array.isArray(result?.images) ? result.images : [];
    const urls = rawImages
      .map((item) => (asRecord(item)?.url as string | undefined))
      .filter((u): u is string => typeof u === 'string' && u.length > 0);
    const count = typeof result?.count === 'number' ? result.count : Math.max(1, urls.length);

    deliverables.push({
      kind: 'image',
      id: `image:${call.callId}`,
      prompt,
      model,
      count,
      urls,
      title: `Generated ${count} visual${count === 1 ? '' : 's'}`,
      subtitle: prompt,
      timestamp: call.startedAt,
    });
  }

  return deliverables.sort((a, b) => b.timestamp - a.timestamp).slice(0, 3);
}

const BUILD_STAGES = [
  'Design Review',
  'Compile Spec',
  'Agent Cards',
  'Codegen',
  'Code Review',
  'Verify & Ship',
];

export interface TelemetryProgressInput {
  agentOrder: string[];
  agents: Record<string, AgentMeta>;
  toolCalls: Record<string, ToolCallRecord[]>;
  moduleCalls: Record<string, ModuleCallRecord[]>;
  activeRuns: number;
  isSimulating: boolean;
}

/**
 * Computes the subtle progress ribbon shown next to "3D Blueprint Sync" in the Studio header.
 */
export function resolveStudioProgress(
  builderJourney: BuilderJourney | null,
  _currentAgentPhase: string,
  telemetry: TelemetryProgressInput,
): StudioProgressRibbon | null {
  // 1. Real Builder pipeline journey takes priority
  if (builderJourney) {
    if (builderJourney.approved && builderJourney.buildStage !== null) {
      const idx = Math.max(0, Math.min(BUILD_STAGES.length - 1, builderJourney.buildStage));
      const done = builderJourney.buildStage >= BUILD_STAGES.length - 1 && telemetry.activeRuns === 0;
      const pct = done ? 100 : Math.round(((idx + 1) / BUILD_STAGES.length) * 100);
      return {
        label: done ? `Step ${BUILD_STAGES.length}/${BUILD_STAGES.length} · ${BUILD_STAGES[idx]}` : `Build ${idx + 1}/${BUILD_STAGES.length} · ${BUILD_STAGES[idx]}`,
        badge: done ? 'Verified ✓' : null,
        percent: pct,
        verified: done,
        tone: done ? 'verified' : 'build',
      };
    }

    const total = Math.max(1, builderJourney.total || builderJourney.steps.length || 7);
    const idx = Math.max(0, Math.min(total - 1, builderJourney.stepIndex));
    const currentStep = builderJourney.steps[idx];
    const title = currentStep?.title ?? 'Discovery';
    const shortTitle = title.split('&')[0].trim().split(' ').slice(0, 2).join(' ');
    const pct = Math.max(12, Math.round(((idx + 1) / total) * 100));
    return {
      label: `Step ${idx + 1}/${total} · ${shortTitle}`,
      badge: builderJourney.approved ? 'Approved ✓' : null,
      percent: pct,
      verified: builderJourney.approved,
      tone: builderJourney.approved ? 'verified' : 'build',
    };
  }

  // 2. Live simulation or ad-hoc telemetry run progress
  const { agentOrder, agents, toolCalls, moduleCalls, activeRuns, isSimulating } = telemetry;
  if (!isSimulating && activeRuns === 0 && agentOrder.length === 0) {
    return null;
  }

  const codeCalls = toolCalls.code_generator ?? [];
  const astVerified = codeCalls.some(
    (c) => c.status === 'success' && /verify_python_ast|verify_generated_project/.test(c.toolName.toLowerCase()),
  );
  const allIdle = agentOrder.length > 0 && agentOrder.every((id) => agents[id]?.state === 'idle');

  if (astVerified && allIdle && !isSimulating && activeRuns === 0) {
    return {
      label: 'Step 5/5 · Build & Runtime',
      badge: 'Verified ✓',
      percent: 100,
      verified: true,
      tone: 'verified',
    };
  }

  if (codeCalls.length > 0 || agents.code_generator) {
    return {
      label: astVerified ? 'Step 5/5 · Worker Runtime' : 'Step 4/5 · Codegen',
      badge: astVerified ? 'AST Verified ✓' : null,
      percent: astVerified ? 90 : 75,
      verified: astVerified,
      tone: 'sim',
    };
  }

  if (agents.agent_card_manager || (toolCalls.agent_builder ?? []).some((c) => c.toolName === 'guardrails')) {
    return {
      label: 'Step 3/5 · Architecture',
      badge: null,
      percent: 58,
      verified: false,
      tone: 'sim',
    };
  }

  if (agents.requirement_understanding) {
    return {
      label: 'Step 2/5 · Requirements',
      badge: null,
      percent: 36,
      verified: false,
      tone: 'sim',
    };
  }

  if (agents.intent_detection || Object.keys(moduleCalls).length > 0 || isSimulating) {
    return {
      label: 'Step 1/5 · Intent & Guardrails',
      badge: null,
      percent: 18,
      verified: false,
      tone: 'sim',
    };
  }

  return null;
}
