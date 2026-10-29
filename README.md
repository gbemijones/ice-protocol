# The Ice Protocol

Real-time call copilot for macOS. It listens to the other side ("Them", system audio) and to you ("You", mic), detects questions, and streams answers grounded in your CV into an overlay that screen share does not capture.

Status: **milestone 3**. Live answers, links as evidence, screenshot solving, post-call notes, and a macOS build.

## Run

```bash
cp .env.example .env    # add MAIN_VITE_ANTHROPIC_API_KEY and MAIN_VITE_DEEPGRAM_API_KEY
npm install
npm run build && npx electron .
```

`npm run dev` also works (hot reload). Tests: `npm test`. Types: `npm run typecheck`.

**Interview simulator:** `npm run build && npm run sim` plays a 4-question interview through the speakers with two voices, presses the switch the instant each speaker stops (worst case), and checks that every answer used only its own question and every sentence got the right label. It plays audio out loud and takes about 90 s. Run it after any change to transcription or the switch.

## Install as an app

```bash
sh scripts/setup-signing.sh   # once: local code-signing certificate in .signing/ (git-ignored)
npm run install:mac           # build, sign, copy to /Applications
npm run dist:mac              # same build as a .dmg in dist/
```

- macOS ties Microphone and Screen Recording permissions to the signing certificate. The local certificate is the same for every build, so you grant permissions once. It lives in a private keychain file, not your login keychain, and no system trust settings change.
- The app runs from the ❄ menu-bar icon (it has no Dock icon). The Desktop shortcut opens it.
- **The build contains your API keys** (read from `.env` at build time). Don't share the app or the `.dmg`.

## Permissions (macOS)

- **Screen & System Audio Recording**: needed for "Them". In a dev run, macOS checks the app that launched Electron (Terminal, VS Code, Claude), so grant it there. Restart after granting.
- **Microphone**: for "You".
- On macOS below 14.2 the app forces Chromium's ScreenCaptureKit loopback path. Electron 39+ defaults to CoreAudio Tap, which does not exist there, so the "Them" track arrives `ended`. Verified on macOS 13.7.8 with Electron 45.0.0, which is pinned.

## Hotkeys

| Keys | Action |
|---|---|
| ⌘⇧H | Hide / show overlay |
| ⌘⇧L | Start / stop listening |
| ⌘⇧↩ | Manual: switch between listening and your turn (answers when switching to your turn). Automatic: answer the last question now |
| ⌘⇧S | Screenshot the screen and solve it |
| ⌘⇧Q | Quit |

## Using it on a call

1. Fill in **Setup**: upload your CV (PDF or text), add any extra accomplishments, add **links** (portfolio, LinkedIn, GitHub), and add instructions such as the role and company. Each link is opened in a hidden window and its text is used as evidence, like the CV. Pages behind a login come back nearly empty; paste their text into Extra accomplishments instead.
2. Join the call. When a Zoom, Meet, Teams or Webex window opens, a banner offers **Start listening**. Or press ⌘⇧L.
3. **Manual switch (default).** While they talk, the big button says *Listening to them*. When they finish asking, press **⌘⇧↩** (or the button, or **Answer now** on the phone). The app answers everything they said since the last switch, and labels what you say next as **You**. Press ⌘⇧↩ again for the next question. Labels come from the switch, not from the audio, so a mic that also hears the speakers can't mix the two of you up. *Automatic* mode (Setup › Mode) works out who is talking from the two audio channels instead and needs headphones.
   The key points and an answer stream in. ⚠ marks a detail your CV doesn't support, so adjust it before you say it.
4. If they keep talking within 3 s, the answer is regenerated for the full question. The timer shows how long it took from the end of the question to the first answer text.
5. In a coding round, press ⌘⇧S. The overlay turns invisible for the capture, and the approach, code and complexity stream in.
6. Press **End call** for notes: a summary, each question with a verdict on how you answered, what to improve, and next steps. With **Save sessions** on, they are saved with the transcript as Markdown (**Open sessions folder**). **Delete** removes a saved session.

## Phone view

Click 📱 in the overlay and scan the QR code with your phone (same Wi-Fi). Answers, the latest transcript lines and an **Answer now** button appear on the phone. Once the phone connects, press **📱 Go live on phone** in the overlay to take the overlay off your Mac's screen, so an entire-screen share or recording can't show it. The phone's **🖥 Show on desktop** / **Hide from desktop** switch moves it back and forth (⌘⇧H and the menu-bar ❄ work too). Nothing moves it on its own: a phone that locks or reconnects never puts the overlay back on screen. Start and pause listening with ⌘⇧L; the phone says *Not listening* while the Mac isn't capturing.

- The link holds a random token that changes each time the app starts. Without it the server answers 404. Anyone with the link on your network can read the transcript, so keep it private.
- The first time, macOS may ask whether to accept incoming connections. Allow it, or the phone can't connect.
- The phone follows the same rule as the overlay: only the latest answer shows, and a cancelled answer's text never appears.

## Screen-share results

`setContentProtection` hides the overlay from macOS `screencapture`, but ScreenCaptureKit, which Zoom, Chrome and Electron use, still captures it on macOS 13.7.8 (measured: 1996/2000 test pixels). The app can't change what another app's entire-screen capture includes.

| Share type | Overlay visible to others? | What to do |
|---|---|---|
| Entire screen | **Yes** (tested) | Use the phone view and press **Go live on phone** before sharing |
| A single window or tab | No: the overlay isn't a tab or window you can pick | Safe |

## Milestone 1 test

1. Start a Zoom or Meet call (or play a YouTube interview).
2. Press **Start listening**. Both meters should move, and the remote speaker should appear as **Them**.
3. Use headphones. On speakers the mic also hears the other side, so their words show up under **You** too.
4. Share your screen in the call. The overlay must not appear in the share. Record the result per app.

## Layout

- `src/main/index.ts`: window, hotkeys, loopback handler, IPC
- `src/main/deepgram.ts`: 2-channel Deepgram stream (keys stay in main)
- `src/main/claude.ts`: answers, screenshot solve, CV extraction, call notes
- `src/renderer/audio.ts`: capture, AudioWorklet, levels
- `src/renderer/answerer.ts`: when to answer, and the 3-second merge-and-regenerate rule (`answerer.test.mts`)
