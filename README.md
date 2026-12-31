# VisualHandGH — Bidirectional ASL Communication Hub

**VisualHandGH** is a Deaf-first, accessible, bidirectional American Sign Language (ASL) web application built with **Python (Flask)**, **Bootstrap 5.3**, **Vanilla ES6 JavaScript**, the **Sign-Speak v1 REST & WebRTC APIs**, and **Khaya AI v1** for hearing people who speak **Asante Twi, Fante, Ga or Ewe**.

It bridges communication barriers across three real-world settings — with **no database or login wall** (all personalization and transcripts are stored locally in `localStorage`):

1. **Everyday 1-on-1 Conversations (`Side-by-Side`):** Real-time shared-device communication with automatic microphone echo-prevention (mutes the outgoing WebRTC mic track + sends `asr.mute` while TTS plays, re-enabling after a 400 ms cooldown). Earlier captions stay on screen, and a label shows when speech is playing.
2. **Live Zoom / Microsoft Teams Meetings (`Meeting Bridge`):** Captures remote meeting audio via `getDisplayMedia` (or VB-Cable / BlackHole), renders live captions + a floating **Picture-in-Picture (`PiP`)** signing avatar, keeps your signing **private** until you choose otherwise, and routes spoken questions through `setSinkId()` to speakers or a virtual microphone.
3. **Hybrid Sign-to-AI Assistant (`Gemini`, `ChatGPT`, `Claude`):** Accumulates multi-sentence signed questions (`slr.transcript.done`) inside an editable question box (nothing is sent or spoken by itself), sends concise ASL-friendly prompts via server-side `/api/ai/chat` with automatic live `slg.3` avatar signing, OR launches externally with **zero extra API keys**.

### Five more types of conversation

They are under **More** beside the three tabs, and **More modes** on the Dashboard opens the same menu. They use the same three screens, so there is still one camera and one avatar frame per screen. All of them work in Demo Mode without credits.

| Mode | What it is for | Good to know |
|---|---|---|
| **Two screens** | Your partner scans a QR code and uses their own phone, without an account | See below |
| **Services desk** | Ready phrases for hospital, bank, police, shop and transport. A card with your own notes, and **Show large** to turn the screen towards someone | The notes stay in this browser. In an emergency, tap a phrase: it is shown large and spoken by the browser's own voice |
| **Practice** | A pretend job interview, doctor's visit or other talk with an AI, which then gives tips about your English | Always English. The AI sees only text, never your signing. Needs an AI key |
| **Phone call** | A call on speaker beside this computer: captions, signing and your spoken answers | Starts with an introduction you can edit in Settings. Ends after 5 quiet minutes |
| **Lecture** | Captions in large text, bookmarks and a summary | The camera stays off until **Raise hand**. Ends after 10 quiet minutes. The avatar is the main cost, about $0.60 for each minute it signs |

**Emergencies and diagnoses:** Sign-Speak's terms do not allow its use for emergency services, so emergency phrases never go through Sign-Speak. For a diagnosis or a legal matter, ask for a qualified interpreter.

Code: `live_modes.js` (what differs in each mode), `clinic_mode.js`, `big_card.js`, `roleplay_mode.js`, `phone_assist.js`, `lecture_mode.js`.

#### Two screens (QR room)

1. Choose **More → Two screens → Start conversation**. A QR code and a 6-character code appear.
2. Your partner scans it, or opens the address and types the code, then taps **Turn on sound and join**.
3. What you sign, type or tap appears on their phone and is spoken there. Under **Said to your partner** you read whether the phone really spoke it.
4. They speak or type, and you get captions and signing.
5. **End conversation** deletes the room and its messages at once, also on the phone.

- **On your own computer**, the phone must be on the same Wi-Fi, and Windows Firewall may ask whether Python may accept connections: allow it for private networks. At such an address (`http://192.168…`) the phone can **type but not speak**, because browsers allow the microphone only on `https`. A hosted app has `https`, and there the phone can do both.
- **Privacy:** rooms are kept in the server's memory only, never in a file. They end with the conversation, after 2 hours without use, or when the server restarts. One phone can join a room. Each side has a secret key, so knowing the code is not enough to read along once a partner has joined. A recording for Sign-Speak is deleted there after it has become text.
- **One server process:** a second process would not know the room, so `Procfile` starts one worker with 8 threads. At most 4 of them hold live streams. Further phones ask for news every 1.5 seconds instead.

