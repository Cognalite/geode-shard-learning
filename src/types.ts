export type EntryKind = 'learning' | 'profile';
/** `mistake`: pitfalls and verified fixes (reflection or owner). `fact`: explicit owner requests only. */
export type LearningKind = 'mistake' | 'fact';
export type ProfileKind = 'preference' | 'habit' | 'goal' | 'pattern';
/** `faded` is the cold tier: stored and searchable, out of automatic context, never deleted for age. */
export type EntryState = 'active' | 'faded' | 'forgotten' | 'deleted';

/** The host derives this from persisted messages; model input cannot supply provenance. */
export interface Source {
  chatId: string;
  runId?: string;
  messageIds?: string[];
  through: number;
  from?: number;
  capturedAt: number;
  trust?: 'untrusted';
  verifiedFix?: boolean | { failureMessageId: string; fixMessageId: string };
  successfulTools?: boolean;
  outcome?: 'completed' | 'failed' | 'interrupted' | 'stopped' | 'checkpoint';
  available?: boolean;
  chatTitle?: string;
  sourceTarget?:
    | { kind: 'chat'; chatId: string }
    | { kind: 'worker'; rootChatId: string; workerId: string }
    | { kind: 'automation'; automationId: string; runId: string; workerId?: string };
}

export interface Draft {
  kind: EntryKind;
  /** Required on `learning` entries, disallowed on `profile` entries. */
  learningKind?: LearningKind;
  title: string;
  content: string;
  confidence: 'verified' | 'tentative';
  /** Required on `profile` entries, disallowed on `learning` entries. */
  profileKind?: ProfileKind;
  tags?: string[];
}

export interface Entry extends Draft {
  id: string;
  scope: string;
  state: EntryState;
  revision: number;
  createdAt: number;
  updatedAt: number;
  sources: Source[];
  trust?: 'untrusted';
  /** Creation, update, restore and full-body reads only; never passive title impressions. */
  lastUsedAt?: number;
  promotedFrom?: { id: string; scope: string };
  truncated?: boolean;
}

export interface MutationInput extends Partial<Draft> {
  operation: 'create' | 'update' | 'delete' | 'forget' | 'undo' | 'promote';
  id?: string;
  expectedRevision?: number;
  targetRevision?: number;
  actionId?: string;
}

/** `reactivated`: a faded learning returned to `active` because it was read in full. */
export type EventStatus = 'created' | 'updated' | 'deleted' | 'forgotten' | 'restored' | 'promoted' | 'faded' | 'reactivated';

export interface Revision {
  entryId: string;
  scope: string;
  revision: number;
  operation: EventStatus;
  at: number;
  snapshot: Entry;
}

export interface LearningEvent {
  id: string;
  scope: string;
  entryId: string;
  kind: EntryKind;
  status: EventStatus;
  title: string;
  summary: string;
  createdAt: number;
  source?: Source;
}

export interface MutationResult {
  status: 'applied' | 'unchanged' | 'suppressed' | 'candidate';
  reason?: 'forgotten_evidence' | 'capability_disabled' | 'learning_limit' | 'learning_evidence';
  entry?: Entry;
  event?: LearningEvent;
}

export interface Selection {
  provider: string;
  model: string;
  effort?: string;
  options?: Record<string, unknown>;
}

export interface FeatureSettings { enabled: boolean; selection?: Selection }
export interface LearningSettings {
  selfImprovement: FeatureSettings;
  personalization: FeatureSettings;
}
export type SettingsPatch = { [K in keyof LearningSettings]?: boolean | { enabled?: boolean; selection?: Selection | null } };
/** What recall and title search return for a learning; the body is read by ID. */
export type LearningTitle = Pick<Entry, 'id' | 'scope' | 'title' | 'trust' | 'revision' | 'state'> & { learningKind: LearningKind };

export interface PendingLearningCandidate {
  topic: string;
  title: string;
  content: string;
  confidence: 'verified' | 'tentative';
  tags?: string[];
  chatCount: number;
  updatedAt: number;
}

export interface PendingSkillCandidate {
  topic: string;
  description?: string;
  chatCount: number;
  updatedAt: number;
}

export interface ScopeInfo {
  scope: string;
  name: string;
  folder?: string;
  available?: boolean;
}

export interface ReflectionJobSummary {
  id: string;
  feature: 'selfImprovement' | 'personalization';
  scope: string;
  chatId: string;
  rootChatId: string;
  historyEpoch?: number;
  selection: Selection;
  source: Source;
  outcome: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  next: number;
  applied: number;
  skipped: string[];
  error?: string;
  createdAt?: number;
  updatedAt?: number;
}
