import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutOffice } from '../src/components/office/officeLayout.ts';
import {
  computeWorkTagScale,
  formatWorkName,
  isAgentActivelyWorking,
  isModuleActivelyWorking,
  isZoneActivelyWorking,
  resolveActiveAgentModuleLinks,
  resolveAgentWorkLabel,
  resolveCourierWorkLabel,
  type TelemetryActivitySnapshot,
} from '../src/components/office/officeActivity.ts';
import type { AgentMeta, ModuleMeta } from '../types/telemetry.ts';

function makeAgent(id: string, state: AgentMeta['state'] = 'idle'): AgentMeta {
  return {
    id,
    role: id,
    parentId: id === 'agent_builder' ? null : 'agent_builder',
    systemPrompt: '',
    description: '',
    model: 'gemini-3.6-flash',
    state,
    createdAt: 0,
    lastActiveAt: 0,
    tokens: { prompt: 0, completion: 0, total: 0 },
    toolCallCount: 0,
  };
}

function makeModule(id: string, state: ModuleMeta['state'] = 'idle'): ModuleMeta {
  return {
    id,
    label: id,
    category: 'core',
    description: '',
    state,
    activeCalls: state === 'busy' ? 1 : 0,
    totalCalls: 0,
    errorCount: 0,
    lastUpdated: 0,
  };
}

test('isAgentActivelyWorking returns false for idle agents and true for executing or mission-bound agents', () => {
  assert.equal(isAgentActivelyWorking(makeAgent('a', 'idle')), false);
  assert.equal(isAgentActivelyWorking(makeAgent('a', 'error')), false);
  assert.equal(isAgentActivelyWorking(makeAgent('a', 'thinking')), true);
  assert.equal(isAgentActivelyWorking(makeAgent('a', 'tool_execution')), true);
  assert.equal(isAgentActivelyWorking(makeAgent('a', 'running')), true);
  assert.equal(isAgentActivelyWorking(makeAgent('a', 'idle'), null, true), true);
});

test('isModuleActivelyWorking and isZoneActivelyWorking detect busy modules, recent calls, and runner targets', () => {
  const agents = { agent_builder: makeAgent('agent_builder', 'thinking') };
  const modules = {
    guardrails: makeModule('guardrails', 'idle'),
    long_term_memory: makeModule('long_term_memory', 'busy'),
  };
  const layout = layoutOffice(['agent_builder'], agents, ['guardrails', 'long_term_memory']);
  const nowMs = 1_700_000_000_000;

  const snap: TelemetryActivitySnapshot = {
    agents,
    agentOrder: ['agent_builder'],
    modules,
    moduleOrder: ['guardrails', 'long_term_memory'],
    toolCalls: {},
    moduleCalls: {},
    packets: [],
  };

  assert.equal(isModuleActivelyWorking('long_term_memory', snap, layout, nowMs), true);
  assert.equal(isModuleActivelyWorking('guardrails', snap, layout, nowMs), false);
  assert.equal(isZoneActivelyWorking('memory', snap, layout, nowMs), true);
  assert.equal(isZoneActivelyWorking('hub', snap, layout, nowMs), false);

  // Runner targeting guardrails activates both module and hub zone immediately
  const extra = new Set(['guardrails']);
  assert.equal(isModuleActivelyWorking('guardrails', snap, layout, nowMs, extra), true);
  assert.equal(isZoneActivelyWorking('hub', snap, layout, nowMs, extra), true);
});

test('resolveActiveAgentModuleLinks builds deduplicated aerial arc coordinates between active agents and modules', () => {
  const agents = {
    agent_builder: makeAgent('agent_builder', 'tool_execution'),
    idle_worker: makeAgent('idle_worker', 'idle'),
  };
  const modules = {
    guardrails: makeModule('guardrails', 'busy'),
    long_term_memory: makeModule('long_term_memory', 'idle'),
  };
  const layout = layoutOffice(['agent_builder', 'idle_worker'], agents, ['guardrails', 'long_term_memory']);
  const nowMs = 1_700_000_000_000;

  const snap: TelemetryActivitySnapshot = {
    agents,
    agentOrder: ['agent_builder', 'idle_worker'],
    modules,
    moduleOrder: ['guardrails', 'long_term_memory'],
    toolCalls: {},
    moduleCalls: {
      guardrails: [
        {
          callId: 'c1',
          module: 'guardrails',
          operation: 'check_input',
          agentId: 'agent_builder',
          status: 'running',
          startedAt: nowMs / 1000,
        },
      ],
    },
    packets: [],
  };

  const links = resolveActiveAgentModuleLinks(snap, layout, nowMs, [
    { agentId: 'agent_builder', moduleId: 'guardrails', label: 'guardrails · check_input' },
  ]);

  assert.equal(links.length, 1);
  assert.equal(links[0].key, 'agent_builder->guardrails');
  assert.ok(links[0].from[1] > layout.desks.agent_builder[1]);
  assert.ok(links[0].to[1] > layout.stations.guardrails[1]);
});

test('formatWorkName and work label resolvers surface work titles without personal or agent names', () => {
  assert.equal(formatWorkName('promptops'), 'PromptOps');
  assert.equal(formatWorkName('write_project_file'), 'Code Generation');
  assert.equal(formatWorkName('verify_python_ast'), 'AST Verification');

  const nowMs = 1_700_000_000_000;
  const nowSec = nowMs / 1000;

  assert.equal(
    resolveAgentWorkLabel({
      agentId: 'code_generator',
      agent: makeAgent('code_generator', 'tool_execution'),
      toolCalls: {
        code_generator: [
          {
            callId: 't1',
            agentId: 'code_generator',
            toolName: 'write_project_file',
            status: 'running',
            startedAt: nowSec,
          },
        ],
      },
      moduleCalls: {},
      nowMs,
    }),
    'Code Generation',
  );

  assert.equal(
    resolveAgentWorkLabel({
      agentId: 'agent_builder',
      agent: makeAgent('agent_builder', 'running'),
      toolCalls: {},
      moduleCalls: {
        promptops: [
          {
            callId: 'm1',
            module: 'promptops',
            operation: 'resolve',
            agentId: 'agent_builder',
            status: 'running',
            startedAt: nowSec,
          },
        ],
      },
      nowMs,
    }),
    'PromptOps',
  );

  assert.equal(
    resolveCourierWorkLabel(
      {
        taskKey: 'mod:guardrails:1',
        targetKind: 'station',
        targetId: 'guardrails',
        travelLabel: 'Travelling',
        interactLabel: 'Checking',
        destination: [0, 0, 0],
        facingYaw: 0,
        activity: 'communication',
        label: 'guardrails · check',
      },
      'walking_to_resource',
    ),
    'Guardrails',
  );
});

test('computeWorkTagScale stays compact up close and shrinks smoothly on zoom-out', () => {
  const close = computeWorkTagScale(30);
  const overview = computeWorkTagScale(88);
  const zoomedOut = computeWorkTagScale(140);
  const maxZoomedOut = computeWorkTagScale(240);

  assert.equal(close, 0.88);
  assert.ok(overview < close && overview > zoomedOut);
  assert.ok(zoomedOut < overview);
  assert.equal(maxZoomedOut, 0.34);
});
