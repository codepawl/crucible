import { readFileSync } from 'node:fs';

const guide = readFileSync(new URL('../skills/routing.md', import.meta.url), 'utf8');

export function routingMenu(available) {
  const options = new Map();
  let skill;
  for (const line of guide.split(/\r?\n/)) {
    if (line.startsWith('## ')) skill = line.slice(3);
    const match = line.match(/^- (\w+): (.+)$/);
    if (!match) continue;
    const [, name, reason] = match;
    if (name === 'none' || available.includes(name)) options.set(name, { skill, reason });
  }
  return options;
}

export async function chooseRoute(available, request, choose) {
  const options = routingMenu(available);
  const menu = [...options].map(([name, value]) => `${name}: ${value.reason}`).join('\n');
  const context = 'Route the request by its immediate goal. Choose none for other work.\n' + menu;
  const result = await choose(context, [...options.keys()], request);
  const option = options.get(result.answer);
  return { ...result, skill: option?.skill ?? null };
}
