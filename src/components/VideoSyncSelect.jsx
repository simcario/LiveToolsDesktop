import { videoSyncOf } from '../lib/settings';

// Sincronia video: the videos shown ahead of the audio (or later) on every output, as the
// Anticipo of the Gobbo. Steps in the toolbar; the fine setting is in Preferenze › Generale › Video.
const STEPS = [-500, -300, -200, -150, -100, -50, 0, 50, 100, 150, 200, 300, 500];

export const videoSyncLabel = (ms) => (!ms ? 'Video a tempo' : ms > 0 ? `Video in anticipo ${ms} ms` : `Video in ritardo ${-ms} ms`);

export default function VideoSyncSelect({ settings, update }) {
  const value = videoSyncOf(settings);
  const steps = STEPS.includes(value) ? STEPS : [...STEPS, value].sort((a, b) => a - b);
  return (
    <select
      className="select"
      value={value}
      onChange={(e) => update({ videoSync: Number(e.target.value) })}
      title="Sincronia video: sposta tutti i video rispetto all’audio, su ogni uscita (finestra, monitor in rete, NDI). Si somma all’offset di ogni video. Regolazione fine in Preferenze › Generale › Video"
      aria-label="Sincronia del video con l’audio"
    >
      {steps.map((v) => (
        <option key={v} value={v}>
          {videoSyncLabel(v)}
        </option>
      ))}
    </select>
  );
}
