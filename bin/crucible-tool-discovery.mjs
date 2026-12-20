import { toAnthropicToolDefinitions } from './crucible-mcp-client.mjs';

const STARTER_TOOLS = new Set([
  'scene_capabilities', 'scene_inspect', 'scene_look', 'scene_review', 'scene_asset_catalog',
  'scene_render_status', 'scene_render_result',
]);
const LOAD_LIMIT = 8;

// Keep the native schemas for validation and provider conversion. A request only changes
// the next model turn, never the server allowlist or the scene.
export function createToolDiscovery(rawTools, messages = []) {
  const names = rawTools.map(tool => tool.name);
  const available = new Set(names);
  const visible = new Set(names.filter(name => STARTER_TOOLS.has(name)));
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type === 'tool_use' && available.has(block.name)) visible.add(block.name);
    }
  }

  const deferred = rawTools.filter(tool => !STARTER_TOOLS.has(tool.name));
  // The enum already supplies every name. Use short titles where the server provides them.
  const catalog = deferred.map(tool => `${tool.name}: ${tool.title || tool.annotations?.title || tool.description || tool.name}`).join('\n');
  const loader = {
    name: 'load_tools',
    description: `Call this first for tasks in this list. Request up to ${LOAD_LIMIT} names together, then call the tools on the next turn.\n${catalog}`,
    inputSchema: {
      type: 'object',
      properties: { names: { type: 'array', minItems: 1, maxItems: LOAD_LIMIT, items: { type: 'string', enum: deferred.map(tool => tool.name) } } },
      required: ['names'],
      additionalProperties: false,
    },
  };

  function definitions() {
    const tools = rawTools.filter(tool => visible.has(tool.name));
    if (deferred.length) tools.push(loader);
    return { rawTools: tools, anthropicTools: toAnthropicToolDefinitions(tools, null) };
  }

  function load(input) {
    const requested = input?.names;
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > LOAD_LIMIT ||
        Object.keys(input).length !== 1 || requested.some(name => !available.has(name))) {
      return { isError: true, content: [{ type: 'text', text: `Pass names with 1 to ${LOAD_LIMIT} enabled tools from: ${names.join(', ')}.` }] };
    }
    for (const name of requested) visible.add(name);
    return { content: [{ type: 'text', text: `Ready to call: ${[...new Set(requested)].join(', ')}.` }] };
  }

  return { definitions, load, isVisible: name => visible.has(name) };
}
