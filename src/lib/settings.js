// Preferences of this computer (audio interface, output matrix, transport),
// kept locally: they describe the hardware on stage, not the user.
import { useCallback, useSyncExternalStore } from 'react';
import { DEFAULT_PEDAL, pedalOf } from '../shared/score.js';

const KEY = 'livetools-desktop:settings';
const MIX_KEY = 'livetools-desktop:mix';

// Output matrix: where each stem role goes. start = first output (0-based).
export const DEFAULT_SETTINGS = {
  audioDevice: null,
  bufferSize: null,
  lowLatency: true, // Android (mobile): low latency mode of the output (vendor/cpal), Impostazioni › Audio
  audioWatch: true, // interfaces plugged in and out: notice and automatic switch (audio/watch.rs)
  outputs: {
    main: { start: 0, mode: 'stereo' },
    click: { start: 2, mode: 'mono' },
    guide: { start: 3, mode: 'mono' },
    monitor: { start: 2, mode: 'stereo' },
    pad: { start: 0, mode: 'stereo' },
  },
  // Metronome: synthesised sound and, for each kind of beat, level (dB) and
  // pitch (semitones) on top of the sound's own.
  // eighths: the click plays the eighths of simple metres (4/4 in eighths), shortcut Shift+C.
  click: { enabled: true, gainDb: -6, sound: 'beep', kinds: {}, eighths: false },
  masterDb: 0,
  // Pad Player (Palco): synthesised ambient pad. mode 'link' = key of the song loaded, 'live' = key chosen here.
  pad: { gainDb: -10, mode: 'link', key: 'C', withSong: false },
  fadeSeconds: 5, // Tracks Fade of the Palco view
  countIn: true,
  defaultCountIn: 1,
  followStage: false,
  driveStage: false,
  autoAdvance: true,
  followPlayhead: true,
  snapGrid: true, // Arrangement: moved clips land on the beats
  arrTool: 'select', // Arrangement tool: select, move, cut, mute, erase
  page: 'live', // bottom page tabs: live (player), setlist (editor) or songs (library)
  view: 'stage',
  jumpQuant: 'bar', // Palco: section jumps on the next beat, bar or end of section
  stageZoom: 1, // Palco: zoom of the waveform (1 = the whole song)
  stageGrid: true, // Palco: grid on the waveform
  stageGridRes: '1', // Palco: resolution of the grid (lib/sections.js)
  setlistId: null,
  pxPerSec: 40,
  // Zones around the main view: open or closed and size in px (see components/Zones.jsx).
  zones: {
    left: { open: true, size: 270 },
    lower: { open: true, size: 230 },
    right: { open: true, size: 400 },
  },
  sideTabs: true, // panels of the side zones in tabs (Cubase) or side by side
  browserTab: 'songs',
  detailTab: 'song',
  toolbars: {}, // per bar: order, hidden and breaks of its groups (components/Toolbar.jsx)
  toolbarLabels: false, // names of the categories over the groups
  prompterLead: 0,
  prompterNext: true,
  // Sincronia video: ms the videos are shown ahead of the audio (negative: later), on every
  // output (window, preview, monitors, NDI) and on top of the offset of each video. videoOffset below.
  videoSync: 0,
  // NDI outputs of the video and of the Gobbo (lib/ndi.js); empty name = "LiveTools - Video/Gobbo";
  // latency: ms the picture is sent ahead of the audio (network + receiver).
  ndi: { video: { enabled: false, name: '', latency: 0 }, prompter: { enabled: false, name: '', latency: 0 } },
  updateCheck: true, // look for a new release at startup (never installs on its own)
  pedal: DEFAULT_PEDAL, // page turner of the PDF score: keys for next / previous page, layout
  // MIDI out (lib/midi.js): output port, patches sent when a song becomes the one in the player,
  // and per instrument (patch label) another port or "off" (not sent from here).
  // MIDI learn (lib/midiLearn.js): map = control id → { key, name }; inputs listened to (null = all).
  midi: { output: '', auto: true, routes: {}, map: {}, inputs: null },
  // Rete locale di palco (lib/stageNet.js): on/off, address of the host written by hand, role shown to the band.
  // backup: this computer is the "computer di riserva" (lib/backup.js): it follows the song and the transport
  // of who leads and plays along; takeover: it leads the band by itself when who leads is gone.
  stageNet: { enabled: true, address: '', part: '', backup: false, takeover: true },
  // Telecomando (lib/remoteHost.js): a phone or tablet on the same Wi-Fi drives this computer; code asked to them.
  // On the phone (ui/RemoteView.jsx): the address written by hand and the code of every computer (its id → code).
  remote: { enabled: false, code: '', address: '', codes: {}, last: null },
  // Monitor in rete (lib/monitors.js): LiveTools Monitor on other computers, by monitor id →
  // { mode: 'off' | 'prompter' | 'video', latency (ms shown ahead), name and addr last seen }.
  monitors: { list: {} },
};

function read(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: keep it for this session
  }
}

