import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Print } from "./print";
import "./gateway.css";

// Both sides use the same vertical scale. The team and agent sit at
// 20% and 70%, and the tools branch ends level with its label.
const team = "M0 32H20Q34 32 34 46Q34 58 48 58H64";
const agent = "M0 112H20Q34 112 34 98V88Q34 74 48 74H64";
const apps = "M0 66H64";
const tools = "M0 66H26Q41 66 41 81V140Q41 155 56 155H64";

function Connections({ incoming = false }: { incoming?: boolean }) {
  return (
    <svg
      className={incoming ? "gateway-in" : "gateway-out"}
      viewBox="0 0 64 160"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={incoming ? team + agent : apps + tools} />
      <path className="signal" d={incoming ? team : apps} />
      <path className="signal agent-apps" d={incoming ? agent : apps} />
      <path className="signal agent-tools" d={incoming ? agent : tools} />
    </svg>
  );
}

function GatewayLock() {
  return (
    <svg
      viewBox="-36 -40 72 80"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      aria-hidden="true"
    >
      <g className="gateway-shackle">
        {[23, 20, 17, 14, 11].map((r) => (
          <path key={r} d={`M-${r} 0v-14a${r} ${r} 0 0 1 ${2 * r} 0V0`} />
        ))}
      </g>
      {[8, 6, 4, 2, 0].map((i) => (
        <rect
          key={i}
          x={-33 + i}
          y={-1 - i}
          width="58"
          height="38"
          rx="6"
          fill="var(--print-paper)"
        />
      ))}
      <path
        d="M-4 10a5 5 0 0 0-2 9.6L-8 27h8l-2-7.4A5 5 0 0 0-4 10Z"
        fill="currentColor"
      />
    </svg>
  );
}

function Team() {
  return (
    <svg
      viewBox="-48 -32 96 64"
      fill="var(--print-paper)"
      stroke="currentColor"
      strokeWidth="1.95"
      aria-hidden="true"
    >
      {[-23, 23, 0].map((x) => (
        <g
          key={x}
          stroke={x ? "var(--team-ink,currentColor)" : undefined}
          transform={x ? `translate(${x} -6) scale(.87)` : "translate(0 4)"}
        >
          <path d="M-22 24a22 22 0 0 1 44 0Q0 29 -22 24Z" />
          {[6, 11, 16].map((r) => (
            <path
              key={r}
              fill="none"
              d={`M-${r} 24a${r} 22 0 0 1 ${r * 2} 0`}
            />
          ))}
          <g transform="translate(0 -13) rotate(24)">
            <circle r="12" />
            <ellipse rx="8" ry="12" />
            <ellipse rx="3" ry="12" />
          </g>
        </g>
      ))}
    </svg>
  );
}

function Agent() {
  return (
    <svg
      viewBox="-44 -34 88 68"
      fill="var(--print-paper)"
      stroke="currentColor"
      strokeWidth="1.95"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {[12, 9, 6, 3, 0].map((i) => (
        <path
          key={i}
          stroke={i ? "var(--agent-ink,currentColor)" : undefined}
          transform={`translate(${i} -${i})`}
          d="M-31 -19h52q9 0 9 9v22q0 9 -9 9H-6l-17 10 2-10h-10q-9 0 -9-9v-22q0-9 9-9Z"
        />
      ))}
      <path d="M-21 -6l8 8 -8 8M-5 10H9" strokeWidth="3" fill="none" />
    </svg>
  );
}

const privateApps = [
  ["seo", "OpenSEO"],
  ["crm", "OpenCRM"],
  ["analytics", "OpenAnalytics"],
  ["build", "Your apps"],
] as const;

export function GatewayDiagram() {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState<"static" | "playing" | "paused">();
  const playing = mode === "playing";
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    function reset() {
      setMode(motion.matches ? "static" : "playing");
    }
    reset();
    motion.addEventListener("change", reset);
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    );
    observer.observe(ref.current!);
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", reset);
    };
  }, []);
  return (
    <div
      className="gateway-diagram"
      ref={ref}
      data-motion={
        playing && visible
          ? "running"
          : mode === "paused" || playing
            ? "paused"
            : undefined
      }
    >
      <div
        className="gateway-network"
        role="img"
        aria-label="The Gateway checks which private apps your team and AI agent can access. Your agent connects through MCP and can also use approved external tools."
      >
        <div className="gateway-callers">
          <span>
            <Team />
            Your team
          </span>
          <span>
            <Agent />
            AI agent<small>via MCP</small>
          </span>
        </div>
        <Connections incoming />
        <div className="gateway-hub">
          <GatewayLock />
          <strong>Gateway</strong>
          <small>Checks access</small>
        </div>
        <Connections />
        <div className="gateway-targets">
          <div className="gateway-apps">
            <small>Private apps</small>
            {privateApps.map(([id, name]) => (
              <span key={id} className="gateway-app">
                <Print id={id} />
                {name}
              </span>
            ))}
          </div>
          <span className="gateway-tools">External tools</span>
        </div>
      </div>
      <button
        type="button"
        hidden={!mode}
        aria-label={
          playing ? "Pause Gateway animation" : "Play Gateway animation"
        }
        onClick={() => setMode(playing ? "paused" : "playing")}
      >
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
    </div>
  );
}
