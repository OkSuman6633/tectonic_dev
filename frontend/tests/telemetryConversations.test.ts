import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyTelemetrySnapshot, useTelemetryStore } from '../src/store/useTelemetryStore.ts';
import { layoutOffice } from '../src/components/office/officeLayout.ts';
import type { TelemetryEvent } from '../src/types/telemetry.ts';

describe('useTelemetryStore per-conversation 3D snapshots', () => {
  it('clears the 3D scene for a new conversation while keeping catalog metadata', () => {
    const store = useTelemetryStore.getState();
    store.clearForConversation();

    const events: TelemetryEvent[] = [
      {
        type: 'AGENT_CREATED',
        seq: 1,
        timestamp: 100,
        id: 'agent_builder',
        role: 'agent_builder',
        parent_id: null,
        system_prompt: 'Build agents',
        description: 'Root builder',
        model: 'gemini-3.6-flash',
      },
      {
        type: 'MODULE_REGISTERED',
        seq: 0,
        timestamp: 100,
        module: 'guardrails',
        label: 'Guardrails',
        description: 'Safety checks',
        category: 'safety',
        operations: [],
      },
      {
        type: 'AGENT_STATE_CHANGE',
        seq: 2,
        timestamp: 101,
        id: 'agent_builder',
        state: 'thinking',
      },
    ];

    store.ingest(events);
    let state = useTelemetryStore.getState();
    assert.deepEqual(state.agentOrder, ['agent_builder']);
    assert.deepEqual(state.moduleOrder, ['guardrails']);

    // Export snapshot for Conversation A
    const convASnapshot = state.exportSnapshot();
    assert.deepEqual(convASnapshot.agentOrder, ['agent_builder']);
    assert.deepEqual(convASnapshot.moduleOrder, ['guardrails']);

    // Start New Chat -> 3D module must become completely empty
    store.clearForConversation();
    state = useTelemetryStore.getState();
    assert.deepEqual(state.agentOrder, []);
    assert.deepEqual(state.moduleOrder, []);
    assert.deepEqual(Object.keys(state.agents), []);
    assert.deepEqual(Object.keys(state.modules), []);

    // When a new conversation runs, catalog metadata hydrates agents/modules without stubbing
    store.ingest([
      {
        type: 'AGENT_STATE_CHANGE',
        seq: 3,
        timestamp: 200,
        id: 'agent_builder',
        state: 'thinking',
      },
    ]);
    state = useTelemetryStore.getState();
    assert.deepEqual(state.agentOrder, ['agent_builder']);
    assert.equal(state.agents.agent_builder.description, 'Root builder');
    assert.equal(state.agents.agent_builder.stub, false);

    // Reload Conversation A -> restores its exact 3D view and normalizes transient states to idle
    store.restoreSnapshot(convASnapshot);
    state = useTelemetryStore.getState();
    assert.deepEqual(state.agentOrder, ['agent_builder']);
    assert.deepEqual(state.moduleOrder, ['guardrails']);
    assert.equal(state.agents.agent_builder.state, 'idle');

    // Empty snapshot restores clean empty 3D view and bumps conversationEpoch
    const prevEpoch = useTelemetryStore.getState().conversationEpoch;
    store.restoreSnapshot(emptyTelemetrySnapshot());
    state = useTelemetryStore.getState();
    assert.deepEqual(state.agentOrder, []);
    assert.deepEqual(state.moduleOrder, []);
    assert.equal(state.conversationEpoch, prevEpoch + 1);
    store.disconnect();
  });

  it('produces an empty 3D office layout with zero desks and stations for a new conversation', () => {
    const emptyLayout = layoutOffice([], {}, []);
    assert.deepEqual(Object.keys(emptyLayout.desks), []);
    assert.deepEqual(Object.keys(emptyLayout.stations), []);
  });

  it('suppresses stale HELLO replay on reconnect while capturing catalog metadata and live post-replay events', () => {
    class MockWebSocket {
      static instances: MockWebSocket[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      url: string;
      constructor(url: string) {
        this.url = url;
        MockWebSocket.instances.push(this);
      }
      close() {
        this.onclose?.();
      }
    }

    const origWindow = (globalThis as any).window;
    const origWS = (globalThis as any).WebSocket;
    const origRaf = (globalThis as any).requestAnimationFrame;
    const origCancelRaf = (globalThis as any).cancelAnimationFrame;

    (globalThis as any).window = {
      location: { protocol: 'http:', host: 'localhost:8000' },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    };
    (globalThis as any).WebSocket = MockWebSocket;
    (globalThis as any).requestAnimationFrame = (cb: () => void) => {
      cb();
      return 1;
    };
    (globalThis as any).cancelAnimationFrame = () => {};

    try {
      const store = useTelemetryStore.getState();
      store.disconnect();
      store.clearForConversation();
      store.setRecoverySince(null);
      store.connect();

      const ws = MockWebSocket.instances.at(-1)!;
      ws.onopen?.();

      // Server greets with HELLO, replays old agents/modules + old turn events, then sends REPLAY_END.
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'HELLO',
          seq: 0,
          timestamp: 1000,
          server_id: 'srv-1',
          latest_seq: 5,
        }),
      });
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'AGENT_CREATED',
          seq: 1,
          timestamp: 100,
          id: 'social_media_content_ideation',
          role: 'social_media_content_ideation',
          parent_id: null,
          description: 'Social media strategist',
          model: 'gemini-3.6-flash',
        }),
      });
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'MODULE_REGISTERED',
          seq: 0,
          timestamp: 100,
          module: 'guardrails',
          label: 'Guardrails',
          description: 'Safety checks',
          category: 'safety',
          operations: [],
        }),
      });
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'AGENT_STATE_CHANGE',
          seq: 5,
          timestamp: 100,
          id: 'social_media_content_ideation',
          state: 'thinking',
        }),
      });
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'REPLAY_END',
          seq: 0,
          timestamp: 1001,
        }),
      });

      // Fresh conversation stays empty in 3D, while catalog metadata is cached.
      let state = useTelemetryStore.getState();
      assert.deepEqual(state.agentOrder, []);
      assert.deepEqual(state.moduleOrder, []);
      assert.equal(state.agentCatalog.social_media_content_ideation.description, 'Social media strategist');
      assert.equal(state.moduleCatalog.guardrails.label, 'Guardrails');

      // Live events after REPLAY_END hydrate from catalog into the active conversation's 3D scene.
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'AGENT_STATE_CHANGE',
          seq: 6,
          timestamp: 1002,
          id: 'social_media_content_ideation',
          state: 'thinking',
        }),
      });
      state = useTelemetryStore.getState();
      assert.deepEqual(state.agentOrder, ['social_media_content_ideation']);
      assert.equal(state.agents.social_media_content_ideation.stub, false);

      store.disconnect();
    } finally {
      (globalThis as any).window = origWindow;
      (globalThis as any).WebSocket = origWS;
      (globalThis as any).requestAnimationFrame = origRaf;
      (globalThis as any).cancelAnimationFrame = origCancelRaf;
    }
  });
});
