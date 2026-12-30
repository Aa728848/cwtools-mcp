import { expect } from 'chai';
import {
  defaultSharedToolDispatcher,
  type HostServices,
  type LspHost,
} from 'cwtools-shared';

// A host that records the LSP command + args each tool dispatches, returning a
// ready-looking payload so the dispatcher treats it as a normal result.
function recordingHost(calls: Array<{ command: string; args: unknown[] }>): HostServices {
  const lsp: LspHost = {
    async executeCommand(command: string, args: unknown[] = []) {
      calls.push({ command, args });
      if (command === 'cwtools.ai.getValidationStatus') {
        return { ok: true, loading: { inProgress: false, phase: 'idle' } } as never;
      }
      return { ok: true, instances: [], totalCount: 0 } as never;
    },
    async request(method: string, params: unknown) {
      calls.push({ command: method, args: [params] });
      return [] as never;
    },
  };
  return {
    workspaceRoot: process.cwd(),
    readonlyMode: true,
    writesEnabled: false,
    lsp,
    diagnostics: { async getDiagnostics() { return { ok: true, status: 'fresh', diagnostics: [] }; } },
    filesystem: {
      async readTextFile() { return { content: '', hasBom: false, exists: false }; },
      async writeTextFile() { throw new Error('no'); },
      async list() { return []; },
      async glob() { return []; },
    },
    indexing: {
      async queryWorkspace() { return { status: 'ready', totalCount: 0, entries: [] }; },
      async queryLocalisation() { return { status: 'ready', totalCount: 0, entries: [] }; },
    },
    now: () => Date.now(),
    log: () => undefined,
  };
}

