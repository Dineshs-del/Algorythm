export type ChatInlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: ChatInlineNode[] };

export type ChatBlockNode =
  | { type: 'paragraph'; children: ChatInlineNode[] }
  | { type: 'unordered_list'; items: ChatInlineNode[][] }
  | { type: 'ordered_list'; items: ChatInlineNode[][] }
  | { type: 'code_block'; language: string; code: string; closed: boolean };

export interface ParseMarkdownOptions {
  streaming?: boolean;
}

const UNORDERED_ITEM_RE = /^\s{0,2}[-*•]\s+(.*)$/;
const ORDERED_ITEM_RE = /^\s{0,2}\d+\.\s+(.*)$/;
const FENCE_OPEN_RE = /^\s{0,3}```([A-Za-z0-9_+-]*)\s*$/;
const FENCE_CLOSE_RE = /^\s{0,3}```\s*$/;

function pushText(out: ChatInlineNode[], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    out.push({ type: 'text', text });
  }
}

/**
 * Parses safe inline formatting (`**bold**`, `__bold__`, `` `code` ``) without HTML.
 * In streaming mode, trailing unclosed `**` / `__` / `` ` `` render cleanly without
 * flashing raw markdown punctuation.
 */
export function parseInlineMarkdown(
  input: string,
  options: ParseMarkdownOptions = {},
  allowBold = true
): ChatInlineNode[] {
  const streaming = Boolean(options.streaming);
  const out: ChatInlineNode[] = [];
  let i = 0;

  while (i < input.length) {
    // Inline code: `...`
    if (input[i] === '`') {
      const closeIdx = input.indexOf('`', i + 1);
      if (closeIdx !== -1) {
        out.push({ type: 'code', text: input.slice(i + 1, closeIdx) });
        i = closeIdx + 1;
        continue;
      }
      if (streaming) {
        const tail = input.slice(i + 1);
        if (tail) out.push({ type: 'code', text: tail });
        break;
      }
      pushText(out, '`');
      i += 1;
      continue;
    }

    // Bold: **...** or __...__
    if (allowBold && (input.startsWith('**', i) || input.startsWith('__', i))) {
      const marker = input.slice(i, i + 2);
      const closeIdx = input.indexOf(marker, i + 2);
      if (closeIdx !== -1 && closeIdx > i + 2) {
        const inner = input.slice(i + 2, closeIdx);
        out.push({
          type: 'bold',
          children: parseInlineMarkdown(inner, options, false),
        });
        i = closeIdx + 2;
        continue;
      }
      if (streaming) {
        // Handle partial closing single star/underscore right at end of stream (e.g. "**word*")
        const rawTail = input.slice(i + 2);
        const trimmedTail =
          rawTail.endsWith(marker[0]) && rawTail.length > 1
            ? rawTail.slice(0, -1)
            : rawTail;
        if (trimmedTail) {
          out.push({
            type: 'bold',
            children: parseInlineMarkdown(trimmedTail, options, false),
          });
        }
        break;
      }
      pushText(out, marker);
      i += 2;
      continue;
    }

    // Advance until next potential marker
    let next = i + 1;
    while (next < input.length) {
      const ch = input[next];
      if (ch === '`') break;
      if (allowBold && (ch === '*' || ch === '_')) {
        if (input.startsWith('**', next) || input.startsWith('__', next)) break;
      }
      next += 1;
    }
    pushText(out, input.slice(i, next));
    i = next;
  }

  return out;
}

/**
 * Pure block parser supporting paragraphs, unordered/ordered lists, and fenced code blocks.
 * Never produces raw HTML; all text nodes are rendered safely by React.
 */
export function parseChatMarkdown(
  input: string,
  options: ParseMarkdownOptions = {}
): ChatBlockNode[] {
  const normalized = input.replace(/\r\n?/g, '\n');
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const blocks: ChatBlockNode[] = [];

  let paragraphLines: string[] = [];
  let listType: 'unordered_list' | 'ordered_list' | null = null;
  let listItems: ChatInlineNode[][] = [];
  let inCode = false;
  let codeLang = '';
  let codeLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({
      type: 'paragraph',
      children: parseInlineMarkdown(paragraphLines.join('\n'), options),
    });
    paragraphLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    blocks.push({ type: listType, items: listItems });
    listType = null;
    listItems = [];
  };

  const flushCode = (closed: boolean) => {
    blocks.push({
      type: 'code_block',
      language: codeLang,
      code: codeLines.join('\n'),
      closed,
    });
    inCode = false;
    codeLang = '';
    codeLines = [];
  };

  for (const line of lines) {
    if (inCode) {
      if (FENCE_CLOSE_RE.test(line)) {
        flushCode(true);
      } else {
        codeLines.push(line);
      }
      continue;
    }

    const fenceOpen = line.match(FENCE_OPEN_RE);
    if (fenceOpen) {
      flushParagraph();
      flushList();
      inCode = true;
      codeLang = fenceOpen[1] || '';
      codeLines = [];
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }

    const unordered = line.match(UNORDERED_ITEM_RE);
    if (unordered) {
      flushParagraph();
      if (listType !== 'unordered_list') {
        flushList();
        listType = 'unordered_list';
      }
      listItems.push(parseInlineMarkdown(unordered[1], options));
      continue;
    }

    const ordered = line.match(ORDERED_ITEM_RE);
    if (ordered) {
      flushParagraph();
      if (listType !== 'ordered_list') {
        flushList();
        listType = 'ordered_list';
      }
      listItems.push(parseInlineMarkdown(ordered[1], options));
      continue;
    }

    flushList();
    paragraphLines.push(line);
  }

  if (inCode) {
    flushCode(false);
  }
  flushParagraph();
  flushList();

  return blocks;
}
