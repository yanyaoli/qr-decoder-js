import { decodeQRFile } from './dist/esm/index.js';

const fileInput = document.querySelector('#file-input');
const dropZone = document.querySelector('#drop-zone');
const urlForm = document.querySelector('#url-form');
const urlInput = document.querySelector('#image-url');
const clearButton = document.querySelector('#clear-btn');
const preview = document.querySelector('#preview');
const placeholder = document.querySelector('#preview-placeholder');
const previewInfo = document.querySelector('#preview-info');
const statusEl = document.querySelector('#status');
const statusText = document.querySelector('#status-text');
const output = document.querySelector('#output');
const meta = document.querySelector('#meta');
const copyButton = document.querySelector('#copy');
const copyLabel = document.querySelector('#copy-label');
const copyIcon = document.querySelector('#copy-icon');
const checkIcon = document.querySelector('#check-icon');
const viewToggle = document.querySelector('#view-toggle');
const viewPrettyBtn = document.querySelector('#view-pretty');
const viewRawBtn = document.querySelector('#view-raw');
const openLink = document.querySelector('#open-link');
const lightbox = document.querySelector('#lightbox');
const lightboxImg = document.querySelector('#lightbox-img');
const lightboxClose = document.querySelector('#lightbox-close');

let previewUrl = null;
let requestId = 0;
let requestController = null;
let copyTimer = null;
let rawText = '';
let detectedFormat = null;
let showingFormatted = false;

function setStatus(message, state = 'idle') {
  statusText.textContent = message;
  statusEl.dataset.state = state;
}

function setCopyFeedback(copied) {
  copyLabel.textContent = copied ? 'Copied' : 'Copy';
  copyIcon.hidden = copied;
  checkIcon.hidden = !copied;
}

function appendToken(frag, className, text) {
  if (!text) return;
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  frag.appendChild(span);
}

function appendText(frag, text) {
  if (!text) return;
  frag.appendChild(document.createTextNode(text));
}

function renderJsonTokens(formatted) {
  const frag = document.createDocumentFragment();
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false)\b|\b(null)\b|([{}\[\],:])/g;
  let last = 0;
  let match;
  while ((match = re.exec(formatted)) !== null) {
    if (match.index > last) appendText(frag, formatted.slice(last, match.index));
    if (match[1] !== undefined) {
      if (match[2] !== undefined) {
        appendToken(frag, 'tok-key', match[1]);
        const wsLen = match[2].length - 1;
        if (wsLen > 0) appendText(frag, match[2].slice(0, wsLen));
        appendToken(frag, 'tok-punct', ':');
      } else {
        appendToken(frag, 'tok-string', match[1]);
      }
    } else if (match[3] !== undefined) {
      appendToken(frag, 'tok-number', match[3]);
    } else if (match[4] !== undefined) {
      appendToken(frag, 'tok-boolean', match[4]);
    } else if (match[5] !== undefined) {
      appendToken(frag, 'tok-null', match[5]);
    } else if (match[6] !== undefined) {
      appendToken(frag, 'tok-punct', match[6]);
    }
    last = re.lastIndex;
  }
  if (last < formatted.length) appendText(frag, formatted.slice(last));
  return frag;
}

