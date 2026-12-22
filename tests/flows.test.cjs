const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve, dirname } = require('node:path');
const ts = require('typescript');

// Run the real app logic in Node with native and network boundaries replaced.
function load(file, mocks = {}) {
  const path = resolve(__dirname, '../src', file + '.ts');
  const js = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = {};
  function dependency(id) {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    if (id.startsWith('.')) return load(resolve(dirname(path), id), mocks);
    return require(id);
  }
  new Function('exports', 'require', js)(result, dependency);
  return result;
}

const { inviteCode } = load('utils/inviteCode');
const { restaurantUrl } = load('utils/restaurantUrl');
const { applyFilters } = load('utils/restaurantFilters');
const { findMatch } = load('utils/matching');
const { MOCK_RESTAURANTS: deck } = load('utils/mockData');
const filters = { cuisines: [], maxPriceLevel: 4, kosherOnly: false, styles: [] };
const wolt = 'https://wolt.com/en/isr/tel-aviv/restaurant/test?ref=abc%2Fdef&sig=x+y';
const tenbis = 'https://www.10bis.co.il/next/restaurants/menu/delivery/1234';

test('all localized share messages and formatted codes paste correctly', () => {
  for (const lang of ['en','he','ar','fr','es']) {
    const pack = load('i18n/messages/' + lang)[lang];
    assert.equal(inviteCode(pack['create.shareMessage'].replace('{{code}}', 'A2BC9D')), 'A2BC9D');
  }
  assert.equal(inviteCode(' a2b-c9d '), 'A2BC9D');
  for (const value of ['', 'ABC12', 'abcdefg', 'arbitrary clipboard text']) assert.equal(inviteCode(value), null);
});

test('only provider-specific HTTPS menu links pass, preserving the complete query', () => {
  assert.equal(restaurantUrl(wolt, 'wolt'), wolt);
  assert.equal(restaurantUrl(tenbis, 'tenbis'), tenbis);
  for (const url of [tenbis, 'javascript:alert(1)', 'wolt://test', wolt.replace('wolt.com','wolt.com.example.org'),
    wolt.replace('https:', 'http:'), wolt.replace('wolt.com', 'user@wolt.com'), 'https://wolt.com/redirect']) {
    assert.equal(restaurantUrl(url, 'wolt'), null);
  }
  assert.equal(restaurantUrl(wolt, 'mock'), null);
});

test('failed handoff keeps the result available and shows feedback', async () => {
  const alerts = [], opened = [];
  const { openRestaurantLink } = load('utils/openRestaurantLink', {
    '../services/referrals': { referralTarget: async url => url },
    'react-native': { Alert: { alert: text => alerts.push(text) }, Linking: { openURL: async url => {
      opened.push(url);
      if (url === tenbis) throw Error('No browser');
    } } }, '../i18n/t': { t: key => key },
  });
  assert.equal(await openRestaurantLink(wolt, 'wolt'), true);
  assert.equal(await openRestaurantLink(tenbis, 'tenbis'), false);
  assert.equal(await openRestaurantLink('invalid', 'wolt'), false);
  assert.deepEqual(opened, [wolt, tenbis]);
  assert.deepEqual(alerts, ['match.linkError', 'match.linkError']);
});

test('small result sets never relax budget, cuisine or provider kosher flag', () => {
  const one = { ...deck[0], isKosher: true, priceLevel: 1, cuisine: 'סושי' };
  const rest = deck.map(r => ({ ...r, name: 'not kosher', isKosher: false }));
  const strict = { ...filters, kosherOnly: true, maxPriceLevel: 1, cuisines: ['sushi'] };
  assert.deepEqual(applyFilters([one, ...rest, {...one, priceLevel: 2}], strict), [one]);
  assert.deepEqual(applyFilters(rest, strict), []);
});

test('mood ranks eligible results without mutating input', () => {
  const slow = { ...deck[0], priceLevel: 3, deliveryTime: '45 min' };
  const quick = { ...deck[1], priceLevel: 1, deliveryTime: '10-15 min' };
  const input = [slow, quick];
  assert.equal(applyFilters(input, {...filters, styles:['fast']})[0], quick);
  assert.equal(applyFilters(input, {...filters, styles:['premium']})[0], slow);
  assert.equal(input[0], slow);
});

