/*
 * Lotus Cinema — Bakong Open API (real payment verification)
 * ------------------------------------------------------------
 * This is the OFFICIAL National Bank of Cambodia API — different
 * from the earlier ACLEDA XPay sandbox attempt, and it actually works.
 *
 * How it fits together with khqr.js (the QR generator already built):
 *   1. khqr.js builds a KHQR string — the same EMVCo-format string as
 *      before, just now pointed at your REAL Bakong account instead of
 *      the placeholder "lotus_cinema@aclb".
 *   2. This file hashes that exact QR string with plain MD5.
 *   3. When the customer says "I've paid", we ask Bakong's API:
 *      "has a payment matching this MD5 arrived?" — a real check,
 *      not a button that just trusts the customer.
 *
 * IMPORTANT — geo-restriction:
 *   Bakong's API only accepts requests that originate from Cambodia.
 *   Your Render server runs in Oregon, USA — a request from there will
 *   get HTTP 403, no matter how correct the code is. This means the
 *   real-time check will work when you test it from your own PC (in
 *   Cambodia), but will likely fail once deployed on Render. There is
 *   no code fix for this — it's a network-location restriction on
 *   Bakong's side. If you need this working on the live deployed site,
 *   the backend itself would need to run on a Cambodia-based server.
 *
 * Env vars needed in backend/.env:
 *   BAKONG_TOKEN=<your token>
 *   BAKONG_ACCOUNT_ID=<your account id, e.g. name@bkrt>
 *   BAKONG_ENV=sandbox          (or "production" — see note below)
 */

const crypto = require('crypto');

const BASE_URLS = {
  sandbox: 'https://sit-api-bakong.nbc.gov.kh',
  production: 'https://api-bakong.nbc.gov.kh',
};

function enabled() {
  return !!(process.env.BAKONG_TOKEN && process.env.BAKONG_ACCOUNT_ID);
}

function baseUrl() {
  const env = (process.env.BAKONG_ENV || 'sandbox').toLowerCase();
  return BASE_URLS[env] || BASE_URLS.sandbox;
}

function accountId() {
  return process.env.BAKONG_ACCOUNT_ID;
}

// Plain MD5 of the exact QR payload string — this is what Bakong's
// "check transaction" endpoint matches against, per their own SDKs
// (confirmed against the Go and PHP community wrappers).
function md5OfQr(qrString) {
  return crypto.createHash('md5').update(qrString).digest('hex');
}

async function callBakong(path, body) {
  const url = `${baseUrl()}${path}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.BAKONG_TOKEN}`,
    },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }

  if (!res.ok) {
    // A 403 here can mean several different things — don't guess which:
    //   - the calling server is outside Cambodia (Bakong's real geo-restriction)
    //   - BAKONG_ENV is set to the wrong environment for this token
    //     (sandbox token called against the production URL, or vice versa)
    //   - the token itself is invalid or expired
    // Surface the raw response so whoever's debugging can tell which.
    const err = new Error(`Bakong API ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

// Checks whether a payment matching this exact QR has actually arrived.
async function checkTransactionByMd5(qrString) {
  const md5 = md5OfQr(qrString);
  const out = await callBakong('/v1/check_transaction_by_md5', { md5 });
  // responseCode 0 = found & paid; non-zero = not found / not yet paid
  const paid = out && (out.responseCode === 0 || out.responseCode === '0');
  return { paid, md5, raw: out };
}

// Sanity check: does this Bakong account ID actually exist? Useful for
// confirming BAKONG_ACCOUNT_ID is typed correctly before relying on it.
//
// Field name is `account_id` (snake_case) — confirmed against Bakong's
// own request/response types, not guessed. An earlier version of this
// code used `bakongAccountId`, which Bakong rejects with
// errorCode 14 "Missing required fields".
async function checkAccountExists(id = accountId()) {
  const out = await callBakong('/v1/check_bakong_account', { account_id: id });
  return out;
}

// Gets a fresh token using your REGISTERED EMAIL (the one used to sign
// up at api-bakong.nbc.gov.kh) — not the account_id, not the old token.
// A token that authenticates fine for one endpoint (check_bakong_account)
// can still be rejected on another (check_transaction_by_md5) with the
// exact error Bakong documents for "not yet requested for token" — this
// renewal call is the documented fix for that, separate from whether
// the token's calendar expiry has actually passed.
async function renewToken(email) {
  const url = `${baseUrl()}/v1/renew_token`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok || !json?.data?.token) {
    const err = new Error(`Bakong renew_token ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json.data.token;
}

module.exports = {
  enabled,
  baseUrl,
  accountId,
  md5OfQr,
  checkTransactionByMd5,
  checkAccountExists,
  renewToken,
};