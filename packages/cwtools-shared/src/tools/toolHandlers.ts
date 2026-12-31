import type { HostServices } from '../host/hostServices';
import { throwIfAborted } from '../host/lsp';
import {
  explainScopeWithHost,
  queryCwtSchemaWithHost,
  queryRulesWithHost,
  searchRuleCapabilitiesWithHost,
} from '../knowledge/rules';
import { queryProjectProfileWithHost } from '../project/profile';
import { initializeProjectWithHost } from '../project/init';
import { queryProjectKnowledgeWithHost } from '../project/knowledge';
import { extractArchetypeWithHost, instantiateArchetypeWithHost } from './archetypeTools';
import { findAssetCandidatesWithHost, findScopeBridgeWithHost, getIgnoredDiagnosticsWithHost, queryInterfaceKnowledgeWithHost, verifyPdxIdentifierWithHost } from './domainTools';
import { writeLocalisationWithHost } from '../safety/localisation';
import { getPdxBlockWithHost } from './pdxBlock';
import { toFileUri } from './pdxWrites';
import { guiDraftWithHost } from './guiDraft';
import { shipDesignDraftWithHost, staticGalaxyDraftWithHost } from './shipGalaxyDraft';
import { executeTargetingWeightQuery } from './targetingWeights';
import { queryParticleAssetText } from '../editors/particleQuery';
import { queryAnimationBinary, queryMeshBinary, queryModelAssetText } from '../editors/modelQuery';
import { indexResultState, toolUnavailable, type SharedToolResult } from './schema';
import {
  documentSymbolsWithHost,
  queryDefinitionByNameWithHost,
  queryDefinitionWithHost,
  queryReferencesWithHost,
  workspaceSymbolsWithHost,
} from './symbols';

/** Per-call context threaded from the transport (cancellation, and future knobs). */
export interface SharedToolContext {
  signal?: AbortSignal;
}

export type SharedToolDispatcher = (
  host: HostServices,
  name: string,
  args: Record<string, unknown>,
  context?: SharedToolContext,
) => Promise<SharedToolResult>;

function invalidArguments(message: string): SharedToolResult {
  return {
    ok: false,
    status: 'error',
    source: 'cwtools-shared',
    error: { code: 'invalid_arguments', message },
  };
}

