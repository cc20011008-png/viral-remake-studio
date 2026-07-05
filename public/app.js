let currentVideo = null;
let currentAnalysis = null;

const $ = (id) => document.getElementById(id);
const setProgress = (text) => $('progress').textContent = text;

async function init() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data.model && [...$('modelSelect').options].some((option) => option.value === data.model)) {
      $('modelSelect').value = data.model;
    }
    $('health').textContent = `服务正常 · 默认 ${data.model}`;
  } catch {
    $('health').textContent = '服务未启动';
  }

  const videoId = new URLSearchParams(location.search).get('video_id');
  if (videoId) {
    await loadExistingResult(videoId).catch(showError);
  }
}

async function loadExistingResult(videoId) {
  setProgress(`正在加载已有分析结果：${videoId}`);
  const res = await fetch(`/api/videos/${videoId}/result`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '加载已有分析失败');
  currentVideo = { video_id: data.video_id, video_url: data.video_url, info: data.info };
  currentAnalysis = data.analysis;
  mergePresetVariations(currentAnalysis, data.variations);
  $('videoPreview').src = data.video_url;
  renderVideoMeta(data.info);
  setupRangeInputs(data.info);
  renderAnalysis(currentAnalysis);
  $('resultSection').hidden = false;
  $('analyzeBtn').disabled = false;
  setProgress('已加载分析结果');
}

async function loadDemoCase() {
  setProgress('正在加载案例展示...');
  const res = await fetch('/demo/case.json');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '加载案例失败');
  currentVideo = { video_id: data.video_id, video_url: data.video_url, info: data.info, isDemo: true };
  currentAnalysis = data.analysis;
  mergePresetVariations(currentAnalysis, data.variations);
  $('videoPreview').src = data.video_url;
  renderVideoMeta(data.info);
  setupRangeInputs(data.info);
  renderAnalysis(currentAnalysis);
  $('resultSection').hidden = false;
  $('analyzeBtn').disabled = true;
  setProgress('已加载案例展示');
}

function renderVideoMeta(info) {
  $('videoMeta').innerHTML = info ? `时长：${info.duration_sec}s<br>尺寸：${info.width}×${info.height}<br>比例：${info.display_aspect_ratio || info.aspect_ratio}` : '暂无视频';
}

function setupRangeInputs(info) {
  const duration = Number(info?.duration_sec || 0);
  $('rangePanel').hidden = false;
  $('startSec').value = 0;
  $('endSec').value = duration ? duration.toFixed(1) : 30;
  $('startSec').max = duration || '';
  $('endSec').max = duration || '';
}

function getRangePayload() {
  const start = Number($('startSec').value || 0);
  const end = Number($('endSec').value || 0);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new Error('请选择有效的分析时间段，结束秒数必须大于开始秒数');
  }
  return { start_sec: start, end_sec: end };
}

function getSelectedModel() {
  return $('modelSelect').value || 'ark-doubao-vision';
}

function getSelectedModelLabel() {
  const select = $('modelSelect');
  return select.options[select.selectedIndex]?.textContent || getSelectedModel();
}

