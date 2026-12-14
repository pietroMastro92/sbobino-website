/* Shared by the static site and /api/download.
   Resolves the newest stable public Mac release from pietroMastro92/Sbobino:
   supports unified stable tags (vX.Y.Z carrying latest-native.json) as well
   as legacy native-vX.Y.Z tags. Prefers latest-native.json, then .dmg asset
   names, then the pinned fallback. Never reads or rewrites latest.json — the
   Desktop updater uses it. Windows stays pinned to the Desktop installer. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SbobinoDownloads = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var REPO_API = 'https://api.github.com/repos/pietroMastro92/Sbobino/releases?per_page=100';
  var NATIVE_TAG = /^native-v(\d+)\.(\d+)\.(\d+)$/;
  var UNIFIED_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
  var CACHE_OK_MS = 10 * 60 * 1000;
  var CACHE_FALLBACK_MS = 60 * 1000;

  var FALLBACK = {
    armUrl: 'https://github.com/pietroMastro92/Sbobino/releases/download/v3.0.0/Sbobino-3.0.0-macOS-AppleSilicon.dmg',
    intelUrl: 'https://github.com/pietroMastro92/Sbobino/releases/download/v3.0.0/Sbobino-3.0.0-macOS-Intel.dmg',
    windowsUrl: 'https://github.com/pietroMastro92/Sbobino/releases/download/v2.0.40/Sbobino_2.0.40_windows_x86_64-setup.exe',
    macVersion: '3.0.0',
    windowsVersion: '2.0.40',
    tag: 'v3.0.0',
    source: 'fallback',
  };

  var ASSET_ALIASES = {
    'mac-arm': 'mac-arm',
    dmg: 'mac-arm',
    default: 'mac-arm',
    aarch64: 'mac-arm',
    arm64: 'mac-arm',
    'apple-silicon': 'mac-arm',
    app: 'mac-arm',
    'mac-intel': 'mac-intel',
    intel: 'mac-intel',
    x86_64: 'mac-intel',
    'x86-64': 'mac-intel',
    windows: 'windows',
    exe: 'windows',
    win: 'windows',
  };

  var cache = null;

  function isPublicSbobinoDownloadUrl(url) {
    var parsed;
    var parts;
    if (typeof url !== 'string' || url.indexOf('/releases/latest/') !== -1) return false;
    if (/sbobino-source/i.test(url)) return false;
    try { parsed = new URL(url); } catch (err) { return false; }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return false;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length !== 6) return false;
    if (parts[0] !== 'pietroMastro92' || parts[1] !== 'Sbobino') return false;
    if (parts[2] !== 'releases' || parts[3] !== 'download') return false;
    if (parts[4] === 'latest' || parts[4] === '.' || parts[4] === '..') return false;
    if (!parts[5] || parts[5] === 'latest.json' || parts[5] === '.' || parts[5] === '..') return false;
    return true;
  }

  function isDmgUrl(url) {
    return isPublicSbobinoDownloadUrl(url) && /\.dmg$/i.test(new URL(url).pathname);
  }

  function isExeUrl(url) {
    return isPublicSbobinoDownloadUrl(url) && /\.exe$/i.test(new URL(url).pathname);
  }

  function versionFromTag(tag) {
    var match = NATIVE_TAG.exec(tag || '') || UNIFIED_TAG.exec(tag || '');
    return match ? match[1] + '.' + match[2] + '.' + match[3] : '';
  }

  function formatVersion(version) {
    var raw = String(version || '').trim().replace(/^native-v/i, '').replace(/^v(?=\d)/, '');
    if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(raw)) return 'v' + raw;
    return '';
  }

  function findNativeManifest(release) {
    if (!release || !Array.isArray(release.assets)) return null;
    return release.assets.find(function (asset) {
      return asset && asset.name === 'latest-native.json' && isPublicSbobinoDownloadUrl(asset.browser_download_url);
    }) || null;
  }

  function hasNativeManifest(release) {
    return Boolean(findNativeManifest(release));
  }

  function nativeSemver(release) {
    var tag = (release && release.tag_name) || '';
    var match = NATIVE_TAG.exec(tag);
    if (!match) {
      match = UNIFIED_TAG.exec(tag);
      if (!match || !hasNativeManifest(release)) return null;
    }
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  }

  function compareSemver(a, b) {
    var i;
    for (i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }

  function selectNativeRelease(releases) {
    var best = null;
    var bestKey = null;
    var i;
    var release;
    var key;
    if (!Array.isArray(releases)) return null;
    for (i = 0; i < releases.length; i += 1) {
      release = releases[i];
      if (!release || release.draft || release.prerelease) continue;
      key = nativeSemver(release);
      if (!key) continue;
      if (!best || compareSemver(key, bestKey) > 0) {
        best = release;
        bestKey = key;
      }
    }
    return best;
  }

  function dmgAssetUrl(assets, arch) {
    var dmgs = (assets || []).filter(function (asset) {
      return asset && typeof asset.name === 'string' && /\.dmg$/i.test(asset.name) && isDmgUrl(asset.browser_download_url);
    });
    var hit;
    if (arch === 'arm') {
      hit = dmgs.find(function (asset) { return /apple.?silicon|aarch64|arm64/i.test(asset.name); });
    } else {
      hit = dmgs.find(function (asset) {
        return /intel|x86_64|x64/i.test(asset.name) && !/apple.?silicon|aarch64|arm64/i.test(asset.name);
      });
    }
    return hit ? hit.browser_download_url : '';
  }

  function targetsFromUrls(armUrl, intelUrl, tag, source, versionOverride) {
    if (!isDmgUrl(armUrl) || !isDmgUrl(intelUrl)) return null;
    var cleaned = versionOverride ? formatVersion(versionOverride).replace(/^v/, '') : '';
    return {
      armUrl: armUrl,
      intelUrl: intelUrl,
      windowsUrl: FALLBACK.windowsUrl,
      macVersion: cleaned || versionFromTag(tag) || FALLBACK.macVersion,
      windowsVersion: FALLBACK.windowsVersion,
      tag: tag || FALLBACK.tag,
      source: source,
    };
  }

  function urlsFromManifest(manifest, tag) {
    var arm;
    var intel;
    if (!manifest || typeof manifest !== 'object' || !manifest.platforms) return null;
    arm = manifest.platforms['darwin-aarch64'] && manifest.platforms['darwin-aarch64'].url;
    intel = manifest.platforms['darwin-x86_64'] && manifest.platforms['darwin-x86_64'].url;
    return targetsFromUrls(arm, intel, tag, 'latest-native.json', manifest.version);
  }

  function urlsFromAssets(release) {
    if (!release) return null;
    return targetsFromUrls(
      dmgAssetUrl(release.assets, 'arm'),
      dmgAssetUrl(release.assets, 'intel'),
      release.tag_name,
      'release-assets'
    );
  }

  function fallbackTargets() {
    return {
      armUrl: FALLBACK.armUrl,
      intelUrl: FALLBACK.intelUrl,
      windowsUrl: FALLBACK.windowsUrl,
      macVersion: FALLBACK.macVersion,
      windowsVersion: FALLBACK.windowsVersion,
      tag: FALLBACK.tag,
      source: 'fallback',
    };
  }

  function timeoutSignal(ms) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
    var controller = new AbortController();
    setTimeout(function () { controller.abort(); }, ms);
    return controller.signal;
  }

  function fetchJson(url, api) {
    var headers = {
      Accept: api ? 'application/vnd.github+json' : 'application/json',
    };
    if (typeof window === 'undefined') {
      headers['User-Agent'] = 'sbobino-website';
    }
    return fetch(url, {
      headers: headers,
      redirect: 'follow',
      signal: timeoutSignal(4000),
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function resolveNativeRelease() {
    return fetchJson(REPO_API, true).then(function (releases) {
      var release = selectNativeRelease(releases);
      var manifestAsset;
      if (!release) return fallbackTargets();
      manifestAsset = findNativeManifest(release);
      var fromAssets = function () {
        return urlsFromAssets(release) || fallbackTargets();
      };
      if (!manifestAsset) return fromAssets();
      return fetchJson(manifestAsset.browser_download_url, false).then(function (manifest) {
        return urlsFromManifest(manifest, release.tag_name) || fromAssets();
      }).catch(fromAssets);
    }).catch(function () {
      return fallbackTargets();
    });
  }

  function getDownloadTargets() {
    var now = Date.now();
    if (cache && now - cache.at < cache.ttl) return Promise.resolve(cache.value);
    return resolveNativeRelease().then(function (value) {
      cache = {
        at: Date.now(),
        ttl: value.source === 'fallback' ? CACHE_FALLBACK_MS : CACHE_OK_MS,
        value: value,
      };
      return value;
    });
  }

  function canonicalAsset(assetQuery) {
    var key = String(assetQuery || 'default').toLowerCase();
    return Object.prototype.hasOwnProperty.call(ASSET_ALIASES, key) ? ASSET_ALIASES[key] : 'mac-arm';
  }

  function assetLocation(targets, assetQuery) {
    var safe = targets && isDmgUrl(targets.armUrl) && isDmgUrl(targets.intelUrl) && isExeUrl(targets.windowsUrl)
      ? targets
      : fallbackTargets();
    var asset = canonicalAsset(assetQuery);
    if (asset === 'windows') return safe.windowsUrl;
    if (asset === 'mac-intel') return safe.intelUrl;
    return safe.armUrl;
  }

  function clearCache() {
    cache = null;
  }

  return {
    FALLBACK: FALLBACK,
    formatVersion: formatVersion,
    isPublicSbobinoDownloadUrl: isPublicSbobinoDownloadUrl,
    isDmgUrl: isDmgUrl,
    isExeUrl: isExeUrl,
    selectNativeRelease: selectNativeRelease,
    urlsFromManifest: urlsFromManifest,
    urlsFromAssets: urlsFromAssets,
    fallbackTargets: fallbackTargets,
    resolveNativeRelease: resolveNativeRelease,
    getDownloadTargets: getDownloadTargets,
    canonicalAsset: canonicalAsset,
    assetLocation: assetLocation,
    clearCache: clearCache,
  };
});
