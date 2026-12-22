# PHN Staff — native mobile shell

A thin **Capacitor** wrapper that turns the existing Pho Ha Noi web apps into a real,
installable native app for the App Store / Google Play. It reuses 100% of the web apps —
their content keeps updating live from Fly, so most changes ship **without** a store
resubmission.

- **App name:** PHN Staff
- **Bundle / package ID:** `com.phohanoi.staff`
- **What it wraps:** both web apps, chosen on first open —
  - **Floor Staff** → `https://pho-ha-noi-waitlist.fly.dev/`
  - **Manager / Office** → `https://pho-ha-noi-management.fly.dev/`

## How it works

`www/index.html` is a tiny launcher: a first-run picker that embeds the chosen web app and
keeps a slim top bar with **⇄ Switch** (and **↻ Reload**). The choice is remembered, so the
app opens straight into the last-used surface. On Android the hardware **Back** button at the
app's root returns to the picker instead of exiting. The two Fly domains are whitelisted in
`capacitor.config.json` (`server.allowNavigation`).

## Build a test APK (no accounts needed)

A **debug APK** is self-signed and installs directly on a phone — no Google Play account.

- **In CI (recommended):** run the **"Build Android (PHN Staff)"** workflow from the GitHub
  Actions tab (`.github/workflows/mobile-android.yml`). It builds the APK and uploads it as the
  `phn-staff-debug-apk` artifact. Download it, send it to a phone, enable *Install unknown
  apps*, and open it.
- **Locally** (needs the Android SDK + JDK 21):
  ```bash
  cd mobile
  npm ci
  npx cap sync android
  cd android && ./gradlew assembleDebug
  # → android/app/build/outputs/apk/debug/app-debug.apk
  ```

## Beta-test on Android → Firebase App Distribution (the "TestFlight for Android")

The **"Distribute Android (PHN Staff → Firebase)"** workflow
(`.github/workflows/mobile-android-firebase.yml`, manual) builds an installable APK and
uploads it to **Firebase App Distribution** — testers get an email invite + a link and
install over the air via the *App Tester* app. No Google Play account, no D-U-N-S, no store
review, so this works **before** the Play listing is ready. It's inert until the two
Firebase secrets below exist (until then it just builds the `phn-staff-apk` artifact and
skips the upload).

Signing: if the `ANDROID_KEYSTORE_*` secrets (from the Play section below) are set, it builds
a **release APK** signed with the upload key — matching the eventual Play build. Otherwise it
builds the self-signed **debug APK**, installable today with zero extra setup. Moving a tester
from a debug build to a release/Play-signed build later requires them to uninstall first,
because the signing key changes.

One-time setup:

1. **Firebase project** — create one (free) at <https://console.firebase.google.com>, then
   **Add app → Android** with package name `com.phohanoi.staff`. Copy the **App ID**
   (looks like `1:1234567890:android:abcdef…`).
2. **Service account** — in the linked Google Cloud project, create a service account, give it
   the **Firebase App Distribution Admin** role, and download its JSON key.
3. **Testers** — in App Distribution, add tester emails and/or create a **group** (e.g. `staff`).
4. Set these GitHub repo secrets (Settings → Secrets and variables → Actions):

| Secret | What it is |
| --- | --- |
| `FIREBASE_APP_ID` | the Android App ID from step 1 |
| `FIREBASE_SERVICE_ACCOUNT` | the service-account JSON from step 2 (paste the whole file) |
| `FIREBASE_TESTER_GROUPS` | *(optional)* default tester-group alias(es), comma-separated — can also be passed per-run |

Then run the workflow (optionally filling in release notes / groups / testers). Nothing secret
is committed.

## Build for iOS → TestFlight (needs the Apple Developer account)

iOS can't be built on Windows, so it builds on a **cloud macOS runner**: the
**"Build iOS (PHN Staff → TestFlight)"** workflow (`.github/workflows/mobile-ios.yml`),
triggered manually from the Actions tab. It generates the iOS project fresh
(`npx cap add ios`), signs via an **App Store Connect API key** (Xcode auto-creates the
cert + profile with `-allowProvisioningUpdates`), and uploads to TestFlight with Fastlane
(`fastlane/Fastfile`, lane `beta`).

> **Capacitor 9 is required for iOS 27.** iOS 27 enforces the **UIScene** app lifecycle;
> Capacitor ≤ 8.4 still uses the legacy `UIApplicationDelegate` window lifecycle, so an app
> built against the iOS 27 SDK **crashes instantly on launch** (before any web content loads)
> on an iOS 27 device. Capacitor 8.5 adopted UIScene and Capacitor 9 requires **Xcode 27 +
> an iOS 16.0 deployment target** — which is why `package.json` pins `@capacitor/* ^9`, the
> workflow builds on the `xcode-27` runner with **Node 24** (the Cap 9 CLI needs Node ≥ 24),
> and sets the deployment target to **16.0**. Don't downgrade below Capacitor 9 while shipping
> to iOS 27.

Four GitHub repo secrets are required (Settings → Secrets and variables → Actions):

| Secret | What it is | Where to get it |
| --- | --- | --- |
| `ASC_KEY_ID` | App Store Connect API key — Key ID | App Store Connect → Users and Access → Integrations → App Store Connect API |
| `ASC_ISSUER_ID` | API key — Issuer ID | same page (shown above the key list) |
| `ASC_KEY_P8_B64` | base64 of the downloaded `AuthKey_XXXX.p8` | `base64 -w0 AuthKey_XXXX.p8` (one line) |
| `APPLE_TEAM_ID` | 10-char Developer Team ID | developer.apple.com → Membership details |

Nothing secret is committed — the `.p8` is decoded to a temp file at build time and deleted
after. The first iOS run also registers the App ID and creates the App Store Connect app
record automatically (Fastlane `produce`).

