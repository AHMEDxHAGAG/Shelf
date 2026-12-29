import { useId, useState } from "react";
import { cx } from "@/ui";
import { formatBytes, formatDayLabel, formatNumber } from "./format";

export interface SeriesDatum {
  date: string;
  value: number;
}

export function AreaTrendChart({
  title,
  subtitle,
  data,
  color = "#82c4a0",
  unit = "",
  summaryMode = "total",
  height = 176,
}: {
  title: string;
  subtitle?: string;
  data: readonly SeriesDatum[];
  color?: string;
  unit?: string;
  summaryMode?: "total" | "avg";
  height?: number;
}) {
  const gradId = useId();
  const [hovered, setHovered] = useState<number | null>(null);

  const width = 560;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 26;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const maxVal = Math.max(1, ...data.map((d) => d.value));
  const total = data.reduce((sum, d) => sum + d.value, 0);
  const avg = data.length > 0 ? total / data.length : 0;
  const stepX = data.length > 1 ? innerW / (data.length - 1) : innerW;

  const points = data.map((d, idx) => {
    const x = padLeft + (data.length > 1 ? idx * stepX : innerW / 2);
    const y = padTop + innerH - (d.value / maxVal) * innerH;
    return { x, y, datum: d };
  });

  const linePath = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    points.length > 0
      ? `${linePath} L${points[points.length - 1]!.x.toFixed(1)},${(padTop + innerH).toFixed(1)} L${points[0]!.x.toFixed(1)},${(padTop + innerH).toFixed(1)} Z`
      : "";

  const ticks = [0, Math.round(maxVal / 2), maxVal];
  const xLabelIndices = [...new Set(data.length <= 1 ? [0] : [0, Math.floor((data.length - 1) / 2), data.length - 1])];
  const active = hovered !== null ? points[hovered] : null;

  return (
    <figure className="rounded-xl border border-line bg-surface p-4 shadow-[var(--shelf-shadow-sm)] sm:p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          {subtitle ? <p className="text-xs text-muted">{subtitle}</p> : null}
        </div>
        <div className="text-right tabular-nums">
          <span className="font-serif text-2xl leading-none text-ink">
            {active
              ? formatNumber(active.datum.value)
              : summaryMode === "avg"
                ? avg.toFixed(1)
                : formatNumber(total)}
          </span>
          <span className="ml-1 text-xs text-muted">
            {active
              ? `${unit ? unit + " · " : ""}${formatDayLabel(active.datum.date)}`
              : summaryMode === "avg"
                ? `${unit ? unit + " " : ""}avg/day`
                : unit
                  ? `${unit} total`
                  : "total"}
          </span>
        </div>
      </div>

      {data.length === 0 ? (
        <div className="grid h-36 place-items-center text-xs text-muted">No activity in this range</div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title}: ${formatNumber(total)} ${unit} across ${data.length} days`}
          className="h-auto w-full overflow-visible"
          onMouseLeave={() => setHovered(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={color} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {ticks.map((tick, idx) => {
            const y = padTop + innerH - (tick / maxVal) * innerH;
            return (
              <g key={`${tick}-${idx}`}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="var(--shelf-line)"
                  strokeDasharray={tick === 0 ? undefined : "3 4"}
                  strokeWidth="1"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3}
                  textAnchor="end"
                  fill="var(--shelf-muted)"
                  fontSize="10"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {areaPath ? <path d={areaPath} fill={`url(#${gradId})`} /> : null}
          {linePath ? (
            <path
              d={linePath}
              fill="none"
              stroke={color}
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null}

          {points.map((p, idx) => (
            <g key={p.datum.date}>
              <rect
                x={p.x - Math.max(8, stepX / 2)}
                y={padTop}
                width={Math.max(16, stepX)}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHovered(idx)}
                onFocus={() => setHovered(idx)}
              />
              {(hovered === idx || (data.length <= 14 && p.datum.value > 0)) && (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={hovered === idx ? 4.5 : 2.8}
                  fill={color}
                  stroke="var(--shelf-surface)"
                  strokeWidth="2"
                />
              )}
            </g>
          ))}

          {xLabelIndices.map((idx) => {
            const p = points[idx];
            if (!p) return null;
            return (
              <text
                key={`label-${p.datum.date}`}
                x={p.x}
                y={height - 6}
                textAnchor={idx === 0 ? "start" : idx === data.length - 1 ? "end" : "middle"}
                fill="var(--shelf-muted)"
                fontSize="10"
              >
                {formatDayLabel(p.datum.date)}
              </text>
            );
          })}
        </svg>
      )}
    </figure>
  );
}

