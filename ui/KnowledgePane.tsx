import { useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Disclosure,
  EmptyState,
  Meter,
  Notice,
  SegmentedControl,
  Select,
  SettingsIcon,
  Spinner,
  TabPanel,
  Tabs,
  TextField,
  useSettingsSectionMeta,
  type BadgeTone,
  type TabItem,
} from '@geode/ui';
import type { Draft, Entry, MutationInput } from '../src/types';
import EntryDetail, { EntryBadges } from './EntryDetail';
import EntryDialog, { type CreateKindChoice } from './EntryDialog';
import SkillDetail from './SkillDetail';
import { dateTime, relativeTime, scopeDisplayName } from './state';
import { useLearningStore } from './store';

type KnowledgeTab = 'learnings' | 'profile' | 'skills';
type LearningsFilter = 'active-cold' | 'mistake' | 'fact' | 'cold' | 'forgotten';
type ProfileFilter = 'all' | 'preference' | 'habit' | 'goal' | 'pattern' | 'forgotten';

const LEARNINGS_FILTERS = [
  { value: 'active-cold', label: 'Active & Cold' },
  { value: 'mistake', label: 'Mistakes' },
  { value: 'fact', label: 'Facts' },
  { value: 'cold', label: 'Cold' },
  { value: 'forgotten', label: 'Forgotten' },
] as const;

const PROFILE_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'preference', label: 'Preference' },
  { value: 'habit', label: 'Habit' },
  { value: 'goal', label: 'Goal' },
  { value: 'pattern', label: 'Pattern' },
  { value: 'forgotten', label: 'Forgotten' },
] as const;

function matchesQuery(entry: Entry, query: string): boolean {
  if (!query) return true;
  const hay = `${entry.title}\n${entry.content}\n${(entry.tags ?? []).join(' ')}`.toLocaleLowerCase();
  return hay.includes(query);
}

