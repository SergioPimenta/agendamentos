import { cn } from '../../lib/cn';
import { fmtDuration } from '../../lib/format';
import type { Slot } from '../../types';

interface Props {
  slots: Slot[];
  step: number;
  onPick: (time: string) => void;
  /** Janela escolhida (início inclusivo, fim exclusivo), destacada na faixa. */
  selected?: { start: string; end: string } | null;
}

const LABEL: Record<Slot['state'], string> = {
  free: 'Livre',
  booked: 'Ocupado',
  blocked: 'Indisponível',
  past: 'Horário passado',
};

/** Faixa horizontal com um botão por intervalo (ex.: 30 min) do dia. */
export function SlotStrip({ slots, step, onPick, selected }: Props) {
  if (!slots.length) return null;
  const perHour = Math.max(1, Math.round(60 / step));
  // Agrupa os intervalos escolhidos (livres e seguidos) em um único bloco.
  const isChosen = (t: Slot) => t.state === 'free' && !!selected && t.time >= selected.start && t.time < selected.end;
  const runs: { chosen: boolean; items: Slot[] }[] = [];
  for (const t of slots) {
    const c = isChosen(t);
    const last = runs[runs.length - 1];
    if (c && last?.chosen) last.items.push(t);
    else runs.push({ chosen: c, items: [t] });
  }
  return (
    <div className="-mx-1 overflow-x-auto px-1 pb-1">
      <div className="min-w-max sm:min-w-0">
        <div className="mb-1.5 flex gap-[3px]">
          {slots.map((s, i) => (
            <div key={s.time} className="min-w-6 flex-1 text-[10.5px] font-medium text-stone-light">
              {i % perHour === 0 ? s.time.slice(0, 2) + 'h' : ''}
            </div>
          ))}
        </div>
        <div className="flex gap-[3px]" role="group" aria-label="Horários do dia">
          {runs.map((run) => {
            if (run.chosen) {
              // Trecho escolhido: uma barra só, com a duração centralizada.
              const n = run.items.length;
              return (
                <button
                  key={`sel-${run.items[0].time}`}
                  type="button"
                  aria-label={`Selecionado ${selected?.start} às ${selected?.end}`}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    const idx = Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n)));
                    onPick(run.items[idx].time);
                  }}
                  style={{ flex: `${n} 1 0%`, minWidth: n * 24 + (n - 1) * 3 }}
                  className="h-11 rounded-[9px] border border-sage-700 bg-sage-700 text-[13px] font-semibold text-cream shadow-[0_10px_18px_-10px_rgba(44,54,39,0.6)]"
                >
                  {fmtDuration(n * step)}
                </button>
              );
            }
            const s = run.items[0];
            const free = s.state === 'free';
            return (
              <button
                key={s.time}
                type="button"
                disabled={!free}
                onClick={() => onPick(s.time)}
                title={`${s.time} · ${s.mine ? 'Sua reserva' : LABEL[s.state]}${free ? ` · ${fmtDuration(step)}` : ''}`}
                aria-label={`${s.time} ${s.mine ? 'sua reserva' : LABEL[s.state]}`}
                className={cn(
                  'h-11 min-w-6 flex-1 rounded-[9px] text-[9px] font-semibold tracking-tighter transition-all duration-200',
                  free && 'border border-sage/30 bg-sage/15 text-transparent hover:-translate-y-0.5 hover:bg-sage-700 hover:text-cream hover:shadow-[0_10px_18px_-10px_rgba(44,54,39,0.6)] focus-visible:bg-sage-700 focus-visible:text-cream',
                  s.state === 'booked' && !s.mine && 'bg-hatch bg-mist-light',
                  s.mine && 'bg-sage-700 text-cream',
                  s.state === 'blocked' && 'bg-hatch bg-clay-dim',
                  s.state === 'past' && 'bg-sand-deep/70',
                )}
              >
                {(free || s.mine) && s.time.slice(0, 5)}
              </button>
            );
          })}
        </div>
        {selected && (
          <p className="mt-2 text-[12.5px] font-semibold text-sage-800">
            Selecionado: {selected.start} às {selected.end}
          </p>
        )}
      </div>
    </div>
  );
}
