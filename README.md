# 🎙 Interview Copilot

AI wingman for tech interviews. Runs entirely in the browser on iPhone (Chrome / Safari). Deploys free to GitHub Pages.

## What it does?

1. **Reads PDF resumes** — extracts text via pdf.js directly in the browser
2. **Listens to interviewer questions** — via Web Speech API (English)
3. **Answers like a candidate** — via LLM (Radium Cloud, Anthropic Messages format)

## Screenshots

| Setup screen | Chat screen |
|-------------|------------|
| (add yours) | (add yours) |

## Usage (iPhone)

1. Open the page in Chrome or Safari
2. Enter:
   - **API Base URL** — `https://api.radium.cloud/v1`
   - **API Token** — your Radium Cloud token
   - **Model** — `hal-2.0` (hal-1.0/clarke-1.0 currently return empty text upstream)
3. Upload a PDF resume
4. Tap **Review** to edit / redact personal info
5. Tap **Continue to Interview**

### During the interview:

- **🎤 Tap the mic button** → app listens to the interviewer
- **Tap again** → recording stops, answer arrives in ~2-3 seconds
- While LLM thinks — you see a «...» typing animation
- You can **type a question manually** in the field above the mic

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
| LLM API | Anthropic Messages format (`/v1/messages`, Bearer auth) via Radium Cloud |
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

If the phone shows "Could not connect to API" even though the internet works,
api.radium.cloud is likely blocked on that network. The app automatically falls
back to a Cloudflare Worker proxy (`cors-proxy-worker.js`) and switches the
API Base URL to `https://cold-fog-2fd4.wellaphon.workers.dev/v1`.

To redeploy the worker: dash.cloudflare.com → Workers → Create → paste
`cors-proxy-worker.js` → Deploy. The worker supports both path-style
(`/v1/models`) and `?url=` request forms.
