export default function BudgetGauge({ used, budget }: { used: number; budget: number }) {
  const pct = Math.min(100, (used / budget) * 100);
  const danger = used / budget > 0.8;
  return (
    <div className="budget" title={`${used} of ${budget} HTTP requests used`}>
      <div className="budget-label">
        <span>BUDGET</span>
        <span className={danger ? 'danger' : ''}>
          {used} / {budget}
        </span>
      </div>
      <div className="budget-track">
        <div className={danger ? 'budget-fill danger' : 'budget-fill'} style={{ width: `${pct}%` }} />
        {Array.from({ length: 11 }).map((_, i) => (
          <i key={i} style={{ left: `${(i / 10) * 100}%` }} />
        ))}
      </div>
    </div>
  );
}