function escapeXmlText(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeXmlAttr(value) {
  return escapeXmlText(value).replace(/"/g, '&quot;');
}

function serializeXmlNode(node, depth = 0) {
  const pad = '  '.repeat(depth);
  if (node.nodeType === Node.DOCUMENT_NODE) {
    const parts = [];
    for (const child of node.childNodes) {
      const part = serializeXmlNode(child, 0);
      if (part) parts.push(part);
    }
    return parts.join('\n');
  }
  if (node.nodeType === Node.PROCESSING_INSTRUCTION_NODE) {
    return `${pad}<?${node.target}${node.data ? ' ' + node.data : ''}?>`;
  }
  if (node.nodeType === Node.COMMENT_NODE) {
    return `${pad}<!--${node.nodeValue ?? ''}-->`;
  }
  if (node.nodeType === Node.CDATA_SECTION_NODE) {
    return `${pad}<![CDATA[${node.nodeValue ?? ''}]]>`;
  }
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue ?? '';
    if (!text.trim()) return '';
    return `${pad}${escapeXmlText(text.trim())}`;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  let attrs = '';
  for (const attr of node.attributes) {
    attrs += ` ${attr.name}="${escapeXmlAttr(attr.value)}"`;
  }
  const meaningful = [...node.childNodes].filter(
    child => child.nodeType !== Node.TEXT_NODE || (child.nodeValue ?? '').trim().length > 0
  );
  if (meaningful.length === 0) {
    return `${pad}<${node.tagName}${attrs}/>`;
  }
  if (meaningful.length === 1 && meaningful[0].nodeType === Node.TEXT_NODE) {
    const text = (meaningful[0].nodeValue ?? '').trim();
    if (!text.includes('\n') && text.length <= 80) {
      return `${pad}<${node.tagName}${attrs}>${escapeXmlText(text)}</${node.tagName}>`;
    }
  }
  const inner = meaningful.map(child => serializeXmlNode(child, depth + 1)).filter(Boolean).join('\n');
  return `${pad}<${node.tagName}${attrs}>\n${inner}\n${pad}</${node.tagName}>`;
}

function appendXmlTagTokens(frag, tag) {
  const openMatch = tag.match(/^(<\/?)([\w:.-]+)/);
  if (!openMatch) {
    appendToken(frag, 'tok-punct', tag);
    return;
  }
  appendToken(frag, 'tok-punct', openMatch[1]);
  appendToken(frag, 'tok-tag', openMatch[2]);
  let pos = openMatch[0].length;
  const closeMatch = tag.match(/(\s*\/?>)$/);
  const endPos = closeMatch ? tag.length - closeMatch[1].length : tag.length;
  const attrSlice = tag.slice(pos, endPos);
  const attrRe = /([\w:.-]+)(\s*)(=)(\s*)("[^"]*"|'[^']*')/g;
  let attrLast = 0;
  let m;
  while ((m = attrRe.exec(attrSlice)) !== null) {
    if (m.index > attrLast) appendText(frag, attrSlice.slice(attrLast, m.index));
    appendToken(frag, 'tok-attr', m[1]);
    appendText(frag, m[2]);
    appendToken(frag, 'tok-punct', m[3]);
    appendText(frag, m[4]);
    appendToken(frag, 'tok-string', m[5]);
    attrLast = attrRe.lastIndex;
  }
  if (attrLast < attrSlice.length) appendText(frag, attrSlice.slice(attrLast));
  if (closeMatch) {
    const ws = closeMatch[1].match(/^(\s*)/)[1];
    appendText(frag, ws);
    appendToken(frag, 'tok-punct', closeMatch[1].slice(ws.length));
  }
}

function renderXmlTokens(formatted) {
  const frag = document.createDocumentFragment();
  const re = /(<!--[\s\S]*?-->)|(<!\[CDATA\[[\s\S]*?\]\]>)|(<\?[\s\S]*?\?>)|(<\/?[\w:.-]+(?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\/?>)/g;
  let last = 0;
  let match;
  while ((match = re.exec(formatted)) !== null) {
    if (match.index > last) appendText(frag, formatted.slice(last, match.index));
    if (match[1] !== undefined) appendToken(frag, 'tok-comment', match[1]);
    else if (match[2] !== undefined) appendToken(frag, 'tok-comment', match[2]);
    else if (match[3] !== undefined) appendToken(frag, 'tok-comment', match[3]);
    else if (match[4] !== undefined) appendXmlTagTokens(frag, match[4]);
    last = re.lastIndex;
  }
  if (last < formatted.length) appendText(frag, formatted.slice(last));
  return frag;
}

function renderConfigTokens(formatted) {
  const frag = document.createDocumentFragment();
  const lines = formatted.split('\n');
  lines.forEach((line, idx) => {
    if (idx > 0) appendText(frag, '\n');
    const trimmed = line.trim();
    if (!trimmed) {
      appendText(frag, line);
      return;
    }
    if (trimmed.startsWith('#') || trimmed.startsWith(';')) {
      appendToken(frag, 'tok-comment', line);
      return;
    }
    const kv = line.match(/^(\s*)([A-Za-z0-9_.-]+(?:\s+[A-Za-z0-9_.-]+)?)(\s*[:=]\s*)(.*)$/);
    if (!kv) {
      appendText(frag, line);
      return;
    }
    const [, lead, key, delim, val] = kv;
    appendText(frag, lead);
    appendToken(frag, 'tok-key', key);
    appendToken(frag, 'tok-punct', delim);
    const valTrim = val.trim();
    if (/^(true|false)$/i.test(valTrim)) {
      appendToken(frag, 'tok-boolean', val);
    } else if (/^null$/i.test(valTrim)) {
      appendToken(frag, 'tok-null', val);
    } else if (/^-?\d+(?:\.\d+)?$/.test(valTrim)) {
      appendToken(frag, 'tok-number', val);
    } else if (valTrim) {
      appendToken(frag, 'tok-string', val);
    } else {
      appendText(frag, val);
    }
  });
  return frag;
}

function detectCodeFormat(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // 1. JSON object or array
  if (trimmed[0] === '{' || trimmed[0] === '[') {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return {
          kind: 'JSON',
          formatted: JSON.stringify(parsed, null, 2),
          render: renderJsonTokens,
        };
      }
    } catch {
      // Not valid JSON
    }
  }

  // 2. XML / SVG / XHTML
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    try {
      const doc = new DOMParser().parseFromString(trimmed, 'application/xml');
      if (!doc.querySelector('parsererror')) {
        const xmlDecl = trimmed.match(/^<\?xml[^?]*\?>/);
        const body = serializeXmlNode(doc, 0);
        const formatted = xmlDecl && !body.startsWith('<?xml') ? `${xmlDecl[0]}\n${body}` : body;
        if (formatted) {
          return {
            kind: 'XML',
            formatted,
            render: renderXmlTokens,
          };
        }
      }
    } catch {
      // Not valid XML
    }
  }

  // 3. Multi-line Key-Value / vCard / YAML-like config
  if (!getSafeHttpUrl(trimmed)) {
    const normalized = text.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    let kvCount = 0;
    let valid = true;
    const kvRe = /^\s*([A-Za-z0-9_.-]+(?:\s+[A-Za-z0-9_.-]+)?)\s*([:=])\s*(.*)$/;
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith('#') || t.startsWith(';')) continue;
      const m = line.match(kvRe);
      if (!m || (/^(https?|ftp)$/i.test(m[1]) && m[2] === ':' && m[3].startsWith('//'))) {
        valid = false;
        break;
      }
      kvCount++;
    }
    if (valid && kvCount >= 2) {
      return {
        kind: 'Config',
        formatted: normalized,
        render: renderConfigTokens,
      };
    }
  }

  return null;
}

