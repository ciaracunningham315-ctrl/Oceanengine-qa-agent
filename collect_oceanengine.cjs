#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');

const modules = {
  global: { minimum: 20, spaces: ['171'] },
  ocean_ad: { minimum: 35, spaces: ['195'] },
  qianchuan: { minimum: 35, spaces: ['122', '295'] },
  local_ads: { minimum: 30, spaces: ['174'] },
};
const base = path.resolve(process.env.KB_MATERIALS_DIR || path.join(__dirname, '.runtime', 'collection'));
const origin = 'https://support.oceanengine.com';

const help = `用法: node collect_oceanengine.cjs [选项]

  --input DIR       摘要目录，默认采集资料目录下的 原始文档
  --output DIR      全文目录，默认采集资料目录下的 全文文档
  --concurrency N   并发页面数，默认 2，范围 1–4
  --min-chars N     正文最少字母或数字（含汉字），默认 120
  --timeout-ms N    单页导航后等待正文的上限，默认 45000
  --only-missing    仅补爬输出目录中尚未落盘的文章，并合并更新报告
  --plan            只校验四模块种子数量和去重，不联网
  --help            显示帮助

依赖: npm install --no-save playwright turndown turndown-plugin-gfm
浏览器: npx playwright install chromium
每次采集生成 report.json，篇数不足或输入无效时退出码非零。`;

