import { expect } from 'chai';
import * as fs from 'fs';
import * as path from 'path';
import {
  createUnavailableDiagnosticsHost,
  createUnavailableLspHost,
  documentSymbolsWithHost,
  workspaceSymbolsWithHost,
  type HostServices,
} from 'cwtools-shared';

describe('phase 1.5 symbol contracts', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');

  it('infers document symbols without reading through VS Code', async () => {
    const workspaceRoot = fs.mkdtempSync(path.join(repoRoot, '.tmp-mcp-symbols-'));
    try {
      const filePath = path.join(workspaceRoot, 'events', 'test.txt');
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, [
        'namespace = test',
        'country_event = {',
        '  id = test.1',
        '  is_triggered_only = yes',
        '}',
        '',
      ].join('\n'), 'utf8');

      const result = await documentSymbolsWithHost(createFsHost(workspaceRoot), { file: 'events/test.txt' });

      expect(result.ok).to.equal(true);
      expect(result.source).to.equal('cwtools-node-symbols');
      expect(result.data!.symbols.map(symbol => symbol.name)).to.include('test.1');
    } finally {
      fs.rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('falls back to the workspace index for workspace symbol search', async () => {
    const host = createFsHost(repoRoot);
    host.indexing = {
      async queryWorkspace() {
        return {
          status: 'ready',
          totalCount: 1,
          entries: [{
            name: 'test_symbol',
            kind: 'event',
            file: 'events/test.txt',
            line: 2,
            source: 'script',
            origin: 'workspace',
          }],
        };
      },
      async queryLocalisation() {
        return { status: 'ready', totalCount: 0, entries: [] };
      },
    };

    const result = await workspaceSymbolsWithHost(host, { query: 'test_symbol' });

    expect(result.ok).to.equal(true);
    expect(result.source).to.equal('cwtools-index');
    expect(result.data!.symbols[0]!.name).to.equal('test_symbol');
  });

  it('does not promote a partial workspace index fallback to ready', async () => {
    const host = createFsHost(repoRoot);
    host.indexing = {
      async queryWorkspace() {
        return { status: 'partial', totalCount: 0, entries: [], _hint: 'file limit reached' };
      },
      async queryLocalisation() {
        return { status: 'ready', totalCount: 0, entries: [] };
      },
    };

    const result = await workspaceSymbolsWithHost(host, { query: 'possibly_missing' });

    expect(result.status).to.equal('partial');
  });



});

function createFsHost(workspaceRoot: string): HostServices {
  return {
    workspaceRoot,
    readonlyMode: true,
    writesEnabled: false,
    lsp: createUnavailableLspHost(),
    diagnostics: createUnavailableDiagnosticsHost(),
    filesystem: {
      async readTextFile(filePath) {
        if (!fs.existsSync(filePath)) return { content: '', hasBom: false, exists: false };
        const content = fs.readFileSync(filePath, 'utf8');
        return { content, hasBom: content.charCodeAt(0) === 0xfeff, exists: true };
      },
      async writeTextFile() { throw new Error('unexpected write'); },
      async list() { return []; },
      async glob() { return []; },
    },
    now: () => Date.now(),
    log: () => undefined,
  };
}
