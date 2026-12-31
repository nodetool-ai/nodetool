import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Box, FlexRow, FlexColumn, Text } from "../ui_primitives";
import {
  providerColor,
  providerLabel,
  formatMoney,
  formatAxisDate,
  type DayPoint
} from "./costsData";
import type { ProviderView } from "./costsView";
import "./SpendOverTimeChart.css";

const PLOT_HEIGHT = 240;
const X_AXIS_HEIGHT = 22;
const Y_LABEL_WIDTH = 52;
/** Most date labels the x axis shows, so they fit at any range and width. */
export const MAX_X_LABELS = 8;

/** Label every `stride`-th day, counted back from the latest day. */
export const xLabelStride = (dayCount: number): number =>
  Math.max(1, Math.ceil(dayCount / MAX_X_LABELS));

interface SpendOverTimeChartProps {
  days: DayPoint[];
  /** Providers shown in the legend (in order). */
  providers: ProviderView[];
  /** Provider ids bottom-to-top within each stacked bar. */
  stackOrder: string[];
  /** Providers currently enabled (legend + stacks); defaults to all. */
  activeProviders?: Set<string>;
  rangeLabel: string;
}

const SpendOverTimeChartInternal: React.FC<SpendOverTimeChartProps> = ({
  days,
  providers,
  stackOrder,
  activeProviders,
  rangeLabel
}) => {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState<number | null>(null);

  const colorOf = useCallback(
    (id: string) =>
      providers.find((p) => p.id === id)?.color ?? providerColor(id),
    [providers]
  );

  const isActive = useCallback(
    (id: string) => !activeProviders || activeProviders.has(id),
    [activeProviders]
  );

  const labelStride = xLabelStride(days.length);

  const activeStackIds = useMemo(
    () => stackOrder.filter(isActive),
    [stackOrder, isActive]
  );

  const { axisMax, ticks, legendTotals } = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const p of providers) totals[p.id] = 0;
    let maxStack = 0;
    for (const d of days) {
      let stack = 0;
      for (const id of stackOrder) {
        if (!isActive(id)) continue;
        const v = d.values[id] ?? 0;
        totals[id] = (totals[id] ?? 0) + v;
        stack += v;
      }
      maxStack = Math.max(maxStack, stack);
    }
    const max = maxStack > 0 ? maxStack * 1.18 : 1;
    return {
      axisMax: max,
      ticks: [1, 0.75, 0.5, 0.25, 0].map((f) => f * max),
      legendTotals: totals
    };
  }, [days, providers, stackOrder, isActive]);

  return (
    <Box className="nt-web-spend-over-time-chart-31cda9-sx-1">
      {/* header: title + legend */}
      <FlexRow
        justify="space-between"
        align="center"
        wrap
        className="nt-web-spend-over-time-chart-31cda9-sx-2"
      >
        <FlexRow gap={1} align="baseline">
          <Text size="big" weight={600}>
            {t("i18n-next71.spendOverTimeChart.title")}
          </Text>
          <Text size="small" color="secondary">
            {rangeLabel}
          </Text>
        </FlexRow>
        <FlexRow gap={2} wrap align="center" className="nt-web-spend-over-time-chart-31cda9-sx-3">
          {providers.map((p) => (
            <FlexRow
              key={p.id}
              gap={1}
              align="center"
              data-inactive={!isActive(p.id) ? "true" : undefined}
              className="nt-spend-legend-item"
            >
              <Box
                style={{ backgroundColor: p.color }}
                className="nt-web-spend-over-time-chart-31cda9-sx-4"
              />
              <Text size="small" className="nt-spend-legend-label">
                {p.label}
              </Text>
              <Text size="small" family="secondary" color="secondary">
                {formatMoney(legendTotals[p.id] ?? 0)}
              </Text>
            </FlexRow>
          ))}
        </FlexRow>
      </FlexRow>

      {/* plot */}
      <Box
        style={{ height: PLOT_HEIGHT + X_AXIS_HEIGHT }}
        className="nt-web-spend-over-time-chart-31cda9-sx-5"
      >
        {/* gridlines + y labels */}
        {ticks.map((value, i) => {
          const top = (1 - value / axisMax) * PLOT_HEIGHT;
          return (
            <Box
              key={i}
              style={{ top }}
              data-baseline={i === ticks.length - 1 ? "true" : undefined}
              className="nt-web-spend-over-time-chart-31cda9-sx-6"
            >
              <Text
                size="smaller"
                family="secondary"
                style={{ width: Y_LABEL_WIDTH - 10 }}
                className="nt-web-spend-over-time-chart-31cda9-sx-7"
              >
                {formatMoney(value)}
              </Text>
            </Box>
          );
        })}

        {/* bars */}
        <FlexRow
          align="flex-end"
          gap={1}
          style={{ left: Y_LABEL_WIDTH, right: 0, top: 0, height: PLOT_HEIGHT }}
          className="nt-web-spend-over-time-chart-31cda9-sx-8"
        >
          {days.map((day, index) => {
            const visibleTotal = stackOrder.reduce(
              (sum, id) => (isActive(id) ? sum + (day.values[id] ?? 0) : sum),
              0
            );
            const barPx = (visibleTotal / axisMax) * PLOT_HEIGHT;
            const isHovered = hovered === index;
            return (
              <FlexColumn
                key={index}
                justify="flex-end"
                onMouseEnter={() => setHovered(index)}
                onMouseLeave={() => setHovered((h) => (h === index ? null : h))}
                style={{ height: PLOT_HEIGHT }}
                className="nt-web-spend-over-time-chart-31cda9-sx-9"
              >
                <Box
                  style={{ height: Math.max(barPx, visibleTotal > 0 ? 2 : 0) }}
                  data-hovered={isHovered ? "true" : undefined}
                  className="nt-web-spend-over-time-chart-31cda9-sx-10"
                >
                  {activeStackIds.map((id) => {
                    const segPx =
                      ((day.values[id] ?? 0) / axisMax) * PLOT_HEIGHT;
                    if (segPx < 0.4) return null;
                    return (
                      <Box
                        key={id}
                        style={{ height: segPx, backgroundColor: colorOf(id) }}
                        className="nt-web-spend-over-time-chart-31cda9-sx-11"
                      />
                    );
                  })}
                </Box>

                {isHovered && (
                  <BarTooltip
                    day={day}
                    stackOrder={stackOrder}
                    colorOf={colorOf}
                    isActive={isActive}
                  />
                )}
              </FlexColumn>
            );
          })}
        </FlexRow>

        {/* x axis */}
        <FlexRow
          gap={1}
          style={{ left: Y_LABEL_WIDTH, right: 0, top: PLOT_HEIGHT + 4, height: X_AXIS_HEIGHT }}
          className="nt-web-spend-over-time-chart-31cda9-sx-8"
        >
          {days.map((day, index) => (
            // Labels are centred on their bar without widening its column, so
            // the axis keeps the bars' width at every range.
            <Box
              key={index}
              className="nt-web-spend-over-time-chart-31cda9-sx-12"
            >
              {(days.length - 1 - index) % labelStride === 0 && (
                <Text
                  size="smaller"
                  family="secondary"
                  data-testid="spend-axis-date"
                  className="nt-web-spend-over-time-chart-31cda9-sx-13"
                >
                  {formatAxisDate(day.date)}
                </Text>
              )}
            </Box>
          ))}
        </FlexRow>
      </Box>
    </Box>
  );
};

