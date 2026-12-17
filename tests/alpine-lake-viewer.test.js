import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const generator = fileURLToPath(new URL('../scripts/alpine-lake/render.mjs', import.meta.url));

test('invalid rock maps leave the previous offline viewer in place', (context) => {
  const cwd = mkdtempSync(join(tmpdir(), 'alpine-viewer-'));
  context.after(() => rmSync(cwd, { recursive: true, force: true }));
  const directory = join(cwd, 'artifacts', 'alpine-lake');
  mkdirSync(directory, { recursive: true });
  const viewer = join(directory, 'rock-8k.html');
  writeFileSync(viewer, 'previous viewer');
  const diffuse = join(directory, 'rock_face_03_diff_8k.jpg');
  const normal = join(directory, 'rock_face_03_nor_gl_8k.jpg');
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 32, 0, 32, 0, 3]);
  writeFileSync(diffuse, header);
  const wrongWidth = Buffer.from(header);
  wrongWidth.writeUInt16BE(2048, 9);
  for (const [bytes, reason] of [[wrongWidth, /8192 by 8192/], [Buffer.alloc(0), /valid 8K JPEG/]]) {
    writeFileSync(normal, bytes);
    const result = spawnSync(process.execPath, [generator, '--rock-8k'], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.match(result.stderr, /rock_face_03_nor_gl_8k/);
    assert.equal(readFileSync(viewer, 'utf8'), 'previous viewer');
  }
});
