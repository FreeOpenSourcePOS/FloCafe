#!/usr/bin/env node

const { manifestSha256, resolveTagCommit } = require('./candidate-manifest.cjs');
const { assertPublishedRelease } = require('./release-state.cjs');
const { verifyReleaseAssets } = require('../verify-release-assets.cjs');

function arg(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1 || !argv[index + 1]) throw new Error(`missing required argument ${name}`);
  return argv[index + 1];
}

function optionalArg(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? null : argv[index + 1] || null;
}

function headers(accept = 'application/vnd.github+json') {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GH_TOKEN or GITHUB_TOKEN is required');
  return { Accept: accept, Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2026-03-10' };
}

async function request(url, accept, { signal } = {}) {
  const response = await fetch(url, { headers: headers(accept), signal });
  if (response.status !== 200) {
    const body = await response.text();
    throw new Error(`GitHub request failed (${response.status}) for ${url}: ${body.slice(0, 500)}`);
  }
  return response;
}

async function assetResponse(asset, { signal } = {}) {
  if (typeof asset.url !== 'string' || asset.url.trim() === '') {
    throw new Error(`release asset ${asset.name} has no GitHub download URL`);
  }
  return request(asset.url, 'application/octet-stream', { signal });
}

async function readResponseBytes(response, description) {
  if (Buffer.isBuffer(response)) {
    if (response.length === 0) throw new Error(`${description} returned an empty body`);
    return response;
  }
  if (response instanceof Uint8Array) {
    if (response.length === 0) throw new Error(`${description} returned an empty body`);
    return Buffer.from(response);
  }
  if (!response || response.status !== 200) {
    const status = response && Number.isInteger(response.status) ? response.status : 'unknown';
    throw new Error(`${description} was not available at HTTP 200 (got ${status})`);
  }
  if (typeof response.arrayBuffer !== 'function') {
    throw new Error(`${description} has no readable body`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error(`${description} returned an empty body`);
  return bytes;
}

function parseJson(bytes, description) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`${description} is malformed: ${error.message}`);
  }
}

async function verifyStablePromotion({
  release,
  tag,
  expectedManifestAssetId,
  expectedManifestSha256,
  resolveCommit,
  requestAsset,
  fetchAssetBytes,
}) {
  if (!expectedManifestAssetId || !expectedManifestSha256) {
    throw new Error(
      'stable promotion requires the immutable candidate manifest asset ID and SHA-256',
    );
  }
  if (!/^\d+$/.test(String(expectedManifestAssetId)))
    throw new Error('candidate manifest asset ID must be a positive integer');
  if (!/^[0-9a-f]{64}$/i.test(expectedManifestSha256))
    throw new Error('candidate manifest SHA-256 must be a 64-character hexadecimal digest');
  const assetRequester =
    typeof requestAsset === 'function'
      ? (asset, options) => requestAsset(asset, options)
      : typeof fetchAssetBytes === 'function'
        ? (asset, options) => fetchAssetBytes(asset, asset.name, options)
        : null;
  if (typeof resolveCommit !== 'function' || !assetRequester) {
    throw new Error('stable promotion verification requires release-boundary resolvers');
  }
  assertPublishedRelease(release, { tag, channel: 'stable' });

  const candidateAsset = (release.assets || []).find(
    (entry) => entry.name === 'candidate-manifest.json',
  );
  const summaryAsset = (release.assets || []).find(
    (entry) => entry.name === 'release-summary.json',
  );
  if (!candidateAsset)
    throw new Error(
      `stable release ${tag} is missing the immutable candidate manifest; refusing promotion`,
    );
  if (!summaryAsset)
    throw new Error(
      `stable release ${tag} is missing the permanent sanitized release summary; refusing promotion`,
    );
  if (String(candidateAsset.id) !== String(expectedManifestAssetId)) {
    throw new Error(
      `candidate manifest asset ID ${candidateAsset.id} does not match expected ${expectedManifestAssetId}`,
    );
  }

  const candidateBytes = await readResponseBytes(
    await assetRequester(candidateAsset),
    'candidate-manifest.json',
  );
  const actualManifestSha256 = manifestSha256(candidateBytes);
  if (actualManifestSha256 !== expectedManifestSha256.toLowerCase()) {
    throw new Error(
      `candidate manifest SHA-256 mismatch: expected ${expectedManifestSha256}, got ${actualManifestSha256}`,
    );
  }
  const manifest = parseJson(candidateBytes, 'candidate-manifest.json');
  const resolvedCommit = await resolveCommit(tag);
  if (manifest.commit?.sha !== resolvedCommit) {
    throw new Error(
      `candidate manifest commit does not match stable tag ${tag}: expected ${resolvedCommit}`,
    );
  }
  await verifyReleaseAssets(release, {
    channel: 'latest',
    tag,
    requestAsset: assetRequester,
    requireCandidateManifest: true,
    requireReleaseSummary: true,
    requireSnapEvidence: true,
    allowPublished: true,
    candidateManifestAssetId: expectedManifestAssetId,
    candidateManifestCommit: resolvedCommit,
  });
  return { tag, commit: resolvedCommit, assetCount: manifest.assets.length };
}

async function main() {
  const argv = process.argv.slice(2);
  const repo = arg(argv, '--repo');
  const tag = arg(argv, '--tag');
  const expectedManifestAssetId = optionalArg(argv, '--candidate-asset-id');
  const expectedManifestSha256 = optionalArg(argv, '--manifest-sha256');
  const apiBase = `https://api.github.com/repos/${repo}`;
  const release = await (
    await request(`${apiBase}/releases/tags/${encodeURIComponent(tag)}`)
  ).json();
  await verifyStablePromotion({
    release,
    tag,
    expectedManifestAssetId,
    expectedManifestSha256,
    resolveCommit: (candidateTag) => resolveTagCommit(apiBase, candidateTag),
    requestAsset: assetResponse,
  });
  console.log(
    `stable release ${tag} passed immutable manifest, asset, Snap publication, and permanent-evidence promotion checks`,
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}

module.exports = { main, verifyStablePromotion };
