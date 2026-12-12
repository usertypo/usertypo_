import { EX_MAX } from "../shared/game";

export default function ExMeter({
  value,
  label,
  enabled = false,
  onUse,
}: {
  value: number;
  label: string;
  enabled?: boolean;
  onUse?: () => void;
}) {
  const charge = Math.max(0, Math.min(EX_MAX, value));
  const ready = charge === EX_MAX;
  return (
    <div className={`ex-meter ${ready ? "is-full" : ""}`}>
      <div className="ex-label">
        <strong>EX</strong>
        {onUse && ready ? (
          <button disabled={!enabled} onClick={onUse} aria-label="Use EX special attack">
            READY <kbd>ENTER</kbd>
          </button>
        ) : (
          <span>{ready ? "READY" : `${charge} / ${EX_MAX}`}</span>
        )}
      </div>
      <div
        className="ex-track"
        role="progressbar"
        aria-label={`${label} EX meter`}
        aria-valuemin={0}
        aria-valuemax={EX_MAX}
        aria-valuenow={charge}
        aria-valuetext={ready ? "Full — special attack ready" : `${charge} of ${EX_MAX}`}
      >
        <div className="ex-fill" style={{ width: `${(charge / EX_MAX) * 100}%` }} />
      </div>
    </div>
  );
}
