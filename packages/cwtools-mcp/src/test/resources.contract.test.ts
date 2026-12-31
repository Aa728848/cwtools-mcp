import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createUnavailableDiagnosticsHost,
  createUnavailableLspHost,
  type HostServices,
} from 'cwtools-shared';
import {
  buildSkillResourceInstructions,
  listResources,
  readResource,
  SKILL_RESOURCE_INSTRUCTIONS,
} from '../mcp/resources';

describe('MCP resources contract', () => {
  it('lists project and knowledge resources', () => {
    const resources = listResources();
    expect(resources.map(resource => resource.uri)).to.deep.equal([
      'cwtools://knowledge/game',
      'cwtools://knowledge/diagnostic-routing',
      'cwtools://knowledge/workflow-hints',
      'cwtools://project/profile',
      'cwtools://project/knowledge-manifest',
      'cwtools://skills/catalog',
      'cwtools://skills/stellaris-expression-patterns',
      'cwtools://skills/stellaris-inline-script-templating',
      'cwtools://skills/stellaris-interface-editing',
      'cwtools://skills/stellaris-model-asset-editing',
      'cwtools://skills/stellaris-parameter-patterns',
      'cwtools://skills/stellaris-particle-editing',
      'cwtools://skills/stellaris-shader',
    ]);
  });

  it('keeps bundled skills available for unsupported projects and retains diagnostics routing for CWT-only', () => {
    const unsupported = createHost();
    unsupported.projectSupported = false;
    unsupported.projectKind = 'unsupported';
    expect(listResources(unsupported).map(resource => resource.uri)).to.deep.equal([
      'cwtools://skills/catalog',
      'cwtools://skills/stellaris-expression-patterns',
      'cwtools://skills/stellaris-inline-script-templating',
      'cwtools://skills/stellaris-interface-editing',
      'cwtools://skills/stellaris-model-asset-editing',
      'cwtools://skills/stellaris-parameter-patterns',
      'cwtools://skills/stellaris-particle-editing',
      'cwtools://skills/stellaris-shader',
    ]);

    const cwt = createHost();
    cwt.projectKind = 'cwt-only';
    expect(listResources(cwt).map(resource => resource.uri)).to.deep.equal([
      'cwtools://knowledge/diagnostic-routing',
      'cwtools://skills/catalog',
      'cwtools://skills/stellaris-expression-patterns',
      'cwtools://skills/stellaris-inline-script-templating',
      'cwtools://skills/stellaris-interface-editing',
      'cwtools://skills/stellaris-model-asset-editing',
      'cwtools://skills/stellaris-parameter-patterns',
      'cwtools://skills/stellaris-particle-editing',
      'cwtools://skills/stellaris-shader',
    ]);
  });

  it('rejects cached resource reads when the project is unsupported', async () => {
    const host = createHost();
    host.projectSupported = false;
    host.projectKind = 'unsupported';
    const result = await readResource(host, 'cwtools://knowledge/game');
    expect(result.contents[0]?.text).to.include('project_not_supported');
  });

  it('reads skills catalog as JSON resource content', async () => {
    const result = await readResource(createHost(), 'cwtools://skills/catalog');
    expect(result.contents[0]?.mimeType).to.equal('application/json');
    expect(result.contents[0]?.text).to.include('"status": "ready"');
    expect(result.contents[0]?.text).to.include('"source": "built-in"');
  });

  it('loads a bundled skill on demand even when the workspace is unsupported', async () => {
    const host = createHost();
    host.workspaceRoot = '';
    host.projectSupported = false;
    host.projectKind = 'unsupported';
    const result = await readResource(host, 'cwtools://skills/stellaris-parameter-patterns');
    expect(result.contents[0]?.mimeType).to.equal('text/markdown');
    expect(result.contents[0]?.text).to.include('# Stellaris 参数化与传参模式技能');
  });

  it('lets a project skill override a bundled skill with the same name', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwtools-mcp-skills-'));
    const skillDir = path.join(root, '.agents', 'skills', 'stellaris-parameter-patterns');
    const skillFile = path.join(skillDir, 'SKILL.md');
    try {
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(skillFile, '---\nname: stellaris-parameter-patterns\ndescription: project override\n---\n\n# Override\n', 'utf8');
      const host = createHost();
      host.workspaceRoot = root;
      const catalog = await readResource(host, 'cwtools://skills/catalog');
      expect(catalog.contents[0]?.text).to.include('"description": "project override"');
      const skill = await readResource(host, 'cwtools://skills/stellaris-parameter-patterns');
      expect(skill.contents[0]?.text).to.include('# Override');
    } finally {
      fs.rmSync(skillFile, { force: true });
      for (const dir of [skillDir, path.dirname(skillDir), path.join(root, '.agents')]) {
        try { fs.rmdirSync(dir); } catch { /* parent removed first on some paths */ }
      }
      fs.rmdirSync(root);
    }
  });

  it('includes bundled skill scenario list in default instructions', () => {
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('cwtools://skills/catalog');
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('- cwtools://skills/stellaris-expression-patterns:');
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('- cwtools://skills/stellaris-inline-script-templating:');
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('- cwtools://skills/stellaris-interface-editing:');
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('- cwtools://skills/stellaris-parameter-patterns:');
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('- cwtools://skills/stellaris-model-asset-editing:');
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('- cwtools://skills/stellaris-shader:');
    expect(SKILL_RESOURCE_INSTRUCTIONS).to.include('- cwtools://skills/stellaris-particle-editing:');
  });

  it('includes project overrides and custom skills in workspace instructions', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwtools-mcp-instructions-'));
    const overrideDir = path.join(root, '.agents', 'skills', 'stellaris-parameter-patterns');
    const customDir = path.join(root, '.cwtools', 'skills', 'custom-mod-skill');
    const overrideFile = path.join(overrideDir, 'SKILL.md');
    const customFile = path.join(customDir, 'SKILL.md');
    try {
      fs.mkdirSync(overrideDir, { recursive: true });
      fs.mkdirSync(customDir, { recursive: true });
      fs.writeFileSync(
        overrideFile,
        '---\nname: stellaris-parameter-patterns\ndescription: >-\n  override\n  description\n---\n\n# Override\n',
        'utf8',
      );
      fs.writeFileSync(
        customFile,
        '---\nname: custom-mod-skill\ndescription: custom scenario guide\n---\n\n# Custom\n',
        'utf8',
      );
      const instructions = buildSkillResourceInstructions(root);
      expect(instructions).to.include('- cwtools://skills/stellaris-parameter-patterns: override description');
      expect(instructions).to.include('- cwtools://skills/custom-mod-skill: custom scenario guide');
      expect(instructions).to.include('- cwtools://skills/stellaris-expression-patterns:');
    } finally {
      fs.rmSync(overrideFile, { force: true });
      fs.rmSync(customFile, { force: true });
      for (const dir of [
        overrideDir,
        path.dirname(overrideDir),
        path.join(root, '.agents'),
        customDir,
        path.dirname(customDir),
        path.join(root, '.cwtools'),
      ]) {
        try { fs.rmdirSync(dir); } catch { /* parent removed first on some paths */ }
      }
      fs.rmdirSync(root);
    }
  });

  it('reads workflow hints as JSON resource content', async () => {
    const result = await readResource(createHost(), 'cwtools://knowledge/workflow-hints');
    expect(result.contents[0]?.mimeType).to.equal('application/json');
    expect(result.contents[0]?.text).to.include('diagnostic-fix');
  });

  it('reads the knowledge manifest only from the current .cwtools path', async () => {
    const host = createHost();
    const reads: string[] = [];
    host.filesystem.readTextFile = async filePath => {
      reads.push(filePath.replace(/\\/g, '/'));
      return { content: '', hasBom: false, exists: false };
    };

    await readResource(host, 'cwtools://project/knowledge-manifest');

    expect(reads).to.have.length(1);
    expect(reads[0]).to.match(/\.cwtools\/project\/knowledge\/manifest\.json$/);
  });
});

function createHost(): HostServices {
  return {
    workspaceRoot: process.cwd(),
    readonlyMode: true,
    writesEnabled: false,
    lsp: createUnavailableLspHost(),
    diagnostics: createUnavailableDiagnosticsHost(),
    filesystem: {
      async readTextFile() { return { content: '', hasBom: false, exists: false }; },
      async writeTextFile() { throw new Error('unexpected write'); },
      async list() { return []; },
      async glob() { return []; },
    },
    now: () => Date.now(),
    log: () => undefined,
  };
}
