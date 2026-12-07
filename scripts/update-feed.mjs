#!/usr/bin/env node
/**
 * A company's own update feed for its desktop packages: see "Desktop updates" in docs/enterprise.md.
 *
 *   node scripts/update-feed.mjs keygen <private-key.pem>
 *     Writes a new Ed25519 private key (readable only by you) and prints the public key to build with.
 *
 *   node scripts/update-feed.mjs sign --key <private-key.pem> --version <x.y.z> --out <dir>
 *       [--name <title>] [--notes <notes.md>] [--page <https url>] <target>=<installer> ...
 *     Writes <dir>/latest.json and its signature, latest.json.sig. A target is the installation an
 *     installer is for, for example electron/linux/deb/x64. Upload both files and the installers to
 *     one folder on the update server.
 */
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import semver from 'semver';

/** The installations a company feed can update: the Electron packages. */
export const FEED_TARGETS = ['electron/linux/deb/x64', 'electron/linux/deb/arm64', 'electron/macos/dmg/arm64'];
/** What the app accepts as an installer's file name; see FILE_NAME in electron/updateFeed.ts. */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

/**
 * The feed a build is compiled with, from ROBOBOY_UPDATE_FEED_URL and ROBOBOY_UPDATE_PUBLIC_KEY.
 * Both or neither: a feed without its key could never be trusted, and a key alone names no feed.
 */
export function updateFeedSettings(environment) {
  const url = environment.ROBOBOY_UPDATE_FEED_URL?.trim() ?? '';
  const key = environment.ROBOBOY_UPDATE_PUBLIC_KEY?.trim() ?? '';
  if (!url && !key) return { url: '', key: '' };
  if (!url || !key) throw new Error('Set both ROBOBOY_UPDATE_FEED_URL and ROBOBOY_UPDATE_PUBLIC_KEY, or neither.');
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:') {
    throw new Error('ROBOBOY_UPDATE_FEED_URL must be the https:// address of the feed\'s latest.json.');
  }
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) {
    throw new Error('ROBOBOY_UPDATE_PUBLIC_KEY must be the public key `node scripts/update-feed.mjs keygen` printed.');
  }
  return { url: new URL(url).href, key };
}

const publicKeyOf = privateKey => Buffer.from(privateKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');

async function sha256Of(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Writes latest.json and latest.json.sig into `out`; returns the manifest. */
export async function signFeed({ key, version, out, name, notes = '', page, installers }) {
  const checked = semver.valid(version);
  if (!checked) throw new Error(`${version} is not a version the app can compare (x.y.z).`);
  if (page && (!URL.canParse(page) || new URL(page).protocol !== 'https:')) throw new Error('--page must be an https:// address.');
  if (installers.length === 0) throw new Error('Name at least one <target>=<installer>.');
  const manifest = { version: checked, name: name || undefined, notes, publishedAt: new Date().toISOString(), pageUrl: page, installers: {} };
  for (const { target, file } of installers) {
    const base = path.basename(file);
    if (!FEED_TARGETS.includes(target)) throw new Error(`${target} is not one of ${FEED_TARGETS.join(', ')}.`);
    if (manifest.installers[target]) throw new Error(`${target} is named twice.`);
    if (!FILE_NAME.test(base) || !base.endsWith(`.${target.split('/')[2]}`)) {
      throw new Error(`Rename ${base}: the ${target} installer must end in .${target.split('/')[2]} and use only letters, digits and . _ + -.`);
    }
    manifest.installers[target] = { url: base, size: (await stat(file)).size, sha256: await sha256Of(file) };
  }
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(path.join(out, 'latest.json'), bytes);
  await writeFile(path.join(out, 'latest.json.sig'), `${sign(null, bytes, key).toString('base64')}\n`);
  return manifest;
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === 'keygen' && rest.length === 1) {
    const { privateKey } = generateKeyPairSync('ed25519');
    // 'wx' refuses to replace a key that installed builds may already trust.
    await writeFile(rest[0], privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
      throw new Error(`${rest[0]} already exists. Installed builds may trust it, so choose another path rather than replace it.`);
    });
    console.log(`Wrote the private key to ${rest[0]}. Keep it secret: anyone holding it can update every install.`);
    console.log(`Build with ROBOBOY_UPDATE_PUBLIC_KEY=${publicKeyOf(privateKey)}`);
    return;
  }
  if (command === 'sign') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { key: { type: 'string' }, version: { type: 'string' }, out: { type: 'string' }, name: { type: 'string' }, notes: { type: 'string' }, page: { type: 'string' } },
    });
    if (!values.key || !values.version || !values.out) throw new Error('sign needs --key, --version and --out.');
    const installers = positionals.map(pair => {
      const at = pair.indexOf('=');
      if (at < 1) throw new Error(`${pair} is not <target>=<installer>.`);
      return { target: pair.slice(0, at), file: pair.slice(at + 1) };
    });
    const key = createPrivateKey(await readFile(values.key));
    const notes = values.notes ? await readFile(values.notes, 'utf8') : '';
    const manifest = await signFeed({ ...values, key, notes, installers });
    console.log(`Signed ${manifest.version} for ${Object.keys(manifest.installers).join(', ')} with public key ${publicKeyOf(key)}.`);
    console.log(`Upload ${path.join(values.out, 'latest.json')}, latest.json.sig and the installers to one folder on the update server.`);
    return;
  }
  throw new Error('Usage: update-feed.mjs keygen <private-key.pem> | sign --key <pem> --version <x.y.z> --out <dir> <target>=<installer> ...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}
