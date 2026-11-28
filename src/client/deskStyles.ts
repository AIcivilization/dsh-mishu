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
  align-items:center;justify-content:center;justify-content:safe center;gap:16px;overflow-y:auto;pointer-events:auto;
  scrollbar-width:thin;scrollbar-color:var(--desk-line-strong) transparent;
}
.mishu-desk-hub,.mishu-desk-board{position:relative;left:auto;top:auto;transform:none;width:min(720px,100%);pointer-events:auto}
.mishu-desk-hub-in{
  box-sizing:border-box;width:100%;display:flex;flex-direction:column;gap:9px;min-height:0;
  padding:18px 20px 14px;border:1px solid var(--desk-line);border-radius:20px;
  background:var(--desk-surface);box-shadow:0 14px 38px -24px rgba(20,30,55,.32);
}
.mishu-desk-hub-line{display:flex;align-items:center;justify-content:space-between;gap:10px;color:var(--desk-ink3);font-size:12px}
.mishu-desk-hub-day{font-variant-numeric:tabular-nums}
.mishu-desk-hub-hint{min-width:0;overflow:hidden;color:var(--desk-ink3);font-size:11px;white-space:nowrap;text-overflow:ellipsis}
/* 输入框上方那一排小卡片：像 Mac 的程序坞，一样大的竖牌（44×60）排成一行，排不下就横着滚。
   鼠标移上去，那一张原地浮起一张宽高都两倍的（.mishu-desk-lens，88×120），露出类别和更多标题；
   旁边几张按离鼠标的远近微微鼓起（--s，由页面算）。浮起的那张画在 dock 这层，不会被滚动区切掉。
   改这里的尺寸时，两倍的关系要一起改。 */