Routes: `POST /api/rooms` → `{room_code, host_key, join_url, same_wifi_only, phone_can_speak}`; `POST /api/rooms/<code>/join` → `{guest_key}`; `POST` and `GET /api/rooms/<code>/messages` (`?since=` the last number); `GET /api/rooms/<code>/events` (Server-Sent Events); `POST /api/rooms/<code>/state`; `DELETE /api/rooms/<code>`; and the pages `GET /room` and `GET /room/<code>`. The key goes in the header `X-Room-Key`.

Code: `app/services/rooms.py`, `app/routes/rooms.py`, `room.html`, `dual_room.js` (your side), `room_guest.js` (the phone), `room_link.js` (the connection of both). The QR code is drawn in the browser by `qrcode-generator` 2.0.4 (MIT), which is part of the app.

### Shared by the live conversations

- **Arrangement** (every live screen): the stage has two rows, camera and avatar with the same size on top, and each person’s words under their own video. On a computer the stage takes 72 % of the width and the drawer **Quick Tools and Replies** 28 %. In a low window the video frames become wide, so the captions stay in view. The signer’s own picture fills its frame: a little at the top and bottom is hidden on the screen, but Sign-Speak still gets the whole picture. On a phone the avatar and its captions come first; in Sign-to-AI the camera and the question do. In Lecture the captions are beside the avatar until you raise your hand.
- **Quick Tools** (top right; **Tools** on smaller screens) opens and closes the drawer. In Side-by-Side it has the message box, the phrases and the replies; in Meeting Bridge the message box, the copy buttons and **Sound devices and setup help**; in Sign-to-AI ready questions (one tap adds the text to your question, nothing is sent by itself), the choice of assistant and the links to other AI apps; in Practice the scenario and **Start practice**. The button to speak your signing, the meeting sound and your question to the AI are always on the page. Closed, the stage has the full width. A signed message that waits to be spoken then appears under the camera, with its countdown and **Don’t speak**. Side-by-Side, Meeting Bridge and Sign-to-AI remember one choice together. The types under **More** start with the drawer open, and in Two screens it stays open, because the partner’s code is in it.
- **Check before speaking** (Side-by-Side, Meeting Bridge): your English text appears in **Your message** first, because a signer cannot hear a wrong sentence. **Before speaking** offers *Wait 3 seconds* (the start setting), *Ask me every time* or *Speak at once*. Changing the text stops the countdown; **Don’t speak** drops the message. A dropped message is not spoken, shown as a caption or saved.
- **Check of signed sentences** (`sign_check.js`): Sign-Speak alone decides when you sign, and it can be wrong while you only sit and look at the camera. So the app compares small camera pictures on your computer: if nothing moved, it shows no **Signing now** and drops the sentence. If the score is low (below 0.4) or the sign is shorter than half a second, it asks **Did you sign this?** and speaks only after **Speak now**, whatever **Before speaking** says. What you sign with **Sign now** is never checked. Movement can only block here, never start sign recognition. If the app could not look, for example while its tab was hidden, the sentence counts as real. False signs do not restart the timer that ends a quiet conversation. To see the score and the decision for every sentence, open `/live?signtest=1`.
- **Type or tap instead**: the same box is for typing, and your quick phrases are one tap. In Meeting Bridge this works while your signing is private. With **Voice** off, Side-by-Side shows the message in writing only.
- **Avatar buttons**: **Stop** (`slg.cancel`) and **Sign again** are above the avatar on every screen. Sign-Speak may play a few more seconds after Stop, and signing again uses credits.
- **Turning the avatar off**: **Avatar signs speech** and **Sign answers in ASL** also send `slg.cancel` when they are turned off, so the sentences that still wait are dropped. The picture stops at once: it is covered for 5 seconds (**Avatar stopped**), or until the avatar starts a new message. Typed messages are still signed while **Avatar signs speech** is off.
- **Conversation so far**: who said what, in order, with **Copy** and **Download** at any time. After Start, the text is saved in this browser with every message, so closing the page loses nothing.

Code: `signer_voice.js` (message box), `conversation.js` (list and saving), `cancelAvatar` and `signAgain` in `webrtc.js`.

