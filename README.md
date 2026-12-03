# 🎙 Interview Copilot

AI wingman for tech interviews. Runs entirely in the browser on iPhone (Chrome / Safari). Deploys free to GitHub Pages.

## What it does?

1. **Reads PDF resumes** — extracts text via pdf.js directly in the browser
2. **Listens to interviewer questions** — via Web Speech API (English)
3. **Answers like a candidate** — via LLM (Lunaroute gateway, OpenAI-compatible chat completions)

## Screenshots

| Setup screen | Chat screen |
|-------------|------------|
| (add yours) | (add yours) |

## Usage (iPhone)

1. Open the page in Chrome or Safari
2. Enter:
   - **API Base URL** — `https://gw.lunaroute.com/v1`
   - **API Token** — your Lunaroute token
   - **Model** — `deepseek-4.1-flash` (also available: `clef-flash`)
3. Upload a PDF resume
4. Tap **Review** to edit / redact personal info
5. Tap **Continue to Interview**

### During the interview:

- **Tap 🎤 once** → it stays on and keeps transcribing. Tap again to pause.
- The strip above the controls shows how much speech has been captured.
- **Tap ➤ ANSWER** → the model picks the most recent question out of the
  transcript and answers it. Answers arrive in ~1.5–5 seconds.
- Reading notes or an earlier answer aloud is safe: the model isolates the
  interviewer's question and ignores the candidate's own voice.
- You can also **type a question** in the field above — a typed question takes
  precedence over whatever the mic heard.

## Deploy to GitHub Pages (5 min)

```bash
# 1. Create a repo on GitHub
# 2. Push these files
# 3. Settings → Pages → Source: Deploy from a branch → main / (root)
```

Your site will be at:
```
https://YOUR_USERNAME.github.io/REPO_NAME/
```

## Tech stack

| Component | Library / API |
|-----------|--------------|
| PDF parsing | pdf.js (CDN) |
| Speech recognition | Web Speech API (SpeechRecognition) |
| LLM API | OpenAI-compatible chat completions (`/v1/chat/completions`, Bearer auth) via Lunaroute |
| Styles | vanilla CSS, mobile-first |
| Deploy | GitHub Pages (static) |

## Security

- **API Token** — never saved to localStorage, entered each session
- **Base URL, model** — saved to localStorage for convenience
- **Resume and chat** — live only in tab memory, never leave the browser
- **No backend** — everything is client-side

## Compatibility

- ✅ **iPhone Safari** — full support (recommended)
- ⚠️ **Chrome iOS** — SpeechRecognition may be limited (Apple restriction)
- ✅ **Android Chrome / Firefox** — works
- ✅ **Desktop Chrome / Edge** — works

> 💡 Tip: for the most stable experience use Safari on iOS — Apple allows SpeechRecognition in Safari, in Chrome iOS it may be unstable.

## License

MIT — do whatever you want.

## Mobile / VPN connectivity (CORS proxy)

The Lunaroute gateway sends `access-control-allow-origin: *` and allows all
methods/headers on preflight, so the browser can call it directly — no proxy
needed. `cors-proxy-worker.js` is kept only as an optional escape hatch if a
network ever blocks the gateway.

To use it: dash.cloudflare.com → Workers → Create → paste
`cors-proxy-worker.js` → Deploy, then set the API Base URL to
`https://<worker>.workers.dev/v1`. The worker forwards to
`gw.lunaroute.com` and supports both path-style (`/v1/models`) and `?url=`
request forms.
