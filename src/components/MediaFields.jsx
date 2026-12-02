import { useRef, useState } from 'react';
import {
  AUDIO_EXTENSIONS,
  deleteAllStems,
  deleteMediaFile,
  deletionNote,
  formatBytes,
  groupOptions,
  instrumentOf,
  isAudioFile,
  NEW_GROUP,
  pickGroup,
  isVideoFile,
  mediaTarget,
  saveScore,
  saveStems,
  saveVideo,
  STEM_ROLES,
  stemsOf,
  VIDEO_EXTENSIONS,
  videoOf,
} from '../shared/media.js';
import { isScoreFile, SCORE_ACCEPT, SCORE_ONLY, scoreOf } from '../shared/score.js';
import { db, storage } from '../lib/firebase';
import { useMediaCache } from '../lib/mediaCache';
import { startUploads, useUploads } from '../lib/uploads';
import { alignText, alignVideo, canAlignVideo } from '../lib/videoAlign';
import { CacheState } from './DetailView';
import Icon from './Icon';

// "Sequenze, Video & PDF" of a song in the setlist page: same data as the web app,
// saved as soon as it changes (uploads and deletions cannot wait for “Salva”).

function StemRow({ stem, groups, canEdit, cache, className, onPatch, onGrip, onRemove }) {
  const [name, setName] = useState(stem.name);
  const instrument = instrumentOf(stem);
  const commit = () => {
    const n = name.trim();
    if (n && n !== stem.name) onPatch({ name: n });
    else setName(stem.name);
  };
  return (
    <div data-stem className={`md-row role-${stem.role || 'main'} ${className}`}>
      {canEdit && (
        <span className="se-grip" onPointerDown={onGrip} title="Trascina per riordinare">
          <Icon name="grip" size={13} />
        </span>
      )}
      <span className="swatch" />
      <span className="md-main">
        <input
          className="pr-label"
          value={name}
          disabled={!canEdit}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          aria-label="Nome traccia"
        />
        <span className="small faint ellipsis" title={stem.file}>
          {stem.file} · {formatBytes(stem.size)}
        </span>
      </span>
      <select
        className="select-xs md-role"
        value={stem.role || 'main'}
        disabled={!canEdit}
        onChange={(e) => onPatch({ role: e.target.value })}
        title={STEM_ROLES[stem.role || 'main']?.hint}
      >
        {Object.entries(STEM_ROLES).map(([k, r]) => (
          <option key={k} value={k}>
            {r.label}
          </option>
        ))}
      </select>
      {instrument && (
        <select
          className="select-xs md-role"
          value={instrument}
          disabled={!canEdit}
          onChange={(e) => {
            const g = pickGroup(e.target.value);
            if (g && g !== instrument) onPatch({ instrument: g });
          }}
          title="Gruppo Rehearsal: il Rehearsal di chi lo suona lo toglie dal mix"
          aria-label="Gruppo Rehearsal"
        >
          {groups.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          <option value={NEW_GROUP}>+ Nuovo gruppo…</option>
        </select>
      )}
      <CacheState c={cache} />
      {canEdit && (
        <span className="md-tools">
          <button
            className={`toggle mute ${stem.muted ? 'is-on' : ''}`}
            onClick={() => onPatch({ muted: !stem.muted })}
            title={stem.muted ? 'Disattivata di default' : 'Disattiva di default'}
          >
            M
          </button>
          <button className="toggle" onClick={onRemove} title="Elimina la traccia">
            <Icon name="trash" size={11} />
          </button>
        </span>
      )}
    </div>
  );
}

function UploadRow({ upload }) {
  return (
    <div className="md-row md-upload">
      <Icon name="cloud" size={13} />
      <span className="md-main">
        <span className="small ellipsis">
          {upload.name}
          {upload.phase === 'mp3' && <span className="muted"> · conversione in MP3</span>}
          {upload.phase === 'check' && <span className="muted"> · verifica del video</span>}
          {upload.phase === 'video' && <span className="muted"> · compressione del video</span>}
          {upload.phase === 'sync' && <span className="muted"> · sincronizzazione con il multitraccia…</span>}
        </span>
        <span className="bar-progress">
          <span style={{ width: `${Math.round(upload.progress * 100)}%` }} />
        </span>
      </span>
      <span className="small mono">{Math.round(upload.progress * 100)}%</span>
      <button className="toggle" onClick={upload.cancel} title="Annulla il caricamento">
        <Icon name="x" size={11} />
      </button>
    </div>
  );
}

function Section({ title, icon, count, canEdit, multiple, accept, onFiles, button, tools, empty, children }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const drop = canEdit
    ? {
        onDragOver: (e) => {
          e.preventDefault();
          setOver(true);
        },
        onDragLeave: (e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false),
        onDrop: (e) => {
          e.preventDefault();
          setOver(false);
          onFiles([...e.dataTransfer.files]);
        },
      }
    : {};
  return (
    <div className={`md-section ${over ? 'is-over' : ''}`} {...drop}>
      <div className="md-head">
        <Icon name={icon} size={13} /> {title}
        {count > 0 && <span className="se-count">{count}</span>}
        <span className="grow" />
        {canEdit && tools}
        {canEdit && (
          <>
            <button type="button" className="btn btn-sm" onClick={() => input.current?.click()}>
              <Icon name="plus" size={13} /> {button}
            </button>
            <input
              ref={input}
              type="file"
              hidden
              multiple={multiple}
              accept={accept}
              onChange={(e) => {
                onFiles([...e.target.files]);
                e.target.value = '';
              }}
            />
          </>
        )}
      </div>
      {children}
      {empty && <p className="md-hint">{empty}</p>}
    </div>
  );
}

export default function MediaFields({ setlistId, item, canEdit: canEditSetlist, onTrack, notify }) {
  const cache = useMediaCache();
  const stemList = useRef(null);
  const [drag, setDrag] = useState(null); // { from, before }
  const uploads = useUploads().filter((u) => u.itemId === item.id);
  const stems = stemsOf(item);
  const video = videoOf(item);
  // Library media are changed by who can edit the song, not the setlist.
  const canEdit = canEditSetlist && item.songEditable !== false;
  const target = mediaTarget(setlistId, item);
  const fail = (e) => notify(`Media non aggiornati: ${e.message || e}`, true);

  const upload = (kind, files) => {
    const ok = files.filter(kind === 'stems' ? isAudioFile : isVideoFile);
    if (ok.length < files.length) {
      notify(kind === 'stems' ? 'Solo file audio (wav, aiff, flac, mp3…)' : 'Solo file video (mp4, mov, webm)', true);
    }
    if (!ok.length) return;
    // A video for a multitrack: line it up from its sound, if wanted (also later with “Sincronizza”).
    const align =
      kind === 'video' &&
      canAlignVideo({ ...item, video: { path: 'new' } }) &&
      confirm(`Sincronizzare il video con il multitraccia di “${item.title}”?\n\nLiveTools confronta l’audio del video con le tracce e imposta da solo l’offset, così il video parte nel punto giusto del brano. Puoi farlo anche dopo con “Sincronizza”.`);
    startUploads({ setlistId, item, kind, files: kind === 'stems' ? ok : [ok[0]], onDone: onTrack, onError: (t) => notify(t, true), align });
  };

  const [aligning, setAligning] = useState(false);
  const syncVideo = async () => {
    setAligning(true);
    try {
      const res = await alignVideo(item);
      await saveVideo(db, target, { ...video, offset: res.offset });
      if (res.sure) onTrack(alignText(item.title, res));
      else notify(alignText(item.title, res), true);
    } catch (e) {
      notify(`Video di “${item.title}” non sincronizzato: ${e?.message || e}`, true);
    } finally {
      setAligning(false);
    }
  };

  const patchStem = (id, p) => saveStems(db, target, stems.map((s) => (s.id === id ? { ...s, ...p } : s))).catch(fail);

  // Reorder by dragging the grip, as the rows of the setlist.
  const startDrag = (e, from) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    const beforeAt = (y) => {
      const rows = [...stemList.current.querySelectorAll('[data-stem]')];
      const k = rows.findIndex((r) => {
        const b = r.getBoundingClientRect();
        return y < b.top + b.height / 2;
      });
      return k < 0 ? rows.length : k;
    };
    const move = (ev) => setDrag({ from, before: beforeAt(ev.clientY) });
    const up = (ev) => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      setDrag(null);
      const before = beforeAt(ev.clientY);
      const to = before > from ? before - 1 : before;
      if (to === from) return;
      const next = [...stems];
      next.splice(to, 0, next.splice(from, 1)[0]);
      saveStems(db, target, next).catch(fail);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    setDrag({ from, before: from });
  };
  const dragClass = (i) => {
    if (!drag) return '';
    if (drag.from === i) return 'is-dragging';
    if (drag.before === drag.from || drag.before === drag.from + 1) return '';
    if (drag.before === i) return 'drop-before';
    return drag.before === stems.length && i === stems.length - 1 ? 'drop-after' : '';
  };

  const removeStem = async (stem) => {
    if (!confirm(`Eliminare la traccia “${stem.name}” di “${item.title}”? ${deletionNote(target, [stem.path])}`)) return;
    try {
      await deleteMediaFile(storage, stem.path, target);
      await saveStems(db, target, stems.filter((s) => s.id !== stem.id));
      onTrack(`Eliminata la traccia “${stem.name}” di “${item.title}”`);
    } catch (e) {
      fail(e);
    }
  };
  const removeSequence = async () => {
    if (!confirm(`Eliminare l’intera sequenza di “${item.title}” (${stems.length} tracce)? ${deletionNote(target, stems.map((s) => s.path))}`)) return;
    try {
      await deleteAllStems(db, storage, target, stems);
      onTrack(`Eliminata la sequenza di “${item.title}” (${stems.length} tracce)`);
    } catch (e) {
      fail(e);
    }
  };
  const removeVideo = async () => {
    if (!confirm(`Eliminare il video di “${item.title}”? ${deletionNote(target, [video.path])}`)) return;
    try {
      await deleteMediaFile(storage, video.path, target);
      await saveVideo(db, target, null);
      onTrack(`Eliminato il video di “${item.title}”`);
    } catch (e) {
      fail(e);
    }
  };

  const stemUploads = uploads.filter((u) => u.kind === 'stems');
  const videoUploads = uploads.filter((u) => u.kind === 'video');

  return (
    <div className="se-form">
      <p className="small muted" style={{ margin: 0 }}>
        Le modifiche di questa scheda vengono salvate subito, per tutta la band. I file caricati da qui restano anche su
        questo computer, pronti da suonare. Il ruolo decide l’uscita (impianto o cuffie, vedi matrice uscite). Trascina la
        maniglia per riordinare.
        {item.songId && ' Tracce e video sono quelli del brano in libreria: valgono per tutte le scalette che lo usano.'}
        {canEditSetlist && !canEdit && ' Li modifica solo chi può modificare il brano in libreria.'}
      </p>
      <Section
        title="Sequenza / Multitraccia"
        icon="layers"
        count={stems.length}
        canEdit={canEdit}
        multiple
        accept={['audio/*', ...AUDIO_EXTENSIONS.map((x) => `.${x}`)].join(',')}
        onFiles={(f) => upload('stems', f)}
        button="Aggiungi tracce"
        tools={
          stems.length > 0 && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={removeSequence} title="Elimina tutte le tracce della sequenza">
              <Icon name="trash" size={13} /> Elimina sequenza
            </button>
          )
        }
        empty={!stems.length && !stemUploads.length && (canEdit ? 'Trascina qui gli stem (click, guide, basi…) o usa “Aggiungi tracce”.' : 'Nessuna traccia.')}
      >
        <div className="md-stems" ref={stemList}>
          {stems.map((s, i) => (
            <StemRow
              key={s.id}
              stem={s}
              groups={groupOptions(stems)}
              canEdit={canEdit}
              cache={cache[s.path]}
              className={dragClass(i)}
              onPatch={(p) => patchStem(s.id, p)}
              onGrip={(e) => startDrag(e, i)}
              onRemove={() => removeStem(s)}
            />
          ))}
        </div>
        {stemUploads.map((u) => (
          <UploadRow key={u.key} upload={u} />
        ))}
      </Section>

      <Section
        title="Video"
        icon="video"
        canEdit={canEdit}
        accept={['video/*', ...VIDEO_EXTENSIONS.map((x) => `.${x}`)].join(',')}
        onFiles={(f) => upload('video', f)}
        button={video ? 'Sostituisci' : 'Carica video'}
        empty={!video && !videoUploads.length && (canEdit ? 'Trascina qui il video da proiettare in sincrono con la sequenza.' : 'Nessun video.')}
      >
        {video && (
          <div className="md-row role-video">
            <span className="swatch" />
            <span className="md-main">
              <span className="ellipsis" style={{ fontWeight: 600 }}>
                {video.name}
              </span>
              <span className="small faint ellipsis" title={video.file}>
                {video.file} · {formatBytes(video.size)}
              </span>
            </span>
            <label className="md-offset" title="Ritardo del video rispetto all’audio (negativo = in anticipo)">
              <span className="small faint">Offset</span>
              <input
                key={video.offset || 0}
                className="input se-tiny"
                type="number"
                step="0.01"
                defaultValue={video.offset || 0}
                disabled={!canEdit}
                onBlur={(e) => {
                  const offset = Number(e.target.value) || 0;
                  if (offset !== (video.offset || 0)) saveVideo(db, target, { ...video, offset }).catch(fail);
                }}
              />
              <span className="small faint">s</span>
            </label>
            {canEdit && canAlignVideo(item) && (
              <button
                className="toggle"
                onClick={syncVideo}
                disabled={aligning}
                title="Confronta l’audio del video con le tracce del brano e imposta l’offset da solo"
              >
                <Icon name="wand" size={11} /> {aligning ? 'Sincronizzo…' : 'Sincronizza'}
              </button>
            )}
            <CacheState c={cache[video.path]} />
            {canEdit && (
              <button className="toggle" onClick={removeVideo} title="Elimina il video">
                <Icon name="trash" size={11} />
              </button>
            )}
          </div>
        )}
        {videoUploads.map((u) => (
          <UploadRow key={u.key} upload={u} />
        ))}
      </Section>

      <ScoreFile setlistId={setlistId} item={item} canEdit={canEditSetlist} onTrack={onTrack} notify={notify} />
    </div>
  );
}

