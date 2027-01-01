# Image Studio

Image Studio is an AI-powered image generation web application that lets users create images from text prompts. Switch between instant **Demo Preview** samples and **Live AI** generation powered by **Pollinations.ai**, customize style and aspect ratio, manage session history, and download verified images in one click.

## Features

- **Text-to-Image Prompt Studio**: Clean interface with character counter, quick starter prompts, loading indicators, and inline error feedback.
- **Style & Aspect Ratio Controls**: Choose from Natural, Photorealistic, Editorial, Cinematic, Illustration, or Minimal styles across `1:1`, `4:3`, `3:4`, and `16:9` aspect ratios.
- **Demo Preview Mode**: Instant local sample images matched to your prompt—works immediately with no API key required.
- **Live AI Mode (Pollinations.ai)**: Generates live images server-side via `https://gen.pollinations.ai/image/` using the Flux model with randomized seeds and strict timeout/size guards.
- **Verified One-Click Downloads**: `/api/download/:id` validates actual image magic bytes (JPEG, PNG, WebP, GIF), matches `Content-Type` and file extension to the real format, sets `Content-Length` and `Content-Disposition: attachment`, and includes HMAC-signed stateless download tokens for Vercel serverless reliability.
- **Classic Authentication**: Simple login and sign-up pages with password visibility toggles, case-insensitive usernames, salted `scrypt` password hashing, HMAC-signed stateless session cookies, and one-click **Demo Account** login.
- **Recent Creations & Controls**: Full-size preview modal, copy prompt, regenerate, and remove items from session history.

## Technology Stack

- **Runtime**: Node.js 22+ with native TypeScript support (`type: "module"`)
- **Backend**: Express 5, EJS templates, HMAC-signed cookies, Node `crypto`
- **Frontend**: Vanilla HTML/CSS/JS, Plus Jakarta Sans & DM Sans typography
- **AI Provider**: Pollinations.ai (`gen.pollinations.ai/image/` with `POLLINATIONS_API_KEY`)
- **Hosting**: Vercel serverless (`api/index.js` importing compiled `dist/server.js` + `vercel.json`)

## Demo Accounts

- `admin` / `password123`
- `user` / `user123`
- `demo` / `demo123` (or click **Sign in with Demo Account**)

## Local Setup

1. Clone the repository and install dependencies:
   ```bash
   git clone https://github.com/dilip324/Image-Studio.git
   cd Image-Studio
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your values:
   ```bash
   cp .env.example .env
   ```
3. Start the development server:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000`.

## Environment Variables

Defined in `.env.example` (never commit `.env` or secret values):

| Variable | Required | Description |
| --- | --- | --- |
| `SESSION_SECRET` | Recommended in production | Secret string used to sign stateless session cookies and download tokens across serverless instances. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. |
| `POLLINATIONS_API_KEY` | For **Live AI** mode | Server-side API key from [enter.pollinations.ai](https://enter.pollinations.ai). Never exposed in browser JavaScript. |
| `PORT` | Optional | Local server port (defaults to `3000`). |

## GitHub Repository Rename & Push

If your GitHub repository is still named `DALL-E-IMAGE-GENERATOR`:

1. On GitHub, open the repository **Settings > General > Repository name**, rename it to `Image-Studio`, and save.
2. Push this project to `main`:
   ```bash
   git init
   git remote add origin https://github.com/dilip324/Image-Studio.git
   git checkout -b main
   git add .
   git commit -m "Finalize Image Studio for GitHub and Vercel deployment"
   git push -u origin main
   ```

## Deploying to Vercel

1. Go to [vercel.com/new](https://vercel.com/new) and import `dilip324/Image-Studio`.
2. Vercel automatically reads `vercel.json`:
   - **Install Command**: `npm install`
   - **Build Command**: `npm run build` (compiles `server.ts` → `dist/server.js`)
   - **Serverless Function**: `api/index.js` (bundles `dist/**`, `views/**`, and `static/**`, `maxDuration: 60`)
   - **Health Check**: `/api/health`
   - **Output Directory**: leave default (not required for Express serverless)
3. Under **Project Settings > Environment Variables**, add:
   - `SESSION_SECRET`
   - `POLLINATIONS_API_KEY`
4. Click **Deploy**.
   - Seeded demo accounts (`admin`, `user`, `demo`) and stateless session cookies work across serverless instances.
   - Note: newly created accounts via Sign Up and in-memory history entries reset when a serverless container cold-starts; live image previews return inline and downloads remain valid via signed download tokens.