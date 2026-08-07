/**
 * Smoke test — uploads a small HTML file to Slack to verify
 * the bot token has files:write scope and is a member of the channel.
 *
 * Usage:
 *   node scripts/test-slack-upload.js
 *
 * Required env vars (set in .env):
 *   SLACK_BOT_TOKEN   — REDACTED_SLACK_TOKEN... Bot User OAuth Token
 *   SLACK_CHANNEL_ID  — C0... channel ID (not name)
 */

require('dotenv').config();
const https = require('https');

const TOKEN   = process.env.SLACK_BOT_TOKEN;
const CHANNEL = (process.env.SLACK_CHANNEL_ID || '').replace(/['"]/g, '');

if (!TOKEN)   { console.error('❌ SLACK_BOT_TOKEN not set in .env'); process.exit(1); }
if (!CHANNEL) { console.error('❌ SLACK_CHANNEL_ID not set in .env'); process.exit(1); }

console.log(`Using channel: ${CHANNEL}`);
console.log(`Token starts with: ${TOKEN.slice(0, 12)}...`);

/** Call a Slack Web API method. useForm=true for files.getUploadURLExternal */
function callSlack(method, params, useForm = false) {
  const body = useForm
    ? Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
    : JSON.stringify(params);
  const contentType = useForm ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8';

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'slack.com', port: 443,
      path: '/api/' + method, method: 'POST',
      headers: {
        'Content-Type':   contentType,
        'Authorization':  'Bearer ' + TOKEN,
        // Use Buffer.byteLength — correct for multi-byte strings
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 30_000,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString()); }
        catch { reject(new Error(method + ': invalid JSON response')); return; }
        if (!parsed.ok) reject(new Error(method + ' failed: ' + parsed.error));
        else resolve(parsed);
      });
    });
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error(method + ' timed out')); });
    req.write(body);
    req.end();
  });
}

/** PUT raw file bytes to Slack's upload URL, following one redirect if needed */
function putFile(uploadUrl, content) {
  return new Promise((resolve, reject) => {
    function doPut(url) {
      const u = new URL(url);
      const req = https.request({
        hostname: u.hostname, port: 443,
        path: u.pathname + u.search, method: 'PUT',
        headers: {
          'Content-Type':   'text/html; charset=utf-8',
          'Content-Length': content.length,
        },
        timeout: 60_000,
      }, res => {
        // Follow 301/302/307/308 redirects
        if ((res.statusCode === 301 || res.statusCode === 302 ||
             res.statusCode === 307 || res.statusCode === 308) && res.headers.location) {
          console.log('  → following redirect to:', res.headers.location);
          res.resume();
          doPut(res.headers.location);
          return;
        }
        res.resume();
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve();
          else reject(new Error('PUT upload returned HTTP ' + res.statusCode));
        });
      });
      req.on('error',   reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('PUT upload timed out')); });
      req.write(content);
      req.end();
    }
    doPut(uploadUrl);
  });
}

(async () => {
  const content = Buffer.from(
    '<html><body><h1>Slack Upload Test ✅</h1>' +
    '<p>files:write scope confirmed for channel ' + CHANNEL + '</p>' +
    '<p>Token: ' + TOKEN.slice(0, 12) + '...</p></body></html>'
  );

  console.log('\nStep 1: Getting upload URL...');
  const r1 = await callSlack('files.getUploadURLExternal', { filename: 'upload-test.html', length: content.length }, true);
  console.log('  ✅ file_id:', r1.file_id);

  console.log('Step 2: Uploading file bytes (' + content.length + ' bytes)...');
  await putFile(r1.upload_url, content);
  console.log('  ✅ bytes transferred');

  console.log('Step 3: Completing upload to channel:', CHANNEL);
  await callSlack('files.completeUploadExternal', {
    files:           [{ id: r1.file_id, title: 'Slack Upload Smoke Test' }],
    channel_id:      CHANNEL,
    initial_comment: '🧪 Slack file upload smoke test — `files:write` scope confirmed!',
  });

  console.log('\n✅ HTML file uploaded to Slack successfully!');
  console.log('Check your Slack channel — you should see the file there.');
})().catch(e => {
  console.error('\n❌ FAILED:', e.message);
  console.error('\nCommon causes:');
  console.error('  • Bot is not a member of the channel — /invite @YourBot in Slack');
  console.error('  • Missing files:write scope — re-install the Slack app with that scope');
  console.error('  • Wrong SLACK_CHANNEL_ID — use the channel ID (C0...), not the name');
  process.exit(1);
});
