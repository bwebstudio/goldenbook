"use client";

/**
 * UserBehaviorV2Client
 *
 * Consumes the admin analytics V2 endpoints in parallel and renders a
 * stacked view: Users, Retention, Content, Attribution, Features, Search,
 * Push. A single period selector (7/30/90 d) at the top re-fetches
 * everything (retention and the search trend use fixed 12-week windows).
 * Beside it, "exclude task traffic" (on by default) asks for audience=core,
 * which leaves out users sent by reward apps; off shows everyone.
 * A section whose endpoint failed says so instead of disappearing.
 *
 * Shows a clear empty state when the pipeline has no data yet — this is the
 * normal state just after the mobile OTA update reaches users but before
 * enough sessions land in analytics_events.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useT, type TranslationKeys } from "@/lib/i18n";
import Card from "@/components/ui/Card";
import {
  fetchUsersAnalytics,
  fetchContentAnalytics,
  fetchFeaturesAnalytics,
  fetchSearchAnalytics,
  fetchRetentionAnalytics,
  fetchPushAnalytics,
  fetchGuestAnalytics,
  fetchAttributionAnalytics,
  type AnalyticsAudience,
  type AnalyticsPeriod,
  type UsersAnalytics,
  type ContentAnalytics,
  type FeaturesAnalytics,
  type SearchAnalytics,
  type RetentionAnalytics,
  type PushAnalytics,
  type GuestAnalytics,
  type AttributionAnalytics,
} from "@/lib/api/analytics-v2";
import { BlockError, KpiCard, LegendDot, TopList } from "@/components/analytics/atoms";
import { fill, formatPct, formatSec, shortDate } from "@/components/analytics/format";
import RetentionBlock from "@/components/analytics/RetentionBlock";
import GuestsBlock from "@/components/analytics/GuestsBlock";
import PushBlock from "@/components/analytics/PushBlock";
import AttributionBlock from "@/components/analytics/AttributionBlock";

type Bundle = {
  users: UsersAnalytics | null;
  content: ContentAnalytics | null;
  features: FeaturesAnalytics | null;
  search: SearchAnalytics | null;
  retention: RetentionAnalytics | null;
  push: PushAnalytics | null;
  attribution: AttributionAnalytics | null;
  guests: GuestAnalytics | null;
};

export default function UserBehaviorV2Client() {
  const t = useT();
  const a = t.behaviorV2;
  const [period, setPeriod] = useState<AnalyticsPeriod>("30");
  const [audience, setAudience] = useState<AnalyticsAudience>("core");
  const [reloadKey, setReloadKey] = useState(0);
  // `fetchState` is keyed on (period, audience, reloadKey) so a fresh fetch
  // starts in the "loading" phase without a separate setState + cascading
  // render.
  const [fetchState, setFetchState] = useState<
    | { phase: "loading"; key: string }
    | { phase: "error"; key: string }
    | { phase: "data"; key: string; data: Bundle }
  >(() => ({ phase: "loading", key: `${period}:${audience}:${reloadKey}` }));

  const retry = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    const key = `${period}:${audience}:${reloadKey}`;
    let cancelled = false;
    Promise.allSettled([
      fetchUsersAnalytics(period, audience),
      fetchContentAnalytics(period, audience),
      fetchFeaturesAnalytics(period, audience),
      fetchSearchAnalytics(period, audience),
      fetchRetentionAnalytics(audience),
      fetchPushAnalytics(period, audience),
      fetchAttributionAnalytics(period, audience),
      fetchGuestAnalytics(period, audience),
    ]).then((results) => {
      if (cancelled) return;
      const [u, c, f, s, r, p, at, g] = results;
      const names = ["users", "content", "features", "search", "retention", "push", "attribution", "guests"];
      results.forEach((res, i) => {
        if (res.status === "rejected") {
          console.error(`[UserBehaviorV2] ${names[i]} analytics failed:`, res.reason);
        }
      });
      if (results.every((res) => res.status === "rejected")) {
        setFetchState({ phase: "error", key });
        return;
      }
      setFetchState({
        phase: "data",
        key,
        data: {
          users:    u.status === "fulfilled" ? u.value : null,
          content:  c.status === "fulfilled" ? c.value : null,
          features: f.status === "fulfilled" ? f.value : null,
          search:   s.status === "fulfilled" ? s.value : null,
          retention:   r.status === "fulfilled" ? r.value : null,
          push:        p.status === "fulfilled" ? p.value : null,
          attribution: at.status === "fulfilled" ? at.value : null,
          guests:      g.status === "fulfilled" ? g.value : null,
        },
      });
    });
    return () => { cancelled = true; };
  }, [period, audience, reloadKey]);

  // Reset to "loading" whenever the request key changes (filters or retry).
  const currentKey = `${period}:${audience}:${reloadKey}`;
  const loading = fetchState.phase === "loading" || fetchState.key !== currentKey;
  const error = !loading && fetchState.phase === "error";
  const data = !loading && fetchState.phase === "data" ? fetchState.data : null;

  const hasAnyData = useMemo(() => {
    if (!data) return false;
    return (
      (data.users?.kpis.mau ?? 0) > 0 ||
      (data.users?.dau.some((d) => d.dau > 0) ?? false) ||
      (data.content?.mostViewed.length ?? 0) > 0 ||
      (data.features && (data.features.now.count + (data.features.now.impressions ?? 0) + data.features.concierge.count + data.features.search.count + data.features.routes.starts) > 0) ||
      (data.search?.totals.count ?? 0) > 0
    );
  }, [data]);

  return (
    <section className="flex flex-col gap-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-text">{a.title}</h2>
          <p className="text-sm text-muted mt-0.5">{a.subtitle}</p>
        </div>
        <div className="flex flex-col items-end gap-2 shrink-0">
          <PeriodSelector value={period} onChange={setPeriod} labels={a.period} />
          <AudienceToggle
            excludeTasks={audience === "core"}
            onChange={(on) => setAudience(on ? "core" : "all")}
            label={a.excludeTaskTraffic}
            hint={a.excludeTaskTrafficHint}
          />
        </div>
      </header>

      {loading && <Card className="!py-8 text-center"><p className="text-sm text-muted">{t.common.loading}</p></Card>}

      {!loading && error && (
        <Card className="!py-8 text-center flex flex-col items-center gap-3">
          <p className="text-sm text-muted">{a.loadError}</p>
          <button
            onClick={retry}
            className="px-4 py-2 rounded-lg border border-border text-sm font-semibold text-text hover:border-gold/50 hover:text-gold transition-colors cursor-pointer"
          >
            {a.retry}
          </button>
        </Card>
      )}

      {!loading && !error && data && !hasAnyData && (
        <Card className="!py-10 text-center">
          <p className="text-sm font-semibold text-text mb-1">{a.emptyTitle}</p>
          <p className="text-xs text-muted max-w-md mx-auto">{a.emptyBody}</p>
        </Card>
      )}

      {!loading && !error && data && hasAnyData && (
        <>
          {data.users       ? <UsersBlock    d={data.users}    t={a} /> : <BlockError title={a.usersTitle} message={a.blockError} />}
          {data.retention   ? <RetentionBlock d={data.retention} t={a} /> : <BlockError title={a.retentionTitle} message={a.blockError} />}
          {data.guests      ? <GuestsBlock   d={data.guests}   t={a} /> : <BlockError title={a.guestsTitle} message={a.blockError} />}
          {data.content     ? <ContentBlock  d={data.content}  t={a} /> : <BlockError title={a.contentTitle} message={a.blockError} />}
          {data.attribution ? <AttributionBlock d={data.attribution} t={a} /> : <BlockError title={a.attributionTitle} message={a.blockError} />}
          {data.features    ? <FeaturesBlock d={data.features} t={a} /> : <BlockError title={a.featuresTitle} message={a.blockError} />}
          {data.search      ? <SearchBlock   d={data.search}   t={a} /> : <BlockError title={a.searchTitle} message={a.blockError} />}
          {data.push        ? <PushBlock     d={data.push}     t={a} /> : <BlockError title={a.pushTitle} message={a.blockError} />}
        </>
      )}
    </section>
  );
}

// ─── Period selector ────────────────────────────────────────────────────────

function PeriodSelector({
  value, onChange, labels,
}: {
  value: AnalyticsPeriod;
  onChange: (v: AnalyticsPeriod) => void;
  labels: { d7: string; d30: string; d90: string };
}) {
  const opts: { v: AnalyticsPeriod; label: string }[] = [
    { v: "7", label: labels.d7 },
    { v: "30", label: labels.d30 },
    { v: "90", label: labels.d90 },
  ];
  return (
    <div className="inline-flex rounded-lg border border-border bg-white overflow-hidden shrink-0">
      {opts.map((o) => (
        <button
          key={o.v}
          type="button"
          onClick={() => onChange(o.v)}
          className={`px-3 py-1.5 text-xs font-semibold transition-colors ${
            value === o.v ? "bg-gold text-white" : "text-muted hover:bg-surface"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ─── Audience toggle ────────────────────────────────────────────────────────

function AudienceToggle({
  excludeTasks, onChange, label, hint,
}: {
  excludeTasks: boolean;
  onChange: (excludeTasks: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={excludeTasks}
        onClick={() => onChange(!excludeTasks)}
        className="inline-flex items-center gap-2 text-xs font-semibold text-text cursor-pointer"
      >
        <span
          aria-hidden
          className={`relative inline-flex h-4 w-7 rounded-full transition-colors ${
            excludeTasks ? "bg-gold" : "bg-border"
          }`}
        >
          <span
            className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${
              excludeTasks ? "left-3.5" : "left-0.5"
            }`}
          />
        </span>
        {label}
      </button>
      <span
        title={hint}
        aria-label={hint}
        role="img"
        className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-border text-[10px] font-bold text-muted cursor-help"
      >
        i
      </span>
    </div>
  );
}

// ─── Users block ────────────────────────────────────────────────────────────

function UsersBlock({ d, t: a }: { d: UsersAnalytics; t: BehaviorTxt }) {
  const hasData = d.kpis.mau > 0 || d.dau.some((x) => x.dau > 0);
  if (!hasData) return null;

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-bold text-text">{a.usersTitle}</h3>

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
        <KpiCard label={a.activeToday}   hint={a.activeTodayHint}   value={d.kpis.dauToday.toLocaleString()} />
        <KpiCard label={a.active7d}      hint={a.active7dHint}      value={d.kpis.wau.toLocaleString()} />
        <KpiCard label={a.active30d}     hint={a.active30dHint}     value={d.kpis.mau.toLocaleString()} />
        <KpiCard label={a.visitsPerUser} hint={a.visitsPerUserHint} value={d.kpis.sessionsPerUser.toFixed(1)} />
      </div>

      {/* Session length: the median is the headline, p75/p90 the spread. The
          mean is not shown, background time inflates it by an order of
          magnitude. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <KpiCard label={a.typicalSession}  hint={a.typicalSessionHint}  value={formatSec(d.kpis.sessionP50Sec)} />
        <KpiCard label={a.longSession}     hint={a.longSessionHint}     value={formatSec(d.kpis.sessionP75Sec)} />
        <KpiCard label={a.veryLongSession} hint={a.veryLongSessionHint} value={formatSec(d.kpis.sessionP90Sec)} />
      </div>
      <p className="text-[11px] text-muted -mt-2">
        {fill(a.durationNote, { n: d.kpis.sessionsMeasured.toLocaleString(), date: d.kpis.durationSince })}
      </p>

      {/* Chart always renders as long as the backend returned a date series — its
          own empty-state handles "all zero" visually, so the user never sees a
          blank rectangle. */}
      {d.dau.length > 0 && (
        <DauChart
          data={d.dau.slice(-30)}
          label={a.dauChart}
          subLabel={a.dauChartSub}
          emptyLabel={a.dauChartEmpty}
        />
      )}
      {d.sessions.length > 0 && (
        <SessionsChart
          data={d.sessions.slice(-30)}
          labels={{ title: a.sessionsChart, ios: "iOS", android: "Android", web: "Web", empty: a.dauChartEmpty }}
        />
      )}
    </div>
  );
}

