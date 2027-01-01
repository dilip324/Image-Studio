# Image Studio

Image Studio is an AI-powered image generation web application for creating images from text prompts. Switch between instant **Demo Preview** samples and **Live AI** generation powered by **Pollinations.ai**, customize style and aspect ratio, manage session history, and download verified images in one click.

**Live Website:** [https://image-studio-crkz.vercel.app/](https://image-studio-crkz.vercel.app/)  
**Repository:** [https://github.com/dilip324/Image-Studio](https://github.com/dilip324/Image-Studio) (`main` branch)

## Features

- **Prompt Studio**: Text-to-image workspace with character counter, starter prompts, loading states, and inline error handling.
- **Style & Aspect Ratio**: Choose Natural, Photorealistic, Editorial, Cinematic, Illustration, or Minimal styles across `1:1`, `4:3`, `3:4`, and `16:9` aspect ratios.
- **Demo Preview Mode**: Instant local sample images matched to your prompt with no API key required.
- **Live AI Mode (Pollinations.ai)**: Generates live images server-side via `https://gen.pollinations.ai/image/` (Flux model) with randomized seeds, timeouts, and size checks.
- **Verified Downloads**: `/api/download/:id` validates actual image magic bytes (JPEG, PNG, WebP, GIF), matches `Content-Type` and extension, sets `Content-Length` and `Content-Disposition: attachment`, and uses HMAC-signed download tokens.
- **Authentication & History**: Classic login and sign-up pages with password visibility toggles, case-insensitive usernames, salted `scrypt` password hashing, HMAC-signed stateless session cookies, one-click **Demo Account** login, full-size preview modal, copy prompt, regenerate, and history management.

## Tech Stack

- **Runtime**: Node.js 22+ (`type: "module"`)
- **Backend**: Express 5, EJS templates, Node `crypto`
- **Frontend**: HTML, CSS, vanilla JavaScript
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
2. Copy `.env.example` to `.env` and set your environment variables:
   ```bash
   cp .env.example .env
   ```
3. Start the development server:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000`.

## Scripts

- `npm run dev` — Run development server with `tsx watch server.ts`
- `npm run build` — Compile `server.ts` to `dist/server.js` (`tsc -p tsconfig.build.json`)
- `npm run lint` — Type-check with `tsc --noEmit`
- `npm start` — Run server with `node server.ts`

## Environment Variables

Defined in `.env.example` (never commit `.env` or secret values):

| Variable | Required | Description |
| --- | --- | --- |
| `SESSION_SECRET` | Recommended in production | Secret used to sign stateless session cookies and download tokens across serverless instances. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. |
| `POLLINATIONS_API_KEY` | For **Live AI** mode | Server-side API key from [enter.pollinations.ai](https://enter.pollinations.ai). Never exposed to the browser. |
| `PORT` | Optional | Local server port (defaults to `3000`). |

## Deploying to Vercel

1. Go to [vercel.com/new](https://vercel.com/new) and import `dilip324/Image-Studio` (`main` branch).
2. Vercel reads `vercel.json` automatically:
   - **Install Command**: `npm install`
   - **Build Command**: `npm run build` (compiles `server.ts` → `dist/server.js`)
   - **Serverless Function**: `api/index.js` (bundles `dist/**`, `views/**`, and `static/**`, `maxDuration: 60`)
   - **Health Check**: `/api/health`
   - **Node.js Version**: `22.x` under **Project Settings > General**
3. Under **Project Settings > Environment Variables**, add `SESSION_SECRET` and `POLLINATIONS_API_KEY`.
4. Click **Deploy** (or **Redeploy** after pushing updates to `main`).
   - Seeded demo accounts (`admin`, `user`, `demo`) and stateless HMAC-signed session cookies work across serverless instances when `SESSION_SECRET` is set.
   - Newly registered accounts and in-memory history reset on serverless cold starts; live image previews return inline and downloads remain valid via signed download tokens.