const BarTooltip: React.FC<{
  day: DayPoint;
  stackOrder: string[];
  colorOf: (id: string) => string;
  isActive: (id: string) => boolean;
}> = ({ day, stackOrder, colorOf, isActive }) => {
  const { t } = useTranslation();
  const total = stackOrder.reduce(
    (sum, id) => (isActive(id) ? sum + (day.values[id] ?? 0) : sum),
    0
  );
  return (
    <Box className="nt-web-spend-over-time-chart-31cda9-sx-14">
      <Text size="small" weight={600} className="nt-web-spend-over-time-chart-31cda9-sx-15">
        {formatAxisDate(day.date)}
      </Text>
      <FlexColumn gap={0.5}>
        {[...stackOrder]
          .reverse()
          .filter((id) => isActive(id) && (day.values[id] ?? 0) > 0)
          .map((id) => (
            <FlexRow key={id} justify="space-between" align="center" gap={1.5}>
              <FlexRow gap={1} align="center">
                <Box
                  style={{ backgroundColor: colorOf(id) }}
                  className="nt-web-spend-over-time-chart-31cda9-sx-16"
                />
                <Text size="smaller" color="secondary">
                  {providerLabel(id)}
                </Text>
              </FlexRow>
              <Text size="smaller" family="secondary">
                {formatMoney(day.values[id] ?? 0)}
              </Text>
            </FlexRow>
          ))}
        <Box className="nt-web-spend-over-time-chart-31cda9-sx-17">
          <FlexRow justify="space-between" align="center">
            <Text size="smaller" weight={600}>
              {t("i18n-next71.spendOverTimeChart.total")}
            </Text>
            <Text size="smaller" weight={600} family="secondary">
              {formatMoney(total)}
            </Text>
          </FlexRow>
        </Box>
      </FlexColumn>
    </Box>
  );
};

export const SpendOverTimeChart = memo(SpendOverTimeChartInternal);
SpendOverTimeChart.displayName = "SpendOverTimeChart";

export default SpendOverTimeChart;