Plus 4 standalone tools (**ASL to text**, **Text to ASL**, **Text to speech (multilingual)**, **Speech to text (multilingual)**) and a full zero-credit **Demo Mode**.

### Asante Twi, Fante, Ga and Ewe (Khaya AI)

Choose the language with **Partner speaks** on the live page, in Settings, or in a tool. It is one choice for the whole app, saved in this browser, and starts as English.

| | English | Asante Twi (`twi`), Fante (`fat`), Ga (`gaa`), Ewe (`ewe`) |
|---|---|---|
| Speech to text | Sign-Speak `asr.1` | Khaya, then translated to English |
| Voice | Sign-Speak `/api/tts` | Translated by Khaya, then a Khaya voice: female, male low or male high |
| ASL and the avatar | Sign-Speak | Sign-Speak, always from and to English |

**English never uses Khaya**: the page does not ask, and the server refuses `eng` for Khaya speech and voice. **Sign-to-AI is always in English.**

- **Both languages are shown**, in captions, in the conversation list, and in copied, downloaded and saved text. If something could not be translated or spoken, the app says so in writing. An English voice never fills in.
- **Listening** (`vad_khaya.js`): Khaya has no live connection. The browser waits for speech and sends one sentence at a time, after 0.9 seconds of silence, as Opus sound at 32 kbit/s. Khaya charges by file size, so this costs about an eighth of a WAV. The English comes about 4 to 7 seconds after the person stops (measured with 4 short sentences, one in each language, on 28 December 2026).
- **One service listens at a time.** With another language chosen, Sign-Speak's speech recognition is muted (`asr.mute`) while the connection, signing and avatar go on. In Side-by-Side both are paused while a voice plays, plus 400 ms.
- **Limits:** a spoken message and a reply use 2 requests each. The free Khaya plan allows 10 a minute, so about 5 messages. When the limit is reached, messages wait and are then sent in order. Saying the same thing again uses no new request.
- **Privacy:** speech in these languages is sent to Khaya AI, which by its terms keeps sound and text for up to 30 days and does not train on it. Tell the hearing person. The free plan is for personal, non-commercial use.
- **Demo Mode** shows one example greeting per language, marked "example", and sends nothing. Without a key, only English can be chosen outside Demo Mode.

Routes: `POST /api/khaya/translate` `{text, source_language, target_language}` (one side is `eng`), `POST /api/khaya/tts` `{text, language, speaker_id}` (streams MP3), `POST /api/khaya/asr?language=twi&translate_to_english=true` (the recording is the body).

Code: `app/services/khaya.py`, `app/routes/khaya.py`, `khaya.js` (requests, waiting, message order), `vad_khaya.js` and `vad_khaya_worklet.js` (listening).

The three tools that send work to Sign-Speak (ASL to text, Text to ASL, Speech to text) show the time so far and a **Cancel** button. The app waits until the work has ended, because Sign-Speak charges for it even if nobody is waiting. Uploaded files can be deleted from Sign-Speak after a success, a failure or a cancel.

### Avatar background

**Settings → Background settings** (also **Avatar background** on the Dashboard) changes the colour behind the signing avatar: eight ready-made choices, or any colour from the picker, with a preview. The choice is saved in this browser. **Reset to default** brings back the avatar's own background.

- **Easy to see:** hands, face and black sleeves must stand out from the background by at least 3:1 (WCAG 1.4.11). A colour that is too dark or too close to skin is replaced by a lighter shade of it. Turning off **Keep signing easy to see** uses the exact colour and shows a written warning when signing is hard to see.
- **Live conversations:** the app asks Sign-Speak for a see-through avatar and puts the colour behind it in the browser, so it can change while the avatar signs. Browsers that cannot do this get the colour from Sign-Speak, and a change shows from the next conversation. So does a first colour chosen during a conversation that began with the default background.
- **Text to ASL videos** are made with the chosen colour. Videos made earlier keep theirs.
- Sign-Speak can change the background of its own v2 avatars only.

Code: `avatar_background.js` (colours and settings), `avatar_compositor.js` and its worker (live video), `_set_backdrop` in `sign_speak.py`.

### Accessibility

Deaf people communicate in different ways, so each person chooses **captions**, the **signing avatar**, **voice**, or any mix (Dashboard or Settings).

