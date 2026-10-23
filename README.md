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

## Install as an app

```bash
npm run dist:mac    # → dist/The Ice Protocol-0.1.0.dmg (Intel x64)
```

- **The build contains your API keys** (read from `.env` at build time). Don't share the `.dmg`.
- It is unsigned. The first time, right-click the app, choose **Open**, then confirm.
- The installed app asks for its own Screen Recording and Microphone permission. Grant both, then reopen it.

## Permissions (macOS)

- **Screen & System Audio Recording**: needed for "Them". In a dev run, macOS checks the app that launched Electron (Terminal, VS Code, Claude), so grant it there. Restart after granting.
- **Microphone**: for "You".
- On macOS below 14.2 the app forces Chromium's ScreenCaptureKit loopback path. Electron 39+ defaults to CoreAudio Tap, which does not exist there, so the "Them" track arrives `ended`. Verified on macOS 13.7.8 with Electron 45.0.0, which is pinned.

## Hotkeys

| Keys | Action |
|---|---|
| ⌘⇧H | Hide / show overlay |
| ⌘⇧L | Start / stop listening |
| ⌘⇧↩ | Answer the last question now |
| ⌘⇧S | Screenshot the screen and solve it |
| ⌘⇧Q | Quit |

## Using it on a call

1. Fill in **Setup**: upload your CV (PDF or text), add any extra accomplishments, add **links** (portfolio, LinkedIn, GitHub), and add instructions such as the role and company. Each link is opened in a hidden window and its text is used as evidence, like the CV. Pages behind a login come back nearly empty; paste their text into Extra accomplishments instead.
2. Join the call. When a Zoom, Meet, Teams or Webex window opens, a banner offers **Start listening**. Or press ⌘⇧L.
3. When they ask a question, the key points and an answer stream in. ⚠ marks a detail your CV doesn't support, so adjust it before you say it.
4. If they keep talking within 3 s, the answer is regenerated for the full question. The timer shows how long it took from the end of the question to the first answer text.
5. In a coding round, press ⌘⇧S. The overlay turns invisible for the capture, and the approach, code and complexity stream in.
6. Press **End call** for notes: a summary, each question with a verdict on how you answered, what to improve, and next steps. With **Save sessions** on, they are saved with the transcript as Markdown (**Open sessions folder**). **Delete** removes a saved session.

## Screen-share check

`setContentProtection` hides the overlay from macOS `screencapture`, but Electron's own capture API still sees it (measured: 1996/2000 test pixels captured). Check each app you use, and keep this table current:

| App | Share type | Overlay hidden? |
|---|---|---|
| Zoom | Entire screen | ? |
| Zoom | Window | ? |
| Google Meet (Chrome) | Entire screen | ? |
| Microsoft Teams | Entire screen | ? |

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
