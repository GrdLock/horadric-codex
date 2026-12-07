// The opening splash: the SplashLogo animation on a solid black window while the app loads.
//
// It lives outside React so it is on screen before the app renders. The Tauri window starts hidden and is
// shown here once the splash's first frame is ready, so there is never an empty or half-drawn window.
// The splash stays at least MIN_MS (about two seconds when there is nothing to load) and otherwise until
// the app reports it is ready, up to MAX_MS.
import splashVideo from '../../../assets/logo/splash.webm';
import splashPoster from '../../../assets/logo/splash-poster.webp';
import { showWindow as revealWindow } from './tauri';
import { SPLASH_LINE } from './community/community';
import { markMarkup } from './community/mark';

const MIN_MS = 1800;
const MAX_MS = 20_000;
const FADE_MS = 450;
/** Longest wait for the first frame before showing the window anyway. */
const SHOW_WAIT_MS = 400;

let root: HTMLDivElement | null = null;
let status: HTMLDivElement | null = null;
let shownAt = 0;
let leaving = false;

async function showWindow() {
  shownAt = performance.now();
  // If loading outlasts the minimum, reveal the latest status line even when no new one arrives.
  setTimeout(() => setSplashStatus(status?.textContent ?? ''), MIN_MS + 50);
  try {
    await revealWindow();
  } catch {
    // The Rust side shows the window after a few seconds if this fails.
  }
}

export function mountSplash() {
  if (root) return;
  root = document.createElement('div');
  root.className = 'hc-splash';
  root.setAttribute('role', 'presentation');

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) {
    const img = document.createElement('img');
    img.className = 'hc-splash-art';
    img.src = splashPoster;
    img.alt = '';
    root.appendChild(img);
  } else {
    const video = document.createElement('video');
    video.className = 'hc-splash-art';
    video.src = splashVideo;
    video.poster = splashPoster;
    video.muted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    root.appendChild(video);
  }
  // the community line under the artwork: the mark, then the line in small gold capitals
  const line = document.createElement('div');
  line.className = 'hc-splash-line';
  line.innerHTML = markMarkup(28, 'hc-splash-mark');
  line.append(SPLASH_LINE);
  root.appendChild(line);
  status = document.createElement('div');
  status.className = 'hc-splash-status';
  root.appendChild(status);
  document.body.appendChild(root);

  // Show the window once the poster (the first frame) can be drawn.
  const poster = new Image();
  poster.src = splashPoster;
  const decoded = poster.decode().catch(() => undefined);
  const timeout = new Promise((resolve) => setTimeout(resolve, SHOW_WAIT_MS));
  void Promise.race([decoded, timeout]).then(() => requestAnimationFrame(() => void showWindow()));

  setTimeout(dismiss, MAX_MS);
}

/** Called by the app once its first data is loaded; the splash leaves after its minimum time. */
export function splashReady() {
  if (!root || leaving) return;
  const since = shownAt ? performance.now() - shownAt : 0;
  setTimeout(dismiss, Math.max(0, MIN_MS - since));
}

/** A one-line note under the logo, shown only once the splash has outlasted its minimum time. */
export function setSplashStatus(text: string) {
  if (!status) return;
  status.textContent = text;
  const late = shownAt > 0 && performance.now() - shownAt > MIN_MS;
  status.classList.toggle('hc-splash-status-on', late && text.length > 0);
}

function dismiss() {
  if (!root || leaving) return;
  leaving = true;
  const el = root;
  el.classList.add('hc-splash-out');
  setTimeout(() => {
    el.querySelector('video')?.pause();
    el.remove();
    root = null;
    status = null;
  }, FADE_MS);
}

/** Resolves once the splash has left the screen (at once when it isn't showing). */
export function splashGone(): Promise<void> {
  if (!root) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => (root ? setTimeout(check, 100) : resolve());
    check();
  });
}
