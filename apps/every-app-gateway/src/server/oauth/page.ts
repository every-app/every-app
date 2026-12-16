/**
 * The one page the connect flow shows: a refusal that must not redirect
 * (docs/design/2026-10-oauth-providers.md section 5). The same shape as
 * the MCP authorization server's error page (mcp-auth/authorize.ts),
 * kept apart so the flow doesn't load that server.
 */
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Optic's status card (the Gateway's design system), as inline CSS: the
// ground, one flat panel with a hairline edge (in dark lifted, with a lit
// top edge and a soft shadow, as Optic's panels), and its ink, in both
// themes.
const PAGE_STYLE = [
  ":root{color-scheme:light dark;--g:#dfe6ec;--s:#fff;--e:rgba(20,36,52,.1);--l:transparent;--h:transparent;--i:#0e1318;--i2:#3d4652;--a:#1a5fd8}",
  "@media (prefers-color-scheme:dark){:root{--g:#0e1114;--s:#23282d;--e:rgba(255,255,255,.095);--l:rgba(255,255,255,.06);--h:rgba(0,0,0,.4);--i:#e9edf1;--i2:#a9b3be;--a:#86b4ff}}",
  "body{margin:0;min-height:100vh;background:var(--g);color:var(--i);font:13px/20px system-ui,sans-serif;-webkit-font-smoothing:antialiased}",
  "main{box-sizing:border-box;max-width:448px;margin:clamp(24px,16vh,120px) auto 32px;padding:20px;border-radius:14px;background:var(--s);box-shadow:inset 0 0 0 1px var(--e),inset .62px .79px 0 0 var(--l),1.23px 3.15px 12px -4px var(--h)}",
  "@media (max-width:479px){main{margin:24px 16px}}",
  "h1{margin:0 0 12px;font-size:15px;line-height:22px;font-weight:600}",
  "p{margin:0 0 8px;color:var(--i2)}",
  "p:last-child{margin-bottom:0}",
  "strong{color:var(--i);font-weight:600}",
  "a{color:var(--a)}",
].join("");

export function errorPage(
  status: number,
  title: string,
  message: string,
): Response {
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}
