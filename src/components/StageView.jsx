import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatDuration, formatEventDate, isSeparator, isSpeechItem, itemDuration, PLAYBACK_TYPES } from '../shared/setlists.js';
import SpeechStage from './SpeechStage';
import { audioApart, compareGroups, groupLabel, isVideoItem, PAD_FADE_MAX, PAD_HOLD_MAX, PAD_LEAD_MAX, padHoldOf, padLeadOf, regionsOf, rehearsalGroup, VIDEO_FADE_MAX, videoFades } from '../shared/media.js';
import { groupMixKey } from '../lib/usePlayer';
import { keyLabel } from '../shared/music.js';
import { animateWhilePlaying, engine, engineStatus, livePosition, useBeatDisplay, useEngineStatus } from '../lib/engine';
import { laneColor } from '../lib/lanes';
import { downloadProgress, ensureItems, itemCacheState, mediaOf, useMediaCache, usePeaks } from '../lib/mediaCache';
import { GRID_RESOLUTIONS, gridLines, jumpTime, jumpToSection, JUMP_QUANTS, nearestBarIndex, nearestLine, SECTION_NAMES, sectionIndexAt } from '../lib/sections';
import { useSections } from '../lib/useSections';
import { getMix, useMix } from '../lib/settings';
import { baseBpm, LINK_RESET, MAX_TEMPO_DELTA, MAX_TRANSPOSE, PAD_KEYS, playedKey, setItemFields, songChange, TRANSITIONS, transitionLabel, transitionOf } from '../lib/songChange';
import TransitionsView from './TransitionsView';
import Icon from './Icon';
import { useOutputOpen } from '../lib/outputs';
import Fader from './Fader';
import Meter from './Meter';
import Toolbar, { ToolGroup } from './Toolbar';
import { setActiveScene, useScenes } from '../lib/scenes';
import { longPressed, openContextMenu } from './ContextMenu';

