import { useEffect, useState } from 'react';
import { Badge, Button, Dialog, Markdown, Notice, Spinner, useClient, type SkillPackageView } from '@geode/ui';
import { compactPath, type LearningSkillSummary } from './state';

export interface SkillDetailProps {
  skill: LearningSkillSummary;
  scope: string;
  active: boolean;
  onBack(): void;
  onMutate(mutation: { operation: 'delete' | 'revert'; sourceId: string; backupId?: string }): Promise<{ operation: string; deleted?: boolean }>;
}

export default function SkillDetail({ skill, scope, active, onBack, onMutate }: SkillDetailProps) {
  const client = useClient();
  const [detail, setDetail] = useState<SkillPackageView>();
  const [loading, setLoading] = useState(!skill.skillMd);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(!skill.skillMd);
    void client
      .skill(skill.sourceId, { scope: scope.replace(/^project:/, '') })
      .then(view => { if (live) { setDetail(view); setLoading(false); } })
      .catch(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [client, skill.sourceId, scope, skill.backupId]);

  const skillMd = detail?.skillMd ?? skill.skillMd;
  const fullPath = skill.folderPath || skill.path;

  const run = async (operation: 'delete' | 'revert') => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await onMutate({ operation, sourceId: skill.sourceId, backupId: skill.backupId });
      setConfirmRemove(false);
      if (operation === 'delete' || result.deleted) onBack();
      else setNotice('Skill reverted.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Skill could not be updated.');
      setConfirmRemove(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ln-detail" data-testid="learning-skill-detail">
      <div className="ln-detail-bar">
        <Button variant="ghost" className="ln-back-btn" onClick={onBack}>
          ← Back to Skills
        </Button>
        {!skill.readOnly && active && (
          <div className="ln-detail-actions">
            {skill.backupId && (
              <Button disabled={busy} onClick={() => void run('revert')}>
                Revert
              </Button>
            )}
            <Button variant="ghost" className="ln-danger-btn" disabled={busy} onClick={() => setConfirmRemove(true)}>
              Remove
            </Button>
          </div>
        )}
      </div>

      <div className="ln-detail-header">
        <span className="ln-badges">
          <Badge tone="neutral">Self-written skill</Badge>
          {skill.backupId && <Badge tone="accent">Revert available</Badge>}
        </span>
        <h3 className="ln-detail-title">{skill.name}</h3>
        {skill.description && <p className="ln-detail-lead">{skill.description}</p>}
        {fullPath && (
          <p className="ln-skill-path" title={fullPath}>
            <code>{compactPath(fullPath)}</code>
          </p>
        )}
      </div>

      {notice && <Notice tone="info">{notice}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}

      <div className="ln-skill-markdown">
        {skillMd ? <Markdown>{skillMd}</Markdown> : loading ? <Spinner label="Loading skill instructions" /> : <p className="ln-muted">Instructions unavailable.</p>}
      </div>

      <Dialog
        open={confirmRemove}
        onClose={() => { if (!busy) setConfirmRemove(false); }}
        title={`Remove ${skill.name}?`}
        description="This deletes the self-written skill package from this scope."
        actions={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmRemove(false)}>Cancel</Button>
            <Button variant="danger" busy={busy} onClick={() => void run('delete')}>Remove</Button>
          </>
        }
      />
    </div>
  );
}
