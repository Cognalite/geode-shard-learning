import { useMemo } from 'react';
import {
  Button,
  Notice,
  SegmentedControl,
  Select,
  SettingGroup,
  SettingList,
  SettingRow,
  Spinner,
  Switch,
  useModels,
  useSettingsSection,
  useSettingsSectionMeta,
  type BadgeTone,
} from '@geode/ui';
import type { FeatureSettings, LearningSettings as Settings } from '../src/types';
import { effortDisplayLabel, settingsSignature } from './state';
import { useLearningStore } from './store';

export default function LearningSettings({ active = true }: { active?: boolean }) {
  const { snapshot, route, store } = useLearningStore();
  const models = useModels();
  const { settingsSaved: saved, settingsDraft: draft, settingsError, error } = snapshot;

  const dirty = !!saved && !!draft && settingsSignature(saved) !== settingsSignature(draft);

  const { saving } = useSettingsSection({
    dirty,
    valid: true,
    save: () => store.saveSettings(route),
    discard: () => store.discardSettings(),
  });

  const railMeta = useMemo(() => {
    if (!draft) return {};
    const selfOn = draft.selfImprovement.enabled;
    const persOn = draft.personalization.enabled;
    if (selfOn && persOn) return { subtitle: 'Both on', tone: 'success' as BadgeTone };
    if (selfOn) return { subtitle: 'Self-improvement only', tone: 'accent' as BadgeTone };
    if (persOn) return { subtitle: 'Personalization only', tone: 'accent' as BadgeTone };
    return { subtitle: 'Paused', tone: 'neutral' as BadgeTone };
  }, [draft]);
  useSettingsSectionMeta(railMeta);

  const displayError = settingsError || error;
  if (!draft) {
    return (
      <div className="ln-settings" data-learning-settings="">
        {displayError ? (
          <Notice tone="error" actions={<Button variant="ghost" onClick={() => void store.load(route, { force: true })}>Try again</Button>}>
            {displayError}
          </Notice>
        ) : (
          <div className="ln-loading"><Spinner label="Loading Learning settings" /></div>
        )}
      </div>
    );
  }

  const options = models
    .filter(provider => provider.configured)
    .flatMap(provider => provider.models.map(model => ({ provider, model })));
  const disabled = saving || !active;

  const renderFeature = (key: keyof Settings, title: string, rowTitle: string, description: string, offNote: string) => {
    const value = draft[key];
    const update = (patch: Partial<FeatureSettings>) => store.updateSettings(key, patch);
    const selected = options.find(
      option => option.provider.id === value.selection?.provider && option.model.id === value.selection?.model,
    );
    const selectionKey = value.selection
      ? JSON.stringify({ provider: value.selection.provider, model: value.selection.model })
      : '';
    const controlsDisabled = disabled || !value.enabled;
    const efforts = selected?.model.efforts ?? [];
    const currentEffort = value.selection?.effort || '';
    const unavailableEffort = !!currentEffort && !efforts.includes(currentEffort);
    const useSegmentedEffort = efforts.length > 0 && efforts.length <= 3 && !unavailableEffort;

    return (
      <SettingGroup key={key} title={title} className="learning-settings-feature">
        <SettingList>
          <SettingRow
            title={rowTitle}
            description={value.enabled ? description : offNote}
            control="compact"
          >
            <Switch
              label={title}
              checked={value.enabled}
              disabled={disabled}
              onChange={checked => update({ enabled: checked })}
            />
          </SettingRow>
        </SettingList>
        <div className="ln-settings-overrides" data-inactive={!value.enabled || undefined}>
          <SettingList>
            <SettingRow
              title="Model override"
              description="Use the originating task’s provider, model and effort unless you choose an override."
              labelFor={`learning-${key}-model`}
            >
              <Select
                id={`learning-${key}-model`}
                value={selected ? selectionKey : value.selection ? `missing:${selectionKey}` : ''}
                disabled={controlsDisabled}
                onChange={event => {
                  const raw = event.target.value;
                  if (!raw) {
                    update({ selection: undefined });
                    return;
                  }
                  const parsed = JSON.parse(raw) as { provider: string; model: string };
                  const nextModel = options.find(o => o.provider.id === parsed.provider && o.model.id === parsed.model);
                  const nextEffort = value.selection?.effort && nextModel?.model.efforts.includes(value.selection.effort)
                    ? value.selection.effort
                    : undefined;
                  update({ selection: { provider: parsed.provider, model: parsed.model, ...(nextEffort ? { effort: nextEffort } : {}) } });
                }}
              >
                <option value="">Use the originating task</option>
                {value.selection && !selected && (
                  <option value={`missing:${selectionKey}`} disabled>
                    {value.selection.provider} · {value.selection.model} · unavailable
                  </option>
                )}
                {options.map(({ provider, model }) => (
                  <option key={`${provider.id}:${model.id}`} value={JSON.stringify({ provider: provider.id, model: model.id })}>
                    {provider.name} · {model.name || model.id}
                  </option>
                ))}
              </Select>
            </SettingRow>
            {selected && efforts.length > 0 && (
              <SettingRow
                title="Reasoning effort"
                description="Uses the originating task’s effort when set to Task default."
                labelFor={useSegmentedEffort ? undefined : `learning-${key}-effort`}
              >
                {useSegmentedEffort ? (
                  <SegmentedControl
                    label={`${title} reasoning effort`}
                    value={currentEffort}
                    disabled={controlsDisabled}
                    options={[
                      { value: '', label: 'Task default' },
                      ...efforts.map(effort => ({ value: effort, label: effortDisplayLabel(effort) })),
                    ]}
                    onChange={effort => update({ selection: { ...value.selection!, effort: effort || undefined } })}
                  />
                ) : (
                  <Select
                    id={`learning-${key}-effort`}
                    value={currentEffort}
                    disabled={controlsDisabled}
                    onChange={event => update({ selection: { ...value.selection!, effort: event.target.value || undefined } })}
                  >
                    <option value="">Task default</option>
                    {unavailableEffort && (
                      <option value={currentEffort} disabled>{currentEffort} · unavailable</option>
                    )}
                    {efforts.map(effort => (
                      <option key={effort} value={effort}>{effortDisplayLabel(effort)}</option>
                    ))}
                  </Select>
                )}
              </SettingRow>
            )}
          </SettingList>
        </div>
      </SettingGroup>
    );
  };

  return (
    <div className="ln-settings" data-learning-settings="">
      {displayError && <Notice tone="error">{displayError}</Notice>}
      {renderFeature(
        'selfImprovement',
        'Self-improvement',
        'Learn automatically',
        'Learn from mistakes and verified fixes, and write moderated skills from completed work.',
        'Paused. Automatic learning and skill writing are off while saved learnings and skills stay searchable.',
      )}
      {renderFeature(
        'personalization',
        'Personalization',
        'Personalize automatically',
        'Learn and apply your preferences, habits, goals and working patterns.',
        'Paused. Profile learning and automatic application are off while your saved profile is kept.',
      )}
    </div>
  );
}
