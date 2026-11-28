import type { ScheduleWindow } from '../api';
import { useI18n } from '../i18n';
import { Button, Toggle } from '../ui';

/** Edits a list of weekly time windows. value === null means "always". */
export function ScheduleEditor({
  value,
  onChange,
}: {
  value: ScheduleWindow[] | null;
  onChange: (v: ScheduleWindow[] | null) => void;
}) {
  const { t, list } = useI18n();
  const days = list('days');
  const always = !value || value.length === 0;
  const setWin = (i: number, w: ScheduleWindow) =>
    onChange((value ?? []).map((x, k) => (k === i ? w : x)));

  return (
    <div className="space-y-3">
      <Toggle
        checked={always}
        onChange={(v) =>
          onChange(v ? null : [{ days: [1, 2, 3, 4, 5, 6], from: '09:00', to: '21:00' }])
        }
        label={t('rules.always')}
      />
      {!always &&
        value!.map((w, i) => (
          <div
            key={i}
            className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 p-2"
          >
            <div className="flex gap-1">
              {days.map((d, di) => {
                const on = w.days.includes(di);
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() =>
                      setWin(i, {
                        ...w,
                        days: on ? w.days.filter((x) => x !== di) : [...w.days, di].sort(),
                      })
                    }
                    className={`h-7 w-8 rounded text-xs font-medium ${on ? 'bg-brand text-white' : 'bg-slate-100 text-slate-500'}`}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
            <input
              type="time"
              className="input w-auto py-1"
              value={w.from}
              onChange={(e) => setWin(i, { ...w, from: e.target.value })}
            />
            –
            <input
              type="time"
              className="input w-auto py-1"
              value={w.to}
              onChange={(e) => setWin(i, { ...w, to: e.target.value })}
            />
            <button
              type="button"
              className="px-2 text-slate-400 hover:text-red-600"
              onClick={() => onChange(value!.filter((_, k) => k !== i))}
            >
              ✕
            </button>
          </div>
        ))}
      {!always && (
        <Button
          size="sm"
          type="button"
          onClick={() => onChange([...(value ?? []), { days: [0, 6], from: '10:00', to: '20:00' }])}
        >
          + {t('rules.addWindow')}
        </Button>
      )}
    </div>
  );
}