export function DualBarChart({
  title,
  subtitle,
  data,
  primaryLabel,
  secondaryLabel,
  primaryColor = "#82c4a0",
  secondaryColor = "#cfa25b",
  height = 176,
}: {
  title: string;
  subtitle?: string;
  data: readonly { date: string; primary: number; secondary: number }[];
  primaryLabel: string;
  secondaryLabel: string;
  primaryColor?: string;
  secondaryColor?: string;
  height?: number;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const width = 560;
  const padLeft = 36;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 26;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;
  const maxVal = Math.max(1, ...data.map((d) => Math.max(d.primary, d.secondary)));
  const slotW = data.length > 0 ? innerW / data.length : innerW;
  const barW = Math.max(2, Math.min(12, slotW * 0.36));
  const xLabelIndices = [...new Set(data.length <= 1 ? [0] : [0, Math.floor((data.length - 1) / 2), data.length - 1])];
  const active = hovered !== null ? data[hovered] : null;
  const primaryTotal = data.reduce((s, d) => s + d.primary, 0);
  const secondaryTotal = data.reduce((s, d) => s + d.secondary, 0);

  return (
    <figure className="rounded-xl border border-line bg-surface p-4 shadow-[var(--shelf-shadow-sm)] sm:p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          {subtitle ? <p className="text-xs text-muted">{subtitle}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-muted">
          <span className="inline-flex items-center gap-1.5">
            <i className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: primaryColor }} aria-hidden="true" />
            {primaryLabel}: <strong className="font-semibold text-ink">{active ? active.primary : primaryTotal}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: secondaryColor }} aria-hidden="true" />
            {secondaryLabel}: <strong className="font-semibold text-ink">{active ? active.secondary : secondaryTotal}</strong>
          </span>
        </div>
      </div>

      {data.length === 0 ? (
        <div className="grid h-36 place-items-center text-xs text-muted">No activity in this range</div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title}: ${primaryTotal} ${primaryLabel}, ${secondaryTotal} ${secondaryLabel}`}
          className="h-auto w-full"
          onMouseLeave={() => setHovered(null)}
        >
          {[0, Math.round(maxVal / 2), maxVal].map((tick, idx) => {
            const y = padTop + innerH - (tick / maxVal) * innerH;
            return (
              <g key={`${tick}-${idx}`}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="var(--shelf-line)"
                  strokeDasharray={tick === 0 ? undefined : "3 4"}
                  strokeWidth="1"
                />
                <text x={padLeft - 8} y={y + 3} textAnchor="end" fill="var(--shelf-muted)" fontSize="10">
                  {tick}
                </text>
              </g>
            );
          })}

          {data.map((d, idx) => {
            const cx = padLeft + idx * slotW + slotW / 2;
            const h1 = (d.primary / maxVal) * innerH;
            const h2 = (d.secondary / maxVal) * innerH;
            return (
              <g key={d.date} onMouseEnter={() => setHovered(idx)}>
                <rect x={padLeft + idx * slotW} y={padTop} width={slotW} height={innerH} fill={hovered === idx ? "rgba(255,255,255,0.03)" : "transparent"} />
                <rect
                  x={cx - barW - 1}
                  y={padTop + innerH - h1}
                  width={barW}
                  height={Math.max(0, h1)}
                  rx="2"
                  fill={primaryColor}
                />
                <rect
                  x={cx + 1}
                  y={padTop + innerH - h2}
                  width={barW}
                  height={Math.max(0, h2)}
                  rx="2"
                  fill={secondaryColor}
                />
              </g>
            );
          })}

          {xLabelIndices.map((idx) => {
            const d = data[idx];
            if (!d) return null;
            const cx = padLeft + idx * slotW + slotW / 2;
            return (
              <text
                key={`bl-${d.date}`}
                x={cx}
                y={height - 6}
                textAnchor={idx === 0 ? "start" : idx === data.length - 1 ? "end" : "middle"}
                fill="var(--shelf-muted)"
                fontSize="10"
              >
                {formatDayLabel(d.date)}
              </text>
            );
          })}
        </svg>
      )}
    </figure>
  );
}

export function StorageSplitBar({
  driveBytes,
  s3Bytes,
  coverBytes,
}: {
  driveBytes: number;
  s3Bytes: number;
  coverBytes: number;
}) {
  const total = Math.max(1, driveBytes + s3Bytes + coverBytes);
  const segments = [
    { label: "Google Drive PDFs", bytes: driveBytes, color: "#82c4a0" },
    { label: "Object Storage (S3) PDFs", bytes: s3Bytes, color: "#8daed9" },
    { label: "Cover images", bytes: coverBytes, color: "#cfa25b" },
  ];
  return (
    <div className="space-y-3">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-canvas">
        {segments.map((seg) =>
          seg.bytes > 0 ? (
            <div
              key={seg.label}
              title={`${seg.label}: ${formatBytes(seg.bytes)}`}
              style={{
                width: `${Math.max(2, (seg.bytes / total) * 100)}%`,
                backgroundColor: seg.color,
              }}
            />
          ) : null,
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {segments.map((seg) => (
          <div key={seg.label} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas/55 px-3 py-2 text-xs">
            <span className="flex items-center gap-2 text-muted">
              <i className={cx("inline-block h-2.5 w-2.5 rounded-sm")} style={{ backgroundColor: seg.color }} aria-hidden="true" />
              {seg.label}
            </span>
            <strong className="font-semibold text-ink tabular-nums">{formatBytes(seg.bytes)}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}