test('consensus needs everyone, ignores departed voters and snoozed options', () => {
  const users = [{id:'a'}, {id:'b',isOnline:false}];
  const vote = { restaurantId: deck[0].id, vote:'like' };
  const votes = { a:[vote], departed:[{...vote,vote:'dislike'}] };
  assert.equal(findMatch(deck,votes,users,'consensus'),null);
  votes.b = [{...vote, vote:'superlike'}];
  assert.equal(findMatch(deck,votes,users,'consensus').score,4);
  assert.equal(findMatch(deck,votes,users,'consensus',[deck[0].id]),null);
});

function sessionStore(online = false, overrides = {}) {
  const noop = async () => {};
  return load('store/sessionStore', {
    '../i18n/t': { t: key => key },
    '../services/firebase': { isFirebaseConfigured: () => online, getFirebaseUid: () => null },
    '../services/location': { getCurrentLocation: async () => ({}), ensureIsraeliLocation: x => x },
    '../services/restaurants': { fetchAllRestaurants: async () => deck },
    '../services/session': { syncSessionMatched: noop, dismissMatchContinueBrowsing: noop,
      createFirebaseSession: noop, subscribeToSession: () => () => {}, ...overrides },
  }).useSessionStore.getState;
}

test('demo runs from creation through matching, continue and leave, with no duplicate vote', async () => {
  const state = sessionStore();
  state().createSession('me','Sam',{timerDuration:0,requireLobbyReady:false});
  await state().loadRestaurants();
  state().startSwiping();
  assert.equal(state().isTimerRunning,false);
  state().castVote('me',deck[0].id,'like');
  state().castVote('me',deck[0].id,'like');
  assert.equal(state().session.votes.me.length,1);
  assert.equal(state().checkForMatch().restaurant.id,deck[0].id);
  state().approveKeepBrowsing('me');
  assert.equal(state().checkForMatch(),null);
  state().leaveSession();
  assert.equal(state().session,null);
});

test('failed publication never exposes a shareable deck', async () => {
  const state = sessionStore(true, { createFirebaseSession: async () => { throw Error('offline'); } });
  state().createSession('me','Sam');
  await state().loadRestaurants();
  assert.equal(state().loadError,'auth.errorNetwork');
  assert.equal(state().session.restaurants.length,0);
  assert.equal(state().isLoadingRestaurants,false);
});

test('a cancelled load cannot replace the next room or leave a subscription', async () => {
  let finish, subscribed = false;
  const pending = new Promise(resolve => { finish = resolve; });
  const state = sessionStore(true, {
    createFirebaseSession: () => pending, removeUserFromSessionDoc: async () => {},
    subscribeToSession: () => { subscribed = true; },
  });
  state().createSession('me','Sam');
  const first = state().loadRestaurants();
  await new Promise(resolve => setImmediate(resolve));
  state().leaveSession();
  state().createSession('next','Pat');
  finish();
  await first;
  assert.equal(state().session.hostId,'next');
  assert.equal(state().session.restaurants.length,0);
  assert.equal(subscribed,false);
});

test('timer expiry ends the round once even after a long background pause', async () => {
  const state = sessionStore();
  state().createSession('me','Sam',{timerDuration:30,requireLobbyReady:false});
  await state().loadRestaurants();
  state().startSwiping();
  const original = Date.now;
  const start = state().session.timerStartedAt;
  try {
    Date.now = () => start + 90_000;
    state().tickTimer();
    const match = state().matchResult;
    assert.ok(match);
    assert.equal(state().timeRemaining,0);
    assert.equal(state().isTimerRunning,false);
    state().tickTimer();
    assert.equal(state().matchResult,match);
  } finally {
    Date.now = original;
  }
});