/**
 * The uploaded score of a song (PDF or image), shown in the app; without one
 * the song's link opens in the browser. Also in the "Spartito" tab.
 */
export function ScoreFile({ setlistId, item, canEdit: canEditSetlist, onTrack, notify }) {
  const cache = useMediaCache();
  const uploads = useUploads().filter((u) => u.itemId === item.id && u.kind === 'score');
  const canEdit = canEditSetlist && item.songEditable !== false;
  const target = mediaTarget(setlistId, item);
  const score = scoreOf(item);

  const upload = (files) => {
    const ok = files.filter(isScoreFile);
    if (ok.length < files.length) notify(SCORE_ONLY, true);
    if (ok.length) startUploads({ setlistId, item, kind: 'score', files: [ok[0]], onDone: onTrack, onError: (t) => notify(t, true) });
  };
  const removeScore = async () => {
    if (!confirm(`Eliminare lo spartito di “${item.title}”? ${deletionNote(target, [score.path])}`)) return;
    try {
      await deleteMediaFile(storage, score.path, target);
      await saveScore(db, target, null);
      onTrack(`Eliminato lo spartito di “${item.title}”`);
    } catch (e) {
      notify(`Media non aggiornati: ${e.message || e}`, true);
    }
  };

  return (
      <Section
        title="Spartito (PDF o immagine)"
        icon="file-text"
        canEdit={canEdit}
        accept={SCORE_ACCEPT}
        onFiles={upload}
        button={score ? 'Sostituisci' : 'Carica spartito'}
        empty={
          !score &&
          !uploads.length &&
          (canEdit
            ? 'Trascina qui lo spartito (PDF o foto jpg/png): lo vedi direttamente in Live, vista Spartito, e lo sfogli con il pedale Bluetooth.'
            : 'Nessuno spartito caricato.')
        }
      >
        {score && (
          <div className="md-row role-score">
            <span className="swatch" />
            <span className="md-main">
              <span className="ellipsis" style={{ fontWeight: 600 }}>
                {score.name}
              </span>
              <span className="small faint ellipsis" title={score.file}>
                {score.file} · {formatBytes(score.size)}
              </span>
            </span>
            <CacheState c={cache[score.path]} />
            {canEdit && (
              <button className="toggle" onClick={removeScore} title="Elimina lo spartito">
                <Icon name="trash" size={11} />
              </button>
            )}
          </div>
        )}
        {uploads.map((u) => (
          <UploadRow key={u.key} upload={u} />
        ))}
        {canEditSetlist && !canEdit && item.songId && (
          <p className="md-hint">Lo spartito è del brano in libreria: lo cambia chi può modificare il brano.</p>
        )}
      </Section>
  );
}
