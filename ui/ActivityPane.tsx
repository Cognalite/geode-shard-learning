import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Disclosure,
  EmptyState,
  Notice,
  Select,
  SettingsIcon,
  Spinner,
  TabPanel,
  Tabs,
  useSettingsSectionMeta,
  type BadgeTone,
  type TabItem,
} from '@geode/ui';
import type { ReflectionJobSummary } from '../src/types';
import { SourceButton } from './EntryDetail';
import { dateTime, eventStatusMeta, relativeTime, scopeDisplayName } from './state';
import { useLearningStore } from './store';

type ActivityTab = 'changes' | 'runs';

function jobStatusBadge(status: ReflectionJobSummary['status']): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'queued': return { label: 'Queued', tone: 'neutral' };
    case 'running': return { label: 'Running', tone: 'accent' };
    case 'completed': return { label: 'Completed', tone: 'success' };
    case 'failed': return { label: 'Failed', tone: 'danger' };
  }
}

export default function ActivityPane({ requestClose }: { active?: boolean; requestClose?: (then?: () => void) => void }) {
  const { snapshot, route, store } = useLearningStore();
  const { scope, state, scopes, loading, error } = snapshot;
  const [tab, setTab] = useState<ActivityTab>('changes');

  const events = state?.events ?? [];
  const jobs = state?.jobs ?? [];
  const entryMap = useMemo(() => new Map((state?.entries ?? []).map(entry => [entry.id, entry])), [state]);
  const sortedJobs = useMemo(() => [...jobs].reverse(), [jobs]);

  const hasActiveJob = jobs.some(job => job.status === 'queued' || job.status === 'running');
  const latestSettled = useMemo(() => {
    const settled = jobs.filter(job => job.status === 'completed' || job.status === 'failed');
    return settled.at(-1);
  }, [jobs]);

  const railMeta = useMemo(() => {
    if (!state) return {};
    if (hasActiveJob) return { subtitle: 'Reflecting…', tone: 'accent' as BadgeTone };
    if (latestSettled?.status === 'failed') return { subtitle: 'Last run failed', tone: 'warning' as BadgeTone };
    return {
      subtitle: `${events.length} ${events.length === 1 ? 'change' : 'changes'}`,
      tone: 'neutral' as BadgeTone,
    };
  }, [state, hasActiveJob, latestSettled, events.length]);
  useSettingsSectionMeta(railMeta);

  const selectedScopeInfo = scopes.find(item => item.scope === scope);
  const runsDot: BadgeTone | undefined = hasActiveJob ? 'accent' : latestSettled?.status === 'failed' ? 'warning' : undefined;

  const tabs: TabItem<ActivityTab>[] = [
    { id: 'changes', label: 'Changes', badge: events.length > 0 ? events.length : undefined, panelId: 'ln-activity-changes' },
    { id: 'runs', label: 'Reflection runs', badge: jobs.length > 0 ? jobs.length : undefined, dot: runsDot, panelId: 'ln-activity-runs' },
  ];

  return (
    <div className="ln-pane" data-learning-pane="activity">
      <header className="ln-topbar">
        <Tabs
          tabs={tabs}
          value={tab}
          onChange={setTab}
          label="Activity views"
          idPrefix="ln-activity-tab"
          className="ln-tabs"
        />
        <div className="ln-topbar-controls">
          {tab === 'changes' && (
            <Select
              aria-label="Scope"
              className="ln-scope-select"
              value={scope}
              title={selectedScopeInfo?.folder ?? 'Global'}
              disabled={!state && loading}
              onChange={event => store.setScope(event.target.value, route)}
            >
              {scopes.map(option => (
                <option key={option.scope} value={option.scope} title={option.folder}>
                  {option.name}{option.available === false ? ' · unavailable' : ''}
                </option>
              ))}
            </Select>
          )}
          <Button
            variant="ghost"
            disabled={loading}
            onClick={() => void store.load(route, { force: true })}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </Button>
        </div>
      </header>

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
          <Spinner label="Loading activity" />
        </div>
      ) : state && (
        <>
          <TabPanel id="ln-activity-changes" tabId="ln-activity-tab-changes" active={tab === 'changes'}>
            {events.length > 0 ? (
              <ul className="ln-list" aria-label="Learning changes">
                {events.map(event => {
                  const meta = eventStatusMeta(event.status);
                  const entry = entryMap.get(event.entryId);
                  return (
                    <li key={event.id} className="ln-activity-row">
                      <div className="ln-activity-main">
                        <div className="ln-row-head">
                          <Badge tone={meta.tone} dot={meta.dot}>{meta.label}</Badge>
                          <strong className="ln-row-title">{event.title}</strong>
                          <time className="ln-row-time" dateTime={new Date(event.createdAt).toISOString()} title={dateTime(event.createdAt)}>
                            {relativeTime(event.createdAt)}
                          </time>
                        </div>
                        <div className="ln-activity-links">
                          {entry && (
                            <Button
                              variant="ghost"
                              className="ln-inline-btn"
                              onClick={() => store.jumpToKnowledgeItem({
                                tab: entry.kind === 'profile' ? 'profile' : 'learnings',
                                id: entry.id,
                                scope: event.scope,
                              }, route)}
                            >
                              View item
                            </Button>
                          )}
                          {event.source && <SourceButton source={event.source} requestClose={requestClose} />}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon={<SettingsIcon name="clock" />} title="No changes yet">
                Created, updated, cold, forgotten, and promoted items in this scope will appear here.
              </EmptyState>
            )}
          </TabPanel>

          <TabPanel id="ln-activity-runs" tabId="ln-activity-tab-runs" active={tab === 'runs'}>
            {sortedJobs.length > 0 ? (
              <ul className="ln-list" aria-label="Reflection runs">
                {sortedJobs.map(job => {
                  const status = jobStatusBadge(job.status);
                  const featureLabel = job.feature === 'personalization' ? 'Personalization' : 'Self-improvement';
                  const ts = job.updatedAt ?? job.source?.capturedAt;
                  const skipped = job.skipped ?? [];
                  const hasDetails = skipped.length > 0 || !!job.error;
                  const detailSummary = job.error
                    ? 'Failed'
                    : `${skipped.length} ${skipped.length === 1 ? 'note' : 'notes'}`;
                  return (
                    <li key={job.id} className="ln-run-row">
                      <div className="ln-row-head">
                        <strong className="ln-row-title">{featureLabel}</strong>
                        <span className="ln-run-status">
                          {job.status === 'running' && <Spinner size="small" />}
                          <Badge tone={status.tone}>{status.label}</Badge>
                        </span>
                        <span className="ln-tag-chip">{job.applied} applied</span>
                        {job.scope && <span className="ln-tag-chip">{scopeDisplayName(job.scope, scopes)}</span>}
                        {ts ? (
                          <time className="ln-row-time" dateTime={new Date(ts).toISOString()} title={dateTime(ts)}>
                            {relativeTime(ts)}
                          </time>
                        ) : null}
                      </div>
                      {job.source && (
                        <div className="ln-run-source">
                          <SourceButton source={job.source} requestClose={requestClose} />
                        </div>
                      )}
                      {hasDetails && (
                        <Disclosure
                          className="ln-run-details"
                          title={job.error ? 'Failure details' : 'Skipped actions'}
                          summary={detailSummary}
                          defaultOpen={false}
                        >
                          {job.error && <p className="ln-error-text">{job.error}</p>}
                          {skipped.length > 0 && (
                            <ul className="ln-skipped-list">
                              {skipped.map((reason, idx) => <li key={idx}>{reason}</li>)}
                            </ul>
                          )}
                        </Disclosure>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon={<SettingsIcon name="clock" />} title="No reflection runs yet">
                Completed chats trigger background reflection here when Self-improvement or Personalization is on.
              </EmptyState>
            )}
          </TabPanel>
        </>
      )}
    </div>
  );
}
