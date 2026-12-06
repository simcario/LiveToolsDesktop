// Splash screen. On the desktop it is its own small borderless window
// (splash.html) while the main window loads hidden: splash_done (src-tauri
// lib.rs) shows the main window and closes it. Where the splash is inline in the
// page (#splash, the mobile app) it fades out instead. Either way it stays at
// least SPLASH_MIN_MS from the page start.
import { invoke } from '@tauri-apps/api/core';

const SPLASH_MIN_MS = 1200;
// The splash window of the desktop stays a little longer, to be read.
const SPLASH_WINDOW_MS = 4000;
let done = false;

export function hideSplash() {
  if (done) return;
  done = true;
  const inline = !!document.getElementById('splash');
  // performance.now() counts from the start of the page load.
  setTimeout(() => {
    const el = document.getElementById('splash');
    if (el) {
      el.classList.add('is-out');
      el.addEventListener('transitionend', () => el.remove(), { once: true });
      setTimeout(() => el.remove(), 1000); // transitionend may never fire (reduced motion, hidden window)
      return;
    }
    invoke('splash_done').catch(() => {});
  }, Math.max(0, (inline ? SPLASH_MIN_MS : SPLASH_WINDOW_MS) - performance.now()));
}
