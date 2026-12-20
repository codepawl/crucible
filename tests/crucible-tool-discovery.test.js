import assert from 'node:assert/strict';
import test from 'node:test';
import { createToolDiscovery } from '../bin/crucible-tool-discovery.mjs';

test('deferred tools stay inside the server list and load together in both provider formats', () => {
  const starters = ['scene_capabilities', 'scene_look', 'scene_review', 'scene_render_status', 'scene_render_result'];
  const tools = [...starters, 'scene_apply', 'mesh_edit'].map(name => ({
    name, description: name, inputSchema: { type: 'object', properties: { revision: { type: 'integer' } } },
  }));
  const discovery = createToolDiscovery(tools);
  const names = () => discovery.definitions().rawTools.map(tool => tool.name);
  assert.deepEqual(names(), [...starters, 'load_tools']);
  for (const bad of [null, {}, { names: 'scene_apply' }, { names: [] }, { names: ['scene_apply', 'scene_render_submit'] },
    { names: Array(9).fill('scene_apply') }, { names: ['scene_apply'], extra: 1 }]) {
    assert.ok(discovery.load(bad).isError);
    assert.equal(discovery.isVisible('scene_apply'), false);
  }
  discovery.load({ names: ['mesh_edit', 'scene_apply', 'scene_apply'] });
  const { rawTools, anthropicTools } = discovery.definitions();
  assert.deepEqual(rawTools.slice(0, -1), tools);
  assert.deepEqual(anthropicTools.map(tool => tool.name), names());
  assert.deepEqual(anthropicTools[2].input_schema, tools[2].inputSchema);
  const resumed = createToolDiscovery(tools, [{ role: 'assistant', content: [
    { type: 'tool_use', name: 'scene_apply' }, { type: 'tool_use', name: 'scene_render_submit' },
  ] }]);
  assert.equal(resumed.isVisible('scene_apply'), true);
  assert.equal(resumed.isVisible('scene_render_submit'), false);
});

test('the loader lists only deferred names and uses short titles without changing tool definitions', () => {
  const tool = { name: 'mesh_edit', title: 'Edit mesh', description: 'Full operation details', inputSchema: { type: 'object' } };
  const host = createToolDiscovery([{ ...tool, name: 'scene_look' }, tool]);
  const loader = host.definitions().rawTools.at(-1);
  assert.deepEqual(loader.inputSchema.properties.names.items.enum, ['mesh_edit']);
  assert.match(loader.description, /mesh_edit: Edit mesh/);
  assert.doesNotMatch(loader.description, /Full operation details/);
  host.load({ names: ['mesh_edit'] });
  assert.deepEqual(host.definitions().rawTools[1], tool);
});
