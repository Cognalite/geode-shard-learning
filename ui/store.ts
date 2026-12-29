import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useConnection, useModuleEvent, useModuleRoute } from '@geode/ui';
import type { FeatureSettings, LearningSettings, MutationInput, MutationResult, ScopeInfo } from '../src/types';
import { cloneSettings, jsonPost, readResponse, settingsSignature, type LearningState } from './state';

export type ModuleRouteFn = (init?: RequestInit, requestPath?: string) => Promise<Response>;

export interface JumpTarget {
  tab: 'learnings' | 'profile' | 'skills';
  id: string;
  scope?: string;
}

export interface LearningStoreSnapshot {
  scope: string;
  state: LearningState | null;
  scopes: ScopeInfo[];
  loading: boolean;
  error: string;
  settingsSaved: LearningSettings | null;
  settingsDraft: LearningSettings | null;
  settingsError: string;
  jumpTarget: JumpTarget | null;
}

function createLearningStore() {
  let snapshot: LearningStoreSnapshot = {
    scope: 'global',
    state: null,
    scopes: [{ scope: 'global', name: 'Global' }],
    loading: true,
    error: '',
    settingsSaved: null,
    settingsDraft: null,
    settingsError: '',
    jumpTarget: null,
  };

  const listeners = new Set<() => void>();
  let generation = 0;
  let inFlight: { scope: string; promise: Promise<void> } | null = null;
  let inFlightSave: Promise<void> | null = null;
  let pendingChangedTimer: ReturnType<typeof setTimeout> | undefined;
  let lastConnectedRoute: ModuleRouteFn | null = null;
  let lastConnectionState = '';
  let activeSubscribers = 0;

  const emit = (patch: Partial<LearningStoreSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  };

  const isSettingsDirty = () =>
    !!snapshot.settingsSaved && !!snapshot.settingsDraft &&
    settingsSignature(snapshot.settingsSaved) !== settingsSignature(snapshot.settingsDraft);

  const load = async (route: ModuleRouteFn, options: { scope?: string; force?: boolean } = {}): Promise<void> => {
    const targetScope = options.scope ?? snapshot.scope;
    if (!options.force && inFlight && inFlight.scope === targetScope) {
      return inFlight.promise;
    }
    const version = ++generation;
    emit({ loading: true });
    const promise = (async () => {
      try {
        const response = await route(undefined, `/state?scope=${encodeURIComponent(targetScope)}`);
        const next = await readResponse<LearningState>(response);
        if (version !== generation) return;
        const dirty = isSettingsDirty();
        emit({
          scope: targetScope,
          state: next,
          scopes: next.scopes.length ? next.scopes : [{ scope: 'global', name: 'Global' }],
          loading: false,
          error: '',
          settingsError: '',
          ...(dirty
            ? {}
            : { settingsSaved: cloneSettings(next.settings), settingsDraft: cloneSettings(next.settings) }),
        });
      } catch (reason) {
        if (version !== generation) return;
        const message = reason instanceof Error ? reason.message : 'Learning data could not be loaded.';
        emit({
          loading: false,
          error: message,
          ...(snapshot.settingsDraft ? {} : { settingsError: message }),
        });
      }
    })();
    inFlight = { scope: targetScope, promise };
    try {
      await promise;
    } finally {
      if (inFlight?.promise === promise) inFlight = null;
    }
  };

  const setScope = (scope: string, route: ModuleRouteFn) => {
    if (scope === snapshot.scope && snapshot.state) return;
    emit({ scope, error: '' });
    void load(route, { scope, force: true });
  };

  const scheduleRefresh = (route: ModuleRouteFn) => {
    if (pendingChangedTimer !== undefined) return;
    pendingChangedTimer = setTimeout(() => {
      pendingChangedTimer = undefined;
      void load(route, { force: true });
    }, 25);
  };

  const ensureLoaded = (route: ModuleRouteFn, connection: string) => {
    const connChanged = connection !== lastConnectionState || route !== lastConnectedRoute;
    if (!connChanged && (snapshot.state || inFlight)) return;
    lastConnectionState = connection;
    lastConnectedRoute = route;
    void load(route, { force: connChanged && !!snapshot.state });
  };

  const attach = (route: ModuleRouteFn, connection: string): (() => void) => {
    const first = activeSubscribers === 0;
    activeSubscribers++;
    if (first) {
      lastConnectionState = connection;
      lastConnectedRoute = route;
      void load(route, { force: true });
    } else {
      ensureLoaded(route, connection);
    }
    return () => {
      activeSubscribers = Math.max(0, activeSubscribers - 1);
      if (activeSubscribers === 0 && pendingChangedTimer !== undefined) {
        clearTimeout(pendingChangedTimer);
        pendingChangedTimer = undefined;
      }
    };
  };

  const updateSettings = (key: keyof LearningSettings, patch: Partial<FeatureSettings>) => {
    if (!snapshot.settingsDraft) return;
    const next = cloneSettings(snapshot.settingsDraft);
    next[key] = { ...next[key], ...patch };
    if (!next[key].selection) delete next[key].selection;
    emit({ settingsDraft: next, settingsError: '' });
  };

  const saveSettings = async (route: ModuleRouteFn): Promise<void> => {
    if (inFlightSave) return inFlightSave;
    if (!snapshot.settingsDraft || !isSettingsDirty()) return;
    const submitted = cloneSettings(snapshot.settingsDraft);
    const submittedSig = settingsSignature(submitted);
    const task = (async () => {
      const payload = Object.fromEntries(
        Object.entries(submitted).map(([key, value]) => [key, { enabled: value.enabled, selection: value.selection ?? null }]),
      );
      const saved = await readResponse<LearningSettings>(await route(jsonPost(payload), '/settings'));
      const currentSig = settingsSignature(snapshot.settingsDraft);
      emit({
        settingsSaved: cloneSettings(saved),
        settingsDraft: currentSig === submittedSig ? cloneSettings(saved) : snapshot.settingsDraft,
        settingsError: '',
        ...(snapshot.state ? { state: { ...snapshot.state, settings: cloneSettings(saved) } } : {}),
      });
    })();
    inFlightSave = task;
    try {
      await task;
    } finally {
      if (inFlightSave === task) inFlightSave = null;
    }
  };

  const discardSettings = () => {
    if (!snapshot.settingsSaved) return;
    emit({ settingsDraft: cloneSettings(snapshot.settingsSaved), settingsError: '' });
  };

  const mutate = async (route: ModuleRouteFn, input: MutationInput, scopeOverride?: string): Promise<MutationResult> => {
    const targetScope = scopeOverride ?? snapshot.scope;
    const result = await readResponse<MutationResult>(await route(jsonPost({ ...input, scope: targetScope }), '/mutate'));
    await load(route, { scope: snapshot.scope, force: true });
    return result;
  };

  const approveCandidate = async (route: ModuleRouteFn, topic: string): Promise<MutationResult> => {
    const result = await readResponse<MutationResult>(await route(jsonPost({ scope: snapshot.scope, topic }), '/candidates/approve'));
    await load(route, { scope: snapshot.scope, force: true });
    return result;
  };

  const dismissCandidate = async (route: ModuleRouteFn, kind: 'learning' | 'skill', topic: string): Promise<void> => {
    await readResponse(await route(jsonPost({ scope: snapshot.scope, kind, topic }), '/candidates/dismiss'));
    await load(route, { scope: snapshot.scope, force: true });
  };

  const mutateSkill = async (route: ModuleRouteFn, mutation: { operation: 'delete' | 'revert'; sourceId: string; backupId?: string }): Promise<{ operation: string; deleted?: boolean }> => {
    const result = await readResponse<{ operation: string; deleted?: boolean }>(await route(jsonPost(mutation), '/skills'));
    await load(route, { scope: snapshot.scope, force: true });
    return result;
  };

  const jumpToKnowledgeItem = (target: JumpTarget, route: ModuleRouteFn) => {
    emit({ jumpTarget: target });
    if (target.scope && target.scope !== snapshot.scope) {
      setScope(target.scope, route);
    }
    const knowledgeTab = document.getElementById('shard-tab-settings-learning.knowledge');
    if (knowledgeTab instanceof HTMLElement) knowledgeTab.click();
  };

  const consumeJumpTarget = () => {
    if (snapshot.jumpTarget) emit({ jumpTarget: null });
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    isSettingsDirty,
    load,
    setScope,
    scheduleRefresh,
    ensureLoaded,
    attach,
    updateSettings,
    saveSettings,
    discardSettings,
    mutate,
    approveCandidate,
    dismissCandidate,
    mutateSkill,
    jumpToKnowledgeItem,
    consumeJumpTarget,
  };
}

export const learningStore = createLearningStore();

export function useLearningStore() {
  const route = useModuleRoute('/');
  const connection = useConnection();
  const snapshot = useSyncExternalStore(learningStore.subscribe, learningStore.getSnapshot, learningStore.getSnapshot);

  useEffect(() => learningStore.attach(route, connection), [route, connection]);

  useModuleEvent('changed', useCallback(() => {
    learningStore.scheduleRefresh(route);
  }, [route]));

  return { snapshot, route, store: learningStore };
}
