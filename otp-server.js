/* ScanBill OTP server - no dependencies. Node 18+.
 *   POST /otp/send    {mobile}       -> {ok:true}
 *   POST /otp/verify  {mobile, otp}  -> {ok:true}
 * Run:  SMS_PROVIDER=console node otp-server.js        (prints the code in this terminal, for testing)
 *       SMS_PROVIDER=msg91 MSG91_AUTHKEY=... MSG91_TEMPLATE_ID=... ALLOW_ORIGIN=https://yourshop.com node otp-server.js
 * Then in index.html (second CFG2 block) set:
 *   OTP_SEND_URL:'https://YOUR-SERVER/otp/send', OTP_VERIFY_URL:'https://YOUR-SERVER/otp/verify'
 */
const http = require('http'), crypto = require('crypto');
const PORT = process.env.PORT || 8787;
const ORIGIN = process.env.ALLOW_ORIGIN || '*';          /* set to your site, e.g. https://yourshop.com */
const PROVIDER = process.env.SMS_PROVIDER || 'console';
const SECRET = process.env.OTP_SECRET || crypto.randomBytes(32).toString('hex');
const TTL = 5 * 60e3, RESEND = 30e3, MAX_TRIES = 5, MAX_PER_HOUR = 5;
const store = new Map();   /* mobile -> {hash, exp, tries, sentAt, hourStart, hourCount} */

const hash = (m, o) => crypto.createHmac('sha256', SECRET).update(m + ':' + o).digest('hex');

async function sendSms(mobile, otp) {
  if (PROVIDER === 'console') { console.log(`[OTP] ${mobile}: ${otp}`); return true; }
  if (PROVIDER === 'msg91') {
    const r = await fetch('https://control.msg91.com/api/v5/otp?' + new URLSearchParams({
      template_id: process.env.MSG91_TEMPLATE_ID, mobile: '91' + mobile, authkey: process.env.MSG91_AUTHKEY, otp }), { method: 'POST' });
    return r.ok;
  }
  if (PROVIDER === 'twilio') {
    const { TWILIO_SID: sid, TWILIO_TOKEN: tok, TWILIO_FROM: from } = process.env;
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(sid + ':' + tok).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: '+91' + mobile, From: from, Body: `Your ScanBill verification code is ${otp}. Valid for 5 minutes. Do not share it.` }) });
    return r.ok;
  }
  throw new Error('Unknown SMS_PROVIDER');
}

function body(req) { return new Promise((res, rej) => { let d = ''; req.on('data', c => { d += c; if (d.length > 2000) { req.destroy(); rej() } }); req.on('end', () => { try { res(JSON.parse(d || '{}')) } catch (e) { rej(e) } }); }); }
function out(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST,OPTIONS' }); res.end(JSON.stringify(obj)); }

http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return out(res, 204, {});
  if (req.method !== 'POST') return out(res, 404, { ok: false });
  let b; try { b = await body(req) } catch (e) { return out(res, 400, { ok: false, error: 'Bad request' }) }
  const m = String(b.mobile || '');
  if (!/^[6-9]\d{9}$/.test(m)) return out(res, 400, { ok: false, error: 'Invalid mobile number' });
  const now = Date.now(); let e = store.get(m);

  if (req.url === '/otp/send') {
    if (e && now - e.sentAt < RESEND) return out(res, 429, { ok: false, error: 'Please wait before asking for another code.' });
    const hs = e && now - e.hourStart < 3600e3 ? e.hourStart : now, hc = e && hs === e.hourStart ? e.hourCount : 0;
    if (hc >= MAX_PER_HOUR) return out(res, 429, { ok: false, error: 'Too many codes requested. Try again in an hour.' });
    const otp = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    try { if (!(await sendSms(m, otp))) throw 0 } catch (x) { return out(res, 502, { ok: false, error: 'SMS could not be sent. Try again.' }) }
    store.set(m, { hash: hash(m, otp), exp: now + TTL, tries: 0, sentAt: now, hourStart: hs, hourCount: hc + 1 });
    return out(res, 200, { ok: true });
  }
  if (req.url === '/otp/verify') {
    const o = String(b.otp || '');
    if (!e || now > e.exp) return out(res, 400, { ok: false, error: 'Code expired. Ask for a new one.' });
    if (e.tries >= MAX_TRIES) { store.delete(m); return out(res, 429, { ok: false, error: 'Too many wrong tries. Ask for a new code.' }); }
    e.tries++;
    const a = Buffer.from(hash(m, o)), c = Buffer.from(e.hash);
    if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) return out(res, 400, { ok: false, error: 'Wrong code.' });
    e.exp = 0; e.hash = ''; /* one use only */
    return out(res, 200, { ok: true });
  }
  out(res, 404, { ok: false });
}).listen(PORT, () => console.log(`OTP server on :${PORT} (provider: ${PROVIDER})`));
setInterval(() => { const n = Date.now(); for (const [k, v] of store) if (n > v.exp + 3600e3) store.delete(k); }, 600e3).unref();
