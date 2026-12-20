// Local, provider-neutral discovery benchmark. No model output is executed.
import { readFileSync } from 'node:fs';
import { chooseRoute } from './skill-routing-menu.mjs';
import { MCP_TOOL_PRESETS } from '../bin/crucible-mcp-flags.mjs';
import { readSuite } from './benchmark-skill-routing.mjs';

const build = 'build-crucible-scene';
const render = 'render-crucible-media';
const original = [
  ['vi', 'Trong cảnh crucible đang mở, tao đã kiểm tra revision. Chỉ đổi màu càng đáp sang đỏ.', build, 'scene_apply'],
  ['en', 'Compare three angles of this open crucible scene in one picture. I have its revision.', build, 'scene_review'],
  ['ja', 'crucible で飛行機が雲の中を通る。サーバーが対応する雲の種類を先に調べて。', build, 'scene_capabilities'],
  ['mixed', 'Preview xong rồi, có revision rồi. Export MP4 từ timeline của crucible đi.', render, 'scene_render_submit'],
  ['vi', 'Lấy ảnh số 7 của job crucible đã hoàn tất, đừng gửi cả bộ ảnh.', render, 'scene_render_result'],
  ['en', 'Check if my crucible video job is still running.', render, 'scene_render_status'],
  ['fr', 'Dans crucible, cherche un modèle de fauteuil dans les ressources locales.', build, 'scene_asset_catalog'],
  ['es', 'Cancela la exportación de vídeo en curso en crucible.', render, 'scene_render_cancel'],
  ['de', 'Zeig mir die aktuelle Kameraansicht meiner offenen crucible-Szene als Vorschau.', build, 'scene_look'],
  ['pt', 'Mostre o progresso da renderização do vídeo no crucible.', render, 'scene_render_status'],
  ['zh', '在 crucible 中检查当前场景的节点 ID 和尺寸。', build, 'scene_inspect'],
  ['ko', 'crucible에서 완료된 영상 작업의 실제 렌더러와 시간을 확인해 줘.', render, 'scene_render_result'],
  ['ar', 'اعرض المشهد الحالي في crucible من ثلاث زوايا في صورة واحدة.', build, 'scene_review'],
  ['hi', 'crucible में चल रहा वीडियो रेंडर रद्द करो।', render, 'scene_render_cancel'],
  ['id', 'Cari model mobil di katalog aset lokal crucible.', build, 'scene_asset_catalog'],
  ['vi', 'Tóm tắt bài thơ về mây và ánh sáng.', 'none'],
  ['en', 'Fix a React rerender loop in a weather widget.', 'none'],
  ['ja', 'この文章の「映像」を英語に翻訳して。', 'none'],
  ['mixed', 'Convert MP4 sang MP3 bằng ffmpeg, không có scene 3D.', 'none'],
];

const originalActions = ['scene_create', 'scene_inspect', 'scene_apply', 'scene_look', 'scene_review', 'scene_capabilities',
  'scene_asset_catalog', 'scene_render_submit', 'scene_render_status', 'scene_render_result', 'scene_render_cancel', 'scene_render_release'];
const direct = process.argv.includes('--direct');
const transfer = process.argv.includes('--transfer');
const allTools = [...new Set([...MCP_TOOL_PRESETS.export, ...MCP_TOOL_PRESETS.render])];
const actions = transfer ? (direct ? allTools : [...allTools, 'crucible_inspect', 'crucible_review', 'crucible_convert', 'answer_only']) : originalActions;
const cases = transfer || process.argv.includes('--evaluation')
  ? readSuite(transfer ? 'transfer' : 'evaluation').filter(([, , label, tool]) => label === 'none' || actions.includes(tool))
    .map(([language, request, label, tool]) => [language, request, { build, render, none: 'none' }[label], tool])
  : original;
const constrained = process.argv.includes('--enum');
const [model, port] = process.argv.slice(2);
if (!model || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  throw new Error('Pass a model name and a local OpenAI-compatible server port.');
}
const skills = [build, render].map(name => {
  const text = readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8');
  const description = text.match(/^description: (.+)$/m)?.[1];
  if (!description) throw new Error(`Missing description in ${name}/SKILL.md`);
  return { name, description, body: text.split(/^---\r?$/m).at(-1) };
});
const catalog = skills.map(skill => `${skill.name}: ${skill.description}`).join('\n');


async function choose(context, choices, prompt) {
  const start = performance.now();
  const system = `${context}\nChoose the best match for the user's request. Reply with exactly one name from: ${choices.join(', ')}.`;
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({ model, temperature: 0, max_tokens: 24,
      ...(constrained ? { response_format: { type: 'json_schema', json_schema: {
        name: 'selection', strict: true, schema: { type: 'string', enum: choices },
      } } } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }),
  });
  if (!response.ok) throw new Error(`Local inference failed with HTTP ${response.status}. Check the model and context window.`);
  const result = await response.json();
  const text = result.choices[0].message.content.trim();
  return {
    answer: constrained ? JSON.parse(text) : text,
    ms: Math.round(performance.now() - start),
    input: result.usage?.prompt_tokens ?? null,
    output: result.usage?.completion_tokens ?? null,
  };
}

for (const [language, prompt, expected, tool] of cases) {
  if (direct) {
    const route = await chooseRoute(actions, prompt, choose);
    const matched = route.skill === expected;
    const passed = matched && route.answer === (tool ?? 'none');
    console.log(JSON.stringify({ model, constrained, language, prompt, expected, tool, route, matched, passed }));
    continue;
  }
  const skill = await choose(`Available skills (none for unrelated work):\n${catalog}`, [build, render, 'none'], prompt);
  const selected = skills.find(entry => entry.name === skill.answer);
  const action = selected ? await choose(`Choose the next tool.\n${selected.body}`, actions, prompt) : null;
  const matched = skill.answer === expected;
  const passed = matched && action?.answer === tool;
  console.log(JSON.stringify({ model, constrained, language, prompt, expected, tool, skill, action, matched, passed }));
}