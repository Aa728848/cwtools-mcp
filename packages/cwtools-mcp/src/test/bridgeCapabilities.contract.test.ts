import { expect } from 'chai';
import type { WorkspaceProjectDetection, WorkspaceProjectKind } from 'cwtools-shared';
import { fallbackBridgeResources, fallbackBridgeTools, localBridgeToolDenied, mergeSkillCatalogResources } from '../mcp/bridgeProxy';

function project(kind: WorkspaceProjectKind): WorkspaceProjectDetection {
  return { kind, strength: kind === 'unsupported' || kind === 'ambiguous' ? 'none' : 'strong', evidence: [], reason: kind };
}

describe('MCP bridge capability fallback contract', () => {
  it('does not expose the static toolset for unsupported or ambiguous workspaces', () => {
    expect(fallbackBridgeTools(project('unsupported'), false)).to.deep.equal([]);
    expect(fallbackBridgeTools(project('ambiguous'), false)).to.deep.equal([]);
    expect(fallbackBridgeResources(project('unsupported')).map(resource => resource.uri)).to.deep.equal([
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

  it('uses the generated CWT capability metadata when an older bridge has no project field', () => {
    expect(fallbackBridgeTools(project('cwt-only'), false).map(tool => tool.name)).to.deep.equal([
      'get_diagnostics',
      'document_symbols',
      'workspace_symbols',
      'go_to_definition',
      'find_references',
    ]);
    expect(localBridgeToolDenied(project('cwt-only'), 'query_game_definitions')?.error?.code)
      .to.equal('tool_not_available_in_cwt_only');
    expect(localBridgeToolDenied(project('cwt-only'), 'get_diagnostics')).to.equal(undefined);
    expect(fallbackBridgeResources(project('cwt-only')).map(resource => resource.uri)).to.deep.equal([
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

  it('merges bridge-provided skills with bundled skills without duplicates', () => {
    const catalog = (skills: Array<{ name: string; description: string; source: string; uri: string }>) => ({
      contents: [{ uri: 'cwtools://skills/catalog', mimeType: 'application/json', text: JSON.stringify({ status: 'ready', count: skills.length, skills }) }],
    });
    const local = catalog([
      { name: 'stellaris-parameter-patterns', description: 'bundled', source: 'built-in', uri: 'cwtools://skills/stellaris-parameter-patterns' },
    ]);
    const remote = catalog([
      { name: 'stellaris-parameter-patterns', description: 'workspace', source: 'project', uri: 'cwtools://skills/stellaris-parameter-patterns' },
      { name: 'extension-only', description: 'extension', source: 'built-in', uri: 'cwtools://skills/extension-only' },
    ]);
    const merged = mergeSkillCatalogResources(local, remote);
    const parsed = JSON.parse(merged.contents[0]?.text ?? '{}') as { count: number; skills: Array<{ name: string; description: string }> };
    expect(parsed.count).to.equal(2);
    expect(parsed.skills.map(skill => skill.name)).to.deep.equal(['extension-only', 'stellaris-parameter-patterns']);
    expect(parsed.skills.find(skill => skill.name === 'stellaris-parameter-patterns')?.description).to.equal('workspace');
  });

  it('includes whitelisted domain writes by default for a supported mod', () => {
    expect(fallbackBridgeTools(project('mod'), true).length).to.be.greaterThan(7);
    expect(fallbackBridgeTools(project('mod'), true).some(tool => tool.name === 'write_localisation')).to.equal(true);
  });
});
