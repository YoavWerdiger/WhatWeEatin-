# Israel partner launch

Attribution is off by default. This repo has no partner credentials. An issued URL does not establish that anyone clicked, ordered or paid. This code does not initiate payouts.

## Commercial approval

1. Start from [Wolt Israel affiliates](https://explore.wolt.com/en/isr/affiliates). Follow the official publisher signup link to Tradedoubler. Confirm the live environment before submitting bank or tax information. Complete publisher verification, register and verify your property and apply for Wolt under advertisers. Request a dedicated site ID for the app. Confirm mobile placement approval, eligible Israeli orders, new vs returning users, rates, attribution window, refunds, payout threshold and payment schedule in writing.
2. Request a campaign-generated restaurant deep link, EPI passthrough and a test transaction. Check [mobile attribution](https://dev.tradedoubler.com/mobile/publisher/) for the installed-app case. The localized page alone does not establish campaign eligibility. [Wolt marketing contact](https://explore.wolt.com/en/isr/contact) is marketing.israel@wolt.com.
3. For [10bis](https://www.10bis.co.il/next/en/sitemap/) ask service@10bis.co.il to route the message to business development. No public publisher onboarding was verified. Obtain a commercial contract, approved redirect domain, restaurant deep link syntax, sub-ID, reconciliation format and a test order. Only outbound template support exists today. Adapt the receiver to the signed specification or reconcile via the partner dashboard before enabling. A personal referral code is unsuitable.

### Wolt email draft

Subject — WhatWeEatin mobile publisher partnership in Israel

Hello Wolt Israel, our app helps groups choose a restaurant together, then opens its menu. Can you confirm whether the Tradedoubler program covers Israeli iOS and Android traffic including installed-app handoff? Please share the correct program, approved placements and deep-link template with EPI, eligible customer types, payout terms, brand and menu data permissions, and a sandbox conversion and reversal procedure.

### טיוטה לתן ביס

נושא — שיתוף פעולה על הזמנות מ־WhatWeEatin

שלום, נשמח שתעבירו לצוות הפיתוח העסקי. האפליקציה שלנו עוזרת לקבוצות לבחור מסעדה ומפנה את המשתמש לתפריט להזמנה. האם יש מסלול עמלה על הזמנות בישראל מאפליקציות iOS ואנדרואיד? נשמח לקבל תנאי זכאות ותשלום, אישור לשימוש בנתוני מסעדות, קישור ישיר עם מזהה הפניה, מפרט מאובטח לדיווח על רכישות וביטולים ואפשרות לבדיקת הזמנה בסביבת ניסוי.

## Staging checklist

- Use Node 22. Run `npm --prefix functions ci` and `npm --prefix functions test`. Use a separate Firebase staging project with Functions billing enabled, authentication, and the named Firestore database `default`. Verify client access is denied to referralIssues, referralLimits, referralSales and its changes subcollections. The existing demo session rules are permissive and need separate hardening before a public launch.
- Copy functions/.env.example to functions/.env locally. Set TD_PROGRAM and TD_SITE to the approved numeric IDs. WOLT_HOST must be the exact Tradedoubler subdomain. WOLT_TEMPLATE requires the approved HTTPS URL containing p and a matching these IDs, epi={epi} and url={url}. Keep other approved static fields. TENBIS_TEMPLATE accepts an approved HTTPS template with whole query values {epi} and {url} on TENBIS_HOST. Do not invent query parameters. Menus outside the supported formats stay direct. Enable one provider at a time only in staging after approval.
- Store a fresh random 32-byte hex TD_SECRET in a password manager. Set it through the prompt in `firebase functions:secrets:set TD_SECRET --project PROJECT_ID`. Deploy with `firebase deploy --only functions:referrals --project PROJECT_ID`. Configure Firestore TTL policies on expiresAt for referralIssues (180 days) and referralLimits (one hour). Define a separate accounting retention period for sales and changes.
- Follow the [publisher conversions API](https://dev.tradedoubler.com/conversions/publisher/). In an isolated admin shell supply TD_PROGRAM, TD_SITE, TD_RECEIVER (the deployed HTTPS woltConversion URL), TD_SECRET and the CONVERSIONS token TD_TOKEN through a secure environment. Keep TD_TOKEN out of Firebase and the mobile app. Run `npm --prefix functions run subscribe` to inspect the redacted configuration. Check for an existing subscription before running `npm --prefix functions run subscribe -- --apply` once. Limit access to the subscription configuration. Its JSON body contains a shared secret. Disable request-body logging and rotate the secret in both places together.
- Configure only EXPO_PUBLIC_WOLT_REFERRAL_HOST or EXPO_PUBLIC_TENBIS_REFERRAL_HOST in the mobile build, matching the server host exactly. Rebuild the native client. Review privacy disclosures and [Apple tracking permission](https://developer.apple.com/app-store/user-privacy-and-data-use/). Validate cancel, direct, permission denial, timeout and consent on both devices. No advertising identifier is read.
- Test with provider approval across app installed and browser only. Verify the menu, EPI round trip, POST content type, field names, sales event type 5, currency and commission. Repeat a callback, send an older update, then reverse the sale. An unknown EPI or invalid payload returns 422, a conflict returns 409. Investigate failed deliveries in the dashboard. Do not assume the network retries.
- Run `npm --prefix functions run report` with read-only application default credentials and GOOGLE_CLOUD_PROJECT set. Totals use the latest event per transaction by status and currency. Reconcile against network statements and actual bank deposits. Paid indicates the provider's payment stage. Deleted, invalid and pending amounts must stay separate from approved earnings.
- Repeat with production identifiers only after signed approval and end-to-end validation. To stop issuing links set the provider's ENABLED flag to false and redeploy functions. Leave the callback active for outstanding transactions. Remove the public host on the next mobile build to suppress the prompt.
