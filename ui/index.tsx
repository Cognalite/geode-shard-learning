import { defineModule } from '@geode/ui';
import ActivityPane from './ActivityPane';
import KnowledgePane from './KnowledgePane';
import LearningSettings from './LearningSettings';

export default defineModule({
  settings: [
    {
      id: 'knowledge',
      title: 'Knowledge',
      description: 'Saved learnings, profile, and self-written skills.',
      icon: 'spark',
      chrome: 'bare',
      entry: 'learning.knowledge',
    },
    {
      id: 'activity',
      title: 'Activity',
      description: 'Recent changes and background reflection runs.',
      icon: 'clock',
      chrome: 'bare',
      entry: 'learning.activity',
    },
    {
      id: 'settings',
      title: 'Settings',
      description: 'Self-improvement and Personalization with task model overrides.',
      icon: 'sliders',
      chrome: 'section',
      entry: 'learning.settings',
    },
  ],
  entries: {
    'learning.knowledge': {
      component: KnowledgePane,
      source: ['ui/KnowledgePane.tsx', 'ui/EntryDetail.tsx', 'ui/EntryDialog.tsx', 'ui/SkillDetail.tsx', 'ui/store.ts', 'ui/state.ts', 'ui/learning.css'],
      description: 'Searchable learnings, profile entries, pending candidates and self-written skills.',
    },
    'learning.activity': {
      component: ActivityPane,
      source: ['ui/ActivityPane.tsx', 'ui/EntryDetail.tsx', 'ui/store.ts', 'ui/state.ts', 'ui/learning.css'],
      description: 'Chronological learning changes and recent reflection runs.',
    },
    'learning.settings': {
      component: LearningSettings,
      source: ['ui/LearningSettings.tsx', 'ui/store.ts', 'ui/state.ts', 'ui/learning.css'],
      description: 'Self-improvement and Personalization controls with model overrides.',
    },
  },
  styles: ['ui/learning.css'],
});
