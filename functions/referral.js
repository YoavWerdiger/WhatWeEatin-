'use strict';
const { randomUUID, createHash, timingSafeEqual } = require('node:crypto');
const providers = {
  wolt: /^https:\/\/(?:www\.)?wolt\.com\/[a-z-]+\/isr\/[\w-]+\/restaurant\/[\w-]+\/?$/i,
  tenbis: /^https:\/\/(?:www\.)?10bis\.co\.il\/next\/restaurants\/menu\/delivery\/\d+\/?$/i,
};
const statuses = ['','tracked','invalid','paused','pending','approved','approved','deleted','deleted','paid'];
const hash = text => createHash('sha256').update(text).digest('hex');
const numeric = value => /^[1-9]\d{0,18}$/.test(String(value));
function validSecret(actual, expected) {
  if (typeof actual !== 'string' || !/^[a-zA-Z0-9_-]{40,128}$/.test(expected || '')) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function issue(input, env, now = Date.now()) {
  const {provider, target, placement, platform} = input ?? {};
  if (typeof provider !== 'string' || !Object.hasOwn(providers,provider) || typeof target !== 'string' || target.length > 800 ||
      !providers[provider].test(target) || !['result','history','reopen'].includes(placement) ||
      !['ios','android'].includes(platform)) return null;
  const key = provider.toUpperCase();
  if (env[key + '_ENABLED'] !== 'true') return null;
  const template = env[key + '_TEMPLATE'];
  const host = env[key + '_HOST'];
  if (!template || !host || !/^[a-z0-9.-]+$/.test(host)) return null;
  if (provider === 'wolt' && (!host.endsWith('.tradedoubler.com') ||
      !numeric(env.TD_PROGRAM) || !numeric(env.TD_SITE))) return null;
  const epi = 'wwe' + randomUUID().replaceAll('-', '');
  // Substitute complete query values only. Never forward arbitrary user tracking fields.
  if (!/[?&][\w-]+=\{url\}(?:&|$)/.test(template) || !/[?&][\w-]+=\{epi\}(?:&|$)/.test(template)) return null;
  const link = template.replace('{url}', encodeURIComponent(target)).replace('{epi}', epi);
  if (/[{}\s\\]/.test(link)) return null;
  let url;
  try { url = new URL(link); } catch { return null; }
  if (url.origin !== 'https://' + host || url.username || url.password || url.hash) return null;
  const q = url.searchParams;
  if (new Set(q.keys()).size !== [...q.keys()].length) return null;
  if (provider === 'wolt' && (q.get('p') !== env.TD_PROGRAM || q.get('a') !== env.TD_SITE ||
      q.get('epi') !== epi || q.get('url') !== target)) return null;
  return {link, epi, record:{provider, placement, platform, createdAt:new Date(now),
    expiresAt:new Date(now + 180 * 86400000)}};
}

function normalize(data, env) {
  if (!data || !numeric(env.TD_PROGRAM) || !numeric(env.TD_SITE) ||
      String(data.programId) !== env.TD_PROGRAM || String(data.siteId) !== env.TD_SITE ||
      String(data.eventTypeId) !== '5') return null;
  const {legacyTransactionId, epi, currencyId} = data;
  const type = String(data.messageTypeId);
  const sequence = String(data.sequenceNumber);
  const commission = String(data.publisherCommission);
  if (!/^[1-9]$/.test(type) || !/^\d{1,40}$/.test(sequence) ||
      typeof legacyTransactionId !== 'string' || !legacyTransactionId.trim() || legacyTransactionId.length > 500 ||
      typeof epi !== 'string' || !/^wwe[a-f0-9]{32}$/.test(epi) || !/^[A-Z]{3}$/.test(currencyId) ||
      !/^-?\d{1,12}(\.\d{1,8})?$/.test(commission)) return null;
  const key = hash(['wolt',env.TD_SITE,env.TD_PROGRAM,legacyTransactionId].join(':'));
  return {key, epi, sequence, commission, currency:String(currencyId), status:statuses[type], provider:'wolt'};
}

function decision(previous, event, click) {
  if (previous) {
    if (previous.epi !== event.epi || previous.currency !== event.currency) return 'conflict';
    if (BigInt(event.sequence) < BigInt(previous.sequence)) return 'old';
    if (BigInt(event.sequence) === BigInt(previous.sequence))
      return previous.status === event.status && previous.commission === event.commission ? 'duplicate' : 'conflict';
  } else if (click?.provider !== event.provider) return 'unknown';
  return 'write';
}

const fields = ['programId','siteId','legacyTransactionId','sequenceNumber','epi','messageTypeId',
  'publisherCommission','currencyId','eventTypeId'];
function subscription(env) {
  if (!numeric(env.TD_PROGRAM) || !numeric(env.TD_SITE) || !validSecret(env.TD_SECRET,env.TD_SECRET))
    throw Error('Check TD_PROGRAM, TD_SITE and TD_SECRET');
  const endpoint = new URL(env.TD_RECEIVER);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw Error('Expected a clean HTTPS receiver URL');
  const payload = Object.fromEntries(fields.map(f=>[f,'$'+'{'+f+'}']));
  return {
    subscriptionName:'WhatWeEatin Wolt IL sales',
    filter:{programIds:[Number(env.TD_PROGRAM)],siteIds:[Number(env.TD_SITE)],eventTypeIds:[5],
      messageTypeIds:[1,2,3,4,5,6,7,8,9]},
    receivers:[{httpMethod:'POST', receiverUrl:endpoint.href, receiverFormat:'json',
      receiverBody:JSON.stringify({...payload, secret:env.TD_SECRET}), disabled:false}],
    disabled:false,
  };
}
module.exports = {issue,normalize,decision,validSecret,subscription,hash};