async function uploadFile(file) {
  const form = new FormData();
  form.append('video', file);
  setProgress('上传中...');
  const res = await fetch('/api/videos/upload', { method: 'POST', body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '上传失败');
  currentVideo = data;
  currentAnalysis = null;
  $('resultSection').hidden = true;
  $('videoPreview').src = data.video_url;
  renderVideoMeta(data.info);
  setupRangeInputs(data.info);
  $('analyzeBtn').disabled = false;
  setProgress('上传完成，可以开始解析');
}

async function uploadUrl() {
  const url = $('urlInput').value.trim();
  if (!url) return alert('请先粘贴视频链接');
  setProgress('下载视频中...');
  const res = await fetch('/api/videos/upload-url', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '链接上传失败');
  currentVideo = data;
  currentAnalysis = null;
  $('resultSection').hidden = true;
  $('videoPreview').src = data.video_url;
  renderVideoMeta(data.info);
  setupRangeInputs(data.info);
  $('analyzeBtn').disabled = false;
  setProgress('链接上传完成，可以开始解析');
}

async function analyze() {
  if (!currentVideo) return;
  const range = getRangePayload();
  $('analyzeBtn').disabled = true;
  const model = getSelectedModel();
  setProgress(`正在用 ${getSelectedModelLabel()} 解析 ${range.start_sec}s-${range.end_sec}s，裁剪视频并调用火山方舟中...`);
  const res = await fetch(`/api/videos/${currentVideo.video_id}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...range, model })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '解析失败');
  currentAnalysis = data.analysis;
  renderAnalysis(currentAnalysis);
  $('resultSection').hidden = false;
  setProgress('解析完成，正在自动推导爆款裂变...');
  const generated = await generateVariations({ auto: true });
  setProgress(generated ? '解析完成，爆款裂变已生成' : '解析完成，裂变自动生成失败，可稍后重试');
  $('analyzeBtn').disabled = false;
}

function renderAnalysis(a) {
  renderOverview(a);
  renderSegments(a);
  renderPrompt(a);
  renderJson(a);
  renderVariationPlaceholder();
}

function renderOverview(a) {
  const vi = a.ad_info?.video_info || {};
  const pi = a.ad_info?.product_info || {};
  const os = a.audiovisual_content?.overall_summary || {};
  $('overview').innerHTML = `
    <div class="kpi">
      ${kpi('视频主题', a.video_theme || 'unknown')}
      ${kpi('内容类型', vi.content_type || 'unknown')}
      ${kpi('商品', pi.core_product_name || 'unknown')}
      ${kpi('目标人群', pi.target_audience || 'unknown')}
    </div>
    <h3 class="section-title">全局叙事结构</h3>
    <div class="info-box">${escapeHtml(os.narrative_structure || 'unknown')}</div>
    <h3 class="section-title">前3秒吸睛策略</h3>
    <div class="info-box">${escapeHtml(os.first_3s_hook_strategy || 'unknown')}</div>
    <h3 class="section-title">直接痛点与需求</h3>
    <div class="pill-list">${(os.direct_pain_points_and_demands || []).map(x => `<span class="pill">${escapeHtml(x)}</span>`).join('') || '<span class="muted">未识别</span>'}</div>
    <h3 class="section-title">价格权益 / CTA</h3>
    <div class="detail-grid">
      <div class="info-box"><b>价格与优惠：</b><br>${(os.price_and_offer_rights || []).join('<br>') || '未出现'}</div>
      <div class="info-box"><b>CTA：</b><br>${escapeHtml(os.cta || '未出现')}</div>
    </div>
    <details><summary>查看本模块 JSON 字段</summary><pre>${escapeHtml(JSON.stringify({ video_theme: a.video_theme, ad_info: a.ad_info, overall_summary: os }, null, 2))}</pre></details>
  `;
}

function renderSegments(a) {
  const segments = a.audiovisual_content?.segments || [];
  $('segments').innerHTML = `<div class="timeline">${segments.map(seg => `
    <article class="segment">
      <div class="segment-head">
        <h3>分镜 ${seg.segment_id} · ${escapeHtml(seg.content_summary?.content_type || '')}</h3>
        <span class="badge">${escapeHtml(seg.time_range || '')}</span>
      </div>
      <div class="script-box"><b>2.1 口播/字幕文案</b><br>${formatScript(seg.script_and_subtitle)}</div>
      <div class="info-box"><b>2.2 人物动作表情</b><br>${escapeHtml(formatCharacterLine(seg))}</div>
      <div class="detail-grid">
        <div class="info-box"><b>2.3 叙事目的</b><br>${escapeHtml(seg.content_summary?.narrative_purpose || '')}</div>
        <div class="info-box"><b>2.4 心理机制</b><br>${escapeHtml(seg.content_summary?.core_psychology_mechanism || '')}</div>
      </div>
      <details><summary>查看该分镜 JSON 字段</summary><pre>${escapeHtml(JSON.stringify(seg, null, 2))}</pre></details>
    </article>
  `).join('')}</div>`;
}

function formatScript(items = []) {
  if (!items.length) return '<span class="muted">未识别到口播/字幕文案</span>';
  return items.map((item, index) => `<div class="script-line"><span>${index + 1}</span>${escapeHtml(item.text || '')}</div>`).join('');
}

function formatCharacterLine(seg) {
  const detail = seg.people_interaction?.core_character_detail || '';
  const action = seg.people_interaction?.core_character_action || '';
  return [detail, action].filter(Boolean).join('；') || '未识别到核心人物动作表情';
}

function renderPrompt(a) {
  const gp = a.remake_strategy?.global_remake_prompt || {};
  const dna = a.remake_strategy?.core_remake_dna || {};
  const completePrompt = gp.complete_remake_prompt || gp.positive_prompt || '暂无完全复刻 prompt';
  const partialPrompt = gp.partial_remake_prompt || gp.positive_prompt || '暂无部分复刻 prompt';
  const negativePrompt = gp.negative_prompt || (gp.must_avoid || []).join('；') || '暂无负向提示词';
  $('prompt').innerHTML = `
    <h3 class="section-title">完全复刻 Prompt</h3>
    <p class="muted">尽量复刻原视频的画面、内容、剧情节奏和镜头组织。</p>
    <div class="prompt-box" id="completePromptText">${escapeHtml(completePrompt)}</div>
    <div class="copy-row"><button onclick="copyPrompt('complete')">复制完全复刻 Prompt</button></div>

    <h3 class="section-title">部分复刻 Prompt</h3>
    <p class="muted">只复刻风格、大致画面形态和底层广告机制，替换具体剧情和场景。</p>
    <div class="prompt-box" id="partialPromptText">${escapeHtml(partialPrompt)}</div>
    <div class="copy-row"><button onclick="copyPrompt('partial')">复制部分复刻 Prompt</button></div>

    <h3 class="section-title">负向提示词</h3>
    <div class="prompt-box negative" id="negativePromptText">${escapeHtml(negativePrompt)}</div>
    <div class="copy-row"><button onclick="copyPrompt('negative')">复制负向提示词</button></div>

    <h3 class="section-title">风格关键词</h3>
    <div class="pill-list">${(gp.style_keywords || []).map(x => `<span class="pill">${escapeHtml(x)}</span>`).join('')}</div>
    <details><summary>查看复刻 DNA JSON 字段</summary><pre>${escapeHtml(JSON.stringify({ core_remake_dna: dna, remake_strategy: a.remake_strategy }, null, 2))}</pre></details>
  `;
}

function renderVariationPlaceholder() {
  const preset = extractVariationList(currentAnalysis);
  const action = currentVideo?.isDemo
    ? '<div class="empty compact">案例展示使用预置裂变结果。</div>'
    : '<button class="primary" onclick="generateVariations()">重新生成爆款裂变</button>';
  $('variations').innerHTML = `
    ${action}
    <div id="variationContent">${preset.length ? renderVariationList(preset) : '<div class="empty">解析完成后会自动基于风格、结构、机制推演新场景和新创意。</div>'}</div>
  `;
}

function mergePresetVariations(analysis, variations) {
  const list = extractVariationList(variations);
  if (analysis && list.length) analysis.viral_variations = list;
}

function extractVariationList(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data.flatMap(extractVariationList);
  if (typeof data !== 'object') return [];

  const listKeys = [
    'viral_variations',
    'variations',
    'viral_creative_list',
    'ideas',
    'items',
    'creatives',
    'list',
    'creative_variations',
    '爆款裂变',
    '裂变创意'
  ];
  for (const key of listKeys) {
    if (Array.isArray(data[key])) return extractVariationList(data[key]);
  }
  if (data.remake_strategy?.viral_variations) return extractVariationList(data.remake_strategy.viral_variations);
  if (data.title || data.scenario || data.scene || data.creative_angle || data.angle || data.aigc_prompt || data.prompt) return [data];
  return [];
}

function readField(item, paths) {
  for (const path of paths) {
    const value = path.split('.').reduce((obj, key) => obj?.[key], item);
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return '';
}

function formatVariationValue(value, fallback = '未提供') {
  if (Array.isArray(value)) return value.map(x => formatVariationValue(x, '')).filter(Boolean).join('<br>');
  if (value && typeof value === 'object') return `<pre>${escapeHtml(JSON.stringify(value, null, 2))}</pre>`;
  return escapeHtml(value || fallback);
}

function normalizeVariation(item) {
  return {
    title: readField(item, ['title', 'name', 'idea_title', 'creative_title', '标题']),
    scenario: readField(item, ['scenario', 'scene', 'application_scenario', 'usage_scenario', '场景', '使用场景', '应用场景']),
    creative_angle: readField(item, ['creative_angle', 'angle', 'core_angle', 'selling_angle', '创意角度', '切入角度', '角度']),
    narrative_structure: readField(item, ['narrative_structure', 'structure', 'story_structure', '叙事结构', '结构']),
    aigc_prompt: readField(item, ['aigc_prompt', 'prompt', 'video_prompt', 'AIGC提示词', '提示词']),
    risk_notes: readField(item, ['risk_notes', 'risk', 'notes', '风险提示', '风险'])
  };
}

function renderVariationList(list = []) {
  const normalized = extractVariationList(list);
  if (!normalized.length) return '<div class="empty">暂无裂变创意</div>';
  return `<div class="variation-grid">${normalized.map(item => {
    const v = normalizeVariation(item);
    return `
    <article class="info-box">
      <h3>${escapeHtml(v.title || '裂变创意')}</h3>
      <p><b>场景：</b>${formatVariationValue(v.scenario)}</p>
      <p><b>角度：</b>${formatVariationValue(v.creative_angle)}</p>
      <p><b>结构：</b>${formatVariationValue(v.narrative_structure)}</p>
      <p><b>AIGC Prompt：</b>${formatVariationValue(v.aigc_prompt)}</p>
      <p><b>风险提示：</b>${formatVariationValue(v.risk_notes)}</p>
      <details><summary>完整 JSON</summary><pre>${escapeHtml(JSON.stringify(item, null, 2))}</pre></details>
    </article>
  `;
  }).join('')}</div>`;
}

async function generateVariations(options = {}) {
  if (!currentVideo || !currentAnalysis || currentVideo.isDemo) return false;
  const content = $('variationContent');
  if (content) content.innerHTML = '<div class="empty">模型推演裂变创意中...</div>';
  const res = await fetch(`/api/videos/${currentVideo.video_id}/variations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ analysis: currentAnalysis, model: getSelectedModel() })
  });
  const data = await res.json();
  if (!res.ok) {
    if (options.auto && content) {
      content.innerHTML = '<div class="empty">裂变自动生成失败，可稍后点击重新生成。</div>';
      return false;
    }
    throw new Error(data.error || '裂变失败');
  }
  const list = extractVariationList(data);
  currentAnalysis.viral_variations = list;
  if (content) content.innerHTML = renderVariationList(list);
  renderJson(currentAnalysis);
  return true;
}

