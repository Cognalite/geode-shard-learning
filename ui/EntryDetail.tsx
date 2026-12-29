import { useState } from 'react';
import { Badge, Button, Dialog, Disclosure, Notice, useAppUi, useChats } from '@geode/ui';
import type { Entry, MutationInput, MutationResult, Revision, ScopeInfo, Source } from '../src/types';
import EntryDialog from './EntryDialog';
import { dateTime, eventStatusMeta, kindLabel, profileKindLabel, scopeDisplayName } from './state';

export function EntryBadges({ entry }: { entry: Entry }) {
  const kindTone = entry.kind === 'profile' ? 'neutral' : entry.learningKind === 'mistake' ? 'warning' : 'accent';
  const primaryLabel = entry.kind === 'profile' ? profileKindLabel(entry.profileKind) : kindLabel(entry);
  return (
    <span className="ln-badges">
      <Badge tone={kindTone}>{primaryLabel}</Badge>
      {entry.state === 'faded' && <Badge dot tone="neutral">Cold</Badge>}
      {entry.state === 'forgotten' && <Badge tone="warning">Forgotten</Badge>}
      {entry.state === 'deleted' && <Badge tone="neutral">Removed</Badge>}
      {entry.confidence === 'tentative' && <span className="ln-tag-chip">Tentative</span>}
      {entry.trust === 'untrusted' && <span className="ln-tag-chip ln-tag-warn">Untrusted</span>}
    </span>
  );
}

export function SourceButton({ source, requestClose }: { source: Source; requestClose?: (then?: () => void) => void }) {
  const chats = useChats();
  const ui = useAppUi();
  const chat = chats.find(item => item.id === source.chatId);
  const target = source.sourceTarget ?? (chat ? { kind: 'chat' as const, chatId: chat.id } : undefined);
  const available = source.available !== false && !!target;
  if (!available || !target) return <span className="ln-muted">Source conversation unavailable</span>;
  const label = source.chatTitle || chat?.title || 'Open source';
  const open = () => {
    const go = () => ui.openSource(target, source.messageIds?.[0]);
    if (requestClose) requestClose(go);
    else go();
  };
  return (
    <button type="button" className="ln-source-link" onClick={open}>
      {label}
    </button>
  );
}

export interface EntryDetailProps {
  entry: Entry;
  revisions: Revision[];
  scopes: ScopeInfo[];
  scope: string;
  active: boolean;
  backLabel: string;
  requestClose?: (then?: () => void) => void;
  onBack(): void;
  onMutate(input: MutationInput): Promise<MutationResult>;
  onViewGlobal(entryId: string): void;
}

