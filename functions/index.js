'use strict';
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { defineSecret } = require('firebase-functions/params');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { issue, normalize, decision, validSecret, hash } = require('./referral');
initializeApp();
const db = getFirestore('default');
const secret = defineSecret('TD_SECRET');
const options = {region:'europe-west1',maxInstances:3,timeoutSeconds:10};

exports.restaurantReferral = onCall(options, async request => {
  if (!request.auth) throw new HttpsError('unauthenticated','Sign in first');
  const now = Date.now();
  const issued = issue(request.data,process.env,now);
  if (!issued) return {link:null};
  const minute = Math.floor(now / 60000);
  const quota = db.collection('referralLimits').doc(hash(minute + ':' + request.auth.uid));
  await db.runTransaction(async tx => {
    const count = (await tx.get(quota)).data()?.count || 0;
    if (count >= 12) throw new HttpsError('resource-exhausted','Slow down');
    tx.set(quota,{count:count+1,expiresAt:new Date(now+3600000)});
    tx.create(db.collection('referralIssues').doc(issued.epi),issued.record);
  });
  return {link:issued.link};
});

exports.woltConversion = onRequest({...options,secrets:[secret]},async (req,res) => {
  res.set('Cache-Control','no-store');
  if (req.method !== 'POST') return res.sendStatus(405);
  if (!req.is('application/json') || req.rawBody.length > 8192) return res.sendStatus(400);
  if (!validSecret(req.body?.secret, secret.value())) return res.sendStatus(403);
  const event = normalize(req.body,process.env);
  if (!event) return res.sendStatus(422);
  const ref = db.collection('referralSales').doc(event.key);
  try {
    const result = await db.runTransaction(async tx => {
      const previous = (await tx.get(ref)).data();
      const source = previous || (await tx.get(db.collection('referralIssues').doc(event.epi))).data();
      const action = decision(previous,event,source);
      if (action === 'write') {
        const record = {...event, placement:source.placement, platform:source.platform,
          receivedAt:FieldValue.serverTimestamp()};
        tx.set(ref,record);
        tx.create(ref.collection('changes').doc(event.sequence),record);
      }
      return action;
    });
    return res.sendStatus(result === 'conflict' ? 409 : result === 'unknown' ? 422 : 200);
  } catch {
    return res.sendStatus(503);
  }
});
