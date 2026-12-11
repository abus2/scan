/* ScanBill SMS code server (example). Node 18+.   npm i express
   Run:  OTP_ORIGIN=https://your-site.com node otp-server-example.js
   Then in index.html set CFG2.OTP_SEND_URL  = 'https://YOUR-SERVER/otp/send'
                          CFG2.OTP_VERIFY_URL = 'https://YOUR-SERVER/otp/verify'
   The code is made and checked ONLY here, never in the app, so it cannot be read or faked from the browser.
   You must fill in sendSms() with your SMS provider (MSG91, Twilio, Fast2SMS...). In India the SMS template
   needs DLT registration with your provider. */
const express = require('express'), crypto = require('crypto');
const app = express(); app.use(express.json({ limit: '1kb' }));
const ORIGIN = process.env.OTP_ORIGIN || '';          /* your site, e.g. https://scanbill.example.com */
const TTL = 5 * 60e3, MAX_TRIES = 5, COOLDOWN = 30e3, DAILY_MAX = 5;
const PURPOSES = ['signup', 'login', 'reset'];   /* a code made for one purpose cannot be used for another */
const store = new Map();   /* mobile -> {hash, exp, tries, last, day, n}  (use Redis/DB if you run several servers) */
const ipHits = new Map();

app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', ORIGIN || '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type'); res.set('Access-Control-Allow-Methods', 'POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204); next();
});
const ok10 = m => /^[6-9]\d{9}$/.test(m || '');
const hash = (k, o) => crypto.createHmac('sha256', process.env.OTP_SECRET || 'change-me').update(k + ':' + o).digest('hex');
const purposeOf = b => PURPOSES.includes(b.purpose) ? b.purpose : 'login';
const hit = (ip, max) => { const t = Date.now(), h = (ipHits.get(ip) || []).filter(x => t - x < 3600e3); if (h.length >= max) return false; ipHits.set(ip, h.concat(t)); return true; };

async function sendSms(mobile, code) {
  /* TODO: call your SMS provider here, e.g. fetch(provider_url, {...}). Message: `${code} is your ScanBill verification code. Valid 5 minutes.` */
  if (!process.env.SMS_LIVE) console.log('DEV ONLY - code for', mobile, '=', code);
  else throw new Error('sendSms not implemented');
}

app.post('/otp/send', async (req, res) => {
  const m = String(req.body.mobile || '');
  if (!ok10(m)) return res.json({ ok: false, error: 'Invalid mobile number.' });
  const t = Date.now(), pu = purposeOf(req.body), key = pu + ':' + m;
  if (!hit('send:' + req.ip, 20)) return res.status(429).json({ ok: false, error: 'Too many requests. Try later.' });
  const r = store.get(key) || { n: 0, day: new Date().toDateString() };
  if (r.day !== new Date().toDateString()) { r.day = new Date().toDateString(); r.n = 0; }
  if (r.last && t - r.last < COOLDOWN) return res.json({ ok: false, error: 'Please wait before asking again.' });
  if (r.n >= DAILY_MAX) return res.json({ ok: false, error: 'Daily limit reached. Try tomorrow.' });
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  try { await sendSms(m, code); } catch (e) { return res.json({ ok: false, error: 'Could not send SMS.' }); }
  store.set(key, { ...r, hash: hash(key, code), exp: t + TTL, tries: 0, last: t, n: r.n + 1 });
  res.json({ ok: true });
});

app.post('/otp/verify', (req, res) => {
  const m = String(req.body.mobile || ''), o = String(req.body.otp || ''), key = purposeOf(req.body) + ':' + m, r = store.get(key);
  if (!hit('verify:' + req.ip, 60)) return res.status(429).json({ ok: false, error: 'Too many requests. Try later.' });
  if (!r || !r.hash || Date.now() > r.exp) return res.json({ ok: false, error: 'Code expired. Ask for a new one.' });
  if (++r.tries > MAX_TRIES) { r.hash = null; return res.json({ ok: false, error: 'Too many wrong tries. Ask for a new code.' }); }
  const a = Buffer.from(hash(key, o)), b = Buffer.from(r.hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.json({ ok: false, error: 'Wrong code.' });
  r.hash = null;   /* one use only */
  res.json({ ok: true });
});
app.listen(process.env.PORT || 8787);
