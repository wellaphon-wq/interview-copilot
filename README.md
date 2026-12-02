# 🎙 Interview Copilot

AI wingman for tech interviews. Runs entirely in the browser on iPhone (Chrome / Safari). Deploys free to GitHub Pages.

## What it does?

1. **Reads PDF resumes** — extracts text via pdf.js directly in the browser
2. **Listens to interviewer questions** — via Web Speech API (English)
3. **Answers like a candidate** — via LLM (Radium Cloud / any OpenAI-compatible API)

## Screenshots

| Setup screen | Chat screen |
|-------------|------------|
| (add yours) | (add yours) |

## Usage (iPhone)

1. Open the page in Chrome or Safari
2. Enter:
   - **API Base URL** — `https://api.radium.cloud/v1`
   - **API Token** — your Radium Cloud token
   - **Model** — `hal-1.0` (or any other)
   - **CORS Proxy URL** — required for GitHub Pages (see below)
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

## ⚠️ CORS Proxy required

Radium Cloud's API only allows CORS from `https://deploy.radium.cloud`. When hosting on GitHub Pages (`github.io`), you **must** use a CORS proxy.

### Free option: Cloudflare Worker (recommended)

1. Sign up at [cloudflare.com](https://cloudflare.com) (free tier — 100K req/day)
2. Go to **Workers & Pages → Create**
3. Paste the code from `cors-proxy-worker.js` in this repo
4. Get your worker URL: `https://your-worker.YOUR_SUBDOMAIN.workers.dev/`
5. In Interview Copilot settings, enter proxy URL as: `https://your-worker.YOUR_SUBDOMAIN.workers.dev/?url=`

No credit card needed. 100K requests/day is more than enough for interviews.

## Tech stack

| Component | Library / API |
|-----------|--------------|
| PDF parsing | pdf.js (CDN) |
| Speech recognition | Web Speech API (SpeechRecognition) |
| LLM API | OpenAI-compatible (Radium Cloud) |
| Styles | vanilla CSS, mobile-first |
| Deploy | GitHub Pages (static) |
| CORS proxy | Cloudflare Worker (free) |

## Security

- **API Token** — never saved to localStorage, entered each session
- **Base URL, model, proxy** — saved to localStorage for convenience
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
