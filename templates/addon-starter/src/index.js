import { normalizeUserPasses } from '@codepawlhq/crucible/addons/user-pass';

const DEFAULT_STRENGTH = 0.25;

// Builds a normalized warm tint post pass for Crucible's user-pass pipeline.
export function createTintPass(strength = DEFAULT_STRENGTH) {
  return normalizeUserPasses([{
    name: 'starter-tint',
    fragment: 'vec4 userPass(vec2 uv) { vec4 c = texture(sceneColor, uv); return vec4(mix(c.rgb, vec3(1.0, 0.9, 0.75), strength), c.a); }',
    uniforms: { strength: { type: 'float', value: strength } },
  }]);
}

// The hook an MCP server calls once after it loads this package (docs/addons.md).
export function registerAddon() {
  return createTintPass();
}
