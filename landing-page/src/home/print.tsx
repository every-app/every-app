import { memo, type ReactNode } from "react";
import type { Starter } from "./apps";

function repeat(n: number, draw: (i: number) => ReactNode) {
  return Array.from({ length: n }, (_, i) => draw(i));
}
const round = (v: number) => Math.round(v * 100) / 100;
const paper = "var(--print-paper)";
const accent = "var(--print-accent, currentColor)";

// Smaller prints hide every second line in a hatch group. Keep its
// outer edges at odd positions so the silhouette stays intact.
function Contact() {
  return (
    <>
      <circle cy="-19" r="19.5" fill={paper} />
      <g className="hatch" transform="translate(0 -19) rotate(24)">
        {repeat(7, (i) => (
          <ellipse key={i} rx={1.5 + i * 3} ry="19.5" />
        ))}
      </g>
      <path fill={paper} d="M-34 38A34 32 0 0 1 34 38Q0 46 -34 38Z" />
      <g className="hatch">
        {repeat(9, (i) => {
          const x = 30 - i * 3.5;
          const y = round(42 - 4 * (x / 34) ** 2);
          return (
            <path
              key={i}
              d={`M-${x} ${y}A${x} ${round(y - 6)} 0 0 1 ${x} ${y}`}
            />
          );
        })}
      </g>
    </>
  );
}

function Microphone() {
  return (
    <>
      <rect x="-23" y="-48" width="46" height="63" rx="23" />
      <g className="hatch" stroke={accent}>
        {[14, 18, 21, 22.5, 23, 23, 23, 23, 23, 23, 23, 22.5, 21, 18, 14].map(
          (radius, i) => (
            <ellipse key={i} rx={radius} ry="7" cy={-41 + i * 3.5} />
          ),
        )}
      </g>
      <g className="hatch">
        {repeat(5, (i) => {
          const r = 29 + i * 2.5;
          return (
            <path key={i} d={`M-${r} -12v4a${r} ${r} 0 0 0 ${2 * r} 0v-4`} />
          );
        })}
      </g>
      <path d="M-4 30v12M0 31v11M4 30v12" />
      <ellipse cy="45" rx="20" ry="3.25" />
      <path d="M-20 45h40" />
    </>
  );
}

function Envelope() {
  return (
    <>
      <g className="hatch">
        {repeat(5, (i) => (
          <path
            key={i}
            d={`M${-53 + 5 * i} 36 0 ${-10 + 4 * i} ${53 - 5 * i} 36`}
          />
        ))}
      </g>
      <path d="M-54 -33 0 17 54 -33Z" fill={paper} stroke="none" />
      <g className="hatch" stroke={accent}>
        {repeat(13, (i) => {
          const x = 53 - 4 * i;
          const y = 11 - 3.6 * i;
          return (
            <path
              key={i}
              d={`M-${x} -36 -3 ${round(y)}Q0 ${round(y + 2.5)} 3 ${round(y)}L${x} -36`}
            />
          );
        })}
      </g>
      <rect x="-55" y="-36" width="110" height="72" rx="4" />
    </>
  );
}

function Chart() {
  return (
    <>
      {[23, 40, 57, 76].map((height, i) => (
        <g
          key={i}
          stroke={i === 3 ? accent : undefined}
          transform={`translate(${-55 + 29 * i} ${39 - height})`}
        >
          <path
            d={`M0 0l14 -7 9 4v${height}l-14 7 -9 -4Z M0 0l9 4 14 -7M9 4v${height}`}
          />
          <g className="hatch">
            {repeat(5, (j) => {
              const x = round(((j + 1) * 14) / 6);
              return <path key={j} d={`M${x} -${x / 2}l9 4v${height}`} />;
            })}
          </g>
        </g>
      ))}
    </>
  );
}

// The point part of the way (0 to 1) along a run of straight edges.
function along(points: [number, number][], at: number) {
  const i = Math.min(Math.floor(at * (points.length - 1)), points.length - 2);
  const t = at * (points.length - 1) - i;
  return points[i].map((v, axis) => round(v + (points[i + 1][axis] - v) * t));
}
// Feathers run from one edge of a wing or tail to the other.
function feathers(
  from: [number, number][],
  to: [number, number][],
  count: number,
) {
  return repeat(count, (i) => {
    const at = i / (count - 1);
    return <path key={i} d={`M${along(from, at)}L${along(to, at)}`} />;
  });
}

// OpenHawk's mark: a hawk with raised wings, facing left.
function Hawk() {
  return (
    <>
      <path fill={paper} d="M-20 -14L-42 -23L-71 -14L-28 10Z" />
      <g className="hatch">
        {feathers(
          [
            [-71, -14],
            [-42, -23],
            [-20, -14],
          ],
          [
            [-71, -14],
            [-46, 0],
            [-28, 10],
          ],
          11,
        )}
      </g>
      <path fill={paper} d="M4 26L15 18L53 24L30 50Z" />
      <g className="hatch">
        {feathers(
          [
            [4, 26],
            [15, 18],
          ],
          [
            [30, 50],
            [53, 24],
          ],
          9,
        )}
      </g>
      <path
        fill={paper}
        d="M-61 15C-57 1 -43 -5 -27 -6L6 32C-10 35 -25 33 -34 27L-47 19Z"
      />
      <path
        fill={paper}
        d="M-61 15L-47 19C-53 21 -56 25 -58 31C-63 27 -64 21 -61 15Z"
      />
      <circle cx="-44" cy="8" r="2.6" fill="currentColor" stroke="none" />
      <path fill={paper} d="M-28 -6L6 32L42 -7L64 -48L8 -37Z" />
      <g className="hatch" stroke={accent}>
        {feathers(
          [
            [-28, -6],
            [8, -37],
            [64, -48],
          ],
          [
            [6, 32],
            [42, -7],
            [64, -48],
          ],
          23,
        )}
      </g>
    </>
  );
}