function errorMessageOf(record: Record<string, unknown>): string {
  const error = record.error;
  if (typeof error === 'string' && error.trim()) return error;
  const nested = asRecord(error);
  if (typeof nested.message === 'string' && nested.message.trim()) return nested.message;
  if (typeof record.message === 'string' && record.message.trim()) return record.message;
  return 'CWTools LSP command reported a failure.';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function ideResult(source: string, data: unknown): SharedToolResult {
  const record = asRecord(data);
  if (record.success === false || record.ok === false) {
    return {
      ok: false,
      status: 'error',
      source,
      data,
      error: { code: 'ide_operation_failed', message: errorMessageOf(record) },
    };
  }
  return { ok: true, status: 'ready', source, data };
}

async function executeLspTool(
  host: HostServices,
  command: string,
  args: unknown[],
  unavailableNextStep: string,
  signal?: AbortSignal,
): Promise<SharedToolResult> {
  // Cancellation must not be laundered into `unavailable`: the caller asked to
  // stop, so the abort error propagates untouched.
  throwIfAborted(signal);
  const result = await host.lsp.executeCommand(command, args, signal ? { signal } : undefined);
  const record = asRecord(result);
  const errorRecord = asRecord(record.error);
  const unavailable = result === null || result === undefined || record.status === 'unavailable' || errorRecord.code === 'lsp_unavailable';
  // A command that answered `ok: false` (unknown symbol, unsupported argument) is a
  // failure, not an empty success: wrapping it in `ok: true` made callers report
  // "found nothing" for "could not look".
  const failed = !unavailable && record.ok === false;
  return {
    ok: !unavailable && !failed,
    status: unavailable ? 'unavailable' : failed ? 'error' : 'ready',
    source: 'cwtools-lsp',
    data: result,
    error: unavailable
      ? {
          code: String(errorRecord.code ?? 'lsp_unavailable'),
          message: String(errorRecord.message ?? 'LSP command is unavailable.'),
        }
      : failed
        ? {
            code: String(errorRecord.code ?? 'lsp_command_failed'),
            message: errorMessageOf(record),
          }
        : undefined,
    nextSteps: unavailable ? [unavailableNextStep] : undefined,
  };
}

export const defaultSharedToolDispatcher: SharedToolDispatcher = async (host, name, rawArgs, context) => {
  const args = asRecord(rawArgs);
  const signal = context?.signal;
  const lspTool = (command: string, args: unknown[], unavailableNextStep: string) =>
    executeLspTool(host, command, args, unavailableNextStep, signal);
  throwIfAborted(signal);
  switch (name) {
    case 'initialize_project':
      return initializeProjectWithHost(host, args, context);

    case 'query_project_profile':
      return queryProjectProfileWithHost(host, args);

    case 'query_project_knowledge':
      return queryProjectKnowledgeWithHost(host, args);

    case 'query_interface_knowledge':
      return queryInterfaceKnowledgeWithHost(host, args);

    case 'query_workspace_index': {
      if (!host.indexing) {
        return toolUnavailable(name, 'Workspace index is not available in this host.', [
          'Wire an LSP index command or a thin Node index before using this tool for semantic evidence.',
        ]);
      }
      const data = await host.indexing.queryWorkspace(args);
      return {
        ...indexResultState(data),
        source: 'cwtools-index',
        data,
      };
    }

    case 'explore_pdx_project': {
      if (args.exact !== undefined && typeof args.exact !== 'boolean') {
        return invalidArguments('exact must be a boolean; pass the identifier in query.');
      }
      if (args.exact === true && (typeof args.query !== 'string' || args.query.trim() === '')) {
        return invalidArguments('exact requires a non-empty query; omit exact to browse by typeName or file.');
      }
      return lspTool(
        'cwtools.ai.exploreProject',
        [
          typeof args.query === 'string' ? args.query : '',
          typeof args.file === 'string' && args.file ? toFileUri(args.file, host.workspaceRoot) : '',
          typeof args.typeName === 'string' ? args.typeName : '',
          args.exact === true,
          args.depth ?? 1,
          args.maxNodes ?? 30,
          args.maxEdges ?? 80,
          args.includeMetadata !== false,
        ],
        'Start the CWTools LSP process and wait for the game model to load before exploring the semantic graph.',
      );
    }

    case 'analyze_pdx_flow': {
      const file = typeof args.file === 'string' ? args.file.trim() : '';
      const definitionId = typeof args.definitionId === 'string' ? args.definitionId.trim() : '';
      if (!file && !definitionId) {
        return {
          ok: false,
          status: 'error',
          source: 'cwtools-shared',
          error: {
            code: 'invalid_arguments',
            message: 'analyze_pdx_flow requires a file or a definitionId.',
          },
        };
      }
      return lspTool(
        'cwtools.ai.analyzePdxFlow',
        [{
          ...(file ? { file } : {}),
          ...(definitionId ? { definitionId } : {}),
          ...(typeof args.entityType === 'string' && args.entityType.trim() ? { entityType: args.entityType.trim() } : {}),
          limit: Math.max(1, Math.min(Number(args.limit ?? 100) || 100, 500)),
        }],
        'Start the CWTools LSP process and wait for the game model to load before analyzing flow cost and gameplay relations.',
      );
    }

    case 'compare_definition_with_vanilla': {
      if (typeof args.entityType !== 'string' || typeof args.symbolId !== 'string' || !args.entityType.trim() || !args.symbolId.trim()) {
        return {
          ok: false,
          status: 'error',
          source: 'cwtools-shared',
          error: {
            code: 'invalid_arguments',
            message: 'compare_definition_with_vanilla requires entityType and symbolId.',
          },
        };
      }
      return lspTool(
        'cwtools.ai.compareDefinitionWithVanilla',
        [args.entityType.trim(), args.symbolId.trim()],
        'Start the CWTools LSP process and wait for the game model to load before comparing the definition with vanilla.',
      );
    }

    case 'query_inline_instantiation': {
      const template = typeof args.template === 'string' ? args.template.trim() : '';
      const file = typeof args.file === 'string' ? args.file.trim() : '';
      if (!template && !file) {
        return {
          ok: false,
          status: 'error',
          source: 'cwtools-shared',
          error: {
            code: 'invalid_arguments',
            message: 'query_inline_instantiation requires a template path or a caller file (optionally with line).',
          },
        };
      }
      return lspTool(
        'cwtools.ai.exploreInlineGraph',
        [{
          ...(template ? { template } : {}),
          ...(file ? { file } : {}),
          ...(Number.isInteger(args.line) ? { line: Number(args.line) } : {}),
          limit: Math.max(1, Math.min(Number(args.limit ?? 50) || 50, 200)),
        }],
        'Start the CWTools LSP process and wait for the game model to load before resolving the inline template instantiation.',
      );
    }

    case 'query_targeting_weight': {
      // Pure computation: no host, no I/O, and no backend to wait for. The shared
      // implementation is the single source of truth for the formula, so the MCP
      // surface, the in-extension agent and the panel produce identical numbers
      // for the same inputs.
      const data = executeTargetingWeightQuery(args);
      const failure = typeof data.error === 'string' ? data.error : undefined;
      return {
        ok: failure === undefined,
        status: failure === undefined ? 'ready' : 'error',
        source: 'cwtools-shared',
        data,
        error: failure === undefined ? undefined : { code: 'invalid_arguments', message: failure },
      };
    }

    case 'query_localisation_index': {
      if (!host.indexing) {
        return toolUnavailable(name, 'Localisation index is not available in this host.', [
          'Wire an LSP index command or a thin Node index before using this tool for localisation evidence.',
        ]);
      }
      const data = await host.indexing.queryLocalisation(args);
      const semanticAudit = args.auditMode === true
        ? await lspTool(
            'cwtools.ai.queryLocalisationAudit',
            [{
              ...(typeof args.key === 'string' ? { key: args.key } : {}),
              prefix: args.prefix === true,
              contains: args.contains === true,
              caseSensitive: args.caseSensitive === true,
              limit: Math.max(1, Math.min(Number(args.limit ?? 100) || 100, 500)),
            }],
            'Start the CWTools LSP process and wait for localisation validation before requesting auditMode.',
          )
        : undefined;
      return {
        ...indexResultState(data),
        source: 'cwtools-index',
        data: semanticAudit ? { ...data, semanticAudit } : data,
        ...(semanticAudit && !semanticAudit.ok ? {
          ok: false,
          status: semanticAudit.status,
          error: semanticAudit.error ?? { code: 'localisation_audit_failed', message: 'The localisation audit query failed.' },
        } : {}),
      };
    }


    case 'get_ignored_diagnostics':
      return getIgnoredDiagnosticsWithHost(host);

    case 'get_diagnostics':
      {
        const diagnostics = await host.diagnostics.getDiagnostics(args, signal ? { signal } : undefined);
        const suppressed = diagnostics.suppressedCount ?? 0;
        return {
          ok: diagnostics.ok,
          status: diagnostics.status === 'unavailable' ? 'unavailable' : diagnostics.status === 'stale' ? 'stale' : diagnostics.status === 'pending' ? 'loading' : 'ready',
          source: 'cwtools-diagnostics',
          data: diagnostics,
          error: diagnostics.error,
          // An empty page is not an empty project: say so when the workspace ignore
          // list removed entries, and point at the missing backend when it answered
          // "unavailable" instead of leaving a bare error behind.
          warnings: suppressed > 0
            ? [`${suppressed} diagnostic(s) on this page were hidden by the workspace ignore list (stellarisLanguageServices.ai.ignoredDiagnostics); they still count in totalCount.`]
            : undefined,
          nextSteps: diagnostics.ok
            ? undefined
            : ['Check that the CWTools backend is running (extension active, or a standalone server), then retry get_diagnostics.'],
        };
      }


    case 'write_localisation':
      return writeLocalisationWithHost(host, {
        filePath: String(args.filePath ?? args.file ?? ''),
        language: typeof args.language === 'string' ? args.language : undefined,
        entries: Array.isArray(args.entries) ? args.entries as never : [],
      });


    case 'document_symbols':
      return documentSymbolsWithHost(host, {
        file: String(args.file ?? ''),
      });

    case 'workspace_symbols':
      return workspaceSymbolsWithHost(host, {
        query: String(args.query ?? ''),
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      });

    case 'go_to_definition':
      return typeof args.symbolName === 'string' && args.symbolName.trim()
        ? queryDefinitionByNameWithHost(host, { symbolName: args.symbolName })
        : queryDefinitionWithHost(host, {
            file: String(args.file ?? ''),
            line: Number(args.line ?? 0),
            column: Number(args.column ?? 0),
          });

    case 'find_references':
      return queryReferencesWithHost(host, {
        identifier: typeof args.identifier === 'string' ? args.identifier : undefined,
        file: typeof args.file === 'string' ? args.file : undefined,
        line: typeof args.line === 'number' ? args.line : undefined,
        column: typeof args.column === 'number' ? args.column : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      });

    case 'query_scope':
      return lspTool(
        'cwtools.ai.getScopeAtPosition',
        [toFileUri(String(args.file ?? ''), host.workspaceRoot), args.line, args.column],
        'Start the CWTools LSP process or connect this host to an existing language server.',
      );

    case 'query_game_definitions': {
      const kind = typeof args.kind === 'string' ? args.kind : '';
      const filter = typeof args.filter === 'string' ? args.filter : '';
      const unavailable = 'Start the CWTools LSP process or connect this host to an existing language server.';
      switch (kind) {
        case 'type': {
          const typeName = typeof args.typeName === 'string' ? args.typeName.trim() : '';
          if (!typeName) return invalidArguments('query_game_definitions requires typeName when kind is type.');
          return lspTool('cwtools.ai.queryTypes', [typeName, filter, args.limit ?? 30, args.vanilla === true], unavailable);
        }
        case 'scripted_effect':
          return lspTool('cwtools.ai.queryScriptedEffects', [filter, args.limit ?? 50], unavailable);
        case 'scripted_trigger':
          return lspTool('cwtools.ai.queryScriptedTriggers', [filter, args.limit ?? 50], unavailable);
        case 'enum':
          return lspTool('cwtools.ai.queryEnums', [typeof args.enumName === 'string' ? args.enumName : '', args.limit ?? 500], unavailable);
        case 'static_modifier':
          return lspTool('cwtools.ai.queryStaticModifiers', [filter, args.limit ?? 300], unavailable);
        case 'variable':
          return lspTool('cwtools.ai.queryVariables', [filter], unavailable);
        default:
          return invalidArguments('query_game_definitions requires kind: type, scripted_effect, scripted_trigger, enum, static_modifier, or variable.');
      }
    }

    case 'query_rules':
      return queryRulesWithHost(host, {
        category: String(args.category ?? 'trigger') as never,
        name: typeof args.name === 'string' ? args.name : undefined,
        scope: typeof args.scope === 'string' ? args.scope : undefined,
      });

    case 'query_override_modes':
      return lspTool(
        'cwtools.ai.queryOverrideModes',
        [typeof args.path === 'string' ? args.path : '', args.limit ?? 250],
        'Start the CWTools LSP process before querying path override modes.',
      );

    case 'query_cwt_schema':
      return queryCwtSchemaWithHost(host, {
        target: typeof args.target === 'string' ? args.target : undefined,
        file: typeof args.file === 'string' ? args.file : undefined,
        directory: typeof args.directory === 'string' ? args.directory : undefined,
        name: typeof args.name === 'string' ? args.name : undefined,
        includeContent: args.includeContent === true,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      });

    case 'search_rule_capabilities':
      return searchRuleCapabilitiesWithHost(host, {
        intent: typeof args.intent === 'string' ? args.intent : undefined,
        category: typeof args.category === 'string' ? args.category as never : undefined,
        currentScope: typeof args.currentScope === 'string' ? args.currentScope : undefined,
        desiredPushScope: typeof args.desiredPushScope === 'string' ? args.desiredPushScope : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      });

    case 'find_scope_bridge':
      return findScopeBridgeWithHost(host, args);

    case 'verify_pdx_identifier':
      return verifyPdxIdentifierWithHost(host, args);

    case 'explain_scope':
      return explainScopeWithHost(host, {
        scope: String(args.scope ?? ''),
      });

    case 'extract_archetype_slots':
      return extractArchetypeWithHost(host, args);

    case 'instantiate_archetype':
      return instantiateArchetypeWithHost(host, args);

    case 'parse_pdx_fragment':
      return lspTool(
        'cwtools.ai.parseFragment',
        [String(args.code ?? '')],
        'Start the CWTools LSP process or connect this host to an existing language server.',
      );









    case 'find_asset_candidates': {
      if (args.kind !== 'sprite' && args.kind !== 'sound') {
        return invalidArguments('find_asset_candidates requires kind: sprite or sound.');
      }
      return findAssetCandidatesWithHost(host, args, args.kind);
    }

    // Also used by the standalone workbench to build its event graph. It remains
    // a public read tool because that host has no separate LSP façade.
    case 'get_semantic_catalog': {
      const names = Array.isArray(args.names) ? args.names.filter((name): name is string => typeof name === 'string').slice(0, 4000) : [];
      const definitionNames = Array.isArray(args.definitionNames) ? args.definitionNames.filter((name): name is string => typeof name === 'string').slice(0, 4000) : [];
      const includeDirectoryPaths = typeof args.includeDirectoryPaths === 'boolean' ? args.includeDirectoryPaths : true;
      const commandArgs = names.length === 0 && definitionNames.length === 0 && includeDirectoryPaths ? [] : [names, [], definitionNames, includeDirectoryPaths];
      return lspTool(
        'cwtools.ai.getSemanticCatalog',
        commandArgs,
        'Start the CWTools LSP process or connect this host to an existing language server.',
      );
    }

    case 'get_pdx_block':
      return getPdxBlockWithHost(host, {
        file: String(args.file ?? ''),
        symbol: String(args.symbol ?? ''),
      });

    case 'query_particle_asset': {
      throwIfAborted(context?.signal);
      const file = typeof args.file === 'string' ? args.file.trim() : '';
      if (!file) return invalidArguments('file is required.');
      if (args.name !== undefined && typeof args.name !== 'string') return invalidArguments('name must be a string when provided.');
      if (args.limit !== undefined && (typeof args.limit !== 'number' || !Number.isFinite(args.limit) || args.limit < 1)) {
        return invalidArguments('limit must be a finite number >= 1.');
      }
      try {
        const source = await host.filesystem.readTextFile(file);
        if (!source.exists) {
          return {
            ok: false,
            status: 'error',
            source: 'cwtools-shared',
            error: { code: 'file_not_found', message: `Particle file does not exist or is outside the workspace: ${file}` },
          };
        }
        if (source.content.length > 4 * 1024 * 1024) {
          return {
            ok: false,
            status: 'error',
            source: 'cwtools-shared',
            error: { code: 'file_too_large', message: `Particle file exceeds the 4 MiB parser bound: ${file}` },
          };
        }
        const data = queryParticleAssetText(source.content, file, {
          name: typeof args.name === 'string' ? args.name : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        });
        return { ok: true, status: 'ready', source: 'cwtools-shared', data };
      } catch (error) {
        return {
          ok: false,
          status: 'error',
          source: 'cwtools-shared',
          error: { code: 'file_unreadable', message: `Could not read Particle file ${file}: ${error instanceof Error ? error.message : String(error)}` },
        };
      }
    }

    case 'query_model_asset': {
      throwIfAborted(context?.signal);
      const file = typeof args.file === 'string' ? args.file.trim() : '';
      if (!file) return invalidArguments('file is required.');
      if (args.name !== undefined && typeof args.name !== 'string') return invalidArguments('name must be a string when provided.');
      if (args.limit !== undefined && (typeof args.limit !== 'number' || !Number.isFinite(args.limit) || args.limit < 1)) {
        return invalidArguments('limit must be a finite number >= 1.');
      }
      const options = {
        name: typeof args.name === 'string' ? args.name : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      };
      const lower = file.toLowerCase();
      try {
        if (lower.endsWith('.mesh') || lower.endsWith('.anim')) {
          if (!host.filesystem.readBinaryFile) {
            return toolUnavailable(name, 'This host does not expose readBinaryFile.', [
              'Use the Standalone Node MCP host to inspect binary .mesh/.anim assets; textual model queries still work through readTextFile.',
            ]);
          }
          const buffer = await host.filesystem.readBinaryFile(file);
          if (buffer.byteLength > 128 * 1024 * 1024) {
            return {
              ok: false, status: 'error', source: 'cwtools-shared',
              error: { code: 'file_too_large', message: `Binary model asset exceeds the 128 MiB parser bound: ${file}` },
            };
          }
          const copy = new Uint8Array(buffer.byteLength);
          copy.set(buffer);
          const data = lower.endsWith('.mesh')
            ? queryMeshBinary(copy.buffer, file, options)
            : queryAnimationBinary(copy.buffer, file, options);
          return { ok: true, status: 'ready', source: 'cwtools-shared', data };
        }
        if (!lower.endsWith('.asset') && !lower.endsWith('.gfx') && !lower.endsWith('.animsm')) {
          return invalidArguments('file must end with .asset, .gfx, .animsm, .mesh or .anim.');
        }
        const source = await host.filesystem.readTextFile(file);
        if (!source.exists) {
          return { ok: false, status: 'error', source: 'cwtools-shared', error: { code: 'file_not_found', message: `Model asset does not exist or is outside the workspace: ${file}` } };
        }
        if (source.content.length > 4 * 1024 * 1024) {
          return { ok: false, status: 'error', source: 'cwtools-shared', error: { code: 'file_too_large', message: `Model text exceeds the 4 MiB parser bound: ${file}` } };
        }
        const data = queryModelAssetText(source.content, file, options);
        return { ok: true, status: 'ready', source: 'cwtools-shared', data };
      } catch (error) {
        return {
          ok: false, status: 'error', source: 'cwtools-shared',
          error: { code: 'file_unreadable', message: `Could not read model asset ${file}: ${error instanceof Error ? error.message : String(error)}` },
        };
      }
    }

    // Shader knowledge tools: each LSP command takes a single JSON record
    // argument and returns { ok, ... } / { ok: false, status: 'error', ... }.
    case 'query_shader_symbol':
      return lspTool(
        'cwtools.ai.shader.symbols',
        [shaderRecord({
          filter: typeof args.filter === 'string' ? args.filter : undefined,
          kind: typeof args.kind === 'string' ? args.kind : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
          cursor: typeof args.cursor === 'number' ? args.cursor : undefined,
        })],
        'Start the CWTools LSP process and wait for the shader model to load before querying shader symbols.',
      );

    case 'query_shader_compile_unit':
      return lspTool(
        'cwtools.ai.shader.compileUnit',
        [{ uri: toFileUri(String(args.file ?? ''), host.workspaceRoot) }],
        'Start the CWTools LSP process and wait for the shader model to load before resolving compile units.',
      );

    case 'query_shader_platform_variants':
      return lspTool(
        'cwtools.ai.shader.variants',
        [{ uri: toFileUri(String(args.file ?? ''), host.workspaceRoot) }],
        'Start the CWTools LSP process and wait for the shader model to load before comparing shader platform variants.',
      );

    case 'query_shader_callers':
      return lspTool(
        'cwtools.ai.shader.callers',
        [shaderRecord({
          effectName: String(args.effectName ?? ''),
          limit: typeof args.limit === 'number' ? args.limit : undefined,
        })],
        'Start the CWTools LSP process and wait for the shader model to load before querying Effect callers.',
      );

    case 'explain_shader_reachability':
      return lspTool(
        'cwtools.ai.shader.reachability',
        [typeof args.effectName === 'string' && args.effectName
          ? { effectName: args.effectName }
          : shaderRecord({
              uri: toFileUri(String(args.file ?? ''), host.workspaceRoot),
              limit: typeof args.limit === 'number' ? args.limit : undefined,
              cursor: typeof args.cursor === 'number' ? args.cursor : undefined,
            })],
        'Start the CWTools LSP process and wait for the shader model to load before explaining Effect reachability.',
      );

    case 'validate_shader':
      return lspTool(
        'cwtools.ai.shader.validate',
        [{ uri: toFileUri(String(args.file ?? ''), host.workspaceRoot) }],
        'Start the CWTools LSP process and wait for the shader model to load before validating shader files.',
      );

    case 'compare_shader_with_vanilla':
      return lspTool(
        'cwtools.ai.shader.compareVanilla',
        [typeof args.effectName === 'string' && args.effectName
          ? { effectName: args.effectName }
          : { uri: toFileUri(String(args.file ?? ''), host.workspaceRoot) }],
        'Start the CWTools LSP process and wait for the shader model to load before comparing with vanilla.',
      );

    case 'get_ide_context': {
      if (!host.ide) return toolUnavailable(name, 'IDE context requires an active editor host.');
      return ideResult('cwtools-ide-host', await host.ide.getContext(args, context));
    }

    case 'open_in_visual_editor': {
      if (!host.ide) return toolUnavailable(name, 'Visual editors require an active editor host.');
      return ideResult('cwtools-ide-host', await host.ide.openVisualEditor(args, context));
    }

    case 'capture_gui_preview': {
      if (!host.ide?.captureGuiPreview) return toolUnavailable(name, 'GUI capture requires an active editor host with a GUI preview.');
      return ideResult('cwtools-ide-host', await host.ide.captureGuiPreview(args, context));
    }

    case 'gui_draft':
      return await guiDraftWithHost(host, args, { signal: context?.signal });
    case 'ship_design_draft':
      return await shipDesignDraftWithHost(host, args, { signal: context?.signal });
    case 'static_galaxy_draft':
      return await staticGalaxyDraftWithHost(host, args, { signal: context?.signal });

    default:
      return {
        ok: false,
        status: 'error',
        source: 'cwtools-shared',
        error: {
          code: 'unknown_tool',
          message: `Unknown MCP tool: ${name}`,
        },
      };
  }
};

/** Drop undefined fields so the LSP command record only carries provided args. */
function shaderRecord(fields: Record<string, unknown>): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) record[key] = value;
  }
  return record;
}
