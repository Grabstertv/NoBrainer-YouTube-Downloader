// Shared panel styles. Injected into the popup document and into the
// in-page shadow roots, so they never leak into or inherit from YouTube CSS.

export const PANEL_CSS = /* css */ `
.nb-root {
  --nb-bg: #18181b;
  --nb-surface: #222226;
  --nb-surface-2: #2c2c31;
  --nb-border: #34343a;
  --nb-text: #f4f4f5;
  --nb-muted: #a1a1aa;
  --nb-accent: #c8ff2e;
  --nb-accent-ink: #111111;
  --nb-bar: #c8ff2e;
  --nb-danger: #ff6369;
  --nb-danger-bg: rgba(255, 99, 105, 0.1);
  --nb-ok: #4ade80;
  --nb-focus: rgba(200, 255, 46, 0.45);
  font: 13px/1.4 "Roboto", "YouTube Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
  color: var(--nb-text);
  background: var(--nb-bg);
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}
.nb-root[data-theme="light"] {
  --nb-bg: #ffffff;
  --nb-surface: #f4f4f5;
  --nb-surface-2: #e9e9ec;
  --nb-border: #dedee3;
  --nb-text: #18181b;
  --nb-muted: #63636e;
  --nb-bar: #5d9e00;
  --nb-danger: #d92d3a;
  --nb-danger-bg: rgba(217, 45, 58, 0.07);
  --nb-ok: #16a34a;
  --nb-focus: rgba(93, 158, 0, 0.4);
}
.nb-root *, .nb-root *::before, .nb-root *::after { box-sizing: border-box; }
:where(.nb-root) :where(button, input, select) { font: inherit; color: inherit; }
.nb-root [hidden] { display: none !important; }
.nb-root :focus-visible { outline: 2px solid var(--nb-focus); outline-offset: 1px; }
.nb-root svg { flex: none; }

/* header */
.nb-head { display: flex; gap: 10px; align-items: center; }
.nb-thumb { width: 72px; height: 40px; border-radius: 6px; object-fit: cover; background: var(--nb-surface-2); flex: none; }
.nb-titles { min-width: 0; flex: 1; }
.nb-title { font-weight: 600; font-size: 13px; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.nb-sub { color: var(--nb-muted); font-size: 12px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nb-icon-btn { display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; border: 0; background: transparent; color: var(--nb-muted); cursor: pointer; flex: none; }
.nb-icon-btn:hover { background: var(--nb-surface-2); color: var(--nb-text); }
.nb-icon-btn svg { width: 16px; height: 16px; }

/* presets */
.nb-presets { display: flex; flex-wrap: wrap; gap: 6px; padding: 2px 0 2px; margin-top: 12px; }
.nb-presets::-webkit-scrollbar { display: none; }
.nb-chip { flex: none; border: 1px solid var(--nb-border); background: transparent; border-radius: 999px; padding: 5px 11px; font-size: 12px; cursor: pointer; white-space: nowrap; color: var(--nb-text); }
.nb-chip:hover { background: var(--nb-surface); }
.nb-chip[aria-pressed="true"] { background: var(--nb-text); color: var(--nb-bg); border-color: var(--nb-text); }

/* form */
.nb-form { display: grid; gap: 8px; margin-top: 10px; }
.nb-row { display: grid; grid-template-columns: 62px 1fr; align-items: center; gap: 8px; }
.nb-label { color: var(--nb-muted); font-size: 12px; }
.nb-select { width: 100%; appearance: none; background: var(--nb-surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2.5' stroke-linecap='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 10px center; border: 1px solid var(--nb-border); border-radius: 8px; padding: 7px 28px 7px 10px; cursor: pointer; min-width: 0; }
.nb-select:hover { border-color: var(--nb-muted); }
.nb-select option { background: var(--nb-bg); color: var(--nb-text); }
.nb-checks { display: flex; gap: 14px; flex-wrap: wrap; padding-left: 70px; }
.nb-check { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; font-size: 12px; }
.nb-check input { accent-color: var(--nb-bar); margin: 0; width: 14px; height: 14px; }

.nb-clip { display: grid; gap: 6px; padding: 10px; border-radius: 10px; background: var(--nb-surface); }
.nb-clip-row { display: grid; grid-template-columns: 38px 1fr auto; gap: 6px; align-items: center; }
.nb-time { width: 100%; background: var(--nb-bg); border: 1px solid var(--nb-border); border-radius: 7px; padding: 5px 8px; font-variant-numeric: tabular-nums; }
.nb-time[aria-invalid="true"] { border-color: var(--nb-danger); }
.nb-small-btn { border: 1px solid var(--nb-border); background: var(--nb-bg); border-radius: 7px; padding: 5px 9px; font-size: 12px; cursor: pointer; white-space: nowrap; display: inline-flex; gap: 5px; align-items: center; }
.nb-small-btn:hover { border-color: var(--nb-muted); }
.nb-small-btn svg { width: 13px; height: 13px; }
.nb-clip-note { color: var(--nb-muted); font-size: 11.5px; }
.nb-custom .nb-row { grid-template-columns: 70px 1fr; }
.nb-inline { display: flex; align-items: center; gap: 6px; min-width: 0; }
.nb-inline .nb-time { width: 84px; flex: none; }
.nb-unit { color: var(--nb-muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nb-time::-webkit-inner-spin-button { opacity: .5; }

.nb-info { font-size: 12px; color: var(--nb-muted); min-height: 17px; }
.nb-info b { color: var(--nb-text); font-weight: 600; }
.nb-info .nb-warn { color: var(--nb-text); }

.nb-actions { display: flex; gap: 8px; margin-top: 2px; }
.nb-primary { flex: 1; display: inline-flex; justify-content: center; align-items: center; gap: 8px; border: 0; border-radius: 10px; padding: 10px 14px; font-weight: 700; font-size: 14px; background: var(--nb-accent); color: var(--nb-accent-ink); cursor: pointer; letter-spacing: 0.1px; }
.nb-primary:hover { filter: brightness(1.05); }
.nb-primary:active { transform: translateY(1px); }
.nb-primary:disabled { opacity: 0.5; cursor: default; filter: none; transform: none; }
.nb-primary svg { width: 18px; height: 18px; stroke-width: 2.4; }
.nb-secondary { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--nb-border); background: transparent; border-radius: 10px; padding: 0 12px; cursor: pointer; font-size: 12px; }
.nb-secondary:hover { background: var(--nb-surface); }
.nb-secondary svg { width: 15px; height: 15px; }

.nb-save-preset { display: flex; gap: 6px; }
.nb-save-preset input { flex: 1; background: var(--nb-surface); border: 1px solid var(--nb-border); border-radius: 8px; padding: 6px 9px; min-width: 0; }

/* states */
.nb-loading { display: grid; gap: 8px; margin-top: 12px; }
.nb-skel { height: 32px; border-radius: 8px; background: linear-gradient(90deg, var(--nb-surface) 0%, var(--nb-surface-2) 50%, var(--nb-surface) 100%); background-size: 200% 100%; animation: nb-shimmer 1.2s linear infinite; }
@keyframes nb-shimmer { to { background-position: -200% 0; } }
.nb-empty { color: var(--nb-muted); text-align: center; padding: 18px 8px; font-size: 12.5px; }

/* error card */
.nb-error { border-radius: 10px; background: var(--nb-danger-bg); padding: 10px 12px; display: grid; gap: 4px; }
.nb-error-title { display: flex; gap: 7px; align-items: center; font-weight: 600; color: var(--nb-danger); }
.nb-error-title svg { width: 15px; height: 15px; }
.nb-error p { margin: 0; }
.nb-error .nb-hint { color: var(--nb-muted); font-size: 12px; }
.nb-error details { font-size: 11px; color: var(--nb-muted); }
.nb-error details summary { cursor: pointer; }
.nb-error pre { white-space: pre-wrap; word-break: break-all; margin: 4px 0 0; font: 11px/1.4 ui-monospace, Consolas, monospace; max-height: 90px; overflow: auto; }
.nb-error-actions { display: flex; gap: 6px; margin-top: 4px; }

/* jobs */
.nb-jobs { margin-top: 14px; border-top: 1px solid var(--nb-border); padding-top: 10px; display: grid; gap: 10px; }
.nb-jobs-head { display: flex; justify-content: space-between; align-items: center; color: var(--nb-muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.6px; font-weight: 600; }
.nb-link { border: 0; background: none; color: var(--nb-muted); cursor: pointer; font-size: 11.5px; padding: 0; text-transform: none; letter-spacing: 0; font-weight: 500; }
.nb-link:hover { color: var(--nb-text); text-decoration: underline; }
.nb-job { display: grid; grid-template-columns: 48px 1fr auto; gap: 10px; align-items: start; }
.nb-job-thumb { width: 48px; height: 27px; border-radius: 4px; object-fit: cover; background: var(--nb-surface-2); margin-top: 2px; }
.nb-job-main { min-width: 0; display: grid; gap: 4px; }
.nb-job-title { font-size: 12.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nb-job-meta { display: flex; justify-content: space-between; gap: 8px; color: var(--nb-muted); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.nb-job-meta span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nb-bar { height: 4px; border-radius: 4px; background: var(--nb-surface-2); overflow: hidden; }
.nb-bar > i { display: block; height: 100%; background: var(--nb-bar); border-radius: 4px; transition: width 0.4s ease; }
.nb-bar.nb-indeterminate > i { width: 35% !important; animation: nb-slide 1.1s ease-in-out infinite; }
@keyframes nb-slide { from { transform: translateX(-100%); } to { transform: translateX(290%); } }
.nb-job.nb-done .nb-job-meta { color: var(--nb-ok); }
.nb-job-notes { font-size: 11px; color: var(--nb-muted); }
.nb-job-btns { display: flex; gap: 2px; }
.nb-ok-icon { color: var(--nb-ok); }
.nb-update { display: block; margin-top: 12px; padding: 8px 10px; border-radius: 8px; background: var(--nb-surface); color: var(--nb-text); font-size: 12px; text-decoration: none; }
.nb-update:hover { background: var(--nb-surface-2); }
`;

