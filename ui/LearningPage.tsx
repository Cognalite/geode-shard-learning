import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Badge, Markdown, PageHead, PageTopbar, SettingsIcon, useAppUi, useChats, useClient, useConnection, useModuleEvent, useModuleRoute, useSettings, type SkillPackageView, type SkillSummary } from '@geode/ui';
import type { Draft, Entry, LearningEvent, MutationInput, Revision, Source } from '../src/types';
import { dateTime, jsonPost, monthKey, monthLabel, readResponse, type LearningState } from './state';
import './learning.css';

const kindLabel = (entry: Pick<Entry, 'kind' | 'learningKind'>) => entry.kind === 'profile' ? 'Profile' : entry.learningKind === 'mistake' ? 'Mistake' : 'Fact';
const entryLabel = (entry: Entry) => [kindLabel(entry), entry.trust === 'untrusted' && 'Untrusted', entry.state === 'faded' ? 'Cold' : entry.state !== 'active' && entry.state].filter(Boolean).join(' · ');
const statusWord = (status: LearningEvent['status']) => status === 'faded' ? 'cold' : status;
const kindOptions = { mistake: { kind: 'learning', learningKind: 'mistake' }, fact: { kind: 'learning', learningKind: 'fact' }, profile: { kind: 'profile', profileKind: 'preference' } } as const;

function EntryLabels({ entry }: { entry: Entry }) {
  return <span className="learning-labels"><Badge tone={entry.kind === 'profile' ? 'neutral' : entry.learningKind === 'mistake' ? 'warning' : 'accent'}>{kindLabel(entry)}</Badge>{entry.trust === 'untrusted' && <span>Untrusted</span>}{entry.state === 'faded' ? <Badge dot>Cold</Badge> : entry.state !== 'active' && <span>{entry.state}</span>}</span>;
}
type Selection = { kind: 'entry' | 'event' | 'skill'; id: string };

export default function LearningPage() {
  const ui = useAppUi();
  return <div className="learning-page"><PageTopbar onOpenNavigation={() => ui.setSidebarOpen(true)} /><LearningContent /></div>;
}

