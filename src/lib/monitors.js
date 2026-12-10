// Monitor in rete (src-tauri/src/monitors.rs): LiveTools Monitor, installed on a computer
// plugged into a screen, shows the Gobbo or the Video of this computer over the local
// network, in place of NDI. Each monitor names itself; here (Impostazioni › Monitor in rete)
// the user picks what every monitor found shows. The monitor downloads the videos of the
// setlist from this computer and plays them in time with the transport sent from here; its
// Bluetooth pedal turns the slides of an Intervento as Pag ↑/↓ here.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { engineStatus, livePosition, subscribeStatus } from './engine';
import { useMediaCache } from './mediaCache';
import { isSpeechItem, moveSpeech, setSpeechStep, speechStateOf, toggleSpeechBlank } from './speech';
import { videoOf } from '../shared/media.js';

export const MONITOR_MODES = [
  ['off', 'Spento'],
  ['prompter', 'Gobbo'],
  ['video', 'Video'],
];
export const monitorModeLabel = (mode) => MONITOR_MODES.find(([k]) => k === mode)?.[1] || 'Spento';
// Milliseconds the screen of the monitor shows late (TV, projector): it shows that much ahead.
export const MONITOR_MAX_LATENCY = 500;
export const monitorLatency = (m) => Math.max(0, Math.min(MONITOR_MAX_LATENCY, Number(m?.latency) || 0));

// ---------- What the network says (monitors found, links) ----------

let net = { beacons: [], links: [], scanError: null };
const listeners = new Set();
const cmdListeners = new Set();
const setNet = (patch) => {
  net = { ...net, ...patch };
  listeners.forEach((f) => f());
};

listen('monitor-net', (e) => {
  const m = e.payload || {};
  if (m.t === 'beacons') setNet({ beacons: m.beacons || [] });
  else if (m.t === 'links') setNet({ links: m.links || [] });
  else if (m.t === 'cmd') cmdListeners.forEach((f) => f(m));
}).catch(() => {});

export function useMonitorNet() {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => net,
  );
}

// The beacons are listened to while someone needs them (monitors in use, the settings open).
let scanUsers = 0;
export function useMonitorScan(on) {
  useEffect(() => {
    if (!on) return undefined;
    scanUsers += 1;
    if (scanUsers === 1)
      invoke('monitor_scan', { on: true })
        .then((beacons) => setNet({ beacons, scanError: null }))
        .catch((e) => setNet({ scanError: String(e) }));
    return () => {
      scanUsers -= 1;
      if (!scanUsers) invoke('monitor_scan', { on: false }).catch(() => {});
    };
  }, [on]);
}

/** Shows the name of a monitor on its screen for a few seconds. */
export const identifyMonitor = (addr) => invoke('monitor_identify', { addr });

// ---------- What the monitors show ----------

/**
 * The video of the song loaded for the monitors (usePlayer, with the `video-source` of the
 * windows): storage paths in place of the local files, the monitor has its own copies.
 */
export function setMonitorVideo(payload) {
  invoke('monitor_publish', { key: 'video', value: payload }).catch(() => {});
}

// The transport: sent when it starts, stops, changes song or jumps, and once a second while
// it plays (the monitor runs its own clock from it).
function useTransport(active) {
  useEffect(() => {
    if (!active) return undefined;
    let last = null;
    const send = () => {
      const s = engineStatus();
      last = { songId: s.songId || null, playing: !!s.playing, waiting: !!s.waiting, position: livePosition(), rate: s.rate || 1, at: Date.now() };
      invoke('monitor_publish', { key: 'transport', value: last }).catch(() => {});
    };
    const off = subscribeStatus((s) => {
      if (!last || (s.songId || null) !== last.songId || !!s.playing !== last.playing || !!s.waiting !== last.waiting || (s.rate || 1) !== last.rate) return send();
      const runs = last.playing && !last.waiting;
      const expected = runs ? last.position + ((Date.now() - last.at) / 1000) * last.rate : last.position;
      if (Math.abs(livePosition() - expected) > 0.04 || Date.now() - last.at > (runs ? 1000 : 3000)) send();
      return undefined;
    });
    send();
    return off;
  }, [active]);
}