.mishu-desk-dock{position:relative}
.mishu-desk-chips{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;min-height:68px;overflow-x:auto;overflow-y:hidden;padding:4px 4px;scrollbar-width:thin;scrollbar-color:var(--desk-line-strong) transparent;overscroll-behavior-x:contain}
.mishu-desk-chips-empty{color:var(--desk-ink3);font-size:12px;line-height:1.5}
.mishu-desk-chip{
  appearance:none;box-sizing:border-box;position:relative;display:flex;flex-direction:column;align-items:stretch;
  flex:0 0 44px;width:44px;height:60px;padding:10px 4px 4px;overflow:hidden;text-align:left;
  border:1px solid color-mix(in srgb,var(--tone) 26%,var(--desk-line));border-radius:7px;cursor:pointer;
  background:color-mix(in srgb,var(--tone) 8%,var(--desk-surface));color:var(--desk-ink);font:inherit;
  box-shadow:0 3px 8px -6px rgba(20,30,55,.55);transform:scale(var(--s,1));transform-origin:center;
  transition:transform .14s var(--desk-ease),opacity .1s,background .14s,border-color .14s,box-shadow .14s;
  animation:mishu-desk-rise .2s var(--desk-ease) backwards;animation-delay:calc(var(--i,0) * 10ms);
}
.mishu-desk-chip:hover{border-color:color-mix(in srgb,var(--tone) 48%,var(--desk-line))}
/* 顶上一道类别色，像牌面的花色。 */
.mishu-desk-chip-band{position:absolute;left:0;right:0;top:0;height:5px;background:var(--tone)}
.mishu-desk-chip-name{
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;overflow-wrap:anywhere;word-break:break-all;
  font-size:10px;line-height:1.3;font-weight:500;
}
.mishu-desk-chip[data-on]{background:color-mix(in srgb,var(--tone) 22%,var(--desk-surface));border-color:color-mix(in srgb,var(--tone) 64%,var(--desk-line));box-shadow:inset 0 -3px 0 color-mix(in srgb,var(--tone) 72%,transparent),0 3px 8px -6px rgba(20,30,55,.55)}
.mishu-desk-chip[data-fresh]{animation:mishu-desk-new .9s var(--desk-ease) backwards}
/* 被放大的那张先隐身，看上去就是它自己变大了。 */
.mishu-desk-chip[data-lens]{opacity:0}
.mishu-desk-lens{
  position:absolute;z-index:20;width:88px;height:120px;flex:none;padding:16px 8px 8px;gap:4px;border-radius:12px;
  pointer-events:none;transform:translateY(-50%);border-color:color-mix(in srgb,var(--tone) 52%,var(--desk-line));
  background:color-mix(in srgb,var(--tone) 12%,var(--desk-surface));
  box-shadow:0 16px 30px -14px rgba(20,30,55,.6),0 2px 6px -4px rgba(20,30,55,.4);
  animation:mishu-desk-lens .14s var(--desk-ease) both;
}
.mishu-desk-lens .mishu-desk-chip-band{height:8px}
.mishu-desk-lens[data-on]{background:color-mix(in srgb,var(--tone) 24%,var(--desk-surface));border-color:color-mix(in srgb,var(--tone) 68%,var(--desk-line));box-shadow:inset 0 -4px 0 color-mix(in srgb,var(--tone) 72%,transparent),0 16px 30px -14px rgba(20,30,55,.6)}
.mishu-desk-lens-cat{flex:0 0 auto;color:color-mix(in srgb,var(--tone) 80%,var(--desk-ink));font-size:10px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mishu-desk-lens-name{
  flex:0 1 auto;min-height:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden;
  overflow-wrap:anywhere;word-break:break-all;font-size:12px;line-height:1.35;font-weight:600;
}
.mishu-desk-lens-on{margin-top:auto;flex:0 0 auto;color:color-mix(in srgb,var(--tone) 80%,var(--desk-ink));font-size:10px;font-weight:500;white-space:nowrap}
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
/* 桌面：点出来的大卡片贴在这里，按住顶部随手拖、拖右下角改大小。卡片绝对定位，桌面的高度由页面按最下面那张算。 */
.mishu-desk-board{width:min(1040px,100%);flex:0 0 auto}
.mishu-desk-board-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:0 4px 6px}
.mishu-desk-board-in{position:relative;width:100%;min-height:0}
.mishu-desk-pin{
  position:absolute;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;min-width:0;overflow:hidden;
  padding:0 14px 10px;border:1px solid color-mix(in srgb,var(--tone) 24%,var(--desk-line));border-top:4px solid var(--tone);
  border-radius:14px;background:color-mix(in srgb,var(--tone) 8%,var(--desk-surface));color:var(--desk-ink);
  box-shadow:0 14px 30px -22px rgba(20,30,55,.55);transform:rotate(var(--tilt,0deg));
  transition:transform .16s var(--desk-ease),box-shadow .16s var(--desk-ease);
  animation:mishu-desk-drop .26s var(--desk-ease) backwards;-webkit-user-select:text;user-select:text;cursor:pointer;
}
.mishu-desk-pin:hover{transform:none;box-shadow:0 18px 36px -22px rgba(20,30,55,.62)}
.mishu-desk-pin[data-open]{box-shadow:0 0 0 2px color-mix(in srgb,var(--desk-accent) 42%,transparent)}
/* 拿在手里的那张：摆正、浮起来，跟手不带过渡。 */
.mishu-desk-pin[data-moving]{transform:scale(1.015);transition:none;animation:none;box-shadow:0 26px 50px -24px rgba(20,30,55,.7);-webkit-user-select:none;user-select:none}
/* 顶部那一条就是把手：整条都能按住拖。 */
.mishu-desk-pin-head{display:flex;align-items:center;gap:8px;flex:0 0 auto;margin:0 -14px;padding:9px 10px 4px 14px;font-size:11px;cursor:grab;touch-action:none;-webkit-user-select:none;user-select:none}
.mishu-desk-pin[data-moving] .mishu-desk-pin-head{cursor:grabbing}
.mishu-desk-pin-head:focus-visible{outline-offset:-2px;border-radius:8px}
.mishu-desk-pin-cat{color:color-mix(in srgb,var(--tone) 80%,var(--desk-ink));font-weight:600;white-space:nowrap}
.mishu-desk-pin-when{color:var(--desk-ink3);white-space:nowrap}
.mishu-desk-pin-x{appearance:none;margin-left:auto;width:24px;height:24px;flex:0 0 auto;border:0;border-radius:7px;background:transparent;color:var(--desk-ink3);font:inherit;font-size:16px;line-height:1;cursor:pointer}
.mishu-desk-pin-x:hover{background:var(--desk-hover);color:var(--desk-ink)}
.mishu-desk-pin-title{flex:0 0 auto;margin:0;font-size:15px;font-weight:600;line-height:1.45;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.mishu-desk-pin-text{flex:1 1 auto;min-height:0;margin:0;overflow:auto;color:var(--desk-ink2);font-size:13px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;scrollbar-width:thin}
.mishu-desk-pin-meta{flex:0 0 auto;color:var(--desk-ink3);font-size:11px}
.mishu-desk-pin-foot{display:flex;flex:0 0 auto;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding-right:10px;color:var(--desk-ink3);font-size:11px}
/* 右下角的拉手：两道斜线，按住拖改大小。 */
.mishu-desk-pin-grip{
  position:absolute;right:0;bottom:0;width:18px;height:18px;cursor:nwse-resize;touch-action:none;opacity:.55;
  background:linear-gradient(135deg,transparent 0 55%,var(--desk-ink3) 55% 61%,transparent 61% 72%,var(--desk-ink3) 72% 78%,transparent 78%);
}
.mishu-desk-pin:hover .mishu-desk-pin-grip,.mishu-desk-pin[data-moving] .mishu-desk-pin-grip{opacity:1}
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
.mishu-desk-chip.tone-0,.mishu-desk-pin.tone-0,.mishu-desk-sheet.tone-0{--tone:#4d6bfe}
.mishu-desk-chip.tone-1,.mishu-desk-pin.tone-1,.mishu-desk-sheet.tone-1{--tone:#8b5cf6}
.mishu-desk-chip.tone-2,.mishu-desk-pin.tone-2,.mishu-desk-sheet.tone-2{--tone:#e08a00}
.mishu-desk-chip.tone-3,.mishu-desk-pin.tone-3,.mishu-desk-sheet.tone-3{--tone:#0f9b8e}
.mishu-desk-chip.tone-4,.mishu-desk-pin.tone-4,.mishu-desk-sheet.tone-4{--tone:#e05a86}
.mishu-desk-chip.tone-5,.mishu-desk-pin.tone-5,.mishu-desk-sheet.tone-5{--tone:#8a8f98}
@keyframes mishu-desk-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes mishu-desk-fade{from{opacity:0}to{opacity:1}}
@keyframes mishu-desk-drop{from{opacity:0;transform:translateY(-14px) scale(.94)}}
@keyframes mishu-desk-new{0%{opacity:0;transform:translateY(6px) scale(.9)}50%{opacity:1;transform:none;box-shadow:0 0 0 4px color-mix(in srgb,var(--desk-accent) 35%,transparent)}100%{box-shadow:0 0 0 0 transparent}}
@keyframes mishu-desk-lens{from{opacity:.5;transform:translateY(-50%) scale(.5)}to{opacity:1;transform:translateY(-50%)}}
@keyframes mishu-desk-pop{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
@media (max-width:820px){
  .mishu-desk{height:min(680px,78vh);min-height:480px;border-radius:14px}
  .mishu-desk-content{inset:82px 12px 16px;justify-content:flex-start;padding:22px 0}
  .mishu-desk-hub-in{padding:14px;border-radius:16px}
  .mishu-desk-input{height:80px;min-height:80px;max-height:150px}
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
  .mishu-desk-pin{transform:none}
  .mishu-desk-hub-row{align-items:flex-start}
  .mishu-desk-hub-row .mishu-desk-note{flex-basis:100%;margin-left:0!important}
}
@media (prefers-reduced-motion:reduce){.mishu-desk-chip,.mishu-desk-lens,.mishu-desk-pin,.mishu-desk-modal-backdrop,.mishu-desk-sheet,.mishu-desk-toast{animation:none;transition:none}}
`

export const DESK_STYLES = CSS
