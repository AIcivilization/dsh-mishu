/**
 * 「随手贴」那面墙的样式。
 *
 * ---- 为什么单独一个文件 ----
 * styles.ts 是看板、邮件、设置页共用的那套（平铺的面板 + 细线 + 小圆角）。这面
 * 墙要的是另一种东西：玻璃、投影、可以拖走的卡片。混在一起以后，改一处墙上的
 * 效果就得在一千行的模板字符串里找位置。所以墙的样式全在这里，前缀也全是
 * `.mishu-desk-`，和 `.mishu-page` / `.mishu-card` / `.mishu-tabs` 一个都不重名 ——
 * 那些类是三个页面共用的，动一下就是三个页面一起变。
 *
 * ---- 颜色从哪儿来 ----
 * 一个色值都不写死：全部走 DSH 的主题变量（深浅色主题各有一套），再在
 * `.mishu-desk` 上换成短名字，下面几百行就不用重复写 `--dsw-alias-` 了。
 * 六个类别六种色调，也是用 color-mix 把色相往里掺，而不是配六套背景色 ——
 * 这样深色主题下它们自己就跟着暗下去。
 */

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
  /* DSH 这一套变量里没有 bg-layer-0（只有 bg-base 和 bg-layer-1..4）。
   * 写成 var(--dsw-alias-bg-layer-0,#fff) 的话，回退值会被当成真值用上，
   * 深色主题下写字区和卡片就是白纸一张、字还是白的 —— 字全糊在纸里看不见。
   * 所以像 styles.ts 的 SURFACE 那样套一层：缺了就往下一级落，最后才落到
   * 不受主题影响的 Canvas。 */
  --desk-surface:var(--dsw-alias-bg-layer-0,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,Canvas)));
  --desk-glass:color-mix(in srgb,var(--desk-surface) 76%,transparent);
  --desk-dot:color-mix(in srgb,var(--dsw-alias-label-primary,#000) 10%,transparent);
  position:relative;
  height:min(720px,calc(100vh - 210px));
  min-height:520px;
  margin-top:4px;
  border-radius:18px;
  border:1px solid var(--desk-line);
  background:var(--dsw-alias-bg-layer-1,#fafafa);
  color:var(--desk-ink);
  overflow:hidden;
  isolation:isolate;
  -webkit-user-select:none;
  user-select:none;
}
.mishu-desk :focus-visible{outline:2px solid var(--desk-accent);outline-offset:2px}

/* 背景里三团慢慢挪的色块：墙不该是一块死灰。 */
.mishu-desk-ambient{position:absolute;inset:-25%;z-index:0;pointer-events:none;filter:blur(64px);opacity:.5}
.mishu-desk-ambient i{position:absolute;display:block;border-radius:50%}
.mishu-desk-ambient i:nth-child(1){left:4%;top:0;width:44%;height:52%;background:color-mix(in srgb,#6d5dfc 60%,transparent);animation:mishu-desk-drift 44s var(--desk-ease) infinite alternate}
.mishu-desk-ambient i:nth-child(2){right:2%;top:8%;width:38%;height:44%;background:color-mix(in srgb,#ff8a3d 52%,transparent);animation:mishu-desk-drift 58s var(--desk-ease) infinite alternate-reverse}
.mishu-desk-ambient i:nth-child(3){left:28%;bottom:-6%;width:40%;height:46%;background:color-mix(in srgb,#22c1a4 46%,transparent);animation:mishu-desk-drift 51s var(--desk-ease) infinite alternate}
@keyframes mishu-desk-drift{from{transform:translate3d(0,0,0) scale(1)}to{transform:translate3d(7%,-9%,0) scale(1.18)}}

/* 台面：点阵跟着缩放走，拖墙的时候点会跟着稀/密，手感才对得上。 */
.mishu-desk-stage{
  position:absolute;inset:0;z-index:1;overflow:hidden;cursor:grab;touch-action:none;
  background-image:radial-gradient(circle at 1px 1px,var(--desk-dot) 1.1px,transparent 0);
  background-size:calc(26px * var(--cam-s,1)) calc(26px * var(--cam-s,1));
  background-position:var(--cam-x,0px) var(--cam-y,0px);
}
.mishu-desk-stage[data-dragging]{cursor:grabbing}
.mishu-desk-world{
  position:absolute;left:0;top:0;width:0;height:0;
  transform:translate3d(var(--cam-x,0px),var(--cam-y,0px),0) scale(var(--cam-s,1));
  transform-origin:0 0;will-change:transform;
}

/* 一张卡分三层，各管一件事：
 *   node 管位置——拖动时直接改它的 translate3d，不经过 React；
 *   sit  管「以中心为锚」和倾角——挪动和摆位的 transform 都在这儿；
 *   card 管长相和悬停——悬停要抬起来，那也是一个 transform。
 * 三层分开是因为 transform 不能叠加：悬停和内联的 transform 写在同一层，
 * 谁后写谁生效，卡片就会在鼠标经过时弹回正中。 */
.mishu-desk-node{position:absolute;left:0;top:0;transform-origin:50% 50%;transition:transform .3s var(--desk-ease)}
/* 拖动时位置每帧都在变，过渡会让卡片黏在手指后面。 */
.mishu-desk-node[data-dragging]{z-index:60;transition:none}
.mishu-desk-sit{position:relative;display:block;transition:transform .28s var(--desk-ease)}
.mishu-desk-card{
  position:relative;display:flex;flex-direction:column;gap:5px;box-sizing:border-box;
  padding:10px 12px;border-radius:14px;overflow:hidden;cursor:grab;
  border:1px solid color-mix(in srgb,var(--tone,#8a8f98) 24%,var(--desk-line));
  background:color-mix(in srgb,var(--tone,#8a8f98) 7%,var(--desk-surface));
  box-shadow:0 1px 2px rgba(0,0,0,.05),0 12px 26px -16px rgba(0,0,0,.45);
  transition:transform .2s var(--desk-ease),box-shadow .2s var(--desk-ease),border-color .2s var(--desk-ease);
  animation:mishu-desk-rise .36s var(--desk-ease) backwards;
  animation-delay:calc(var(--i,0) * 24ms);
}
.mishu-desk-card:hover{
  transform:translateY(-3px) scale(1.015);
  border-color:color-mix(in srgb,var(--tone,#8a8f98) 45%,var(--desk-line));
  box-shadow:0 2px 4px rgba(0,0,0,.06),0 22px 40px -20px rgba(0,0,0,.5);
}
.mishu-desk-node[data-dragging] .mishu-desk-card{
  cursor:grabbing;transform:scale(1.03);
  box-shadow:0 18px 44px -16px rgba(0,0,0,.55);
}
/* 大卡的宽高由 JS 内联写在卡片上（notes.layout 里存着），这里只兜底：
 * 兜底的数字和 noteWall.ts 的 BIG 是同一组，哪边改了都要改另一边。 */
.mishu-desk-card[data-size="big"]{width:372px;height:300px;min-height:0;max-height:none}
/* 六个类别六个调子。卡片和索引牌子共用同一套 --tone，扫一眼就知道是同一条。 */
.mishu-desk-card.tone-0,.mishu-desk-tile.tone-0{--tone:#4d6bfe}
.mishu-desk-card.tone-1,.mishu-desk-tile.tone-1{--tone:#8b5cf6}
.mishu-desk-card.tone-2,.mishu-desk-tile.tone-2{--tone:#e08a00}
.mishu-desk-card.tone-3,.mishu-desk-tile.tone-3{--tone:#0f9b8e}
.mishu-desk-card.tone-4,.mishu-desk-tile.tone-4{--tone:#e05a86}
.mishu-desk-card.tone-5,.mishu-desk-tile.tone-5{--tone:#8a8f98}
.mishu-desk-card[data-open="1"]{border-color:color-mix(in srgb,var(--tone,#8a8f98) 60%,var(--desk-accent));box-shadow:0 0 0 1.5px color-mix(in srgb,var(--desk-accent) 55%,transparent),0 18px 40px -20px rgba(0,0,0,.5)}

/* 索引条：写字区正下方那一行牌子。固定在视口里（和 .mishu-desk-hub 一样钉在
 * 台面正中下方），不参与相机变换 —— 它是界面件，不是墙上的东西。
 *
 * 位置按 noteWall.ts 的 INDEX 写：中心 dy 100、高 64。那边拿它算「大卡不许压在
 * 这儿」和取景，两边对不上就会出现「卡片明明离得远却被推开」。
 *
 * 排不下时横着滚，不换行：索引是一行牌，折成两行就成了半个清单，也不再像手里
 * 那一叠了。 */
.mishu-desk-index{
  position:absolute;left:50%;top:calc(50% + 100px);
  z-index:19;transform:translate(-50%,-50%);
  width:min(1040px,calc(100% - 52px));
}
/* 一行排不下就横着滚。两侧这层淡出是给「还有」的信号：直接切一刀，看着像牌
 * 被裁掉了半张，而不是「往右还有」。 */
.mishu-desk-index-in{
  display:flex;align-items:center;gap:8px;height:64px;
  padding:0 6px;overflow-x:auto;overflow-y:hidden;
  scrollbar-width:none;
  -webkit-mask-image:linear-gradient(90deg,transparent 0,#000 10px,#000 calc(100% - 10px),transparent);
  mask-image:linear-gradient(90deg,transparent 0,#000 10px,#000 calc(100% - 10px),transparent);
}
.mishu-desk-index-in::-webkit-scrollbar{display:none}
/* 一排牌子里的一个。宽 140 高 48，和 noteWall.ts 的 TILE 是同一组数字。 */
.mishu-desk-tile{
  position:relative;flex:0 0 auto;width:136px;height:48px;
  display:flex;flex-direction:column;justify-content:center;gap:1px;
  padding:6px 10px;text-align:left;overflow:hidden;
  border-radius:10px;cursor:grab;
  border:1px solid color-mix(in srgb,var(--tone,#8a8f98) 34%,var(--desk-line));
  background:color-mix(in srgb,var(--tone,#8a8f98) 12%,var(--desk-surface));
  box-shadow:0 1px 2px rgba(0,0,0,.05),0 8px 18px -14px rgba(0,0,0,.5);
  transform:rotate(var(--tilt,0deg));
  transition:transform .18s var(--desk-ease),box-shadow .18s var(--desk-ease),border-color .18s;
  animation:mishu-desk-rise .32s var(--desk-ease) backwards;
  animation-delay:calc(var(--i,0) * 18ms);
}
.mishu-desk-tile:hover{
  transform:rotate(var(--tilt,0deg)) translateY(-3px);
  border-color:color-mix(in srgb,var(--tone,#8a8f98) 55%,var(--desk-line));
  box-shadow:0 2px 4px rgba(0,0,0,.06),0 16px 26px -16px rgba(0,0,0,.55);
}
/* 被拎起来的那一下：抬到上面、放大一点，像从牌堆里抽出来。 */
/* 第一次进来的那句提示：只贴在索引条底下，不占墙上的地方 —— 它讲的是这一
 * 条怎么用，跟墙无关。 */
.mishu-desk-index-hint{
  position:absolute;left:0;right:0;top:calc(100% + 2px);
  text-align:center;font-size:11px;pointer-events:none;
}
/* 拉着牌子往外走的时候，让它能走出这一条：overflow 会把超出部分裁掉，
 * 看着像「拖不动」，其实是画不出来。拖完就恢复，索引条重新可横滚。 */
.mishu-desk-index[data-pulling] .mishu-desk-index-in{overflow:visible}
.mishu-desk-tile[data-pulling]{
  z-index:40;cursor:grabbing;
  box-shadow:0 20px 40px -18px rgba(0,0,0,.6);
}
.mishu-desk-tile:focus-visible{outline:2px solid color-mix(in srgb,var(--desk-accent) 60%,transparent);outline-offset:2px}
.mishu-desk-tile-cat{font-size:10px;line-height:1.2;letter-spacing:.02em;color:color-mix(in srgb,var(--tone,#8a8f98) 78%,var(--desk-ink))}
.mishu-desk-tile-name{
  font-size:12px;line-height:1.35;font-weight:600;color:var(--desk-ink);
  overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
}
/* 已经贴在墙上：右上角一个点。不是把它从索引里划掉 —— 索引回答「有哪些」。 */
.mishu-desk-tile-dot{
  position:absolute;right:7px;top:7px;width:5px;height:5px;border-radius:50%;
  background:var(--tone,#8a8f98);
}
.mishu-desk-tile[data-open]{border-color:color-mix(in srgb,var(--desk-accent) 60%,var(--tone,#8a8f98));box-shadow:0 0 0 1.5px color-mix(in srgb,var(--desk-accent) 45%,transparent)}

/* 右下角那个拉手。默认只画一个角弧，鼠标上来才显出来 —— 常年挂着一个方块，
 * 整面墙看着像一堆窗口。 */
.mishu-desk-grip{
  position:absolute;right:2px;bottom:2px;width:18px;height:18px;cursor:nwse-resize;
  opacity:0;transition:opacity .18s var(--desk-ease),background .18s;
  border-radius:5px;
  background:
    linear-gradient(135deg,transparent 46%,color-mix(in srgb,var(--tone,#8a8f98) 55%,transparent) 46% 54%,transparent 54%),
    linear-gradient(135deg,transparent 62%,color-mix(in srgb,var(--tone,#8a8f98) 35%,transparent) 62% 70%,transparent 70%);
}
.mishu-desk-card[data-size="big"]:hover .mishu-desk-grip{opacity:1}
.mishu-desk-grip:hover{background-color:var(--desk-hover)}
.mishu-desk-card[data-resizing="1"]{transition:none;box-shadow:0 10px 40px -14px rgba(0,0,0,.5)}

.mishu-desk-top-row{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--desk-ink3)}
.mishu-desk-cat{font-size:11px;letter-spacing:.02em;color:color-mix(in srgb,var(--tone,#8a8f98) 76%,var(--desk-ink))}
.mishu-desk-ai{font-size:10px;font-weight:600;padding:0 5px;border-radius:999px;line-height:1.6;color:#fff;background:linear-gradient(120deg,#6d5dfc,#c850c0 55%,#ff8a3d)}
.mishu-desk-title{
  font-size:13px;line-height:1.45;font-weight:600;color:var(--desk-ink);overflow:hidden;
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;
  overflow-wrap:anywhere;white-space:pre-wrap;
}
.mishu-desk-card[data-size="big"] .mishu-desk-title{font-size:14px;-webkit-line-clamp:2}
.mishu-desk-preview{
  font-size:12px;line-height:1.65;color:var(--desk-ink2);overflow:hidden;
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;
  overflow-wrap:anywhere;white-space:pre-wrap;
}
.mishu-desk-points{margin:0;padding-left:15px;font-size:12px;line-height:1.55;color:var(--desk-ink2)}
.mishu-desk-foot{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:auto;font-size:11px;color:var(--desk-ink3)}

/* 正中那块：写字的地方。卡片不许压上来（见 noteWall.ts 的 overHole）。
 * 定位写在样式表里而不是内联：它是「视口正中」这件事的一部分，不该和布局
 * 计算混在一处 —— 内联一漏，写字区就掉到左上角，而墙上看起来只是「空了一块」。 */
.mishu-desk-hub{position:absolute;left:50%;top:50%;z-index:20;transform:translate(-50%,-50%)}

/* 详情面板整幅贴在右边，一打开就把正中写字区和底部缩放条压掉一半 ——
 * 玻璃叠玻璃看着像糊在一起，手上的按钮也点不到。开面板时这两块改到
 * 「剩下那条地的正中」去，收起后回到整幅正中。用 left 让，不动格子。 */
@media (min-width:821px){
  .mishu-desk[data-sheet] .mishu-desk-hub,
  .mishu-desk[data-sheet] .mishu-desk-index,
  .mishu-desk[data-sheet] .mishu-desk-dock{left:calc((100% - 414px) / 2)}
  .mishu-desk-hub,.mishu-desk-index,.mishu-desk-dock{transition:left .24s var(--desk-ease)}
}
/* 写字区只有一行高：上面一小行日期，底下一行输入 + 按钮。宽高要和
 * noteWall.ts 里的 HUB 对得上 —— 那边用它算「卡有没有压在玻璃底下」。 */
.mishu-desk-hub-in{
  box-sizing:border-box;width:660px;min-height:104px;display:flex;flex-direction:column;gap:5px;
  padding:10px 14px 9px;border-radius:18px;cursor:default;
  border:1px solid var(--desk-line-strong);
  background:color-mix(in srgb,var(--desk-surface) 84%,transparent);
  backdrop-filter:blur(20px) saturate(150%);
  -webkit-backdrop-filter:blur(20px) saturate(150%);
  box-shadow:0 2px 6px rgba(0,0,0,.06),0 30px 60px -30px rgba(0,0,0,.45);
}
.mishu-desk-hub-line{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;color:var(--desk-ink3)}
.mishu-desk-hub-day{letter-spacing:.04em;font-variant-numeric:tabular-nums}
.mishu-desk-stamps{display:flex;gap:3px;align-items:center}
.mishu-desk-stamp{width:13px;height:15px;border-radius:4px;background:color-mix(in srgb,var(--desk-ink,#000) 13%,transparent)}
.mishu-desk-stamp.on{background:color-mix(in srgb,var(--desk-accent) 72%,transparent)}
.mishu-desk-stamp.now{box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--desk-accent) 85%,transparent)}
/* 一行高，多打的字就往上滚。resize:none 和 max-height 一起把「拖大输入框」
 * 这条路封了 —— 这块地是给便签留的，不是给编辑框的。 */
.mishu-desk-input{
  width:100%;box-sizing:border-box;border:0;background:transparent;resize:none;outline:none;
  font:inherit;font-size:14px;line-height:1.6;color:var(--desk-ink);
  height:24px;min-height:24px;max-height:24px;overflow-y:auto;
  -webkit-user-select:text;user-select:text;
}
.mishu-desk-input::placeholder{color:var(--desk-ink3)}
.mishu-desk-hub-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:auto}
.mishu-desk-check{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--desk-ink2);cursor:pointer}
.mishu-desk-check input{accent-color:var(--desk-accent);cursor:pointer}
.mishu-desk-check[data-off="1"]{opacity:.55;cursor:not-allowed}
.mishu-desk-note{font-size:11px;color:var(--desk-ink3);line-height:1.5}

/* 玻璃：顶上那排、底下的胶囊条、右边详情、脚边的提示，都是这一套。 */
.mishu-desk-glass{
  background:var(--desk-glass);
  backdrop-filter:blur(22px) saturate(160%);
  -webkit-backdrop-filter:blur(22px) saturate(160%);
  border:1px solid var(--desk-line);
  box-shadow:0 1px 2px rgba(0,0,0,.05),0 12px 30px -18px rgba(0,0,0,.4);
}
.mishu-desk-top{
  position:absolute;left:14px;top:12px;right:14px;z-index:30;display:flex;
  align-items:flex-start;justify-content:space-between;gap:10px;pointer-events:none;
}
.mishu-desk-top>*{pointer-events:auto}
.mishu-desk-tabs{display:flex;gap:2px;padding:3px;border-radius:14px}
.mishu-desk-tabs button{
  appearance:none;border:0;background:transparent;color:var(--desk-ink2);font:inherit;font-size:12px;
  padding:5px 11px;border-radius:11px;cursor:pointer;transition:background .16s,color .16s;
}
.mishu-desk-tabs button:hover{background:var(--desk-hover);color:var(--desk-ink)}
.mishu-desk-tabs button.active{background:var(--dsw-alias-button-primary-fill,#4d6bfe);color:var(--dsw-alias-label-primary-inverted,#fff)}
.mishu-desk-tabs .n{font-size:11px;opacity:.72;margin-left:4px;font-variant-numeric:tabular-nums}
.mishu-desk-find{display:flex;align-items:center;gap:6px;padding:5px 6px 5px 10px;border-radius:14px}
.mishu-desk-find input{
  appearance:none;border:0;background:transparent;font:inherit;font-size:12px;color:var(--desk-ink);
  outline:none;width:168px;-webkit-user-select:text;user-select:text;
}
.mishu-desk-find input::placeholder{color:var(--desk-ink3)}

.mishu-desk-dock{
  position:absolute;left:50%;bottom:14px;transform:translateX(-50%);z-index:30;
  display:flex;align-items:center;gap:3px;padding:5px 6px;border-radius:22px;
}
.mishu-desk-dock button{
  appearance:none;border:0;background:transparent;color:var(--desk-ink2);font:inherit;font-size:12px;
  padding:5px 10px;border-radius:16px;cursor:pointer;transition:background .16s,color .16s;
}
.mishu-desk-dock button:hover{background:var(--desk-hover);color:var(--desk-ink)}
.mishu-desk-dock button:disabled{opacity:.45;cursor:default}
.mishu-desk-dock .zoom{min-width:46px;text-align:center;font-variant-numeric:tabular-nums}
.mishu-desk-dock .sep{width:1px;height:15px;background:var(--desk-line);margin:0 3px}

.mishu-desk-sheet{
  position:absolute;right:14px;top:60px;bottom:14px;width:min(400px,calc(100% - 28px));z-index:35;
  display:flex;flex-direction:column;border-radius:18px;overflow:hidden;
  animation:mishu-desk-slide .26s var(--desk-ease) both;
}
.mishu-desk-sheet-head{display:flex;align-items:flex-start;gap:8px;padding:12px 12px 6px}
.mishu-desk-sheet-head h2{margin:0;font-size:14px;font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.mishu-desk-sheet-body{
  flex:1 1 auto;overflow:auto;padding:0 12px 14px;display:flex;flex-direction:column;gap:8px;
  -webkit-user-select:text;user-select:text;
}
.mishu-desk-sheet-body::-webkit-scrollbar{width:8px}
.mishu-desk-sheet-body::-webkit-scrollbar-thumb{background:var(--desk-line-strong);border-radius:4px}
.mishu-desk-toast{
  position:absolute;left:50%;bottom:64px;transform:translateX(-50%);z-index:32;
  max-width:min(560px,82%);padding:7px 12px;border-radius:12px;font-size:12px;
  display:flex;align-items:center;gap:10px;
  animation:mishu-desk-rise .2s var(--desk-ease) backwards;
}
.mishu-desk-toast.bad{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d14343) 45%,var(--desk-line))}

@keyframes mishu-desk-rise{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
@keyframes mishu-desk-slide{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}

@media (prefers-reduced-motion:reduce){
  .mishu-desk-card,.mishu-desk-sheet,.mishu-desk-toast,.mishu-desk-ambient i{animation:none}
  .mishu-desk-card,.mishu-desk-card:hover{transition:none;transform:none}
}

/* 窄屏：墙矮一点，中间那块跟着收，详情改成贴着底部的整幅。 */
@media (max-width:820px){
  .mishu-desk{height:min(600px,76vh);min-height:440px;border-radius:14px}
  .mishu-desk-hub-in{width:min(660px,88vw);min-height:100px;padding:9px 12px}
  /* 一行高的规矩在窄屏上也一样：这里原来留了 54px，手机上会莫名其妙空出两行。 */
  .mishu-desk-input{font-size:14px;height:24px;min-height:24px;max-height:24px}
  .mishu-desk-find input{width:96px}
  /* 索引条跟着写字区一起收窄：太窄的时候一行放不下几张，横着滚。 */
  .mishu-desk-index{width:calc(100% - 28px)}
  .mishu-desk-tile{width:124px}
  .mishu-desk-sheet{left:10px;right:10px;top:auto;bottom:10px;width:auto;max-height:64%;border-radius:14px}
  .mishu-desk-top{left:10px;top:10px;right:10px}
  .mishu-desk-dock{bottom:10px}
}
`

export const DESK_STYLES = CSS