function SearchLens() {
  return (
    <g transform="translate(-11 -11) rotate(45)">
      <path d="M35 -5h8v10h-8" />
      <ellipse cx="43" rx="3.5" ry="9" />
      <g className="hatch">
        {[0, 2.6, 3.3, 3.5, 3.3, 2.6, 0].map((offset, i) => (
          <path key={i} d={`M${43 + offset} ${-9 + i * 3}H73`} />
        ))}
      </g>
      <ellipse cx="73" rx="3.5" ry="9" fill={paper} />
      <g className="hatch" stroke={accent}>
        {repeat(23, (i) => (
          <ellipse
            key={i}
            rx="34"
            ry="21"
            transform={`rotate(${round((360 * i) / 23)}) translate(5 0)`}
          />
        ))}
      </g>
    </g>
  );
}

function Message() {
  return (
    <g className="hatch" fill={paper}>
      {repeat(7, (i) => (
        <path
          key={i}
          transform={`translate(${i * 2} ${-i * 2})`}
          d="M-17 -24h34a24 24 0 0 1 0 48H-6l-23 12 4-13A24 24 0 0 1-17-24Z"
        />
      ))}
    </g>
  );
}

export const Print = memo(function Print({
  id,
}: {
  id?: Starter["id"] | "build" | "billing" | "form" | "support";
}) {
  let strokes: ReactNode;
  switch (id) {
    case "billing":
      strokes = (
        <>
          {repeat(8, (i) => (
            <ellipse key={i} cx="-10" cy={-7 + 5 * i} rx="34" ry="11" />
          ))}
          <g
            stroke={accent}
            fill={paper}
            transform="translate(13 -18) rotate(25)"
          >
            {repeat(5, (i) => (
              <ellipse key={i} cx={3 * i} rx="22" ry="31" />
            ))}
          </g>
        </>
      );
      break;
    case "form":
      strokes = (
        <>
          {repeat(5, (i) => (
            <rect
              key={i}
              x={-42 + 3 * i}
              y={-31 - 3 * i}
              width="72"
              height="78"
              rx="4"
              fill={paper}
            />
          ))}
          <path d="M-18 11h19m-19 6h15" />
          <g stroke={accent}>
            {repeat(6, (i) => (
              <path key={i} d={`M-18 ${-27 + 5 * i}h47`} />
            ))}
            <path d="m11 13 6 6 13-14" strokeWidth="3" />
          </g>
        </>
      );
      break;
    case "crm":
      strokes = (
        <>
          <g stroke={accent} transform="translate(25 -11) scale(.87)">
            <Contact />
          </g>
          <g transform="translate(-15 3)">
            <Contact />
          </g>
        </>
      );
      break;
    case "scribe":
      strokes = <Microphone />;
      break;
    case "mail":
      strokes = <Envelope />;
      break;
    case "analytics":
      strokes = <Chart />;
      break;
    case "hawk":
      strokes = <Hawk />;
      break;
    case "seo":
      strokes = <SearchLens />;
      break;
    case "build":
      strokes = (
        <>
          {[
            [-25, -25],
            [-25, 25],
            [25, 25],
          ].map(([x, y]) => (
            <g
              key={`${x},${y}`}
              className="hatch"
              fill={paper}
              transform={`translate(${x} ${y})`}
            >
              {repeat(5, (i) => (
                <rect
                  key={i}
                  width="33"
                  height="33"
                  x={round(-16.5 + (i - 2) * 2.4)}
                  y={round(-16.5 + (2 - i) * 2.1)}
                  rx="2.5"
                />
              ))}
            </g>
          ))}
          <path
            d="M25 -43v36M7 -25h36"
            stroke="var(--accent-mark)"
            strokeWidth="4.5"
          />
        </>
      );
      break;
    case "support":
      strokes = (
        <g transform="translate(-7 1) scale(1.18)">
          <Message />
          <path d="m-1 -12 9 9 18-18" stroke={accent} strokeWidth="4" />
        </g>
      );
      break;
    case "log":
      strokes = (
        <>
          <g transform="translate(16 12) scale(-1 1)">
            <Message />
          </g>
          <g transform="translate(-16 -12)">
            <Message />
          </g>
          {[-15, 0, 15].map((x) => (
            <circle key={x} cx={x - 4} cy="-24" r="3" fill="currentColor" />
          ))}
        </>
      );
      break;
    default:
      strokes = (
        <g className="hatch">
          {repeat(15, (i) => (
            <rect
              key={i}
              width="72"
              height="72"
              x="-36"
              y="-36"
              rx="5"
              transform={`rotate(${round((i / 14 - 0.5) * 73)})`}
            />
          ))}
        </g>
      );
  }
  return (
    <svg
      className="app-print"
      data-art={id}
      width="166"
      height="116"
      viewBox="-80 -56 160 112"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.27"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {strokes}
    </svg>
  );
});