test('provider outage cannot silently return a mock deck', async t => {
  const original = global.__DEV__;
  global.__DEV__ = false;
  t.after(() => { global.__DEV__ = original; });
  const fetch = t.mock.method(global, 'fetch', async () => new Response('', { status: 403 }));
  const { fetchAllRestaurants } = load('services/restaurants');
  await assert.rejects(fetchAllRestaurants(0,0), /unavailable/);
  assert.equal(fetch.mock.calls.filter(({arguments:[url]}) => url.includes('wolt.com')).length,1);
});

test('closed venue cannot displace an open alternative, Arabic names stay distinct', async t => {
  const original = global.__DEV__;
  global.__DEV__ = false;
  t.after(() => { global.__DEV__ = original; });
  t.mock.method(global, 'fetch', async url => {
    if (url.includes('wolt.com')) return Response.json({sections:[{name:'venues',items:[{
      venue:{slug:'test',name:'مطعم',online:false,delivers:true},image:{url:'https://example.org/a'},
    }]}]});
    if (url.includes('10bis.co.il')) return Response.json({Data:{restaurantsList:['مطعم','قهوة'].map((restaurantName,i) =>
      ({ restaurantName, restaurantId:i+1, profileImageUrl:'https://example.org/b',isKosher:true }))}});
    return Response.json({status:'ZERO_RESULTS'});
  });
  const result = await load('services/restaurants').fetchAllRestaurants(0,0);
  assert.equal(result.length,2);
  assert.ok(result.every(r => r.source === 'tenbis' && r.isKosher && restaurantUrl(r.externalUrl,r.source)));
});

test('join respects capacity, retries, existing members and closed rounds', async () => {
  const room = { users:[{id:'host'}], hostId:'host', status:'waiting' };
  const updates = [];
  const tx = { get:async () => ({ exists:()=>true, data:()=>room }),
    update:(_,fields) => { room.users = fields.users; updates.push(fields); } };
  const { joinFirebaseSession } = load('services/session', {
    './firebase': { db:{}, isFirebaseConfigured:()=>true },
    'firebase/firestore': { Timestamp:class {}, doc:()=>({}), arrayUnion:id=>[id], runTransaction:(_,fn)=>fn(tx) },
  });
  const join = id => joinFirebaseSession('ABC234',{id});
  assert.equal((await join('second')).users.length,2);
  assert.equal((await join('second')).users.length,2);
  room.status = 'swiping';
  assert.equal(await join('late'),null);
  room.status = 'waiting';
  while (room.users.length < 10) room.users.push({id:String(room.users.length)});
  assert.equal(await join('extra'),null);
  assert.equal(updates.length,1);
});

test('two simultaneous ready updates and votes use server-side array operations', async () => {
  const writes = [];
  const { submitVote, setLobbyReady } = load('services/session', {
    './firebase': {db:{}, isFirebaseConfigured:()=>true},
    'firebase/firestore': { doc:()=>({}), updateDoc:async (_,patch)=>writes.push(patch),
      arrayUnion: add => ({add}), arrayRemove: remove => ({remove}) },
  });
  await Promise.all(['a','b'].flatMap(id => [
    setLobbyReady('ABC234', id, true), submitVote('ABC234', id, {vote:'like'}),
  ]));
  assert.deepEqual(writes, [
    {lobbyReadyIds:{add:'a'}}, {'votes.a':{add:{vote:'like'}}},
    {lobbyReadyIds:{add:'b'}}, {'votes.b':{add:{vote:'like'}}},
  ]);
});

test('publishing preserves the Firestore timestamp and will not overwrite an existing code', async () => {
  const sdk = require('firebase/firestore');
  let saved;
  const tx = { get:async () => ({exists:() => !!saved}), set:(_,data)=>{ saved = data; } };
  const { createFirebaseSession } = load('services/session', {
    './firebase': {db:{}, isFirebaseConfigured:()=>true},
    'firebase/firestore': {...sdk, doc:()=>({}), runTransaction:(_,fn)=>fn(tx)},
  });
  const session = { id:'one', code:'ABC234', users:[{id:'host'}], restaurants:[deck[0]], votes:{} };
  await createFirebaseSession(session,'host');
  assert.ok(saved.createdAt instanceof sdk.FieldValue);
  assert.equal(saved.restaurants.length,1);
  await assert.rejects(createFirebaseSession({...session,id:'two'},'other'), /in use/);
  assert.equal(saved.id,'one');
});

