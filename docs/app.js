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
      meta: 'Claude Code',
      color: 'var(--svc-claude)',
      model: 'Claude Sonnet',
    },
    codex: {
      title: '料金表の整理とテスト',
      meta: 'Codex',
      color: 'var(--svc-codex)',
      model: 'GPT-5 Codex',
    },
    gemini: {
      title: 'スマホ幅の表示確認',
      meta: 'Gemini',
      color: 'var(--svc-gemini)',
      model: 'Gemini 2.5 Pro',
    },
  };

  const taskButtons = document.querySelectorAll('[data-task-select]');
  const taskViews = document.querySelectorAll('[data-task-view]');
  const workHeadTitle = document.getElementById('work-head-title');
  const workHeadMeta = document.getElementById('work-head-meta');
  const workHeadColor = document.getElementById('work-head-color');
  const workModelLabel = document.getElementById('work-model-label');
  const workModelColor = document.getElementById('work-model-color');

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
    if (workModelLabel) workModelLabel.textContent = info.model;
    if (workModelColor) workModelColor.style.background = info.color;
  }

  taskButtons.forEach((btn) => {
    btn.addEventListener('click', () => setTask(btn.dataset.taskSelect));
  });

  // PC作業グループの折りたたみ
  const pcWorkToggle = document.getElementById('pc-work-toggle');
  const pcTaskList = document.getElementById('pc-task-list');
  if (pcWorkToggle && pcTaskList) {
    pcWorkToggle.addEventListener('click', () => {
      const next = pcWorkToggle.getAttribute('aria-expanded') !== 'true';
      pcWorkToggle.setAttribute('aria-expanded', String(next));
      pcTaskList.hidden = !next;
    });
  }

  // 利用枠残量カードの控えめな更新ボタン
  const quotaRefreshBtn = document.getElementById('quota-refresh-btn');
  const quotaStatusNote = document.getElementById('quota-status-note');
  if (quotaRefreshBtn) {
    let quotaTimer = 0;
    quotaRefreshBtn.addEventListener('click', () => {
      quotaRefreshBtn.classList.remove('spinning');
      void quotaRefreshBtn.offsetWidth;
      quotaRefreshBtn.classList.add('spinning');
      if (quotaStatusNote) quotaStatusNote.textContent = 'たった今 更新しました';
      window.clearTimeout(quotaTimer);
      quotaTimer = window.setTimeout(() => {
        quotaRefreshBtn.classList.remove('spinning');
        if (quotaStatusNote) quotaStatusNote.textContent = '確認しても減りません';
      }, 2200);
    });
  }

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

  // 4.5 変更タブ下部：VS Code 風複数ターミナルの切り替え・追加
  const TERM_SESSIONS = {
    ps1: `<span class="term-dim">PS C:\\work\\product-site&gt;</span> npm test\n<span class="term-ok">PASS</span> tests/pricing.test.ts (14 tests)\n<span class="term-ok">PASS</span> tests/layout.test.ts (8 tests)\n<span class="term-dim">Tests: 22 passed, 0 failed  •  Elapsed 1.84s</span>`,
    ps2: `<span class="term-dim">PS C:\\work\\product-site&gt;</span> npm run dev\n<span class="term-ok">READY</span> Local preview running at http://localhost:4173/\n<span class="term-dim">watching src/components, src/styles ...</span>`,
  };
  const termOutputBody = document.getElementById('term-output-body');
  const termSessionList = document.getElementById('term-session-list');
  const termAddBtn = document.getElementById('term-add-btn');
  let extraTermCount = 2;

  function selectTerminal(id) {
    if (!termSessionList || !termOutputBody || !TERM_SESSIONS[id]) return;
    termSessionList.querySelectorAll('[data-term-id]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.termId === id));
    });
    termOutputBody.innerHTML = TERM_SESSIONS[id];
  }

  if (termSessionList) {
    termSessionList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-term-id]');
      if (btn) selectTerminal(btn.dataset.termId);
    });
  }

  if (termAddBtn && termSessionList) {
    termAddBtn.addEventListener('click', () => {
      if (extraTermCount >= 4) {
        selectTerminal(`ps${extraTermCount}`);
        return;
      }
      extraTermCount += 1;
      const id = `ps${extraTermCount}`;
      TERM_SESSIONS[id] = `<span class="term-dim">PS C:\\work\\product-site&gt;</span> git status --short\n M src/components/pricing.ts\n M src/styles/layout.css\n<span class="term-ok">??</span> tests/pricing.test.ts`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'term-item';
      btn.dataset.termId = id;
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = `<span class="term-prompt" aria-hidden="true">&gt;_</span><span>powershell</span><small>#${extraTermCount}</small>`;
      termSessionList.append(btn);
      selectTerminal(id);
    });
  }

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

  // 6. PC画面見本「スマホ」タブ：ペアリング番号の再発行デモ
  const PAIR_CODES = ['K7M2-9P4Q', 'R4N8-2V6T', 'H3W9-5C8M', 'F6Y2-8B4K'];
  let pairIndex = 0;
  const pcPairCode = document.getElementById('pc-pair-code');
  const pcReissueBtn = document.getElementById('pc-reissue-qr');
  if (pcReissueBtn && pcPairCode) {
    pcReissueBtn.addEventListener('click', () => {
      pairIndex = (pairIndex + 1) % PAIR_CODES.length;
      pcPairCode.textContent = PAIR_CODES[pairIndex];
    });
  }

  // 7. 独立「スマホ連携」セクション（#mobile）：実物準拠の画面遷移・モーダル・通知演出
  const mobileScreen = document.getElementById('mobile-screen');
  const mobileViewChat = document.getElementById('mobile-view-chat');
  const mobileViewList = document.getElementById('mobile-view-list');
  const mobileBackBtn = document.getElementById('mobile-back-btn');
  const mobileChatTitle = document.getElementById('mobile-chat-title');
  const mobileModelLabel = document.getElementById('mobile-model-label');
  const mobileModelColor = document.getElementById('mobile-model-color');
  const mobileChatFeeds = document.querySelectorAll('[data-mobile-chat]');
  const mobileTaskBtns = document.querySelectorAll('[data-mobile-task]');
  const mobilePinBtns = document.querySelectorAll('[data-mobile-pin]');
  const mobileWorkToggle = document.getElementById('mobile-work-toggle');
  const mobileTaskList = document.getElementById('mobile-task-list');
  const mobileJumpBtns = document.querySelectorAll('[data-mobile-jump]');
  const mobileRailWorkBtn = document.querySelector('[data-phone-rail="work"]');
  const mobileOpenSettingsBtn = document.getElementById('mobile-open-settings-btn');
  const mobileOpenFoldersBtn = document.getElementById('mobile-open-folders-btn');

  const mobileModalBackdrop = document.getElementById('mobile-modal-backdrop');
  const mobileDialogs = document.querySelectorAll('[data-mobile-dialog]');
  const mobileDialogCloseBtns = document.querySelectorAll('[data-mobile-dialog-close]');

  const mobileWaitbar = document.getElementById('mobile-waitbar');
  const mobileWaitbarText = document.getElementById('mobile-waitbar-text');
  const mobilePushBanner = document.getElementById('mobile-push-banner');
  const mobilePushBody = document.getElementById('mobile-push-body');
  const mobileNotifyPreviewBtn = document.getElementById('mobile-notify-preview-btn');
  const mobileApprovalCard = document.getElementById('mobile-approval-card');
  const mobileApprovalActs = document.getElementById('mobile-approval-acts');
  const mobileCodexStatus = document.getElementById('mobile-codex-status');
  const mobileLeadPulse = document.getElementById('mobile-lead-pulse');
  const mobileCodexPulse = document.getElementById('mobile-codex-pulse');

  const initialMobileActsHtml = mobileApprovalActs ? mobileApprovalActs.innerHTML : '';
  let mobileBaseView = 'chat';
  let mobileOpenDialogName = null;
  let activeMobileTask = 'lead';
  let mobileApprovalResult = 'waiting';
  let mobilePushTimer = 0;

  function syncMobileJumpHighlight() {
    const currentKey = mobileOpenDialogName || mobileBaseView;
    mobileJumpBtns.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mobileJump === currentKey));
    });
  }

  function syncMobileRailHighlight() {
    if (mobileRailWorkBtn) {
      mobileRailWorkBtn.setAttribute('aria-pressed', String(mobileOpenDialogName !== 'settings'));
    }
    if (mobileOpenSettingsBtn) {
      mobileOpenSettingsBtn.setAttribute('aria-pressed', String(mobileOpenDialogName === 'settings'));
    }
  }

  function setMobileBaseView(base) {
    mobileBaseView = base === 'list' ? 'list' : 'chat';
    if (mobileScreen) mobileScreen.dataset.mobileMode = mobileBaseView;
    if (mobileViewChat) mobileViewChat.hidden = mobileBaseView !== 'chat';
    if (mobileViewList) mobileViewList.hidden = mobileBaseView !== 'list';
    syncMobileJumpHighlight();
  }

  function closeMobileDialog() {
    mobileOpenDialogName = null;
    if (mobileModalBackdrop) mobileModalBackdrop.hidden = true;
    mobileDialogs.forEach((dlg) => {
      dlg.hidden = true;
    });
    syncMobileRailHighlight();
    syncMobileJumpHighlight();
  }

  function openMobileDialog(name) {
    mobileOpenDialogName = name;
    if (mobileModalBackdrop) mobileModalBackdrop.hidden = false;
    mobileDialogs.forEach((dlg) => {
      dlg.hidden = dlg.dataset.mobileDialog !== name;
    });
    syncMobileRailHighlight();
    syncMobileJumpHighlight();
  }

  function selectMobileTask(id, openChat) {
    const info = TASK_META[id];
    if (!info) return;
    activeMobileTask = id;
    if (mobileChatTitle) mobileChatTitle.textContent = info.title;
    if (mobileModelLabel) mobileModelLabel.textContent = info.model;
    if (mobileModelColor) mobileModelColor.style.background = info.color;
    mobileChatFeeds.forEach((feed) => {
      feed.hidden = feed.dataset.mobileChat !== id;
    });
    mobileTaskBtns.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mobileTask === id));
    });
    if (openChat) {
      closeMobileDialog();
      setMobileBaseView('chat');
    }
  }

  function showMobilePushToast(message, isDone) {
    if (!mobilePushBanner || !mobilePushBody) return;
    mobilePushBody.textContent = message;
    mobilePushBanner.classList.toggle('done-push', Boolean(isDone));
    mobilePushBanner.hidden = false;
    window.clearTimeout(mobilePushTimer);
    mobilePushTimer = window.setTimeout(() => {
      mobilePushBanner.hidden = true;
    }, 3200);
  }

  function previewMobilePush() {
    if (mobileApprovalResult === 'waiting') {
      showMobilePushToast('Orioで許可待ちがあります', false);
    } else if (mobileApprovalResult === 'approved') {
      showMobilePushToast('Orioで作業が終わりました', true);
    } else {
      showMobilePushToast('Orioのテスト通知です', false);
    }
  }

  if (mobilePushBanner) {
    mobilePushBanner.addEventListener('click', () => {
      window.clearTimeout(mobilePushTimer);
      mobilePushBanner.hidden = true;
      if (mobileApprovalResult === 'waiting') {
        openMobileDialog('approval');
      } else {
        closeMobileDialog();
        setMobileBaseView('chat');
      }
    });
  }

  if (mobileBackBtn) {
    mobileBackBtn.addEventListener('click', () => {
      closeMobileDialog();
      setMobileBaseView('list');
    });
  }

  mobileTaskBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectMobileTask(btn.dataset.mobileTask, true);
    });
  });

  mobilePinBtns.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const row = btn.closest('.m-task-row');
      if (!row) return;
      const next = !row.classList.contains('pinned');
      row.classList.toggle('pinned', next);
      btn.setAttribute('aria-pressed', String(next));
      btn.title = next ? 'ピン止めを外す' : '一番上にピン止め';
      btn.setAttribute('aria-label', btn.title);
    });
  });

  if (mobileWorkToggle && mobileTaskList) {
    mobileWorkToggle.addEventListener('click', () => {
      const next = mobileWorkToggle.getAttribute('aria-expanded') !== 'true';
      mobileWorkToggle.setAttribute('aria-expanded', String(next));
      mobileTaskList.hidden = !next;
    });
  }

  if (mobileWaitbar) {
    mobileWaitbar.addEventListener('click', () => openMobileDialog('approval'));
  }

  if (mobileOpenFoldersBtn) {
    mobileOpenFoldersBtn.addEventListener('click', () => openMobileDialog('folders'));
  }

  if (mobileOpenSettingsBtn) {
    mobileOpenSettingsBtn.addEventListener('click', () => openMobileDialog('settings'));
  }

  if (mobileRailWorkBtn) {
    mobileRailWorkBtn.addEventListener('click', () => {
      closeMobileDialog();
      setMobileBaseView('list');
    });
  }

  mobileDialogCloseBtns.forEach((btn) => {
    btn.addEventListener('click', closeMobileDialog);
  });

  if (mobileModalBackdrop) {
    mobileModalBackdrop.addEventListener('click', (e) => {
      if (e.target === mobileModalBackdrop) closeMobileDialog();
    });
  }

  // 右側の説明カード5枚から対応画面／ダイアログへ一発切替
  mobileJumpBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.mobileJump;
      if (target === 'chat') {
        closeMobileDialog();
        setMobileBaseView('chat');
      } else if (target === 'list') {
        closeMobileDialog();
        setMobileBaseView('list');
      } else if (target === 'approval') {
        setMobileBaseView('chat');
        openMobileDialog('approval');
      } else if (target === 'folders') {
        setMobileBaseView('list');
        openMobileDialog('folders');
      } else if (target === 'settings') {
        setMobileBaseView('list');
        openMobileDialog('settings');
        previewMobilePush();
      }
    });
  });

  // 通知トグル＆通知プレビュー（設定ダイアログ）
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

  if (mobileNotifyPreviewBtn) {
    mobileNotifyPreviewBtn.addEventListener('click', previewMobilePush);
  }

  // 許可待ち承認ダイアログの操作
  function bindMobileApprovalActions() {
    if (!mobileApprovalActs) return;
    mobileApprovalActs.querySelectorAll('[data-mobile-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.mobileAction;
        const approved = action !== 'no';
        const label =
          action === 'once'
            ? '許可しました（PC側でビルドを続行）'
            : action === 'session'
              ? '今回の作業中は許可しました'
              : '許可しませんでした（実行を中止）';

        mobileApprovalResult = approved ? 'approved' : 'declined';
        if (mobileApprovalCard) mobileApprovalCard.classList.add('resolved');
        if (mobileWaitbar) mobileWaitbar.hidden = true;
        if (mobileScreen) mobileScreen.classList.remove('has-waitbar');
        if (mobileCodexStatus) {
          mobileCodexStatus.textContent = approved ? '完了' : '停止中';
          mobileCodexStatus.className = approved ? 'status-run' : '';
        }
        if (mobileLeadPulse) {
          mobileLeadPulse.innerHTML = approved
            ? '<i class="dot"></i><span>Codex の完了報告を受け取りました</span>'
            : '<i class="dot"></i><span>Codex のコマンド実行を中止しました</span>';
        }
        if (mobileCodexPulse) {
          mobileCodexPulse.innerHTML = approved
            ? '<i class="dot"></i><span>公開前ビルドを完了しました</span>'
            : '<i class="dot"></i><span>コマンド実行を中止しました</span>';
        }

        mobileApprovalActs.innerHTML = `<span style="font-size:11px;color:var(--mute);flex:1">${label}</span><button type="button" class="btn-sub" id="mobile-approval-reset">元に戻す</button>`;
        const resetBtn = document.getElementById('mobile-approval-reset');
        if (resetBtn) {
          resetBtn.addEventListener('click', () => {
            mobileApprovalResult = 'waiting';
            if (mobileApprovalCard) mobileApprovalCard.classList.remove('resolved');
            if (mobileWaitbar) mobileWaitbar.hidden = false;
            if (mobileWaitbarText) mobileWaitbarText.textContent = '許可待ち 1件';
            if (mobileScreen) mobileScreen.classList.add('has-waitbar');
            if (mobileCodexStatus) {
              mobileCodexStatus.textContent = '許可待ち';
              mobileCodexStatus.className = 'status-wait';
            }
            if (mobileLeadPulse) {
              mobileLeadPulse.innerHTML = '<i class="dot"></i><span>Codex からの完了報告を待っています…</span>';
            }
            if (mobileCodexPulse) {
              mobileCodexPulse.innerHTML = '<i class="dot"></i><span>コマンド実行の許可を待っています…</span>';
            }
            mobileApprovalActs.innerHTML = initialMobileActsHtml;
            bindMobileApprovalActions();
          });
        }

        if (approved) showMobilePushToast('Orioで作業が終わりました', true);
      });
    });
  }

  bindMobileApprovalActions();

  // 会話画面下部入力欄の送信デモ
  const mobileComposerForm = document.getElementById('mobile-composer-form');
  const mobileComposerInput = document.getElementById('mobile-composer-input');
  const mobileSend = mobileComposerForm?.querySelector('button[type="submit"]');
  if (mobileComposerForm && mobileComposerInput && mobileSend) {
    function updateMobileSend() {
      mobileSend.disabled = !mobileComposerInput.value.trim();
    }

    mobileComposerInput.addEventListener('input', updateMobileSend);
    updateMobileSend();
    mobileComposerForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = mobileComposerInput.value.trim();
      if (!text) return;
      const activeFeed = document.querySelector(`[data-mobile-chat="${CSS.escape(activeMobileTask)}"]`);
      if (activeFeed) {
        const bubble = document.createElement('div');
        bubble.className = 'm-msg-me';
        bubble.textContent = text;
        activeFeed.append(bubble);
        activeFeed.scrollTop = activeFeed.scrollHeight;
      }
      mobileComposerInput.value = '';
      updateMobileSend();
    });
  }

  // スマホモック：PCフォルダーの選択・新規作成ダイアログ
  const mobileFolderList = document.getElementById('mobile-folder-list');
  const mobileFolderNote = document.getElementById('mobile-folder-note');
  const mobileFolderCreateBtn = document.getElementById('mobile-folder-create-btn');
  const mobileFolderOpenBtn = document.getElementById('mobile-folder-open-btn');
  const mobileNewFolderForm = document.getElementById('mobile-new-folder-form');
  const mobileNewFolderInput = document.getElementById('mobile-new-folder-input');
  const mobileFolderNameEl = document.getElementById('mobile-folder-name');
  let selectedFolder = 'product-site';

  function selectMobileFolder(name) {
    selectedFolder = name;
    if (mobileFolderList) {
      mobileFolderList.querySelectorAll('[data-mobile-folder]').forEach((row) => {
        row.setAttribute('aria-pressed', String(row.dataset.mobileFolder === name));
      });
    }
    if (mobileFolderNote) {
      mobileFolderNote.textContent = `選択中：C:\\work\\${name}`;
    }
  }

  if (mobileFolderList) {
    mobileFolderList.addEventListener('click', (e) => {
      const row = e.target.closest('[data-mobile-folder]');
      if (row) selectMobileFolder(row.dataset.mobileFolder);
    });
  }

  if (mobileFolderCreateBtn && mobileNewFolderForm && mobileNewFolderInput) {
    mobileFolderCreateBtn.addEventListener('click', () => {
      mobileNewFolderForm.hidden = !mobileNewFolderForm.hidden;
      if (!mobileNewFolderForm.hidden) mobileNewFolderInput.focus();
    });

    mobileNewFolderForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = mobileNewFolderInput.value.trim().replace(/[\\/:*?"<>|]/g, '');
      const folderName = raw || 'new-project';
      if (mobileFolderList && !mobileFolderList.querySelector(`[data-mobile-folder="${CSS.escape(folderName)}"]`)) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'mobile-folder-row';
        row.dataset.mobileFolder = folderName;
        row.setAttribute('aria-pressed', 'false');
        row.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h6l2 2h10v11H3z"/></svg><span></span><svg class="i chev-r" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
        const span = row.querySelector('span');
        if (span) span.textContent = folderName;
        mobileFolderList.prepend(row);
      }
      selectMobileFolder(folderName);
      if (mobileFolderNote) mobileFolderNote.textContent = `作成して選択：C:\\work\\${folderName}`;
      mobileNewFolderInput.value = '';
      mobileNewFolderForm.hidden = true;
    });
  }

  if (mobileFolderOpenBtn) {
    mobileFolderOpenBtn.addEventListener('click', () => {
      if (mobileFolderNameEl) mobileFolderNameEl.textContent = selectedFolder;
      closeMobileDialog();
      setMobileBaseView('list');
    });
  }

  // 初期状態：会話画面を主役表示
  selectMobileTask('lead', false);
  setMobileBaseView('chat');
  syncMobileRailHighlight();

  // 8. PC画面見本（#preview）：スマホ・狭幅での「全体表示（自動縮小）」／「拡大して操作（等倍横スクロール）」切替
  const WIN_BASE_WIDTH = 1040;
  const winStage = document.getElementById('win-stage');
  const winViewport = document.getElementById('win-viewport');
  const pcWindow = document.getElementById('pc-app-window');
  const winFitOverlay = document.getElementById('win-fit-overlay');
  const winModeHintText = document.getElementById('win-mode-hint-text');
  const winModeButtons = document.querySelectorAll('[data-win-mode-btn]');
  const compactMediaQuery = window.matchMedia ? window.matchMedia('(max-width: 900px)') : null;

  if (winStage && winViewport && pcWindow) {
    let winMode = 'fit';
    let layoutRafId = 0;

    function isCompactViewport() {
      return compactMediaQuery ? compactMediaQuery.matches : window.innerWidth <= 900;
    }

    function syncWinModeControls() {
      winStage.dataset.winMode = winMode;
      winModeButtons.forEach((btn) => {
        const key = btn.dataset.winModeBtn;
        const active = key === winMode;
        btn.setAttribute('aria-pressed', String(active));
        if (key === 'fit') {
          btn.textContent = winMode === 'scroll' ? '全体表示に戻す' : '全体表示';
        }
      });
      if (winModeHintText) {
        winModeHintText.textContent =
          winMode === 'scroll' ? '横にスワイプして操作できます' : '縮小して全体を表示中';
      }
    }

    function updatePcWindowLayout() {
      layoutRafId = 0;
      const compact = isCompactViewport();

      if (!compact) {
        winStage.classList.remove('is-ready');
        if (pcWindow.style.transform) pcWindow.style.transform = '';
        pcWindow.style.removeProperty('--win-scale');
        if (winViewport.style.height) winViewport.style.height = '';
        if (winViewport.scrollLeft !== 0) winViewport.scrollLeft = 0;
        if (winFitOverlay) winFitOverlay.hidden = true;
        return;
      }

      winStage.classList.add('is-ready');
      syncWinModeControls();

      if (winMode === 'fit') {
        if (winViewport.scrollLeft !== 0) winViewport.scrollLeft = 0;
        const containerWidth = winViewport.clientWidth;
        if (containerWidth <= 0) return;

        const baseWidth = pcWindow.offsetWidth || WIN_BASE_WIDTH;
        const scale = Math.min(1, containerWidth / baseWidth);
        const nextTransform = `scale(${scale})`;
        const nextScaleVar = String(scale);
        if (pcWindow.style.transform !== nextTransform) {
          pcWindow.style.transform = nextTransform;
        }
        if (pcWindow.style.getPropertyValue('--win-scale') !== nextScaleVar) {
          pcWindow.style.setProperty('--win-scale', nextScaleVar);
        }

        const nextHeight = `${Math.ceil(pcWindow.offsetHeight * scale)}px`;
        if (winViewport.style.height !== nextHeight) {
          winViewport.style.height = nextHeight;
        }
        if (winFitOverlay) winFitOverlay.hidden = false;
      } else {
        if (pcWindow.style.transform) pcWindow.style.transform = '';
        pcWindow.style.removeProperty('--win-scale');
        if (winViewport.style.height) winViewport.style.height = '';
        if (winFitOverlay) winFitOverlay.hidden = true;
      }
    }

    function schedulePcWindowLayout() {
      if (layoutRafId) return;
      layoutRafId = window.requestAnimationFrame(updatePcWindowLayout);
    }

    function setWinMode(nextMode) {
      const normalized = nextMode === 'scroll' ? 'scroll' : 'fit';
      if (winMode === normalized && winStage.classList.contains('is-ready')) {
        updatePcWindowLayout();
        return;
      }
      winMode = normalized;
      updatePcWindowLayout();
    }

    winModeButtons.forEach((btn) => {
      btn.addEventListener('click', () => setWinMode(btn.dataset.winModeBtn));
    });

    if (winFitOverlay) {
      winFitOverlay.addEventListener('click', () => setWinMode('scroll'));
    }

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(schedulePcWindowLayout);
      observer.observe(winViewport);
      observer.observe(pcWindow);
    }

    if (compactMediaQuery) {
      if (typeof compactMediaQuery.addEventListener === 'function') {
        compactMediaQuery.addEventListener('change', updatePcWindowLayout);
      } else if (typeof compactMediaQuery.addListener === 'function') {
        compactMediaQuery.addListener(updatePcWindowLayout);
      }
    }

    window.addEventListener('resize', schedulePcWindowLayout);
    window.addEventListener('load', schedulePcWindowLayout);
    pcWindow.addEventListener('toggle', schedulePcWindowLayout, true);
    pcWindow.addEventListener('click', schedulePcWindowLayout);

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(schedulePcWindowLayout);
    }

    updatePcWindowLayout();
  }
})();