- Nothing is audio-only: every sound, message and status is also shown in writing, with an icon and a word as well as a colour.
- Warnings stay until closed. Short updates close after 8 seconds, or stay if you choose that in Settings. All are kept under **Messages**.
- **Text size** and **Caption size** are two settings, each with Small, Normal, Large and Extra large. Caption size changes only what people say and sign; Text size changes the rest of the app. Light and dark colours meet WCAG AA contrast.
- Everything works from the keyboard. `Ctrl K` opens search.
- The figures on the Dashboard are counted from conversations saved in this browser. Example conversations appear only in Demo Mode, marked "Example".

Bootstrap 5.3.3 and Bootstrap Icons 1.11.3 are served from `app/static/vendor/`, so the app does not depend on an outside file host.

---

## Quick Start (Local Development)

### 1. Create a virtual environment & install dependencies

```bash
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
```

### 2. Configure environment variables (optional for Demo Mode)

Create a file named `.env` in the project folder and add the keys you need, one per line as `NAME=value` (kept strictly server-side — never sent to templates or client JS):

| Variable | Required? | Purpose |
|---|---|---|
| `SIGN_SPEAK_SECRET_KEY` | For live API | Sign-Speak v1 secret key (`s8k_sk_...`). Leave blank to preview in **Demo Mode**. |
| `KHAYA_API_KEY` | Optional | Khaya AI v1 key for Asante Twi, Fante, Ga and Ewe, from [app.khaya.ai/api-keys](https://app.khaya.ai/api-keys). Without it the app works in English. |
| `GEMINI_API_KEY` | Optional | Built-in Gemini chat in Sign-to-AI mode (`GEMINI_MODEL`, default `gemini-3.6-flash`). |
| `OPENAI_API_KEY` | Optional | Built-in ChatGPT in Sign-to-AI mode (`OPENAI_MODEL`, default `gpt-4o-mini`). |
| `ANTHROPIC_API_KEY` | Optional | Built-in Claude in Sign-to-AI mode (`ANTHROPIC_MODEL`, default `claude-sonnet-4-20250514`). |
| `FLASK_SECRET_KEY` | Recommended | Random Flask session secret for production. |
| `PORT` | Optional | HTTP port (default `5000`). |

### 3. Run locally

```bash
python wsgi.py
```

Open `http://127.0.0.1:5000` in Chrome or Edge. If `SIGN_SPEAK_SECRET_KEY` is blank, click **Turn on Demo Mode** in the message at the top, or use the **Demo Mode** switch in the menu, to explore all live modes and all 4 standalone tools with zero credits.

---

## Running Tests

```bash
pytest -v
```

Unit tests mock Sign-Speak v1, Khaya AI and the AI providers to verify:
- `Sign-Speak-Beta` header (`sign-activity-detection`, plus `slr-continuous` only when it is asked for) & `iris.5.glance` model floor on `/api/realtime/token`. Live conversations leave continuous mode off: it locks phrases early, which Sign-Speak measures as 4.1% less accurate with `iris.5.glance`
- Only the **Sign now** button can send `slr.start`. Otherwise Sign-Speak itself decides when the user signs
- Strict `purpose`-before-`file` multipart ordering on `POST /v1/files`
- Synchronous `audio/mpeg` MP3 streaming on `/api/tts`
- `DELETE /api/files/<file_id>` privacy cleanup, and `stored_file_id` in errors that happen after an upload
- `POST /api/translate|avatar|transcribe/cancel/<job_id>` cancelling
- Avatar background options for videos and live conversations
- Khaya (`tests/test_khaya.py`): Bearer key, `eng` and `atw` refused, Ghanaian letters intact, MP3 streaming, recordings forwarded byte for byte, translation in the same request, and every Khaya error as a plain message
- Conversations on two devices (`tests/test_rooms.py`): codes, keys, messages in order, the live stream, phones that lose the connection, deletion, two hours without use, and many threads at once
- Unified `/api/ai/chat` routing for Gemini, OpenAI, and Claude + graceful `400` guidance when keys are absent
- Graceful error handling for `402 insufficient_credits`, `402 account_suspended`, `403 beta_required`, `409 file_not_ready`, and `429 rate_limited`/`quota_exceeded`

---

## Meeting Bridge (Zoom / Microsoft Teams) Setup Guide

1. **Incoming Meeting Audio (Hearing Speakers → Captions + ASL Avatar):**
   - **Recommended (Zero Installs):** Open Zoom Web Client or Microsoft Teams in a Chrome/Edge tab, click **Connect meeting sound** in VisualHandGH, choose that tab, and check **"Share tab audio"**.
   - **Desktop App Fallback:** Install **VB-Cable** (Windows) or **BlackHole 2ch** (macOS), route Zoom/Teams speaker output to the virtual cable, and pick it under **Sound devices and setup help → Get meeting sound from another device**.
   - The label says **Meeting sound ready** until the conversation has started, and **Meeting sound connected** only while Sign-Speak really gets the sound. A device chosen under **Sound devices and setup help** is opened again by **Start conversation**; **Disconnect** forgets it.
2. **Floating Signing Avatar (Picture-in-Picture):**
   - Click **Pop out** above the avatar to float the `slg.3` avatar window on top of Zoom or Teams. It opens at once, with a short text until the avatar signs for the first time. The browser decides where it opens; drag it to any corner.
   - **Camera in both apps:** Windows gives the camera to one app at a time, unless **Allow multiple apps to use camera at the same time** is on (Windows 11: Settings → Bluetooth & devices → Cameras → your camera → Advanced camera options → Edit). If Zoom or Teams has the camera, Meeting Bridge starts without it: captions and the avatar work, and you can type. **Speak my signing to the meeting** tries the camera again.
3. **Asking Questions (Deaf Signer → Voice / Meeting Chat):**
   - VisualHandGH starts with **Your signing is private**, so casual hand movements are never spoken aloud.
   - The camera frame turns **green** only while Sign-Speak sees signing (`sign_activity_detection`, `autotrigger`) or reads it after **Sign now**. The app never starts sign recognition because something moves in the picture: movement is not always signing. If nothing at all moves, the frame stays grey.
   - Click **Speak my signing to the meeting** when ready to sign, and **Stop speaking my signing** when finished. A sentence signed just before you stop still arrives (up to 10 seconds later) and follows your **Before speaking** choice. Nothing signed after that is used.
   - Set **Play your spoken questions through** (`setSinkId`) to default speakers OR to a Virtual Microphone (VB-Cable / BlackHole) selected as your Zoom/Teams microphone — or click **Copy for meeting chat**.
4. **Windows Webcam Tip:** Windows allows one app per webcam at a time. Turn off your camera inside Zoom/Teams while signing into VisualHandGH, or use **OBS Virtual Camera** to share one webcam across both apps.

---

## Sign-to-AI Setup (Hybrid Mode)

- **Zero-Key External Launchers (Works Immediately):** Sign multi-sentence questions into the editable question box, review/edit your text, then click **ChatGPT**, **Claude**, or **Gemini** to open it in a new tab.
- **Built-in AI + Live ASL Signing Reply:** Add any combination of `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY` in `.env` (or enable **Demo Mode**). Replies are prompted to stay clear and concise (2–4 plain sentences) and automatically sign through the live `slg.3` avatar (with async `/api/avatar/generate` fallback when WebRTC is disconnected).

---

## Deploying Over HTTPS (Render / Railway)

Camera, microphone, and `getDisplayMedia` tab-audio capture require **HTTPS** in production. VisualHandGH includes `ProxyFix` and `Procfile` out of the box:

### Render
1. Push this repo to GitHub/GitLab.
2. In Render, click **New + → Web Service** and select your repository.
3. Set the build command to `pip install -r requirements.txt`, the start command to `gunicorn wsgi:app --bind 0.0.0.0:$PORT --workers 1 --worker-class gthread --threads 8 --timeout 120`, and the health check path to `/api/health`.
4. In Render's **Environment** settings, set `PYTHON_VERSION` to `3.11.11`, `FLASK_SECRET_KEY` to a random value, and `SIGN_SPEAK_SECRET_KEY` (and optional `KHAYA_API_KEY` and AI keys).

### Railway
1. Connect your repository in Railway — `Procfile` automatically starts `gunicorn wsgi:app --bind 0.0.0.0:$PORT --workers 1 --worker-class gthread --threads 8 --timeout 120`.
2. Add your environment variables under **Variables** and open the generated `https://...up.railway.app` URL.

**The app has no login.** Anyone who knows its web address can use it, and that uses your Sign-Speak, Khaya and AI credits. Share the address only with people you trust, and watch your usage in the Sign-Speak and Khaya dashboards.
