export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? "brand compact" : "brand"}>
      <img src="/favicon.svg" alt="" width={compact ? 30 : 40} height={compact ? 30 : 40} />
      <span>SSDiskDB <em>Insights</em></span>
    </div>
  );
}
