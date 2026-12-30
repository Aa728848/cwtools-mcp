import { expect } from 'chai';
import { getGeneratedMcpTools, listMcpToolSchemas } from '../tools/mcpSchema';
import { MCP_ALL_TOOL_NAMES, MCP_TOOL_NAMES } from '../tools/names';

// The shared catalog is authoritative; these tests check schema and host capability consistency.
describe('MCP schema contract', () => {
  it('generates the MCP tool schemas for every whitelisted tool name', () => {
    const generated = getGeneratedMcpTools();
    expect(generated.map(entry => entry.tool.name)).to.deep.equal([...MCP_ALL_TOOL_NAMES]);
    expect(listMcpToolSchemas().map(tool => tool.name)).to.deep.equal([...MCP_ALL_TOOL_NAMES]);
    expect(listMcpToolSchemas({ includeWrites: true }).map(tool => tool.name)).to.deep.equal([...MCP_ALL_TOOL_NAMES]);
    expect(listMcpToolSchemas({ includeWrites: false }).map(tool => tool.name)).to.deep.equal([...MCP_TOOL_NAMES]);
    expect(generated.map(entry => entry.tool.name)).to.include.members([
      'query_game_definitions',
      'find_asset_candidates',
      'document_symbols',
      'workspace_symbols',
      'go_to_definition',
      'find_references',
      'get_ide_context',
      'open_in_visual_editor',
    ]);

    for (const toolName of MCP_ALL_TOOL_NAMES) {
      const entry = generated.find(item => item.tool.name === toolName);
      expect(entry, `missing generated definition for ${toolName}`).to.not.equal(undefined);
      expect(entry!.tool.description, `empty description for ${toolName}`).to.be.a('string').and.not.equal('');
      expect(entry!.tool.inputSchema, `missing input schema for ${toolName}`).to.not.equal(undefined);
      expect(entry!.registry.name, `registry mismatch for ${toolName}`).to.equal(toolName);
    }
  });

  it('filters host-only tools from both listing and availability without a capability', () => {
    const tools = listMcpToolSchemas({ capabilities: new Set() }).map(tool => tool.name);
    expect(tools).to.include('query_game_definitions');
    for (const name of ['get_ide_context', 'open_in_visual_editor', 'capture_gui_preview', 'initialize_project']) {
      expect(tools).to.not.include(name);
    }
  });

  it('keeps one entry point for merged identifier families and retires the old names', () => {
    const names = getGeneratedMcpTools().map(entry => entry.tool.name);
    for (const retired of [
      'query_types', 'query_scripted_effects', 'query_scripted_triggers',
      'query_enums', 'query_static_modifiers', 'query_variables',
      'find_sprite_candidates', 'find_sound_candidates',
      'convert_image_to_dds', 'convert_audio', 'deploy_mod_asset', 'remove_ignored_diagnostic',
      'typed_pdx_write', 'candidate_transaction',
    ]) {
      expect(names, retired).to.not.include(retired);
    }
    const definitions = getGeneratedMcpTools().find(entry => entry.tool.name === 'query_game_definitions')!;
    expect((definitions.tool.inputSchema.properties as Record<string, { enum?: string[] }>).kind.enum).to.deep.equal([
      'type', 'scripted_effect', 'scripted_trigger', 'enum', 'static_modifier', 'variable',
    ]);
    const assets = getGeneratedMcpTools().find(entry => entry.tool.name === 'find_asset_candidates')!;
    expect((assets.tool.inputSchema.properties as Record<string, { enum?: string[] }>).kind.enum).to.deep.equal(['sprite', 'sound']);
  });
});
