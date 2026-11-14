/** Short on time and the defect is obvious: mark the unit not fit for use with one line, then sign. */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button, cx, Sheet } from './ui.tsx';

const COMMON = ['Wheel / tyre damaged', 'Brake not working', 'Frame bent or broken', 'Strap / belt missing', 'Lock or pin not working', 'Parts missing'];

export function QuickFailSheet({ open, onClose, onConfirm, tag }: { open: boolean; onClose: () => void; onConfirm: (reason: string) => void; tag: string }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState('');
  useEffect(() => { if (open) { setPicked([]); setText(''); } }, [open]);
  const reason = [...picked, text.trim()].filter(Boolean).join('; ');
  return (
    <Sheet open={open} onClose={onClose} title="Not fit for use"
      footer={<Button variant="danger" className="flex-1" icon={<X className="h-5 w-5" />} disabled={!reason} onClick={() => onConfirm(reason)}>Mark not fit &amp; sign</Button>}>
      <div className="-mt-1 mb-4 text-[15px] text-slate-500"><b className="text-slate-800">{tag}</b> goes out of service. The checklist can stay unfinished.</div>
      <div className="mb-1.5 text-[13px] font-semibold text-slate-500">What is wrong? Tap or type</div>
      <div className="mb-3 flex flex-wrap gap-2" data-quick-reasons>
        {COMMON.map((c) => {
          const on = picked.includes(c);
          return <button key={c} type="button" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== c) : [...picked, c])}
            className={cx('h-10 rounded-full px-3.5 text-[14.5px] font-semibold ring-1 ring-inset transition active:scale-95', on ? 'bg-rose-600 text-white ring-rose-600' : 'bg-white text-slate-700 ring-slate-200')}>{c}</button>;
        })}
      </div>
      <textarea className="input min-h-[84px] resize-y" rows={3} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} placeholder="Anything else, e.g. left wheel punctured" aria-label="What is wrong" />
    </Sheet>
  );
}
