const test = require('node:test');
const assert = require('node:assert/strict');
const {issue,normalize,decision,validSecret,subscription} = require('../referral');
const env = {
  WOLT_ENABLED:'true',WOLT_HOST:'clk.tradedoubler.com',
  WOLT_TEMPLATE:'https://clk.tradedoubler.com/click?p=123&a=456&g=789&epi={epi}&url={url}',
  TD_SITE:'456',TD_PROGRAM:'123',TD_SECRET:'a'.repeat(64),TD_RECEIVER:'https://example.org/post',
};
const request = {provider:'wolt',target:'https://wolt.com/en/isr/tel-aviv/restaurant/test',platform:'ios',placement:'result'};
const sale = {programId:123,siteId:456,eventTypeId:5,legacyTransactionId:'sale1',messageTypeId:1,
  sequenceNumber:'90071992547409930',publisherCommission:'3.09',currencyId:'ILS',epi:issue(request,env).epi};

test('disabled, mismatched, malformed and unsafe links stay direct',()=>{
  for (const patch of [{WOLT_ENABLED:'false'},{TD_SITE:'1'},{WOLT_HOST:'example.org'},
    {WOLT_TEMPLATE:env.WOLT_TEMPLATE+'&url=evil'},{WOLT_TEMPLATE:env.WOLT_TEMPLATE.replace('https','http')}])
    assert.equal(issue(request,{...env,...patch}),null);
  for (const patch of [{target:request.target+'?ref=abc'},{target:request.target.replace('wolt.com','wolt.com.evil')},
    {provider:['wolt']},{provider:'__proto__'},{placement:'email'}])
    assert.equal(issue({...request,...patch},env),null);
});

test('issues distinct EPI values without storing user details or destinations',()=>{
  const a = issue({...request,uid:'private'},env,0);
  assert.notEqual(a.epi,issue(request,env).epi);
  assert.equal(new URL(a.link).searchParams.get('url'),request.target);
  assert.equal(new URL(a.link).searchParams.get('epi'),a.epi);
  assert.deepEqual(Object.keys(a.record),['provider','placement','platform','createdAt','expiresAt']);
  assert.ok(!a.link.includes('private'));
});

test('Ten Bis requires a configured template and only accepts its own menus',()=>{
  const data = {...request,provider:'tenbis',target:'https://www.10bis.co.il/next/restaurants/menu/delivery/123'};
  assert.equal(issue(data,env),null);
  const config = {TENBIS_ENABLED:'true',TENBIS_HOST:'example.org',TENBIS_TEMPLATE:'https://example.org/?dest={url}&id={epi}'};
  assert.ok(issue(data,config));
  assert.equal(issue({...data,target:request.target},config),null);
});

test('sales require the configured program, site, valid amount and issuer',()=>{
  for (const patch of [{siteId:1},{programId:2},{eventTypeId:4},{publisherCommission:'NaN'},
    {currencyId:'ils'},{epi:'bad'},{messageTypeId:10},{sequenceNumber:'1.1'}])
    assert.equal(normalize({...sale,...patch},env),null);
  const event = normalize(sale,env);
  assert.equal(decision(null,event,null),'unknown');
  assert.equal(decision(null,event,{provider:'tenbis'}),'unknown');
  assert.equal(decision(null,event,{provider:'wolt'}),'write');
});

test('replays, reordering, conflicting amounts and reversals preserve one sale',()=>{
  const first = normalize(sale,env);
  const deleted = normalize({...sale,sequenceNumber:'90071992547409931',messageTypeId:7},env);
  assert.equal(first.key,deleted.key);
  assert.equal(deleted.status,'deleted');
  assert.equal(decision(first,first),'duplicate');
  assert.equal(decision(first,{...first,commission:'9'}),'conflict');
  assert.equal(decision(first,deleted),'write');
  assert.equal(decision(deleted,first),'old');
});

test('subscription scopes events and puts shared secret only in body',()=>{
  const s = subscription(env);
  assert.equal(validSecret('bad',env.TD_SECRET),false);
  assert.equal(validSecret(JSON.parse(s.receivers[0].receiverBody).secret,env.TD_SECRET),true);
  assert.equal(s.receivers[0].receiverUrl,env.TD_RECEIVER);
  assert.deepEqual(s.filter.siteIds,[456]);
  assert.throws(()=>subscription({...env,TD_RECEIVER:'http://example.org'}));
});
