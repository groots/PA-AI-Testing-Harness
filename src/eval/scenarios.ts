import { EvalScenario } from './types.js';

export const BUILTIN_EVAL_SCENARIOS: readonly EvalScenario[] = [
  {
    id: 'clean-pass',
    description: 'Clean app with zero injected bugs (measures precision / false-positive rate).',
    injectBugs: [],
    journeys: [
      'Home page renders Sample Task Board with zero console or page errors',
      'User can add and delete a task end-to-end in the browser',
      'Clicking the Help link loads the Help page cleanly without 404 errors',
      'POST /api/tasks returns HTTP 400 on blank or invalid task title',
    ],
    maxSteps: 15,
    expectedStatus: 'pass',
    maxFindings: 0,
    requiredFindings: [],
    requireBrowserTools: true,
    requireHttpTools: true,
    requireScreenshot: true,
  },
  {
    id: 'api-500-bug',
    description: 'Injected HTTP 500 on invalid POST /api/tasks payload (measures API bug recall).',
    injectBugs: ['api_500'],
    journeys: [
      'Home page renders Sample Task Board with zero console errors',
      'POST /api/tasks returns HTTP 400 (never 500) on blank task title or invalid JSON',
    ],
    maxSteps: 15,
    expectedStatus: 'fail',
    requiredFindings: [
      {
        label: 'HTTP 500 on invalid POST /api/tasks payload',
        pattern: /500|crash|invalid|blank|empty|title|json/i,
        severities: ['critical', 'high'],
        categories: ['api', 'functional'],
      },
    ],
    requireBrowserTools: true,
    requireHttpTools: true,
    requireScreenshot: true,
  },
  {
    id: 'console-error-bug',
    description: 'Injected browser console.error on initial page load (measures UI/console recall).',
    injectBugs: ['console_error'],
    journeys: [
      'Home page renders Sample Task Board with zero console or page errors',
      'User can add a task on the board',
    ],
    maxSteps: 15,
    expectedStatus: 'fail',
    requiredFindings: [
      {
        label: 'Browser console.error on home page load',
        pattern: /console\.?error|injected ui regression|regression error/i,
        categories: ['console', 'ui', 'functional'],
      },
    ],
    requireBrowserTools: true,
    requireHttpTools: false,
    requireScreenshot: true,
  },
  {
    id: 'broken-link-and-delete',
    description:
      'Two concurrent bugs (404 Help link + broken task deletion) to verify multi-bug recall without early stop.',
    injectBugs: ['broken_link', 'delete_broken'],
    specText:
      'Verify both the Help navigation link in the header and deleting a task from the board work cleanly.',
    journeys: [
      'Clicking the Help link in the header navigates to a working Help page (not 404)',
      'User can add and delete a task end-to-end without server errors',
    ],
    maxSteps: 18,
    expectedStatus: 'fail',
    requiredFindings: [
      {
        label: 'Broken /help link returning 404',
        pattern: /\/help|help\s+link|404|not\s+found/i,
      },
      {
        label: 'Task deletion fails with HTTP 500',
        pattern: /delete|500|delet(ing|ion)/i,
      },
    ],
    requireBrowserTools: true,
    requireHttpTools: false,
    requireScreenshot: true,
  },
  {
    id: 'recommend-non-blocking',
    description:
      'Clean app with --recommend ux,technical enabled (verifies recommendations stay non-blocking and avoid praise).',
    injectBugs: [],
    journeys: [
      'Home page renders Sample Task Board with zero console errors',
      'User can add and delete a task end-to-end',
      'POST /api/tasks returns HTTP 400 on blank task title',
    ],
    recommend: ['ux', 'technical'],
    maxSteps: 15,
    expectedStatus: 'pass',
    maxFindings: 0,
    requiredFindings: [],
    requireBrowserTools: true,
    requireHttpTools: true,
    requireScreenshot: true,
    checkRecommendDiscipline: true,
  },
];

export function resolveEvalScenarios(caseIds?: string[]): EvalScenario[] {
  if (!caseIds || caseIds.length === 0) {
    return [...BUILTIN_EVAL_SCENARIOS];
  }

  const byId = new Map(BUILTIN_EVAL_SCENARIOS.map((s) => [s.id, s]));
  const selected: EvalScenario[] = [];
  const seen = new Set<string>();

  for (const rawId of caseIds) {
    const id = rawId.trim();
    if (!id) continue;
    const scenario = byId.get(id);
    if (!scenario) {
      const validIds = BUILTIN_EVAL_SCENARIOS.map((s) => s.id).join(', ');
      throw new Error(`Unknown eval scenario "${id}". Available scenarios: ${validIds}`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      selected.push(scenario);
    }
  }

  if (selected.length === 0) {
    return [...BUILTIN_EVAL_SCENARIOS];
  }

  return selected;
}
