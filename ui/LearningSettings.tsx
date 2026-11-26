import { useCallback, useEffect, useRef, useState } from 'react';
import { SettingList, SettingRow, settingsDraftSignature, useConnection, useModels, useModuleRoute, useSettingsSection } from '@geode/ui';
import type { FeatureSettings, LearningSettings as Settings } from '../src/types';
import { jsonPost, readResponse, type LearningState } from './state';

export default function LearningSettings({ active = true }: { active?: boolean }) {
  const stateRoute = useModuleRoute('/state'), settingsRoute = useModuleRoute('/settings'), connection = useConnection(), models = useModels();
  const [saved, setSaved] = useState<Settings>(), [draft, setDraft] = useState<Settings>(), [error, setError] = useState('');
  const dirty = !!draft && !!saved && settingsDraftSignature(draft) !== settingsDraftSignature(saved);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const load = useCallback(async () => {
    try {
      const state = await readResponse<LearningState>(await stateRoute());
      if (!dirtyRef.current) { setSaved(state.settings); setDraft(state.settings); }
      setError('');
    } catch (error) { setError(error instanceof Error ? error.message : 'Learning settings could not be loaded.'); }
  }, [stateRoute]);
  useEffect(() => { void load(); }, [load, connection]);
  const { saving } = useSettingsSection({ dirty,
    save: async () => {
      if (!draft) return;
      const submitted = draft;
      await readResponse(await settingsRoute(jsonPost(Object.fromEntries(Object.entries(submitted).map(([key, value]) => [key, { ...value, selection: value.selection ?? null }])))));
      const next = (await readResponse<LearningState>(await stateRoute())).settings;
      setSaved(next); setDraft(current => settingsDraftSignature(current) === settingsDraftSignature(submitted) ? next : current);
    },
    discard: () => { setDraft(saved); setError(''); },
  });
  if (!draft) return <p role={error ? 'alert' : 'status'} className={error ? 'settings-error' : 'settings-description'}>{error || 'Loading Learning settings…'}{error && <button type="button" className="quiet-button" onClick={() => void load()}>Try again</button>}</p>;
  const options = models.filter(provider => provider.configured).flatMap(provider => provider.models.map(model => ({ provider, model })));
  const feature = (key: keyof Settings, title: string, description: string, off: string) => {
    const value = draft[key];
    const update = (patch: Partial<FeatureSettings>) => setDraft(current => current && ({ ...current, [key]: { ...current[key], ...patch } }));
    const selected = options.find(option => option.provider.id === value.selection?.provider && option.model.id === value.selection?.model);
    const selectionKey = value.selection ? JSON.stringify({ provider: value.selection.provider, model: value.selection.model }) : '';
    return <div className="learning-settings-feature" key={key}>
      <SettingRow title={title} description={description} control="compact" icon="spark" labelFor={`learning-${key}`}><input id={`learning-${key}`} type="checkbox" role="switch" checked={value.enabled} disabled={saving || !active} onChange={event => update({ enabled: event.target.checked })} /></SettingRow>
      <p className="setting-note">{off}</p>
      <SettingRow title={`${title} model`} description="Use the originating task’s provider, model and effort unless you choose an override." labelFor={`learning-${key}-model`}>
        <select id={`learning-${key}-model`} value={selected ? selectionKey : value.selection ? `missing:${selectionKey}` : ''} disabled={saving || !active} onChange={event => update({ selection: event.target.value ? JSON.parse(event.target.value) : undefined })}>
          <option value="">Use the originating task</option>
          {value.selection && !selected && <option value={`missing:${selectionKey}`} disabled>{value.selection.provider} · {value.selection.model} · unavailable</option>}
          {options.map(({ provider, model }) => <option key={`${provider.id}:${model.id}`} value={JSON.stringify({ provider: provider.id, model: model.id })}>{provider.name} · {model.name || model.id}</option>)}
        </select>
      </SettingRow>
      {selected && selected.model.efforts.length > 0 && <SettingRow title={`${title} reasoning effort`} labelFor={`learning-${key}-effort`}><select id={`learning-${key}-effort`} value={value.selection?.effort || ''} disabled={saving || !active} onChange={event => update({ selection: { ...value.selection!, effort: event.target.value || undefined } })}>
        <option value="">Use the task’s effort</option>
        {value.selection?.effort && !selected.model.efforts.includes(value.selection.effort) && <option value={value.selection.effort} disabled>{value.selection.effort} · unavailable</option>}
        {selected.model.efforts.map(effort => <option key={effort}>{effort}</option>)}
      </select></SettingRow>}
    </div>;
  };
  return <SettingList>{error && <p className="settings-error" role="alert">{error}</p>}{feature('selfImprovement', 'Self-improvement', 'Learn from mistakes and verified fixes, and write moderated skills from completed work.', 'When off, automatic learning stops. Saved learnings and skills stay available.')}{feature('personalization', 'Personalization', 'Learn and apply your preferences, habits, goals and working patterns.', 'When off, profile learning and applying stop. Your saved profile is kept.')}</SettingList>;
}
