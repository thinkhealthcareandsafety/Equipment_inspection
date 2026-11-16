/**
 * Planned visits in Zoho Calendar (or Google / the phone's calendar): subscribe once to the feed link and every
 * planned, moved or cancelled visit follows on its own.
 */
import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Smartphone } from 'lucide-react';
import { api } from '../lib/api.ts';
import { Button, Sheet, useToast } from './ui.tsx';

export function CalendarSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!open || url) return;
    api<{ url: string }>('/calendar-link').then((r) => setUrl(r.url)).catch(() => toast('Connect to the internet to get the calendar link', 'err'));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); toast('Link copied'); window.setTimeout(() => setCopied(false), 2500); }
    catch { toast('Select the link and copy it', 'err'); }
  };
  const step = (n: number, body: React.ReactNode) => (
    <li className="flex gap-3"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-600 text-[13px] font-bold text-white">{n}</span><span className="pt-0.5">{body}</span></li>
  );

  return (
    <Sheet open={open} onClose={onClose} title="Visits in your calendar"
      footer={<a href="https://calendar.zoho.in" target="_blank" rel="noopener noreferrer" className="flex-1">
        <Button variant="primary" className="w-full" icon={<ExternalLink className="h-4 w-4" />}>Open Zoho Calendar</Button></a>}>
      <p className="-mt-1 text-[15px] leading-snug text-slate-600">Every planned visit shows in the calendar with the site, who goes, units left, the site contact and a map link. Changes and cancellations follow by themselves.</p>
      <div className="mt-4 flex gap-2" data-calendar-link>
        <input readOnly className="input min-w-0 flex-1 font-mono text-[13px]" value={url || 'Getting the link…'} onFocus={(e) => e.target.select()} aria-label="Calendar link" />
        <Button variant={copied ? 'dark' : 'primary'} icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} disabled={!url} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
      <div className="mt-5 text-[13px] font-semibold text-slate-500">Zoho Calendar (once)</div>
      <ol className="mt-2 space-y-2.5 text-[15px] leading-snug text-slate-800">
        {step(1, <>Copy the link above and open <b>Zoho Calendar</b>.</>)}
        {step(2, <>On the left, next to <b>Subscribed calendars</b>, tap <b>+</b> (or <b>Settings → Calendars → Subscribe calendar</b>) and choose <b>By URL</b>.</>)}
        {step(3, <>Paste the link, name it <b>Think Inspect visits</b> and tap <b>Subscribe</b>.</>)}
      </ol>
      <p className="mt-3 text-[13px] text-slate-500">Google Calendar: Other calendars → + → From URL. Same link.</p>
      {url && (
        <a href={url.replace(/^https?:/, 'webcal:')} className="mt-4 flex items-center gap-2 text-[15px] font-semibold text-brand-700" data-calendar-phone>
          <Smartphone className="h-4 w-4" />Add to this phone's calendar instead
        </a>
      )}
    </Sheet>
  );
}
