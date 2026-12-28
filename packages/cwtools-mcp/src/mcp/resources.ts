import {
  analyzeDiagnosticKnowledge,
  getProjectProfilePath,
  queryGameKnowledge,
  queryWorkflowHints,
  type HostServices,
} from 'cwtools-shared';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BUNDLED_SKILLS } from '../generated/bundledSkills';

const SKILL_RESOURCE_PREFIX = 'cwtools://skills/';
const SKILL_INSTRUCTION_DESC_MAX_LEN = 500;
const SKILL_RESOURCE_HEADER = [
  'Stellaris domain playbooks are built into this MCP server and do not depend on the workspace.',
  'Read only the relevant cwtools://skills/<name> body on demand when a matching task arises',
  '(read cwtools://skills/catalog for the full catalog; relative links between skill documents',
  'refer to sibling cwtools://skills/<name> resources):',
].join('\n');

function formatSkillInstructionDescription(description: string): string {
  const normalized = description.replace(/\s+/g, ' ').trim();
  if (normalized.length <= SKILL_INSTRUCTION_DESC_MAX_LEN) return normalized;
  return `${normalized.slice(0, SKILL_INSTRUCTION_DESC_MAX_LEN - 3).trimEnd()}...`;
}

// Build MCP `instructions` with a scenario list from bundled, project, and user skills
// so clients that inject server instructions can pick the matching skill without fetching the catalog first.
export function buildSkillResourceInstructions(workspaceRoot?: string): string {
  const skills = discoverSkills(workspaceRoot);
  if (skills.length === 0) return SKILL_RESOURCE_HEADER;
  const lines = skills.map(skill => {
    const uri = `${SKILL_RESOURCE_PREFIX}${encodeURIComponent(skill.name)}`;
    const desc = formatSkillInstructionDescription(skill.description || `Paradox modding skill ${skill.name}`);
    return `- ${uri}: ${desc}`;
  });
  return `${SKILL_RESOURCE_HEADER}\n${lines.join('\n')}`;
}

export const SKILL_RESOURCE_INSTRUCTIONS = buildSkillResourceInstructions();
export const RESOURCE_URIS = [
  'cwtools://knowledge/game',
  'cwtools://knowledge/diagnostic-routing',
  'cwtools://knowledge/workflow-hints',
  'cwtools://project/profile',
  'cwtools://project/knowledge-manifest',
  'cwtools://skills/catalog',
] as const;

export function listResources(host?: HostServices) {
  const base = [
    {
      uri: 'cwtools://knowledge/game',
      name: 'CWTools game knowledge',
      description: 'Current-game semantic catalog summary and stable evidence-routing guidance.',
      mimeType: 'application/json',
    },
    {
      uri: 'cwtools://knowledge/diagnostic-routing',
      name: 'CWTools diagnostic routing',
      description: 'Structured diagnostic routing guidance and suggested tools.',
      mimeType: 'application/json',
    },
    {
      uri: 'cwtools://knowledge/workflow-hints',
      name: 'CWTools workflow hints',
      description: 'Reusable workflow hints for diagnostics, localisation, and entity lookup.',
      mimeType: 'application/json',
    },
    {
      uri: 'cwtools://project/profile',
      name: 'CWTools project profile',
      description: 'The generated .cwtools/project/profile.json if available.',
      mimeType: 'application/json',
    },
    {
      uri: 'cwtools://project/knowledge-manifest',
      name: 'CWTools project knowledge manifest',
      description: 'Freshness, domains, counts, and fingerprints for the initialize_project semantic knowledge pack.',
      mimeType: 'application/json',
    },
  ];

  const skills = listSkillResources(host?.workspaceRoot);
  if (host?.projectSupported === false) return skills;
  if (host?.projectKind === 'cwt-only') {
    return [
      ...base.filter(resource => resource.uri === 'cwtools://knowledge/diagnostic-routing'),
      ...skills,
    ];
  }
  return [...base, ...skills];
}

export async function readResource(host: HostServices, uri: string) {
  const skill = readSkillResource(host.workspaceRoot, uri);
  if (skill) return skill;
  if (host.projectSupported === false
    || (host.projectKind === 'cwt-only' && uri !== 'cwtools://knowledge/diagnostic-routing')) {
    const code = host.projectKind === 'ambiguous'
      ? 'project_ambiguous'
      : host.projectSupported === false ? 'project_not_supported' : 'resource_not_available_in_cwt_only';
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: `${JSON.stringify({ status: 'error', error: { code, message: host.projectSupportReason ?? 'Resource is not available for this workspace.' } }, null, 2)}\n`,
      }],
    };
  }
  const data = await readResourceData(host, uri);
  return {
    contents: [
      {
        uri,
        mimeType: 'application/json',
        text: `${JSON.stringify(data, null, 2)}\n`,
      },
    ],
  };
}

interface DiscoveredSkill {
  name: string;
  description: string;
  source: 'built-in' | 'project' | 'user';
  filePath?: string;
  markdown?: string;
}

