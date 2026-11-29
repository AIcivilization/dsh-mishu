/**
 * Styles for the notes desk: an infinite canvas with the capture desk at its origin,
 * stamp-sized note chips above the input, freely draggable mid-size sticky notes, and
 * the full note card that opens on click. Layout follows dsh-media-desk's inspiration
 * wall (hero at the centre, cards scattered around it, pan / zoom with a dot grid).
 */

const CSS = `
.mishu-desk{
  --desk-ease:cubic-bezier(.2,.8,.2,1);
  --desk-spring:cubic-bezier(.2,1.3,.4,1);
  --desk-line:var(--dsw-alias-border-l2,rgba(127,127,127,.22));
  --desk-line-strong:var(--dsw-alias-border-l4,rgba(127,127,127,.45));
  --desk-ink:var(--dsw-alias-label-primary,CanvasText);
  --desk-ink2:var(--dsw-alias-label-secondary,GrayText);
  --desk-ink3:var(--dsw-alias-label-tertiary,GrayText);
  --desk-accent:var(--dsw-alias-brand-primary,#4d6bfe);
  --desk-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));
  --desk-surface:var(--dsw-alias-bg-layer-0,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,Canvas)));
  --desk-card:var(--dsw-alias-bg-layer-2,var(--desk-surface));
  --desk-serif:"Songti SC","STSong","Noto Serif SC","Source Han Serif SC",Georgia,serif;
  position:relative;height:calc(100vh - 200px);min-height:540px;
  margin-top:4px;border:1px solid var(--desk-line);border-radius:18px;overflow:hidden;isolation:isolate;
  color:var(--desk-ink);background:color-mix(in srgb,var(--desk-ink) 2.5%,var(--desk-surface));
  -webkit-user-select:none;user-select:none;
}
.mishu-desk :focus-visible{outline:2px solid var(--desk-accent);outline-offset:2px}

/* 桌面：整块拖得动的画布，底下一层点阵跟着相机走（--grid-* 由页面写）。 */
.mishu-desk-stage{
  position:absolute;inset:0;z-index:1;overflow:hidden;touch-action:none;cursor:grab;
  background-image:radial-gradient(circle,color-mix(in srgb,var(--desk-ink) 11%,transparent) 1px,transparent 1.2px);
  background-size:var(--grid-size,28px) var(--grid-size,28px);
  background-position:var(--grid-x,0) var(--grid-y,0);
}
.mishu-desk-stage.is-panning{cursor:grabbing}
.mishu-desk-world{position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;will-change:transform}

/* 写字台：世界坐标原点。宽 560，顶边在 -100，核心正好 200 高 —— 和 noteWall.ts 的 HUB 对得上。 */
.mishu-desk-hero{
  position:absolute;left:0;top:-110px;width:560px;transform:translateX(-50%);
  display:flex;flex-direction:column;cursor:default;-webkit-user-select:text;user-select:text;
}
.mishu-desk-hero-date{margin:0 0 14px;height:20px;color:var(--desk-ink3);font-size:13px;line-height:20px;font-variant-numeric:tabular-nums}
.mishu-desk-hero-row{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:16px;min-height:22px;padding:0 6px}
.mishu-desk-hero-tip{margin-top:4px;padding:0 6px}

/* 一排邮票：一条便签一张，34×43，排不下就横着滚。鼠标移上去在原地浮起一张两倍大的（.mishu-desk-lens）；
   旁边几张按远近微微鼓起（--mag，由页面算）。 */
.mishu-desk-dock{position:relative;margin-bottom:14px}
.mishu-desk-chips{
  display:flex;flex-wrap:nowrap;align-items:center;gap:4px;height:52px;box-sizing:border-box;padding:4px 2px;
  overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:thin;scrollbar-color:var(--desk-line-strong) transparent;
}
.mishu-desk-chips-empty{color:var(--desk-ink3);font-size:12.5px;line-height:1.5}
.mishu-desk-chip{
  --s:5px;--hole:1.2px;
  appearance:none;border:0;padding:0;margin:0;position:relative;flex:0 0 34px;width:34px;height:43px;
  display:flex;align-items:center;justify-content:center;cursor:pointer;
  background:color-mix(in srgb,var(--tone) 26%,#fff);color:rgb(0 0 0 / .72);
  font-family:var(--desk-serif);font-size:14px;line-height:1;
  -webkit-mask:radial-gradient(circle var(--hole),transparent 97%,#000) calc(var(--s) / -2) calc(var(--s) / -2) / var(--s) var(--s),linear-gradient(#000 0 0) center / calc(100% - var(--s)) calc(100% - var(--s)) no-repeat;mask:radial-gradient(circle var(--hole),transparent 97%,#000) calc(var(--s) / -2) calc(var(--s) / -2) / var(--s) var(--s),linear-gradient(#000 0 0) center / calc(100% - var(--s)) calc(100% - var(--s)) no-repeat;
  filter:drop-shadow(0 1px 1px rgb(0 0 0 / .12));
  transform:scale(var(--mag,1));transform-origin:center bottom;
  transition:transform .16s var(--desk-ease),opacity .1s,background .14s;
  animation:mishu-desk-rise .2s var(--desk-ease) backwards;animation-delay:calc(var(--i,0) * 10ms);
}
.mishu-desk-chip-char{display:block;max-width:100%;overflow:hidden}
/* 已经贴在桌面上的：颜色深一点，底下一个小圆点。 */
.mishu-desk-chip[data-on]{background:color-mix(in srgb,var(--tone) 48%,#fff)}
.mishu-desk-chip[data-on]::after{content:'';position:absolute;left:50%;bottom:6px;width:5px;height:5px;margin-left:-2.5px;border-radius:50%;background:color-mix(in srgb,var(--tone) 80%,#000)}
.mishu-desk-chip[data-fresh]{animation:mishu-desk-new .9s var(--desk-ease) backwards}
/* 被放大的那张先隐身，看上去就是它自己变大了。 */
.mishu-desk-chip[data-lens]{opacity:0}
.mishu-desk-lens{
  --s:8px;--hole:2px;
  position:absolute;z-index:20;width:68px;height:86px;flex:none;box-sizing:border-box;padding:9px 7px 8px;
  display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:3px;text-align:left;
  font-family:inherit;pointer-events:none;transform:translateY(-50%);
  filter:drop-shadow(0 8px 14px rgb(0 0 0 / .22)) drop-shadow(0 1px 2px rgb(0 0 0 / .18));
  animation:mishu-desk-lens .14s var(--desk-ease) both;
}
.mishu-desk-lens::after{display:none}
.mishu-desk-lens-cat{flex:0 0 auto;color:color-mix(in srgb,var(--tone) 70%,#000);font-size:9.5px;font-weight:600;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mishu-desk-lens-name{
  flex:0 1 auto;min-height:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden;
  overflow-wrap:anywhere;word-break:break-all;font-family:var(--desk-serif);font-size:11.5px;line-height:1.3;color:rgb(0 0 0 / .8);
}
.mishu-desk-lens-on{margin-top:auto;flex:0 0 auto;color:color-mix(in srgb,var(--tone) 70%,#000);font-size:9px;line-height:1.2;white-space:nowrap}

/* 输入框：一条药丸，一行起，写多了往下长。 */
.mishu-desk-pill{
  display:flex;align-items:flex-end;gap:10px;min-height:48px;box-sizing:border-box;padding:8px 8px 8px 18px;
  border-radius:20px;background:var(--desk-card);color:var(--desk-ink3);
  box-shadow:0 0 0 .5px var(--desk-line),0 10px 28px -18px rgb(0 0 0 / .35);
  transition:box-shadow .25s var(--desk-ease),transform .3s var(--desk-ease);
}
.mishu-desk-pill:focus-within{box-shadow:0 0 0 1px var(--desk-ink),0 16px 40px -14px rgb(0 0 0 / .22);transform:translateY(-1px)}
.mishu-desk-pill-icon{flex:0 0 auto;margin-bottom:8px}
.mishu-desk-input{
  flex:1 1 auto;min-width:0;height:24px;max-height:120px;margin:0 0 4px;padding:0;resize:none;border:0;outline:none;
  background:none;color:var(--desk-ink);font:inherit;font-size:15px;line-height:24px;overflow-y:auto;
  -webkit-user-select:text;user-select:text;
}
.mishu-desk-input::placeholder,.mishu-desk-find input::placeholder{color:var(--desk-ink3)}
.mishu-desk-send{
  appearance:none;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:0;border-radius:50%;
  background:var(--dsw-alias-button-primary-fill,#4d6bfe);color:var(--dsw-alias-label-primary-inverted,#fff);cursor:pointer;
  transition:opacity .15s,transform .2s var(--desk-ease);
}
.mishu-desk-send:disabled{opacity:.28;cursor:default}
.mishu-desk-send:not(:disabled):hover{transform:translateY(-1px)}
.mishu-desk-check{display:inline-flex;align-items:center;gap:5px;color:var(--desk-ink2);font-size:12px;cursor:pointer}
.mishu-desk-check input{accent-color:var(--desk-accent);cursor:pointer}
.mishu-desk-check[data-off="1"]{opacity:.55;cursor:not-allowed}
.mishu-desk-note{color:var(--desk-ink3);font-size:12px;line-height:1.5}
.mishu-desk-inline-link{margin-left:6px;height:auto;padding:0;font-size:12px;text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--desk-accent) 50%,transparent)}

/* 第一次打开的提示：画布能拖、能缩。拖一下、缩一下，或者自己点掉，就不再出现。 */
.mishu-desk-hint{
  position:absolute;left:50%;top:60px;z-index:32;display:flex;align-items:center;gap:10px;
  max-width:min(440px,calc(100% - 28px));padding:8px 8px 8px 14px;border-radius:12px;color:var(--desk-ink2);font-size:12.5px;
  transform:translateX(-50%);animation:mishu-desk-rise .22s var(--desk-ease) backwards;pointer-events:auto;
}

/* 桌面上的中卡片：232×186 的即时贴，歪一点点；悬停摆正、浮起；拿在手里放大一点。 */
.mishu-desk-node{
  position:absolute;width:232px;height:186px;transform:translate(-50%,-50%);
  transition:left .6s var(--desk-ease),top .6s var(--desk-ease);
}
.mishu-desk-node:hover,.mishu-desk-node:focus-within{z-index:900 !important}
.mishu-desk-node[data-moving]{transition:none}
.mishu-desk-pin{
  position:relative;box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;gap:6px;overflow:hidden;
  padding:12px 14px 10px 16px;border-radius:20px;cursor:pointer;
  background:color-mix(in srgb,var(--tone) 7%,var(--desk-card));color:var(--desk-ink);
  box-shadow:0 0 0 .5px color-mix(in srgb,var(--tone) 22%,var(--desk-line)),0 10px 26px -18px rgb(0 0 0 / .45);
  transform:rotate(var(--r,0deg));
  transition:transform .5s var(--desk-spring),box-shadow .3s var(--desk-ease);
  animation:mishu-desk-drop .3s var(--desk-ease) backwards;
}
.mishu-desk-pin::before{content:'';position:absolute;left:0;top:14px;bottom:14px;width:3px;border-radius:0 3px 3px 0;background:var(--tone)}
.mishu-desk-node:hover .mishu-desk-pin{transform:rotate(0deg) translateY(-4px) scale(1.025)}
.mishu-desk-node[data-moving] .mishu-desk-pin{
  transform:rotate(calc(var(--r,0deg) * .4)) scale(1.05);cursor:grabbing;
  box-shadow:0 0 0 .5px var(--desk-line-strong),0 24px 48px -12px rgb(0 0 0 / .32);
}
.mishu-desk-node[data-open] .mishu-desk-pin{transform:none;box-shadow:0 0 0 1.5px var(--desk-ink),0 22px 54px -14px rgb(0 0 0 / .28)}
.mishu-desk-pin-head{display:flex;align-items:center;gap:6px;flex:0 0 auto;min-height:22px;font-size:11px}
.mishu-desk-pin-cat{color:color-mix(in srgb,var(--tone) 80%,var(--desk-ink));font-weight:600;white-space:nowrap}
.mishu-desk-pin-x{
  appearance:none;margin-left:auto;width:22px;height:22px;flex:0 0 auto;border:0;border-radius:50%;padding:0;
  background:transparent;color:var(--desk-ink3);font:inherit;font-size:15px;line-height:1;cursor:pointer;opacity:0;transition:opacity .15s,background .15s;
}
.mishu-desk-node:hover .mishu-desk-pin-x,.mishu-desk-pin:focus-within .mishu-desk-pin-x{opacity:1}
.mishu-desk-pin-x:hover{background:var(--desk-hover);color:var(--desk-ink)}
.mishu-desk-pin-title{
  flex:0 0 auto;margin:0;font-size:14px;line-height:21px;font-weight:600;overflow-wrap:anywhere;
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;
}
.mishu-desk-pin-text{
  flex:0 1 auto;min-height:0;margin:0;color:var(--desk-ink2);font-size:12.5px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere;
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden;
}
.mishu-desk-pin-foot{display:flex;align-items:center;gap:8px;flex:0 0 auto;margin-top:auto;color:var(--desk-ink3);font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden}
.mishu-desk-pin-due{margin-left:auto}

/* 右下角工具条：整理、缩放、回到中间。 */
.mishu-desk-tools{position:absolute;right:14px;bottom:14px;z-index:30;display:flex;align-items:center;gap:2px;padding:4px;border-radius:14px;cursor:default}
.mishu-desk-tools-count{padding:0 6px 0 8px;white-space:nowrap}
.mishu-desk-tools-sep{width:.5px;height:20px;margin:0 4px;background:var(--desk-line-strong)}
.mishu-desk-tool{
  appearance:none;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:0;border-radius:10px;
  background:transparent;color:var(--desk-ink2);font:inherit;font-size:17px;line-height:1;cursor:pointer;transition:background .15s,color .15s;
}
.mishu-desk-tool:hover{background:var(--desk-hover);color:var(--desk-ink)}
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
@keyframes mishu-desk-rise{from{opacity:0;transform:translateY(8px)}}
@keyframes mishu-desk-fade{from{opacity:0}to{opacity:1}}
@keyframes mishu-desk-drop{from{opacity:0;transform:translateY(-14px) scale(.9) rotate(var(--r,0deg))}}
@keyframes mishu-desk-new{0%{opacity:0;transform:translateY(6px) scale(.8)}60%{opacity:1;transform:scale(1.15)}100%{transform:none}}
@keyframes mishu-desk-lens{from{opacity:.5;transform:translateY(-50%) scale(.5)}to{opacity:1;transform:translateY(-50%)}}
@keyframes mishu-desk-pop{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
@media (max-width:820px){
  .mishu-desk{height:min(680px,78vh);min-height:480px;border-radius:14px}
  .mishu-desk-top{left:10px;top:10px;right:10px;flex-direction:column;align-items:stretch;gap:7px}
  .mishu-desk-tabs{align-self:flex-start}
  .mishu-desk-find{align-self:stretch}
  .mishu-desk-find input{width:auto;min-width:0;flex:1}
  .mishu-desk-tools-count{display:none}
  .mishu-desk-modal-backdrop{padding:12px}
  .mishu-desk-sheet{max-height:88vh;border-radius:16px}
  .mishu-desk-sheet-head{padding:16px 16px 10px}
  .mishu-desk-sheet-body{padding:6px 16px 16px}
}
@media (prefers-reduced-motion:reduce){.mishu-desk-chip,.mishu-desk-lens,.mishu-desk-pin,.mishu-desk-node,.mishu-desk-modal-backdrop,.mishu-desk-sheet,.mishu-desk-toast{animation:none;transition:none}}
`

export const DESK_STYLES = CSS
