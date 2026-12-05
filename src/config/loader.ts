import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { LoadedProjectConfig, ProjectManifestSchema } from './schema.js';

export const DEFAULT_PROJECTS_DIR = path.resolve(process.cwd(), 'projects');

export function resolveAllowedOrigins(
  explicitOrigins: string[],
  serviceUrls: string[],
): string[] {
  const originSet = new Set<string>();
  for (const rawUrl of [...explicitOrigins, ...serviceUrls]) {
    try {
      originSet.add(new URL(rawUrl).origin);
    } catch {
      // Schema already validates URLs; ignore malformed fallback entries.
    }
  }
  return Array.from(originSet);
}

export function loadProjectConfig(
  projectNameOrFile: string,
  options: { projectsDir?: string; harnessRoot?: string } = {},
): LoadedProjectConfig {
  const harnessRoot = options.harnessRoot ?? process.cwd();
  const projectsDir = options.projectsDir ?? path.resolve(harnessRoot, 'projects');

  let manifestPath: string;
  if (
    projectNameOrFile.endsWith('.yaml') ||
    projectNameOrFile.endsWith('.yml') ||
    projectNameOrFile.endsWith('.json')
  ) {
    manifestPath = path.isAbsolute(projectNameOrFile)
      ? projectNameOrFile
      : path.resolve(harnessRoot, projectNameOrFile);
  } else {
    const yamlCandidate = path.join(projectsDir, `${projectNameOrFile}.yaml`);
    const ymlCandidate = path.join(projectsDir, `${projectNameOrFile}.yml`);
    const jsonCandidate = path.join(projectsDir, `${projectNameOrFile}.json`);
    if (fs.existsSync(yamlCandidate)) {
      manifestPath = yamlCandidate;
    } else if (fs.existsSync(ymlCandidate)) {
      manifestPath = ymlCandidate;
    } else if (fs.existsSync(jsonCandidate)) {
      manifestPath = jsonCandidate;
    } else {
      throw new Error(
        `Project manifest not found for "${projectNameOrFile}" in ${projectsDir}`,
      );
    }
  }

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest file does not exist: ${manifestPath}`);
  }

  const rawText = fs.readFileSync(manifestPath, 'utf8');
  const parsed = manifestPath.endsWith('.json')
    ? JSON.parse(rawText)
    : YAML.parse(rawText);

  const result = ProjectManifestSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid manifest at ${manifestPath}:\n${issues}`);
  }

  const manifest = result.data;
  const resolvedProjectPath = path.isAbsolute(manifest.path)
    ? manifest.path
    : path.resolve(harnessRoot, manifest.path);

  const serviceUrls = manifest.services.map((svc) => svc.url);
  const effectiveAllowedOrigins = resolveAllowedOrigins(
    manifest.exploratory.allowedOrigins,
    serviceUrls,
  );

  return {
    manifestPath,
    resolvedProjectPath,
    manifest,
    effectiveAllowedOrigins,
  };
}

export interface DiscoveredProject {
  name: string;
  manifestPath: string;
  resolvedProjectPath?: string;
  pathExists: boolean;
  valid: boolean;
  error?: string;
  config?: LoadedProjectConfig;
}

export function listProjectConfigs(
  options: { projectsDir?: string; harnessRoot?: string } = {},
): DiscoveredProject[] {
  const harnessRoot = options.harnessRoot ?? process.cwd();
  const projectsDir = options.projectsDir ?? path.resolve(harnessRoot, 'projects');

  if (!fs.existsSync(projectsDir)) {
    return [];
  }

  const entries = fs
    .readdirSync(projectsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.endsWith('.yaml') ||
          entry.name.endsWith('.yml') ||
          entry.name.endsWith('.json')),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  return entries.map((entry) => {
    const manifestPath = path.join(projectsDir, entry.name);
    const fallbackName = entry.name.replace(/\.(yaml|yml|json)$/, '');
    try {
      const config = loadProjectConfig(manifestPath, { projectsDir, harnessRoot });
      return {
        name: config.manifest.name,
        manifestPath,
        resolvedProjectPath: config.resolvedProjectPath,
        pathExists: fs.existsSync(config.resolvedProjectPath),
        valid: true,
        config,
      };
    } catch (err) {
      return {
        name: fallbackName,
        manifestPath,
        pathExists: false,
        valid: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}