function LearningContent() {
  const [scope, setScope] = useState('global'), [state, setState] = useState<LearningState>(), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  const [scopes, setScopes] = useState<LearningState['scopes']>([{ scope: 'global', name: 'Global' }]);
  const [selection, setSelection] = useState<Selection>(), [through, setThrough] = useState<string>(), [creating, setCreating] = useState(false);
  const route = useModuleRoute('/state?scope=' + encodeURIComponent(scope)), mutation = useModuleRoute('/mutate'), connection = useConnection();
  const settings = useSettings();
  const generation = useRef(0);
  const load = useCallback(async () => {
    const version = ++generation.current;
    setLoading(true);
    try { const next = await readResponse<LearningState>(await route()); if (version === generation.current) { setState(next); setScopes(next.scopes); setError(''); } }
    catch (error) { if (version === generation.current) setError(error instanceof Error ? error.message : 'Learning could not be loaded.'); }
    finally { if (version === generation.current) setLoading(false); }
  }, [route]);
  useEffect(() => { setState(undefined); setSelection(undefined); setThrough(undefined); setCreating(false); }, [load]);
  useEffect(() => { void load(); return () => { generation.current++; }; }, [load, connection]);
  useModuleEvent('changed', load);
  const months = [...new Set([...(state?.entries ?? []).map(entry => monthKey(entry.createdAt)), ...(state?.events ?? []).map(event => monthKey(event.createdAt))])].sort();
  const selectedMonth = through && months.includes(through) ? through : months.at(-1);
  const entries = (state?.entries ?? []).filter(entry => !selectedMonth || monthKey(entry.createdAt) <= selectedMonth);
  const events = (state?.events ?? []).filter(event => !selectedMonth || monthKey(event.createdAt) <= selectedMonth);
  const entry = selection?.kind === 'entry' ? state?.entries.find(entry => entry.id === selection.id) : undefined;
  const event = selection?.kind === 'event' ? state?.events.find(event => event.id === selection.id) : undefined;
  const skill = selection?.kind === 'skill' ? state?.skills.find(skill => skill.sourceId === selection.id) : undefined;
  const save = async (input: MutationInput) => { await readResponse(await mutation(jsonPost({ ...input, scope }))); await load(); };
  const select = (selection: Selection) => { setSelection(selection); setCreating(false); };
  return <div className="learning-page-body page-main">
    <div className="learning-page-heading"><PageHead id="learning-page-title" title="Learning" lead="What Geode learns from mistakes, the facts you save and how you like to work." action={<button type="button" className="page-primary" onClick={() => { setCreating(true); setSelection(undefined); }} disabled={!state}>Save learning</button>} />
      <label className="learning-scope">Scope<select value={scope} onChange={event => setScope(event.target.value)}>{scopes.map(option => <option key={option.scope} value={option.scope}>{option.name}{option.available === false ? ' · unavailable' : ''}</option>)}</select></label>
    </div>
    {error && <div className="learning-error" role="alert">{error} <button type="button" className="quiet-button" onClick={() => void load()}>Try again</button></div>}
    {loading && !state ? <p className="learning-loading" role="status">Loading your learning history…</p> : state && <div className="learning-layout">
      <section className="learning-history" aria-label="Learning history">
        <div className="learning-timeline-heading"><div><h2>Over time</h2><p>{selectedMonth ? 'Activity through ' + monthLabel(selectedMonth) : 'Your learnings will appear here.'}</p></div><button type="button" className="quiet-button" disabled={loading} onClick={() => void load()}>{loading ? 'Refreshing…' : 'Refresh'}</button></div>
        {months.length > 1 && <div className="learning-month-control"><label htmlFor="learning-month">Time</label><input id="learning-month" type="range" min={0} max={months.length - 1} value={Math.max(0, months.indexOf(selectedMonth!))} aria-valuetext={selectedMonth ? monthLabel(selectedMonth) : ''} onChange={event => setThrough(months[Number(event.target.value)])} /><output htmlFor="learning-month">{monthLabel(selectedMonth!)}</output><button type="button" className="quiet-button" disabled={selectedMonth === months.at(-1)} onClick={() => setThrough(undefined)}>All time</button></div>}
        <Timeline entries={entries} events={events} months={months.filter(month => !selectedMonth || month <= selectedMonth)} selection={selection} select={select} fontSize={settings.fontSize ?? 15} />
        {!!state.skills.length && <section className="learning-skills" aria-label="Learned skills"><h2>Self-written skills</h2><p>Reusable instructions learned from your work.</p><div>{state.skills.map(skill => <button type="button" key={skill.sourceId} className="learning-skill-node" aria-pressed={selection?.kind === 'skill' && selection.id === skill.sourceId} onClick={() => select({ kind: 'skill', id: skill.sourceId })}><SettingsIcon name="spark" /><span><strong>{skill.name}</strong><small>{skill.description || 'No description'}</small></span>{skill.backupId && <small>Revert available</small>}</button>)}</div></section>}
        <p className="learning-count">{state.entries.length} saved {state.entries.length === 1 ? 'item' : 'items'} · {state.events.length} learning {state.events.length === 1 ? 'event' : 'events'}</p>
      </section>
      <section className="learning-detail" aria-label="Selected learning item">
        {creating ? <div className="learning-detail-inner"><h2>Save learning</h2><EntryForm onSave={async draft => { await save({ operation: 'create', ...draft }); setCreating(false); }} onCancel={() => setCreating(false)} /></div>
          : entry ? <EntryDetail key={entry.id} entry={entry} revisions={state.revisions} save={save} />
            : event ? <div className="learning-detail-inner"><span className="learning-kicker">Learning activity · {statusWord(event.status)}</span><h2>{event.title}</h2><p className="learning-content">{event.summary}</p><p className="learning-muted">{dateTime(event.createdAt)}</p>{event.source && <Sources sources={[event.source]} />}{state.entries.some(entry => entry.id === event.entryId) && <button type="button" className="quiet-button" onClick={() => select({ kind: 'entry', id: event.entryId })}>Show saved item</button>}</div>
              : skill ? <SkillDetail key={skill.sourceId} skill={skill} scope={scope} refresh={load} />
                : <div className="learning-detail-empty"><SettingsIcon name="spark" /><p>Select a point in the timeline to inspect its content, source and history.</p></div>}
      </section>
    </div>}
  </div>;
}

