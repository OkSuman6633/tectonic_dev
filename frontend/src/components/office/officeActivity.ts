import type { AgentMeta, ModuleCallRecord, ModuleMeta, Packet, ToolCallRecord } from '../../types/telemetry.ts';
import { isActiveAgentState, resolveEmployeeDirective, type TaskDirective } from './employeeWorkflow.ts';
import { moduleZoneKind, type CampusZoneKind, type OfficeLayout, type Vec3 } from './officeLayout.ts';

/** Unified radiant yellow highlight palette for active agents, modules, screens, and aerial links. */
export const ACTIVE_YELLOW = '#FACC15';
export const ACTIVE_YELLOW_BRIGHT = '#FDE047';
export const ACTIVE_YELLOW_CORE = '#FEF9C3';
export const ACTIVE_YELLOW_DEEP = '#EAB308';

/** Keep module highlight and aerial link alive briefly after ultra-fast module calls so workflows stay legible. */
export const MODULE_ACTIVE_LINGER_S = 2.6;

export interface TelemetryActivitySnapshot {
  agents: Record<string, AgentMeta>;
  agentOrder: string[];
  modules: Record<string, ModuleMeta>;
  moduleOrder: string[];
  toolCalls: Record<string, ToolCallRecord[]>;
  moduleCalls: Record<string, ModuleCallRecord[]>;
  packets: Packet[];
}

export interface ActiveAgentModuleLink {
  key: string;
  agentId: string;
  moduleId: string;
  label: string;
  from: Vec3;
  to: Vec3;
}

const TALL_ANCHOR_MODULES = new Set([
  'tool_orchestration',
  'agentic_rag',
  'auditability',
  'image_generation',
  'guardrails',
]);

export function getStationArcAnchorY(moduleId: string, baseY: number): number {
  if (TALL_ANCHOR_MODULES.has(moduleId)) return baseY + 2.25;
  return baseY + 1.55;
}

/** True when a seated agent is genuinely executing work (idle agents return false even during simulation). */
export function isAgentActivelyWorking(
  agent: AgentMeta | undefined,
  directive?: TaskDirective | null,
  hasRunnerMission = false,
): boolean {
  if (!agent) return false;
  if (hasRunnerMission || directive) return true;
  return isActiveAgentState(agent.state);
}

/** True when a module is currently busy, booting, serving a recent call, or targeted by an active agent/runner. */
export function isModuleActivelyWorking(
  moduleId: string,
  state: TelemetryActivitySnapshot,
  layout?: OfficeLayout,
  nowMs: number = Date.now(),
  extraActiveModules?: ReadonlySet<string>,
): boolean {
  if (extraActiveModules?.has(moduleId)) return true;
  const mod = state.modules[moduleId];
  if (!mod) return false;
  if (mod.state === 'busy' || mod.state === 'booting' || mod.activeCalls > 0) return true;

  const nowSec = nowMs / 1000;
  const calls = state.moduleCalls[moduleId];
  if (calls && calls.length > 0) {
    const last = calls[calls.length - 1];
    if (last.status === 'running' || nowSec - last.startedAt < MODULE_ACTIVE_LINGER_S) {
      return true;
    }
  }

  if (layout) {
    for (const agentId of state.agentOrder) {
      const directive = resolveEmployeeDirective(
        agentId,
        state.agents[agentId],
        layout,
        state.toolCalls,
        state.moduleCalls,
        state.packets,
        state.agentOrder,
        nowMs,
      );
      if (directive && directive.targetKind === 'station' && directive.targetId === moduleId) {
        return true;
      }
    }
  }

  return false;
}

