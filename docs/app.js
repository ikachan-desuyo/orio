(() => {
  'use strict';

  const root = document.documentElement;
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  // 1. 和色パレット切り替え（初期：深緑と鳥の子）
  const PALETTE_THEME_COLOR = {
    budou: '#181216',
    shinryoku: '#141e1d',
    miru: '#181813',
  };

  const paletteButtons = document.querySelectorAll('[data-palette]');
  function setPalette(name) {
    if (!PALETTE_THEME_COLOR[name]) return;
    root.setAttribute('data-p', name);
    if (themeMeta) themeMeta.setAttribute('content', PALETTE_THEME_COLOR[name]);
    paletteButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.palette === name));
    });
  }

  paletteButtons.forEach((btn) => {
    btn.addEventListener('click', () => setPalette(btn.dataset.palette));
  });

  // 2. 画面見本：左アイコンバーのタブ切り替え
  const tabButtons = document.querySelectorAll('[data-tab]');
  const sidePanels = document.querySelectorAll('[data-side-panel]');
  const mainPanels = document.querySelectorAll('[data-main-panel]');

  function setTab(name) {
    tabButtons.forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === name));
    });
    sidePanels.forEach((panel) => {
      panel.hidden = panel.dataset.sidePanel !== name;
    });
    mainPanels.forEach((panel) => {
      panel.hidden = panel.dataset.mainPanel !== name;
    });
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  });

  // 3. 作業タブ：タスク一覧の切り替え
  const TASK_META = {
    lead: {
      title: '全体進行と確認',
      meta: 'Claude Code ・ 計画を確認',
      color: 'var(--svc-claude)',
    },
    codex: {
      title: '料金表の整理とテスト',
      meta: 'Codex ・ すぐ始める',
      color: 'var(--svc-codex)',
    },
    gemini: {
      title: 'スマホ幅の表示確認',
      meta: 'Gemini ・ 計画を確認（調査のみ）',
      color: 'var(--svc-gemini)',
    },
  };

  const taskButtons = document.querySelectorAll('[data-task-select]');
  const taskViews = document.querySelectorAll('[data-task-view]');
  const workHeadTitle = document.getElementById('work-head-title');
  const workHeadMeta = document.getElementById('work-head-meta');
  const workHeadColor = document.getElementById('work-head-color');

  function setTask(id) {
    const info = TASK_META[id];
    if (!info) return;
    taskButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.taskSelect === id));
    });
    taskViews.forEach((view) => {
      view.hidden = view.dataset.taskView !== id;
    });
    if (workHeadTitle) workHeadTitle.textContent = info.title;
    if (workHeadMeta) workHeadMeta.textContent = info.meta;
    if (workHeadColor) workHeadColor.style.background = info.color;
  }

  taskButtons.forEach((btn) => {
    btn.addEventListener('click', () => setTask(btn.dataset.taskSelect));
  });

  // コマンド実行の英語経過時間ライブ更新（Orio本体の formatElapsed に準拠）
  function formatElapsed(totalSeconds) {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor(totalSeconds / 60) % 60;
    const seconds = totalSeconds % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (hours) return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
    if (minutes) return `${minutes}m ${pad(seconds)}s`;
    return `${seconds}s`;
  }

  const liveTimers = document.querySelectorAll('[data-live-timer]');
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (liveTimers.length && !reduceMotion) {
    let offset = 0;
    window.setInterval(() => {
      offset += 1;
      liveTimers.forEach((el) => {
        const base = Number(el.dataset.liveTimer || '0');
        el.textContent = `Running ${formatElapsed(base + offset)}`;
      });
    }, 1000);
  }

  // 4. 変更タブ：ファイル選択とカラー差分表示
  const DIFF_FILES = {
    pricing: {
      path: 'src/components/pricing.ts',
      ins: '+6',
      del: '-3',
      lines: [
        { ln: '12', type: 'ctx', text: 'export interface PlanOption {' },
        { ln: '13', type: 'ctx', text: '  id: string;' },
        { ln: '14', type: 'del', text: '  priceLabel: string;' },
        { ln: '14', type: 'add', text: '  monthlyYen: number;' },
        { ln: '15', type: 'add', text: '  yearlyDiscountRate?: number;' },
        { ln: '16', type: 'ctx', text: '}' },
        { ln: '17', type: 'ctx', text: '' },
        { ln: '18', type: 'ctx', text: 'export function formatPlanPrice(plan: PlanOption): string {' },
        { ln: '19', type: 'del', text: '  return plan.priceLabel.trim();' },
        { ln: '20', type: 'del', text: '}' },
        { ln: '19', type: 'add', text: '  const rate = plan.yearlyDiscountRate ?? 0;' },
        { ln: '20', type: 'add', text: '  const amount = Math.round(plan.monthlyYen * (1 - rate));' },
        { ln: '21', type: 'add', text: '  return `¥${amount.toLocaleString("ja-JP")} / 月`;' },
        { ln: '22', type: 'add', text: '}' },
      ],
    },
    layout: {
      path: 'src/styles/layout.css',
      ins: '+3',
      del: '-2',
      lines: [
        { ln: '39', type: 'ctx', text: '.comparison-table {' },
        { ln: '40', type: 'ctx', text: '  width: 100%;' },
        { ln: '41', type: 'del', text: '  min-width: 480px;' },
        { ln: '42', type: 'del', text: '  table-layout: fixed;' },
        { ln: '41', type: 'add', text: '  max-width: 100%;' },
        { ln: '42', type: 'add', text: '  border-collapse: collapse;' },
        { ln: '43', type: 'add', text: '  overflow-wrap: anywhere;' },
        { ln: '44', type: 'ctx', text: '}' },
      ],
    },
    test: {
      path: 'tests/pricing.test.ts',
      ins: '+9',
      del: '-0',
      lines: [
        { ln: '1', type: 'add', text: 'import assert from "node:assert/strict";' },
        { ln: '2', type: 'add', text: 'import { test } from "node:test";' },
        { ln: '3', type: 'add', text: 'import { formatPlanPrice } from "../src/components/pricing.ts";' },
        { ln: '4', type: 'add', text: '' },
        { ln: '5', type: 'add', text: 'test("年額割引を含めて月額表記を整える", () => {' },
        { ln: '6', type: 'add', text: '  const label = formatPlanPrice({ id: "std", monthlyYen: 1200, yearlyDiscountRate: 0.2 });' },
        { ln: '7', type: 'add', text: '  assert.equal(label, "¥960 / 月");' },
        { ln: '8', type: 'add', text: '});' },
      ],
    },
    legacy: {
      path: 'src/components/legacy-banner.ts',
      ins: '+0',
      del: '-6',
      lines: [
        { ln: '1', type: 'del', text: 'export function renderLegacyBanner(): string {' },
        { ln: '2', type: 'del', text: '  return `<div class="old-notice">旧バージョンのご案内</div>`;' },
        { ln: '3', type: 'del', text: '}' },
        { ln: '4', type: 'del', text: '' },
        { ln: '5', type: 'del', text: '// 2026年春の刷新に伴い廃止' },
      ],
    },
  };

  const diffButtons = document.querySelectorAll('[data-diff-file]');
  const diffPathEl = document.getElementById('diff-file-path');
  const diffStatsEl = document.getElementById('diff-file-stats');
  const diffBodyEl = document.getElementById('diff-code-body');
  const diffModeButtons = document.querySelectorAll('[data-diff-mode]');
  const diffColsBar = document.getElementById('diff-cols-bar');

  function renderDiff(key) {
    const file = DIFF_FILES[key];
    if (!file || !diffBodyEl) return;
    diffButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.diffFile === key));
    });
    if (diffPathEl) diffPathEl.textContent = file.path;
    if (diffStatsEl) {
      diffStatsEl.innerHTML = `<span class="ins">${file.ins}</span><span class="del">${file.del}</span>`;
    }
    diffBodyEl.innerHTML = '';
    file.lines.forEach((line) => {
      const row = document.createElement('div');
      row.className = `diff-line${line.type === 'ctx' ? '' : ` ${line.type}`}`;
      const ln = document.createElement('span');
      ln.className = 'ln';
      ln.textContent = line.ln;
      const sg = document.createElement('span');
      sg.className = 'sg';
      sg.textContent = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
      const code = document.createElement('span');
      code.textContent = line.text;
      row.append(ln, sg, code);
      diffBodyEl.append(row);
    });
  }

  diffButtons.forEach((btn) => {
    btn.addEventListener('click', () => renderDiff(btn.dataset.diffFile));
  });

  diffModeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.diffMode;
      diffModeButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.diffMode === mode)));
      if (diffColsBar) diffColsBar.hidden = mode === 'inline';
    });
  });

  renderDiff('pricing');

  // 5. 画像タブ：比率プリセット・サムネイル・見本SVGアート切り替え
  const ARTWORKS = [
    {
      name: 'generated_images/dusk_tearoom_01.png',
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 380" role="img" aria-label="夕暮れの和室のイメージ見本">
        <defs>
          <linearGradient id="sky1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#17272c"/><stop offset="55%" stop-color="#2c4445"/><stop offset="100%" stop-color="#8b6d55"/></linearGradient>
          <radialGradient id="lamp1" cx="0.72" cy="0.56" r="0.34"><stop offset="0%" stop-color="#f7dfaa" stop-opacity="0.95"/><stop offset="45%" stop-color="#d89b5d" stop-opacity="0.35"/><stop offset="100%" stop-color="#1b1a19" stop-opacity="0"/></radialGradient>
        </defs>
        <rect width="640" height="380" fill="url(#sky1)"/>
        <path d="M0 245 Q130 205 260 232 T540 218 L640 230 L640 380 L0 380Z" fill="#172423"/>
        <rect x="0" y="255" width="640" height="125" fill="#1b1817"/>
        <rect x="40" y="34" width="290" height="215" fill="none" stroke="#181514" stroke-width="14"/>
        <g stroke="#181514" stroke-width="4" opacity="0.85">
          <line x1="136" y1="34" x2="136" y2="249"/><line x1="234" y1="34" x2="234" y2="249"/>
          <line x1="40" y1="106" x2="330" y2="106"/><line x1="40" y1="178" x2="330" y2="178"/>
        </g>
        <rect width="640" height="380" fill="url(#lamp1)"/>
        <rect x="444" y="176" width="40" height="68" rx="4" fill="#f2d79d" opacity="0.9"/>
        <rect x="440" y="170" width="48" height="8" rx="2" fill="#2c221d"/>
        <rect x="440" y="244" width="48" height="8" rx="2" fill="#2c221d"/>
        <rect x="370" y="282" width="180" height="14" rx="3" fill="#2b211c"/>
        <circle cx="426" cy="272" r="10" fill="#6b8e7e"/>
      </svg>`,
    },
    {
      name: 'generated_images/mist_lake_02.png',
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 380" role="img" aria-label="朝霧の湖畔のイメージ見本">
        <defs>
          <linearGradient id="sky2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#132325"/><stop offset="60%" stop-color="#294847"/><stop offset="100%" stop-color="#d8c39b"/></linearGradient>
        </defs>
        <rect width="640" height="380" fill="url(#sky2)"/>
        <circle cx="485" cy="108" r="34" fill="#f3dfb6" opacity="0.88"/>
        <path d="M0 220 L110 140 L235 198 L370 118 L510 194 L640 154 L640 245 L0 245Z" fill="#1b3332" opacity="0.85"/>
        <path d="M0 240 Q180 204 350 234 T640 218 L640 265 L0 265Z" fill="#132625"/>
        <rect x="0" y="252" width="640" height="128" fill="#101f20"/>
        <g stroke="#e7d2a8" stroke-opacity="0.28" stroke-width="2">
          <line x1="410" y1="278" x2="555" y2="278"/><line x1="435" y1="296" x2="532" y2="296"/>
          <line x1="452" y1="316" x2="518" y2="316"/><line x1="80" y1="304" x2="220" y2="304"/>
        </g>
      </svg>`,
    },
    {
      name: 'generated_images/night_garden_03.png',
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 380" role="img" aria-label="月夜の庭園のイメージ見本">
        <defs>
          <linearGradient id="sky3" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1c1420"/><stop offset="65%" stop-color="#342333"/><stop offset="100%" stop-color="#533944"/></linearGradient>
        </defs>
        <rect width="640" height="380" fill="url(#sky3)"/>
        <circle cx="152" cy="94" r="30" fill="#f3e5c7" opacity="0.9"/>
        <path d="M0 268 Q170 232 320 262 T640 248 L640 380 L0 380Z" fill="#1b151a"/>
        <path d="M295 270 Q380 218 480 245 Q555 215 640 238 L640 380 L295 380Z" fill="#251c22"/>
        <path d="M0 326 Q200 296 365 322 T640 310" fill="none" stroke="#c8db7c" stroke-opacity="0.32" stroke-width="3"/>
        <path d="M475 268 L475 186 M475 218 L525 192 M475 204 L434 184" stroke="#151014" stroke-width="7" stroke-linecap="round"/>
        <circle cx="436" cy="176" r="24" fill="#c8db7c" opacity="0.22"/>
        <circle cx="524" cy="186" r="28" fill="#f08fb0" opacity="0.24"/>
      </svg>`,
    },
  ];

  let activeArt = 0;
  const drawWidth = document.getElementById('draw-width');
  const drawHeight = document.getElementById('draw-height');
  const drawStage = document.getElementById('draw-preview-stage');
  const drawName = document.getElementById('draw-preview-name');
  const drawDim = document.getElementById('draw-preview-dim');
  const drawToolParams = document.getElementById('draw-tool-params');
  const presetButtons = document.querySelectorAll('[data-draw-preset]');
  const thumbButtons = document.querySelectorAll('[data-art]');
  const generateBtn = document.getElementById('draw-generate-btn');

  function updateDrawMeta() {
    const w = drawWidth ? drawWidth.value : '1216';
    const h = drawHeight ? drawHeight.value : '832';
    if (drawDim) drawDim.textContent = `${w} × ${h} ・ ComfyUI`;
    if (drawToolParams) drawToolParams.textContent = `engine: comfy ・ ${w}×${h} ・ dpmpp_2m / sgm_uniform ・ steps 24`;
  }

  function scopeSvgIds(svg, prefix) {
    return svg
      .replace(/id="([^"]+)"/g, `id="${prefix}-$1"`)
      .replace(/url\(#([^)]+)\)/g, `url(#${prefix}-$1)`);
  }

  function renderArt(index) {
    activeArt = ((index % ARTWORKS.length) + ARTWORKS.length) % ARTWORKS.length;
    const item = ARTWORKS[activeArt];
    if (drawStage) drawStage.innerHTML = scopeSvgIds(item.svg, 'stage');
    if (drawName) drawName.textContent = item.name;
    thumbButtons.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.art) === activeArt));
    });
    updateDrawMeta();
  }

  thumbButtons.forEach((btn) => {
    const idx = Number(btn.dataset.art);
    if (ARTWORKS[idx]) btn.innerHTML = scopeSvgIds(ARTWORKS[idx].svg, `thumb${idx}`);
    btn.addEventListener('click', () => renderArt(idx));
  });

  presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      presetButtons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      if (drawWidth) drawWidth.value = btn.dataset.w || '1024';
      if (drawHeight) drawHeight.value = btn.dataset.h || '1024';
      updateDrawMeta();
    });
  });

  if (drawWidth) drawWidth.addEventListener('input', updateDrawMeta);
  if (drawHeight) drawHeight.addEventListener('input', updateDrawMeta);
  if (generateBtn) generateBtn.addEventListener('click', () => renderArt(activeArt + 1));

  renderArt(0);

  // 6. スマホタブ：通知トグル & 許可待ちカードのインタラクティブ操作
  const phoneToggles = document.querySelectorAll('[data-phone-toggle]');
  phoneToggles.forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(next));
      const pill = btn.querySelector('.toggle-pill');
      if (pill) {
        pill.textContent = next ? 'オン' : 'オフ';
        pill.classList.toggle('off', !next);
      }
    });
  });

  const approvalCard = document.getElementById('phone-approval-card');
  const approvalActs = document.getElementById('phone-approval-acts');
  const waitbar = document.getElementById('phone-waitbar');
  const waitbarText = document.getElementById('phone-waitbar-text');
  const initialActsHtml = approvalActs ? approvalActs.innerHTML : '';

  function bindPhoneActions() {
    if (!approvalActs) return;
    approvalActs.querySelectorAll('[data-phone-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.phoneAction;
        const label =
          action === 'once'
            ? '今回だけ許可しました（PC側で続行します）'
            : action === 'session'
              ? 'この会話で許可しました'
              : '実行を拒否しました';

        if (approvalCard) approvalCard.classList.add('resolved');
        if (waitbar) waitbar.hidden = true;
        approvalActs.innerHTML = `<span style="font-size:12px;color:var(--mute);flex:1">${label}</span><button type="button" class="btn-sub" id="phone-reset-btn">戻す</button>`;
        const resetBtn = document.getElementById('phone-reset-btn');
        if (resetBtn) {
          resetBtn.addEventListener('click', () => {
            if (approvalCard) approvalCard.classList.remove('resolved');
            if (waitbar) waitbar.hidden = false;
            if (waitbarText) waitbarText.textContent = '許可待ち 1件';
            approvalActs.innerHTML = initialActsHtml;
            bindPhoneActions();
          });
        }
      });
    });
  }

  bindPhoneActions();
})();
