import type { SkillSummary } from '@geode/ui';
import type {
  Entry,
  LearningEvent,
  LearningSettings,
  PendingLearningCandidate,
  PendingSkillCandidate,
  ProfileKind,
  ReflectionJobSummary,
  Revision,
  ScopeInfo,
} from '../src/types';

export interface LearningSkillSummary extends SkillSummary {
  skillMd?: string;
  files?: string[];
}

export interface LearningState {
  entries: Entry[];
  revisions: Revision[];
  events: LearningEvent[];
  pendingLearnings: PendingLearningCandidate[];
  pendingSkills: PendingSkillCandidate[];
  scopes: ScopeInfo[];
  settings: LearningSettings;
  skills: LearningSkillSummary[];
  jobs: ReflectionJobSummary[];
}

export async function readResponse<T>(response: Response): Promise<T> {
  const value = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || value === null) {
    throw new Error(value?.error || `Learning could not complete that (${response.status}).`);
  }
  return value;
}

export function jsonPost(input: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) };
}

export function cloneSettings(settings: LearningSettings): LearningSettings {
  return {
    selfImprovement: {
      enabled: settings.selfImprovement.enabled,
      ...(settings.selfImprovement.selection ? { selection: { ...settings.selfImprovement.selection } } : {}),
    },
    personalization: {
      enabled: settings.personalization.enabled,
      ...(settings.personalization.selection ? { selection: { ...settings.personalization.selection } } : {}),
    },
  };
}

export function settingsSignature(settings: LearningSettings | null | undefined): string {
  if (!settings) return '';
  const norm = (f: LearningSettings['selfImprovement']) => ({
    enabled: f.enabled,
    provider: f.selection?.provider ?? '',
    model: f.selection?.model ?? '',
    effort: f.selection?.effort ?? '',
  });
  return JSON.stringify([norm(settings.selfImprovement), norm(settings.personalization)]);
}

export const dateTime = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function relativeTime(at: number, now = Date.now()): string {
  if (!at || !Number.isFinite(at)) return '';
  const diff = now - at;
  if (diff < 45_000) return 'just now';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(diff / 3_600_000);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(diff / 86_400_000);
  if (days < 30) return `${days}d ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: days > 300 ? 'numeric' : undefined });
}

export const kindLabel = (entry: Pick<Entry, 'kind' | 'learningKind'>) =>
  entry.kind === 'profile' ? 'Profile' : entry.learningKind === 'mistake' ? 'Mistake' : 'Fact';

const profileLabels: Record<ProfileKind, string> = {
  preference: 'Preference',
  habit: 'Habit',
  goal: 'Goal',
  pattern: 'Pattern',
};

export const profileKindLabel = (kind?: ProfileKind) => (kind ? profileLabels[kind] ?? kind : 'Profile');

export function eventStatusMeta(status: LearningEvent['status']): { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'; dot?: boolean } {
  switch (status) {
    case 'created': return { label: 'Created', tone: 'accent' };
    case 'updated': return { label: 'Updated', tone: 'accent' };
    case 'faded': return { label: 'Went cold', tone: 'neutral', dot: true };
    case 'reactivated': return { label: 'Reactivated', tone: 'success' };
    case 'forgotten': return { label: 'Forgotten', tone: 'warning' };
    case 'restored': return { label: 'Restored', tone: 'success' };
    case 'promoted': return { label: 'Promoted', tone: 'accent' };
    case 'deleted': return { label: 'Removed', tone: 'neutral' };
  }
}

export function scopeDisplayName(scope: string, scopes: readonly ScopeInfo[]): string {
  if (scope === 'global') return 'Global';
  return scopes.find(item => item.scope === scope)?.name ?? scope;
}

export function compactPath(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return path;
  return `…/${parts.slice(-3).join('/')}`;
}

export function effortDisplayLabel(effort: string): string {
  if (!effort) return 'Task default';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}