function discoverSkills(workspaceRoot?: string): DiscoveredSkill[] {
  const roots: Array<{ dir: string; source: 'project' | 'user' }> = [];
  if (workspaceRoot) {
    roots.push({ dir: path.join(workspaceRoot, '.agents', 'skills'), source: 'project' });
    roots.push({ dir: path.join(workspaceRoot, '.cwtools', 'skills'), source: 'project' });
  }
  const home = os.homedir();
  if (home) {
    roots.push({ dir: path.join(home, '.cwtools', 'skills'), source: 'user' });
  }

  const byName = new Map<string, DiscoveredSkill>(BUNDLED_SKILLS.map(skill => [
    skill.name,
    { name: skill.name, description: skill.description, source: 'built-in', markdown: skill.markdown },
  ]));
  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(root.dir, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      let raw = '';
      try {
        raw = fs.readFileSync(skillFile, 'utf8');
      } catch {
        continue;
      }
      const description = readSkillDescription(raw, `Paradox skill ${entry.name}`);
      const existing = byName.get(entry.name);
      if (!existing || existing.source === 'built-in') {
        byName.set(entry.name, {
          name: entry.name,
          description,
          source: root.source,
          filePath: skillFile,
        });
      }
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function readSkillDescription(raw: string, fallback: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)?.[1];
  if (!frontmatter) return fallback;
  const lines = frontmatter.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const match = /^description\s*:\s*(.*)$/.exec(lines[index] ?? '');
    if (!match) continue;
    const value = (match[1] ?? '').trim();
    if (/^[>|][+-]?$/.test(value)) {
      const parts: string[] = [];
      while (index + 1 < lines.length && /^\s+/.test(lines[index + 1] ?? '')) {
        const part = (lines[++index] ?? '').trim();
        if (part) parts.push(part);
      }
      return parts.join(' ') || fallback;
    }
    return value.replace(/^['"]|['"]$/g, '') || fallback;
  }
  return fallback;
}

export function listSkillResources(workspaceRoot?: string) {
  return [
    {
      uri: 'cwtools://skills/catalog',
      name: 'CWTools Paradox skills catalog',
      description: 'Catalog of bundled, workspace, and user Paradox modding skills exposed as cwtools://skills/<name> resources.',
      mimeType: 'application/json',
    },
    ...discoverSkills(workspaceRoot).map(skill => ({
      uri: `cwtools://skills/${encodeURIComponent(skill.name)}`,
      name: `Paradox Skill: ${skill.name}`,
      description: skill.description || `Paradox modding skill ${skill.name}`,
      mimeType: 'text/markdown',
    })),
  ];
}

export function tryReadSkillResource(workspaceRoot: string | undefined, uri: string) {
  if (!uri.startsWith(SKILL_RESOURCE_PREFIX)) return undefined;
  if (uri === 'cwtools://skills/catalog') {
    const skills = discoverSkills(workspaceRoot);
    return {
      contents: [{
        uri,
        mimeType: 'application/json',
        text: `${JSON.stringify({
          status: 'ready',
          count: skills.length,
          skills: skills.map(skill => ({
            name: skill.name,
            description: skill.description,
            source: skill.source,
            uri: `cwtools://skills/${encodeURIComponent(skill.name)}`,
          })),
        }, null, 2)}\n`,
      }],
    };
  }
  const skillName = decodeURIComponent(uri.slice(SKILL_RESOURCE_PREFIX.length));
  const found = discoverSkills(workspaceRoot).find(entry => entry.name === skillName);
  let text = found?.markdown;
  if (found?.filePath) {
    try {
      text = fs.readFileSync(found.filePath, 'utf8').trim();
    } catch {
      text = undefined;
    }
  }
  if (text !== undefined) {
    return {
      contents: [{
        uri,
        mimeType: 'text/markdown',
        text: `${text}\n`,
      }],
    };
  }
  return undefined;
}

export function readSkillResource(workspaceRoot: string | undefined, uri: string) {
  const found = tryReadSkillResource(workspaceRoot, uri);
  if (found) return found;
  if (!uri.startsWith(SKILL_RESOURCE_PREFIX)) return undefined;
  const skillName = decodeURIComponent(uri.slice(SKILL_RESOURCE_PREFIX.length));
  return {
    contents: [{
      uri,
      mimeType: 'application/json',
      text: `${JSON.stringify({
        status: 'error',
        error: { code: 'skill_not_found', message: `Unknown CWTools skill: ${skillName}` },
      }, null, 2)}\n`,
    }],
  };
}

async function readResourceData(host: HostServices, uri: string): Promise<unknown> {
  switch (uri) {
    case 'cwtools://knowledge/game': {
      const catalog = await host.lsp.executeCommand(
        'cwtools.ai.getSemanticCatalog',
        [[], []],
        { timeoutMs: 10_000 },
      ).catch(() => undefined);
      return queryGameKnowledge('paradox', catalog);
    }
    case 'cwtools://knowledge/diagnostic-routing':
      return {
        status: 'ready',
        routes: [
          analyzeDiagnosticKnowledge({ message: 'syntax error' }),
          analyzeDiagnosticKnowledge({ message: 'missing localisation key' }),
          analyzeDiagnosticKnowledge({ message: 'scope mismatch' }),
          analyzeDiagnosticKnowledge({ message: 'unknown' }),
        ],
      };
    case 'cwtools://knowledge/workflow-hints':
      return queryWorkflowHints();
    case 'cwtools://project/profile': {
      const profilePath = getProjectProfilePath(host.workspaceRoot);
      const read = await host.filesystem.readTextFile(profilePath);
      return read.exists
        ? JSON.parse(read.content)
        : {
            status: 'missing',
            profilePath,
            _hint: 'Call initialize_project to generate the profile, then read this resource again.',
          };
    }
    case 'cwtools://project/knowledge-manifest': {
      const manifestPath = path.join(host.workspaceRoot, '.cwtools', 'project', 'knowledge', 'manifest.json');
      const read = await host.filesystem.readTextFile(manifestPath);
      return read.exists
        ? JSON.parse(read.content)
        : {
            status: 'missing',
            manifestPath,
            _hint: 'Call initialize_project and wait for the knowledge export to complete.',
          };
    }
    default:
      return {
        status: 'error',
        error: {
          code: 'resource_not_found',
          message: `Unknown CWTools MCP resource: ${uri}`,
        },
      };
  }
}
