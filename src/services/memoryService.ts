import type { ChatMessage } from '../types/overlay';
import { readPersistedMemoryRaw, writePersistedMemoryRaw } from './tauriBridge';

export interface AgentMemoryStore {
  facts: string[];
  history: ChatMessage[];
}

const MAX_FACTS = 40;
const MAX_HISTORY = 24;

export const EMPTY_MEMORY_STORE: AgentMemoryStore = {
  facts: [],
  history: [],
};

export async function loadAgentMemory(): Promise<AgentMemoryStore> {
  try {
    const raw = await readPersistedMemoryRaw();
    if (!raw.trim()) return { facts: [], history: [] };
    const parsed = JSON.parse(raw) as Partial<AgentMemoryStore>;
    const facts = Array.isArray(parsed.facts)
      ? parsed.facts.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).slice(0, MAX_FACTS)
      : [];
    const history = Array.isArray(parsed.history)
      ? parsed.history
          .filter(
            (m): m is ChatMessage =>
              Boolean(m) &&
              typeof m.id === 'string' &&
              (m.role === 'user' || m.role === 'assistant' || m.role === 'system') &&
              typeof m.content === 'string',
          )
          .slice(-MAX_HISTORY)
      : [];
    return { facts, history };
  } catch (err) {
    console.warn('Failed to load agent memory:', err);
    return { facts: [], history: [] };
  }
}

export async function saveAgentMemory(store: AgentMemoryStore): Promise<void> {
  const sanitized: AgentMemoryStore = {
    facts: Array.from(new Set(store.facts.map((f) => f.trim()).filter(Boolean))).slice(0, MAX_FACTS),
    history: store.history.filter((m) => m.content.trim().length > 0).slice(-MAX_HISTORY),
  };
  await writePersistedMemoryRaw(JSON.stringify(sanitized, null, 2));
}
