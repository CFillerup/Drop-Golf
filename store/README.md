# Publishing Drop-Golf on Google Play

The Play Store version is a **Trusted Web Activity (TWA)**: a small Android app that opens
https://www.drop-golf.com full screen in Chrome, with no browser bar. The game itself still
comes from the website, so pushing to GitHub updates the Play Store version too. You only
upload a new Android package to change the app's name, icon or Android settings.

This folder is not deployed (only `site/` is). It holds the store artwork:

| File | Use in Play Console |
|---|---|
| `app-icon-512.png` | App icon (512×512) |
| `feature-graphic-1024x500.png` | Feature graphic (1024×500) |
| `screenshots/1-build.png` … `4-collection.png` | Phone screenshots (1080×1920) |

---

## 1. Google Play developer account

1. Sign up at https://play.google.com/console. There's a one-time US$25 fee and an identity check.
2. **New personal accounts** must run a **closed test with at least 12 testers for 14 days in
   a row** before the app can be published to everyone. Line up testers early (friends with
   Android phones and a Google account).

## 2. Build the Android package with PWABuilder

1. Go to https://www.pwabuilder.com, enter `https://www.drop-golf.com`, and start.
2. Choose **Package for stores → Android → Generate package**, and open **All settings**:
   - **Package ID:** `com.drop_golf.www.twa` (PWABuilder's default for this site; it can never
     change after the first upload)
   - **App name:** `Drop-Golf: Daily Hole` · **Short name:** `Drop-Golf`
   - **Host:** `www.drop-golf.com` · **Start URL:** `/`
   - **Display mode:** Standalone
   - **Notification delegation: off** (the game sends no notifications, and leaving it on
     adds a notification permission)
   - **Location delegation: off**
   - **Signing key:** let PWABuilder create a new one.
3. Download the zip. It contains:
   - the `.aab` file to upload to Play
   - **`signing.keystore` and its passwords: back these up somewhere safe.** You need the
     same key for every future update of the app. If you lose it, you can't update it.
   - `assetlinks.json`

## 3. Prove you own the website (Digital Asset Links)

Without this step the app shows a browser address bar across the top.

1. Done: the file is in the repo at **`site/well-known/assetlinks.json`** (no dot in the folder name, in case
   Azure skips dot folders). `site/staticwebapp.config.json` serves it at `/.well-known/assetlinks.json`,
   the address Android checks.
2. After you upload to Play (step 4), Google re-signs the app with its own key. In Play Console
   open **Test and release → App integrity → App signing** and copy the **SHA-256 certificate
   fingerprint** of the **app signing key**. Add it to `site/well-known/assetlinks.json`, so it
   lists both fingerprints:

   ```json
   [{
     "relation": ["delegate_permission/common.handle_all_urls"],
     "target": {
       "namespace": "android_app",
       "package_name": "com.drop_golf.www.twa",
       "sha256_cert_fingerprints": [
         "AA:BB:...  (from PWABuilder: your upload key)",
         "CC:DD:...  (from Play Console: the app signing key)"
       ]
     }
   }]
   ```
3. Push, wait for the deploy, then open
   https://www.drop-golf.com/.well-known/assetlinks.json in a browser. It should show the file.
   You can also check it with Google's tester:
   https://developers.google.com/digital-asset-links/tools/generator

## 4. Create the app in Play Console

**Create app:** name `Drop-Golf: Daily Hole`, type **Game**, **Free**, then the declarations.

**Store listing** (Grow users → Store presence → Main store listing):

- **Short description** (max 80 characters):

  > A new physics golf puzzle every day. Build the course, drop the ball, sink it.

- **Full description:**

  > Drop-Golf is a daily physics puzzle. Every day there's a new hole, the same for everyone.
  >
  > Build the course with ramps, curves, bumpers, springs, fans, portals, spinners, gravity
  > wells and more, then drop the ball from the top and get it into the cup in as few strokes
  > as you can. If you miss, your pieces stay where they are: adjust, and drop again.
  >
  > • A new hole every day at midnight, and every past hole in the archive
  > • Purple bars split each course into three sections. Find the gap to keep going.
  > • A preview line shows where your next drop will start, or turn on hard mode to play without it
  > • A hidden bonus star on every hole. Collect stars to unlock new balls.
  > • Achievements, streaks and your score history
  > • Share your result with a replay link so friends can watch the drop that sank it
  > • Light and dark themes, sound and vibration
  > • Works offline. No account, no ads, no tracking.

- **Graphics:** app icon, feature graphic and phone screenshots from this folder.
- **Category:** Games → **Puzzle**. Contact email: required, and shown publicly on the listing.

**App content** (Policy → App content):

- **Privacy policy:** `https://www.drop-golf.com/privacy.html`
- **Ads:** No, the app doesn't contain ads.
- **App access:** All functionality is available without special access.
- **Content rating:** fill in the questionnaire (no violence, no user-generated content
  shared in the app, no purchases). It should come out as Everyone / PEGI 3.
- **Target audience:** choosing ages **13 and over** keeps things simple. If you include
  under-13s, the app also falls under Google's **Families policy**, which adds requirements
  and a review.
- **Data safety:** the app **doesn't collect or share any user data**. Progress is stored
  only on the device, and Play counts data that never leaves the device as not collected.
- **Government apps / financial features / health:** No.

## 5. Test, then publish

1. **Test and release → Testing → Closed testing:** create a track, upload the `.aab`, add
   your testers' email addresses (at least 12), and roll it out. Testers join through the
   opt-in link Play gives you.
2. After 14 days with at least 12 testers opted in, apply for production access in Play
   Console (it asks a few questions about the test).
3. When it's approved: **Production → Create new release**, use the same `.aab` (or a newer
   one), and send it for review. The first review usually takes a few days.

## Later updates

- **Game changes:** push to GitHub as usual. Players get them the next time they open the app.
- **Android changes** (name, icon, package settings): build a new package in PWABuilder with
  the **same signing key** and a higher version code, then upload it as a new release.
