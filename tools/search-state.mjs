import {mkdir, readFile, writeFile, rename, readdir, unlink, stat} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';

// The native bridge supplies an application-owned cache directory. Separate
// adapter processes retain the provider's backoff and a one-minute query cache.
export async function stackExchangeRequest(url, request) {
  const directory = process.env.COSMOCODE_SEARCH_CACHE;
  if (!directory) return request(); // standalone test/library callers
  await mkdir(directory, {recursive: true});
  const key = createHash('sha256').update(String(url)).digest('hex');
  const file = path.join(directory, 'stack-query-' + key + '.json');
  try {
    if ((await stat(file)).size <= 2 * 1024 * 1024) {
      const cached = JSON.parse(await readFile(file, 'utf8'));
      if (Date.now() - cached.at >= 0 && Date.now() - cached.at < 60000) return cached.data;
    }
  } catch (error) { if (!['ENOENT', 'SyntaxError'].includes(error.code || error.name)) throw error; }
  for (const name of await readdir(directory)) {
    const match = name.match(/^stack-backoff-(\d+)\.until$/);
    if (!match) continue;
    if (Number(match[1]) > Date.now()) throw Error('Stack Exchange: действует пауза, запрошенная API.');
    await unlink(path.join(directory, name)).catch(() => {});
  }
  const data = await request();
  if (Number.isFinite(data.backoff) && data.backoff > 0) {
    // Independent markers avoid overwriting a longer backoff from another chat.
    const deadline = Date.now() + Math.ceil(data.backoff) * 1000;
    await writeFile(path.join(directory, `stack-backoff-${deadline}.until`), '', {flag: 'wx'}).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify({at: Date.now(), data}), {flag: 'wx'});
    await rename(temporary, file);
  } finally { await unlink(temporary).catch(() => {}); }
  return data;
}
