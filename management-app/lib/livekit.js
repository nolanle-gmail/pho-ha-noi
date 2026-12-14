// LiveKit call tokens. The API key/secret live only here (server-side); clients get a
// short-lived room token + the public wss URL and connect to LiveKit Cloud directly.
// Inert until the three secrets are set (then enabled() flips true) — like lib/gsheets.
const { AccessToken } = require('livekit-server-sdk');

const API_KEY = process.env.LIVEKIT_API_KEY || '';
const API_SECRET = process.env.LIVEKIT_API_SECRET || '';
const WS_URL = process.env.LIVEKIT_URL || '';

const enabled = () => !!(API_KEY && API_SECRET && WS_URL);
const url = () => WS_URL;

// A join token for one participant in one room. Short TTL — it's only used to connect.
async function mintToken({ identity, name, room, canPublish = true }) {
  if (!enabled()) throw new Error('Calling is not configured.');
  const at = new AccessToken(API_KEY, API_SECRET, { identity, name, ttl: 60 * 60 });
  at.addGrant({ room, roomJoin: true, canPublish, canSubscribe: true, canPublishData: true });
  return await at.toJwt();   // v2 SDK: async
}

module.exports = { enabled, url, mintToken };