test('quick vote waits for all, ignores former members and resolves ties deterministically', () => {
  const {quickWinner} = load('utils/quickVote');
  const a = {...deck[0],rating:3}, b = {...deck[1],rating:4};
  const users = [{id:'one'}, {id:'two'}];
  const votes = {one:a.id,two:b.id,gone:a.id};
  assert.equal(quickWinner([a,b],users,{one:a.id}),null);
  assert.equal(quickWinner([a,b],users,votes),b);
  assert.equal(quickWinner([a,b],users,{...votes,two:a.id}),a);
  assert.equal(quickWinner([a,{...b,rating:3}],users,votes),a);
});

test('quick match is committed on last vote or departure, late changes cannot replace it',async () => {
  for (const leave of [true,false]) {
    const room = {gameMode:'quick',status:'swiping', users:[{id:'a'},{id:'b'}],hostId:'a',restaurants:deck};
    const tx = {get:async()=>({exists:()=>true,data:()=>room}), update:(_,fields)=>Object.assign(room,fields)};
    const service = load('services/session', {
      './firebase': {db:{}, isFirebaseConfigured:()=>true},
      'firebase/firestore': {...require('firebase/firestore'), doc:()=>({}), runTransaction:(_,fn)=>fn(tx)},
    });
    const vote = (user,index)=>service.setFingerPick('ABC234',user,deck[index].id);
    await assert.rejects(vote('stranger',0));
    await vote('a',0);
    assert.equal(room.status,'swiping');
    if (leave) await service.removeUserFromSessionDoc('ABC234','b');
    else await vote('b',0);
    assert.equal(room.status,'matched');
    await vote('a',1);
    assert.equal(room.matchedRestaurant.id,deck[0].id);
    assert.equal(room.fingerPicks.a,deck[0].id);
  }
});

test('roulette locks a pending spin and prefers remaining options on replay', async () => {
  const state = sessionStore();
  state().createSession('me','Sam',{gameMode:'roulette',timerDuration:0,requireLobbyReady:false});
  await state().loadRestaurants();
  state().startSwiping();
  const pool = deck.slice(0,2);
  const pick = state().spinRoulette(pool);
  assert.equal(state().spinRoulette(pool),null);
  state().confirmRouletteMatch();
  state().approveKeepBrowsing('me');
  assert.notEqual(state().spinRoulette(pool).id,pick.id);
});

test('referrals require consent and iOS permission, fail back to the menu and respect cancel',async t => {
  const key = 'EXPO_PUBLIC_WOLT_REFERRAL_HOST', old = process.env[key];
  t.after(()=>{if(old===undefined) delete process.env[key]; else process.env[key]=old;});
  process.env[key]='track.example';
  let option=0, granted=false, calls=0, link='https://other.example/';
  const {referralTarget} = load('services/referrals',{
    './firebase':{app:{},auth:{currentUser:{}}},
    '../i18n/t':{t:k=>k},
    'react-native':{Platform:{OS:'ios'},Alert:{alert:(_,msg,buttons)=>buttons[option].onPress()}},
    'expo-tracking-transparency':{getTrackingPermissionsAsync:async()=>({status:'undetermined'}),
      requestTrackingPermissionsAsync:async()=>({granted})},
    'firebase/functions':{getFunctions:()=>({}),httpsCallable:()=>async()=>{calls++;return {data:{link}};}},
  });
  const open = ()=>referralTarget(wolt,'wolt','result');
  assert.equal(await open(),null);
  option=1;
  assert.equal(await open(),wolt);
  option=2;
  assert.equal(await open(),wolt);
  assert.equal(calls,0);
  granted=true;
  assert.equal(await open(),wolt);
  link='https://track.example/approved';
  assert.equal(await open(),link);
  assert.equal(calls,2);
});