export default function KnowledgePane({ active = true, requestClose }: { active?: boolean; requestClose?: (then?: () => void) => void }) {
  const { snapshot, route, store } = useLearningStore();
  const { scope, state, scopes, loading, error, jumpTarget } = snapshot;

  const [tab, setTab] = useState<KnowledgeTab>('learnings');
  const [learningsFilter, setLearningsFilter] = useState<LearningsFilter>('active-cold');
  const [profileFilter, setProfileFilter] = useState<ProfileFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState('');
  const [actionError, setActionError] = useState('');

  // Consume navigation intents (e.g. from Activity -> View item or Promote -> View in Global).
  useEffect(() => {
    if (!jumpTarget) return;
    setTab(jumpTarget.tab);
    setSelectedId(jumpTarget.id);
    setActionNotice('');
    setActionError('');
    store.consumeJumpTarget();
  }, [jumpTarget, store]);

  // Publish live rail subtitle and tone for Knowledge.
  const railMeta = useMemo(() => {
    if (!state) return {};
    const activeCount = state.entries.filter(entry => entry.state === 'active').length;
    const coldCount = state.entries.filter(entry => entry.state === 'faded').length;
    if (activeCount === 0 && coldCount === 0) return { subtitle: 'No items yet', tone: 'neutral' as BadgeTone };
    const subtitle = activeCount > 0 && coldCount > 0
      ? `${activeCount} active · ${coldCount} cold`
      : activeCount > 0
        ? `${activeCount} active`
        : `${coldCount} cold`;
    return { subtitle, tone: (activeCount > 0 ? 'accent' : 'neutral') as BadgeTone };
  }, [state]);
  useSettingsSectionMeta(railMeta);

  const selectedScopeInfo = scopes.find(item => item.scope === scope);
  const learningsEntries = useMemo(() => (state?.entries ?? []).filter(entry => entry.kind === 'learning'), [state]);
  const profileEntries = useMemo(() => (state?.entries ?? []).filter(entry => entry.kind === 'profile'), [state]);
  const skills = state?.skills ?? [];
  const pendingLearnings = state?.pendingLearnings ?? [];
  const pendingSkills = state?.pendingSkills ?? [];

  const activeLearningsCount = learningsEntries.filter(entry => entry.state === 'active' || entry.state === 'faded').length;
  const activeProfileCount = profileEntries.filter(entry => entry.state === 'active').length;

  const tabs: TabItem<KnowledgeTab>[] = [
    { id: 'learnings', label: 'Learnings', badge: activeLearningsCount > 0 ? activeLearningsCount : undefined, panelId: 'ln-panel-learnings' },
    { id: 'profile', label: 'Profile', badge: activeProfileCount > 0 ? activeProfileCount : undefined, panelId: 'ln-panel-profile' },
    { id: 'skills', label: 'Skills', badge: skills.length > 0 ? `${skills.length}/8` : undefined, panelId: 'ln-panel-skills' },
  ];

  const needle = query.trim().toLocaleLowerCase();

  const filteredLearnings = useMemo(() => {
    const rank = (state: Entry['state']) => (state === 'active' ? 0 : state === 'faded' ? 1 : 2);
    return learningsEntries
      .filter(entry => {
        if (learningsFilter === 'active-cold' && entry.state !== 'active' && entry.state !== 'faded') return false;
        if (learningsFilter === 'mistake' && (entry.learningKind !== 'mistake' || (entry.state !== 'active' && entry.state !== 'faded'))) return false;
        if (learningsFilter === 'fact' && (entry.learningKind !== 'fact' || entry.state !== 'active')) return false;
        if (learningsFilter === 'cold' && entry.state !== 'faded') return false;
        if (learningsFilter === 'forgotten' && entry.state !== 'forgotten' && entry.state !== 'deleted') return false;
        return matchesQuery(entry, needle);
      })
      .sort((a, b) => rank(a.state) - rank(b.state) || (b.lastUsedAt ?? b.updatedAt) - (a.lastUsedAt ?? a.updatedAt));
  }, [learningsEntries, learningsFilter, needle]);

  const filteredProfiles = useMemo(() => {
    return profileEntries.filter(entry => {
      if (profileFilter === 'forgotten') {
        if (entry.state !== 'forgotten' && entry.state !== 'deleted') return false;
      } else {
        if (entry.state !== 'active') return false;
        if (profileFilter !== 'all' && entry.profileKind !== profileFilter) return false;
      }
      return matchesQuery(entry, needle);
    });
  }, [profileEntries, profileFilter, needle]);

  const selectedEntry = selectedId && (tab === 'learnings' || tab === 'profile')
    ? state?.entries.find(entry => entry.id === selectedId)
    : undefined;
  const selectedSkill = selectedId && tab === 'skills'
    ? skills.find(skill => skill.sourceId === selectedId)
    : undefined;

  const handleScopeChange = (nextScope: string) => {
    setSelectedId(null);
    setActionNotice('');
    setActionError('');
    store.setScope(nextScope, route);
  };

  const handleTabChange = (nextTab: KnowledgeTab) => {
    setTab(nextTab);
    setSelectedId(null);
    setQuery('');
    setActionNotice('');
    setActionError('');
  };

  const handleCreate = async (draft: Draft) => {
    const result = await store.mutate(route, { operation: 'create', ...draft });
    if (result.entry) {
      setTab(result.entry.kind === 'profile' ? 'profile' : 'learnings');
      setSelectedId(null);
      setActionNotice(`Saved “${result.entry.title}”.`);
    }
  };

  const handleMutate = (input: MutationInput) => store.mutate(route, input);

  const handleApproveCandidate = async (topic: string, title: string) => {
    setBusyKey(`approve:${topic}`);
    setActionError('');
    setActionNotice('');
    try {
      await store.approveCandidate(route, topic);
      setActionNotice(`Approved “${title}” into Learnings.`);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Candidate could not be approved.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissCandidate = async (kind: 'learning' | 'skill', topic: string) => {
    setBusyKey(`dismiss:${kind}:${topic}`);
    setActionError('');
    setActionNotice('');
    try {
      await store.dismissCandidate(route, kind, topic);
      setActionNotice('Pending candidate dismissed.');
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : 'Candidate could not be dismissed.');
    } finally {
      setBusyKey(null);
    }
  };

  const defaultDialogKind: CreateKindChoice = tab === 'profile' ? 'profile' : 'fact';

  const renderEntryRow = (entry: Entry) => {
    const tags = entry.tags ?? [];
    const shownTags = tags.slice(0, 3);
    const extraTags = tags.length - shownTags.length;
    const ts = entry.lastUsedAt ?? entry.updatedAt;
    const tsPrefix = entry.lastUsedAt ? 'Used' : 'Updated';
    return (
      <li key={entry.id} className="ln-row">
        <button
          type="button"
          className="ln-row-btn"
          data-entry-id={entry.id}
          onClick={() => { setSelectedId(entry.id); setActionNotice(''); setActionError(''); }}
        >
          <div className="ln-row-head">
            <strong className="ln-row-title">{entry.title}</strong>
            <EntryBadges entry={entry} />
          </div>
          <p className="ln-row-excerpt">{entry.content}</p>
          <div className="ln-row-meta">
            {entry.promotedFrom && (
              <span className="ln-tag-chip">Promoted from {scopeDisplayName(entry.promotedFrom.scope, scopes)}</span>
            )}
            {shownTags.map(tag => <span key={tag} className="ln-tag-chip">{tag}</span>)}
            {extraTags > 0 && <span className="ln-muted">+{extraTags}</span>}
            <time className="ln-row-time" dateTime={new Date(ts).toISOString()} title={dateTime(ts)}>
              {tsPrefix} {relativeTime(ts)}
            </time>
          </div>
        </button>
      </li>
    );
  };

  return (
    <div className="ln-pane" data-learning-pane="knowledge">
      {!selectedEntry && !selectedSkill && (
        <header className="ln-topbar">
          <Tabs
            tabs={tabs}
            value={tab}
            onChange={handleTabChange}
            label="Knowledge sections"
            idPrefix="ln-knowledge-tab"
            className="ln-tabs"
          />
          <div className="ln-topbar-controls">
            <Select
              aria-label="Scope"
              className="ln-scope-select"
              value={scope}
              title={selectedScopeInfo?.folder ?? 'Global'}
              disabled={!state && loading}
              onChange={event => handleScopeChange(event.target.value)}
            >
              {scopes.map(option => (
                <option key={option.scope} value={option.scope} title={option.folder}>
                  {option.name}{option.available === false ? ' · unavailable' : ''}
                </option>
              ))}
            </Select>
            <Button
              variant="primary"
              disabled={!state || !active}
              onClick={() => setCreating(true)}
            >
              Save learning
            </Button>
          </div>
        </header>
      )}

      {error && (
        <Notice
          tone="error"
          actions={<Button variant="ghost" onClick={() => void store.load(route, { force: true })}>Try again</Button>}
        >
          {error}
        </Notice>
      )}

      {loading && !state ? (
        <div className="ln-loading">
          <Spinner label="Loading knowledge" />
        </div>
      ) : state && selectedEntry ? (
        <EntryDetail
          key={selectedEntry.id}
          entry={selectedEntry}
          revisions={state.revisions}
          scopes={scopes}
          scope={scope}
          active={active}
          backLabel={tab === 'profile' ? 'Profile' : 'Learnings'}
          requestClose={requestClose}
          onBack={() => setSelectedId(null)}
          onMutate={handleMutate}
          onViewGlobal={entryId => {
            store.jumpToKnowledgeItem({ tab: selectedEntry.kind === 'profile' ? 'profile' : 'learnings', id: entryId, scope: 'global' }, route);
          }}
        />
      ) : state && selectedSkill ? (
        <SkillDetail
          key={selectedSkill.sourceId}
          skill={selectedSkill}
          scope={scope}
          active={active}
          onBack={() => setSelectedId(null)}
          onMutate={mutation => store.mutateSkill(route, mutation)}
        />
      ) : state && (
        <>
          {actionNotice && <Notice tone="info">{actionNotice}</Notice>}
          {actionError && <Notice tone="error">{actionError}</Notice>}

          <TabPanel id="ln-panel-learnings" tabId="ln-knowledge-tab-learnings" active={tab === 'learnings'}>
            {!state.settings.selfImprovement.enabled && (
              <Notice tone="info" className="ln-banner">
                Automatic learning is paused. Saved learnings remain searchable.
              </Notice>
            )}
            <div className="ln-toolbar">
              <TextField
                type="search"
                className="ln-search"
                aria-label="Search learnings"
                placeholder="Search titles, content, or tags…"
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
              <SegmentedControl
                label="Filter learnings"
                wrap
                value={learningsFilter}
                options={LEARNINGS_FILTERS}
                onChange={setLearningsFilter}
              />
            </div>

            {filteredLearnings.length > 0 ? (
              <ul className="ln-list" aria-label="Saved learnings">
                {filteredLearnings.map(renderEntryRow)}
              </ul>
            ) : (learningsEntries.length === 0 || (learningsFilter === 'active-cold' && activeLearningsCount === 0 && !needle)) ? (
              <EmptyState
                icon={<SettingsIcon name="spark" />}
                title="No learnings yet"
                action={active ? <Button variant="primary" onClick={() => setCreating(true)}>Save learning</Button> : undefined}
              >
                Save a standing fact, or return after Geode fixes a mistake or learns a recurring lesson.
              </EmptyState>
            ) : (
              <EmptyState
                title="No matching learnings"
                action={
                  <Button variant="ghost" onClick={() => { setQuery(''); setLearningsFilter('active-cold'); }}>
                    Clear filters
                  </Button>
                }
              >
                No saved learnings match this search or filter.
              </EmptyState>
            )}

            {pendingLearnings.length > 0 && (
              <Disclosure
                className="ln-pending"
                title="Pending candidates"
                summary={`${pendingLearnings.length} waiting for another chat`}
                defaultOpen={false}
              >
                <ul className="ln-list" aria-label="Pending learning candidates">
                  {pendingLearnings.map(candidate => {
                    const busy = busyKey === `approve:${candidate.topic}` || busyKey === `dismiss:learning:${candidate.topic}`;
                    return (
                      <li key={candidate.topic} className="ln-candidate-row">
                        <div className="ln-candidate-copy">
                          <div className="ln-row-head">
                            <strong className="ln-row-title">{candidate.title}</strong>
                            <Badge tone="neutral">{candidate.chatCount} of 2 chats</Badge>
                          </div>
                          <p className="ln-row-excerpt">{candidate.content}</p>
                        </div>
                        {active && (
                          <div className="ln-candidate-actions">
                            <Button
                              disabled={busy}
                              busy={busyKey === `approve:${candidate.topic}`}
                              onClick={() => void handleApproveCandidate(candidate.topic, candidate.title)}
                            >
                              Approve
                            </Button>
                            <Button
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void handleDismissCandidate('learning', candidate.topic)}
                            >
                              Dismiss
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Disclosure>
            )}
          </TabPanel>

          <TabPanel id="ln-panel-profile" tabId="ln-knowledge-tab-profile" active={tab === 'profile'}>
            {!state.settings.personalization.enabled && (
              <Notice tone="info" className="ln-banner">
                Personalization is paused. Saved profile entries are kept, while automatic learning and application are off.
              </Notice>
            )}
            <div className="ln-toolbar">
              <TextField
                type="search"
                className="ln-search"
                aria-label="Search profile"
                placeholder="Search preferences, habits, goals, or patterns…"
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
              <SegmentedControl
                label="Filter profile"
                wrap
                value={profileFilter}
                options={PROFILE_FILTERS}
                onChange={setProfileFilter}
              />
            </div>

            {filteredProfiles.length > 0 ? (
              <ul className="ln-list" aria-label="Saved profile">
                {filteredProfiles.map(renderEntryRow)}
              </ul>
            ) : (profileEntries.length === 0 || (profileFilter === 'all' && activeProfileCount === 0 && !needle)) ? (
              <EmptyState
                icon={<SettingsIcon name="user" />}
                title="No profile entries yet"
                action={active ? <Button variant="primary" onClick={() => setCreating(true)}>Save learning</Button> : undefined}
              >
                Preferences, habits, goals, and working patterns appear here as Geode collaborates with you.
              </EmptyState>
            ) : (
              <EmptyState
                title="No matching profile entries"
                action={
                  <Button variant="ghost" onClick={() => { setQuery(''); setProfileFilter('all'); }}>
                    Clear filters
                  </Button>
                }
              >
                No profile entries match this search or filter.
              </EmptyState>
            )}
          </TabPanel>

          <TabPanel id="ln-panel-skills" tabId="ln-knowledge-tab-skills" active={tab === 'skills'}>
            {!state.settings.selfImprovement.enabled && (
              <Notice tone="info" className="ln-banner">
                Automatic skill writing is paused. Saved skills remain available.
              </Notice>
            )}
            <div className="ln-skill-meter">
              <Meter
                value={skills.length}
                max={8}
                label="Self-written skills in this scope"
                valueText={`${skills.length} of 8`}
                tone="auto"
              />
            </div>

            {skills.length > 0 ? (
              <ul className="ln-list" aria-label="Self-written skills">
                {skills.map(skill => (
                  <li key={skill.sourceId} className="ln-row">
                    <button
                      type="button"
                      className="ln-row-btn"
                      data-skill-id={skill.sourceId}
                      onClick={() => { setSelectedId(skill.sourceId); setActionNotice(''); setActionError(''); }}
                    >
                      <div className="ln-row-head">
                        <strong className="ln-row-title">{skill.name}</strong>
                        {skill.backupId && <Badge tone="accent">Revert available</Badge>}
                      </div>
                      <p className="ln-row-excerpt">{skill.description || 'Reusable instructions learned from your work.'}</p>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon={<SettingsIcon name="spark" />}
                title="No self-written skills yet"
              >
                Reusable procedures demonstrated across three distinct chats appear here automatically.
              </EmptyState>
            )}

            {pendingSkills.length > 0 && (
              <Disclosure
                className="ln-pending"
                title="Pending skill candidates"
                summary={`${pendingSkills.length} waiting for more chats`}
                defaultOpen={false}
              >
                <ul className="ln-list" aria-label="Pending skill candidates">
                  {pendingSkills.map(candidate => {
                    const busy = busyKey === `dismiss:skill:${candidate.topic}`;
                    return (
                      <li key={candidate.topic} className="ln-candidate-row">
                        <div className="ln-candidate-copy">
                          <div className="ln-row-head">
                            <strong className="ln-row-title"><code>{candidate.topic}</code></strong>
                            <Badge tone="neutral">{candidate.chatCount} of 3 chats</Badge>
                          </div>
                          {candidate.description && <p className="ln-row-excerpt">{candidate.description}</p>}
                        </div>
                        {active && (
                          <div className="ln-candidate-actions">
                            <Button
                              variant="ghost"
                              disabled={busy}
                              onClick={() => void handleDismissCandidate('skill', candidate.topic)}
                            >
                              Dismiss
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Disclosure>
            )}
          </TabPanel>
        </>
      )}

      <EntryDialog
        open={creating}
        defaultKind={defaultDialogKind}
        scopeLabel={scopeDisplayName(scope, scopes)}
        onSave={handleCreate}
        onClose={() => setCreating(false)}
      />
    </div>
  );
}
