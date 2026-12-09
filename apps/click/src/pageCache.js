import fs from 'node:fs/promises';

/**
 * Keeps each local page's index.html in memory and reloads it when the file
 * changes on disk (a new ZIP upload replaces the folder).
 */
export function createPageCache() {
  const map = new Map();

  /** @returns {Promise<string|null>} html, or null if the file is missing */
  async function get(filePath) {
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      map.delete(filePath);
      return null;
    }
    const hit = map.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.html;
    const html = await fs.readFile(filePath, 'utf8');
    map.set(filePath, { html, mtimeMs: stat.mtimeMs, size: stat.size });
    return html;
  }

  return { get, clear: () => map.clear() };
}
