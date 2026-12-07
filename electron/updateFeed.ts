import { createPublicKey, verify } from 'node:crypto';
import { valid } from 'semver';

/**
 * A company's own update feed: `latest.json` beside the installers, and `latest.json.sig`, its
 * Ed25519 signature by a key whose public half is compiled into the company build.
 *
 * The signature is what makes an installer trustworthy, not the server or its certificate. A feed on
 * a server only the VPN reaches controls who can download; the key controls what can be installed.
 * Write and sign feeds with `scripts/update-feed.mjs`.
 */

/** The installer a feed offers one kind of installation, as `shell/os/package/arch`. */
export interface FeedInstaller {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

export interface FeedRelease {
  version: string;
  name: string;
  notes: string;
  publishedAt: string;
  pageUrl: string;
  /** Absent when the feed has nothing for this installation. */
  installer?: FeedInstaller;
}

const MAX_SIZE = 1024 * 1024 * 1024;
/** The file name the installer is saved under, so nothing in it may reach outside the update folder. */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const https = (value: string, base?: string) => {
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
};

/** The base64 public key `update-feed.mjs keygen` prints, as Node reads it. */
const publicKey = (base64: string) =>
  createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(base64, 'base64').toString('base64url') }, format: 'jwk' });

/**
 * Checks the signature over the manifest's exact bytes, then reads the release and the installer for
 * `target`. Throws, saying why, when the feed cannot be trusted or read.
 */
export function parseFeed(manifest: Uint8Array, signature: string, key: string, feedUrl: string, target: string): FeedRelease {
  const signed = Buffer.from(signature.trim(), 'base64');
  if (signed.length !== 64 || !verify(null, manifest, publicKey(key), signed)) {
    throw new Error('The update server offered a release this build was not signed to accept, so nothing was installed.');
  }
  let feed: Record<string, unknown>;
  try {
    feed = JSON.parse(Buffer.from(manifest).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('The update server described its release in a way robo-boy does not understand.');
  }
  const version = valid(text(feed.version));
  if (!version) throw new Error('The update server names no version robo-boy can compare.');

  const entry = (feed.installers as Record<string, Record<string, unknown> | undefined> | undefined)?.[target];
  let installer: FeedInstaller | undefined;
  if (entry) {
    const url = https(text(entry.url), feedUrl);
    const name = url?.pathname.split('/').pop() ?? '';
    const size = typeof entry.size === 'number' ? entry.size : 0;
    const sha256 = text(entry.sha256).toLowerCase();
    // A target ends in its package kind, and the system installer goes by the file's extension.
    if (!url || !FILE_NAME.test(name) || !name.endsWith(`.${target.split('/')[2]}`)) {
      throw new Error(`The update server names an unexpected address for the ${target} installer.`);
    }
    if (!Number.isInteger(size) || size <= 0 || size > MAX_SIZE || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`The update server gives no size or checksum robo-boy can check the ${target} installer against.`);
    }
    installer = { name, url: url.href, size, sha256 };
  }
  return {
    version,
    name: text(feed.name) || `robo-boy ${version}`,
    notes: text(feed.notes),
    publishedAt: text(feed.publishedAt),
    pageUrl: https(text(feed.pageUrl))?.href ?? '',
    installer,
  };
}

/** Fetches the feed and its signature, and reads them as `parseFeed` does. */
export async function readFeed(fetcher: typeof fetch, feedUrl: string, key: string, target: string, signal?: AbortSignal): Promise<FeedRelease> {
  const get = async (url: string) => {
    let response: Response;
    try {
      response = await fetcher(url, { cache: 'no-store', signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error('The update server could not be reached.');
    }
    if (!response.ok) throw new Error(`The update server answered with HTTP ${response.status}.`);
    return new Uint8Array(await response.arrayBuffer());
  };
  const [manifest, signature] = await Promise.all([get(feedUrl), get(`${feedUrl}.sig`)]);
  return parseFeed(manifest, Buffer.from(signature).toString('utf8'), key, feedUrl, target);
}
