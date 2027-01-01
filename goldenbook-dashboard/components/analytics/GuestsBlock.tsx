// People using the app without an account. Only app 1.3.0 and later report
// this, so zeros are expected until that version is in the stores.

import type { TranslationKeys } from "@/lib/i18n";
import type { GuestAnalytics } from "@/lib/api/analytics-v2";
import { KpiCard } from "./atoms";
import { formatPct } from "./format";

export default function GuestsBlock({ d, t }: { d: GuestAnalytics; t: TranslationKeys["behaviorV2"] }) {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-base font-bold text-text">{t.guestsTitle}</h3>
        <p className="text-xs text-muted mt-0.5 max-w-2xl">{t.guestsSub}</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
        <KpiCard
          label={t.guestSessions}
          value={d.sessions.toLocaleString()}
          hint={t.guestSessionsHint.replace("{{n}}", d.sessionsWithPlaceOpen.toLocaleString())}
        />
        <KpiCard label={t.newInstalls} value={d.newInstalls.toLocaleString()} hint={t.newInstallsHint} />
        <KpiCard label={t.installsReturned} value={formatPct(d.returnedNextDayPct, "-")} />
        <KpiCard label={t.guestSignIns} value={d.signedInFromGuest.toLocaleString()} hint={t.guestSignInsHint} />
      </div>
    </div>
  );
}
