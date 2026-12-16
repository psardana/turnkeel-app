import {
  RECURRENCE_DUE_AFTER_MAX,
  recurrenceUnits,
  type RecurrenceRuleFields,
  type RecurrenceUnit,
} from '@turnkeel/protocol';
import { useId, useState, type FormEvent } from 'react';
import { Field, FormError } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { addDays } from '@/lib/board-views';
import { formatDate } from '@/lib/dates';
import { nextCardDates } from '@/lib/planning';
import { useReturnFocus } from '@/lib/return-focus';
import { messages } from '@/messages';

/** The most of each unit a rule takes. */
const maxEvery: Record<RecurrenceUnit, number> = { day: 365, week: 52, month: 12 };

/** The day of the week of a date, 1 (Monday) to 7 (Sunday). */
export function weekdayOfDate(date: string): number {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return ((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7) + 1;
}

/** What the form holds, as typed. */
export interface RuleForm {
  every: string;
  unit: RecurrenceUnit;
  weekdays: number[];
  monthDay: string;
  startsOn: string;
  /** False until the person picks the first date: it then follows the rule's next date. */
  startsTouched: boolean;
  dueAfter: string;
}

/**
 * A new rule: every week on today's weekday, due the same day, its first card on the
 * rule's first date after today: today's card is the one being repeated.
 */
export function newRuleForm(today: string): RuleForm {
  return {
    every: '1',
    unit: 'week',
    weekdays: [weekdayOfDate(today)],
    monthDay: String(Number(today.slice(8, 10))),
    startsOn: addDays(today, 1),
    startsTouched: false,
    dueAfter: '0',
  };
}

type RuleErrors = Partial<
  Record<'every' | 'weekdays' | 'monthDay' | 'startsOn' | 'dueAfter', string>
>;

const whole = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN);

/** The rule the form says, or the sentence of each field that is not right yet. */
export function ruleOfForm(
  form: RuleForm,
  today: string,
): { ok: true; rule: RecurrenceRuleFields } | { ok: false; errors: RuleErrors } {
  const errors: RuleErrors = {};
  const every = whole(form.every);
  const max = maxEvery[form.unit];
  if (!(every >= 1 && every <= max)) errors.every = messages.planning.everyRange(max);
  if (form.unit === 'week' && form.weekdays.length === 0)
    errors.weekdays = messages.planning.pickWeekday;
  const monthDay = whole(form.monthDay);
  if (form.unit === 'month' && !(monthDay >= 1 && monthDay <= 31))
    errors.monthDay = messages.planning.monthDayRange;
  const dueAfter = whole(form.dueAfter);
  if (!(dueAfter >= 0 && dueAfter <= RECURRENCE_DUE_AFTER_MAX))
    errors.dueAfter = messages.planning.dueAfterRange;
  const startsOn = startsOnOf(form, today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn)) errors.startsOn = messages.planning.dateNeeded;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    rule: {
      every,
      unit: form.unit,
      ...(form.unit === 'week' ? { weekdays: [...form.weekdays].sort((a, b) => a - b) } : {}),
      ...(form.unit === 'month' ? { monthDay } : {}),
      startsOn,
      dueAfterDays: dueAfter,
    },
  };
}

/**
 * The first date: as picked, or, until it is picked, the rule's first date after today.
 * Today is left out: the card being
 * repeated is today's card, and a rule from today would copy it within the quarter hour.
 */
function startsOnOf(form: RuleForm, today: string): string {
  if (form.startsTouched) return form.startsOn;
  const tomorrow = addDays(today, 1);
  const every = whole(form.every);
  if (!(every >= 1)) return tomorrow;
  const [next] = nextCardDates(
    {
      every,
      unit: form.unit,
      weekdays: form.unit === 'week' ? form.weekdays : [],
      monthDay: form.unit === 'month' ? whole(form.monthDay) || null : null,
      startsOn: tomorrow,
    },
    tomorrow,
    1,
  );
  return next ?? tomorrow;
}

/** "Next cards: 16 Nov, 23 Nov, 30 Nov", worked out by `core`, or null while the rule is not whole. */
export function nextCardsText(form: RuleForm, today: string): string | null {
  const checked = ruleOfForm(form, today);
  if (!checked.ok) return null;
  const { rule } = checked;
  const dates = nextCardDates(
    {
      every: rule.every,
      unit: rule.unit,
      weekdays: rule.weekdays ?? [],
      monthDay: rule.monthDay ?? null,
      startsOn: rule.startsOn,
    },
    today,
    3,
  );
  if (dates.length === 0) return null;
  return messages.planning.nextCards(dates.map((date) => formatDate(date)));
}

