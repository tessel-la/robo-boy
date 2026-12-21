// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signFeed, updateFeedSettings } from '../scripts/update-feed.mjs';
import { parseFeed, readFeed } from './updateFeed';

const FEED = 'https://updates.example.internal/robo-boy/latest.json';
const TARGET = 'electron/linux/deb/x64';
const keyPair = () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, publicKey: Buffer.from(privateKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64') };
};

let folder: string;
let installer: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'update-feed-'));
  installer = path.join(folder, 'acme-robots-1.4.0-amd64.deb');
  await writeFile(installer, 'not really a package');
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const signed = async (privateKey = keyPair().privateKey) => {
  await signFeed({ key: privateKey, version: '1.4.0', out: folder, notes: '* Faster maps', page: 'https://intranet.example/robo-boy/1.4.0', installers: [{ target: TARGET, file: installer }] });
  return { manifest: await readFile(path.join(folder, 'latest.json')), signature: await readFile(path.join(folder, 'latest.json.sig'), 'utf8') };
};

describe('company update feed', () => {
  it('reads a feed the signing script wrote, with the installer for this installation', async () => {
    const { privateKey, publicKey } = keyPair();
    const { manifest, signature } = await signed(privateKey);
    expect(parseFeed(manifest, signature, publicKey, FEED, TARGET)).toEqual({
      version: '1.4.0',
      name: 'robo-boy 1.4.0',
      notes: '* Faster maps',
      publishedAt: expect.any(String),
      pageUrl: 'https://intranet.example/robo-boy/1.4.0',
      installer: {
        name: 'acme-robots-1.4.0-amd64.deb',
        url: 'https://updates.example.internal/robo-boy/acme-robots-1.4.0-amd64.deb',
        size: 20,
        sha256: createHash('sha256').update('not really a package').digest('hex'),
      },
    });
    // Nothing for an installation the feed does not cover.
    expect(parseFeed(manifest, signature, publicKey, FEED, 'electron/macos/dmg/arm64').installer).toBeUndefined();
  });

  it('refuses a feed that another key signed, or that changed after signing', async () => {
    const { manifest, signature } = await signed();
    expect(() => parseFeed(manifest, signature, keyPair().publicKey, FEED, TARGET)).toThrow(/not signed to accept/);

    const { privateKey, publicKey } = keyPair();
    const genuine = await signed(privateKey);
    const tampered = Buffer.from(genuine.manifest.toString().replace(/"size": \d+/, '"size": 21'));
    expect(() => parseFeed(tampered, genuine.signature, publicKey, FEED, TARGET)).toThrow(/not signed to accept/);
    expect(() => parseFeed(genuine.manifest, 'not a signature', publicKey, FEED, TARGET)).toThrow(/not signed to accept/);
  });

  it('refuses installers it could not save or install safely, even when they are signed', () => {
    const { privateKey, publicKey } = keyPair();
    const feed = (entry: Record<string, unknown>) => {
      const manifest = Buffer.from(JSON.stringify({ version: '1.4.0', installers: { [TARGET]: { size: 20, sha256: 'a'.repeat(64), ...entry } } }));
      return () => parseFeed(manifest, sign(null, manifest, privateKey).toString('base64'), publicKey, FEED, TARGET);
    };
    for (const url of ['http://updates.example.internal/a.deb', '../..%2Fetc%2Fpasswd.deb', 'acme.dmg', 'acme%20robots.deb', '.hidden.deb']) {
      expect(feed({ url }), url).toThrow(/unexpected address/);
    }
    expect(feed({ url: 'a.deb', size: 0 })).toThrow(/no size or checksum/);
    expect(feed({ url: 'a.deb', sha256: 'zz' })).toThrow(/no size or checksum/);
    // A signed address elsewhere is fine: the signed checksum is what the download is held to.
    expect(feed({ url: 'https://mirror.example.internal/a.deb' })().installer?.url).toBe('https://mirror.example.internal/a.deb');
  });

  it('fetches the feed and its signature, and says when the server cannot be used', async () => {
    const { privateKey, publicKey } = keyPair();
    const { manifest, signature } = await signed(privateKey);
    const requested: string[] = [];
    const server = (async (input: string) => {
      requested.push(input);
      return new Response(input.endsWith('.sig') ? signature : manifest);
    }) as unknown as typeof fetch;
    expect((await readFeed(server, FEED, publicKey, TARGET)).version).toBe('1.4.0');
    expect(requested.sort()).toEqual([FEED, `${FEED}.sig`]);

    await expect(readFeed((async () => new Response('', { status: 403 })) as unknown as typeof fetch, FEED, publicKey, TARGET)).rejects.toThrow('HTTP 403');
    await expect(readFeed((async () => { throw new TypeError('offline'); }) as unknown as typeof fetch, FEED, publicKey, TARGET)).rejects.toThrow('could not be reached');
  });

  it('builds with a whole feed or none', () => {
    const { publicKey } = keyPair();
    expect(updateFeedSettings({})).toEqual({ url: '', key: '' });
    expect(updateFeedSettings({ ROBOBOY_UPDATE_FEED_URL: FEED, ROBOBOY_UPDATE_PUBLIC_KEY: publicKey })).toEqual({ url: FEED, key: publicKey });
    expect(() => updateFeedSettings({ ROBOBOY_UPDATE_FEED_URL: FEED })).toThrow(/both/);
    expect(() => updateFeedSettings({ ROBOBOY_UPDATE_FEED_URL: 'http://updates.example.internal/latest.json', ROBOBOY_UPDATE_PUBLIC_KEY: publicKey })).toThrow(/https/);
    expect(() => updateFeedSettings({ ROBOBOY_UPDATE_FEED_URL: FEED, ROBOBOY_UPDATE_PUBLIC_KEY: 'abc' })).toThrow(/keygen/);
  });

  it('signs only installers the app will accept', async () => {
    const { privateKey } = keyPair();
    const attempt = (target: string, file = installer) => signFeed({ key: privateKey, version: '1.4.0', out: folder, installers: [{ target, file }] });
    await expect(attempt('tauri/windows/nsis/x64')).rejects.toThrow(/is not one of/);
    await expect(attempt('electron/macos/dmg/arm64')).rejects.toThrow(/must end in \.dmg/);
    await expect(signFeed({ key: privateKey, version: 'latest', out: folder, installers: [{ target: TARGET, file: installer }] })).rejects.toThrow(/not a version/);
  });
});
