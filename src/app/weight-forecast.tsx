import type { WeightPoint } from '@/assessment-contract';

export function WeightForecast({ curve }: { curve: WeightPoint[] }) {
  const first = curve[0];
  const last = curve.at(-1);
  if (!first || !last) return null;

  const startingTime = Date.parse(first.date);
  const duration = Math.max(1, Date.parse(last.date) - startingTime);
  const weights = curve.map((point) => point.weightKg);
  const low = Math.min(...weights);
  const high = Math.max(...weights);
  const padding = Math.max(0.5, (high - low) * 0.1);
  const min = low - padding;
  const max = high + padding;
  const x = (date: string) => 48 + (Date.parse(date) - startingTime) / duration * 412;
  const y = (weight: number) => 16 + (max - weight) / (max - min) * 124;

  return (
    <figure className="weight-forecast">
      <figcaption>体重预测曲线</figcaption>
      <svg viewBox="0 0 480 152" role="img"
        aria-label={`体重预测，从 ${first.date} 的 ${first.weightKg} 公斤到 ${last.date} 的 ${last.weightKg} 公斤`}
      >
        {[max, (max + min) / 2, min].map((weight) => (
          <g key={weight}>
            <line x1="48" x2="460" y1={y(weight)} y2={y(weight)} stroke="var(--line)" />
            <text x="41" y={y(weight)} fill="var(--muted)" textAnchor="end" dominantBaseline="middle" fontSize="12">
              {Number(weight.toFixed(2))}
            </text>
          </g>
        ))}
        <polyline fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round"
          points={curve.map((point) => `${x(point.date)},${y(point.weightKg)}`).join(' ')} />
        <circle cx={x(first.date)} cy={y(first.weightKg)} r="4" fill="var(--accent)" />
        <circle cx={x(last.date)} cy={y(last.weightKg)} r="4" fill="var(--accent)" />
      </svg>
      <div className="forecast-dates">
        <span><time dateTime={first.date}>{first.date}</time> · {first.weightKg} kg</span>
        <span><time dateTime={last.date}>{last.date}</time> · {last.weightKg} kg</span>
      </div>
    </figure>
  );
}
