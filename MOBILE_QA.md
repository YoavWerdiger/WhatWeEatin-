# Mobile QA and referral audit

## Verification

- Run `npm ci`, `npm run typecheck` and `npm test` with Node 22.13+.
- Export both mobile bundles with `npx expo export --platform ios --platform android`. A bundle export checks JavaScript, assets and Metro resolution. It does not sign a native app.
- Inspected the home, sign-in, create and join views in Expo Go on the iPhone Air simulator. Without Firebase, the solo flow opens with a demo disclosure. With Firebase configured, the home screen offers create and join.
- Automated checks cover localized invite parsing, URL validation, failure feedback, filtering, consensus, timer expiry, duplicate votes, cancellation, publication, concurrent array operations and room capacity. Firebase and delivery endpoints are simulated. No live orders or affiliate clicks were generated.

## Delivery and monetization

| Surface | Current behavior | Evidence still needed |
| --- | --- | --- |
| Wolt and 10bis | The app builds direct HTTPS menu links. The OS chooses app or browser. The validator preserves the original query string. | Verify the exact restaurant on physical iOS and Android devices, both with and without each provider app installed. |
| Affiliate attribution | No partner identifier, approved tracking template, conversion callback or payout reconciliation was found in this branch. | Obtain each provider's approved integration, attribution window and test environment. A personal referral code is unsuitable as a commercial integration. See [Wolt Israel referral terms](https://explore.wolt.com/en/isr/legal/referral-program-terms). |
| History | A successful OS handoff from a match records a local timestamp. The profile counts matches with a successful handoff. | A purchase requires independent provider confirmation. Old tap flags cannot establish that a link opened. |
| AdMob | Development placeholder only. No native ad SDK is installed. | Check native test ads and consent handling before enabling production units. |

If a provider supplies an affiliate program, test a partner-approved sandbox link, redirects, app handoff, attribution, duplicate callbacks and refunds. Keep signing credentials on a server. Avoid putting names, room codes or coordinates into tracking parameters. No attribution service or third-party analytics was enabled here.

## Remaining release checks

1. Review Firestore access before exposing real rooms. The checked-in rules allow public session reads, creation and updates. Any authenticated user can delete a room. Deployed rules were not inspected or changed. Validate membership and host permissions in the emulator before deploying revised rules.
2. Connect two physical devices to an isolated Firebase project. Join at the same time, toggle readiness, vote quickly, leave mid-round, reconnect and repeat across swipe, roulette and finger modes. Check identical outcomes and cleanup on both devices.
3. Check VoiceOver, TalkBack, large text, Hebrew and Arabic layout, reduced motion and a narrow keyboard. Verify location-denied messaging. Provider kosher metadata is not independent certification.
4. Profile cold start, first card, frame drops and memory after repeated rounds on a lower-end Android device. Compare the same list of photos and same network conditions before and after. No device performance percentages were measured.
