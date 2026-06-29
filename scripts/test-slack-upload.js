/**
 * Quick smoke test — uploads a small HTML file to Slack to verify
 * the bot token has files:write scope and is a member of the channel.
 *
 * Usage:  node scripts/test-slack-upload.js
 */

const https = require('https');

const TOKEN   = process.env.SLACK_BOT_TOKEN  || 'REDACTED_SLACK_TOKEN579057951169-9184950761953-Meb3LFoDAA4VbZgItpKOeb7h';
const CHANNEL = (process.env.SLACK_CHANNEL_ID || 'C094VRXHQBD').replace(/['"]/g, '');

function callSlack(method, params) {
  const useForm = method === 'files.getUploadURLExternal';
  const body    = useForm
    ? Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
    : JSON.stringify(params);
  const contentType = useForm ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8';

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'slack.com', path: '/api/' + method, method: 'POST',
      headers: { 'Content-Type': contentType, 'Authorization': 'Bearer ' + TOKEN, 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const r = JSON.parse(Buffer.concat(chunks).toString());
        if (!r.ok) reject(new Error(method + ' failed: ' + r.error));
        else resolve(r);
      });
    });
    req.on('error', reject); req.write(body); req.end();
  });
}

function putFile(url, content) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'PUT',
      headers: { 'Content-Type': 'text/html', 'Content-Length': content.length }
    }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', reject); req.write(content); req.end();
  });
}

(async () => {
  const content = Buffer.from('<html><body><h1>Slack Upload Test</h1><p>files:write scope confirmed!</p></body></html>');
  console.log('Step 1: Getting upload URL...');
  const r1 = await callSlack('files.getUploadURLExternal', { filename: 'upload-test.html', length: content.length });
  console.log('  file_id:', r1.file_id);
  console.log('Step 2: Uploading file content...');
  await putFile(r1.upload_url, content);
  console.log('Step 3: Completing upload to channel:', CHANNEL);
  await callSlack('files.completeUploadExternal', {
    files: [{ id: r1.file_id, title: 'Upload Test' }],
    channel_id: CHANNEL,
    initial_comment: '🧪 Slack file upload test — files:write scope confirmed!'
  });
  console.log('✅ File uploaded to Slack successfully!');
})().catch(e => { console.error('❌ FAILED:', e.message); process.exit(1); });
