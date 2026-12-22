const {subscription} = require('./referral');
async function main() {
  const body = subscription(process.env);
  if (!process.argv.includes('--apply')) {
    body.receivers[0].receiverBody = body.receivers[0].receiverBody.replace(process.env.TD_SECRET,'REDACTED');
    console.log(JSON.stringify(body,null,2));
    return;
  }
  if (!/^[a-f0-9]{40}$/i.test(process.env.TD_TOKEN || '')) throw Error();
  const response = await fetch('https://api.tradedoubler.com/1.0/conversions/subscriptions.json?token=' + process.env.TD_TOKEN,
    {method:'POST',redirect:'error',headers:{'content-type':'application/json; charset=utf-8'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  if (response.status !== 201) throw Error();
  console.log('Subscription ID:',(await response.json()).subscriptionId);
}
main().catch(()=>{console.error('Check configuration and existing subscriptions before retrying.');process.exitCode=1;});
