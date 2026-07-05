import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express from 'express';
import multer from 'multer';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5177);
const UPLOAD_ROOT = path.join(__dirname, 'uploads');
const FRAME_SAMPLE_FPS = Number(process.env.FRAME_SAMPLE_FPS || 1);
const FRAME_MAX_COUNT = Number(process.env.FRAME_MAX_COUNT || 16);
const ARK_VISION_MODEL = process.env.ARK_VISION_MODEL || 'doubao-seed-2-0-lite-260428';
const ARK_API_ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
const ARK_API_KEY = process.env.LAS_API_KEY || process.env.ARK_API_KEY;

await fs.mkdir(UPLOAD_ROOT, { recursive: true });

const app = express();
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOAD_ROOT));

const storage = multer.diskStorage({
  destination: async (_req, _file, cb) => {
    const id = crypto.randomUUID();
    const dir = path.join(UPLOAD_ROOT, id);
    await fs.mkdir(dir, { recursive: true });
    _req.videoId = id;
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.mp4';
    cb(null, `source${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 800 * 1024 * 1024 } });

const AVAILABLE_MODELS = ['ark-doubao-vision'];

function resolveModel(model) {
  if (model && AVAILABLE_MODELS.includes(model)) return model;
  return 'ark-doubao-vision';
}

async function callArkVision({ systemText, prompt, videoPath, temperature = 0.2 }) {
  if (!ARK_API_KEY) throw new Error('LAS_API_KEY 或 ARK_API_KEY 未配置，无法调用火山方舟模型');

  const messages = [
    { role: 'system', content: systemText || '' },
  ];

  if (videoPath) {
    const ext = path.extname(videoPath).toLowerCase();
    const isVideo = ['.mp4', '.mov', '.avi', '.mkv'].includes(ext);
    const base64 = await fs.readFile(videoPath, 'base64');
    const mimeType = isVideo ? 'video/mp4' : 'image/jpeg';
    const contentKey = isVideo ? 'video_url' : 'image_url';

    const mediaObj = { url: `data:${mimeType};base64,${base64}` };
    if (isVideo) mediaObj.fps = 1;

    messages.push({
      role: 'user',
      content: [
        { type: contentKey, [contentKey]: mediaObj },
        { type: 'text', text: prompt }
      ]
    });
  } else {
    messages.push({ role: 'user', content: prompt });
  }

  const res = await fetch(ARK_API_ENDPOINT, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${ARK_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: ARK_VISION_MODEL,
      messages,
      temperature,
      response_format: { type: 'json_object' }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`火山方舟 API 调用失败 (${res.status}): ${errText.slice(0, 500)}`);
  }

  const data = await res.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('火山方舟 API 返回为空');
  return content;
}

function extractJsonObject(text) {
  if (!text) throw new Error('模型返回为空');
  let cleaned = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();

  // 第一次尝试：直接解析
  try { return JSON.parse(cleaned); } catch {}

  // 第二次尝试：截取第一个 { 到最后一个 }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const sliced = cleaned.slice(start, end + 1);
    try { return JSON.parse(sliced); } catch {}
  }

  // 第三次尝试：修复常见问题后解析
  let fixed = cleaned;

  // 3a. 去掉可能的前后思考文本
  const firstBrace = fixed.indexOf('{');
  const lastBrace = fixed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    fixed = fixed.slice(firstBrace, lastBrace + 1);
  }

  // 3b. 修复未闭合的数组/对象（模型截断时常见）
  const open = (fixed.match(/[{\[]/g) || []).length;
  const close = (fixed.match(/[}\]]/g) || []).length;
  if (open > close) {
    const diff = open - close;
    const closers = [];
    for (let i = fixed.length - 1; i >= 0 && closers.length < diff; i--) {
      if (fixed[i] === '{') closers.push('}');
      else if (fixed[i] === '[') closers.push(']');
    }
    fixed = fixed + closers.join('');
  }

  // 3c. 修复字符串内未转义的双引号（常见于口播文案）
  // 把控制字符去掉
  fixed = fixed.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

  // 3d. 修复尾随逗号
  fixed = fixed.replace(/,\s*([}\]])/g, '$1');

  // 3e. 修复重复闭合括号（如 }]]} 或 }]}}）
  fixed = fixed.replace(/(\})\2+/g, '$1').replace(/(\])\2+/g, '$1');
  fixed = fixed.replace(/\}\]\](\}|,)/g, '}]$1');
  fixed = fixed.replace(/\}\}(\]|,)/g, '}$1');

  // 3f. 逐字符括号配对修复（最后一道防线）
  try { return JSON.parse(fixed); } catch {
    const chars = fixed.split('');
    const stack = [];
    const fixes = [];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      if (c === '{' || c === '[') stack.push({ ch: c, pos: i });
      else if (c === '}' || c === ']') {
        const expected = c === '}' ? '{' : '[';
        if (stack.length > 0 && stack[stack.length - 1].ch === expected) {
          stack.pop();
        } else {
          // 多余的闭合括号，标记删除
          fixes.push(i);
        }
      }
    }
    // 删除多余闭合括号
    if (fixes.length > 0) {
      let result = '';
      let lastIdx = 0;
      for (const idx of fixes) {
        result += fixed.slice(lastIdx, idx);
        lastIdx = idx + 1;
      }
      result += fixed.slice(lastIdx);
      fixed = result;
    }
    // 补全未闭合括号
    while (stack.length > 0) {
      const item = stack.pop();
      fixed += (item.ch === '{' ? '}' : ']');
    }
  }

  try { return JSON.parse(fixed); } catch (e) {
    // 最后一次：把错误位置附近的内容也输出来，方便调试
    const pos = e.message.match(/position (\d+)/);
    const ctx = pos ? `\n位置 ${pos[1]} 附近: ${fixed.slice(Math.max(0, pos[1] - 50), Number(pos[1]) + 50)}` : '';
    throw new Error(`模型返回不是合法 JSON: ${e.message}${ctx}`);
  }
}

async function ffprobe(videoPath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate',
    '-of', 'json',
    videoPath
  ]);
  const data = JSON.parse(stdout);
  const videoStream = data.streams?.find((s) => s.codec_type === 'video') || data.streams?.[0] || {};
  const duration = Number(data.format?.duration || 0);
  const width = Number(videoStream.width || 0);
  const height = Number(videoStream.height || 0);
  return {
    duration_sec: Number(duration.toFixed(2)),
    width,
    height,
    aspect_ratio: width && height ? `${width}:${height}` : 'unknown',
    display_aspect_ratio: width && height && height >= width ? '9:16' : '16:9',
    codec_name: videoStream.codec_name || 'unknown',
    r_frame_rate: videoStream.r_frame_rate || 'unknown'
  };
}

function normalizeAnalysisRange(info, startSec, endSec) {
  const duration = Number(info.duration_sec || 0);
  const start = Number.isFinite(Number(startSec)) ? Math.max(0, Number(startSec)) : 0;
  const fallbackEnd = duration > 0 ? duration : Math.max(start + 30, 30);
  const rawEnd = Number.isFinite(Number(endSec)) ? Number(endSec) : fallbackEnd;
  const end = Math.min(Math.max(rawEnd, start + 0.5), fallbackEnd);
  return {
    start_sec: Number(start.toFixed(2)),
    end_sec: Number(end.toFixed(2)),
    duration_sec: Number((end - start).toFixed(2)),
    time_range: `${formatTime(start)}-${formatTime(end)}`
  };
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

async function extractFrames(videoPath, dir, range) {
  const framesDir = path.join(dir, 'frames');
  await fs.rm(framesDir, { recursive: true, force: true });
  await fs.mkdir(framesDir, { recursive: true });

  // 保留一张 contact sheet 给前端展示，真正的视频理解会使用下方裁剪出的 mp4 片段。
  const contactSheet = path.join(framesDir, 'contact_sheet.jpg');
  const sampleFps = Math.min(FRAME_SAMPLE_FPS, FRAME_MAX_COUNT / Math.max(range.duration_sec, 1));
  const vf = [
    `fps=${sampleFps.toFixed(3)}`,
    'scale=230:-1',
    'tile=4x4'
  ].join(',');

  await execFileAsync('ffmpeg', [
    '-y',
    '-ss', String(range.start_sec),
    '-t', String(range.duration_sec),
    '-i', videoPath,
    '-vf', vf,
    '-frames:v', '1',
    contactSheet
  ]);

  const base64 = await fs.readFile(contactSheet, 'base64');
  return [{ file: 'contact_sheet.jpg', dataUrl: `data:image/jpeg;base64,${base64}` }];
}

async function extractVideoClip(videoPath, dir, range) {
  const clipPath = path.join(dir, 'analysis_clip.mp4');
  await execFileAsync('ffmpeg', [
    '-y',
    '-ss', String(range.start_sec),
    '-t', String(range.duration_sec),
    '-i', videoPath,
    '-map', '0:v:0',
    '-map', '0:a?',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '28',
    '-c:a', 'aac',
    '-b:a', '96k',
    '-movflags', '+faststart',
    clipPath
  ]);
  return clipPath;
}

async function downloadVideo(url, dir) {
  const parsed = new URL(url);
  const ext = path.extname(parsed.pathname) || '.mp4';
  const target = path.join(dir, `source${ext}`);
  await new Promise((resolve, reject) => {
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(url, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        reject(new Error('暂不支持跳转链接，请使用最终视频直链'));
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`下载失败，状态码 ${res.statusCode}`));
        return;
      }
      const ws = fssync.createWriteStream(target);
      res.pipe(ws);
      ws.on('finish', () => ws.close(resolve));
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('下载超时')));
  });
  return target;
}

async function loadFramework() {
  const raw = await fs.readFile(path.join(__dirname, 'framework/remake_ecommerce_framework.json'), 'utf-8');
  return JSON.parse(raw);
}

function collectVariationItems(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap(collectVariationItems);
  if (typeof value !== 'object') return [];

  const listKeys = [
    'variations',
    'viral_variations',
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
    if (Array.isArray(value[key])) return collectVariationItems(value[key]);
  }
  if (value.remake_strategy?.viral_variations) {
    return collectVariationItems(value.remake_strategy.viral_variations);
  }
  return [value];
}

async function analyzeVideo({ videoId, videoPath, startSec, endSec, model }) {
  const dir = path.join(UPLOAD_ROOT, videoId);
  const sourceInfo = await ffprobe(videoPath);
  const range = normalizeAnalysisRange(sourceInfo, startSec, endSec);
  const info = {
    ...sourceInfo,
    analysis_time_range: range.time_range,
    analysis_start_sec: range.start_sec,
    analysis_end_sec: range.end_sec,
    analysis_duration_sec: range.duration_sec
  };
  const frames = await extractFrames(videoPath, dir, range);
  const clipPath = await extractVideoClip(videoPath, dir, range);
  const framework = await loadFramework();

  const system = `你是电商爆款视频分析与复刻策略专家。请根据视频关键帧和基础信息，严格按照用户提供的 JSON 框架输出完整 JSON。不要输出 Markdown，不要解释，只输出合法 JSON。无法判断的字段填 unknown、none 或空数组，不要编造。输出需包含 video_theme、ad_info、audiovisual_content、remake_strategy。\n\n重要：所有字符串值中的双引号必须用\\"转义，不要在字符串中使用未转义的换行符，确保输出的是严格合法的 JSON。`;
  const userText = `请分析这个电商短视频，并输出符合以下框架的 JSON。\n\n视频基础信息：\n${JSON.stringify(info, null, 2)}\n\n输出框架：\n${JSON.stringify(framework, null, 2)}\n\n分析要求：\n1. 只分析 analysis_time_range 指定的时间段，不要分析该时间段之外的内容。\n2. 前端会以用户友好形式展示，所以字段要具体、可读。\n3. audiovisual_content.overall_summary.narrative_structure 必须使用广告术语结构，例如：反差钩子（具体内容）->场景需求呈现（具体内容）->产品露出（具体内容）->效果证明（具体内容）->CTA收口（具体内容）。\n4. segments 按分镜颗粒度拆，不要按每一帧拆。\n5. 每个 segment 的 script_and_subtitle 必须尽量提取画面字幕/口播文案；people_interaction.core_character_action 必须用一句话说明人物性别、外貌元素、动作和表情。\n6. remake_strategy.global_remake_prompt 必须同时输出 complete_remake_prompt 和 partial_remake_prompt；complete_remake_prompt 用于完全复刻画面、内容、节奏和剧情；partial_remake_prompt 只复刻风格、画面大致形态和底层机制。negative_prompt 单独输出。\n7. segment_remake_blueprint 要把每个分镜转成可迁移复刻模板。\n8. 如果发现商品露出弱、CTA缺失、卖点证据不足，需要在 risk_notes 或 product_adaptation_rules 中指出。\n9. 输入为按时间顺序排列的关键帧拼图，请重点根据场景、构图、动作、字幕和商品露出判断，不要描述人脸身份。`;

  resolveModel(model);
  const text = await callArkVision({
    systemText: system,
    prompt: userText,
    videoPath: clipPath,
    temperature: 0.2
  });
  const analysis = extractJsonObject(text);
  analysis.ad_info ??= {};
  analysis.ad_info.video_info ??= {};
  analysis.ad_info.video_info.duration_sec ??= info.duration_sec;
  analysis.ad_info.video_info.aspect_ratio ||= info.display_aspect_ratio;
  await fs.writeFile(path.join(dir, 'analysis.json'), JSON.stringify(analysis, null, 2), 'utf-8');
  return { info, analysis, frames: frames.map((f) => `/uploads/${videoId}/frames/${f.file}`) };
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    model: 'ark-doubao-vision',
    provider_model: ARK_VISION_MODEL,
    endpoint: ARK_API_ENDPOINT,
    available_models: AVAILABLE_MODELS
  });
});

