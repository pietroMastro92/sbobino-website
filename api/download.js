const { redisCommand, dateKeyUTC } = require('../lib/upstash');
const { getDownloadTargets, assetLocation, canonicalAsset } = require('../lib/native-release');

async function recordDownload(asset, req) {
  const day = dateKeyUTC();
  const userAgent = req.headers['user-agent'] || 'unknown';
  const referrer = req.headers.referer || req.headers.referrer || '';
  const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '';

  const pipe = [
    ['INCR', 'sbobino:downloads:total'],
    ['INCR', `sbobino:downloads:asset:${asset}`],
    ['INCR', `sbobino:downloads:day:${day}`],
    ['HINCRBY', 'sbobino:downloads:byday', `${day}:${asset}`, 1],
    ['LPUSH', 'sbobino:downloads:events', JSON.stringify({ ts: new Date().toISOString(), asset, referrer, ip, ua: userAgent })],
    ['LTRIM', 'sbobino:downloads:events', 0, 499],
  ];

  for (const cmd of pipe) {
    // eslint-disable-next-line no-await-in-loop
    await redisCommand(...cmd);
  }
}

module.exports = async (req, res) => {
  const requested = ((req.query && req.query.asset) || 'default').toString();
  const asset = canonicalAsset(requested);
  const targets = await getDownloadTargets();
  const location = assetLocation(targets, asset);
  const trackOnly = req.method === 'POST' || String(req.query.redirect || '') === '0';

  try {
    await recordDownload(asset, req);
  } catch (err) {
    console.error('[download tracking]', err?.message || err);
  }

  res.setHeader('Cache-Control', 'no-store');
  if (trackOnly) {
    res.statusCode = 204;
    res.end();
    return;
  }

  res.statusCode = 302;
  res.setHeader('Location', location);
  res.end();
};