export default function EntryDetail({
  entry,
  revisions,
  scopes,
  scope,
  active,
  backLabel,
  requestClose,
  onBack,
  onMutate,
  onViewGlobal,
}: EntryDetailProps) {
  const [editing, setEditing] = useState(false);
  const [editRevision, setEditRevision] = useState(entry.revision);
  const [confirmForget, setConfirmForget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [promotedId, setPromotedId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const history = revisions.filter(item => item.entryId === entry.id).sort((a, b) => b.revision - a.revision);
  const canEdit = active && (entry.state === 'active' || entry.state === 'faded');
  const canPromote = active && scope !== 'global' && entry.state === 'active';

  const run = async (input: MutationInput, doneMessage: string): Promise<MutationResult> => {
    setBusy(true);
    setError('');
    setNotice('');
    setPromotedId(null);
    try {
      const result = await onMutate({ id: entry.id, expectedRevision: entry.revision, ...input });
      setNotice(doneMessage);
      return result;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'This item could not be updated.';
      setError(message);
      throw reason;
    } finally {
      setBusy(false);
    }
  };

  const handlePromote = async () => {
    try {
      const result = await run({ operation: 'promote' }, 'Promoted to Global.');
      if (result.entry?.id) setPromotedId(result.entry.id);
    } catch { /* error state already set */ }
  };

  const handleForget = async () => {
    try {
      await run({ operation: 'forget' }, 'Forgotten. It will no longer be recalled.');
      setConfirmForget(false);
    } catch {
      setConfirmForget(false);
    }
  };

  return (
    <div className="ln-detail" data-testid="learning-entry-detail">
      <div className="ln-detail-bar">
        <Button variant="ghost" className="ln-back-btn" onClick={onBack}>
          ← Back to {backLabel}
        </Button>
        <div className="ln-detail-actions">
          {canEdit && (
            <Button
              disabled={busy}
              onClick={() => { setEditRevision(entry.revision); setError(''); setEditing(true); }}
            >
              Edit
            </Button>
          )}
          {canEdit && entry.state === 'faded' && (
            <Button
              disabled={busy}
              onClick={() => void run({ operation: 'update', title: entry.title }, 'Reactivated. It will be recalled again.').catch(() => {})}
            >
              Reactivate
            </Button>
          )}
          {canPromote && (
            <Button disabled={busy} onClick={() => void handlePromote()}>
              Promote to Global
            </Button>
          )}
          {history.length > 1 && (
            <Button
              variant="ghost"
              disabled={busy || !active}
              onClick={() => void run({ operation: 'undo' }, 'Previous version restored.').catch(() => {})}
            >
              Undo last change
            </Button>
          )}
          {canEdit && (
            <Button variant="ghost" className="ln-danger-btn" disabled={busy} onClick={() => setConfirmForget(true)}>
              Forget
            </Button>
          )}
        </div>
      </div>

      <div className="ln-detail-header">
        <EntryBadges entry={entry} />
        <h3 className="ln-detail-title">{entry.title}</h3>
      </div>

      {entry.state === 'faded' && (
        <Notice
          tone="info"
          actions={active ? (
            <Button
              disabled={busy}
              onClick={() => void run({ operation: 'update', title: entry.title }, 'Reactivated. It will be recalled again.').catch(() => {})}
            >
              Reactivate
            </Button>
          ) : undefined}
        >
          Cold: kept and searchable on demand, but no longer recalled automatically.
        </Notice>
      )}

      {notice && (
        <Notice
          tone="info"
          actions={promotedId ? <Button onClick={() => onViewGlobal(promotedId)}>View in Global</Button> : undefined}
        >
          {notice}
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}

      <p className="ln-detail-content">{entry.content}</p>

      {!!entry.tags?.length && (
        <ul className="ln-tag-list" aria-label="Tags">
          {entry.tags.map(tag => <li key={tag} className="ln-tag-chip">{tag}</li>)}
        </ul>
      )}

      <dl className="ln-meta-grid">
        <div>
          <dt>Confidence</dt>
          <dd className="ln-cap">{entry.confidence}</dd>
        </div>
        <div>
          <dt>Saved</dt>
          <dd>{dateTime(entry.createdAt)}</dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{dateTime(entry.updatedAt)}</dd>
        </div>
        {entry.lastUsedAt && (
          <div>
            <dt>Last used</dt>
            <dd>{dateTime(entry.lastUsedAt)}</dd>
          </div>
        )}
        {entry.profileKind && (
          <div>
            <dt>Profile kind</dt>
            <dd className="ln-cap">{profileKindLabel(entry.profileKind)}</dd>
          </div>
        )}
        {entry.promotedFrom && (
          <div>
            <dt>Promoted from</dt>
            <dd>{scopeDisplayName(entry.promotedFrom.scope, scopes)}</dd>
          </div>
        )}
      </dl>

      <section className="ln-detail-section" aria-label="Sources">
        <h4 className="ln-subhead">Sources</h4>
        {entry.sources.length === 0 ? (
          <p className="ln-muted">Manually saved.</p>
        ) : (
          <ul className="ln-sources-list">
            {entry.sources.map((source, index) => (
              <li key={`${source.chatId}:${index}`} className="ln-source-row">
                <SourceButton source={source} requestClose={requestClose} />
                <span className="ln-muted">
                  {source.trust === 'untrusted' ? 'Untrusted source' : 'Conversation'} · {dateTime(source.capturedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {history.length > 0 && (
        <Disclosure
          title="Revision history"
          summary={`${history.length} ${history.length === 1 ? 'version' : 'versions'}`}
          defaultOpen={false}
        >
          <ol className="ln-revisions-list">
            {history.map(rev => {
              const meta = eventStatusMeta(rev.operation);
              return (
                <li key={rev.revision} className="ln-revision-row">
                  <div className="ln-revision-copy">
                    <div className="ln-revision-meta">
                      <Badge tone={meta.tone} dot={meta.dot}>{meta.label}</Badge>
                      <span className="ln-muted">v{rev.revision} · {dateTime(rev.at)}</span>
                    </div>
                    <p className="ln-revision-title">{rev.snapshot.title}</p>
                  </div>
                  {rev.revision !== entry.revision && active && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void run({ operation: 'undo', targetRevision: rev.revision }, 'Selected version restored.').catch(() => {})}
                    >
                      Restore this version
                    </Button>
                  )}
                </li>
              );
            })}
          </ol>
        </Disclosure>
      )}

      <EntryDialog
        open={editing}
        initial={entry}
        onSave={async draft => {
          await run({ operation: 'update', expectedRevision: editRevision, ...draft }, 'Changes saved.');
        }}
        onClose={() => setEditing(false)}
      />

      <Dialog
        open={confirmForget}
        onClose={() => { if (!busy) setConfirmForget(false); }}
        title="Forget this item?"
        description="Forgetting stops automatic recall and prevents Learning Loop from re-learning this topic from its source conversations. You can still restore it later from revision history."
        actions={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmForget(false)}>Cancel</Button>
            <Button variant="danger" busy={busy} onClick={() => void handleForget()}>Forget</Button>
          </>
        }
      />
    </div>
  );
}
