/** Styles for the quick-capture notes workspace and its expanded note card. */

const CSS = `
.mishu-desk{
  --desk-ease:cubic-bezier(.2,.8,.2,1);
  --desk-line:var(--dsw-alias-border-l2,rgba(127,127,127,.22));
  --desk-line-strong:var(--dsw-alias-border-l4,rgba(127,127,127,.45));
  --desk-ink:var(--dsw-alias-label-primary,CanvasText);
  --desk-ink2:var(--dsw-alias-label-secondary,GrayText);
  --desk-ink3:var(--dsw-alias-label-tertiary,GrayText);
  --desk-accent:var(--dsw-alias-brand-primary,#4d6bfe);
  --desk-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));
  --desk-surface:var(--dsw-alias-bg-layer-0,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,Canvas)));
  position:relative;height:min(720px,calc(100vh - 210px));min-height:520px;
  margin-top:4px;border:1px solid var(--desk-line);border-radius:18px;overflow:hidden;isolation:isolate;
  color:var(--desk-ink);background:color-mix(in srgb,var(--desk-accent) 3%,var(--desk-surface));
  -webkit-user-select:none;user-select:none;
}
.mishu-desk :focus-visible{outline:2px solid var(--desk-accent);outline-offset:2px}
.mishu-desk-stage{position:absolute;inset:0;z-index:1;overflow:hidden;touch-action:auto}
.mishu-desk-content{
  position:absolute;inset:70px 20px 20px;z-index:5;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:16px;overflow-y:auto;pointer-events:auto;
  scrollbar-width:thin;scrollbar-color:var(--desk-line-strong) transparent;
}
.mishu-desk-hub,.mishu-desk-index{position:relative;left:auto;top:auto;transform:none;width:min(720px,100%);pointer-events:auto}
.mishu-desk-hub-in{
  box-sizing:border-box;width:100%;display:flex;flex-direction:column;gap:9px;min-height:0;
  padding:18px 20px 14px;border:1px solid var(--desk-line);border-radius:20px;
  background:var(--desk-surface);box-shadow:0 14px 38px -24px rgba(20,30,55,.32);
}
.mishu-desk-hub-line{display:flex;align-items:center;justify-content:space-between;gap:10px;color:var(--desk-ink3);font-size:12px}
.mishu-desk-hub-day{font-variant-numeric:tabular-nums}
.mishu-desk-stamps{display:flex;align-items:center;gap:3px}
.mishu-desk-stamp{width:11px;height:13px;border-radius:4px;background:color-mix(in srgb,var(--desk-ink) 12%,transparent)}
.mishu-desk-stamp.on{background:color-mix(in srgb,var(--desk-accent) 70%,transparent)}
.mishu-desk-stamp.now{box-shadow:inset 0 0 0 1.5px var(--desk-accent)}
.mishu-desk-input{
  box-sizing:border-box;width:100%;height:76px;min-height:76px;max-height:160px;padding:10px 12px;
  resize:vertical;border:1px solid var(--desk-line);border-radius:12px;outline:none;
  background:color-mix(in srgb,var(--desk-ink) 3%,var(--desk-surface));
  color:var(--desk-ink);font:inherit;font-size:15px;line-height:1.55;
  -webkit-user-select:text;user-select:text;
}
.mishu-desk-input::placeholder,.mishu-desk-find input::placeholder{color:var(--desk-ink3)}
.mishu-desk-input:focus{border-color:color-mix(in srgb,var(--desk-accent) 55%,var(--desk-line));box-shadow:0 0 0 3px color-mix(in srgb,var(--desk-accent) 12%,transparent)}
.mishu-desk-hub-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.mishu-desk-check{display:inline-flex;align-items:center;gap:5px;color:var(--desk-ink2);font-size:12px;cursor:pointer}
.mishu-desk-check input{accent-color:var(--desk-accent);cursor:pointer}
.mishu-desk-check[data-off="1"]{opacity:.55;cursor:not-allowed}
.mishu-desk-note{color:var(--desk-ink3);font-size:12px;line-height:1.5}
.mishu-desk-index{width:min(960px,100%);max-height:min(38vh,340px);overflow:auto;scrollbar-width:thin;scrollbar-color:var(--desk-line-strong) transparent}
.mishu-desk-index-in{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:4px}
.mishu-desk-tile{
  appearance:none;box-sizing:border-box;width:auto;height:116px;min-width:0;display:flex;flex-direction:column;
  align-items:stretch;gap:6px;padding:12px 14px;overflow:hidden;text-align:left;cursor:pointer;
  border:1px solid var(--desk-line);border-left:3px solid color-mix(in srgb,var(--tone) 72%,var(--desk-line));
  border-radius:14px;background:color-mix(in srgb,var(--tone) 5%,var(--desk-surface));
  color:var(--desk-ink);font:inherit;box-shadow:0 3px 12px -10px rgba(20,30,55,.38);
  transition:transform .16s var(--desk-ease),box-shadow .16s var(--desk-ease),border-color .16s;
  animation:mishu-desk-rise .22s var(--desk-ease) backwards;animation-delay:calc(var(--i,0) * 14ms);
}
.mishu-desk-tile:hover{transform:translateY(-2px);border-color:color-mix(in srgb,var(--tone) 32%,var(--desk-line));box-shadow:0 10px 22px -16px rgba(20,30,55,.46)}
.mishu-desk-tile[data-open]{box-shadow:0 0 0 2px color-mix(in srgb,var(--desk-accent) 42%,transparent)}
.mishu-desk-tile-meta{display:flex;align-items:center;justify-content:space-between;gap:8px}
.mishu-desk-tile-cat{color:color-mix(in srgb,var(--tone) 76%,var(--desk-ink));font-size:11px;white-space:nowrap}
.mishu-desk-tile-when{color:var(--desk-ink3);font-size:10px;white-space:nowrap}
.mishu-desk-tile-name{
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;
  color:var(--desk-ink);font-size:13px;font-weight:600;line-height:1.4;
}
.mishu-desk-tile-preview{
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;
  color:var(--desk-ink2);font-size:11px;line-height:1.45;white-space:pre-wrap;
}
.mishu-desk-tile-due{margin-top:auto;color:var(--desk-ink3);font-size:10px}
.mishu-desk-empty{padding:20px 12px;color:var(--desk-ink3);font-size:13px;text-align:center}
.mishu-desk-glass{border:1px solid var(--desk-line);background:var(--desk-surface);box-shadow:0 5px 20px -14px rgba(0,0,0,.3)}
.mishu-desk-top{
  position:absolute;left:14px;top:12px;right:14px;z-index:30;display:flex;align-items:flex-start;
  justify-content:space-between;gap:10px;pointer-events:none;
}
.mishu-desk-top>*{pointer-events:auto}
.mishu-desk-tabs{display:flex;gap:2px;padding:3px;border-radius:14px}
.mishu-desk-tabs button{
  appearance:none;border:0;border-radius:11px;padding:5px 11px;background:transparent;
  color:var(--desk-ink2);font:inherit;font-size:12px;cursor:pointer;transition:background .16s,color .16s;
}
.mishu-desk-tabs button:hover{background:var(--desk-hover);color:var(--desk-ink)}
.mishu-desk-tabs button.active{background:var(--dsw-alias-button-primary-fill,#4d6bfe);color:var(--dsw-alias-label-primary-inverted,#fff)}
.mishu-desk-tabs .n{margin-left:4px;font-size:11px;opacity:.72;font-variant-numeric:tabular-nums}
.mishu-desk-find{display:flex;align-items:center;gap:6px;padding:5px 6px 5px 10px;border-radius:14px}
.mishu-desk-find input{
  appearance:none;width:168px;border:0;outline:none;background:transparent;color:var(--desk-ink);
  font:inherit;font-size:12px;-webkit-user-select:text;user-select:text;
}
.mishu-desk-modal-backdrop{
  position:absolute;inset:0;z-index:50;display:grid;place-items:center;padding:30px;
  background:rgba(13,19,35,.42);backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);
  animation:mishu-desk-fade .16s ease-out both;
}
.mishu-desk-sheet{
  position:relative;display:flex;flex-direction:column;width:min(740px,100%);max-width:740px;
  max-height:min(82vh,760px);overflow:hidden;border:1px solid var(--desk-line);
  border-top:4px solid var(--tone,#8a8f98);border-radius:20px;background:var(--desk-surface);
  color:var(--desk-ink);box-shadow:0 28px 80px -30px rgba(0,0,0,.55);
  animation:mishu-desk-pop .2s var(--desk-ease) both;
}
.mishu-desk-sheet-head{display:flex;align-items:flex-start;gap:10px;padding:20px 22px 12px}
.mishu-desk-sheet-head h2{margin:0;font-size:18px;font-weight:600;line-height:1.45;overflow-wrap:anywhere}
.mishu-desk-sheet-body{
  display:flex;flex:1 1 auto;flex-direction:column;gap:12px;overflow:auto;padding:8px 22px 22px;
  -webkit-user-select:text;user-select:text;
}
.mishu-desk-sheet-body .mishu-field textarea{min-height:150px;line-height:1.6}
.mishu-desk-sheet-body::-webkit-scrollbar{width:8px}
.mishu-desk-sheet-body::-webkit-scrollbar-thumb{border-radius:4px;background:var(--desk-line-strong)}
.mishu-desk-ai{padding:0 5px;border-radius:999px;background:linear-gradient(120deg,#6d5dfc,#c850c0 55%,#ff8a3d);color:#fff;font-size:10px;font-weight:600;line-height:1.6}
.mishu-desk-toast{
  position:absolute;left:50%;bottom:16px;z-index:42;display:flex;align-items:center;gap:10px;
  max-width:min(560px,82%);padding:7px 12px;border-radius:12px;color:var(--desk-ink);font-size:12px;
  transform:translateX(-50%);animation:mishu-desk-rise .2s var(--desk-ease) backwards;
}
.mishu-desk-toast.bad{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d14343) 45%,var(--desk-line))}
.mishu-desk-tile.tone-0,.mishu-desk-sheet.tone-0{--tone:#4d6bfe}
.mishu-desk-tile.tone-1,.mishu-desk-sheet.tone-1{--tone:#8b5cf6}
.mishu-desk-tile.tone-2,.mishu-desk-sheet.tone-2{--tone:#e08a00}
.mishu-desk-tile.tone-3,.mishu-desk-sheet.tone-3{--tone:#0f9b8e}
.mishu-desk-tile.tone-4,.mishu-desk-sheet.tone-4{--tone:#e05a86}
.mishu-desk-tile.tone-5,.mishu-desk-sheet.tone-5{--tone:#8a8f98}
@keyframes mishu-desk-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes mishu-desk-fade{from{opacity:0}to{opacity:1}}
@keyframes mishu-desk-pop{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
@media (max-width:820px){
  .mishu-desk{height:min(680px,78vh);min-height:480px;border-radius:14px}
  .mishu-desk-content{inset:82px 12px 16px;justify-content:flex-start;padding:22px 0}
  .mishu-desk-hub-in{padding:14px;border-radius:16px}
  .mishu-desk-input{height:80px;min-height:80px;max-height:150px}
  .mishu-desk-index{max-height:42vh}
  .mishu-desk-index-in{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:3px}
  .mishu-desk-tile{height:112px;padding:10px}
  .mishu-desk-top{left:10px;top:10px;right:10px;flex-direction:column;align-items:stretch;gap:7px}
  .mishu-desk-tabs{align-self:flex-start}
  .mishu-desk-find{align-self:stretch}
  .mishu-desk-find input{width:auto;min-width:0;flex:1}
  .mishu-desk-modal-backdrop{padding:12px}
  .mishu-desk-sheet{max-height:88vh;border-radius:16px}
  .mishu-desk-sheet-head{padding:16px 16px 10px}
  .mishu-desk-sheet-body{padding:6px 16px 16px}
}
@media (max-width:480px){
  .mishu-desk-index-in{grid-template-columns:1fr}
  .mishu-desk-tile{height:104px}
  .mishu-desk-hub-row{align-items:flex-start}
  .mishu-desk-hub-row .mishu-desk-note{flex-basis:100%;margin-left:0!important}
}
@media (prefers-reduced-motion:reduce){.mishu-desk-tile,.mishu-desk-modal-backdrop,.mishu-desk-sheet,.mishu-desk-toast{animation:none;transition:none}}
`

export const DESK_STYLES = CSS
