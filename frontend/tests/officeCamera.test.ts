import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMERA_VIEW_PRESETS,
  clampPanTarget,
  computeCameraViewPosition,
  computeCampusPanBounds,
  getOfficeRotationCenter,
  stepOrbitAzimuth,
} from '../src/components/office/officeCamera.ts';
import { layoutOffice } from '../src/components/office/officeLayout.ts';
import type { AgentMeta } from '../src/types/telemetry.ts';

function makeAgents(ids: string[]): Record<string, AgentMeta> {
  return Object.fromEntries(
    ids.map((id) => [
      id,
      {
        id,
        role: id,
        parentId: id === 'agent_builder' ? null : 'agent_builder',
        systemPrompt: '',
        description: '',
        model: 'gemini-3.6-flash',
        state: 'idle',
        createdAt: 0,
        lastActiveAt: 0,
        tokens: { prompt: 0, completion: 0, total: 0 },
        toolCallCount: 0,
      },
    ]),
  );
}

test('computeCampusPanBounds covers the entire office and every edge external module center', () => {
  const agentIds = ['agent_builder', 'code_generator', 'attendance_manager'];
  const modules = [
    'short_term_memory',
    'long_term_memory',
    'vector_db',
    'agentic_rag',
    'guardrails',
    'intent_detection',
    'auditability',
    'finops',
    'promptops',
    'image_generation',
    'tool_orchestration',
    'connectors',
  ];
  const layout = layoutOffice(agentIds, makeAgents(agentIds), modules);
  const bounds = computeCampusPanBounds(layout);

  // Every external platform center and edge station stays well inside pan bounds (zero cropping)
  for (const zone of layout.zones) {
    const clamped = clampPanTarget(zone.center, bounds);
    assert.deepEqual(clamped, zone.center, `expected ${zone.id} center to be reachable`);
  }
  for (const [id, pos] of Object.entries(layout.stations)) {
    const clamped = clampPanTarget([pos[0], Math.max(bounds.minY, pos[1]), pos[2]], bounds);
    assert.equal(clamped[0], pos[0], `expected station ${id} X to be reachable`);
    assert.equal(clamped[2], pos[2], `expected station ${id} Z to be reachable`);
  }

  // Far out-of-bounds target is clamped cleanly back to campus boundaries
  const extreme = clampPanTarget([9999, -50, -9999], bounds);
  assert.equal(extreme[0], bounds.maxX);
  assert.equal(extreme[1], bounds.minY);
  assert.equal(extreme[2], bounds.minZ);
});

test('CAMERA_VIEW_PRESETS and stepOrbitAzimuth support full 360-degree camera rotation preserving target & distance', () => {
  const target: [number, number, number] = [5, 1, -4];
  const currentPos: [number, number, number] = [15, 11, 6];
  const bounds = { minDistance: 4.2, maxDistance: 120 };

  const expectedDist = Math.hypot(currentPos[0] - target[0], currentPos[1] - target[1], currentPos[2] - target[2]);

  // Every preset preserves target & zoom distance cleanly
  for (const preset of CAMERA_VIEW_PRESETS) {
    const next = computeCameraViewPosition(currentPos, target, preset.dir, bounds);
    const nextDist = Math.hypot(next[0] - target[0], next[1] - target[1], next[2] - target[2]);
    assert.ok(Math.abs(nextDist - expectedDist) < 1e-6, `preset ${preset.id} must preserve zoom distance`);
  }

  // Four 90-degree azimuth steps complete a full 360-degree orbit back to start
  let pos: [number, number, number] = currentPos;
  for (let i = 0; i < 4; i++) {
    pos = stepOrbitAzimuth(pos, target, Math.PI / 2);
  }
  assert.ok(Math.abs(pos[0] - currentPos[0]) < 1e-6);
  assert.ok(Math.abs(pos[1] - currentPos[1]) < 1e-6);
  assert.ok(Math.abs(pos[2] - currentPos[2]) < 1e-6);
});

test('getOfficeRotationCenter anchors orbit around the Human AI Office center instead of outer north campus', () => {
  const layout = layoutOffice(
    ['agent_builder', 'research_lead', 'code_writer'],
    makeAgents(['agent_builder', 'research_lead', 'code_writer']),
    ['memory', 'tools', 'knowledge', 'ops', 'media'],
  );

  const center = getOfficeRotationCenter(layout);
  const commandZone = layout.zones.find((z) => z.kind === 'command');
  assert.ok(commandZone);
  assert.deepEqual(center, [commandZone.center[0], 0.9, commandZone.center[2]]);
  assert.notDeepEqual(center, layout.center);
});