app.post('/api/videos/upload', upload.single('video'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请上传视频文件' });
    const videoId = req.videoId;
    const info = await ffprobe(req.file.path);
    res.json({ video_id: videoId, video_url: `/uploads/${videoId}/${req.file.filename}`, info });
  } catch (err) { next(err); }
});

app.post('/api/videos/upload-url', async (req, res, next) => {
  try {
    const { url } = req.body || {};
    if (!url) return res.status(400).json({ error: '请提供视频链接' });
    const videoId = crypto.randomUUID();
    const dir = path.join(UPLOAD_ROOT, videoId);
    await fs.mkdir(dir, { recursive: true });
    const videoPath = await downloadVideo(url, dir);
    const info = await ffprobe(videoPath);
    res.json({ video_id: videoId, video_url: `/uploads/${videoId}/${path.basename(videoPath)}`, info });
  } catch (err) { next(err); }
});

app.get('/api/videos/:id/result', async (req, res, next) => {
  try {
    const dir = path.join(UPLOAD_ROOT, req.params.id);
    const files = await fs.readdir(dir);
    const source = files.find((f) => f.startsWith('source.')) || files.find((f) => f.startsWith('source'));
    const analysis = JSON.parse(await fs.readFile(path.join(dir, 'analysis.json'), 'utf-8'));
    const variationsPath = path.join(dir, 'variations.json');
    let variations = [];
    if (fssync.existsSync(variationsPath)) {
      variations = collectVariationItems(JSON.parse(await fs.readFile(variationsPath, 'utf-8')));
      analysis.viral_variations = variations;
    }
    const info = source ? await ffprobe(path.join(dir, source)) : analysis.ad_info?.video_info || {};
    res.json({
      video_id: req.params.id,
      video_url: source ? `/uploads/${req.params.id}/${source}` : '',
      info,
      analysis,
      variations
    });
  } catch (err) { next(err); }
});

