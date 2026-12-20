import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { MCP_TOOL_PRESETS, MCP_TOOL_PRESET_NAMES, mcpHelpText } from '../bin/crucible-mcp-flags.mjs';
import { CORE_TOOL_NAMES } from '../bin/crucible-mcp-client.mjs';
import { createAgentMcpServer, parseToolSelection, SELECTABLE_TOOL_NAMES } from '../scripts/mcp-server.mjs';

async function listToolsForSelection(tools) {
  const server = createAgentMcpServer({ async close() {} }, { tools });
  const client = new Client({ name: 'crucible-preset-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    return await client.listTools();
  } finally {
    await client.close();
    await server.close();
  }
}

test('MCP_TOOL_PRESETS expand cleanly to valid selectable tools and keep core in sync with crucible agent', () => {
  assert.deepEqual(MCP_TOOL_PRESET_NAMES, ['core', 'modeling', 'export', 'render', 'full']);
  assert.deepEqual(MCP_TOOL_PRESETS.core, CORE_TOOL_NAMES);

  for (const [presetName, toolNames] of Object.entries(MCP_TOOL_PRESETS)) {
    assert.ok(toolNames.includes('scene_capabilities'), `${presetName} must include scene_capabilities`);
    for (const toolName of toolNames) {
      assert.ok(SELECTABLE_TOOL_NAMES.includes(toolName), `${presetName} references unknown tool ${toolName}`);
    }
  }

  assert.equal(parseToolSelection('full'), undefined);
  assert.equal(parseToolSelection('core, full'), undefined);
  assert.deepEqual(parseToolSelection('core'), [...MCP_TOOL_PRESETS.core]);
  assert.deepEqual(parseToolSelection('modeling'), [...MCP_TOOL_PRESETS.modeling]);
  assert.deepEqual(parseToolSelection('export'), [...MCP_TOOL_PRESETS.export]);
  assert.deepEqual(parseToolSelection('render'), [...MCP_TOOL_PRESETS.render]);

  const mixed = parseToolSelection('core,scene_export_glb,scene_create');
  assert.equal(mixed.length, MCP_TOOL_PRESETS.core.length + 1);
  assert.equal(mixed.includes('scene_export_glb'), true);

  assert.throws(() => parseToolSelection('core,unknown_preset'), /presets \(core, modeling, export, render, full\)/);
  assert.throws(() => parseToolSelection('full,bogus_tool'), /unknown tools: bogus_tool/);
});

test('help counts match every advertised preset', async () => {
  const help = mcpHelpText('test');
  for (const preset of MCP_TOOL_PRESET_NAMES) {
    const { tools } = await listToolsForSelection(parseToolSelection(preset));
    assert.ok(help.includes(`${preset} (${tools.length})`), preset);
  }
});

test('createAgentMcpServer with core preset serves fewer tools and smaller tools/list JSON payload than full', async () => {
  const fullListing = await listToolsForSelection(parseToolSelection('full'));
  const coreListing = await listToolsForSelection(parseToolSelection('core'));

  const fullBytes = Buffer.byteLength(JSON.stringify(fullListing), 'utf8');
  const coreBytes = Buffer.byteLength(JSON.stringify(coreListing), 'utf8');

  assert.equal(fullListing.tools.length, SELECTABLE_TOOL_NAMES.length);
  assert.equal(coreListing.tools.length, MCP_TOOL_PRESETS.core.length);
  assert.ok(coreBytes < fullBytes, `Expected core tools/list (${coreBytes} B) to be smaller than full (${fullBytes} B)`);
});