/** The in-page buttons (watch page pill, Shorts round button). Uses YouTube's own theme variables. */
/** The in-page buttons (watch page pill, Shorts round button). Themed by a host class set from YouTube's dark attribute. */
export const BUTTON_CSS = /* css */ `
:host { display: inline-flex; --fg: #0f0f0f; --chip: rgba(0,0,0,0.05); --chip-hover: rgba(0,0,0,0.1); --page: #ffffff; }
:host(.dark) { --fg: #f1f1f1; --chip: rgba(255,255,255,0.1); --chip-hover: rgba(255,255,255,0.2); --page: #0f0f0f; }
button { all: unset; box-sizing: border-box; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: var(--fg); font: 500 14px/36px "Roboto", "Arial", sans-serif; -webkit-font-smoothing: antialiased; }
button:focus-visible { outline: 2px solid #8fbf00; outline-offset: 2px; border-radius: 18px; }
.pill { height: 36px; padding: 0 16px 0 12px; border-radius: 18px; background: var(--chip); white-space: nowrap; }
.pill:hover { background: var(--chip-hover); }
.pill svg { width: 22px; height: 22px; }
.short { flex-direction: column; gap: 4px; font-size: 12px; line-height: 16px; font-weight: 400; }
.short .circle { width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; background: var(--chip); }
.short:hover .circle { background: var(--chip-hover); }
.short svg { width: 24px; height: 24px; }
.dot { position: relative; }
.dot::after { content: ""; position: absolute; right: 0; bottom: 1px; width: 7px; height: 7px; border-radius: 50%; background: #b5f000; box-shadow: 0 0 0 2px var(--page); }
.short .dot::after { right: 6px; bottom: 6px; }
.busy .dot::after { animation: nb-pulse 1s ease-in-out infinite; }
@keyframes nb-pulse { 50% { opacity: 0.25; } }
`;

export const POPOVER_CSS = /* css */ `
:host { all: initial; position: fixed; z-index: 2300; }
.nb-pop { width: 360px; max-height: min(640px, calc(100vh - 24px)); overflow: auto; border-radius: 14px; padding: 14px; box-shadow: 0 12px 40px rgba(0,0,0,0.35), 0 0 0 1px var(--nb-border); scrollbar-width: thin; }
.nb-pop .nb-head { cursor: move; touch-action: none; }
.nb-pop .nb-head button { cursor: pointer; }
`;