function applyContentView() {
  output.classList.remove('empty');
  if (detectedFormat && showingFormatted) {
    output.classList.add('code');
    output.replaceChildren(detectedFormat.render(detectedFormat.formatted));
    viewPrettyBtn.setAttribute('aria-pressed', 'true');
    viewRawBtn.setAttribute('aria-pressed', 'false');
  } else {
    output.classList.remove('code');
    output.textContent = rawText;
    if (detectedFormat) {
      viewPrettyBtn.setAttribute('aria-pressed', 'false');
      viewRawBtn.setAttribute('aria-pressed', 'true');
    }
  }
}

function getSafeHttpUrl(text) {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.href;
    }
  } catch {
    // Not a URL
  }
  return null;
}

function closeLightbox() {
  if (lightbox.hidden) return;
  lightbox.hidden = true;
  lightboxImg.removeAttribute('src');
}

function openLightbox() {
  if (!previewUrl) return;
  lightboxImg.src = previewUrl;
  lightbox.hidden = false;
  lightboxClose.focus();
}

function resetCopyButton() {
  if (copyTimer) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
  setCopyFeedback(false);
}

function renderMetaChips(elapsedMs, result) {
  const items = [
    `Time: ${elapsedMs} ms`,
    `Encoding: ${result.encoding || 'Unknown'}`,
  ];
  if (detectedFormat) items.push(`Format: ${detectedFormat.kind}`);
  if (result.qrVersion) items.push(`QR v${result.qrVersion}`);
  if (result.version && result.version !== 'original') items.push(`Pass: ${result.version}`);

  const chips = items.map(text => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = text;
    return chip;
  });
  meta.replaceChildren(...chips);
  meta.hidden = false;
}

function beginRequest() {
  requestController?.abort();
  requestController = new AbortController();
  requestId += 1;
  closeLightbox();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  rawText = '';
  detectedFormat = null;
  showingFormatted = false;

  preview.removeAttribute('src');
  preview.hidden = true;
  previewInfo.textContent = '';
  previewInfo.hidden = true;
  placeholder.hidden = false;

  output.textContent = 'Decoded content will appear here.';
  output.classList.add('empty');
  output.classList.remove('code');

  meta.replaceChildren();
  meta.hidden = true;

  copyButton.hidden = true;
  resetCopyButton();
  viewToggle.hidden = true;
  viewPrettyBtn.setAttribute('aria-pressed', 'true');
  viewRawBtn.setAttribute('aria-pressed', 'false');
  openLink.hidden = true;
  openLink.removeAttribute('href');
  clearButton.hidden = false;

  return { id: requestId, signal: requestController.signal };
}

function resetAll() {
  beginRequest();
  urlInput.value = '';
  clearButton.hidden = true;
  setStatus('Waiting for an image', 'idle');
}

function isHeicFile(blob) {
  if (/^image\/hei[cf]/i.test(blob?.type || '')) return true;
  if (blob && 'name' in blob && /\.hei[cf]$/i.test(String(blob.name))) return true;
  return false;
}

