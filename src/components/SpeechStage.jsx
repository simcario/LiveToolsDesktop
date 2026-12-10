import { useEffect, useRef } from 'react';
import { plainSlideText, slideColor } from '../shared/prompter.js';
import { moveSpeech, setSpeechStep, speechPrompter, toggleSpeechBlank, useSpeechState } from '../lib/speech';
import Icon from './Icon';
import SlideText from './SlideText';
import SlideTags from './SlideTags';

// Intervento / presentazione in the Palco, in place of waveform and mixer: the slide on
// the gobbo now, the next one, the buttons to move them and the whole sequence (a touch
// shows that slide). Pag ↑/↓ and the pedal do the same from the keyboard (App.jsx),
// the Telecomando from a phone. Copied into LiveTools Mobile with StageView.
// A slide by its label, otherwise by its first words (the paragraphs of a talk have no label).
const nameOf = (slides, id) => {
  const s = slides.find((x) => x.id === id);
  if (!s) return '';
  const words = plainSlideText(s.text).trim().split('\n')[0];
  return s.label?.trim() || (words.length > 28 ? `${words.slice(0, 27)}…` : words) || `Slide ${slides.indexOf(s) + 1}`;
};

export default function SpeechStage({ item, player }) {
  const { slides, order } = speechPrompter(item);
  const st = useSpeechState(item?.id);
  const step = order.length ? Math.min(st.step, order.length - 1) : -1;
  const shown = st.blank || step < 0 ? null : slides.find((s) => s.id === order[step]) || null;
  const nextId = order.slice(step + 1).find((id) => id !== order[step]);
  const next = nextId ? slides.find((s) => s.id === nextId) : null;
  const seq = useRef(null);
  useEffect(() => {
    seq.current?.querySelector('.sp-chip.is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [step]);

  // Past the first and the last slide the buttons change song, as Pag ↑/↓ do.
  const move = (dir) => {
    if (!moveSpeech(item, dir)) player.step(dir);
  };
  const atStart = step <= 0 && !st.blank;
  const atEnd = step >= order.length - 1 && !st.blank;

  if (!order.length) {
    return (
      <section className="sp sp-empty">
        <Icon name="lyrics" size={34} />
        <h2>{item.title || 'Intervento'}</h2>
        <p>Nessuna slide. Scrivi il testo nella pagina Scaletta (scheda “Testo gobbo”): ogni paragrafo, separato da una riga vuota, diventa una slide. Oppure crea e rifinisci le slide nella vista Gobbo.</p>
      </section>
    );
  }

  return (
    <section className="sp" aria-label="Intervento">
      <div className="sp-bar">
        <span className="sp-badge">
          <Icon name="lyrics" size={13} /> Intervento
        </span>
        <span className="sp-count mono">{st.blank ? 'Schermo vuoto' : `${step + 1} / ${order.length}`}</span>
        <span className="grow" />
        <span className="sp-hint small muted">Pag ↑ / Pag ↓, pedale o telecomando per le slide</span>
        <button
          className={`btn btn-sm ${st.blank ? 'is-on' : ''}`}
          onClick={() => toggleSpeechBlank(item)}
          aria-pressed={st.blank}
          title="Svuota il gobbo senza perdere il punto (premi di nuovo, o avanti, per tornare alla slide)"
        >
          <Icon name="eye" size={14} /> Vuota
        </button>
      </div>

      <div className="sp-main">
        <button className="sp-nav" onClick={() => move(-1)} title={atStart ? 'Brano precedente (Pag ↑)' : 'Slide precedente (Pag ↑)'} aria-label={atStart ? 'Brano precedente' : 'Slide precedente'}>
          <Icon name={atStart ? 'skip-back' : 'chevron-left'} size={30} />
        </button>
        <div className={`sp-screen ${st.blank ? 'is-blank' : ''}`} style={{ '--slide-color': shown ? slideColor(slides, shown.id) : 'var(--faint)' }}>
          <SlideTags slide={shown} className="sp-tags" />
          {shown ? <SlideText text={shown.text} className="sp-current" max={72} /> : <span className="sp-blank">Gobbo vuoto</span>}
        </div>
        <button className="sp-nav is-next" onClick={() => move(1)} title={atEnd ? 'Brano successivo (Pag ↓)' : 'Slide successiva (Pag ↓)'} aria-label={atEnd ? 'Brano successivo' : 'Slide successiva'}>
          <Icon name={atEnd ? 'skip-forward' : 'chevron-right'} size={30} />
        </button>
      </div>

      <div className="sp-next">
        <span className="sp-next-label">{next ? `Poi: ${nameOf(slides, next.id)}` : 'Ultima slide'}</span>
        {next && <SlideText text={next.text} className="sp-next-text" max={20} />}
      </div>

      <div className="sp-seq" ref={seq}>
        {order.map((id, i) => (
          <button
            key={`${id}-${i}`}
            className={`sp-chip ${i === step && !st.blank ? 'is-on' : ''} ${i < step ? 'is-done' : ''}`}
            style={{ '--slide-color': slideColor(slides, id) }}
            onClick={() => setSpeechStep(item, i)}
            title={slides.find((s) => s.id === id)?.text || ''}
          >
            <span className="mono">{i + 1}</span> <span className="ellipsis">{nameOf(slides, id)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
