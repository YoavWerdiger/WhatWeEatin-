const {initializeApp} = require('firebase-admin/app');
const {getFirestore} = require('firebase-admin/firestore');

async function main() {
  initializeApp();
  const db = getFirestore('default');
  const groups = new Map();
  for await (const row of db.collection('referralSales').stream()) {
    const {provider,placement,platform,currency,status,commission} = row.data();
    const k = [provider,placement,platform,currency,status].join(',');
    const group = groups.get(k) || {n:0,sum:0n};
    const [integer,decimals=''] = commission.replace('-','').split('.');
    group.n++;
    group.sum += BigInt(integer + decimals.padEnd(8,'0')) * (commission.startsWith('-') ? -1n : 1n);
    groups.set(k,group);
  }
  console.log('provider,placement,platform,currency,status,transactions,reported_commission');
  for (const [k,{n,sum}] of groups) {
    const digits = String(sum < 0n ? -sum : sum).padStart(9,'0');
    console.log([k,n,(sum<0n ? '-' : '') + digits.slice(0,-8) + '.' + digits.slice(-8)].join(','));
  }
}
main().catch(()=>{console.error('Check project and application default credentials.');process.exitCode=1;});