function merge(saved) {
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    // The Session view is now the Palco view.
    view: saved?.view === 'session' ? 'stage' : saved?.view ?? DEFAULT_SETTINGS.view,
    outputs: { ...DEFAULT_SETTINGS.outputs, ...(saved?.outputs || {}) },
    click: { ...DEFAULT_SETTINGS.click, ...(saved?.click || {}) },
    pad: { ...DEFAULT_SETTINGS.pad, ...(saved?.pad || {}) },
    ndi: {
      video: { ...DEFAULT_SETTINGS.ndi.video, ...(saved?.ndi?.video || {}) },
      prompter: { ...DEFAULT_SETTINGS.ndi.prompter, ...(saved?.ndi?.prompter || {}) },
    },
    pedal: pedalOf(saved?.pedal),
    stageNet: { ...DEFAULT_SETTINGS.stageNet, ...(saved?.stageNet || {}) },
    remote: { ...DEFAULT_SETTINGS.remote, ...(saved?.remote || {}) },
    monitors: { ...DEFAULT_SETTINGS.monitors, ...(saved?.monitors || {}), list: { ...(saved?.monitors?.list || {}) } },
    midi: { ...DEFAULT_SETTINGS.midi, ...(saved?.midi || {}), routes: { ...(saved?.midi?.routes || {}) }, map: { ...(saved?.midi?.map || {}) } },
    zones: {
      left: { ...DEFAULT_SETTINGS.zones.left, ...(saved?.zones?.left || {}) },
      lower: { ...DEFAULT_SETTINGS.zones.lower, ...(saved?.zones?.lower || {}) },
      right: { ...DEFAULT_SETTINGS.zones.right, ...(saved?.zones?.right || {}) },
    },
  };
}

export const toggleZone = (s, zone) => ({ zones: { ...s.zones, [zone]: { ...s.zones[zone], open: !s.zones[zone].open } } });

let settings = merge(read(KEY, {}));
let mix = read(MIX_KEY, {});
const listeners = new Set();
const notify = () => listeners.forEach((f) => f());
const subscribe = (f) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

export function useSettings() {
  const value = useSyncExternalStore(subscribe, () => settings);
  const update = useCallback((patch) => {
    settings = merge({ ...settings, ...(typeof patch === 'function' ? patch(settings) : patch) });
    write(KEY, settings);
    notify();
  }, []);
  return [value, update];
}

export const getSettings = () => settings;

// ---------- Sincronia video ----------
// As the Anticipo of the Gobbo (prompterLead), one setting for every video output.
export const VIDEO_SYNC_MAX = 1000; // ms, either way
export const videoSyncOf = (s) => Math.max(-VIDEO_SYNC_MAX, Math.min(VIDEO_SYNC_MAX, Math.round(Number(s?.videoSync) || 0)));
/** Seconds of the song where `video` starts on the outputs: its own offset less the global sync (ahead = earlier). */
export const videoOffset = (video, s) => (Number(video?.offset) || 0) - videoSyncOf(s) / 1000;

// Local mix of each stem (by stem id), on top of the defaults saved on the web.
export function useMix() {
  return useSyncExternalStore(subscribe, () => mix);
}

export function getMix(stemId) {
  return mix[stemId] || {};
}

export function setMix(stemId, patch) {
  mix = { ...mix, [stemId]: { ...(mix[stemId] || {}), ...patch } };
  write(MIX_KEY, mix);
  notify();
}

export const CLICK_SOUNDS = [
  ['beep', 'Beep (come l’app web)'],
  ['woodblock', 'Legnetto (woodblock)'],
  ['cowbell', 'Campanaccio (cowbell)'],
  ['stick', 'Bacchetta (rim)'],
  ['hiHat', 'Hi-hat'],
];

// Kinds of beat the engine tells apart (ClickKind in render.rs).
export const CLICK_KINDS = [
  ['accent', 'Primo movimento', 'Il battere di ogni battuta'],
  ['beat', 'Altri movimenti', 'I quarti dopo il primo'],
  ['group', 'Gruppi', 'Inizio di ogni gruppo nei tempi composti (6/8, 12/8)'],
  ['count', 'Count-in', 'I battiti del count-in dopo il primo'],
  ['sub', 'Ottavi', 'I controtempi quando il click suona in ottavi'],
];

export const DEFAULT_KIND = { db: 0, semitones: 0 };
export const clickKind = (click, kind) => ({ ...DEFAULT_KIND, ...(click.kinds?.[kind] || {}) });

/** Sound and per-beat mix as the engine wants them (linear gain, pitch ratio). */
export function clickVoice(click) {
  const kinds = Object.fromEntries(
    CLICK_KINDS.map(([k]) => {
      const { db, semitones } = clickKind(click, k);
      return [k, { gain: db <= -40 ? 0 : 10 ** (db / 20), pitch: 2 ** (semitones / 12) }];
    }),
  );
  return { sound: click.sound || 'beep', kinds, subdivide: click.eighths ? 2 : 1 };
}

export const OUTPUT_ROLES = [
  ['main', 'Main (PA)'],
  ['click', 'Click'],
  ['guide', 'Guide / Cue'],
  ['monitor', 'Solo monitor'],
  ['pad', 'Pad'],
];

// Select options for an interface with `channels` outputs.
export function outputOptions(channels) {
  const n = Math.max(2, channels || 2);
  const opts = [];
  for (let i = 0; i + 1 < n; i += 2) opts.push({ value: `stereo:${i}`, label: `Out ${i + 1}-${i + 2}` });
  for (let i = 0; i < n; i += 1) opts.push({ value: `mono:${i}`, label: `Out ${i + 1} (mono)` });
  opts.push({ value: 'off', label: 'Nessuna' });
  return opts;
}

export const routeValue = (r) => (r?.mode === 'off' ? 'off' : `${r?.mode || 'stereo'}:${r?.start || 0}`);

export function parseRoute(value) {
  if (value === 'off') return { mode: 'off', start: 0 };
  const [mode, start] = value.split(':');
  return { mode, start: Number(start) || 0 };
}
