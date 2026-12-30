import { expect } from 'chai';
import { defaultSharedToolDispatcher } from '../tools/toolHandlers';
import { verifyPdxIdentifierWithHost } from '../tools/domainTools';
import type { HostServices } from '../host/hostServices';

function baseHost(overrides: Partial<HostServices> = {}): HostServices {
  return {
    workspaceRoot: process.cwd(),
    readonlyMode: true,
    writesEnabled: false,
    lsp: {
      executeCommand: async () => null,
    } as HostServices['lsp'],
    diagnostics: { getDiagnostics: async () => ({ ok: true, status: 'fresh', diagnostics: [] }) },
    filesystem: {
      readTextFile: async () => ({ content: '', hasBom: false, exists: false }),
      writeTextFile: async () => { throw new Error('readOnly'); },
      list: async () => [],
      glob: async () => [],
    },
    now: () => 0,
    log: () => undefined,
    ...overrides,
  };
}

describe('shared tool result semantics', () => {
  it('propagates workspace index unavailable and error states', async () => {
    const unavailable = await defaultSharedToolDispatcher(baseHost({
      indexing: {
        queryWorkspace: async () => ({ status: 'unavailable', totalCount: 0, entries: [], error: 'index warming' }),
        queryLocalisation: async () => ({ status: 'ready', totalCount: 0, entries: [] }),
      },
    }) as HostServices, 'query_workspace_index', {});
    expect(unavailable.ok).eq(false);
    expect(unavailable.status).eq('unavailable');
    expect(unavailable.error?.message).eq('index warming');

    const failed = await defaultSharedToolDispatcher(baseHost({
      indexing: {
        queryWorkspace: async () => ({ status: 'error', totalCount: 0, entries: [], error: 'scan failed' }),
        queryLocalisation: async () => ({ status: 'ready', totalCount: 0, entries: [] }),
      },
    }) as HostServices, 'query_workspace_index', {});
    expect(failed.ok).eq(false);
    expect(failed.status).eq('error');
    expect(failed.error?.message).eq('scan failed');
  });

  it('does not hide a failed localisation audit behind a successful index result', async () => {
    const result = await defaultSharedToolDispatcher(baseHost({
      indexing: {
        queryWorkspace: async () => ({ status: 'ready', totalCount: 0, entries: [] }),
        queryLocalisation: async () => ({ status: 'ready', totalCount: 1, entries: [{ key: 'K', value: 'v', file: 'localisation/english/l_english.yml', line: 2, language: 'l_english' }] }),
      },
      lsp: {
        executeCommand: async () => ({ ok: false, status: 'error', error: { code: 'audit_failed', message: 'audit unavailable' } }),
      } as unknown as HostServices['lsp'],
    }) as HostServices, 'query_localisation_index', { key: 'K', auditMode: true });
    expect(result.ok).eq(false);
    expect(result.status).eq('error');
    expect(result.error?.message).eq('audit unavailable');
    expect((result.data as { entries: unknown[] }).entries).to.have.length(1);
  });

  it('does not mark a workspace symbol fallback as ready when the index unavailable', async () => {
    const result = await defaultSharedToolDispatcher(baseHost({
      indexing: {
        queryWorkspace: async () => ({ status: 'unavailable', totalCount: 0, entries: [], error: 'index unavailable' }),
        queryLocalisation: async () => ({ status: 'ready', totalCount: 0, entries: [] }),
      },
    }) as HostServices, 'workspace_symbols', { query: 'foo' });
    expect(result.ok).eq(false);
    expect(result.status).eq('unavailable');
  });

  it('never reports an identifier as missing when lookup services did not complete', async () => {
    const result = await verifyPdxIdentifierWithHost(baseHost({
      indexing: {
        queryWorkspace: async () => ({ status: 'unavailable', totalCount: 0, entries: [], error: 'index unavailable' }),
        queryLocalisation: async () => ({ status: 'ready', totalCount: 0, entries: [] }),
      },
    }), { identifier: 'event_test', typeName: 'event' });
    const data = result.data as Record<string, unknown>;
    expect(result.ok).eq(false);
    expect(data.canTreatAsMissing).eq(false);
    expect(data.status).eq('inconclusive');
    expect((result.error as Record<string, unknown>).code).eq('verification_incomplete');
  });

  it('reports a missing file instead of claiming an empty document symbol result', async () => {
    const result = await defaultSharedToolDispatcher(baseHost(), 'document_symbols', { file: 'missing.txt' });
    expect(result.ok).eq(false);
    expect(result.status).eq('error');
    expect(result.error?.code).eq('file_not_found');
  });

  it('propagates explicit IDE operation failures', async () => {
    const result = await defaultSharedToolDispatcher(baseHost({
      ide: {
        getContext: async () => ({ success: true }),
        openVisualEditor: async () => ({ success: false, error: 'GUI Preview requires a .gui file.' }),
      },
    }), 'open_in_visual_editor', { file: 'events/a.txt', editor: 'gui' });
    expect(result.ok).eq(false);
    expect(result.status).eq('error');
    expect(result.error?.message).include('GUI Preview requires');
  });

  it('does not claim ignored diagnostic keys are unmatched when diagnostics are not fresh', async () => {
    const result = await defaultSharedToolDispatcher(baseHost({
      diagnostics: { getDiagnostics: async () => ({ ok: true, status: 'stale', diagnostics: [] }) },
      diagnosticSettings: { getIgnoredKeys: async () => ['CW101'], removeIgnoredKey: async () => undefined },
    }), 'get_ignored_diagnostics', {});
    const data = result.data as { auditAvailable: boolean; audit: Array<Record<string, unknown>> };
    expect(data.auditAvailable).eq(false);
    expect(data.audit[0]?.category).eq('audit_unavailable');
    expect(data.audit[0]?.stillHits).eq(null);
  });
});