function renderJson(a) {
  $('json').innerHTML = `<pre>${escapeHtml(JSON.stringify(a, null, 2))}</pre>`;
}

function kpi(label, value) { return `<div class="kpi-card"><b>${label}</b><span>${escapeHtml(value)}</span></div>`; }
function escapeHtml(v) { return String(v ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
function copyPrompt(type = 'partial') {
  const gp = currentAnalysis?.remake_strategy?.global_remake_prompt || {};
  const text = type === 'complete'
    ? (gp.complete_remake_prompt || gp.positive_prompt || '')
    : type === 'negative'
      ? (gp.negative_prompt || (gp.must_avoid || []).join('；') || '')
      : (gp.partial_remake_prompt || gp.positive_prompt || '');
  navigator.clipboard.writeText(text);
}

$('dropZone').addEventListener('click', () => $('fileInput').click());
$('dropZone').addEventListener('dragover', e => { e.preventDefault(); $('dropZone').classList.add('drag'); });
$('dropZone').addEventListener('dragleave', () => $('dropZone').classList.remove('drag'));
$('dropZone').addEventListener('drop', e => { e.preventDefault(); $('dropZone').classList.remove('drag'); uploadFile(e.dataTransfer.files[0]).catch(showError); });
$('fileInput').addEventListener('change', e => uploadFile(e.target.files[0]).catch(showError));
$('urlBtn').addEventListener('click', () => uploadUrl().catch(showError));
$('demoBtn').addEventListener('click', () => loadDemoCase().catch(showError));
$('analyzeBtn').addEventListener('click', () => analyze().catch(showError));
document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(x => x.classList.remove('active'));
  btn.classList.add('active');
  $(btn.dataset.tab).classList.add('active');
}));
function showError(err) { console.error(err); setProgress(`失败：${err.message}`); alert(err.message); }

init();
