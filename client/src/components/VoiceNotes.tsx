/**
 * Voice notes on an inspection: tap, speak, stop. Saved on the phone first (works offline) and synced like a photo.
 * Shown in the inspection report with a player; the certificate says one exists and where to listen.
 */
import { useEffect, useRef, useState } from 'react';
import { Mic, Square, Trash2 } from 'lucide-react';
import type { Inspection } from '@think/shared';
import { usePhotoUrl } from './Inputs.tsx';
import { cx, useToast } from './ui.tsx';

export type VoiceNote = NonNullable<Inspection['voiceNotes']>[number];
const MAX_SECONDS = 180;
export const fmtSecs = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

function pickMime(): string {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus'];
  if (typeof MediaRecorder === 'undefined') return '';
  return options.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) ?? '';
}

export function VoiceNotes({ notes, editable, onAdd, onRemove, compact }: {
  notes: VoiceNote[]; editable: boolean; compact?: boolean;
  onAdd?: (blob: Blob, seconds: number) => Promise<void>; onRemove?: (id: string) => void;
}) {
  const toast = useToast();
  const [rec, setRec] = useState<{ started: number } | null>(null);
  const [now, setNow] = useState(0);
  const [saving, setSaving] = useState(false);
  const mr = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const supported = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

  useEffect(() => {
    if (!rec) return;
    const t = window.setInterval(() => {
      const s = (Date.now() - rec.started) / 1000;
      setNow(s);
      if (s >= MAX_SECONDS) stop();
    }, 250);
    return () => window.clearInterval(t);
  }, [rec]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stream.current?.getTracks().forEach((t) => t.stop()); }, []);

  const start = async () => {
    if (!supported) { toast('This browser cannot record audio. Use Chrome, or Safari on iPhone.', 'err'); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = s;
      const mime = pickMime();
      const r = new MediaRecorder(s, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
      chunks.current = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = async () => {
        s.getTracks().forEach((t) => t.stop());
        const seconds = (Date.now() - started) / 1000;
        const blob = new Blob(chunks.current, { type: (r.mimeType || mime || 'audio/webm').split(';')[0] });
        setRec(null);
        if (seconds < 1 || !blob.size) { toast('Too short, nothing saved'); return; }
        setSaving(true);
        try { await onAdd?.(blob, Math.round(seconds)); toast('Voice note saved'); } catch (e) { toast((e as Error).message, 'err'); } finally { setSaving(false); }
      };
      const started = Date.now();
      r.start(1000);
      mr.current = r;
      setNow(0); setRec({ started });
    } catch (e) {
      const name = (e as Error).name;
      toast(name === 'NotAllowedError' ? 'Allow the microphone for this site in your browser, then tap again.' : 'Could not start the microphone.', 'err');
    }
  };
  const stop = () => { if (mr.current && mr.current.state !== 'inactive') mr.current.stop(); };

  if (!editable && !notes.length) return null;
  if (compact) return (
    <div data-voice-notes className="space-y-2">
      {notes.map((n) => <VoiceRow key={n.id} note={n} onRemove={editable ? onRemove : undefined} />)}
      {editable && (rec ? (
        <button type="button" onClick={stop} data-voice-stop className="flex h-11 w-full items-center gap-2.5 rounded-full bg-rose-600 px-4 text-[15px] font-semibold text-white active:scale-[.99]">
          <span className="relative grid h-5 w-5 place-items-center"><span className="absolute inset-0 animate-ping rounded-full bg-white/40" /><Square className="h-3 w-3 fill-white" /></span>
          Stop · {fmtSecs(now)}</button>
      ) : (
        <button type="button" onClick={start} disabled={saving} data-voice-record className="flex h-11 items-center gap-2 rounded-full bg-brand-50 px-4 text-[15px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-200 active:scale-[.98] disabled:opacity-60">
          <Mic className="h-4 w-4" />{saving ? 'Saving…' : notes.length ? 'Another' : 'Voice note'}</button>
      ))}
    </div>
  );
  return (
    <div data-voice-notes>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="label !mb-0">Voice note <span className="font-normal text-slate-400">(optional)</span></span>
        {notes.length > 0 && <span className="text-[13px] text-slate-400">{notes.length} recorded</span>}
      </div>
      {notes.length > 0 && <div className="mb-2 space-y-2">{notes.map((n) => <VoiceRow key={n.id} note={n} onRemove={editable ? onRemove : undefined} />)}</div>}
      {editable && (rec ? (
        <button type="button" onClick={stop} data-voice-stop
          className="flex w-full items-center gap-3 rounded-[14px] bg-rose-600 px-4 py-3 text-left text-white shadow-[0_8px_20px_-10px_rgb(225_29_72/0.8)] transition active:scale-[.99]">
          <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/20"><span className="absolute inset-0 animate-ping rounded-full bg-white/25" /><Square className="h-4 w-4 fill-white" /></span>
          <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold">Recording… tap to stop</span><span className="block text-[13px] text-white/80">{fmtSecs(now)} of {fmtSecs(MAX_SECONDS)}</span></span>
        </button>
      ) : (
        <button type="button" onClick={start} disabled={saving} data-voice-record
          className="flex w-full items-center gap-3 rounded-[14px] border border-dashed border-brand-300 bg-brand-50/50 px-4 py-3 text-left transition hover:bg-brand-50 active:scale-[.99] disabled:opacity-60">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600 text-white"><Mic className="h-4 w-4" /></span>
          <span className="min-w-0 flex-1"><span className="block text-[16px] font-semibold text-brand-700">{saving ? 'Saving…' : notes.length ? 'Record another' : 'Record a voice note'}</span>
            <span className="block text-[13px] text-slate-500">Say what you found. Up to 3 minutes.</span></span>
        </button>
      ))}
    </div>
  );
}

/** Chrome writes recordings without a length, so the player shows no total time. Seeking to the end once makes it read it. */
function fixDuration(e: React.SyntheticEvent<HTMLAudioElement>) {
  const a = e.currentTarget;
  if (a.duration !== Infinity) return;
  const back = () => { a.removeEventListener('timeupdate', back); a.currentTime = 0; };
  a.addEventListener('timeupdate', back);
  a.currentTime = 1e101;
}

function VoiceRow({ note, onRemove }: { note: VoiceNote; onRemove?: (id: string) => void }) {
  const url = usePhotoUrl(note.id);
  return (
    <div className="flex items-center gap-2 rounded-[14px] bg-slate-500/[.06] p-2 pl-3" data-voice-row>
      <Mic className="h-4 w-4 shrink-0 text-brand-600" />
      {url ? <audio controls preload="metadata" src={url} className="h-9 min-w-0 flex-1" onLoadedMetadata={fixDuration} /> : <span className="flex-1 text-[14px] text-slate-500">Loading…</span>}
      <span className="shrink-0 text-[12.5px] text-slate-500 tabular">{fmtSecs(note.seconds)}{note.by ? ` · ${note.by.split(' ')[0]}` : ''}</span>
      {onRemove && <button type="button" onClick={() => onRemove(note.id)} aria-label="Delete voice note" className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-full text-rose-600 hover:bg-rose-500/[.08]')}><Trash2 className="h-4 w-4" /></button>}
    </div>
  );
}