describe('deep semantic tools routing contract', () => {
  const cases: Array<[string, Record<string, unknown>, string, unknown[]]> = [
    ['query_game_definitions', { kind: 'type', typeName: 'country_event', filter: 'origin', limit: 5, vanilla: true }, 'cwtools.ai.queryTypes', ['country_event', 'origin', 5, true]],
    ['query_game_definitions', { kind: 'scripted_effect', filter: 'create_', limit: 10 }, 'cwtools.ai.queryScriptedEffects', ['create_', 10]],
    ['query_game_definitions', { kind: 'scripted_trigger', filter: 'has_' }, 'cwtools.ai.queryScriptedTriggers', ['has_', 50]],
    ['query_game_definitions', { kind: 'enum', enumName: 'anomaly_category' }, 'cwtools.ai.queryEnums', ['anomaly_category', 500]],
    ['query_game_definitions', { kind: 'static_modifier', filter: 'planet_' }, 'cwtools.ai.queryStaticModifiers', ['planet_', 300]],
    ['query_game_definitions', { kind: 'variable', filter: '@base' }, 'cwtools.ai.queryVariables', ['@base']],
    ['get_semantic_catalog', {}, 'cwtools.ai.getSemanticCatalog', []],
    ['get_semantic_catalog', { names: ['country_event'] }, 'cwtools.ai.getSemanticCatalog', [['country_event'], [], [], true]],
    ['parse_pdx_fragment', { code: 'every_owned_ship = { limit = { always = yes } }' }, 'cwtools.ai.parseFragment', ['every_owned_ship = { limit = { always = yes } }']],
  ];

  for (const [tool, args, command, expectedArgs] of cases) {
    it(`${tool} routes to ${command}`, async () => {
      const calls: Array<{ command: string; args: unknown[] }> = [];
      await defaultSharedToolDispatcher(recordingHost(calls), tool, args);
      const hit = calls.find(c => c.command === command);
      expect(hit, `expected a call to ${command}`).to.not.equal(undefined);
      expect(hit!.args).to.deep.equal(expectedArgs);
    });
  }

  it('rejects a typed definition query without typeName before calling LSP', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    const result = await defaultSharedToolDispatcher(recordingHost(calls), 'query_game_definitions', { kind: 'type' });
    expect(result.ok).to.equal(false);
    expect(result.error?.code).to.equal('invalid_arguments');
    expect(calls).to.have.length(0);
  });

  it('does not wrap a null semantic-catalog response as a successful result', async () => {
    const host = recordingHost([]);
    host.lsp.executeCommand = async () => null as never;
    const result = await defaultSharedToolDispatcher(host, 'get_semantic_catalog', {});
    expect(result.ok).to.equal(false);
    expect(result.status).to.equal('unavailable');
  });

  it('routes both asset candidate families through one query', async () => {
    for (const kind of ['sprite', 'sound'] as const) {
      const calls: Array<{ command: string; args: unknown[] }> = [];
      const result = await defaultSharedToolDispatcher(recordingHost(calls), 'find_asset_candidates', { kind, query: 'event' });
      expect(result.ok).to.equal(true, kind);
    }
    const calls: Array<{ command: string; args: unknown[] }> = [];
    const missing = await defaultSharedToolDispatcher(recordingHost(calls), 'find_asset_candidates', { query: 'event' });
    expect(missing.ok).to.equal(false);
    expect(missing.error?.code).to.equal('invalid_arguments');
    expect(calls).to.have.length(0);
  });

  it('go_to_definition routes both exact-name and position forms', async () => {
    const byName: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(byName), 'go_to_definition', { symbolName: 'sample.1' });
    expect(byName.find(call => call.command === 'cwtools.ai.queryDefinitionByName')?.args)
      .to.deep.equal(['sample.1']);

    const byPosition: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(byPosition), 'go_to_definition', {
      file: 'events/sample.txt', line: 4, column: 2,
    });
    const hit = byPosition.find(call => call.command === 'cwtools.ai.queryDefinition');
    expect(hit).to.not.equal(undefined);
    expect(String(hit!.args[0])).to.match(/^file:\/\/\//);
    expect(hit!.args.slice(1)).to.deep.equal([4, 2]);
  });

  it('go_to_definition rejects an invalid position before calling LSP', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    const result = await defaultSharedToolDispatcher(recordingHost(calls), 'go_to_definition', {
      file: 'events/sample.txt', line: -1, column: 0,
    });
    expect(result.ok).to.equal(false);
    expect(result.error?.code).to.equal('invalid_arguments');
    expect(calls).to.deep.equal([]);
  });

  it('find_references routes a position through the LSP reference provider', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'find_references', {
      file: 'events/sample.txt', line: 4, column: 2, limit: 25,
    });
    const hit = calls.find(call => call.command === 'textDocument/references');
    expect(hit).to.not.equal(undefined);
    const params = hit!.args[0] as { textDocument: { uri: unknown }; position: unknown };
    expect(String(params.textDocument.uri)).to.match(/^file:\/\/\//);
    expect(params.position).to.deep.equal({ line: 4, character: 2 });
  });

  it('explore_pdx_project routes bounded graph options to cwtools.ai.exploreProject', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'explore_pdx_project', {
      query: 'my_chain.10',
      file: 'events/my_chain.txt',
      typeName: 'event',
      exact: true,
      depth: 2,
      maxNodes: 24,
      maxEdges: 60,
      includeMetadata: false,
    });
    const hit = calls.find(c => c.command === 'cwtools.ai.exploreProject');
    expect(hit).to.not.equal(undefined);
    expect(String(hit!.args[1])).to.match(/^file:\/\/\//);
    expect(hit!.args.slice(0, 1)).to.deep.equal(['my_chain.10']);
    expect(hit!.args.slice(2)).to.deep.equal(['event', true, 2, 24, 60, false]);
  });

  it('query_shader_symbol routes a single record to cwtools.ai.shader.symbols', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'query_shader_symbol', {
      filter: 'pdx',
      kind: 'effect',
      limit: 50,
      cursor: 100,
    });
    const hit = calls.find(c => c.command === 'cwtools.ai.shader.symbols');
    expect(hit).to.not.equal(undefined);
    expect(hit!.args).to.deep.equal([{ filter: 'pdx', kind: 'effect', limit: 50, cursor: 100 }]);
  });

  it('query_shader_compile_unit routes a file URI record to cwtools.ai.shader.compileUnit', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'query_shader_compile_unit', { file: 'gfx/FX/test.shader' });
    const hit = calls.find(c => c.command === 'cwtools.ai.shader.compileUnit');
    expect(hit).to.not.equal(undefined);
    const record = hit!.args[0] as Record<string, unknown>;
    expect(String(record.uri)).to.match(/^file:\/\/\//);
    expect(String(record.uri)).to.include('gfx/FX/test.shader');
  });

  it('query_shader_platform_variants routes a file URI record to cwtools.ai.shader.variants', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'query_shader_platform_variants', { file: 'gfx/FX/test.shader' });
    const hit = calls.find(c => c.command === 'cwtools.ai.shader.variants');
    expect(hit).to.not.equal(undefined);
    expect(String((hit!.args[0] as Record<string, unknown>).uri)).to.include('gfx/FX/test.shader');
  });

  it('query_shader_callers routes effectName and limit to cwtools.ai.shader.callers', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'query_shader_callers', { effectName: 'my_effect', limit: 10 });
    const hit = calls.find(c => c.command === 'cwtools.ai.shader.callers');
    expect(hit).to.not.equal(undefined);
    expect(hit!.args).to.deep.equal([{ effectName: 'my_effect', limit: 10 }]);
  });

  it('explain_shader_reachability routes effectName or file forms to cwtools.ai.shader.reachability', async () => {
    const byName: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(byName), 'explain_shader_reachability', { effectName: 'my_effect' });
    expect(byName.find(c => c.command === 'cwtools.ai.shader.reachability')!.args).to.deep.equal([{ effectName: 'my_effect' }]);

    const byFile: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(byFile), 'explain_shader_reachability', { file: 'gfx/FX/test.shader', limit: 25 });
    const hit = byFile.find(c => c.command === 'cwtools.ai.shader.reachability');
    expect(hit).to.not.equal(undefined);
    const record = hit!.args[0] as Record<string, unknown>;
    expect(String(record.uri)).to.include('gfx/FX/test.shader');
    expect(record.limit).to.equal(25);
  });

  it('validate_shader routes a file URI record to cwtools.ai.shader.validate', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'validate_shader', { file: 'gfx/FX/test.fxh' });
    const hit = calls.find(c => c.command === 'cwtools.ai.shader.validate');
    expect(hit).to.not.equal(undefined);
    expect(String((hit!.args[0] as Record<string, unknown>).uri)).to.include('gfx/FX/test.fxh');
  });

  it('compare_shader_with_vanilla routes effectName or file forms to cwtools.ai.shader.compareVanilla', async () => {
    const byName: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(byName), 'compare_shader_with_vanilla', { effectName: 'my_effect' });
    expect(byName.find(c => c.command === 'cwtools.ai.shader.compareVanilla')!.args).to.deep.equal([{ effectName: 'my_effect' }]);

    const byFile: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(byFile), 'compare_shader_with_vanilla', { file: 'gfx/FX/test.shader' });
    const hit = byFile.find(c => c.command === 'cwtools.ai.shader.compareVanilla');
    expect(hit).to.not.equal(undefined);
    expect(String((hit!.args[0] as Record<string, unknown>).uri)).to.include('gfx/FX/test.shader');
  });

  it('routes inline instantiation as one bounded server-side query record', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'query_inline_instantiation', {
      file: 'events/caller.txt', line: 12, limit: 999,
    });
    const hit = calls.find(c => c.command === 'cwtools.ai.exploreInlineGraph');
    expect(hit?.args).to.deep.equal([{ file: 'events/caller.txt', line: 12, limit: 200 }]);
  });

  it('accepts definition-only PDX flow queries and preserves type plus bounds', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'analyze_pdx_flow', {
      definitionId: 'tech_kuat_core', entityType: 'technology', limit: 9999,
    });
    const hit = calls.find(c => c.command === 'cwtools.ai.analyzePdxFlow');
    expect(hit?.args).to.deep.equal([{ definitionId: 'tech_kuat_core', entityType: 'technology', limit: 500 }]);
  });

  it('routes localisation audit mode to the authoritative read-only LSP validator', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    await defaultSharedToolDispatcher(recordingHost(calls), 'query_localisation_index', {
      key: 'KUAT_MISSING', prefix: true, contains: false, caseSensitive: true, auditMode: true, limit: 999,
    });
    const hit = calls.find(c => c.command === 'cwtools.ai.queryLocalisationAudit');
    expect(hit?.args).to.deep.equal([{
      key: 'KUAT_MISSING', prefix: true, contains: false, caseSensitive: true, limit: 500,
    }]);
  });

  it('rejects empty inline and PDX flow queries without calling LSP', async () => {
    const calls: Array<{ command: string; args: unknown[] }> = [];
    const host = recordingHost(calls);
    const inline = await defaultSharedToolDispatcher(host, 'query_inline_instantiation', {});
    const flow = await defaultSharedToolDispatcher(host, 'analyze_pdx_flow', {});
    expect((inline as any).ok).to.equal(false);
    expect((flow as any).ok).to.equal(false);
    expect(calls.some(call => call.command === 'cwtools.ai.exploreInlineGraph' || call.command === 'cwtools.ai.analyzePdxFlow')).to.equal(false);
  });
});
