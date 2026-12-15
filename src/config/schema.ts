import { z } from 'zod';

export const DeterministicStepSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().positive().default(120_000),
  env: z.record(z.string(), z.string()).default({}),
});
export type DeterministicStepConfig = z.infer<typeof DeterministicStepSchema>;

export const ServiceConfigSchema = z.object({
  name: z.string().min(1),
  command: z.string().min(1),
  cwd: z.string().optional(),
  url: z.string().url(),
  healthcheck: z.string().url().optional(),
  startupTimeoutMs: z.number().int().positive().default(30_000),
  env: z.record(z.string(), z.string()).default({}),
});
export type ServiceConfig = z.infer<typeof ServiceConfigSchema>;

export const ExploratoryConfigSchema = z.object({
  enabled: z.boolean().default(true),
  provider: z.enum(['gemini', 'anthropic', 'openai']).optional(),
  model: z.string().optional(),
  fallbackProvider: z.enum(['gemini', 'anthropic', 'openai']).optional(),
  fallbackModel: z.string().optional(),
  baseUrl: z.string().url().optional(),
  vision: z.boolean().default(true),
  maxSteps: z.number().int().min(2).max(100).default(25),
  recommend: z.array(z.enum(['ux', 'technical'])).optional(),
  allowedOrigins: z.array(z.string().url()).default([]),
  journeys: z.array(z.string().min(1)).default([]),
  instructions: z.string().optional(),
});
export type ExploratoryConfig = z.infer<typeof ExploratoryConfigSchema>;

export const ProjectManifestSchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  baseBranch: z.string().min(1).default('main'),
  gitRepos: z.array(z.string().min(1)).optional(),
  preflight: z.array(DeterministicStepSchema).default([]),
  deterministic: z.array(DeterministicStepSchema).default([]),
  services: z.array(ServiceConfigSchema).default([]),
  exploratory: ExploratoryConfigSchema.default({}),
});

export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;

export interface LoadedProjectConfig {
  manifestPath: string;
  resolvedProjectPath: string;
  manifest: ProjectManifest;
  effectiveAllowedOrigins: string[];
}
