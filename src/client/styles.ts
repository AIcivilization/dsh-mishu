// Board styles on DSH's own theme variables (with fallbacks), so the page
// follows DSH's light and dark themes. Every class is prefixed `mishu-`.

const v = (name: string, fallback: string) => `var(--dsw-alias-${name}, ${fallback})`

const TEXT = v('label-primary', 'CanvasText')
const MUTED = v('label-secondary', 'GrayText')
const FAINT = v('label-tertiary', 'GrayText')
const LINE = v('border-l2', 'rgba(127,127,127,.22)')
const LINE_STRONG = v('border-l3', 'rgba(127,127,127,.35)')
const LAYER1 = v('bg-layer-1', 'rgba(127,127,127,.06)')
const LAYER2 = v('bg-layer-2', 'rgba(127,127,127,.10)')
const HOVER = v('interactive-bg-hover', 'rgba(127,127,127,.12)')
const DANGER = v('state-error-primary', '#d14343')
const WARN = v('state-warn-primary', '#b7791f')
const OK = v('state-success-primary', '#2f855a')
const ACCENT = v('brand-primary', '#4d6bfe')
const SURFACE = v('bg-layer-0', v('bg-base', 'Canvas'))

export const STYLES = `
.mishu-page{box-sizing:border-box;height:100%;overflow:auto;padding:20px 24px 32px;color:${TEXT};font-size:13px;line-height:1.5}
.mishu-page *{box-sizing:border-box}
.mishu-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.mishu-head h1{font-size:18px;font-weight:600;margin:0}
.mishu-brand{display:flex;flex-direction:column;gap:1px;margin-right:10px}
.mishu-brand span{font-size:10px;color:${FAINT}}
.mishu-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:4px;vertical-align:1px;background:${FAINT}}
.mishu-dot.ok{background:${OK}}.mishu-dot.warn{background:${WARN}}.mishu-dot.error{background:${DANGER}}
.mishu-summary{font-size:15px;margin:2px 0;max-width:72ch;flex:1 1 380px}
.mishu-digest{flex:1 1 440px;min-width:0}
.mishu-digest-head{font-size:15px;font-weight:600;margin:2px 0 6px}
.mishu-digest-rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:1px}
.mishu-digest-row{display:grid;grid-template-columns:4.6em 7em 2em minmax(0,1fr);align-items:baseline;gap:8px;width:100%;text-align:left;font:inherit;font-size:13px;color:inherit;background:transparent;border:0;border-radius:6px;padding:4px 6px;cursor:pointer}
.mishu-digest-row:hover{background:${HOVER}}
.mishu-digest-row:focus-visible{outline:2px solid ${ACCENT};outline-offset:1px}
.mishu-digest-level{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:${MUTED};white-space:nowrap}
.mishu-digest-level i{width:8px;height:8px;border-radius:50%;background:${LINE_STRONG};flex:none}
.mishu-digest-row.today .mishu-digest-level{color:${DANGER}}
.mishu-digest-row.today .mishu-digest-level i{background:${DANGER}}
.mishu-digest-row.week .mishu-digest-level{color:${WARN}}
.mishu-digest-row.week .mishu-digest-level i{background:${WARN}}
.mishu-digest-label{font-weight:600;white-space:nowrap}
.mishu-digest-count{color:${MUTED};font-variant-numeric:tabular-nums}
.mishu-digest-what{min-width:0;color:${MUTED};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mishu-digest-waiting{font-size:12px;color:${FAINT};padding:4px 6px 0}
.mishu-digest-chips{display:flex;flex-wrap:wrap;gap:6px}
.mishu-digest-chip{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:12px;color:inherit;background:${LAYER1};border:1px solid ${LINE_STRONG};border-radius:999px;padding:3px 10px;cursor:pointer}
.mishu-digest-chip:hover{background:${HOVER}}
.mishu-digest-chip:focus-visible{outline:2px solid ${ACCENT};outline-offset:1px}
.mishu-digest-chip i{width:7px;height:7px;border-radius:50%;background:${LINE_STRONG};flex:none}
.mishu-digest-chip.today i{background:${DANGER}}
.mishu-digest-chip.week i{background:${WARN}}
.mishu-digest-chip b{font-weight:600;font-variant-numeric:tabular-nums}
.mishu-digest-chip.waiting{background:transparent;border-style:dashed;color:${MUTED}}
.mishu-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.mishu-link{font:inherit;font-size:inherit;color:${ACCENT};background:none;border:0;padding:0;cursor:pointer;text-decoration:underline}
.mishu-quick-row{display:flex;align-items:center;gap:6px;margin-bottom:6px}
.mishu-quick-row .mishu-btn{flex:none}
.mishu-quick-input{flex:1 1 auto;min-width:0;font:inherit;font-size:13px;color:inherit;background:${LAYER1};border:1px solid ${LINE_STRONG};border-radius:6px;padding:6px 8px}
.mishu-hint-more{display:inline}
.mishu-hint-more>summary{display:inline;cursor:pointer;color:${ACCENT};list-style:none}
.mishu-hint-more>summary::-webkit-details-marker{display:none}
.mishu-hint-more[open]{display:block;margin-top:4px}
.mishu-maintenance{max-width:760px;box-sizing:border-box;margin-top:16px;padding:12px 14px;border:1px solid ${LINE_STRONG};border-radius:10px}
.mishu-maintenance h3{margin:0 0 4px;font-size:13px}
.mishu-banner .mishu-btn{margin-left:8px;color:inherit}
.mishu-handle-group{scroll-margin-top:12px}
.mishu-handle-group h3{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:${MUTED};margin:14px 0 4px}
.mishu-handle-group:first-child h3{margin-top:2px}
.mishu-handle-group h3 span{font-weight:400;color:${FAINT}}
.mishu-urgency{flex:none;font-size:11px;line-height:17px;padding:0 6px;border-radius:999px;border:1px solid ${LINE_STRONG};color:${MUTED}}
.mishu-urgency.today{border-color:${DANGER};color:${DANGER}}
.mishu-urgency.week{border-color:${WARN};color:${WARN}}
.mishu-card-why{flex:none;margin-left:auto;padding-left:8px;font-size:12px;color:${FAINT};white-space:nowrap}
.mishu-due-soon{display:inline-flex;align-items:center;gap:5px;margin-top:2px;padding:4px 8px;border-radius:999px;background:${LAYER1};color:${MUTED};font-size:11px;white-space:nowrap}
.mishu-due-soon b{font-size:12px;color:${TEXT}}
.mishu-danger{color:${DANGER}}.mishu-warn{color:${WARN}}
.mishu-empty{color:${FAINT};padding:8px 4px}
.mishu-card{background:${LAYER2};border:1px solid ${LINE};border-radius:8px;padding:6px 8px;margin-bottom:8px}
.mishu-card.danger{border-color:${DANGER}}
.mishu-card.open{padding-bottom:8px}
.mishu-card-head{display:flex;align-items:flex-start;gap:6px;width:100%;font:inherit;font-size:13px;text-align:left;color:inherit;background:transparent;border:0;border-radius:6px;padding:3px 4px;cursor:pointer}
.mishu-card-head:hover{background:${HOVER}}
.mishu-card-head:focus-visible{outline:2px solid ${ACCENT};outline-offset:1px}
.mishu-caret{flex:0 0 auto;width:0;height:0;margin-top:6px;border-left:4px solid ${FAINT};border-top:4px solid transparent;border-bottom:4px solid transparent;transition:transform .12s}
.mishu-card.open .mishu-caret{transform:rotate(90deg);border-left-color:${ACCENT}}
.mishu-card-body{padding:0 4px}
/* The unfolded card is reading matter: let it be selected by hand and copied with Ctrl/⌘+C too. */
.mishu-card.open .mishu-card-body{user-select:text;-webkit-user-select:text}
.mishu-card-title{font-weight:600;word-break:break-word;min-width:0;flex:1 1 auto}
.mishu-card-meta{font-size:12px;color:${MUTED};margin-top:2px}
.mishu-card-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.mishu-card-top .mishu-card-meta{flex:1 1 auto;min-width:0}
.mishu-copy-wrap{flex:0 0 auto;display:inline-flex;align-items:center}
.mishu-copy{font-size:11px;padding:1px 8px;opacity:.85}
.mishu-copy:hover{opacity:1}
.mishu-copy.done{border-color:${OK};color:${OK}}
.mishu-card.danger .mishu-card-meta{color:${DANGER}}
.mishu-card.warn .mishu-card-meta{color:${WARN}}
.mishu-card-note{font-size:12px;color:${MUTED};margin-top:4px;word-break:break-word}
.mishu-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.mishu-explain{margin-top:6px;display:flex;flex-direction:column;gap:4px}
.mishu-row-explain{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;font-size:12px;line-height:1.55;word-break:break-word}
.mishu-row-label{color:${FAINT};white-space:nowrap;font-size:12px}
.mishu-fix span:last-child{color:${TEXT}}
.mishu-detail{margin-top:8px;padding-top:8px;border-top:1px dashed ${LINE};display:flex;flex-direction:column;gap:6px}
.mishu-messages ul{margin:4px 0 0;padding-left:16px;font-size:12px;color:${MUTED}}
.mishu-messages li span{color:${FAINT};margin-right:4px}
.mishu-btn-quiet{border-color:transparent;color:${MUTED}}
.mishu-btn{font:inherit;font-size:12px;color:${TEXT};background:transparent;border:1px solid ${LINE_STRONG};border-radius:6px;padding:2px 9px;cursor:pointer}
.mishu-btn:hover{background:${HOVER}}
.mishu-btn:disabled{opacity:.5;cursor:default}
.mishu-btn.primary{border-color:${ACCENT};color:${ACCENT}}
.mishu-group{border-top:1px solid ${LINE};padding:6px 4px}
.mishu-group summary{cursor:pointer;display:flex;justify-content:space-between;list-style:none}
.mishu-group summary::-webkit-details-marker{display:none}
.mishu-group summary span{color:${MUTED}}
.mishu-group .mishu-card{margin-top:6px}
.mishu-hint{font-size:12px;color:${FAINT};margin:6px 4px 0}
.mishu-banner{margin-top:10px;padding:8px 10px;border-radius:8px;border:1px solid ${WARN};color:${WARN};font-size:12px}
.mishu-error{margin-bottom:12px;padding:8px 10px;border-radius:8px;border:1px solid ${DANGER};color:${DANGER};font-size:12px}
.mishu-add{border:1px dashed ${LINE_STRONG};border-radius:8px;padding:8px;margin-top:4px}
.mishu-add-toggle{width:100%;text-align:left;border-style:dashed}
.mishu-field{display:flex;flex-direction:column;gap:2px;margin-bottom:6px;font-size:12px;color:${MUTED}}
.mishu-field input,.mishu-field select,.mishu-field textarea{font:inherit;font-size:13px;color:${TEXT};background:${LAYER2};border:1px solid ${LINE_STRONG};border-radius:6px;padding:4px 6px;width:100%}
.mishu-field textarea{resize:vertical;min-height:52px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.mishu-field.mishu-checkbox{flex-direction:row;align-items:flex-start;gap:8px;margin:10px 0 4px;color:${TEXT}}
.mishu-field.mishu-checkbox input{width:auto;margin-top:2px;flex:none;padding:0}
.mishu-row{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.mishu-preview{white-space:pre-wrap;font-size:12px;background:${LAYER2};border-radius:6px;padding:6px 8px;margin:4px 0 6px;color:${TEXT}}
.mishu-preview.mishu-danger{color:${DANGER}}
.mishu-modal-backdrop{position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px}
.mishu-modal{background:${SURFACE};color:${TEXT};border:1px solid ${LINE_STRONG};border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.35);width:min(480px,100%);max-height:calc(100vh - 32px);overflow:auto;padding:14px 16px 16px;font-size:13px;line-height:1.5}
.mishu-modal *{box-sizing:border-box}
.mishu-modal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}
.mishu-modal-head h2{font-size:15px;font-weight:600;margin:0}
.mishu-steps{font-size:12px;color:${MUTED};background:${LAYER1};border-radius:8px;padding:8px 10px;margin:2px 0 10px;line-height:1.6}
.mishu-steps ol{margin:0;padding-left:20px}
.mishu-steps li{margin:2px 0 6px}
.mishu-steps li .mishu-btn{margin-left:4px;vertical-align:baseline}
.mishu-steps.attention{outline:2px solid ${ACCENT};outline-offset:1px;color:${TEXT}}
.mishu-steps-help{display:flex;align-items:center;gap:6px;margin-top:4px}
.mishu-steps.mishu-danger{color:${DANGER}}
.mishu-more{margin:4px 0 8px;font-size:12px;color:${MUTED}}
.mishu-more summary{cursor:pointer;margin-bottom:6px}
.mishu-code-row{display:flex;align-items:center;gap:10px;margin:2px 0 10px}
.mishu-code{font:600 26px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:3px;user-select:all;padding:4px 10px;border-radius:8px;background:${LAYER2}}
.mishu-add>.mishu-hint{margin-bottom:8px}
.mishu-title{display:flex;align-items:center;gap:10px;flex-wrap:wrap;width:100%}
.mishu-title>.mishu-dsh-wrap{margin-left:8px}
/* "Restart DSH" and "update DSH plugins" in one outline: both act on the Host itself. */
.mishu-dsh-wrap{display:inline-flex;flex-direction:column;align-items:flex-start;gap:4px}
.mishu-dsh-row{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap}
/* One outline around the two buttons that act on the Host itself; the thin rule keeps them apart. */
.mishu-dsh-group{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid ${LINE_STRONG};border-radius:9px;background:${LAYER1}}
.mishu-dsh-group .mishu-btn{border-color:transparent}
.mishu-dsh-group .mishu-btn:hover:not(:disabled){background:${LAYER2}}
.mishu-dsh-sep{width:1px;align-self:stretch;margin:3px 2px;background:${LINE_STRONG}}
.mishu-status{white-space:pre-wrap;max-width:46ch}
.mishu-tabs{display:flex;gap:2px;background:${LAYER1};border-radius:8px;padding:2px}
.mishu-tabs button{font:inherit;font-size:13px;color:${MUTED};background:transparent;border:0;border-radius:6px;padding:3px 12px;cursor:pointer}
.mishu-tabs button.active{background:${LAYER2};color:${TEXT}}
.mishu-main-nav{display:flex;align-items:center;gap:6px;margin-left:auto}
.mishu-settings-nav{display:inline-flex;align-items:center;gap:5px;font:inherit;font-size:12px;color:${MUTED};background:transparent;border:1px solid transparent;border-radius:8px;padding:5px 9px;cursor:pointer}
.mishu-settings-nav:hover,.mishu-settings-nav.active{color:${TEXT};background:${LAYER1};border-color:${LINE}}
.mishu-workspace-intro{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:14px}
.mishu-workspace-tools{display:flex;align-items:center;gap:8px;flex:0 0 auto}
.mishu-source-health{position:relative;color:${MUTED};font-size:12px;z-index:5}
.mishu-source-health>summary{display:flex;align-items:center;gap:4px;list-style:none;cursor:pointer;white-space:nowrap;border:1px solid ${LINE};border-radius:7px;padding:4px 8px}
.mishu-source-health>summary::-webkit-details-marker{display:none}
.mishu-source-health[open]>summary{background:${LAYER1}}
.mishu-source-health-label{color:${FAINT};font-size:10px;margin-left:4px}
.mishu-source-health-list{position:absolute;right:0;top:calc(100% + 4px);width:min(380px,82vw);padding:8px 10px;border:1px solid ${LINE_STRONG};border-radius:9px;background:${SURFACE};box-shadow:0 8px 26px rgba(0,0,0,.18)}
.mishu-source-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:4px 2px;color:${TEXT};font-size:12px}
.mishu-board-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;padding:8px 10px;background:${LAYER1};border-radius:10px}
.mishu-status-tabs{display:flex;align-items:center;gap:2px;background:${LAYER2};border-radius:8px;padding:2px}
.mishu-status-tabs button{display:inline-flex;align-items:center;gap:7px;font:inherit;font-size:12px;color:${MUTED};background:transparent;border:0;border-radius:6px;padding:5px 10px;cursor:pointer;white-space:nowrap}
.mishu-status-tabs button span{min-width:16px;text-align:center;color:${FAINT};font-size:11px;font-variant-numeric:tabular-nums}
.mishu-status-tabs button.active{color:${TEXT};background:${SURFACE};box-shadow:0 1px 3px rgba(0,0,0,.12)}
.mishu-status-tabs button.active span{color:${ACCENT}}
.mishu-source-filter{display:flex;align-items:center;gap:6px;font-size:11px;color:${FAINT};white-space:nowrap}
.mishu-source-filter select{font:inherit;font-size:12px;color:${TEXT};background:${SURFACE};border:1px solid ${LINE_STRONG};border-radius:6px;padding:4px 8px;max-width:200px}
.mishu-board-toolbar .mishu-add-toggle{width:auto;margin-left:auto;text-align:center;border-style:solid;white-space:nowrap}
.mishu-board-toolbar .mishu-add{flex:1 0 100%;margin-top:0}
.mishu-worklist{width:min(100%,1040px)}
.mishu-empty-state{padding:20px 16px;border-radius:10px;background:${LAYER1};color:${MUTED}}
.mishu-empty-state strong{font-size:14px;color:${TEXT}}
.mishu-empty-state p{margin:4px 0 0;font-size:12px;color:${FAINT}}
.mishu-welcome{max-width:680px;margin:26px auto 0;padding:28px 30px;text-align:center;border:1px solid ${LINE};border-radius:16px;background:${LAYER1}}
.mishu-welcome-mark{display:grid;place-items:center;width:36px;height:36px;margin:0 auto 10px;border-radius:12px;background:${LAYER2};color:${ACCENT};font-size:20px}
.mishu-welcome h2{margin:0;font-size:18px;font-weight:600;color:${TEXT}}
.mishu-welcome>p{max-width:52ch;margin:8px auto 14px;color:${MUTED};font-size:13px}
.mishu-welcome .mishu-actions{justify-content:center}
.mishu-settings{display:flex;flex-direction:column;gap:8px;max-width:760px}
.mishu-panel{background:${LAYER1};border:1px solid transparent;border-radius:12px;padding:6px 10px}
.mishu-panel.open{border-color:${LINE}}
.mishu-panel .mishu-card-head{font-size:14px;padding:6px 4px}
.mishu-panel .mishu-card-body{padding:2px 6px 8px}
.mishu-panel h3{font-size:13px;font-weight:600;margin:14px 0 6px}
.mishu-panel .mishu-subhead{font-size:12px;font-weight:600;margin:10px 0 4px;color:${TEXT}}
.mishu-repo-list{max-height:260px;overflow:auto;border:1px solid ${LINE};border-radius:6px;padding:4px 8px;margin:4px 0 6px}
.mishu-repo-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;padding:3px 0;color:${TEXT};cursor:pointer}
.mishu-repo-row input{margin:0;cursor:pointer}
.mishu-repo-row.off{color:${MUTED}}
.mishu-repo-name{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.mishu-badge{font-size:11px;line-height:16px;color:${MUTED};border:1px solid ${LINE};border-radius:4px;padding:0 4px}
.mishu-badge.mishu-danger{border-color:currentColor}
.mishu-fold+.mishu-fold{margin-top:6px}
.mishu-fold .mishu-fold{background:${LAYER2}}
.mishu-card-aside{flex:0 0 auto;display:inline-flex;align-items:center;margin-left:auto}
.mishu-check-inline{margin:0}
.mishu-check-inline input{cursor:pointer}
.mishu-notify-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.mishu-notify-row input[type=time]{font:inherit;font-size:13px;color:${TEXT};background:${LAYER2};border:1px solid ${LINE_STRONG};border-radius:6px;padding:2px 6px}
.mishu-grid5{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;margin-bottom:8px}
.mishu-check{display:flex;align-items:center;gap:6px;font-size:13px;margin:4px 0 8px;color:${TEXT}}
.mishu-ok{padding:6px 10px;border-radius:8px;border:1px solid ${OK};color:${OK};font-size:12px}
.mishu-ai-wrap{display:inline-flex;align-items:center;gap:6px;vertical-align:middle;flex-wrap:wrap}
.mishu-ai{font:inherit;font-size:12px;font-weight:700;letter-spacing:.02em;color:#fff;border:0;border-radius:999px;padding:3px 11px;cursor:pointer;background:linear-gradient(120deg,#6d5dfc 0%,#c850c0 50%,#ff8a3d 100%);background-size:160% 100%;transition:background-position .3s,transform .1s}
.mishu-ai:hover{background-position:100% 0}
.mishu-ai:active{transform:scale(.97)}
.mishu-ai:disabled{opacity:.6;cursor:default}
.mishu-ai.compact{font-size:11px;padding:1px 8px;margin-left:4px}
.mishu-ai:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
.mishu-ai-note{font-size:11px;color:${MUTED}}
.mishu-mail{display:flex;flex-direction:column;gap:10px;max-width:1180px}
.mishu-mail-note{margin:0}
.mishu-mail-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.mishu-mail-bar select{font:inherit;font-size:13px;color:${TEXT};background:${LAYER2};border:1px solid ${LINE_STRONG};border-radius:6px;padding:3px 6px}
.mishu-mail-who{font-size:13px;color:${MUTED}}
.mishu-mail-search{flex:1 1 200px;min-width:140px;font:inherit;font-size:13px;color:${TEXT};background:${LAYER2};border:1px solid ${LINE_STRONG};border-radius:6px;padding:4px 8px}
.mishu-mail-body{display:grid;grid-template-columns:150px minmax(0,1fr) minmax(0,1.4fr);gap:10px;align-items:start}
.mishu-mail-folders{display:flex;flex-direction:column;gap:2px;min-width:0}
.mishu-mail-label{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:${FAINT};margin:6px 4px 2px}
.mishu-mail-folder{display:flex;justify-content:space-between;gap:6px;flex:1;min-width:0;font:inherit;font-size:13px;text-align:left;color:${MUTED};background:transparent;border:0;border-radius:6px;padding:4px 8px;cursor:pointer;overflow:hidden}
.mishu-mail-folder span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mishu-mail-folder small{color:${FAINT}}
.mishu-mail-folder:hover{background:${HOVER}}
.mishu-mail-folder.active{background:${LAYER2};color:${TEXT};font-weight:600}
.mishu-mail-folder-row{display:flex;align-items:center;gap:2px;border-radius:6px}
.mishu-mail-folder-row.active{background:${LAYER2}}
.mishu-mail-folder-tools{display:none;gap:2px;padding-right:4px}
.mishu-mail-folder-row:hover .mishu-mail-folder-tools{display:flex}
.mishu-mail-folder-tools button{font:inherit;font-size:11px;line-height:1;color:${FAINT};background:transparent;border:0;padding:3px 2px;cursor:pointer;border-radius:4px}
.mishu-mail-folder-tools button:hover{color:${TEXT};background:${HOVER}}
.mishu-mail-folder-form{display:flex;gap:4px;margin:2px 0}
.mishu-mail-folder-form input{flex:1;min-width:0;font:inherit;font-size:12px;color:${TEXT};background:${LAYER1};border:1px solid ${LINE};border-radius:6px;padding:3px 6px}
.mishu-mail-folder-new{font-size:12px;text-align:left;margin-top:2px}
.mishu-mail-draft{border:1px dashed ${LINE_STRONG};border-radius:8px;padding:4px 6px;margin:2px 0}
.mishu-mail-draft-title{display:block;width:100%;text-align:left;font:inherit;font-size:12px;color:${TEXT};background:transparent;border:0;padding:2px 0;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mishu-mail-draft-actions{display:flex;gap:4px;margin-top:2px}
.mishu-mail-draft-when{font-size:11px;color:${ACCENT};padding:1px 0}
.mishu-mail-draft-why{font-size:11px;color:${DANGER};padding:1px 0;overflow-wrap:anywhere}
.mishu-mail-list{display:flex;flex-direction:column;gap:2px;background:${LAYER1};border-radius:12px;padding:6px;min-height:120px}
.mishu-mail-line{display:flex;align-items:flex-start;gap:4px}
.mishu-mail-pick{margin:8px 0 0 2px;flex:none;accent-color:${ACCENT}}
.mishu-mail-selectbar{display:flex;align-items:center;gap:6px;padding:2px 6px 6px;font-size:12px;color:${MUTED};flex-wrap:wrap}
.mishu-mail-picked{margin-right:2px}
.mishu-mail-item{display:block;flex:1;min-width:0;text-align:left;font:inherit;color:${TEXT};background:transparent;border:0;border-radius:8px;padding:6px 8px;cursor:pointer}
.mishu-mail-item:hover{background:${HOVER}}
.mishu-mail-item.active{background:${LAYER2};outline:1px solid ${ACCENT}}
.mishu-mail-item.unread .mishu-mail-subject{font-weight:600}
.mishu-mail-item-top{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:${MUTED}}
.mishu-mail-from{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mishu-mail-date{flex:0 0 auto;color:${FAINT}}
.mishu-mail-subject{font-size:13px;margin-top:1px;word-break:break-word}
.mishu-mail-tag{margin-left:6px;font-size:11px}
.mishu-mail-more{align-self:center;margin:4px 0}
.mishu-mail-read{background:${LAYER1};border-radius:12px;padding:12px 14px;min-height:120px;min-width:0}
.mishu-mail-title{font-size:15px;font-weight:600;margin:0 0 6px;word-break:break-word}
.mishu-mail-meta{display:flex;flex-direction:column;gap:2px;font-size:12px;color:${MUTED};margin-bottom:8px;word-break:break-word}
.mishu-mail-move{font:inherit;font-size:12px;color:${TEXT};background:transparent;border:1px solid ${LINE_STRONG};border-radius:6px;padding:2px 6px}
.mishu-mail-attachments{margin:10px 0 0}
.mishu-mail-attachment{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;background:${LAYER2};border-radius:6px;padding:4px 8px;margin-bottom:4px;word-break:break-all}
.mishu-mail-text{white-space:pre-wrap;word-break:break-word;font:inherit;font-size:13px;line-height:1.6;margin:10px 0 0;padding-top:10px;border-top:1px solid ${LINE};max-height:52vh;overflow:auto}
@media (max-width:820px){.mishu-digest-row{grid-template-columns:auto 1fr auto}.mishu-digest-what{grid-column:1/-1;white-space:normal}.mishu-card-why{display:none}.mishu-title{gap:8px}.mishu-brand{margin-right:4px}.mishu-brand span{display:none}.mishu-main-nav{margin-left:0}.mishu-workspace-intro{flex-direction:column;gap:8px}.mishu-workspace-tools{width:100%;justify-content:space-between}.mishu-board-toolbar{gap:8px}.mishu-source-filter{margin-left:auto}.mishu-grid5{grid-template-columns:repeat(2,minmax(0,1fr))}.mishu-mail-body{grid-template-columns:1fr}.mishu-mail-folders{flex-direction:row;flex-wrap:wrap;align-items:center}}
.mishu-review{max-width:980px}
.mishu-review-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px}
.mishu-review-step{display:flex;align-items:center;gap:4px}
.mishu-review-step .mishu-btn{font-size:15px;line-height:1;padding:3px 8px}
.mishu-review-label{font-weight:600;min-width:10em;text-align:center}
.mishu-review-headline{font-size:15px;font-weight:600;margin:4px 0 14px}
.mishu-review-section{background:${LAYER1};border-radius:12px;padding:10px 14px 12px;margin-bottom:12px}
.mishu-review-section h2{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:600;margin:0 0 8px}
.mishu-review-count{font-size:11px;line-height:17px;padding:0 7px;border-radius:999px;border:1px solid ${DANGER};color:${DANGER};font-weight:400}
.mishu-review-stats{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-bottom:8px}
.mishu-review-stat{display:flex;flex-direction:column;gap:1px;background:${LAYER2};border-radius:8px;padding:8px 10px;min-width:0}
.mishu-review-stat b{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.2}
.mishu-review-stat span{font-size:12px;color:${MUTED}}
.mishu-review-stat small{font-size:11px;color:${FAINT}}
.mishu-review-stat.warn b{color:${WARN}}
.mishu-review-line{margin:4px 0;color:${MUTED}}
.mishu-review-line span{color:${TEXT};font-weight:600;margin-right:2px}
.mishu-review-group h3{font-size:13px;font-weight:600;color:${MUTED};margin:10px 0 4px}
.mishu-review-group:first-of-type h3{margin-top:2px}
.mishu-review-items{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.mishu-review-items li{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;padding:3px 0;border-bottom:1px solid ${LINE}}
.mishu-review-items li:last-child{border-bottom:0}
.mishu-review-name{font-weight:600}
.mishu-review-name a{color:inherit;text-decoration:none}
.mishu-review-name a:hover{text-decoration:underline}
.mishu-review-detail{color:${MUTED};min-width:0;overflow-wrap:anywhere}
.mishu-review-why{color:${FAINT};margin-left:auto;font-size:12px}
.mishu-review-items .mishu-btn{margin-left:auto}
.mishu-review-state{font-size:11px;line-height:17px;padding:0 6px;border-radius:999px;border:1px solid ${LINE_STRONG};color:${MUTED};margin-left:auto}
.mishu-review-state.on{border-color:${WARN};color:${WARN}}
.mishu-review-rules .mishu-btn{margin-left:0}
@media (max-width:720px){.mishu-review-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.mishu-review-label{min-width:0}.mishu-review-why{margin-left:0}}
@media (max-width:520px){.mishu-page{padding:14px 12px 24px}.mishu-main-nav{order:3;width:100%;margin-left:0}.mishu-tabs{flex:1}.mishu-tabs button{flex:1}.mishu-settings-nav{margin-left:auto}.mishu-title>.mishu-dsh-wrap{order:4;margin-left:0}.mishu-board-toolbar{align-items:stretch}.mishu-status-tabs{width:100%;justify-content:stretch}.mishu-status-tabs button{flex:1;justify-content:center;padding-inline:5px}.mishu-source-filter{margin-left:0}.mishu-source-filter select{max-width:none}.mishu-board-toolbar .mishu-add-toggle{margin-left:auto}.mishu-welcome{padding:22px 16px}.mishu-welcome .mishu-actions{flex-direction:column}.mishu-welcome .mishu-actions button{width:100%}}
`
