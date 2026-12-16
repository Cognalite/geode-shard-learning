import type { SkillSummary } from '@geode/ui';
import type { Entry, LearningEvent, LearningSettings, Revision } from '../src/types';

export interface LearningState {
  entries: Entry[];
  revisions: Revision[];
  events: LearningEvent[];
  scopes: { scope: string; name: string; available?: boolean }[];
  settings: LearningSettings;
  skills: SkillSummary[];
}

export async function readResponse<T>(response: Response): Promise<T> {
  const value = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(value.error || 'Learning could not be updated. Try again.');
  return value;
}

export function jsonPost(input: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) };
}

export const monthKey = (at: number) => new Date(at).getFullYear() + '-' + String(new Date(at).getMonth() + 1).padStart(2, '0');
export const monthLabel = (month: string) => new Date(month + '-01T12:00:00').toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
export const dateTime = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