const same = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-3;
const clock = (sec) => {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const dbText = (db) => (db <= -60 ? '-∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);
const clampZoom = (z) => Math.round(Math.max(1, Math.min(32, z)) * 100) / 100;
// A manual scroll of the waveform holds back the playhead following for this long (ms).
const FOLLOW_PAUSE = 3000;
const MIN_LINE_GAP = 5; // px between two lines of the grid
const MIN_LABEL_GAP = 34; // px between two bar numbers
const BUBBLE_H = 34; // px of the row of the sections over the waveform
const DOUBLE_TAP = 400; // ms between the two clicks or touches that load a tile

// The jump or loop waiting in the engine, as primitives (stable between two status updates).
function useJump() {
  const at = useEngineStatus((s) => s.jump?.at ?? null);
  const to = useEngineStatus((s) => s.jump?.to ?? null);
  const repeat = useEngineStatus((s) => !!s.jump?.repeat);
  return { at, to, repeat };
}

// The leds of the beats: under bar.beat on the desktop; on the tablet in the box of the
// time signature (stage.css shows one of the two), to leave room on the top bar.
// Written by useBeatDisplay in the frame of the beat (a React render lit them a frame late).
function Leds() {
  const { beats, leds } = useBeatDisplay();
  return (
    <span className="st-leds" aria-hidden="true" ref={leds}>
      {Array.from({ length: Math.min(beats, 12) }, (_, i) => (
        <i key={i} className={i === 0 ? 'first' : undefined} />
      ))}
    </span>
  );
}

function Clock({ duration }) {
  const { text } = useBeatDisplay();
  const total = useEngineStatus((s) => s.duration) || duration || 0;
  const pos = useEngineStatus((s) => Math.floor(Math.max(0, s.position)));
  return (
    <div className="st-lcd st-clock">
      <div className="st-lcd-cell">
        <span className="st-bars" ref={text} />
        <Leds />
      </div>
      <div className="st-lcd-cell st-time" title="Tempo trascorso e rimanente">
        <span>{clock(pos)}</span>
        <span className="st-left">-{clock(total - pos)}</span>
      </div>
    </div>
  );
}

// The top bar, as the transport of Playback: tempo, time, back to start, play,
// the song loaded and on the right the commands of the view.
// Scene del mix (lib/scenes.js): which one plays, beside the setlist; made in the Arrangement.
function StageScene() {
  const { list, active } = useScenes();
  if (!list.length) return null;
  const now = list.find((s) => s.id === active);
  return (
    <label className={`st-tool st-setlist st-scene ${now ? 'is-on' : ''}`} title={now ? `Scena del mix: ${now.name}` : 'Scena del mix: Base (il mix salvato dei brani)'}>
      <Icon name="layers" size={18} />
      <select
        value={active || ''}
        aria-label="Scena del mix"
        onChange={(e) => {
          setActiveScene(e.target.value || null);
          e.target.blur();
        }}
      >
        <option value="">Base</option>
        {list.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function TopBar({ item, player, editable, editing, setEditing, setlists, setlistId, onSetlist, onVideoOutput, tools }) {
  const videoOpen = useOutputOpen('video');
  const fadeTarget = useEngineStatus((s) => s.fadeTarget ?? 1);
  const fade = useEngineStatus((s) => s.fade ?? 1);
  const playing = useEngineStatus((s) => s.playing);
  const waiting = useEngineStatus((s) => s.waiting);
  const loaded = player.loaded;
  const tempo = loaded?.tempo?.segments?.find((s) => !s.countIn);
  const change = songChange(item);
  const bpm = tempo && isLoadedRate(loaded, item) ? Math.round(tempo.bpm * (loaded.rate || 1) * 10) / 10 : change.bpm || item?.bpm;
  const key = playedKey(item);
  const timeSig = tempo?.timeSig || item?.timeSig;
  const isLoaded = !!loaded && loaded.itemId === item?.id;
  return (
    <header className="st-top">
      <div className="st-lcd st-tempo" title="Metro e tempo">
        <span className="st-lcd-big">{timeSig || '–'}</span>
        <span className="st-lcd-small">{bpm ? `${bpm} BPM` : '– BPM'}</span>
        <Leds />
      </div>
      <Clock duration={loaded?.duration} />
      <button className="st-round st-back" onClick={() => engine.locate(0)} disabled={!isLoaded || playing} title="Torna all’inizio (a brano fermo)" aria-label="Torna all’inizio" data-midi="stage.back">
        <Icon name="to-start" size={20} />
      </button>
      <button className={`st-play ${playing ? (waiting ? 'is-wait' : 'is-on') : ''}`} onClick={() => player.toggle(item)} disabled={!item} title="Play / Stop (Spazio)" aria-label={playing ? 'Stop' : 'Play'} data-midi="transport.play" data-midi-name="Play / Stop">
        <Icon name={playing ? 'stop' : 'play'} size={30} />
      </button>
      <button
        className={`st-round st-fade ${fadeTarget < 0.5 ? 'is-on' : ''}`}
        onClick={player.toggleFade}
        disabled={!playing}
        title={fadeTarget < 0.5 ? 'Riporta dentro le tracce (F)' : 'Sfuma le tracce: click e pad restano (F)'}
        aria-label="Fade delle tracce"
        data-midi="stage.fade"
        data-midi-name="Fade"
        style={{ '--fade': fade }}
      >
        <span>{fadeTarget < 0.5 ? 'IN' : 'FADE'}</span>
      </button>
      <button
        className={`st-round st-pad-btn ${player.padOn ? 'is-on' : ''}`}
        onClick={player.togglePad}
        title={player.padKey == null ? 'Pad: il brano non ha una tonalità (sceglila nel mixer)' : `Pad in ${PAD_KEYS[player.padKey]} (P)`}
        aria-pressed={player.padOn}
        aria-label="Pad"
        data-midi="pad.toggle"
        data-midi-name="Pad acceso / spento"
      >
        <span>PAD</span>
      </button>
      <div className="st-song">
        <h1 className="ellipsis">{item?.title || 'Nessun brano'}</h1>
        <div className="st-facts">
          {key && <b className="st-key">{keyLabel(key)}</b>}
          {change.changed && (
            <span className="tag st-change" title="Tonalità o tempo cambiati per questa scaletta">
              {[change.semitones && `${change.semitones > 0 ? '+' : ''}${change.semitones} st`, change.rate !== 1 && `${change.bpm} BPM`].filter(Boolean).join(' · ')}
            </span>
          )}
          {item?.artist && <span className="ellipsis">{item.artist}</span>}
          {item && !isLoaded && <span className="tag">Da caricare</span>}
        </div>
      </div>
      {/* A function: the caller lays out the commands itself (tablet), Modifica and the setlist included. */}
      {typeof tools === 'function' ? (
        <div className="st-top-tools">{tools({ editable, editing, setEditing })}</div>
      ) : (
        <div className="st-top-tools">
          {onVideoOutput && (
            <button
              className={`st-tool ${videoOpen ? 'is-on' : ''}`}
              onClick={onVideoOutput}
              aria-pressed={videoOpen}
              title={videoOpen ? 'Chiudi l’uscita video (F4)' : 'Apri l’uscita video a schermo intero, sul secondo schermo se c’è (F4)'}
            >
              <Icon name="monitor" size={18} />
              <span>Video</span>
            </button>
          )}
          {editable && (
            <button className={`st-tool ${editing ? 'is-on' : ''}`} onClick={() => setEditing(!editing)} aria-pressed={editing} title="Crea e sposta le sezioni sulla forma d’onda">
              <Icon name="edit" size={18} />
              <span>{editing ? 'Fine' : 'Modifica'}</span>
            </button>
          )}
          <StageScene />
          <label className="st-tool st-setlist" title="Scaletta">
            <Icon name="list-music" size={18} />
            <select
              value={setlistId || ''}
              aria-label="Scaletta"
              onChange={(e) => {
                onSetlist(e.target.value);
                e.target.blur();
              }}
            >
              {setlists?.map((s) => (
                <option key={s.id} value={s.id}>
                  {[s.title || 'Senza titolo', s.event?.date && formatEventDate(s.event)].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </label>
          {tools}
        </div>
      )}
    </header>
  );
}

// The tempo map of the engine is that of the song loaded: its speed applies only to it.
const isLoadedRate = (loaded, item) => !!loaded && loaded.itemId === item?.id;

const TRANSITION_ICON = {
  cue: 'skip-forward',
  stay: 'stop',
  autolink: 'play',
  overlap: 'layers',
  crossfade: 'merge',
};

// A small menu under the element that opened it; a touch outside closes it.
function Popover({ anchor, onClose, children }) {
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, window.innerWidth - 288));
  return (
    <div className="st-pop-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="st-pop" style={{ left, top: r.bottom + 6 }} role="dialog">
        {children}
      </div>
    </div>
  );
}

// Transition from a song to the next, as the circles of Playback.
function TransitionMenu({ item, settings, onPick }) {
  const own = TRANSITIONS.some((t) => t[0] === item.transition);
  return (
    <div className="st-pop-list">
      <strong className="st-pop-title">Dopo “{item.title}”</strong>
      {TRANSITIONS.map(([k, label, hint]) => (
        <button key={k} className={`st-pop-item ${own && item.transition === k ? 'is-on' : ''}`} onClick={() => onPick(k)}>
          <Icon name={TRANSITION_ICON[k]} size={14} />
          <span>
            <b>{label}</b>
            <small>{hint}</small>
          </span>
        </button>
      ))}
      <button className={`st-pop-item ${own ? '' : 'is-on'}`} onClick={() => onPick(null)}>
        <Icon name="settings" size={14} />
        {isVideoItem(item) ? (
          <span>
            <b>Predefinita</b>
            <small>Per un video: AutoLink, a fine video parte subito il successivo</small>
          </span>
        ) : (
          <span>
            <b>Come l’auto-avanzamento</b>
            <small>{settings.autoAdvance ? 'Acceso su questo computer: prepara il prossimo' : 'Spento su questo computer: resta nel brano'}</small>
          </span>
        )}
      </button>
    </div>
  );
}

// A video item: fades of picture and sound (of the picture only when the sound was set
// apart in Transizioni), and the pad of the next song's key
// before the end of the video (a song without intro can start straight away).
function VideoMenu({ item, next, onChange }) {
  const fades = videoFades(item);
  const apart = audioApart(item);
  const lead = padLeadOf(item) || 0;
  const hold = padHoldOf(item);
  const nextKey = next ? playedKey(next) : '';
  const round = (v) => Math.round(v * 10) / 10;
  const step = (label, value, unit, set, { min = 0, max, by, off }) => (
    <div className="st-pop-row">
      <span>{label}</span>
      <button className="btn btn-sm btn-icon" onClick={() => set(round(Math.max(min, value - by)))} disabled={value <= min} aria-label={`${label}: meno`}>
        <Icon name="minus" size={14} />
      </button>
      <b className="st-pop-val">{value === 0 && off ? off : `${value} ${unit}`}</b>
      <button className="btn btn-sm btn-icon" onClick={() => set(round(Math.min(max, value + by)))} disabled={value >= max} aria-label={`${label}: più`}>
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
  return (
    <div className="st-pop-list">
      <strong className="st-pop-title">{item.title}</strong>
      {step(apart ? 'Entrata immagine' : 'Entrata', fades.in, 's', (v) => onChange({ videoFadeIn: v }), { max: VIDEO_FADE_MAX, by: 0.5, off: 'Netta' })}
      {step(apart ? 'Uscita immagine' : 'Uscita', fades.out, 's', (v) => onChange({ videoFadeOut: v }), { max: VIDEO_FADE_MAX, by: 0.5, off: 'Netta' })}
      {step('Pad', lead, 's prima della fine', (v) => onChange({ padLead: v || null }), { max: PAD_LEAD_MAX, by: 1, off: 'No' })}
      {lead > 0 && step('Nel brano', hold?.hold || 0, 's poi sfuma', (v) => onChange({ padHold: v || null }), { max: PAD_HOLD_MAX, by: 1, off: 'Fino a PAD' })}
      {hold && step('Sfumatura', hold.fadeOut, 's', (v) => onChange({ padFadeOut: v }), { min: 0.5, max: PAD_FADE_MAX, by: 0.5 })}
      <p className="st-pop-hint">
        {apart ? 'L’immagine sfuma dal nero e verso il nero; l’audio ha valori suoi (pagina Transizioni).' : 'Immagine e suono del video sfumano dal nero e verso il nero (separali nella pagina Transizioni).'}{' '}
        {next
          ? nextKey
            ? `Il pad entra in ${keyLabel(nextKey)}, la tonalità di “${next.title}”, e continua nel brano: ${
                hold ? `dopo ${hold.hold} s sfuma in ${hold.fadeOut} s (PAD lo spegne prima).` : 'spegnilo con PAD.'
              }`
            : `“${next.title}” non ha una tonalità: il pad non saprebbe quale nota dare.`
          : 'Dopo il video non c’è un brano.'}{' '}
        Vale per tutta la band.
      </p>
    </div>
  );
}

// Key and tempo of a song for this setlist, rendered offline as Playback does.
function ChangeMenu({ item, onChange }) {
  const change = songChange(item);
  const base = baseBpm(item);
  const bpm = Number(item.tempoBpm) > 0 ? Number(item.tempoBpm) : base;
  const key = playedKey(item);
  const setKey = (st) =>
    onChange({
      transpose: st ? Math.max(-MAX_TRANSPOSE, Math.min(MAX_TRANSPOSE, st)) : null,
    });
  const setBpm = (v) => {
    const b = Math.round(Math.max(base - MAX_TEMPO_DELTA, Math.min(base + MAX_TEMPO_DELTA, v)) * 10) / 10;
    onChange({ tempoBpm: Math.abs(b - base) < 0.05 ? null : b });
  };
  return (
    <div className="st-pop-list">
      <strong className="st-pop-title">{item.title}</strong>
      <div className="st-pop-row">
        <span>Tonalità</span>
        <button className="btn btn-sm btn-icon" onClick={() => setKey(change.semitones - 1)} disabled={change.semitones <= -MAX_TRANSPOSE} aria-label="Mezzo tono sotto">
          <Icon name="minus" size={14} />
        </button>
        <b className="st-pop-val">
          {key ? keyLabel(key) : `${change.semitones > 0 ? '+' : ''}${change.semitones} st`}
          {key && change.semitones !== 0 && <small> {`${change.semitones > 0 ? '+' : ''}${change.semitones}`}</small>}
        </b>
        <button className="btn btn-sm btn-icon" onClick={() => setKey(change.semitones + 1)} disabled={change.semitones >= MAX_TRANSPOSE} aria-label="Mezzo tono sopra">
          <Icon name="plus" size={14} />
        </button>
      </div>
      <div className="st-pop-row">
        <span>Tempo</span>
        <button className="btn btn-sm btn-icon" onClick={() => setBpm(bpm - 1)} disabled={!base || bpm <= base - MAX_TEMPO_DELTA} aria-label="1 BPM in meno">
          <Icon name="minus" size={14} />
        </button>
        <b className="st-pop-val">{bpm ? `${bpm} BPM` : '–'}</b>
        <button className="btn btn-sm btn-icon" onClick={() => setBpm(bpm + 1)} disabled={!base || bpm >= base + MAX_TEMPO_DELTA} aria-label="1 BPM in più">
          <Icon name="plus" size={14} />
        </button>
      </div>
      <p className="st-pop-hint">
        Le tracce si rielaborano una volta su ogni computer; click, guide e cue cambiano solo tempo. Vale per tutta la band.
        {!base && ' Per cambiare il tempo il brano deve avere un BPM.'}
      </p>
      <button className="btn btn-sm btn-ghost" onClick={() => onChange({ transpose: null, tempoBpm: null })} disabled={!change.changed}>
        <Icon name="undo" size={13} /> Originale
      </button>
    </div>
  );
}

// The setlist as a row of tiles, with the transition between two songs (Playback):
// a touch on the circle chooses it, the button of a tile its key and tempo.
function SetlistRow({ items, numbers, player, selectedId, liveItemId, onSelect, settings, setlistId, canEdit, notify }) {
  const cache = useMediaCache();
  const playing = useEngineStatus((s) => s.playing);
  const nextId = useEngineStatus((s) => s.next?.songId ?? null);
  const loadedId = player.loaded?.itemId;
  const row = useRef(null);
  const [menu, setMenu] = useState(null); // { kind: 'transition' | 'change', id, anchor }
  // Two clicks or touches on the same tile within DOUBLE_TAP load it: dblclick never reaches a touch screen.
  const lastTap = useRef({ id: null, at: 0 });
  const tapTile = (it, isLoaded) => {
    const now = performance.now();
    const double = lastTap.current.id === it.id && now - lastTap.current.at < DOUBLE_TAP;
    lastTap.current = double ? { id: null, at: 0 } : { id: it.id, at: now };
    onSelect(it.id);
    if (double && !playing && !isLoaded) player.load(it);
  };
  useEffect(() => {
    row.current?.querySelector('.is-loaded')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [loadedId]);
  const write = (id, patch) => setItemFields(setlistId, id, patch).catch((e) => notify(`Non salvato: ${e?.message || e}`, true));
  const menuItem = menu && items.find((i) => i.id === menu.id);
  const songAfter = (id) => {
    const list = items.filter((i) => !isSeparator(i));
    return list[list.findIndex((i) => i.id === id) + 1] || null;
  };
  // Right click / long press on the circle: the transitions straight away.
  const transitionMenu = (e, it) =>
    canEdit &&
    openContextMenu(
      e,
      [
        ...TRANSITIONS.map(([k, label, hint]) => ({ label, hint, icon: TRANSITION_ICON[k], checked: it.transition === k, onSelect: () => write(it.id, { transition: k, ...LINK_RESET }) })),
        '-',
        {
          label: isVideoItem(it) ? 'Predefinita (AutoLink)' : 'Come l’auto-avanzamento',
          icon: 'settings',
          checked: !TRANSITIONS.some((t) => t[0] === it.transition),
          onSelect: () => write(it.id, { transition: null, ...LINK_RESET }),
        },
      ],
      { title: `Dopo “${it.title}”` },
    );
  // Right click / long press on a tile: load, play, key and tempo, transition, download.
  const tileMenu = (e, it, isLoaded, st) => {
    const anchor = e.currentTarget;
    const change = songChange(it);
    const video = isVideoItem(it);
    const after = songAfter(it.id);
    openContextMenu(
      e,
      [
        { label: 'Seleziona', icon: 'pointer', onSelect: () => onSelect(it.id), disabled: it.id === selectedId },
        !isLoaded && { label: 'Carica nel player', icon: 'download', onSelect: () => player.load(it), disabled: playing, hint: playing ? 'Ferma il brano in corso per caricarlo' : undefined },
        isLoaded
          ? { label: playing ? 'Stop' : 'Play', icon: playing ? 'stop' : 'play', keys: 'Spazio', onSelect: () => player.toggle(it) }
          : { label: 'Carica e suona', icon: 'play', onSelect: () => player.launch(it), disabled: playing },
        '-',
        canEdit && !isSpeechItem(it) && { label: video ? 'Dissolvenze e pad…' : 'Tonalità e tempo…', icon: 'sliders', onSelect: () => setMenu({ kind: 'change', id: it.id, anchor }) },
        canEdit && !video && change.changed && { label: 'Torna a tonalità e tempo originali', icon: 'undo', onSelect: () => write(it.id, { transpose: null, tempoBpm: null }) },
        canEdit && after && { label: `Transizione verso “${after.title}”…`, icon: TRANSITION_ICON[transitionOf(it, settings)] || 'link', onSelect: () => setMenu({ kind: 'transition', id: it.id, anchor }) },
        '-',
        (st === 'partial' || st === 'error') && {
          label: st === 'error' ? 'Riprova a scaricare i file' : 'Scarica i file su questo dispositivo',
          icon: 'download',
          onSelect: () => ensureItems([it]).catch((err) => notify(`Download non riuscito: ${err?.message || err}`, true)),
        },
      ],
      { title: `${numbers[it.id]} · ${it.title}` },
    );
  };
  let prev = null;
  return (
    <nav className="st-tiles" ref={row} aria-label="Scaletta">
      {items.map((it) => {
        if (isSeparator(it)) {
          return (
            <div key={it.id} className="st-tile-sep" title={it.title}>
              <span className="ellipsis">{it.title}</span>
              {it.duration > 0 && <span>{formatDuration(it.duration)}</span>}
            </div>
          );
        }
        const before = prev;
        prev = it;
        const st = itemCacheState(it, cache);
        const pct = st === 'downloading' ? Math.round(downloadProgress(mediaOf(it), cache) * 100) : null;
        const isLoaded = it.id === loadedId;
        const change = songChange(it);
        const key = playedKey(it);
        const mode = before && transitionOf(before, settings);
        const armed = !!before && nextId === it.id && before.id === loadedId;
        const bpm = change.bpm || it.bpm;
        // While a song plays a touch only selects: it never cuts the music.
        return (
          <div key={it.id} className="st-tile-wrap">
            {before && (
              <button
                onContextMenu={(e) => transitionMenu(e, before)}
                className={`st-link st-link-${mode} ${TRANSITIONS.some((t) => t[0] === before.transition) ? 'is-own' : ''} ${armed ? 'is-armed' : ''}`}
                onClick={(e) =>
                  setMenu({
                    kind: 'transition',
                    id: before.id,
                    anchor: e.currentTarget,
                  })
                }
                disabled={!canEdit}
                title={`${transitionLabel(mode)}${armed ? ': pronta' : ''}${canEdit ? ' · tocca per cambiare' : ''}`}
                aria-label={`Transizione: ${transitionLabel(mode)}`}
              >
                <Icon name={TRANSITION_ICON[mode]} size={11} />
              </button>
            )}
            <div onContextMenu={(e) => tileMenu(e, it, isLoaded, st)} className={`st-tile ${isLoaded ? 'is-loaded' : ''} ${it.id === selectedId ? 'is-selected' : ''} ${pct != null ? 'is-downloading' : ''}`}>
              <button
                className="st-tile-main"
                onClick={() => tapTile(it, isLoaded)}
                data-midi={`song.${numbers[it.id]}`}
                data-midi-name={`Carica il brano ${numbers[it.id]}`}
                data-midi-press="double"
                title={playing && !isLoaded ? 'Il brano in corso continua: ferma per caricare questo' : `Doppio clic per caricare · clic destro o tocco lungo: altre azioni${st === 'partial' || st === 'error' ? ' (i file vengono scaricati)' : ''}`}
              >
                <span className="st-tile-top">
                  <span className="st-tile-num">{numbers[it.id]}</span>
                  {isVideoItem(it) && <Icon name="video" size={13} />}
                  {isSpeechItem(it) && <Icon name="lyrics" size={13} />}
                  {key && <b className={`st-tile-key ${change.semitones ? 'is-changed' : ''}`}>{keyLabel(key)}</b>}
                  {it.id === liveItemId && <span className="tag tag-live">LIVE</span>}
                </span>
                <strong className="ellipsis">{it.title}</strong>
                <span className="st-tile-sub ellipsis">
                  {pct != null
                    ? `Download ${pct}%`
                    : [bpm && `${bpm} BPM${change.rate !== 1 ? ' *' : ''}`, itemDuration(it) > 0 && formatDuration(itemDuration(it)), it.playback && PLAYBACK_TYPES[it.playback]?.label].filter(Boolean).join(' · ')}
                </span>
              </button>
              {/* Files not on this computer yet: downloaded when the song is loaded. */}
              {(st === 'partial' || st === 'error') && (
                <span className={`st-tile-dl ${st === 'error' ? 'is-error' : ''}`} title={st === 'error' ? 'Download non riuscito: doppio clic per riprovare' : 'Non scaricato su questo computer'}>
                  <Icon name="download" size={13} />
                </span>
              )}
              {pct != null && (
                <span className="st-tile-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Download di ${it.title}`}>
                  <span style={{ width: `${pct}%` }} />
                </span>
              )}
              {canEdit && !isSpeechItem(it) && (
                <button
                  className="st-tile-more"
                  onClick={(e) =>
                    setMenu({
                      kind: 'change',
                      id: it.id,
                      anchor: e.currentTarget,
                    })
                  }
                  title={isVideoItem(it) ? 'Dissolvenze e pad del video' : 'Tonalità e tempo'}
                  aria-label={isVideoItem(it) ? 'Dissolvenze e pad del video' : 'Tonalità e tempo'}
                >
                  <Icon name="sliders" size={13} />
                </button>
              )}
            </div>
          </div>
        );
      })}
      {menuItem && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)}>
          {menu.kind === 'transition' ? (
            <TransitionMenu
              item={menuItem}
              settings={settings}
              onPick={(k) => {
                write(menuItem.id, { transition: k, ...LINK_RESET });
                setMenu(null);
              }}
            />
          ) : isVideoItem(menuItem) ? (
            <VideoMenu item={menuItem} next={songAfter(menuItem.id)} onChange={(patch) => write(menuItem.id, patch)} />
          ) : (
            <ChangeMenu item={menuItem} onChange={(patch) => write(menuItem.id, patch)} />
          )}
        </Popover>
      )}
    </nav>
  );
}

// Lines of the grid in the canvas. Zoomed out they thin out instead of filling
// it: the beats leave room to the bars, the bars keep one every 2, 4, 8…
function gridToDraw(lines, secPerPx) {
  const gap = (list) => (list.length > 1 ? (list.at(-1).t - list[0].t) / (list.length - 1) / secPerPx : Infinity);
  const thin = (list, min) => {
    const step = 2 ** Math.max(0, Math.ceil(Math.log2(min / gap(list))));
    return list.filter((_, i) => i % step === 0);
  };
  const list = gap(lines) < MIN_LINE_GAP ? lines.filter((b) => b.inBar === 0) : lines;
  const drawn = thin(list, MIN_LINE_GAP);
  return {
    drawn,
    numbered: thin(
      drawn.filter((b) => b.inBar === 0),
      MIN_LABEL_GAP,
    ),
  };
}

// Overview of the song: the stems summed in one waveform, under the row of the sections.
// The canvas is as wide as the window on the song, whatever the zoom: it is drawn
// only when it changes or scrolls; the playhead moves through the DOM.
function drawOverview(canvas, { tracks, peaks, regions, duration, width: w, height: h, left, zoom, lines }) {
  if (!w || !h) return;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!(duration > 0)) return;
  const levels = new Float32Array(Math.ceil(w));
  const secPerPx = duration / (w * zoom);
  const t0 = left * secPerPx;
  const grid = lines && gridToDraw(lines, secPerPx);
  const xOf = (t) => Math.round((t - t0) / secPerPx);
  grid?.drawn.forEach((b) => {
    const x = xOf(b.t);
    if (x < 0 || x > w) return;
    ctx.fillStyle = b.inBar === 0 ? 'rgba(255, 255, 255, 0.2)' : 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(x, BUBBLE_H, 1, h - BUBBLE_H);
  });
  tracks.forEach(({ stem, local }) => {
    const role = stem.role || 'main';
    const p = local && peaks[local];
    if (!p || role === 'click' || role === 'guide' || stem.generated === 'cues') return;
    const pieces = regions[stem.id]?.length ? regions[stem.id] : [{ at: 0, from: 0 }];
    pieces.forEach((r) => {
      if (r.muted) return;
      const from = r.from || 0;
      const len = r.len ?? Math.max(0, p.duration - from);
      const x0 = Math.max(0, Math.floor((r.at - t0) / secPerPx));
      const x1 = Math.min(levels.length, Math.ceil((r.at + len - t0) / secPerPx));
      for (let x = x0; x < x1; x += 1) {
        const a = Math.floor((t0 + x * secPerPx - r.at + from) * p.pps);
        const b = Math.max(a + 1, Math.floor((t0 + (x + 1) * secPerPx - r.at + from) * p.pps));
        for (let k = Math.max(0, a); k < Math.min(p.peaks.length, b); k += 1) if (p.peaks[k] > levels[x]) levels[x] = p.peaks[k];
      }
    });
  });
  ctx.fillStyle = 'rgba(244, 244, 245, 0.7)';
  const top = BUBBLE_H + 4;
  const mid = top + (h - top) / 2;
  levels.forEach((v, x) => {
    const a = (v / 255) * ((h - top) / 2 - 3);
    if (a > 0.3) ctx.fillRect(x, mid - a, 1, a * 2);
  });
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.font = '600 10px system-ui, sans-serif';
  grid?.numbered.forEach((b) => {
    const x = xOf(b.t);
    if (x >= -MIN_LABEL_GAP && x <= w) ctx.fillText(String(b.bar), x + 3, h - 4);
  });
}

// The waveform with the sections on it, as in Playback: a touch on a section
// queues the jump there, the loop icon of the section in progress repeats it.
function Overview({ loaded, item, sections, index, beats, jump, onSeek, onSection, onLoop, edit, settings, update, onMenu, onSectionMenu }) {
  const peaks = usePeaks();
  const [drag, setDrag] = useState(null); // { index, bar } of the marker being dragged
  const canvas = useRef(null);
  const scroller = useRef(null);
  const head = useRef(null);
  const played = useRef(null);
  const paint = useRef(() => {});
  const left = useRef(0); // scroll of the waveform, known even when the browser is clamping it
  const userAt = useRef(0); // when the user last scrolled by hand
  const lastPos = useRef(null);
  const anchorX = useRef(null); // Ctrl+wheel: the point of the window that stays put on the next zoom
  const duration = loaded?.duration || 0;
  const regions = useMemo(() => regionsOf(item), [item]);
  const tracks = loaded?.tracks;
  const zoom = clampZoom(settings.stageZoom);
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  const lines = useMemo(() => (settings.stageGrid ? gridLines(beats, settings.stageGridRes) : null), [beats, settings.stageGrid, settings.stageGridRes]);

  const scrollTo = (x) => {
    const el = scroller.current;
    el.scrollLeft = x;
    left.current = el.scrollLeft;
  };

  useEffect(() => {
    const c = canvas.current;
    const el = scroller.current;
    paint.current = () =>
      drawOverview(c, {
        tracks: tracks || [],
        peaks,
        regions,
        duration,
        width: el.clientWidth,
        height: el.clientHeight,
        left: el.scrollLeft,
        zoom,
        lines,
      });
    paint.current();
    const ro = new ResizeObserver(() => paint.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, [tracks, peaks, regions, duration, zoom, lines]);

  // Zooming keeps in place the pointer, or else the playhead, or else the middle of the window.
  const prevZoom = useRef(zoom);
  useLayoutEffect(() => {
    const prev = prevZoom.current;
    prevZoom.current = zoom;
    const w = scroller.current.clientWidth;
    if (prev === zoom || !w) return;
    const d = engineStatus().duration || duration;
    const headX = d ? (livePosition() / d) * w * prev - left.current : -1;
    const x = anchorX.current ?? (headX >= 0 && headX <= w ? headX : w / 2);
    anchorX.current = null;
    scrollTo(((left.current + x) / (w * prev)) * w * zoom - x);
  }, [zoom, duration]);

  useEffect(() => {
    scrollTo(0);
    userAt.current = 0;
  }, [loaded?.itemId]);

  // Not a React handler: those are passive, and Ctrl+wheel must not reach the page.
  useEffect(() => {
    const el = scroller.current;
    const onWheel = (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const next = clampZoom(zoomNow.current * (e.deltaY < 0 ? 1.2 : 1 / 1.2));
        if (next === zoomNow.current) return;
        anchorX.current = e.clientX - el.getBoundingClientRect().left;
        userAt.current = performance.now();
        update({ stageZoom: next });
      } else if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [update]);

  // Two fingers on the waveform (phone and tablet): zoom around the point between them, which
  // follows the fingers. The touches of a pinch never move the playhead or a marker.
  const pinching = useRef(0); // 1 during a pinch, then the time it ended
  useEffect(() => {
    const el = scroller.current;
    let pinch = null;
    let raf = 0;
    const span = (ts) => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY) || 1;
    const mid = (ts) => (ts[0].clientX + ts[1].clientX) / 2 - el.getBoundingClientRect().left;
    const start = (e) => {
      if (e.touches.length !== 2) return;
      const ax = mid(e.touches);
      pinch = { d: span(e.touches), zoom: zoomNow.current, f: (el.scrollLeft + ax) / (el.clientWidth * zoomNow.current) };
      pinching.current = 1;
    };
    const move = (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const next = clampZoom((pinch.zoom * span(e.touches)) / pinch.d);
      const ax = mid(e.touches);
      userAt.current = performance.now();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!pinch) return;
        const f = pinch.f;
        anchorX.current = ax;
        if (next !== zoomNow.current) update({ stageZoom: next });
        requestAnimationFrame(() => scrollTo(f * el.clientWidth * next - ax));
      });
    };
    const end = (e) => {
      if (!pinch || e.touches.length >= 2) return;
      pinch = null;
      pinching.current = performance.now();
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [update]);
  const afterPinch = () => pinching.current === 1 || performance.now() - pinching.current < 400;

  const scrollRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);
  const onScroll = () => {
    const x = scroller.current.scrollLeft;
    if (Math.abs(x - left.current) > 1) userAt.current = performance.now();
    left.current = x;
    cancelAnimationFrame(scrollRaf.current);
    scrollRaf.current = requestAnimationFrame(() => paint.current());
  };

  // Playhead and played part moved with transforms (no layout, no repaint of the waveform:
  // on a tablet that was half a core), and only when they change.
  useEffect(() => {
    let shown = '';
    const tick = () => {
      const st = engineStatus();
      const d = st.duration || duration;
      const pos = livePosition();
      const pct = d ? Math.max(0, Math.min(100, (pos / d) * 100)) : 0;
      // Zoomed in, the playhead stays in the window; at rest it moves it only if it goes out.
      const el = scroller.current;
      if (!el) return;
      const width = el.scrollWidth;
      if (width > el.clientWidth && pos !== lastPos.current && performance.now() - userAt.current > FOLLOW_PAUSE) {
        const px = (pct / 100) * width;
        const rel = px - el.scrollLeft;
        if (rel < 0 || rel > el.clientWidth * (st.playing ? 0.85 : 1)) scrollTo(px - el.clientWidth * 0.15);
      }
      lastPos.current = pos;
      const x = Math.round((pct / 100) * width * 2) / 2;
      const key = `${x}/${width}`;
      if (key === shown) return;
      shown = key;
      if (head.current) head.current.style.transform = `translateX(${x}px)`;
      if (played.current) played.current.style.transform = `scaleX(${pct / 100})`;
    };
    // Only while playing; at rest when a status comes or the waveform changes size (zoom, window).
    const anim = animateWhilePlaying(tick);
    const ro = new ResizeObserver(anim.kick);
    if (scroller.current?.firstElementChild) ro.observe(scroller.current.firstElementChild);
    return () => {
      ro.disconnect();
      anim.stop();
    };
  }, [duration]);

  const pct = (t) => `${duration ? (t / duration) * 100 : 0}%`;
  const timeAt = (e, box) => {
    const r = box.getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * duration;
  };
  const tap = (e) => {
    if (duration && !afterPinch()) onSeek(timeAt(e, e.currentTarget));
  };
  // A marker: a touch selects it, a drag moves it from bar to bar.
  const grab = (e, s) => {
    e.stopPropagation();
    const el = e.currentTarget;
    const box = el.closest('.st-ov-track');
    el.setPointerCapture(e.pointerId);
    const from = e.clientX;
    let bar = null;
    const move = (ev) => {
      if (pinching.current === 1) return;
      if (bar == null && Math.abs(ev.clientX - from) < 4) return;
      userAt.current = performance.now();
      bar = nearestBarIndex(edit.bars, timeAt(ev, box));
      setDrag({ index: s.index, bar });
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      setDrag(null);
      if (afterPinch() || (bar == null && longPressed())) return;
      if (bar == null) edit.onSelect(s.index);
      else edit.onMove(s.index, bar);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return (
    <div className={`st-overview ${edit ? 'is-edit' : ''}`}>
      <canvas ref={canvas} />
      <div className="st-ov-scroll" ref={scroller} onScroll={onScroll}>
        <div
          className="st-ov-track"
          style={{ width: `${zoom * 100}%` }}
          onClick={tap}
          onContextMenu={(e) => duration && onMenu?.(e, timeAt(e, e.currentTarget))}
          title={
            settings.stageGrid ? 'Tocca per spostarti: la testina arriva alla linea della griglia più vicina (Ctrl+rotella o due dita: zoom)' : 'Tocca per spostarti: la testina arriva alla battuta più vicina (Ctrl+rotella o due dita: zoom)'
          }
        >
          {sections.map((s) => (
            <span
              key={s.start}
              className="st-band"
              style={{
                left: pct(s.start),
                width: pct(s.end - s.start),
                '--sec': s.color,
              }}
            />
          ))}
          <span className="st-played" ref={played} />
          {jump.repeat && <span className="st-loop-range" style={{ left: pct(jump.to), width: pct(jump.at - jump.to) }} />}
          {jump.at != null && !jump.repeat && <span className="st-jump-at" style={{ left: pct(jump.at) }} />}
          {sections.map((s, i) => {
            const isCurrent = i === index;
            const isLoop = jump.repeat && same(jump.to, s.start);
            const isQueued = !jump.repeat && same(jump.to, s.start);
            const n = i + 1;
            return (
              <span
                key={s.start}
                className={`st-sec ${isCurrent ? 'is-current' : ''} ${isQueued ? 'is-queued' : ''} ${isLoop ? 'is-loop' : ''} ${edit?.selected === s.index ? 'is-selected' : ''}`}
                style={{
                  left: pct(s.start),
                  width: pct(s.end - s.start),
                  '--sec': s.color,
                }}
              >
                <button
                  onContextMenu={(e) => onSectionMenu?.(e, s)}
                  className="st-bubble"
                  data-midi={edit ? undefined : `section.${n}`}
                  data-midi-name={`Salta alla sezione ${n}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!afterPinch()) onSection(s);
                  }}
                  title={edit ? `Scegli ${s.label}` : isQueued ? 'In coda: tocca di nuovo per annullare' : `Salta a ${s.label}${n <= 9 ? ` (${n})` : ''}`}
                >
                  <i className="st-bubble-num">{n}</i>
                  <span className="ellipsis">{s.label}</span>
                  {s.bars > 0 && <span className="st-bubble-bars">{s.bars}</span>}
                </button>
                {!edit && isCurrent && (
                  <button
                    className={`st-bubble-loop ${isLoop ? 'is-on' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!afterPinch()) onLoop(true);
                    }}
                    aria-pressed={isLoop}
                    title={isLoop ? 'Esci dal loop (L)' : 'Loop infinito della sezione (L)'}
                    aria-label="Loop della sezione"
                    data-midi="loop.infinite"
                    data-midi-name="Loop ∞ della sezione"
                  >
                    <Icon name="repeat" size={13} />
                  </button>
                )}
              </span>
            );
          })}
          {edit &&
            sections.map((s) => {
              const dragged = drag?.index === s.index ? edit.bars[drag.bar] : null;
              return (
                <span
                  key={s.index}
                  className={`st-marker ${edit.selected === s.index ? 'is-on' : ''}`}
                  style={{
                    left: pct(dragged ? dragged.t : s.start),
                    '--sec': s.color,
                  }}
                  onPointerDown={(e) => grab(e, s)}
                  onClick={(e) => e.stopPropagation()}
                  onContextMenu={(e) => onSectionMenu?.(e, s)}
                  title={`${s.label}: trascina per spostarla, tocca per rinominarla`}
                >
                  <i />
                  {dragged && <b>Batt. {dragged.bar}</b>}
                </span>
              );
            })}
          <span className="st-head" ref={head} />
        </div>
      </div>
      {!loaded && <div className="st-ov-empty muted">Carica un brano dalla scaletta: qui compaiono la forma d’onda e le sue sezioni.</div>}
    </div>
  );
}

// Zoom of the waveform: the steps of the Arrangement, down to the whole song.
function ZoomControls({ settings, update }) {
  const zoom = clampZoom(settings.stageZoom);
  return (
    <span className="st-view">
      <button className="btn btn-sm btn-icon" onClick={() => update({ stageZoom: clampZoom(zoom / 1.5) })} disabled={zoom <= 1} title="Riduci lo zoom (Ctrl + rotella)" aria-label="Riduci lo zoom">
        <Icon name="zoom-out" size={15} />
      </button>
      <span className="st-zoom mono" title="Zoom della forma d’onda">
        ×{Math.round(zoom * 10) / 10}
      </span>
      <button className="btn btn-sm btn-icon" onClick={() => update({ stageZoom: clampZoom(zoom * 1.5) })} disabled={zoom >= 32} title="Aumenta lo zoom (Ctrl + rotella)" aria-label="Aumenta lo zoom">
        <Icon name="zoom-in" size={15} />
      </button>
      <button className="btn btn-sm btn-icon" onClick={() => update({ stageZoom: 1 })} disabled={zoom <= 1} title="Adatta il brano alla finestra" aria-label="Adatta il brano alla finestra">
        <Icon name="maximize" size={14} />
      </button>
    </span>
  );
}

function GridControls({ settings, update }) {
  const on = settings.stageGrid;
  return (
    <span className="st-view">
      <button className={`btn btn-sm btn-icon ${on ? 'is-on' : ''}`} onClick={() => update({ stageGrid: !on })} aria-pressed={on} title={on ? 'Nascondi la griglia' : 'Mostra la griglia'} aria-label="Griglia">
        <Icon name="grid" size={14} />
      </button>
      <select
        className="st-grid-res"
        value={settings.stageGridRes}
        disabled={!on}
        aria-label="Risoluzione della griglia"
        title="Risoluzione della griglia: un tocco sulla forma d’onda arriva alla linea più vicina"
        onChange={(e) => {
          update({ stageGridRes: e.target.value });
          e.target.blur();
        }}
      >
        {GRID_RESOLUTIONS.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
    </span>
  );
}

// The section in progress and how many bars it still has.
function NowLine({ sections, index }) {
  const bar = useEngineStatus((s) => s.bar);
  const cur = sections[index];
  if (!cur) {
    const left = Math.max(0, sections[0].bar - bar);
    return (
      <span className="st-now muted">
        → {sections[0].label} tra {left} {left === 1 ? 'battuta' : 'battute'}
      </span>
    );
  }
  const nextSec = sections[index + 1];
  const left = cur.endBar != null ? Math.max(0, cur.endBar - bar) : null;
  return (
    <span className="st-now">
      <b style={{ color: cur.color }}>{cur.label}</b>
      {nextSec ? (
        <span className="muted">
          {' '}
          → {nextSec.label}
          {left != null && ` tra ${left} ${left === 1 ? 'battuta' : 'battute'}`}
        </span>
      ) : (
        <span className="muted"> · ultima sezione</span>
      )}
    </span>
  );
}

// The section selected on the waveform: its name, or the marker removed.
// The name can be typed only after a double click (or right after the marker is
// added): Enter, Esc or a click elsewhere close it again, so the keys of the view
// never write into it.
function MarkerEditor({ s, fresh, onFreshDone, onRename, onRemove }) {
  const [typing, setTyping] = useState(false);
  const input = useRef(null);
  useEffect(() => {
    setTyping(!!fresh);
  }, [s?.index, fresh]);
  useEffect(() => {
    if (typing) {
      input.current?.focus();
      input.current?.select();
    }
  }, [typing]);
  if (!s)
    return (
      <p className="st-marker-edit muted">Tocca la forma d’onda per spostare la testina, premi l’icona del marker per aggiungere lì una sezione, trascina un marker per spostarlo. Doppio clic sul nome per rinominarla.</p>
    );
  const stop = () => {
    setTyping(false);
    onFreshDone?.();
  };
  const commit = (e) => {
    const label = e.target.value.trim();
    stop();
    if (label !== s.name) onRename(s.index, label);
  };
  return (
    <div className="st-marker-edit" style={{ '--sec': s.color }}>
      <i className="st-swatch" />
      <input
        ref={input}
        key={`${s.index}-${s.name}`}
        className="input"
        defaultValue={s.name}
        placeholder={s.label}
        aria-label="Nome della sezione"
        title={typing ? undefined : 'Doppio clic per rinominare'}
        readOnly={!typing}
        tabIndex={typing ? 0 : -1}
        style={typing ? undefined : { cursor: 'default' }}
        onMouseDown={(e) => {
          if (!typing) e.preventDefault();
        }}
        onDoubleClick={() => setTyping(true)}
        onBlur={(e) => typing && commit(e)}
        onKeyDown={(e) => {
          if (!typing) return;
          if (e.key === 'Enter') e.target.blur();
          if (e.key === 'Escape') {
            e.target.value = s.name;
            e.target.blur();
          }
        }}
      />
      <span className="st-names">
        {SECTION_NAMES.map((n) => (
          <button
            key={n}
            className="toggle"
            onClick={() => {
              // While typing the blur commits the name; otherwise rename here.
              if (typing && input.current) {
                input.current.value = n;
                input.current.blur();
              } else onRename(s.index, n);
            }}
          >
            {n}
          </button>
        ))}
      </span>
      <span className="grow" />
      <span className="small muted">Batt. {s.bar}</span>
      <button className="btn btn-sm btn-ghost" onClick={() => onRemove(s.index)} title="La sezione prima prende le sue battute">
        <Icon name="trash" size={13} /> Elimina
      </button>
    </div>
  );
}

// The bar over the waveform: what is playing, when the jumps happen, zoom and grid;
// in the edit mode the tools of the markers.
function WaveBar({ sections, index, settings, update, tools }) {
  if (tools?.editing) {
    return (
      <div className="st-wavebar">
        <strong className="st-now">Modifica sezioni</strong>
        {tools.openTransitions && (
          <button className="btn btn-sm" onClick={tools.openTransitions} title="I brani della scaletta su una linea del tempo: sposta, scegli e regola le transizioni">
            <Icon name="merge" size={14} /> Transizioni
          </button>
        )}
        <span className="grow" />
        <ZoomControls settings={settings} update={update} />
        <GridControls settings={settings} update={update} />
        <button className="btn btn-sm btn-icon" onClick={tools.addAtPlayhead} title="Aggiungi un marker alla battuta della testina" aria-label="Aggiungi un marker">
          <Icon name="marker-add" size={16} />
        </button>
        <button className="btn btn-sm btn-icon" onClick={() => tools.travel(-1)} disabled={!tools.canUndo} title={tools.undoLabel ? `Annulla: ${tools.undoLabel} (Ctrl+Z)` : 'Niente da annullare'} aria-label="Annulla">
          <Icon name="undo" size={14} />
        </button>
        <button className="btn btn-sm btn-icon" onClick={() => tools.travel(1)} disabled={!tools.canRedo} title={tools.redoLabel ? `Ripeti: ${tools.redoLabel} (Ctrl+Shift+Z)` : 'Niente da ripetere'} aria-label="Ripeti">
          <Icon name="undo" size={14} className="icon-flip" />
        </button>
        {tools.dirty && (
          <span className="arr-save">
            <span className="small arr-unsaved">Non salvato</span>
            <button className="btn btn-sm btn-ghost" onClick={tools.discard} disabled={tools.saving} title="Torna all’ultimo salvataggio">
              Scarta
            </button>
            <button className="btn btn-sm btn-primary" onClick={tools.save} disabled={tools.saving} title="Salva il brano per tutta la band">
              <Icon name="check" size={13} /> {tools.saving ? 'Salvataggio…' : 'Salva'}
            </button>
          </span>
        )}
      </div>
    );
  }
  return (
    <Toolbar id="stage" title="Palco" className="st-wavebar">
      <ToolGroup id="now" label="Sezione in corso" locked grow>
        {sections.length ? <NowLine sections={sections} index={index} /> : <span className="st-now muted">Sezioni</span>}
      </ToolGroup>
      <ToolGroup id="quant" label="Quando saltare">
        <div className="st-quant" role="group" aria-label="Quando avviene il salto">
          {JUMP_QUANTS.map(([k, label, hint]) => (
            <button key={k} className={settings.jumpQuant === k ? 'is-on' : ''} onClick={() => update({ jumpQuant: k })} title={hint}>
              {label}
            </button>
          ))}
        </div>
      </ToolGroup>
      <ToolGroup id="zoom" label="Zoom">
        <ZoomControls settings={settings} update={update} />
      </ToolGroup>
      <ToolGroup id="grid" label="Griglia">
        <GridControls settings={settings} update={update} />
      </ToolGroup>
    </Toolbar>
  );
}

// A rehearsal group (instrument, click, guides): its volume on top of that of its
// tracks. As in Playback a touch on the name mutes it (all its tracks, the same mute as the
// Arrangement and the Mixer), S solos all its tracks. Some tracks muted: the name says how many.
function GroupStrip({ group, color, indexes, names, solo, mute, player }) {
  const label = groupLabel(group);
  const gain = getMix(groupMixKey(group)).gainDb || 0;
  const out = mute.total > 0 && mute.muted === mute.total;
  const partial = mute.muted > 0 && !out;
  const tip = out ? 'Riattiva tutte le tracce' : partial ? `Muta tutte le tracce · mutate: ${mute.names.join(', ')}` : 'Muta tutte le tracce';
  return (
    <div className={`st-strip ${out ? 'is-muted' : ''} ${partial ? 'is-partial' : ''}`} style={{ '--sec': color }}>
      <span className="m-db">{dbText(gain)}</span>
      <div className="st-fader-row">
        <Fader value={gain} onChange={(gainDb) => player.setGroup(group, { gainDb })} onReset={() => player.setGroup(group, { gainDb: 0 })} title={`Volume ${label} (doppio clic: 0 dB)`} midi={`group.${group}.volume`} midiName={`Volume ${label}`} />
        <Meter track={indexes} />
      </div>
      <button className={`st-solo ${solo ? 'is-on' : ''}`} onClick={() => player.setGroup(group, { solo: !solo })} aria-pressed={solo} title="Solo" data-midi={`group.${group}.solo`} data-midi-name={`Solo ${label}`}>
        S
      </button>
      <button className="st-name" onClick={() => player.toggleGroup(group)} aria-pressed={out ? true : partial ? 'mixed' : false} data-midi={`group.${group}.out`} data-midi-name={`Mute ${label}`} title={`${tip} · ${names.join(', ')}`}>
        <span className="ellipsis">{label}</span>
        {partial ? <span className="st-strip-count is-partial">{mute.muted}/{mute.total}</span> : indexes.length > 1 && <span className="st-strip-count">{indexes.length}</span>}
      </button>
    </div>
  );
}

// The tracks of the song by rehearsal group, in the order of the Rehearsal buttons.
function trackGroups(tracks) {
  const by = new Map();
  tracks.forEach(({ stem }, index) => {
    const g = rehearsalGroup(stem);
    if (!by.has(g)) by.set(g, []);
    by.get(g).push({ stem, index });
  });
  return [...by].sort((a, b) => compareGroups(a[0], b[0]));
}

// The console on the left of the mixer: Loop plays the section in progress once
// more, Loop ∞ repeats it until pressed again.
function Console({ sections, index, jump, onLoop }) {
  const cur = sections[index];
  const infinite = jump.repeat;
  const once = !jump.repeat && cur && same(jump.to, cur.start) && same(jump.at, cur.end);
  return (
    <div className="st-console">
      <button className={`st-cbtn ${once ? 'is-on' : ''}`} onClick={() => onLoop(false)} disabled={!cur && !once} aria-pressed={!!once} title="Ripete una volta la sezione in corso" data-midi="loop.once" data-midi-name="Loop una volta">
        <Icon name="repeat" size={18} />
        <span>Loop</span>
      </button>
      <button className={`st-cbtn ${infinite ? 'is-on' : ''}`} onClick={() => onLoop(true)} disabled={!cur && !infinite} aria-pressed={infinite} title="Ripete la sezione in corso finché non lo premi di nuovo (L)" data-midi="loop.infinite" data-midi-name="Loop ∞ della sezione">
        <Icon name="repeat" size={18} />
        <span>Loop ∞</span>
      </button>
      <button className="st-cbtn" onClick={() => engine.cancelJump()} disabled={jump.at == null} title="Annulla il salto in coda o esce dal loop (Esc)" data-midi="loop.cancel" data-midi-name="Annulla salto o loop">
        <Icon name="x" size={18} />
        <span>Annulla</span>
      </button>
    </div>
  );
}

// Pad Player: volume, key (of the song, as Playback's LINK, or chosen here, LIVE), on/off on the name.
function PadStrip({ player, settings, update }) {
  const pad = settings.pad;
  const set = (patch) => update({ pad: { ...pad, ...patch } });
  const value = pad.mode === 'live' ? pad.key : 'link';
  return (
    <div className={`st-strip st-strip-fixed st-padstrip ${player.padOn ? '' : 'is-muted'}`} style={{ '--sec': '#a78bfa' }}>
      <span className="m-db">{dbText(pad.gainDb)}</span>
      <div className="st-fader-row">
        <Fader value={pad.gainDb} onChange={(gainDb) => set({ gainDb })} onReset={() => set({ gainDb: -10 })} title="Volume pad (doppio clic: -10 dB)" midi="pad.volume" midiName="Volume pad" />
        <Meter pad />
      </div>
      <select
        className="st-pad-key"
        value={value}
        aria-label="Tonalità del pad"
        title="Tonalità del pad: quella del brano caricato o una scelta qui"
        onChange={(e) => {
          const v = e.target.value;
          set(v === 'link' ? { mode: 'link' } : { mode: 'live', key: v });
          e.target.blur();
        }}
      >
        <option value="link">
          Brano
          {pad.mode !== 'live' && player.padKey != null ? ` · ${PAD_KEYS[player.padKey]}` : ''}
        </option>
        {PAD_KEYS.map((k) => (
          <option key={k} value={k}>
            {k}
          </option>
        ))}
      </select>
      <button className="st-name" onClick={player.togglePad} aria-pressed={player.padOn} data-midi="pad.toggle" data-midi-name="Pad acceso / spento" title={player.padOn ? 'Spegni il pad (P)' : 'Accendi il pad (P)'}>
        <span className="ellipsis">Pad</span>
      </button>
    </div>
  );
}

function Mixer({ loaded, lanes, player, settings, update, children }) {
  useMix(); // re-render on local mix changes
  const channels = useEngineStatus((s) => s.device?.channels ?? 2);
  const click = settings.click;
  const groups = useMemo(() => trackGroups(loaded?.tracks || []), [loaded?.tracks]);
  return (
    <section className="st-mixer">
      {children}
      <div className="st-strip st-strip-fixed st-master" style={{ '--sec': '#f4f4f5' }}>
        <span className="m-db">{dbText(settings.masterDb)}</span>
        <div className="st-fader-row">
          <Fader value={settings.masterDb} onChange={(masterDb) => update({ masterDb })} onReset={() => update({ masterDb: 0 })} title="Master tracce (doppio clic: 0 dB)" light scale={channels <= 2} midi="master.volume" midiName="Volume master" />
          <span className="meter" style={{ gap: 3 }}>
            {Array.from({ length: Math.min(8, channels) }, (_, i) => (
              <Meter key={i} output={i} />
            ))}
          </span>
        </div>
        <span className="st-solo is-blank" />
        <span className="st-name is-static">Master</span>
      </div>
      <div className={`st-strip st-strip-fixed ${click.enabled ? '' : 'is-muted'}`} style={{ '--sec': '#06b6d4' }}>
        <span className="m-db">{dbText(click.gainDb)}</span>
        <div className="st-fader-row">
          <Fader value={click.gainDb} onChange={(gainDb) => update({ click: { ...click, gainDb } })} onReset={() => update({ click: { ...click, gainDb: -6 } })} title="Volume click" midi="click.volume" midiName="Volume click" />
          <Meter click />
        </div>
        <span className="st-solo is-blank" />
        <button className="st-name" onClick={() => update({ click: { ...click, enabled: !click.enabled } })} aria-pressed={!click.enabled} title="Click acceso / spento (C)" data-midi="transport.click" data-midi-name="Click">
          <span className="ellipsis">Metronomo</span>
        </button>
      </div>
      <PadStrip player={player} settings={settings} update={update} />
      <div className="st-tracks">
        {groups.length ? (
          groups.map(([group, list]) => (
            <GroupStrip
              key={group}
              group={group}
              color={laneColor(lanes, list[0].stem)}
              indexes={list.map((t) => t.index)}
              names={list.map((t) => t.stem.name)}
              solo={list.every((t) => player.solos[t.stem.id])}
              mute={player.groupMute(group)}
              player={player}
            />
          ))
        ) : (
          <p className="st-map-empty muted">I gruppi di strumenti del brano caricato compaiono qui.</p>
        )}
      </div>
    </section>
  );
}

// The Palco view, laid out as Playback: transport on top, the setlist as tiles,
// the waveform with the sections and the mixer with its console. The engine
// does the jumps, on the grid and without gaps.
// tools: more buttons on the right of the top bar, or a function ({ editable, editing,
// setEditing }) that replaces all of them (Modifica and the setlist too); children, when given, take the
// place of waveform and mixer (lyrics or score on a tablet).
export default function StageView({
  items,
  numbers,
  lanes,
  player,
  selected,
  liveItemId,
  onSelect,
  setlists,
  setlistId,
  onSetlist,
  settings,
  update,
  active,
  onVideoOutput,
  canEdit,
  notify,
  tools: extraTools,
  children,
}) {
  // A reading panel only when one is really given: `{a && <X/>}{b && <Y/>}` is an array of false, truthy.
  const reading = [].concat(children ?? []).some(Boolean);
  const loaded = player.loaded;
  // An Intervento in the player: its slides take the place of waveform and mixer.
  const speech = !reading && isSpeechItem(player.loadedItem) ? player.loadedItem : null;
  const item = player.loadedItem || selected;
  const jump = useJump();
  const sec = useSections({
    player,
    setlistId,
    canEdit,
    notify,
    quant: settings.jumpQuant,
  });
  const { beats, bars, sections } = sec;
  const index = useEngineStatus((s) => sectionIndexAt(sections, Math.max(0, s.position)));

  // Markers on the waveform, only in the edit mode.
  const editable = sec.editable && !!loaded;
  const [wantEdit, setEditing] = useState(false);
  const editing = wantEdit && editable;
  const [marker, setMarker] = useState(null); // index of the selected section
  const [fresh, setFresh] = useState(false); // the selected marker was just added: name it
  const [transitions, setTransitions] = useState(false); // the Transizioni page is open
  useEffect(() => {
    setEditing(false);
    setMarker(null);
    setFresh(false);
  }, [loaded?.itemId]);
  const goHistory = async (dir) => {
    await sec.travel(dir);
    setMarker(null);
  };

  const tapSection = (s) => {
    if (same(jump.to, s.start)) engine.cancelJump();
    else jumpToSection(s, settings.jumpQuant, beats, sections);
  };
  // infinite: until pressed again; otherwise the section in progress plays once more.
  const loop = (infinite) => {
    const st = engineStatus();
    const s = sections[sectionIndexAt(sections, Math.max(0, st.position))];
    const on = infinite ? !!st.jump?.repeat : !!s && !st.jump?.repeat && same(st.jump?.to, s.start) && same(st.jump?.at, s.end);
    if (on) engine.cancelJump();
    else if (s) engine.scheduleJump({ at: s.end, to: s.start, repeat: infinite });
  };

  // Keys of the view (pedalboards can send them too): 1-9 section, L loop, Esc cancel,
  // and in the edit mode Ctrl+Z / Ctrl+Shift+Z.
  const keys = useRef(null);
  keys.current = { tapSection, loop, sections, editing, goHistory, player };
  useEffect(() => {
    if (!active || transitions) return undefined;
    const onKey = (e) => {
      if (e.altKey || e.target.closest?.('input, select, textarea')) return;
      const k = keys.current;
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        const dir = key === 'z' ? (e.shiftKey ? 1 : -1) : key === 'y' ? 1 : 0;
        if (dir && k.editing) {
          e.preventDefault();
          k.goHistory(dir);
        }
        return;
      }
      if (e.repeat || k.editing) return;
      if (/^[1-9]$/.test(e.key)) {
        const s = k.sections[Number(e.key) - 1];
        if (s) k.tapSection(s);
      } else if (e.key === 'l' || e.key === 'L') {
        k.loop(true);
      } else if (e.key === 'p' || e.key === 'P') {
        k.player.togglePad();
      } else if (e.key === 'f' || e.key === 'F') {
        k.player.toggleFade();
      } else if (e.key === 'Escape') {
        engine.cancelJump();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, transitions]);

  const tools = !editable
    ? null
    : {
        editing,
        selected: marker,
        dirty: sec.dirty,
        saving: sec.saving,
        canUndo: sec.canUndo,
        undoLabel: sec.undoLabel,
        canRedo: sec.canRedo,
        redoLabel: sec.redoLabel,
        travel: goHistory,
        addAtPlayhead: () => {
          const i = sec.addAtPlayhead();
          if (i != null) {
            setMarker(i);
            setFresh(true);
          }
        },
        save: sec.save,
        openTransitions: canEdit && items.filter((i) => !isSeparator(i)).length > 1 ? () => setTransitions(true) : null,
        discard: () => {
          if (sec.discard()) setMarker(null);
        },
      };
  const edit = editing
    ? {
        bars,
        selected: marker,
        onSelect: (i) => {
          setFresh(false);
          setMarker(i);
        },
        // Moving the first marker can shift all the indexes by one.
        onMove: (i, bar) => {
          const at = sec.move(i, bar);
          if (at != null && marker != null) setMarker(marker + at - i);
        },
      }
    : null;

  // Right click / long press on a section (bubble or marker).
  const nameSection = (i) => {
    setEditing(true);
    setMarker(i);
    setFresh(true);
  };
  const sectionMenu = (e, s) => {
    const at = sections.indexOf(s);
    const n = at + 1;
    const queued = !jump.repeat && same(jump.to, s.start);
    const looping = jump.repeat && same(jump.to, s.start);
    openContextMenu(
      e,
      [
        queued
          ? { label: 'Annulla il salto in coda', icon: 'x', keys: 'Esc', onSelect: () => engine.cancelJump() }
          : { label: 'Vai alla sezione', icon: 'skip-forward', keys: n <= 9 ? String(n) : undefined, onSelect: () => tapSection(s) },
        at === index && { label: 'Loop ∞ della sezione', icon: 'repeat', keys: 'L', checked: looping, onSelect: () => loop(true) },
        at === index && !looping && { label: 'Ripeti una volta', icon: 'repeat', onSelect: () => loop(false) },
        '-',
        editable && { label: 'Rinomina…', icon: 'edit', onSelect: () => nameSection(s.index) },
        editable && { label: 'Elimina la sezione', icon: 'trash', danger: true, hint: 'La sezione prima prende le sue battute', onSelect: () => sec.remove(s.index) && setMarker(null) },
      ],
      { title: s.label },
    );
  };
  // Right click / long press on the waveform.
  const waveMenu = (e, t) => {
    const addHere = () => {
      const i = sec.add(nearestBarIndex(bars, t));
      if (i != null) nameSection(i);
    };
    openContextMenu(e, [
      { label: 'Sposta qui la testina', icon: 'pointer', onSelect: () => onSeek(t) },
      editable && { label: 'Aggiungi una sezione qui', icon: 'marker-add', onSelect: addHere },
      editable && { label: 'Aggiungi una sezione alla testina', icon: 'marker-add', onSelect: tools.addAtPlayhead },
      '-',
      editable && { label: 'Modifica le sezioni', icon: 'edit', checked: editing, onSelect: () => setEditing(!editing) },
      editing && { label: tools.undoLabel ? `Annulla: ${tools.undoLabel}` : 'Annulla', icon: 'undo', keys: 'Ctrl+Z', disabled: !tools.canUndo, onSelect: () => goHistory(-1) },
      editing && tools.dirty && { label: 'Salva le sezioni', icon: 'check', disabled: tools.saving, onSelect: tools.save },
      '-',
      { label: 'Griglia', icon: 'grid', checked: !!settings.stageGrid, onSelect: () => update({ stageGrid: !settings.stageGrid }) },
      { label: 'Adatta il brano alla finestra', icon: 'maximize', disabled: clampZoom(settings.stageZoom) <= 1, onSelect: () => update({ stageZoom: 1 }) },
    ]);
  };

  const onSeek = (t) => {
    const st = engineStatus();
    const res = settings.stageGrid ? settings.stageGridRes : '1';
    // In the music a jump lands on a bar at most: on any beat it would turn the bars around.
    if (st.playing && st.position >= 0) {
      const to = nearestLine(gridLines(beats, res === 'beat' ? '1' : res), t);
      engine.scheduleJump({
        at: jumpTime(settings.jumpQuant === 'beat' ? 'beat' : 'bar', st.position + (st.ahead || 0), beats, sections),
        to,
        repeat: false,
      });
    } else engine.locate(nearestLine(gridLines(beats, res), t));
  };

  return (
    <div
      className={`stage ${editing ? 'is-editing' : ''} ${reading || speech ? 'is-reading' : ''}`}
      // A touch must not leave the focus on a button: Space and Enter belong to the transport.
      onMouseDown={(e) => {
        if (e.target.closest('button')) e.preventDefault();
      }}
    >
      <TopBar item={item} player={player} editable={editable} editing={editing} setEditing={setEditing} setlists={setlists} setlistId={setlistId} onSetlist={onSetlist} onVideoOutput={onVideoOutput} tools={extraTools} />
      <SetlistRow items={items} numbers={numbers} player={player} selectedId={selected?.id} liveItemId={liveItemId} onSelect={onSelect} settings={settings} setlistId={setlistId} canEdit={canEdit} notify={notify} />
      {reading ? (
        <section className="st-reading">{children}</section>
      ) : speech ? (
        <SpeechStage item={speech} player={player} />
      ) : (
        <>
          <section className="st-wave">
            <WaveBar sections={sections} index={index} settings={settings} update={update} tools={tools} />
            {editing && <MarkerEditor s={sections.find((s) => s.index === marker)} fresh={fresh} onFreshDone={() => setFresh(false)} onRename={sec.rename} onRemove={(i) => sec.remove(i) && setMarker(null)} />}
            <Overview
              loaded={loaded}
              item={player.loadedItem}
              sections={sections}
              index={index}
              beats={beats}
              jump={jump}
              onSeek={onSeek}
              onSection={
                editing
                  ? (s) => {
                      setFresh(false);
                      setMarker(s.index);
                    }
                  : tapSection
              }
              onLoop={loop}
              onMenu={loaded ? waveMenu : null}
              onSectionMenu={sectionMenu}
              edit={edit}
              settings={settings}
              update={update}
            />
          </section>
          <Mixer loaded={loaded} lanes={lanes} player={player} settings={settings} update={update}>
            <Console sections={sections} index={index} jump={jump} onLoop={loop} />
          </Mixer>
        </>
      )}
      {transitions && (
        <TransitionsView items={items} numbers={numbers} player={player} beats={beats} settings={settings} setlistId={setlistId} still={!!setlists?.find((s) => s.id === setlistId)?.screenImage?.path} canEdit={canEdit} notify={notify} onClose={() => setTransitions(false)} />
      )}
    </div>
  );
}