function DauChart({
  data,
  label,
  subLabel,
  emptyLabel,
}: {
  data: { date: string; dau: number }[];
  label: string;
  subLabel: string;
  emptyLabel: string;
}) {
  const totalDau = data.reduce((sum, r) => sum + r.dau, 0);
  const max = Math.max(...data.map((r) => r.dau), 1);
  const BAR_H = 120;
  // When a date falls on the 1st of the month, include the short month name
  // so a 30/90-day window doesn't look like a string of ambiguous numbers.
  const fmtDay = (iso: string) => {
    const [, m, d] = iso.split("-");
    return d === "01" ? `${d}/${m}` : d;
  };

  return (
    <Card>
      <div className="flex items-center justify-between mb-1">
        <p className="text-sm font-bold text-text">{label}</p>
      </div>
      <p className="text-xs text-muted mb-4">{subLabel}</p>

      {totalDau === 0 ? (
        <div
          className="flex items-center justify-center text-center rounded-lg bg-[#FBF8F3] border border-dashed border-border"
          style={{ height: `${BAR_H + 20}px` }}
        >
          <p className="text-sm text-muted">{emptyLabel}</p>
        </div>
      ) : (
        <div className="flex items-end gap-1" style={{ height: `${BAR_H + 20}px` }}>
          {data.map((d) => {
            // Minimum 6px for any day with activity — prevents tiny values
            // from looking identical to zero days.
            const h = d.dau > 0 ? Math.max(6, Math.round((d.dau / max) * BAR_H)) : 0;
            return (
              <div
                key={d.date}
                className="flex-1 flex flex-col items-center justify-end"
                title={`${d.date}: ${d.dau}`}
              >
                {h > 0 ? (
                  <div className="w-full rounded-t" style={{ height: `${h}px`, backgroundColor: "#A5835A" }} />
                ) : (
                  <div className="w-full rounded-t" style={{ height: "2px", backgroundColor: "#E8E1D5" }} />
                )}
                <span className="text-[8px] text-muted mt-1">{fmtDay(d.date)}</span>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function SessionsChart({
  data, labels,
}: {
  data: { date: string; ios: number; android: number; web: number; total: number }[];
  labels: { title: string; ios: string; android: string; web: string; empty: string };
}) {
  const totalSessions = data.reduce((sum, d) => sum + d.total, 0);
  const max = Math.max(...data.map((d) => d.total), 1);
  const BAR_H = 120;
  const fmtDay = (iso: string) => {
    const [, m, d] = iso.split("-");
    return d === "01" ? `${d}/${m}` : d;
  };

  return (
    <Card>
      <p className="text-sm font-bold text-text mb-4">{labels.title}</p>

      {totalSessions === 0 ? (
        <div
          className="flex items-center justify-center text-center rounded-lg bg-[#FBF8F3] border border-dashed border-border"
          style={{ height: `${BAR_H + 20}px` }}
        >
          <p className="text-sm text-muted">{labels.empty}</p>
        </div>
      ) : (
        <>
          <div className="flex items-end gap-1" style={{ height: `${BAR_H + 20}px` }}>
            {data.map((d) => {
              const hTotal = d.total > 0 ? Math.max(6, Math.round((d.total / max) * BAR_H)) : 0;
              const hIos = hTotal * (d.ios / Math.max(d.total, 1));
              const hAndroid = hTotal * (d.android / Math.max(d.total, 1));
              const hWeb = hTotal * (d.web / Math.max(d.total, 1));
              return (
                <div
                  key={d.date}
                  className="flex-1 flex flex-col items-center justify-end"
                  title={`${d.date}: iOS ${d.ios} · Android ${d.android} · Web ${d.web}`}
                >
                  <div className="w-full flex flex-col items-stretch">
                    {hIos > 0 && <div style={{ height: `${hIos}px`, backgroundColor: "#A5835A" }} />}
                    {hAndroid > 0 && <div style={{ height: `${hAndroid}px`, backgroundColor: "#D2B68A" }} />}
                    {hWeb > 0 && <div style={{ height: `${hWeb}px`, backgroundColor: "#EBDCC2" }} />}
                    {hTotal === 0 && <div style={{ height: "2px", backgroundColor: "#E8E1D5" }} />}
                  </div>
                  <span className="text-[8px] text-muted mt-1">{fmtDay(d.date)}</span>
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-4 mt-3 text-[10px] text-muted">
            <LegendDot color="#A5835A" label={labels.ios} />
            <LegendDot color="#D2B68A" label={labels.android} />
            <LegendDot color="#EBDCC2" label={labels.web} />
          </div>
        </>
      )}
    </Card>
  );
}

// ─── Content block ──────────────────────────────────────────────────────────

function ContentBlock({ d, t: a }: { d: ContentAnalytics; t: BehaviorTxt }) {
  const hasData = d.mostViewed.length + d.mostSaved.length + d.mostBooked.length > 0;
  if (!hasData) return null;

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-bold text-text">{a.contentTitle}</h3>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {d.mostViewed.length  > 0 && <TopList title={a.mostViewed}  items={d.mostViewed.map((r) => ({ key: r.placeId, label: r.name, count: r.count }))} />}
        {d.mostSaved.length   > 0 && <TopList title={a.mostSaved}   items={d.mostSaved.map((r) => ({ key: r.placeId, label: r.name, count: r.count }))} />}
        {d.mostBooked.length  > 0 && <TopList title={a.mostBooked}  items={d.mostBooked.map((r) => ({ key: r.placeId, label: r.name, count: r.count }))} />}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {d.topCategories.length > 0 && <TopList title={a.topCategories} items={d.topCategories.map((r) => ({ label: r.slug, count: r.count }))} />}
        {d.topCities.length     > 0 && <TopList title={a.topCities}     items={d.topCities.map((r) => ({ label: r.slug, count: r.count }))} />}
      </div>

      {d.topBookingCtr.length > 0 && (
        <Card>
          <p className="text-sm font-bold text-text mb-3">{a.topBookingCtr}</p>
          <p className="text-xs text-muted mb-3">{a.topBookingCtrSub}</p>
          <div className="divide-y divide-border/50">
            {d.topBookingCtr.map((r) => (
              <div key={r.placeId} className="py-2 flex items-center justify-between">
                <span className="text-sm text-text truncate">{r.name}</span>
                <div className="flex items-center gap-4 text-xs text-muted shrink-0">
                  <span>{r.views} {a.views}</span>
                  <span>{r.clicks} {a.clicks}</span>
                  <span className="w-14 text-right font-semibold text-text">{r.ctrPct.toFixed(1)}%</span>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

// ─── Features block ─────────────────────────────────────────────────────────

function FeaturesBlock({ d, t: a }: { d: FeaturesAnalytics; t: BehaviorTxt }) {
  const total = d.now.count + (d.now.impressions ?? 0) + d.concierge.count + d.search.count + d.routes.starts;
  if (total === 0) return null;

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-bold text-text">{a.featuresTitle}</h3>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card className="!p-5">
          <p className="text-sm text-muted">{a.now}</p>
          <p className="text-2xl font-bold text-text mt-1">{d.now.count.toLocaleString()}</p>
          <p className="text-xs text-muted mt-1">
            {a.nowHint
              .replace("{{users}}", d.now.uniqueUsers.toLocaleString())
              .replace("{{shown}}", (d.now.impressions ?? 0).toLocaleString())}
          </p>
        </Card>
        <FeatureTile label={a.concierge} count={d.concierge.count} users={d.concierge.uniqueUsers} usersLabel={a.users} />
        <FeatureTile label={a.searches}  count={d.search.count}    users={d.search.uniqueUsers}    usersLabel={a.users} />
        <Card className="!p-5">
          <p className="text-sm text-muted">{a.routes}</p>
          <p className="text-2xl font-bold text-text mt-1">{d.routes.starts.toLocaleString()}</p>
          <p className="text-xs text-muted mt-1">
            {d.routes.completes} {a.completes} · {d.routes.completionRate.toFixed(1)}% {a.completion}
          </p>
        </Card>
      </div>
    </div>
  );
}

function FeatureTile({ label, count, users, usersLabel }: { label: string; count: number; users: number; usersLabel: string }) {
  return (
    <Card className="!p-5">
      <p className="text-sm text-muted">{label}</p>
      <p className="text-2xl font-bold text-text mt-1">{count.toLocaleString()}</p>
      <p className="text-xs text-muted mt-1">{users.toLocaleString()} {usersLabel}</p>
    </Card>
  );
}

// ─── Search block ───────────────────────────────────────────────────────────

function SearchBlock({ d, t: a }: { d: SearchAnalytics; t: BehaviorTxt }) {
  if (d.totals.count === 0) return null;

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-bold text-text">{a.searchTitle}</h3>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <KpiCard label={a.totalQueries} value={d.totals.count.toLocaleString()} />
        <KpiCard
          label={a.zeroResultRate}
          value={formatPct(d.totals.zeroResultRatePct, "-")}
          hint={fill(a.zeroResultRateHint, { zero: d.totals.zeroResults.toLocaleString(), total: d.totals.count.toLocaleString() })}
        />
        <KpiCard label={a.avgResults} value={d.totals.avgResults.toFixed(1)} />
      </div>

      {d.zeroResultTrend.length > 0 && <ZeroResultTrend data={d.zeroResultTrend} t={a} />}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {d.topQueries.length > 0 && (
          <Card className="!p-0 overflow-hidden">
            <div className="px-4 py-3 border-b border-border bg-surface">
              <p className="text-xs font-bold text-text">{a.topQueries}</p>
            </div>
            <div className="divide-y divide-border/50">
              {d.topQueries.slice(0, 10).map((r, i) => (
                <div key={r.query} className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-bold text-muted w-4 shrink-0">{i + 1}.</span>
                    <span className="text-sm text-text truncate">{r.query}</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted shrink-0">
                    <span>{r.count}×</span>
                    <span className="w-10 text-right">{r.avgResults.toFixed(0)} {a.results}</span>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        )}

        {d.zeroResultQueries.length > 0 && (
          <Card className="!p-0 overflow-hidden border-l-4 !border-l-red-500">
            <div className="px-4 py-3 border-b border-border bg-red-50/50">
              <p className="text-xs font-bold text-text">{a.zeroResultQueries}</p>
              <p className="text-[10px] text-muted mt-0.5">{a.zeroResultQueriesSub}</p>
            </div>
            <div className="divide-y divide-border/50">
              {d.zeroResultQueries.slice(0, 10).map((r, i) => (
                <div key={r.query} className="px-4 py-2.5 flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-bold text-muted w-4 shrink-0">{i + 1}.</span>
                    <span className="text-sm text-text truncate">{r.query}</span>
                  </div>
                  <span className="text-sm font-semibold text-red-600 shrink-0 ml-2">{r.count}×</span>
                </div>
              ))}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

function ZeroResultTrend({ data, t: a }: { data: SearchAnalytics["zeroResultTrend"]; t: BehaviorTxt }) {
  const BAR_H = 90;
  return (
    <Card>
      <p className="text-sm font-bold text-text">{a.zeroResultTrend}</p>
      <p className="text-xs text-muted mt-0.5 mb-4">{a.zeroResultTrendSub}</p>
      <div className="flex items-end gap-2" style={{ height: `${BAR_H + 34}px` }}>
        {data.map((w) => {
          const h = w.ratePct !== null ? Math.max(3, Math.round((w.ratePct / 100) * BAR_H)) : 0;
          return (
            <div
              key={w.week}
              className="flex-1 flex flex-col items-center justify-end"
              title={w.ratePct !== null ? `${w.week}: ${w.zero}/${w.total}` : `${w.week}: ${a.noSearches}`}
            >
              <span className="text-[9px] font-semibold text-text mb-1">{formatPct(w.ratePct, "")}</span>
              {h > 0 ? (
                <div className="w-full rounded-t" style={{ height: `${h}px`, backgroundColor: "#D2B68A" }} />
              ) : (
                <div className="w-full rounded-t" style={{ height: "2px", backgroundColor: "#E8E1D5" }} />
              )}
              <span className="text-[8px] text-muted mt-1">{shortDate(w.week)}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

type BehaviorTxt = TranslationKeys["behaviorV2"];
