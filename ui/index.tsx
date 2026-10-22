import { defineModule, Entry, NavRow, SettingsIcon, useModulePage } from '@geode/ui';
import LearningPage from './LearningPage';
import LearningSettings from './LearningSettings';

function LearningPageEntry() { return <Entry name="learning.page" />; }

function LearningNav() {
  const page = useModulePage('page');
  return <NavRow label="Learning" icon={<SettingsIcon name="spark" />} active={page.active} aria-current={page.active ? 'page' : undefined} onClick={page.open} />;
}

export default defineModule({
  settings: [{ id: 'learning', title: 'Learning', description: 'Automatic learning and personalization.', entry: 'learning.settings' }],
  entries: {
    'learning.page': { component: LearningPage, source: ['ui/LearningPage.tsx', 'ui/state.ts', 'ui/learning.css'], description: 'Memory, lessons, profiles and learned skills over time.' },
    'learning.settings': { component: LearningSettings, source: ['ui/LearningSettings.tsx', 'ui/state.ts'], description: 'Self-improvement and Personalization with task model overrides.' },
  },
  add: [
    { to: 'shell.nav-extras', id: 'navigation', component: LearningNav, order: 20 },
    { to: 'shell.pages', id: 'page', component: LearningPageEntry, order: 20 },
  ],
});