/**
 * "Repeat this card": Every, a number and days, weeks or months; for weeks,
 * seven checkboxes from Mon to Sun; for months, the day of the month; the first date; and
 * how many days after it a card is due. Under them, the next three dates. The same form
 * edits a rule in the project's settings. `onSubmit` answers the server's sentence when
 * it refuses, and the dialog stays open.
 */
export function RepeatDialog({
  open,
  today,
  initial,
  title = messages.planning.repeatTitle,
  intro = messages.planning.repeatIntro,
  submitLabel = messages.planning.makeRule,
  onClose,
  onSubmit,
  returnFocus,
}: {
  open: boolean;
  /** The workspace's date. */
  today: string;
  /** The form of a rule being edited; a new rule otherwise. */
  initial?: RuleForm;
  title?: string;
  intro?: string;
  submitLabel?: string;
  onClose: () => void;
  onSubmit: (rule: RecurrenceRuleFields) => Promise<string | null>;
  returnFocus?: () => HTMLElement | null;
}) {
  const focus = useReturnFocus(returnFocus);
  const everyId = useId();
  const [form, setForm] = useState<RuleForm>(() => initial ?? newRuleForm(today));
  const [errors, setErrors] = useState<RuleErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setForm(initial ?? newRuleForm(today));
      setErrors({});
      setError(null);
    }
  }
  const change = (patch: Partial<RuleForm>) => setForm((now) => ({ ...now, ...patch }));
  const startsOn = startsOnOf(form, today);
  const next = nextCardsText(form, today);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const checked = ruleOfForm(form, today);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setError(null);
    setPending(true);
    try {
      const refused = await onSubmit(checked.rule);
      if (refused !== null) setError(refused);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent {...focus}>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{intro}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <span id={everyId} className="text-body font-medium">
              {messages.planning.every}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={maxEvery[form.unit]}
                className="w-20"
                aria-labelledby={everyId}
                aria-invalid={errors.every ? true : undefined}
                value={form.every}
                onChange={(event) => change({ every: event.target.value })}
              />
              <NativeSelect
                aria-label={messages.planning.unit}
                value={form.unit}
                onChange={(event) => change({ unit: event.target.value as RecurrenceUnit })}
              >
                {recurrenceUnits.map((unit) => (
                  <NativeSelectOption key={unit} value={unit}>
                    {messages.planning.unitNames[unit]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {errors.every ? <p className="text-meta text-state-failed">{errors.every}</p> : null}
          </div>
          {form.unit === 'week' ? (
            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-body font-medium">{messages.planning.weekdays}</legend>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {messages.planning.weekdayShort.map((short, index) => {
                  const day = index + 1;
                  const on = form.weekdays.includes(day);
                  return (
                    <label key={short} data-touch className="flex items-center gap-1.5 py-1">
                      <Checkbox
                        checked={on}
                        aria-label={messages.planning.weekdayLong[index]}
                        onCheckedChange={(value) =>
                          change({
                            weekdays:
                              value === true
                                ? [...form.weekdays.filter((one) => one !== day), day]
                                : form.weekdays.filter((one) => one !== day),
                          })
                        }
                      />
                      <span aria-hidden="true">{short}</span>
                    </label>
                  );
                })}
              </div>
              {errors.weekdays ? (
                <p className="text-meta text-state-failed">{errors.weekdays}</p>
              ) : null}
            </fieldset>
          ) : null}
          {form.unit === 'month' ? (
            <Field
              label={messages.planning.monthDay}
              hint={messages.planning.monthDayHint}
              error={errors.monthDay}
            >
              {(control) => (
                <Input
                  {...control}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={31}
                  className="w-20"
                  value={form.monthDay}
                  onChange={(event) => change({ monthDay: event.target.value })}
                />
              )}
            </Field>
          ) : null}
          <Field label={messages.planning.firstCardOn} error={errors.startsOn}>
            {(control) => (
              <Input
                {...control}
                type="date"
                className="w-fit"
                value={startsOn}
                onChange={(event) => change({ startsOn: event.target.value, startsTouched: true })}
              />
            )}
          </Field>
          <Field
            label={messages.planning.dueAfter}
            hint={messages.planning.daysAfter}
            error={errors.dueAfter}
          >
            {(control) => (
              <Input
                {...control}
                type="number"
                inputMode="numeric"
                min={0}
                max={RECURRENCE_DUE_AFTER_MAX}
                className="w-20"
                value={form.dueAfter}
                onChange={(event) => change({ dueAfter: event.target.value })}
              />
            )}
          </Field>
          {next !== null ? (
            <p className="text-meta text-muted-foreground" data-next-cards>
              {next}
            </p>
          ) : null}
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