/** True if any module belonging to `kind` is currently active. */
export function isZoneActivelyWorking(
  kind: Exclude<CampusZoneKind, 'command'>,
  state: TelemetryActivitySnapshot,
  layout?: OfficeLayout,
  nowMs: number = Date.now(),
  extraActiveModules?: ReadonlySet<string>,
): boolean {
  for (const modId of state.moduleOrder) {
    if (moduleZoneKind(modId) !== kind) continue;
    if (isModuleActivelyWorking(modId, state, layout, nowMs, extraActiveModules)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves all active agent -> module workflow links for rendering smooth aerial dotted connections.
 * Combines live `resolveEmployeeDirective` targets and recent/running `moduleCalls` with valid desk/station coords.
 */
/** Exact display titles for infrastructure modules and common backend work capabilities. */
const WORK_TITLE_MAP: Record<string, string> = {
  code_generation: 'Code Generation',
  code_generator: 'Code Generation',
  write_project_file: 'Code Generation',
  write_agent_file: 'Code Generation',
  write_file: 'Code Generation',
  scaffold_project: 'Project Scaffolding',
  verify_python_ast: 'AST Verification',
  validate_python: 'AST Verification',
  verify_generated_project: 'AST Verification',
  scan_python: 'AST Verification',
  save_agent_card: 'Agent Card',
  create_agent_card: 'Agent Card',
  update_agent_card: 'Agent Card',
  link_sub_agent: 'Agent Card',
  validate_agent: 'Agent Card',
  agent_card_manager: 'Agent Card',
  requirement_understanding: 'Requirements',
  agent_builder: 'Workflow Orchestration',
  promptops: 'PromptOps',
  image_generation: 'Image Generation',
  guardrails: 'Guardrails',
  intent_detection: 'Intent Detection',
  short_term_memory: 'Short-Term Memory',
  long_term_memory: 'Long-Term Memory',
  agentic_rag: 'Agentic RAG',
  vector_db: 'Vector DB',
  tool_orchestration: 'Tool Orchestration',
  external_connectors: 'Connectors',
  connectors: 'Connectors',
  mcp: 'MCP Gateway',
  auditability: 'Auditability',
  finops: 'FinOps',
  web_search: 'Web Research',
};

function toTitleCase(input: string): string {
  return input
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length <= 2 ? w.toUpperCase() : `${w[0].toUpperCase()}${w.slice(1)}`))
    .join(' ');
}

/** Keep floating 3D work pills compact up close (max 0.88), clearly legible at overview (~0.75), and shrinking on zoom-out (min 0.34). */
export function computeWorkTagScale(distance: number): number {
  return Math.min(0.88, Math.max(0.34, 66 / Math.max(1, distance)));
}

/**
 * Formats a module ID, tool name, or status detail into a concise human-readable work label
 * (e.g., "Code Generation", "PromptOps", "Guardrails") without person or agent names.
 */
export function formatWorkName(
  raw: string | null | undefined,
  modules?: Record<string, ModuleMeta>,
): string {
  if (!raw) return 'Task Execution';
  const trimmed = raw.split('·')[0].trim();
  const key = trimmed.toLowerCase().replace(/[\s-]+/g, '_');

  if (WORK_TITLE_MAP[key]) return WORK_TITLE_MAP[key];
  const modLabel = modules?.[key]?.label ?? modules?.[trimmed]?.label;
  if (modLabel && modLabel.toLowerCase().replace(/[\s-]+/g, '_') !== key) return modLabel;

  const lower = trimmed.toLowerCase();
  if (/promptops|prompt/.test(lower)) return 'PromptOps';
  if (/code_gen|codegen|generat.*python|write.*file|coding/.test(lower)) return 'Code Generation';
  if (/scaffold/.test(lower)) return 'Project Scaffolding';
  if (/ast|verify.*python|validate_python|scan_python/.test(lower)) return 'AST Verification';
  if (/agent_card|agent card|sub_agent/.test(lower)) return 'Agent Card';
  if (/image_gen|render.*visual|image/.test(lower)) return 'Image Generation';
  if (/guardrail|sanitize|redact|safety/.test(lower)) return 'Guardrails';
  if (/intent/.test(lower)) return 'Intent Detection';
  if (/short_term|short-term/.test(lower)) return 'Short-Term Memory';
  if (/long_term|long-term/.test(lower)) return 'Long-Term Memory';
  if (/rag|knowledge/.test(lower)) return 'Agentic RAG';
  if (/vector/.test(lower)) return 'Vector DB';
  if (/memory|remember|recall/.test(lower)) return 'Memory Sync';
  if (/finops|cost|meter/.test(lower)) return 'FinOps';
  if (/audit/.test(lower)) return 'Auditability';
  if (/tool_orch|orchestrat/.test(lower)) return 'Tool Orchestration';
  if (/^mcp(?:[_\s-]|$)|\bmcp\b/.test(lower)) return 'MCP Gateway';
  if (/connector/.test(lower)) return 'Connectors';
  if (/web_search|search|research/.test(lower)) return 'Web Research';
  if (/requirement/.test(lower)) return 'Requirements';
  if (/collaborat|team sync|meeting/.test(lower)) return 'Team Collaboration';

  const cleaned = trimmed.replace(/[_-]+/g, ' ').replace(/…/g, '').trim();
  if (!cleaned) return 'Task Execution';
  return toTitleCase(cleaned).slice(0, 28);
}

/**
 * Resolves the active work label shown above a seated 3D worker based solely on the task,
 * tool, or module being executed — never personal employee names or internal agent IDs.
 */
export function resolveAgentWorkLabel({
  agentId,
  agent,
  directive,
  toolCalls,
  moduleCalls,
  modules,
  activeMission,
  recentDelivery,
  nowMs = Date.now(),
}: {
  agentId: string;
  agent: AgentMeta | undefined;
  directive?: TaskDirective | null;
  toolCalls: Record<string, ToolCallRecord[]>;
  moduleCalls: Record<string, ModuleCallRecord[]>;
  modules?: Record<string, ModuleMeta>;
  activeMission?: { moduleId?: string; label: string } | null;
  recentDelivery?: { moduleId?: string; label: string; time: number } | null;
  nowMs?: number;
}): string {
  if (activeMission) {
    if (activeMission.moduleId) return formatWorkName(activeMission.moduleId, modules);
    return formatWorkName(activeMission.label, modules);
  }

  const nowSec = nowMs / 1000;

  let latestMod: { modId: string; priority: number } | null = null;
  for (const [modId, calls] of Object.entries(moduleCalls)) {
    for (let i = calls.length - 1; i >= Math.max(0, calls.length - 4); i--) {
      const c = calls[i];
      if (c.agentId !== agentId) continue;
      const running = c.status === 'running';
      const recent = nowSec - c.startedAt < MODULE_ACTIVE_LINGER_S;
      if (running || recent) {
        const priority = running ? 1000 + c.startedAt : c.startedAt;
        if (!latestMod || priority > latestMod.priority) {
          latestMod = { modId, priority };
        }
        break;
      }
    }
  }
  if (latestMod) {
    return formatWorkName(latestMod.modId, modules);
  }

  if (directive?.targetKind === 'station') {
    return formatWorkName(directive.targetId, modules);
  }

  const agentTools = toolCalls[agentId] ?? [];
  const runningTool = [...agentTools].reverse().find((t) => t.status === 'running');
  if (runningTool) {
    return formatWorkName(runningTool.toolName, modules);
  }

  const recentTool = [...agentTools].reverse().find((t) => nowSec - t.startedAt < 2.4);
  if (recentTool && (agent?.state === 'thinking' || agent?.state === 'tool_execution' || agent?.state === 'running')) {
    return formatWorkName(recentTool.toolName, modules);
  }

  if (recentDelivery && nowMs - recentDelivery.time < 5000) {
    return formatWorkName(recentDelivery.moduleId ?? recentDelivery.label, modules);
  }

  if (directive?.targetKind === 'meeting') {
    return 'Team Collaboration';
  }

  if (directive?.label && directive.label !== 'Working at desk' && directive.label !== 'Active task') {
    return formatWorkName(directive.label, modules);
  }

  if (agent?.stateDetail) {
    return formatWorkName(agent.stateDetail, modules);
  }

  if (agent?.state === 'thinking') {
    return WORK_TITLE_MAP[agentId] ?? 'Task Planning';
  }
  if (agent?.state === 'tool_execution' || agent?.state === 'running') {
    return WORK_TITLE_MAP[agentId] ?? 'Task Execution';
  }
  if (agent?.state === 'waiting') {
    return 'Awaiting Input';
  }
  if (agent?.state === 'error') {
    return 'Error Review';
  }

  return WORK_TITLE_MAP[agentId] ?? 'Ready';
}

/**
 * Resolves the active work label shown above a walking 3D courier based solely on the task
 * or target module, without personal runner names or agent names.
 */
export function resolveCourierWorkLabel(
  directive: TaskDirective | null | undefined,
  phase: string,
  modules?: Record<string, ModuleMeta>,
): string {
  if (directive) {
    if (directive.targetKind === 'station') {
      return formatWorkName(directive.targetId, modules);
    }
    if (directive.targetKind === 'meeting') {
      return 'Team Collaboration';
    }
    return formatWorkName(directive.label, modules);
  }
  if (phase === 'returning_to_standby') return 'Sync Complete';
  return 'Standby';
}

export function resolveActiveAgentModuleLinks(
  state: TelemetryActivitySnapshot,
  layout: OfficeLayout,
  nowMs: number = Date.now(),
  runnerLinks: ReadonlyArray<{ agentId: string; moduleId: string; label?: string }> = [],
): ActiveAgentModuleLink[] {
  const seen = new Map<string, ActiveAgentModuleLink>();
  const nowSec = nowMs / 1000;

  const addLink = (agentId: string, moduleId: string, label: string) => {
    const desk = layout.desks[agentId];
    const station = layout.stations[moduleId];
    if (!desk || !station) return;
    const key = `${agentId}->${moduleId}`;
    if (seen.has(key)) return;
    seen.set(key, {
      key,
      agentId,
      moduleId,
      label,
      from: [desk[0], desk[1] + 1.56, desk[2] + 0.54],
      to: [station[0], getStationArcAnchorY(moduleId, station[1]), station[2]],
    });
  };

  // 1. Active runner missions targeting a module
  for (const rl of runnerLinks) {
    addLink(rl.agentId, rl.moduleId, rl.label ?? rl.moduleId.replace(/_/g, ' '));
  }

  // 2. Live agent directives targeting an external module
  for (const agentId of state.agentOrder) {
    const agent = state.agents[agentId];
    const directive = resolveEmployeeDirective(
      agentId,
      agent,
      layout,
      state.toolCalls,
      state.moduleCalls,
      state.packets,
      state.agentOrder,
      nowMs,
    );
    if (directive && directive.targetKind === 'station') {
      addLink(agentId, directive.targetId, directive.label);
    }
  }

  // 3. Running or very recent module calls directly from any seated agent
  for (const modId of state.moduleOrder) {
    const calls = state.moduleCalls[modId];
    if (!calls || calls.length === 0) continue;
    for (let i = calls.length - 1; i >= Math.max(0, calls.length - 4); i--) {
      const c = calls[i];
      if (!c.agentId) continue;
      if (c.status === 'running' || nowSec - c.startedAt < MODULE_ACTIVE_LINGER_S) {
        addLink(c.agentId, modId, `${modId.replace(/_/g, ' ')} · ${c.operation}`);
      }
    }
  }

  return Array.from(seen.values());
}
