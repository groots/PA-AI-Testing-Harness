import { ExploratoryVerdict, ExploratoryVerdictInput } from '../types.js';
import { AgentProvider, AgentRunInput } from './provider.js';

export interface MockAgentStep {
  tool: string;
  args: Record<string, unknown>;
}

export class MockAgentProvider implements AgentProvider {
  readonly name = 'mock';

  constructor(
    private readonly options: {
      script?: (input: AgentRunInput) => Promise<ExploratoryVerdictInput> | ExploratoryVerdictInput;
      steps?: MockAgentStep[];
      verdict?: ExploratoryVerdictInput;
    } = {},
  ) {}

  async run(input: AgentRunInput): Promise<ExploratoryVerdict> {
    const startedAt = Date.now();
    let stepsUsed = 0;

    if (this.options.script) {
      const payload = await this.options.script(input);
      stepsUsed = input.tools.getTraces().length + 1;
      const submitted = await input.tools.execute(
        stepsUsed,
        'submit_verdict',
        payload as unknown as Record<string, unknown>,
      );
      if (!submitted.verdict) {
        throw new Error(`Mock verdict failed validation: ${JSON.stringify(submitted.result)}`);
      }
      return {
        ...submitted.verdict,
        metrics: {
          provider: this.name,
          model: 'mock-deterministic',
          stepsUsed,
          durationMs: Date.now() - startedAt,
        },
      };
    }

    const steps = this.options.steps ?? [];
    for (const step of steps) {
      stepsUsed += 1;
      await input.tools.execute(stepsUsed, step.tool, step.args);
    }

    const payload: ExploratoryVerdictInput = this.options.verdict ?? {
      status: 'pass',
      summary: `Mock verification completed for ${input.projectName}.`,
      testedScenarios: [
        { name: 'Mock smoke check', outcome: 'pass', notes: 'Executed via MockAgentProvider' },
      ],
      findings: [],
      recommendations: [],
      recommendedRegressionTests: [],
    };

    stepsUsed += 1;
    const submitted = await input.tools.execute(
      stepsUsed,
      'submit_verdict',
      payload as unknown as Record<string, unknown>,
    );
    if (!submitted.verdict) {
      throw new Error(`Mock verdict failed validation: ${JSON.stringify(submitted.result)}`);
    }

    return {
      ...submitted.verdict,
      metrics: {
        provider: this.name,
        model: 'mock-deterministic',
        stepsUsed,
        durationMs: Date.now() - startedAt,
      },
    };
  }
}
