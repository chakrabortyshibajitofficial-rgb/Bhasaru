====================================================
BHASARU · ভাষারু — NETLIFY DROP -> WEBINTOAPP GUIDE
Founder: Shibajit Chakraborty (শিবাজীৎ চক্রবর্ত্তী)
====================================================

1) FIRST-TIME DEPLOY (EXACTLY LIKE "EVERY PENNY COUNT")
   a. Unzip bhasaru-app-netlify.zip — OR upload this entire folder (must contain index.html at top level)
      directly to Netlify Drop: https://app.netlify.com/drop
   b. Copy your live Netlify URL (e.g., https://bhasaru-app.netlify.app).
   c. Go to https://www.webintoapp.com -> New App:
      - Paste your live Netlify URL
      - App Name: Bhasaru (ভাষারু)
      - Package Name: com.sjc.bhasaru
      - Upload icon: assets/icon-512.png
      - Download your Android APK and share it!

2) HOW UPDATES WORK ON STUDENTS' PHONES (VERY IMPORTANT)
   - Whenever you add new stories, new chapters, edit typos, add Founder Notes 4 & 5,
     or add new English-only Competitive topics:
       * Edit/add the JSON file inside data/story/ or data/comp_english/
       * Register it in data/catalog.json AND bump "contentVersion" (e.g. "1.0.0" -> "1.1.0")
       * Drop the updated folder onto your EXISTING Netlify site (Deploys tab -> drag & drop).
   - Students do NOT need to reinstall the APK!
     The included _headers file and cache-busting fetch (?v=timestamp, cache:'no-store')
     ensure the WebView checks Netlify for fresh JSON every time the app opens
     (or when the student taps "Check for Updates" inside the Founder tab).
   - Offline safety: The last fetched JSON is cached in localStorage, so learners on
     weak/no network keep studying seamlessly and auto-sync next time they are online.
   - Student progress (streak, XP, daily study timer, learned words) stays completely safe
     in localStorage (bhasaru_state_v1) across content updates.
   - Only rebuild the APK in WebIntoApp if you change: app icon, app name, splash screen,
     package ID, or Android permissions.

3) ADDING NEW CONTENT LATER
   - Story Chapter 6+: Create data/story/ch06.json matching ch05.json format,
     add entry to data/catalog.json -> stories[0].chapters, bump contentVersion.
   - Founder Notes 4 & 5: Fill "en" and "bn" inside data/founder_notes.json (blank slots
     are skipped automatically).
   - New Comp. English Topic (e.g., Synonyms & Antonyms): Create data/comp_english/ch03_syn.json
     matching ch01_ows.json format, flip unlocked:true in data/catalog.json, bump contentVersion.

4) OPTIONAL: REAL-TIME NO-ZIP UPDATES WITH FIREBASE
   If you later want instant edits without dropping a zip on Netlify (plus Google Sign-In
   and per-student daily usage dashboards), store the JSON docs in Cloud Firestore
   (same Firebase workflow as Every penny count) and add a Firestore listener in app.js.