function Timeline({ entries, events, months, selection, select, fontSize }: { entries: Entry[]; events: LearningEvent[]; months: string[]; selection?: Selection; select(selection: Selection): void; fontSize: number }) {
  const scroll = useRef<HTMLDivElement>(null);
  const scale = Math.max(1, fontSize / 15), cardWidth = 210 * scale, cardHeight = 100 * scale, pitch = cardHeight + 12, monthWidth = cardWidth + 54, gutter = 82 * scale;
  const lanes = ['profile', 'learning', 'activity'].filter(kind => kind === 'activity' ? events.length : entries.some(entry => entry.kind === kind));
  const nodes = [
    ...entries.map(entry => ({ key: 'entry:' + entry.id, kind: 'entry' as const, id: entry.id, lane: entry.kind as string, at: entry.createdAt, title: entry.title, label: entryLabel(entry), entry })),
    ...events.map(event => ({ key: 'event:' + event.id, kind: 'event' as const, id: event.id, lane: 'activity', at: event.createdAt, title: event.summary, label: statusWord(event.status), entry: undefined })),
  ].sort((a, b) => a.at - b.at);
  let top = 42;
  const positioned = lanes.flatMap(lane => {
    const y = top;
    const max = Math.max(1, ...months.map(month => nodes.filter(node => node.lane === lane && monthKey(node.at) === month).length));
    top += max * pitch + 24;
    return months.flatMap((month, index) => nodes.filter(node => node.lane === lane && monthKey(node.at) === month).map((node, row) => ({ ...node, x: gutter + index * monthWidth + 12, y: y + 24 + row * pitch })));
  });
  const width = gutter + months.length * monthWidth + 24;
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth; }, [months.at(-1)]);
  if (!nodes.length) return <div className="learning-empty"><SettingsIcon name="spark" /><h3>No learnings yet</h3><p>Save a learning, or return after Geode fixes a mistake or learns how you work.</p></div>;
  const position = new Map(positioned.map(node => [node.key, node]));
  return <div ref={scroll} className="learning-graph-scroll" tabIndex={0} role="region" aria-label="Learning timeline graph"><div className="learning-graph" style={{ width, height: top + 12, '--learning-node-width': cardWidth + 'px', '--learning-node-height': cardHeight + 'px' } as CSSProperties}>
    <svg width={width} height={top + 12} aria-hidden="true"><g className="learning-guides">{months.map((month, index) => <line key={month} x1={gutter + index * monthWidth + monthWidth / 2} x2={gutter + index * monthWidth + monthWidth / 2} y1={34} y2={top} />)}</g>{events.map(event => {
      const from = position.get('event:' + event.id), to = position.get('entry:' + event.entryId);
      if (!from || !to) return null;
      const active = selection?.id === event.id || selection?.id === event.entryId;
      const x = Math.max(from.x, to.x) + cardWidth + 14;
      return <path key={event.id} className={active ? 'learning-edge selected' : 'learning-edge'} d={`M ${from.x + cardWidth} ${from.y + cardHeight / 2} H ${x} V ${to.y + cardHeight / 2} H ${to.x + cardWidth}`} />;
    })}</svg>
    {months.map((month, index) => <span key={month} className="learning-month-label" style={{ left: gutter + index * monthWidth + monthWidth / 2 }}>{monthLabel(month)}</span>)}
    {lanes.map(lane => <span key={lane} className="learning-lane-label" style={{ top: positioned.find(node => node.lane === lane)!.y + 12, width: gutter - 10 }}>{lane === 'activity' ? 'Activity' : lane === 'learning' ? 'Learnings' : 'Profile'}</span>)}
    {positioned.map(node => <button type="button" key={node.key} className="learning-node" style={{ left: node.x, top: node.y }} aria-pressed={selection?.kind === node.kind && selection.id === node.id} aria-label={`${node.title}, ${node.label}`} onClick={() => select({ kind: node.kind, id: node.id })}><strong>{node.title}</strong><small>{node.entry ? <EntryLabels entry={node.entry} /> : node.label}</small><time dateTime={new Date(node.at).toISOString()}>{new Date(node.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time></button>)}
  </div></div>;
}

function EntryDetail({ entry, revisions, save }: { entry: Entry; revisions: Revision[]; save(input: MutationInput): Promise<void> }) {
  const [editing, setEditing] = useState(false), [editRevision, setEditRevision] = useState(entry.revision), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const history = revisions.filter(revision => revision.entryId === entry.id).sort((a, b) => b.revision - a.revision);
  const run = async (input: MutationInput, done = input.operation === 'forget' ? 'Forgotten. It will no longer be recalled.' : input.operation === 'undo' ? 'Previous version restored.' : 'Changes saved.') => { setBusy(true); setError(''); setNotice(''); try { await save({ id: entry.id, expectedRevision: entry.revision, ...input }); setNotice(done); } catch (error) { setError(error instanceof Error ? error.message : 'This item could not be updated.'); throw error; } finally { setBusy(false); } };
  return <div className="learning-detail-inner"><span className="learning-kicker"><EntryLabels entry={entry} /></span><h2>{entry.title}</h2>
    {editing ? <EntryForm initial={entry} disabled={busy} onSave={async draft => { await run({ operation: 'update', expectedRevision: editRevision, ...draft }); setEditing(false); }} onCancel={() => setEditing(false)} /> : <>{entry.state === 'faded' && <p className="learning-muted">Cold: kept and searchable, but no longer recalled automatically.</p>}<p className="learning-content">{entry.content}</p><dl className="learning-metadata"><div><dt>Confidence</dt><dd>{entry.confidence}</dd></div><div><dt>Updated</dt><dd>{dateTime(entry.updatedAt)}</dd></div><div><dt>Saved</dt><dd>{dateTime(entry.createdAt)}</dd></div>{entry.lastUsedAt && <div><dt>Last used</dt><dd>{dateTime(entry.lastUsedAt)}</dd></div>}{entry.profileKind && <div><dt>Profile kind</dt><dd>{entry.profileKind}</dd></div>}</dl>{!!entry.tags?.length && <p className="learning-tags">{entry.tags.join(' · ')}</p>}
    <div className="learning-actions">{['active', 'faded'].includes(entry.state) && <><button type="button" className="quiet-button" disabled={busy} onClick={() => { setEditRevision(entry.revision); setEditing(true); }}>Edit</button>{entry.state === 'faded' && <button type="button" className="quiet-button" disabled={busy} onClick={() => void run({ operation: 'update', title: entry.title }, 'Reactivated. It will be recalled again.').catch(() => {})}>Reactivate</button>}<button type="button" className="quiet-button learning-forget" disabled={busy} onClick={() => void run({ operation: 'forget' }).catch(() => {})}>Forget</button></>}{history.length > 1 && <button type="button" className="quiet-button" disabled={busy} onClick={() => void run({ operation: 'undo' }).catch(() => {})}>Undo last change</button>}</div></>}
    {notice && <p role="status" className="learning-notice">{notice}</p>}{error && !editing && <p role="alert" className="learning-error">{error}</p>}<Sources sources={entry.sources} />
    {!!history.length && <details className="learning-revisions"><summary>Revision history · {history.length}</summary><ol>{history.map(revision => <li key={revision.revision}><span>{revision.operation} · {dateTime(revision.at)}</span><p>{revision.snapshot.title}</p>{revision.revision !== entry.revision && <button type="button" className="quiet-button" disabled={busy} onClick={() => void run({ operation: 'undo', targetRevision: revision.revision }).catch(() => {})}>Restore this version</button>}</li>)}</ol></details>}
  </div>;
}

function EntryForm({ initial, disabled = false, onSave, onCancel }: { initial?: Entry; disabled?: boolean; onSave(draft: Draft): Promise<void>; onCancel(): void }) {
  const [draft, setDraft] = useState<Draft>(initial ? { title: initial.title, content: initial.content, kind: initial.kind, learningKind: initial.learningKind, confidence: initial.confidence, profileKind: initial.profileKind, tags: initial.tags } : { title: '', content: '', kind: 'learning', learningKind: 'fact', confidence: 'verified' }), [tags, setTags] = useState(initial?.tags?.join(', ') ?? ''), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const blocked = saving || disabled;
  return <form className="learning-form" onSubmit={event => { event.preventDefault(); setSaving(true); setError(''); void onSave({ ...draft, tags: tags.split(',').map(tag => tag.trim()).filter(Boolean) }).catch(error => setError(error instanceof Error ? error.message : 'Changes could not be saved.')).finally(() => setSaving(false)); }}>
    {!initial && <label>Kind<select aria-label="Kind" value={draft.kind === 'profile' ? 'profile' : draft.learningKind} disabled={blocked} onChange={event => setDraft({ ...draft, learningKind: undefined, profileKind: undefined, ...kindOptions[event.target.value as keyof typeof kindOptions] })}><option value="mistake">Learning — Mistake</option><option value="fact">Learning — Fact</option><option value="profile">Profile</option></select></label>}
    <label>Title<input aria-label="Title" autoFocus required value={draft.title} disabled={blocked} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
    <label>Content<textarea aria-label="Content" required rows={7} value={draft.content} disabled={blocked} onChange={event => setDraft({ ...draft, content: event.target.value })} /></label>
    <label>Confidence<select aria-label="Confidence" value={draft.confidence} disabled={blocked} onChange={event => setDraft({ ...draft, confidence: event.target.value as Draft['confidence'] })}><option value="verified">Verified</option><option value="tentative">Tentative</option></select></label>
    {draft.kind === 'profile' && <label>Profile kind<select aria-label="Profile kind" value={draft.profileKind ?? 'preference'} disabled={blocked} onChange={event => setDraft({ ...draft, profileKind: event.target.value as Draft['profileKind'] })}>{['preference', 'habit', 'goal', 'pattern'].map(kind => <option key={kind} value={kind}>{kind}</option>)}</select></label>}
    <label>Tags<input aria-label="Tags" value={tags} disabled={blocked} placeholder="Separate tags with commas" onChange={event => setTags(event.target.value)} /></label>
    {error && <p role="alert" className="learning-error">{error}</p>}<div className="learning-actions"><button type="button" className="quiet-button" disabled={blocked} onClick={onCancel}>Cancel</button><button type="submit" className="accent-button" disabled={blocked}>{saving ? 'Saving…' : 'Save'}</button></div>
  </form>;
}

function Sources({ sources }: { sources: Source[] }) {
  const chats = useChats(), ui = useAppUi();
  if (!sources.length) return <p className="learning-muted">Manually saved.</p>;
  return <section className="learning-sources"><h3>Sources</h3><ul>{sources.map((source, index) => {
    const chat = chats.find(chat => chat.id === source.chatId);
    const target = source.sourceTarget ?? (chat ? { kind: 'chat' as const, chatId: chat.id } : undefined);
    const available = source.available !== false && !!target;
    return <li key={source.chatId + ':' + index}><span>{source.trust === 'untrusted' ? 'Untrusted source' : 'Conversation'} · {dateTime(source.capturedAt)}</span>{available ? <button type="button" className="learning-source-link" onClick={() => ui.openSource(target, source.messageIds?.[0])}>{source.chatTitle || chat?.title || 'Open source'}</button> : <span>Source conversation unavailable</span>}</li>;
  })}</ul></section>;
}

function SkillDetail({ skill, scope, refresh }: { skill: SkillSummary; scope: string; refresh(): Promise<void> }) {
  const client = useClient(), route = useModuleRoute('/skills');
  const [detail, setDetail] = useState<SkillPackageView>(), [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  useEffect(() => { let live = true; void client.skill(skill.sourceId, { scope: scope.replace(/^project:/, '') }).then(detail => { if (live) setDetail(detail); }).catch(error => { if (live) setError(error instanceof Error ? error.message : 'Skill could not be loaded.'); }); return () => { live = false; }; }, [client, skill.sourceId, scope, skill.backupId]);
  const mutate = async (operation: 'delete' | 'revert') => { setBusy(true); setError(''); try { await readResponse(await route(jsonPost({ operation, sourceId: skill.sourceId, backupId: skill.backupId }))); setNotice(operation === 'revert' ? 'Skill reverted.' : 'Skill removed.'); await refresh(); } catch (error) { setError(error instanceof Error ? error.message : 'Skill could not be updated.'); } finally { setBusy(false); } };
  return <div className="learning-detail-inner"><span className="learning-kicker">Self-written skill</span><h2>{skill.name}</h2><p>{skill.description}</p><code className="learning-skill-path">{skill.path}</code>{detail ? <div className="learning-skill-content"><Markdown>{detail.skillMd}</Markdown></div> : !error && <p role="status" className="learning-muted">Loading skill…</p>}{!skill.readOnly && <div className="learning-actions">{skill.backupId && <button type="button" className="quiet-button" disabled={busy} onClick={() => void mutate('revert')}>Revert</button>}<button type="button" className="quiet-button learning-forget" disabled={busy} onClick={() => void mutate('delete')}>Remove</button></div>}{notice && <p role="status" className="learning-notice">{notice}</p>}{error && <p role="alert" className="learning-error">{error}</p>}</div>;
}
