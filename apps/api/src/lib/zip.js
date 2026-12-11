// ZIP upload for local offers (release plan v0.1).
//
// - Max 50 MB upload (enforced by multer); max 200 MB unpacked, 5,000 files.
// - Any entry with ".." or an absolute path is rejected (zip-slip protection).
// - .php files are rejected; symlinks are rejected.
// - macOS "__MACOSX/" and ".DS_Store" junk is skipped.
// - If the ZIP has a single top folder (e.g. dist/), its contents are moved up.
// - index.html must exist at the top, or the upload fails with a clear message.
// - On success the new folder atomically replaces the old one.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

export const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
export const MAX_ENTRIES = 5000;

export class ZipError extends Error {}

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

function isJunk(name) {
  return name.startsWith('__MACOSX/') || path.posix.basename(name) === '.DS_Store';
}

/** Returns a reason string if the entry name is unsafe, else null. */
export function unsafeReason(name) {
  if (name.includes('\\')) return 'unsafe path (backslash)';
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'unsafe path (absolute)';
  const parts = name.split('/');
  if (parts.includes('..')) return 'unsafe path ("..")';
  if (/\.(php\d?|phtml|phar)$/i.test(name)) return '.php files are not allowed';
  return null;
}

/** Strips a single shared top folder ("dist/") from all file names. */
export function commonTopFolder(names) {
  if (!names.length) return '';
  const firsts = new Set(names.map((n) => (n.includes('/') ? n.split('/')[0] : null)));
  if (firsts.size !== 1 || firsts.has(null)) return '';
  return `${[...firsts][0]}/`;
}

/** Warns about root-absolute asset paths, which the <base> tag cannot fix. */
export function absolutePathWarnings(html) {
  const found = new Set();
  const re = /\b(?:src|href)\s*=\s*["'](\/(?!\/)[^"']*)["']/gi;
  let m;
  while ((m = re.exec(html)) && found.size < 5) found.add(m[1]);
  if (!found.size) return [];
  return [
    `index.html uses absolute paths (${[...found].join(', ')}). They will not load from the page folder — build with Vite "base: './'".`,
  ];
}

async function readEntries(zipPath) {
  let zipfile;
  try {
    zipfile = await yauzl.openPromise(zipPath, { strictFileNames: false, autoClose: false });
  } catch (err) {
    throw new ZipError(`Not a valid ZIP file (${err.message})`);
  }
  const entries = [];
  try {
    for await (const entry of zipfile.eachEntry()) entries.push(entry);
  } catch (err) {
    zipfile.close();
    // yauzl refuses ".." and absolute names itself.
    if (/relative path|absolute path|invalid characters/i.test(err.message)) {
      throw new ZipError(`Unsafe path in ZIP: ${err.message}`);
    }
    throw new ZipError(`Could not read ZIP (${err.message})`);
  }
  return { zipfile, entries };
}

/**
 * Extracts `zipPath` into `<pagesDir>/offer-<offerId>/`, replacing any old
 * version atomically.
 * @returns {Promise<{folder:string, files:number, warnings:string[]}>}
 */
export function extractOfferZip(zipPath, pagesDir, offerId) {
  return extractZip(zipPath, pagesDir, `offer-${offerId}`);
}

/** Same for a landing: `<pagesDir>/landing-<id>/`. */
export function extractLandingZip(zipPath, pagesDir, landingId) {
  return extractZip(zipPath, pagesDir, `landing-${landingId}`);
}

async function extractZip(zipPath, pagesDir, folder) {
  const { zipfile, entries } = await readEntries(zipPath);
  try {
    if (entries.length > MAX_ENTRIES) throw new ZipError(`ZIP has more than ${MAX_ENTRIES} files`);

    const files = [];
    let total = 0;
    for (const entry of entries) {
      const name = entry.fileName;
      const reason = unsafeReason(name);
      if (reason) throw new ZipError(`Rejected "${name}": ${reason}`);
      if (isJunk(name) || name.endsWith('/')) continue;
      const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
      if ((mode & S_IFMT) === S_IFLNK) throw new ZipError(`Rejected "${name}": symbolic links are not allowed`);
      if (entry.isEncrypted()) throw new ZipError(`Rejected "${name}": encrypted files are not supported`);
      total += entry.uncompressedSize;
      if (total > MAX_UNPACKED_BYTES) throw new ZipError('ZIP unpacks to more than 200 MB');
      files.push(entry);
    }

    const prefix = commonTopFolder(files.map((e) => e.fileName));
    const rel = (e) => e.fileName.slice(prefix.length);
    const indexEntry = files.find((e) => rel(e) === 'index.html');
    if (!indexEntry) {
      throw new ZipError('index.html not found at the top of the ZIP (or inside its single top folder)');
    }

    await fs.mkdir(pagesDir, { recursive: true });
    const finalDir = path.join(pagesDir, folder);
    const tmpDir = path.join(pagesDir, `.tmp-${folder}-${crypto.randomUUID()}`);
    await fs.mkdir(tmpDir);

    try {
      for (const entry of files) {
        const target = path.join(tmpDir, rel(entry));
        // Second guard: the resolved path must stay inside tmpDir.
        if (!target.startsWith(tmpDir + path.sep)) throw new ZipError(`Rejected "${entry.fileName}": unsafe path`);
        await fs.mkdir(path.dirname(target), { recursive: true });
        const stream = await zipfile.openReadStreamPromise(entry);
        await pipeline(stream, createWriteStream(target, { flags: 'wx' }));
      }

      const html = await fs.readFile(path.join(tmpDir, 'index.html'), 'utf8');
      const warnings = absolutePathWarnings(html);

      // Atomic swap: move the old folder aside, rename the new one in, delete the old.
      const oldDir = path.join(pagesDir, `.old-${folder}-${crypto.randomUUID()}`);
      let hadOld = false;
      try {
        await fs.rename(finalDir, oldDir);
        hadOld = true;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      await fs.rename(tmpDir, finalDir);
      if (hadOld) await fs.rm(oldDir, { recursive: true, force: true });

      return { folder, files: files.length, warnings };
    } catch (err) {
      await fs.rm(tmpDir, { recursive: true, force: true });
      if (err.code === 'EEXIST') throw new ZipError('ZIP contains the same file twice');
      throw err;
    }
  } finally {
    zipfile.close();
  }
}

export async function removeOfferFolder(pagesDir, offerId) {
  await fs.rm(path.join(pagesDir, `offer-${offerId}`), { recursive: true, force: true });
}

export async function removeLandingFolder(pagesDir, landingId) {
  await fs.rm(path.join(pagesDir, `landing-${landingId}`), { recursive: true, force: true });
}