app.post('/api/videos/:id/analyze', async (req, res, next) => {
  try {
    const dir = path.join(UPLOAD_ROOT, req.params.id);
    const files = await fs.readdir(dir);
    const source = files.find((f) => f.startsWith('source.')) || files.find((f) => f.startsWith('source'));
    if (!source) return res.status(404).json({ error: '未找到视频文件' });
    const result = await analyzeVideo({
      videoId: req.params.id,
      videoPath: path.join(dir, source),
      startSec: req.body?.start_sec,
      endSec: req.body?.end_sec,
      model: req.body?.model
    });
    res.json(result);
  } catch (err) { next(err); }
});

app.post('/api/videos/:id/variations', async (req, res, next) => {
  try {
    const dir = path.join(UPLOAD_ROOT, req.params.id);
    let analysis = req.body?.analysis;
    if (!analysis) analysis = JSON.parse(await fs.readFile(path.join(dir, 'analysis.json'), 'utf-8'));
    const system = '你是电商爆款短视频创意裂变专家。只输出合法 JSON。';
    const user = `基于以下爆款视频分析 JSON，生成 6 个可迁移的爆款裂变创意。每个创意包含 title、scenario、creative_angle、narrative_structure、aigc_prompt、risk_notes。不要照抄原片具体场景。\n\n${JSON.stringify(analysis, null, 2)}`;
    resolveModel(req.body?.model);
    const text = await callArkVision({
      systemText: system,
      prompt: user,
      temperature: 0.7
    });
    const variations = extractJsonObject(text);
    const normalized = collectVariationItems(variations);
    await fs.writeFile(path.join(dir, 'variations.json'), JSON.stringify(normalized, null, 2), 'utf-8');
    res.json(normalized);
  } catch (err) { next(err); }
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || '服务异常' });
});

app.listen(PORT, () => {
  console.log(`Viral Remake Studio running at http://localhost:${PORT}`);
});
