import { createContext, useContext, useEffect, useRef, useState, ReactNode } from 'react';

export interface PlatformState {
  connected: boolean;
  snapshot: any;
  events: any[];
  agents: any[];
  team: any[];
  providers: any[];
  plugins: any[];
  skills: any[];
  tasks: any[];
  tokens: Record<string, any>;
  refresh: () => void;
}

const PlatformCtx = createContext<PlatformState>({
  connected: false,
  snapshot: null,
  events: [],
  agents: [],
  team: [],
  providers: [],
  plugins: [],
  skills: [],
  tasks: [],
  tokens: {},
  refresh: () => {},
});

export function usePlatform() {
  return useContext(PlatformCtx);
}

const EVENT_TYPES = [
  'agent/status', 'agent/message', 'agent/tool-call', 'agent/tool-result', 'agent/token-usage',
  'agent/error', 'agent/session', 'agent/registered', 'agent/removed',
  'delegation/new', 'delegation/update', 'task/update', 'mail/sent',
  'plugin/status', 'skill/status', 'provider/status', 'audit/context', 'system/log',
];

export function PlatformProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [snapshot, setSnapshot] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [agents, setAgents] = useState<any[]>([]);
  const [team, setTeam] = useState<any[]>([]);
  const [providers, setProviders] = useState<any[]>([]);
  const [plugins, setPlugins] = useState<any[]>([]);
  const [skills, setSkills] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [tokens, setTokens] = useState<Record<string, any>>({});
  const wsRef = useRef<WebSocket | null>(null);

  const refresh = () => {
    fetch('/api/status').then((r) => r.json()).then((s) => setSnapshot(s)).catch(() => {});
    fetch('/api/agents').then((r) => r.json()).then(setAgents).catch(() => {});
    fetch('/api/team').then((r) => r.json()).then((d) => setTeam(d.agents || [])).catch(() => {});
    fetch('/api/providers').then((r) => r.json()).then(setProviders).catch(() => {});
    fetch('/api/plugins').then((r) => r.json()).then(setPlugins).catch(() => {});
    fetch('/api/skills').then((r) => r.json()).then(setSkills).catch(() => {});
    fetch('/api/tasks').then((r) => r.json()).then(setTasks).catch(() => {});
    fetch('/api/tokens').then((r) => r.json()).then(setTokens).catch(() => {});
  };

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 5000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    let ws: WebSocket;
    let retry = 0;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        setConnected(true);
        retry = 0;
      };
      ws.onclose = () => {
        setConnected(false);
        setTimeout(connect, Math.min(1000 * 2 ** retry, 8000));
        retry++;
      };
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'snapshot') {
            setSnapshot(msg.data);
            setAgents(msg.data.agents || []);
            setTeam(msg.data.team || []);
            setProviders(msg.data.providers || []);
            setPlugins(msg.data.plugins || []);
            setSkills(msg.data.skills || []);
            setTasks(msg.data.tasks || []);
            setTokens(msg.data.tokens || {});
            return;
          }
          setEvents((prev) => [...prev.slice(-499), { type: msg.type, data: msg.data, ts: msg.ts }]);
          applyEvent(msg.type, msg.data);
        } catch { /* ignore */ }
      };
    };
    connect();
    return () => {
      try {
        ws?.close();
      } catch { /* ignore */ }
    };
  }, []);

  function applyEvent(type: string, data: any) {
    switch (type) {
      case 'agent/status':
        setAgents((prev) => {
          const idx = prev.findIndex((a) => a.id === data.agentId);
          if (idx < 0) return prev;
          const next = [...prev];
          next[idx] = { ...next[idx], status: data.status, phase: data.phase, model: data.model, provider: data.provider, queueDepth: data.queueDepth, lastActivity: data.lastActivity, currentTask: data.currentTask, error: data.error };
          return next;
        });
        setTeam((prev) => {
          const idx = prev.findIndex((a) => a.id === data.agentId);
          if (idx < 0) return prev;
          const next = [...prev];
          next[idx] = { ...next[idx], status: data.status, phase: data.phase, queueDepth: data.queueDepth, lastActivity: data.lastActivity, currentTask: data.currentTask };
          return next;
        });
        break;
      case 'agent/registered':
        refresh();
        break;
      case 'agent/removed':
        refresh();
        break;
      case 'agent/token-usage':
        setTokens((prev) => {
          const cur = prev[data.agentId] || { promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0 };
          return {
            ...prev,
            [data.agentId]: {
              promptTokens: cur.promptTokens + data.promptTokens,
              completionTokens: cur.completionTokens + data.completionTokens,
              totalTokens: cur.totalTokens + data.totalTokens,
              calls: cur.calls + 1,
            },
          };
        });
        break;
      case 'task/update':
        setTasks((prev) => {
          const idx = prev.findIndex((t) => t.id === data.taskId);
          if (idx < 0) return prev;
          const next = [...prev];
          next[idx] = { ...next[idx], status: data.status };
          return next;
        });
        break;
      case 'plugin/status':
        setPlugins((prev) => {
          const idx = prev.findIndex((p) => p.name === data.name);
          if (idx < 0) return prev;
          const next = [...prev];
          next[idx] = { ...next[idx], status: data.status, error: data.error };
          return next;
        });
        break;
      case 'skill/status':
        setSkills((prev) => prev.map((s) => (s.name === data.name ? { ...s, enabled: data.enabled } : s)));
        break;
      case 'provider/status':
        setProviders((prev) =>
          prev.map((p) =>
            p.id === data.provider
              ? { ...p, breaker: { status: data.breaker, reason: data.error }, quota: { ...(p.quota || {}), remaining: data.remaining, resetAt: data.resetAt } }
              : p,
          ),
        );
        break;
      default:
        break;
    }
  }

  return (
    <PlatformCtx.Provider value={{ connected, snapshot, events, agents, team, providers, plugins, skills, tasks, tokens, refresh }}>
      {children}
    </PlatformCtx.Provider>
  );
}
