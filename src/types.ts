export type EntryKind = 'memory' | 'profile' | 'lesson';
export type ProfileKind = 'preference' | 'habit' | 'goal' | 'pattern' | 'personal-detail';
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
  title: string;
  content: string;
  confidence: 'verified' | 'tentative';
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

export type EventStatus = 'created' | 'updated' | 'deleted' | 'forgotten' | 'restored' | 'promoted' | 'faded';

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
  reason?: 'forgotten_evidence' | 'capability_disabled' | 'lesson_limit' | 'lesson_evidence';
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
export type LessonTitle = Pick<Entry, 'id' | 'scope' | 'title' | 'trust' | 'revision'>;
