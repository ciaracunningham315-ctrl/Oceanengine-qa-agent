import type {ChatResult, TraceEvent, UserRole} from '../../shared/types';
import {projects, roles} from './client';

export type Screen = 'chat' | 'updates';
export type ProjectFilter = string;
export type Turn = {
  id: string;
  question: string;
  result?: ChatResult;
  error?: string;
  trace: TraceEvent[];
  answerDraft?: string;
  draftCitations?: ChatResult['citations'];
};

export type Conversation = {
  id: string;
  role: UserRole;
  project: string;
  updatedAt: number;
  turns: Turn[];
};

export type WorkspacePreferences = {
  role: UserRole;
  screen: Screen;
  filters: Partial<Record<UserRole, ProjectFilter>>;
  active: Partial<Record<UserRole, string>>;
};

const preferencesKey = 'zhixu-workspace-v1';
const conversationStore = 'conversations';
const validRole = (role: unknown): role is UserRole => typeof role === 'string' && Object.hasOwn(roles, role);
const validFilter = (project: unknown): project is ProjectFilter => typeof project === 'string' &&
  (project === 'all' || project === 'unfiled' || Object.hasOwn(projects, project));
const validId = (id: unknown): id is string => typeof id === 'string' &&
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(id);

export const projectGroups = [['all', '全部对话'], ...Object.entries(projects), ['unfiled', '未归档']];

export function readPreferences(): WorkspacePreferences {
  try {
    const saved: Partial<WorkspacePreferences> = JSON.parse(localStorage.getItem(preferencesKey) ?? '{}');
    const active: WorkspacePreferences['active'] = {};
    const filters: WorkspacePreferences['filters'] = {};
    for (const role of Object.keys(roles).filter(validRole)) {
      if (validId(saved?.active?.[role])) active[role] = saved.active[role];
      if (validFilter(saved?.filters?.[role])) filters[role] = saved.filters[role];
    }
    return {role: validRole(saved?.role) ? saved.role : 'general_ops', screen: saved?.screen === 'updates' ? 'updates' : 'chat', active, filters};
  } catch {
    return {role: 'general_ops', screen: 'chat', active: {}, filters: {}};
  }
}

export function writePreferences(preferences: WorkspacePreferences) {
  localStorage.setItem(preferencesKey, JSON.stringify(preferences));
}

export function createConversation(role: UserRole, project: string, id: string = crypto.randomUUID()): Conversation {
  return {id, role, project: project === 'all' ? 'unfiled' : project, updatedAt: Date.now(), turns: []};
}

export function inProject(conversation: Conversation, project: ProjectFilter) {
  return project === 'all' || conversation.project === project;
}

let connection: Promise<IDBDatabase> | undefined;
function storeConnection() {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('zhixu-workspace', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(conversationStore, {keyPath: 'id'});
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => {
    connection = undefined;
    throw error;
  });
  return connection;
}

export async function loadConversations(): Promise<Conversation[]> {
  const db = await storeConnection();
  return new Promise((resolve, reject) => {
    const request = db.transaction(conversationStore).objectStore(conversationStore).getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const stored = (request.result as Conversation[]).filter(c =>
        validId(c?.id) && validRole(c?.role) && validFilter(c?.project) && Array.isArray(c?.turns));
      resolve(stored.map(c => ({
        ...c,
        turns: c.turns.map(({answerDraft: _draft, draftCitations: _citations, ...turn}) =>
          turn.result || turn.error ? turn : {...turn, error: '这次回答没有完成，请重新发送问题。'})
      })).sort((a, b) => b.updatedAt - a.updatedAt));
    };
  });
}

export async function saveConversation(conversation: Conversation, move = false) {
  const db = await storeConnection();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(conversationStore, 'readwrite');
    const store = transaction.objectStore(conversationStore);
    const request = store.get(conversation.id);
    request.onsuccess = () => {
      const previous = request.result as Conversation | undefined;
      if (!previous) {
        store.put(conversation);
        return;
      }
      // Another tab may have saved additional turns since this tab loaded the conversation.
      const turns = new Map(previous.turns.map(turn => [turn.id, turn]));
      for (const incoming of conversation.turns) {
        const saved = turns.get(incoming.id);
        if (!saved || (!saved.result && (incoming.result || (!saved.error && incoming.error)))) {
          turns.set(incoming.id, incoming);
        }
      }
      store.put({
        ...previous,
        project: move ? conversation.project : previous.project,
        updatedAt: Math.max(previous.updatedAt, conversation.updatedAt),
        turns: [...turns.values()],
      });
    };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}
