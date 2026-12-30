import { expect } from 'chai';
import { MCP_ALL_TOOL_NAMES } from 'cwtools-shared';
import { listRegisteredTools } from '../mcp/toolRegistrar';

describe('MCP tools/list contract', () => {
  it('returns the generated MCP tool schemas', () => {
    const tools = listRegisteredTools();
    expect(tools.map(tool => tool.name)).to.deep.equal([...MCP_ALL_TOOL_NAMES]);
    expect(tools.map(tool => tool.name)).to.include.members([
      'query_game_definitions',
      'find_asset_candidates',
      'document_symbols',
      'workspace_symbols',
      'go_to_definition',
      'find_references',
    ]);
    for (const tool of tools) {
      expect(tool.description).to.be.a('string').and.not.equal('');
      expect(tool.inputSchema).to.be.an('object');
    }
  });

  it('exposes only CWT-capable tools in CWT-only mode', () => {
    expect(listRegisteredTools({ cwtOnly: true }).map(tool => tool.name)).to.deep.equal([
      'get_diagnostics',
      'document_symbols',
      'workspace_symbols',
      'go_to_definition',
      'find_references',
    ]);
  });
});
