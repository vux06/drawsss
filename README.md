# Drawsss — draw together, no sign-up

An anonymous, real-time collaborative whiteboard. Create a room, share the 6-character code
(or link / QR), and everyone draws on the same endless canvas — phone, tablet or computer.

## Run

```bash
npm install
npm start            # http://localhost:3000   (PORT=8080 npm start to change)
```

The terminal also prints a `Network:` address — open it on a phone on the same Wi-Fi
(or scan the QR in the Share dialog). To use it over the internet, run it on any Node host
behind HTTPS (the app uses `wss://` automatically).

## Features

- **No accounts.** Random names/colors; rename yourself any time. Rooms are created on first join.
- **Smooth ink:** pointer-event capture with coalesced samples, stabiliser, speed/pressure width,
  tapered ends; one filled path per stroke so translucent pens never double-darken.
- **Tools:** select/move/resize/rotate · pan · pen · highlighter · eraser · shapes (rect, ellipse,
  triangle, diamond, star, hexagon, line, arrow) · text (4 fonts) · sticky notes · laser pointer.
- **Free online assets, no keys:** Iconify (200k+ SVG icons + emoji), Openverse photos,
  Wikimedia Commons; plus upload / drag & drop / paste images or image links.
- **Collaboration:** live strokes while others draw, cursors with names, per-user undo/redo,
  presence list, auto-reconnect, boards persisted on the server for 30 days of inactivity.
- **Touch-first:** pinch-zoom + two-finger pan, palm rejection option for stylus, large hit targets.
- **Export:** PNG, or save/open a `.json` board file. Dark board, dots/grid/plain backgrounds.
- Shortcuts: V H P B E R O L A T N K I G · Space = pan · Ctrl+Z/Y · Ctrl+C/V/D · Delete · `0` reset zoom · `Shift+1` fit.

## Notes

- Data lives in `./data` (`DATA_DIR` to change). Uploads are content-hashed and type-sniffed.
- Icon/photo searches go straight from the browser to Iconify, Openverse and Wikimedia
  (no key, no login). Openverse limits anonymous use; if it rate-limits, try again shortly.
- Anyone with a room code can join that room — treat codes like private links.

## Hosting: GitHub Pages (frontend) + a free Node backend

GitHub Pages only serves static files, so the live-sync server runs elsewhere:

1. Deploy this repo as a Web Service on Render (`render.yaml` is included) — or any Node host. Note its URL.
2. In the GitHub repo: **Settings → Pages → Source: GitHub Actions**, then
   **Settings → Secrets and variables → Actions → Variables → `DRAWSSS_SERVER`** = your backend URL.
3. Push to `main` — `.github/workflows/pages.yml` publishes `public/` to Pages, pointed at your backend.