// The videos of the setlist and its picture, offered to the monitors as soon as they are on
// this computer: they download them before they are needed.
function useMedia(active, setlist, items) {
  const cache = useMediaCache();
  const files = [];
  if (active) {
    items.forEach((it) => {
      const v = videoOf(it);
      if (v) files.push({ path: v.path, size: v.size ?? null, name: it.title || v.name || '' });
    });
    const img = setlist?.screenImage;
    if (img?.path) files.push({ path: img.path, size: img.size ?? null, name: 'Immagine della scaletta' });
  }
  const ready = files.map((f) => (cache[f.path]?.ready ? 1 : 0)).join('');
  const key = JSON.stringify(files);
  useEffect(() => {
    if (!active) return;
    invoke('monitor_media', { files: JSON.parse(key) }).catch(() => {});
  }, [active, key, ready]);
}

const sameMonitor = (a, b) => a.name === b.name && a.addr === b.addr;

/**
 * Connects the monitors chosen in the settings, keeps their address and name as the network
 * says, and sends them what they show; the pedal of a monitor turns the slides of an
 * Intervento. Notices when a monitor in use comes and goes.
 */
export function useMonitors({ settings, update, player, prompter, setlist, items, notify }) {
  const { beacons, links } = useMonitorNet();
  const saved = settings.monitors.list;
  const used = Object.entries(saved).filter(([, m]) => m.mode === 'prompter' || m.mode === 'video');
  const active = used.length > 0;
  useMonitorScan(active);

  // Address and name of the monitors in use, as their beacons say (DHCP gives new addresses).
  // A monitor added by its address (Impostazioni) that is heard now takes its own id.
  useEffect(() => {
    const changed = {};
    const gone = [];
    beacons.forEach((b) => {
      const host = b.addr.replace(/:\d+$/, '');
      const manual = Object.keys(saved).find((id) => id.startsWith('addr:') && [b.addr, host].includes(saved[id].addr));
      const m = saved[b.id] || (manual && saved[manual]);
      if (manual) gone.push(manual);
      if (m && (manual || !sameMonitor(m, { name: b.name, addr: b.addr }))) changed[b.id] = { ...m, name: b.name, addr: b.addr };
    });
    if (!Object.keys(changed).length) return;
    update((s) => {
      const list = { ...s.monitors.list, ...changed };
      gone.forEach((id) => delete list[id]);
      return { monitors: { ...s.monitors, list } };
    });
  }, [beacons, saved, update]);

  const list = used.map(([id, m]) => ({ id, addr: m.addr || '', mode: m.mode, latency: monitorLatency(m) })).filter((a) => a.addr);
  const assign = JSON.stringify(list);
  useEffect(() => {
    invoke('monitor_assign', { list: JSON.parse(assign) }).catch(() => {});
  }, [assign]);

  useTransport(active);
  useMedia(active, setlist, items);
  useEffect(() => {
    invoke('monitor_publish', { key: 'prompter', value: prompter || null }).catch(() => {});
  }, [prompter]);

  // The pedal of a monitor: as Pag ↑/↓ here in an Intervento (past its ends, the song changes).
  const ctx = useRef(null);
  ctx.current = { player };
  useEffect(() => {
    const onCmd = ({ cmd, args }) => {
      const p = ctx.current.player;
      const a = args || {};
      if (cmd !== 'slide') return;
      const it = p.loadedItem;
      if (!isSpeechItem(it)) return;
      // A presentation remote ("." / "B") switches the black screen on and off.
      if (a.blank === 'toggle') toggleSpeechBlank(it, !speechStateOf(it.id).blank);
      else if (a.blank != null) toggleSpeechBlank(it, !!a.blank);
      else if (Number.isInteger(a.step)) setSpeechStep(it, a.step);
      else if ((a.dir === 1 || a.dir === -1) && !moveSpeech(it, a.dir) && a.edge) p.step(a.dir);
    };
    cmdListeners.add(onCmd);
    return () => cmdListeners.delete(onCmd);
  }, []);

  // A monitor in use that comes or goes: said in the status bar.
  const seen = useRef({});
  useEffect(() => {
    const was = seen.current;
    const now = {};
    links.forEach((l) => {
      now[l.id] = l.connected;
      const name = l.name || saved[l.id]?.name || 'Monitor';
      if (l.connected && was[l.id] === false) notify(`Monitor “${name}” collegato (${monitorModeLabel(l.mode)})`);
      if (!l.connected && was[l.id] === true) notify(`Monitor “${name}” scollegato`, true);
    });
    seen.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [links]);
}
