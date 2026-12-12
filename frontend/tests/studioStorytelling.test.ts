import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractLiveDeliverables,
  resolveAgentMicroChip,
  resolveStudioProgress,
} from '../src/components/studio/studioStorytelling.ts';
import type { AgentMeta, ModuleCallRecord, ToolCallRecord } from '../src/types/telemetry.ts';

function agent(id: string, state: AgentMeta['state'], stateDetail?: string): AgentMeta {
  return {
    id,
    role: id,
    parentId: null,
    systemPrompt: '',
    description: '',
    model: 'gemini-3.6-flash',
    state,
    stateDetail,
    createdAt: 1000,
    lastActiveAt: 1000,
    tokens: { prompt: 0, completion: 0, total: 0 },
    toolCallCount: 0,
  };
}

test('resolveAgentMicroChip surfaces AST scan, PII redaction, tool test, and visual chips', () => {
  const nowMs = 2_000_000;
  const nowSec = nowMs / 1000;

  const astTool: Record<string, ToolCallRecord[]> = {
    code_generator: [
      { callId: 'c1', toolName: 'verify_python_ast', payload: {}, status: 'running', startedAt: nowSec },
    ],
  };
  assert.deepEqual(resolveAgentMicroChip('code_generator', agent('code_generator', 'tool_execution'), astTool, {}, null, nowMs), {
    text: 'Scanning AST…',
    tone: 'code',
  });

  const piiMod: Record<string, ModuleCallRecord[]> = {
    guardrails: [
      {
        callId: 'm1',
        module: 'guardrails',
        operation: 'check_input',
        agentId: 'attendance_manager',
        payload: {},
        status: 'success',
        summary: 'REDACT (pii)',
        startedAt: nowSec - 1,
      },
    ],
  };
  assert.deepEqual(resolveAgentMicroChip('attendance_manager', agent('attendance_manager', 'thinking'), {}, piiMod, null, nowMs), {
    text: 'Redacting PII',
    tone: 'safety',
  });

  const orchMod: Record<string, ModuleCallRecord[]> = {
    tool_orchestration: [
      {
        callId: 'm2',
        module: 'tool_orchestration',
        operation: 'call_tool',
        agentId: 'checkin_agent',
        payload: { tool: 'record_checkin' },
        status: 'running',
        startedAt: nowSec,
      },
    ],
  };
  assert.deepEqual(resolveAgentMicroChip('checkin_agent', agent('checkin_agent', 'thinking'), {}, orchMod, null, nowMs), {
    text: 'Testing record_checkin…',
    tone: 'tool',
  });
});

test('extractLiveDeliverables builds verified code and image deliverable cards', () => {
  const toolCalls: Record<string, ToolCallRecord[]> = {
    code_generator: [
      {
        callId: 'c1',
        toolName: 'write_project_file',
        payload: { path: 'attendance_manager/agent.py' },
        result: { status: 'success' },
        status: 'success',
        startedAt: 100,
      },
      {
        callId: 'c2',
        toolName: 'verify_python_ast',
        payload: { project: 'attendance_manager' },
        result: { status: 'success', ok: true },
        status: 'success',
        startedAt: 105,
      },
    ],
  };
  const moduleCalls: Record<string, ModuleCallRecord[]> = {
    image_generation: [
      {
        callId: 'm1',
        module: 'image_generation',
        operation: 'generate',
        agentId: 'agent_builder',
        payload: { prompt: 'Attendance workspace diagram' },
        result: { count: 1, model: 'gemini-2.5-flash-image', images: [{ url: '/media/images/abc' }] },
        status: 'success',
        startedAt: 110,
      },
    ],
  };

  const deliverables = extractLiveDeliverables(toolCalls, moduleCalls);
  assert.equal(deliverables.length, 2);
  assert.equal(deliverables[0].kind, 'image');
  assert.equal(deliverables[0].urls[0], '/media/images/abc');
  assert.equal(deliverables[1].kind, 'code');
  assert.equal(deliverables[1].verified, true);
  assert.deepEqual(deliverables[1].files, ['agent.py']);
});

test('resolveStudioProgress tracks Builder interview steps and simulation verification', () => {
  const interview = resolveStudioProgress(
    {
      stepIndex: 2,
      total: 7,
      completed: ['discovery', 'io'],
      approved: false,
      phase: 'interview:topology',
      buildStage: null,
      steps: [
        { key: 'discovery', title: 'Use-case discovery', phase: 'Phase 1' },
        { key: 'io', title: 'Inputs & outputs', phase: 'Phase 1' },
        { key: 'topology', title: 'Architecture & topology', phase: 'Phase 2' },
      ],
    },
    'orchestrator',
    { agentOrder: [], agents: {}, toolCalls: {}, moduleCalls: {}, activeRuns: 0, isSimulating: false },
  );
  assert.equal(interview?.label, 'Step 3/7 · Architecture');
  assert.equal(interview?.verified, false);

  const simDone = resolveStudioProgress(null, 'orchestrator', {
    agentOrder: ['agent_builder', 'code_generator'],
    agents: {
      agent_builder: agent('agent_builder', 'idle'),
      code_generator: agent('code_generator', 'idle'),
    },
    toolCalls: {
      code_generator: [
        {
          callId: 'v1',
          toolName: 'verify_python_ast',
          payload: { project: 'attendance_manager' },
          result: { status: 'success', ok: true },
          status: 'success',
          startedAt: 120,
        },
      ],
    },
    moduleCalls: {},
    activeRuns: 0,
    isSimulating: false,
  });
  assert.equal(simDone?.label, 'Step 5/5 · Build & Runtime');
  assert.equal(simDone?.badge, 'Verified ✓');
  assert.equal(simDone?.percent, 100);
});
