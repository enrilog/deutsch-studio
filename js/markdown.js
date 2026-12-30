// Lightweight, safe Markdown-to-HTML renderer for study guides & exercises

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderInline(text = '') {
  let s = escapeHtml(text);
  // Inline code first (protect its contents)
  const codeSlots = [];
  s = s.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSlots.length;
    codeSlots.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // External links
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1 ↗</a>');
  // Internal markdown links -> styled span so users never hit broken .md paths
  s = s.replace(/\[([^\]]+)\]\(([^)]+\.md[^)]*)\)/g, '<strong>$1</strong>');

  // Bold + italic
  s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\\])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/\\\*/g, '*');

  // Highlight canonical unit tags inside text
  s = s.replace(/\[(A1-i\d+|A2-i\d+|A2-AKT|CENLEX-B\d|A1-EXAM-\d|UDEMY)\]/g, (m, code) => {
    const cls = code.startsWith('A2') ? 'ios-tag ios-tag-a2' : 'ios-tag';
    return `<span class="${cls}">[${code}]</span>`;
  });

  // Restore inline code
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSlots[Number(i)]);
  return s;
}

export function renderMarkdown(md = '') {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    if (/^```/.test(line.trim())) {
      i++;
      const codeLines = [];
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      out.push('<hr />');
      i++;
      continue;
    }

    // Headings
    const hm = line.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      const lvl = hm[1].length;
      out.push(`<h${lvl}>${renderInline(hm[2])}</h${lvl}>`);
      i++;
      continue;
    }

    // Blockquote / Callout
    if (line.trim().startsWith('>')) {
      const qLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      let cls = '';
      if (/^\[!(WARNING|IMPORTANT)\]/i.test(qLines[0] || '')) {
        cls = ' class="callout-warn"';
        qLines.shift();
      } else if (/^\[!CAUTION\]/i.test(qLines[0] || '')) {
        cls = ' class="callout-danger"';
        qLines.shift();
      }
      out.push(`<blockquote${cls}>${qLines.map(l => (l.trim() ? `<p>${renderInline(l)}</p>` : '')).join('')}</blockquote>`);
      continue;
    }

    // GFM Table
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s:-]+\|/.test(lines[i + 1])) {
      const headers = line.trim().split('|').slice(1, -1).map(c => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(lines[i].trim().split('|').slice(1, -1).map(c => c.trim()));
        i++;
      }
      const thead = `<thead><tr>${headers.map(h => `<th>${renderInline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${renderInline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
      }
      out.push(`<ul>${items.map(it => `<li>${renderInline(it)}</li>`).join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      out.push(`<ol>${items.map(it => `<li>${renderInline(it)}</li>`).join('')}</ol>`);
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s+|```|---+$|>|\s*[-*]\s+|\s*\d+\.\s+|\|)/.test(lines[i])
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    if (pLines.length) {
      out.push(`<p>${renderInline(pLines.join(' '))}</p>`);
    } else {
      i++;
    }
  }

  return out.join('\n');
}
