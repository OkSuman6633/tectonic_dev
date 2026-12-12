import { create } from 'zustand';
import {
  disconnectDataSource,
  disconnectMcpServer,
  fetchConnections,
  fetchConnectorCatalog,
  fetchMcpServers,
  refreshMcpServer,
  updateMcpServer,
  type UpdateMcpPayload,
} from '../services/connectorsApi';
import type { ConnectionSummary, ConnectorSpec, McpServerSummary } from '../types/connectors';

/** The account's external data sources & MCP servers: shared by External Tools and chat notices. */
interface ConnectorsState {
  catalog: ConnectorSpec[];
  connections: ConnectionSummary[];
  mcpServers: McpServerSummary[];
  loaded: boolean;
  error: string | null;
  load: () => Promise<void>;
  disconnect: (connector: string, connection?: string) => Promise<void>;
  disconnectMcp: (serverId: string) => Promise<void>;
  toggleMcp: (serverId: string, enabled: boolean) => Promise<void>;
  refreshMcp: (serverId: string) => Promise<void>;
  reconnectMcp: (serverId: string, body: UpdateMcpPayload) => Promise<void>;
  /** The active connection of a data source, if any. */
  active: (connector: string, connection?: string) => ConnectionSummary | undefined;
}

export const useConnectorsStore = create<ConnectorsState>()((set, get) => ({
  catalog: [],
  connections: [],
  mcpServers: [],
  loaded: false,
  error: null,

  load: async () => {
    try {
      const [catalog, connections, mcpServers] = await Promise.all([
        fetchConnectorCatalog(),
        fetchConnections(),
        fetchMcpServers().catch(() => [] as McpServerSummary[]),
      ]);
      set({ catalog, connections, mcpServers, loaded: true, error: null });
    } catch (err: any) {
      set({ loaded: true, error: err?.message || 'Could not load external tools' });
    }
  },

  disconnect: async (connector, connection = 'default') => {
    await disconnectDataSource(connector, connection);
    await get().load();
  },

  disconnectMcp: async (serverId) => {
    await disconnectMcpServer(serverId);
    await get().load();
  },

  toggleMcp: async (serverId, enabled) => {
    await updateMcpServer(serverId, { enabled });
    await get().load();
  },

  refreshMcp: async (serverId) => {
    await refreshMcpServer(serverId);
    await get().load();
  },

  reconnectMcp: async (serverId, body) => {
    await updateMcpServer(serverId, body);
    await get().load();
  },

  active: (connector, connection = 'default') =>
    get().connections.find((c) => c.connector === connector && c.connection === connection && c.status === 'active'),
}));