async function decodeImage(blob, id, signal, requireImageType = true) {
  if (requireImageType && !blob.type.startsWith('image/') && !isHeicFile(blob)) {
    throw new Error('Please choose a valid image file.');
  }
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(blob);
  preview.onload = () => {
    if (id !== requestId) return;
    if (preview.naturalWidth && preview.naturalHeight) {
      previewInfo.textContent = `${preview.naturalWidth} × ${preview.naturalHeight} · Click to enlarge`;
      previewInfo.hidden = false;
    }
  };
  preview.src = previewUrl;
  preview.hidden = false;
  placeholder.hidden = true;
  setStatus('Decoding…', 'loading');

  // Let the browser paint the preview before the synchronous decoding work starts.
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  if (id !== requestId || signal?.aborted) return;

  const start = performance.now();
  let result;
  try {
    result = await decodeQRFile(blob, { signal });
  } catch (error) {
    if (id !== requestId || signal?.aborted) return;
    if (isHeicFile(blob)) {
      throw new Error('HEIC/HEIF images are not supported by this browser. Convert to JPG or PNG first.');
    }
    throw error;
  }
  if (id !== requestId || signal?.aborted) return;

  if (!result.success) {
    setStatus('No QR code found', 'error');
    output.textContent = 'No QR code could be read. Try a clearer, sharper, or less cropped image.';
    output.classList.add('empty');
    return;
  }

  const elapsedMs = Math.round(performance.now() - start);
  rawText = result.text ?? '';
  detectedFormat = detectCodeFormat(rawText);
  showingFormatted = Boolean(detectedFormat);

  setStatus('Decoded successfully', 'success');
  applyContentView();
  copyButton.hidden = false;
  viewToggle.hidden = !detectedFormat;

  const safeUrl = getSafeHttpUrl(rawText);
  if (safeUrl) {
    openLink.href = safeUrl;
    openLink.hidden = false;
  }

  renderMetaChips(elapsedMs, result);
}

async function handleFile(file) {
  if (!file) return;
  const { id, signal } = beginRequest();
  try {
    await decodeImage(file, id, signal);
  } catch (error) {
    if (id === requestId) {
      setStatus(error instanceof Error ? error.message : 'Could not read the image.', 'error');
    }
  }
}

async function handleUrl(value) {
  const { id, signal } = beginRequest();
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Enter an HTTP or HTTPS image URL.');
    }
    setStatus('Loading image…', 'loading');
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (id === requestId) await decodeImage(blob, id, signal, false);
  } catch (error) {
    if (id !== requestId || error?.name === 'AbortError') return;
    setStatus(
      error instanceof TypeError ? 'Failed to load URL (check CORS)' : error.message,
      'error'
    );
  }
}

dropZone.addEventListener('click', event => {
  if (event.target.closest('.file-button') || event.target === fileInput) return;
  fileInput.click();
});

fileInput.addEventListener('change', () => {
  handleFile(fileInput.files?.[0]);
  fileInput.value = '';
});

clearButton.addEventListener('click', resetAll);

urlForm.addEventListener('submit', event => {
  event.preventDefault();
  handleUrl(urlInput.value.trim());
});

document.addEventListener('paste', event => {
  const file = [...(event.clipboardData?.items || [])]
    .find(item => item.type.startsWith('image/'))
    ?.getAsFile();
  if (file) {
    event.preventDefault();
    handleFile(file);
  }
});

for (const name of ['dragenter', 'dragover']) {
  dropZone.addEventListener(name, event => {
    event.preventDefault();
    dropZone.classList.add('dragging');
  });
}

for (const name of ['dragleave', 'drop']) {
  dropZone.addEventListener(name, event => {
    event.preventDefault();
    dropZone.classList.remove('dragging');
  });
}

dropZone.addEventListener('drop', event => handleFile(event.dataTransfer?.files?.[0]));

viewPrettyBtn.addEventListener('click', () => {
  if (!detectedFormat || showingFormatted) return;
  showingFormatted = true;
  applyContentView();
});

viewRawBtn.addEventListener('click', () => {
  if (!detectedFormat || !showingFormatted) return;
  showingFormatted = false;
  applyContentView();
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(output.textContent);
    resetCopyButton();
    setCopyFeedback(true);
    copyTimer = setTimeout(() => {
      setCopyFeedback(false);
      copyTimer = null;
    }, 1500);
  } catch {
    setStatus('Copy failed — select text manually', 'error');
  }
});

preview.addEventListener('click', openLightbox);
lightboxClose.addEventListener('click', closeLightbox);
lightbox.addEventListener('click', event => {
  if (event.target === lightbox) closeLightbox();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeLightbox();
});

window.addEventListener('pagehide', () => {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
});