## Release to Google Play (needs the Play Developer account)

The **"Release Android (PHN Staff → Play)"** workflow (`.github/workflows/mobile-android-release.yml`,
manual) builds a **signed release AAB** and uploads it to the Play **Internal testing** track.
It's inert until the secrets below exist (until then it just builds an unsigned AAB artifact
and skips the upload). The versionCode auto-increments from the GitHub run number.

One-time setup:

1. **Upload keystore** — generate it once and keep the passwords safe:
   ```
   keytool -genkeypair -v -keystore upload.jks -alias phn-upload \
     -keyalg RSA -keysize 2048 -validity 10000
   ```
   Then base64 it: `base64 -w0 upload.jks` (one line).
2. **Play Console** — create the app (package `com.phohanoi.staff`), enroll in **Play App
   Signing**, and create a **service account** (Google Cloud → grant it on Play Console →
   Users & permissions) and download its JSON key — this lets CI upload automatically.
3. Set these GitHub repo secrets (Settings → Secrets and variables → Actions):

| Secret | What it is |
| --- | --- |
| `ANDROID_KEYSTORE_B64` | base64 of `upload.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore (store) password |
| `ANDROID_KEY_ALIAS` | key alias (e.g. `phn-upload`) |
| `ANDROID_KEY_PASSWORD` | key password |
| `ANDROID_PLAY_SERVICE_ACCOUNT_JSON` | the Play service-account JSON (paste the whole file) |

Nothing secret is committed — the keystore is decoded to a temp file at build time, and
`*.jks` / service-account JSON are git-ignored. Google Play re-signs with the managed app
signing key, so the upload keystore is only your *upload* key.

## Roadmap

1. **Shell + picker, Android debug APK** — ✅ done (builds green in CI).
2. **iOS via a cloud macOS runner → TestFlight** — ✅ done (signed via fastlane match).
3. **Firebase App Distribution (Android beta, TestFlight-equivalent)** — ✅ pipeline scaffolded;
   needs a free Firebase project + the two `FIREBASE_*` secrets above. Works without a Play account.
4. **Google Play release (signed AAB → internal track)** — ✅ pipeline scaffolded; needs the
   Play **Organization** Developer account + the `ANDROID_*` secrets above, then promote
   internal → production for the public listing.
5. **Native push (FCM)** — ✅ pipeline + app + server scaffolded (see below); needs the
   Firebase config files + one Fly secret to light up. **native barcode scanner**
   and **biometric unlock** (also helps pass Apple review 4.2 "minimum functionality").

## Native push (ring the app when it's backgrounded)

The console already sends an OS call-ring over **Web Push**, which works in the installed
**PWA** but NOT inside this native WebView. So the native app registers a **Firebase Cloud
Messaging (FCM)** token instead; FCM reaches **both** Android (directly) and iOS (via an
APNs key uploaded to Firebase), and the server rings both web + native on every call.

How it flows: the Capacitor shell (`mobile/www/index.html`) gets the FCM token and relays
it into the console iframe; the console registers it against the signed-in user
(`POST /push/native/register`). On a call, `routes/call.js` fans out to `lib/nativepush.js`
(FCM HTTP v1, signed with a service-account JWT — no new server dependency). Tapping the
notification relays the incoming-call back into the console, which shows the normal answer
banner. All best-effort: with nothing configured it's a silent no-op.

> **The FCM plugin is opt-in at build time.** `@capacitor-firebase/messaging` is deliberately
> NOT a default dependency in `package.json`. Each mobile workflow installs it only when that
> platform's push config secret is present (`IOS_GOOGLE_SERVICE_INFO_B64` for iOS,
> `ANDROID_GOOGLE_SERVICES_JSON` for Android), *before* `cap sync`. This is required, not
> cosmetic: the plugin's iOS `load()` calls `FirebaseApp.configure()` at launch, which
> **throws and crashes the app on startup** if `GoogleService-Info.plist` isn't bundled. So a
> build without the secret must carry no Firebase code at all. (Android tolerates the missing
> config, but it's kept symmetric.)

**To turn it on:**

1. In the **phn-staff** Firebase project, add an **Android app** (`com.phohanoi.staff`) and
   an **iOS app** (`com.phohanoi.staff`); download `google-services.json` and
   `GoogleService-Info.plist`. For iOS, also upload an **APNs auth key** (.p8) under
   Project settings → Cloud Messaging.
2. Generate a Firebase **service-account** key (Project settings → Service accounts →
   Generate new private key) for the server to send with.
3. Set the secrets (none are ever committed):
   - **Fly (management app):** `FCM_SERVICE_ACCOUNT_B64` = base64 of the service-account JSON.
   - **GitHub repo:** `ANDROID_GOOGLE_SERVICES_JSON` = base64 of `google-services.json`;
     `IOS_GOOGLE_SERVICE_INFO_B64` = base64 of `GoogleService-Info.plist` (iOS only).
4. **iOS only, one-time on the Apple side:** enable the **Push Notifications** capability on
   the App ID, then re-run `fastlane match` so the profile carries the push entitlement.
5. Rebuild the app (Firebase/Play/iOS workflow) and redeploy the management app. Android
   lights up with just steps 1–3 + a rebuild; iOS additionally needs step 4.

> A debug build and a release/Play build sign with different keys, so a tester moving from
> one to the other must uninstall first (their FCM token re-registers on next launch).

## Notes

- `android/` is committed; the **iOS project is generated in CI and git-ignored** (regenerated
  from `capacitor.config.json` each build, which sidesteps generating Xcode files on Windows).
  Build outputs and the synced web-asset copies are git-ignored too (regenerated by `cap sync`).
- iOS cannot be built on Windows — it builds on a macOS CI runner.
