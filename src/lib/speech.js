// Intervento / presentazione (item.playback === 'speech'): an item with only the
// gobbo. Its slides do not follow the clock: whoever leads moves them by hand, in
// the planned order, with Pag ↑/↓ (and the keys of the pedal), the buttons of the
// Palco and of the Gobbo, the Telecomando. Here the step on screen of the
// Intervento in the player: every output reads it (usePrompterOutput puts it in the
// source of the gobbo window, NDI, Leggio, local network, Telecomando, internet).
import { useSyncExternalStore } from 'react';
import { speechCues, speechPrompter } from '../shared/prompter.js';
import { isSpeechItem } from '../shared/setlists.js';

export { isSpeechItem, speechPrompter };

// { itemId, step, blank }: step = index in the order, blank = black screen (the step stays).
let state = { itemId: null, step: 0, blank: false };
const listeners = new Set();
const set = (next) => {
  state = next;
  listeners.forEach((f) => f());
};

/** The step of the Intervento `itemId`: { step, blank } (the first slide before anything moved). */
export const speechStateOf = (itemId) => (state.itemId === itemId ? state : { itemId, step: 0, blank: false });

export function useSpeechState(itemId) {
  const all = useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => state,
  );
  return all.itemId === itemId ? all : speechStateOf(itemId);
}

/** A new Intervento in the player starts from its first slide. */
export const resetSpeech = (itemId) => set({ itemId, step: 0, blank: false });

/** Shows the slide at `step` of the order of `item`. */
export function setSpeechStep(item, step) {
  const { order } = speechPrompter(item);
  if (!item || !order.length) return;
  set({ itemId: item.id, step: Math.max(0, Math.min(order.length - 1, step)), blank: false });
}

/** Black screen on / off (the step stays where it is). */
export function toggleSpeechBlank(item, on) {
  if (!item) return;
  const cur = speechStateOf(item.id);
  set({ ...cur, itemId: item.id, blank: on ?? !cur.blank });
}

/**
 * One slide forward (dir 1) or back (-1). False when there is none that way (the
 * caller may then go to the next or previous song, as Pag ↑/↓ do without an Intervento).
 * From a black screen the first press shows the slide again.
 */
export function moveSpeech(item, dir) {
  const { order } = speechPrompter(item);
  if (!item || !order.length) return false;
  const cur = speechStateOf(item.id);
  if (cur.blank) {
    set({ ...cur, itemId: item.id, blank: false });
    return true;
  }
  const step = cur.step + dir;
  if (step < 0 || step >= order.length) return false;
  set({ itemId: item.id, step, blank: false });
  return true;
}

/**
 * The gobbo of an Intervento as the outputs read it: its slides, the order as one
 * cue per step, and `manual` with the step on screen (-1 = blank). See lib/cues.js.
 */
export function speechOutput(item, st = speechStateOf(item?.id)) {
  const p = speechPrompter(item);
  const step = st.blank || !p.order.length ? -1 : Math.min(st.step, p.order.length - 1);
  return { ...p, cues: speechCues(p.order), manual: true, step };
}
