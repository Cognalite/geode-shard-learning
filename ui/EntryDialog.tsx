import { useEffect, useState, type KeyboardEvent } from 'react';
import { Button, Dialog, Field, Notice, SegmentedControl, Select, TextField } from '@geode/ui';
import type { Draft, Entry, ProfileKind } from '../src/types';

export type CreateKindChoice = 'mistake' | 'fact' | 'profile';

const KIND_OPTIONS = [
  { value: 'mistake', label: 'Mistake' },
  { value: 'fact', label: 'Fact' },
  { value: 'profile', label: 'Profile' },
] as const;

const CONFIDENCE_OPTIONS = [
  { value: 'verified', label: 'Verified' },
  { value: 'tentative', label: 'Tentative' },
];

const PROFILE_KIND_OPTIONS: { value: ProfileKind; label: string }[] = [
  { value: 'preference', label: 'Preference' },
  { value: 'habit', label: 'Habit' },
  { value: 'goal', label: 'Goal' },
  { value: 'pattern', label: 'Pattern' },
];

function initialKindChoice(initial: Entry | undefined, defaultKind: CreateKindChoice): CreateKindChoice {
  if (!initial) return defaultKind;
  if (initial.kind === 'profile') return 'profile';
  return initial.learningKind === 'mistake' ? 'mistake' : 'fact';
}

export interface EntryDialogProps {
  open: boolean;
  initial?: Entry;
  defaultKind?: CreateKindChoice;
  scopeLabel?: string;
  onSave(draft: Draft): Promise<void>;
  onClose(): void;
}

/**
 * Portalled-feel modal dialog for creating or editing a learning or profile entry.
 * Uses explicit button actions (never a nested `<form>`) because ShardSettingsSection wraps
 * settings entries in a `<form>` and `@geode/ui`'s Dialog stays in the React tree.
 */
export default function EntryDialog({ open, initial, defaultKind = 'fact', scopeLabel, onSave, onClose }: EntryDialogProps) {
  const [kindChoice, setKindChoice] = useState<CreateKindChoice>(() => initialKindChoice(initial, defaultKind));
  const [title, setTitle] = useState(() => initial?.title ?? '');
  const [content, setContent] = useState(() => initial?.content ?? '');
  const [confidence, setConfidence] = useState<Draft['confidence']>(() => initial?.confidence ?? 'verified');
  const [profileKind, setProfileKind] = useState<ProfileKind>(() => initial?.profileKind ?? 'preference');
  const [tags, setTags] = useState(() => initial?.tags?.join(', ') ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setKindChoice(initialKindChoice(initial, defaultKind));
    setTitle(initial?.title ?? '');
    setContent(initial?.content ?? '');
    setConfidence(initial?.confidence ?? 'verified');
    setProfileKind(initial?.profileKind ?? 'preference');
    setTags(initial?.tags?.join(', ') ?? '');
    setError('');
    setSaving(false);
  }, [open, initial?.id, defaultKind]);

  const submit = async () => {
    if (saving) return;
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!trimmedTitle) { setError('Enter a short title.'); return; }
    if (!trimmedContent) { setError('Enter content to save.'); return; }
    setSaving(true);
    setError('');
    const parsedTags = [...new Set(tags.split(',').map(tag => tag.trim()).filter(Boolean))];
    const draft: Draft = kindChoice === 'profile'
      ? { kind: 'profile', profileKind, title: trimmedTitle, content: trimmedContent, confidence, tags: parsedTags }
      : { kind: 'learning', learningKind: kindChoice, title: trimmedTitle, content: trimmedContent, confidence, tags: parsedTags };
    try {
      await onSave(draft);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Changes could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
  };

  const heading = initial ? 'Edit item' : 'Save learning';
  const description = initial
    ? `Update this saved ${initial.kind === 'profile' ? 'profile entry' : initial.learningKind ?? 'learning'}.`
    : scopeLabel ? `Saved in ${scopeLabel}.` : undefined;

  return (
    <Dialog
      open={open}
      onClose={() => { if (!saving) onClose(); }}
      title={heading}
      description={description}
      initialFocus="input"
      className="ln-dialog"
      actions={
        <>
          <Button variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={saving} onClick={() => void submit()}>{saving ? 'Saving…' : 'Save'}</Button>
        </>
      }
    >
      <div className="ln-dialog-fields">
        {!initial && (
          <Field label="Kind">
            <SegmentedControl
              label="Kind"
              value={kindChoice}
              options={KIND_OPTIONS}
              disabled={saving}
              onChange={setKindChoice}
            />
          </Field>
        )}
        <Field label="Title" required>
          <TextField
            aria-label="Title"
            value={title}
            disabled={saving}
            placeholder="Short, reusable title"
            onChange={event => { setTitle(event.target.value); if (error) setError(''); }}
            onKeyDown={handleKeyDown}
          />
        </Field>
        <Field label="Content" required>
          <TextField
            multiline
            rows={6}
            aria-label="Content"
            value={content}
            disabled={saving}
            placeholder="Standing knowledge, pitfall, or preference…"
            onChange={event => { setContent(event.target.value); if (error) setError(''); }}
          />
        </Field>
        <div className="ln-dialog-row">
          <Field label="Confidence">
            <Select
              aria-label="Confidence"
              value={confidence}
              disabled={saving}
              options={CONFIDENCE_OPTIONS}
              onChange={event => setConfidence(event.target.value as Draft['confidence'])}
            />
          </Field>
          {kindChoice === 'profile' && (
            <Field label="Profile kind">
              <Select
                aria-label="Profile kind"
                value={profileKind}
                disabled={saving}
                options={PROFILE_KIND_OPTIONS}
                onChange={event => setProfileKind(event.target.value as ProfileKind)}
              />
            </Field>
          )}
        </div>
        <Field label="Tags" optional hint="Separate tags with commas.">
          <TextField
            aria-label="Tags"
            value={tags}
            disabled={saving}
            placeholder="database, deploy, testing"
            onChange={event => setTags(event.target.value)}
            onKeyDown={handleKeyDown}
          />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}