function readOptions(args) {
  const { values } = parseArgs({ args, options: {
    input: { type: 'string', default: path.join(base, '原始文档') },
    output: { type: 'string', default: path.join(base, '全文文档') },
    concurrency: { type: 'string', default: '2' },
    'min-chars': { type: 'string', default: '120' },
    'timeout-ms': { type: 'string', default: '45000' },
    'only-missing': { type: 'boolean' },
    plan: { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  for (const [key, minimum, maximum] of [
    ['concurrency', 1, 4], ['min-chars', 1, 1000000], ['timeout-ms', 1000, 180000],
  ]) {
    const number = Number(values[key]);
    if (!/^\d+$/.test(values[key]) || number < minimum || number > maximum) {
      throw new Error(`--${key} 应在 ${minimum}–${maximum} 范围内`);
    }
    values[key] = number;
  }
  return values;
}

function readField(header, key) {
  const value = header.match(new RegExp(`^${key}:\\s*([^\\n]+)$`, 'm'))?.[1].trim();
  if (value?.startsWith('"')) return JSON.parse(value);
  return value?.replace(/^'(.*)'$/, '$1');
}

async function readSeeds(directory) {
  const seeds = [];
  const seen = new Set();
  for (const [module, { spaces }] of Object.entries(modules)) {
    const folder = path.join(directory, module);
    const files = (await fs.readdir(folder, { withFileTypes: true }))
      .filter(file => file.isFile() && file.name.endsWith('.md'))
      .map(file => file.name).sort();
    for (const filename of files) {
      const input = await fs.readFile(path.join(folder, filename), 'utf8');
      const parsed = input.replace(/\r\n/g, '\n').match(/^---\n([\s\S]+?)\n---\n/);
      if (!parsed) throw new Error(`${module}/${filename} 缺少来源元数据`);
      const header = parsed[1];
      const url = new URL(readField(header, 'source_url'));
      const article = url.pathname.match(/^\/support\/(?:mobile\/)?content\/(\d+)\/?$/);
      const id = article?.[1];
      if (url.origin !== origin || url.username || url.password || !id ||
          !spaces.includes(url.searchParams.get('spaceId')) ||
          id !== readField(header, 'source_id') || module !== readField(header, 'module')) {
        throw new Error(`${module}/${filename} 的模块或来源链接无效`);
      }
      if (seen.has(id)) continue;
      seen.add(id);
      seeds.push({ module, id, url: url.href, filename,
        title: input.match(/^# ([^\r\n]+)/m)?.[1] || id });
    }
  }
  return seeds;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function blockText(block) {
  return Object.values(block.text?.initialAttributedTexts?.text || {})
    .join('\n').replace(/[\u200b\ufeff\ufffc]/g, '').trim();
}

function docxToHtml(root, records) {
  const active = new Set();
  function renderTable(table) {
    const covered = new Set();
    const rows = table.rows_id || [];
    const cols = table.columns_id || [];
    const merged = Object.values(table.cell_set || {}).some(cell =>
      cell.merge_info?.row_span > 1 || cell.merge_info?.col_span > 1);
    const matrix = rows.map((row, rowIndex) => `<tr>${cols.map((col, colIndex) => {
      if (covered.has(`${rowIndex}:${colIndex}`)) return '';
      const cell = table.cell_set?.[row + col];
      const height = Math.min(rows.length - rowIndex, cell?.merge_info?.row_span || 1);
      const width = Math.min(cols.length - colIndex, cell?.merge_info?.col_span || 1);
      for (let y = rowIndex; y < rowIndex + height; y += 1) {
        for (let x = colIndex; x < colIndex + width; x += 1) covered.add(`${y}:${x}`);
      }
      const tag = rowIndex === 0 && !merged ? 'th' : 'td';
      const span = `${height > 1 ? ` rowspan="${height}"` : ''}${width > 1 ? ` colspan="${width}"` : ''}`;
      const body = cell?.block_id ? render(cell.block_id) : '';
      return `<${tag}${span}>${body}</${tag}>`;
    }).join('')}</tr>`);
    return `<table>${matrix.join('')}</table>`;
  }

  function render(id) {
    const block = records[id]?.data || records[id];
    if (!block) throw new Error(`正文分块尚未加载 (${id})`);
    if (active.has(id)) throw new Error(`正文分块循环引用 (${id})`);
    if (block.hidden) return '';
    active.add(id);
    const text = escapeHtml(blockText(block));
    const heading = /^heading([1-9])$/.exec(block.type);
    let output;
    if (block.type === 'table') {
      output = renderTable(block);
    } else {
      const children = (block.children || []).map(render).join('');
      if (heading) {
        const level = Math.min(6, Number(heading[1]) + 1);
        output = `<h${level}>${text}</h${level}>${children}`;
      } else if (block.type === 'page') output = children;
      else if (block.type === 'bullet') output = `<ul><li>${text}${children}</li></ul>`;
      else if (block.type === 'ordered') output = `<ol><li>${text}${children}</li></ol>`;
      else if (['quote', 'quote_container'].includes(block.type)) output = `<blockquote>${text}${children}</blockquote>`;
      else if (block.type === 'divider') output = `<hr>${children}`;
      else if (block.type === 'code') output = `<pre><code>${text}</code></pre>${children}`;
      else output = `${text ? `<p>${text.replace(/\n/g, '<br>')}</p>` : ''}${children}`;
    }
    active.delete(id);
    return output;
  }
  return render(root);
}

function makeConverter() {
  const Turndown = require('turndown');
  const { gfm } = require('turndown-plugin-gfm');
  const converter = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  converter.use(gfm);
  converter.remove(['script', 'style', 'button', 'svg', 'iframe', 'noscript']);
  converter.addRule('preserveTables', {
    filter: 'table',
    replacement: (_content, node) => {
      const rows = Array.from(node.getElementsByTagName('tr'));
      const cells = rows.map(row => Array.from(row.childNodes).filter(cell => /^(TD|TH)$/.test(cell.nodeName)));
      const complex = Array.from(node.getElementsByTagName('*')).some(item =>
        /^(UL|OL|PRE|TABLE)$/.test(item.nodeName) || Number(item.getAttribute('rowspan')) > 1 ||
        Number(item.getAttribute('colspan')) > 1);
      if (!cells[0]?.length || !cells[0].every(cell => cell.nodeName === 'TH') ||
          cells.some(row => row.length !== cells[0].length) || complex) {
        return `\n\n${node.outerHTML}\n\n`;
      }
      const rowText = row => `| ${row.join(' | ')} |`;
      const lines = cells.map(row => rowText(row.map(cell => converter.turndown(cell.innerHTML)
        .replace(/ *\n+ */g, '<br>').replace(/(?<!\\)\|/g, '\\|'))));
      lines.splice(1, 0, rowText(cells[0].map(() => '---')));
      return `\n\n${lines.join('\n')}\n\n`;
    },
  });
  return converter;
}

async function readDocx(frame) {
  return frame.evaluate(() => {
    const initial = window.DATA?.clientVars?.data;
    const cache = window.docxClientvarFetchManager?._clientvarMap;
    const slices = [initial, ...Array.from(cache?.values?.() || [], item => item.data)]
      .filter(item => item?.block_map);
    if (!slices.length) return null;
    return { root: slices[0].id || slices[0].block_sequence?.[0],
      records: Object.assign({}, ...slices.map(item => item.block_map)) };
  });
}

async function readNative(page) {
  return page.evaluate(() => {
    const root = document.querySelector('.knowledge-content-main');
    if (!root || root.querySelector('#lark-doc-dom, canvas')) return null;
    // 放行表格滚动监听用的空占位 iframe，仅拦截真实外部嵌入内容
    const hasContentIframe = Array.from(root.querySelectorAll('iframe')).some(item => {
      const src = (item.getAttribute('src') || '').trim();
      return !item.classList.contains('tb-scrollable-stunt') && src &&
        !/^(?:(?:https?:)?\/\/)?about:blank(?:#.*)?$/i.test(src);
    });
    if (hasContentIframe) return null;
    if (root.querySelector('.render-knowledge-empty, [aria-busy="true"]')) return null;
    const copy = root.cloneNode(true);
    for (const item of copy.querySelectorAll('script,style,button,svg,iframe,[hidden],[aria-hidden="true"]')) item.remove();
    for (const line of copy.querySelectorAll('.ace-line,h1,h2,h3,h4,h5,h6')) {
      const heading = /^(?:H)([1-6])$/.exec(line.tagName) ||
        /(?:^|\s)heading-h([1-6])(?:\s|$)/.exec(line.className);
      const tag = heading ? `h${Math.min(6, Number(heading[1]) + 1)}` : 'p';
      if (!line.querySelector('table,ul,ol,div,p,h1,h2,h3,h4,h5,h6')) {
        const replacement = document.createElement(tag);
        replacement.append(...line.childNodes);
        line.replaceWith(replacement);
      }
    }
    for (const item of copy.querySelectorAll('*')) {
      for (const attribute of Array.from(item.attributes)) {
        if (!['href', 'src', 'alt', 'title', 'rowspan', 'colspan', 'start'].includes(attribute.name)) {
          item.removeAttribute(attribute.name);
        } else if (['href', 'src'].includes(attribute.name)) {
          try {
            const url = new URL(attribute.value, location.href);
            if (['http:', 'https:'].includes(url.protocol)) item.setAttribute(attribute.name, url.href);
            else item.removeAttribute(attribute.name);
          } catch { item.removeAttribute(attribute.name); }
        }
      }
    }
    return { html: copy.innerHTML, text: copy.textContent || '' };
  });
}

function textLength(text) {
  return (text.match(/[\p{L}\p{N}]/gu) || []).length;
}

async function collect(page, seed, timeout, minChars, converter) {
  const response = await page.goto(seed.url, { waitUntil: 'domcontentloaded', timeout });
  const landed = new URL(page.url());
  if (!response?.ok() || landed.origin !== origin ||
      !new RegExp(`/content/${seed.id}/?$`).test(landed.pathname)) {
    throw new Error(`官方正文页无法访问 (HTTP ${response?.status() ?? '未知'})`);
  }
  const deadline = Date.now() + timeout;
  let fallbackError = '正文在等待时间内未加载';
  while (Date.now() < deadline) {
    const frame = page.frames().find(item => {
      const url = new URL(item.url() || 'about:blank');
      return /(^|\.)larkoffice\.com$/.test(url.hostname) && /^\/(docx|wiki)\//.test(url.pathname);
    });
    if (frame) {
      try {
        const doc = await readDocx(frame);
        if (doc?.root) {
          const html = docxToHtml(doc.root, doc.records);
          return finish(html, page, seed, minChars, converter);
        }
      } catch (error) { fallbackError = error.message; }
      await frame.evaluate(() => {
        const root = document.querySelector('.docx-page-block');
        for (let element = root; element; element = element.parentElement) {
          if (element.scrollHeight > element.clientHeight + 50) element.scrollTop += element.clientHeight;
        }
      }).catch(() => {});
    } else {
      const native = await readNative(page).catch(() => null);
      if (native?.text.trim()) return finish(native.html, page, seed, minChars, converter);
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(fallbackError);
}

async function finish(html, page, seed, minChars, converter) {
  const body = converter.turndown(html).trim();
  const plain = html.replace(/<[^>]*>|&(?:[a-z]+|#\d+);/gi, ' ');
  const chars = textLength(plain);
  if (!body || chars < minChars) throw new Error(`正文有效字符 ${chars}，低于阈值 ${minChars}`);
  const title = await page.locator('.knowledge-content-title').first().textContent({ timeout: 1500 })
    .catch(() => null);
  const update = await page.locator('.knowledge-content-update-time span').first().textContent({ timeout: 1500 })
    .catch(() => null);
  return {
    title: (title?.trim() || seed.title).replace(/[\r\n]/g, ' '), body, chars,
    updated: update?.match(/\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?/)?.[0],
  };
}

function articleMarkdown(seed, article) {
  const fields = {
    module: seed.module, source_id: seed.id, source_url: seed.url,
    source_updated_at: article.updated || null, document_type: 'source_fulltext',
  };
  const metadata = Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n');
  return `---\n${metadata}\n---\n\n# ${article.title}\n\n${article.body}\n`;
}

async function atomicWrite(filename, value) {
  const temporary = `${filename}.${process.pid}.tmp`;
  await fs.writeFile(temporary, value, 'utf8');
  await fs.rename(temporary, filename);
}

function countByModule(seeds, results, mode) {
  const counts = Object.fromEntries(Object.entries(modules).map(([module, { minimum }]) => [module, {
    minimum,
    links: seeds.filter(seed => seed.module === module).length,
    valid: results.filter(result => result.module === module && result.ok).length,
  }]));
  const key = mode === 'plan' ? 'links' : 'valid';
  const total = Object.values(counts).reduce((sum, item) => sum + item[key], 0);
  const passed = total >= 120 && Object.values(counts).every(item => item[key] >= item.minimum);
  return { mode, total, minimum: 120, passed, modules: counts };
}

async function main(args) {
  const options = readOptions(args);
  if (options.help) return console.log(help);
  const input = await fs.realpath(path.resolve(options.input));
  const seeds = await readSeeds(input);
  const plan = countByModule(seeds, [], 'plan');
  if (options.plan || !plan.passed) {
    console.log(JSON.stringify(plan, null, 2));
    process.exitCode = plan.passed ? 0 : 1;
    return;
  }
  const dest = path.resolve(options.output);
  await fs.mkdir(dest, { recursive: true });
  const output = await fs.realpath(dest);
  if (output === input || output.startsWith(input + path.sep) || input.startsWith(output + path.sep)) {
    throw new Error('全文输出目录必须和摘要目录分开');
  }
  for (const module of Object.keys(modules)) {
    const directory = path.join(output, module);
    await fs.mkdir(directory, { recursive: true });
    if (await fs.realpath(directory) !== directory) throw new Error(`输出模块目录不可为符号链接: ${module}`);
  }
  const converter = makeConverter();
  const results = [];
  let pendingSeeds = seeds;
  if (options['only-missing']) {
    let previous = new Map();
    try {
      const prevReport = JSON.parse(await fs.readFile(path.join(output, 'report.json'), 'utf8'));
      previous = new Map((prevReport.results || []).filter(item => item.ok).map(item => [item.id, item]));
    } catch {}
    pendingSeeds = [];
    for (const seed of seeds) {
      const target = path.join(output, seed.module, seed.filename);
      try {
        const existing = await fs.readFile(target, 'utf8');
        const prev = previous.get(seed.id);
        const chars = prev?.chars ?? textLength(existing.replace(/^---[\s\S]*?---\s*/, ''));
        results.push({ module: seed.module, id: seed.id, url: seed.url, ok: true, chars, file: path.relative(output, target) });
      } catch {
        pendingSeeds.push(seed);
      }
    }
    console.log(`跳过已落盘 ${results.length} 篇，待补爬 ${pendingSeeds.length} 篇`);
  }
  if (pendingSeeds.length > 0) {
    const { chromium } = require('playwright');
    const browser = await chromium.launch({ headless: true });
    let next = 0;
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      await Promise.all(Array.from({ length: Math.min(options.concurrency, pendingSeeds.length) }, async () => {
        while (next < pendingSeeds.length) {
          const seed = pendingSeeds[next++];
          const page = await context.newPage();
          const { module, id, url, filename } = seed;
          try {
            const article = await collect(page, seed, options['timeout-ms'], options['min-chars'], converter);
            const target = path.join(output, module, filename);
            await atomicWrite(target, articleMarkdown(seed, article));
            results.push({ module, id, url, ok: true, chars: article.chars, file: path.relative(output, target) });
          } catch (error) {
            results.push({ module, id, url, ok: false, error: error.message });
          } finally {
            await page.close();
          }
          const result = results.find(item => item.id === id);
          console.log(`${module}/${id} ${result.ok ? `${result.chars} 字符` : result.error}`);
        }
      }));
    } finally {
      await browser.close();
    }
  }
  const report = countByModule(seeds, results, 'collect');
  results.sort((a, b) => a.module.localeCompare(b.module) || a.id.localeCompare(b.id));
  await atomicWrite(path.join(output, 'report.json'), JSON.stringify({ ...report, results }, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.passed ? 0 : 1;
}

module.exports = { articleMarkdown, collect, countByModule, docxToHtml, makeConverter, readSeeds };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
